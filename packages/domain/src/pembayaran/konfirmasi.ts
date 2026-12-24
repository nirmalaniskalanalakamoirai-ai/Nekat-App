// Konfirmasi status pembayaran (T-030): webhook Xendit (docs/flow/pembayaran.md §6, W1–W7) dan job
// `cek:{pembayaran_id}` (J-13, §6.4). Kedua jalur memakai keputusan yang SAMA (`putuskanKonfirmasi`, tabel
// §6.2) yang dijalankan repo DI DALAM kunci (urutan §3.5): grup → peserta → invoice → pembayaran → akun.
//
// Prinsip:
// - Webhook hanya PEMICU. Status selalu diambil ulang lewat GET ke gateway memakai ID dari DB (W4, CWE-345).
// - Uang tidak pernah otomatis LUNAS bila nominal/mata uang/external_id/metode/kanal beda (W5, K-58).
// - Status hanya maju (update bersyarat + trigger DB). KEDALUWARSA/GAGAL tidak pernah → LUNAS; PAID untuk
//   pembayaran yang tidak bisa melunasi invoice → LUNAS_TERLAMBAT + ledger BAYAR_TERLAMBAT (§6.3).
// - W5b: status GET ≠ status payload → event TIDAK disimpan; payload PAID → 503 + cek durable; lainnya → 200
//   (+ cek bila GET sudah final). Permintaan cek di-commit SEBELUM respons.
// Tidak ada angka harga di sini; nominal hanya dibandingkan, tidak dihitung.
import {
  GalatGateway,
  type HasilCekStatus,
  type PaymentGateway,
  type StatusNormal,
  type StatusPembayaran,
  type StatusTagihan,
} from "./port.js";

/** Jenis produk menurut payload (W2). Hanya untuk log/audit; keputusan tidak memakainya. */
export type JenisProduk = "QR" | "VA" | "EWALLET" | "LAINNYA";

/** Status payload ternormalisasi (W2). Status "masih menunggu" di payload dicatat sebagai LAINNYA. */
export type StatusPayload = "PAID" | "EXPIRED" | "FAILED" | "LAINNYA";

/** Event webhook yang sudah diverifikasi token (W1) dan diparse adapter (W2). */
export interface EventWebhook {
  readonly gateway: "xendit";
  /** ID event dari gateway (header) atau sidik deterministik payload bila tidak ada. Maks 200 karakter. */
  readonly eventIdGateway: string;
  /** reference_id payload = pembayaran.id kita. HANYA untuk mencari baris; tidak dipakai untuk GET. */
  readonly externalId: string;
  readonly status: StatusPayload;
  readonly jenisProduk: JenisProduk;
  /**
   * `data.payment_request_id` payload (pola `pr-…` tervalidasi adapter) atau null. HANYA data pembanding
   * (tinjauan bila beda dengan xendit_ref DB); TIDAK PERNAH dipakai untuk GET (W4).
   */
  readonly refGateway: string | null;
  /** Payload yang sudah diredaksi (allowlist adapter): tanpa nama, HP, email, nomor VA/akun, QR, alamat. */
  readonly payloadRedaksi: Readonly<Record<string, unknown>>;
}

export interface PembayaranUntukKonfirmasi {
  readonly id: string;
  readonly invoiceId: string;
  readonly metode: "QRIS" | "VA";
  readonly kanal: string | null;
  readonly jumlahRp: number;
  readonly status: StatusPembayaran;
  readonly xenditRef: string | null;
}

/** Hasil GET yang sudah dinilai (W4 + W5), diteruskan ke repo untuk diputuskan di dalam kunci. */
export interface KonfirmasiGateway {
  readonly status: StatusNormal;
  /** W5: nominal = jumlah_rp, IDR, external_id = id, metode & kanal sama. Hanya bermakna untuk PAID. */
  readonly cocok: boolean;
  /** paid_at dari GET (F-11). Wajib ada bila status PAID. */
  readonly paidAt: Date | null;
  readonly jumlahGatewayRp: number;
  readonly mataUang: string;
}

/** Kondisi DB yang dibaca DI DALAM kunci (bukan sebelum). */
export interface KondisiTerkunci {
  readonly pembayaranStatus: StatusPembayaran;
  readonly invoiceStatus: StatusTagihan;
  readonly invoiceKedaluwarsaPada: Date;
  /** grup masih di tahap menerima pembayaran (TAGIHAN_TERBIT). */
  readonly grupMenerimaBayar: boolean;
  /** Ada ≥ 1 peserta aktif di invoice dan SEMUANYA MENUNGGU_BAYAR (A4; K-47: dikeluarkan → TERLAMBAT). */
  readonly pesertaMenungguBayar: boolean;
}

export type AksiKonfirmasi =
  /** I3: pembayaran & invoice → LUNAS, peserta → LUNAS. */
  | { readonly jenis: "LUNAS" }
  /** §6.3: pembayaran → LUNAS_TERLAMBAT + BAYAR_TERLAMBAT. `dalamTtl` = kasus K-47 (paid_at ≤ TTL). */
  | { readonly jenis: "TERLAMBAT"; readonly dalamTtl: boolean }
  /** W5 gagal: tinjauan (K-58). `ubahStatus` = pembayaran MENUNGGU → NOMINAL_TIDAK_COCOK. */
  | { readonly jenis: "NOMINAL_TIDAK_COCOK"; readonly ubahStatus: boolean }
  | { readonly jenis: "KEDALUWARSA" }
  | { readonly jenis: "GAGAL" }
  /** LAINNYA/PENDING: catat saja (DIPROSES). */
  | { readonly jenis: "CATAT" }
  /** Status hanya maju: event usang/ulang → no-op (DUPLIKAT). */
  | { readonly jenis: "ABAIKAN" };

/** = HASIL_WEBHOOK di skema (`webhook_proses.hasil`). */
export type HasilProses = "DIPROSES" | "DUPLIKAT" | "YATIM" | "NOMINAL_TIDAK_COCOK" | "TERLAMBAT";

/**
 * Tabel keputusan §6.2 (status hasil GET × kondisi di dalam kunci). Murni; dipanggil repo setelah semua
 * baris terkunci. Status pembayaran hanya maju; KEDALUWARSA/GAGAL tidak pernah → LUNAS.
 */
export function putuskanKonfirmasi(g: KonfirmasiGateway, k: KondisiTerkunci): AksiKonfirmasi {
  const p = k.pembayaranStatus;
  switch (g.status) {
    case "PAID": {
      if (p === "NOMINAL_TIDAK_COCOK") return { jenis: "ABAIKAN" }; // tetap di tinjauan (K-58)
      if (!g.cocok) {
        // Tidak pernah auto-LUNAS/terlambat dengan nominal beda. Hanya MENUNGGU yang boleh berubah status;
        // selain itu cukup tinjauan (status akhir tidak disentuh).
        return { jenis: "NOMINAL_TIDAK_COCOK", ubahStatus: p === "MENUNGGU" };
      }
      if (p === "LUNAS" || p === "LUNAS_TERLAMBAT") return { jenis: "ABAIKAN" };
      if (g.paidAt === null) {
        // Dicegah pemanggil (W4 → 503); pertahanan berlapis: tanpa paid_at tidak ada dasar keterlambatan.
        throw new GalatGateway("RESPONS_TIDAK_VALID", "status PAID tanpa paid_at");
      }
      const dalamTtl = g.paidAt.getTime() <= k.invoiceKedaluwarsaPada.getTime();
      if (
        p === "MENUNGGU" &&
        k.invoiceStatus === "DITERBITKAN" &&
        dalamTtl &&
        k.grupMenerimaBayar &&
        k.pesertaMenungguBayar
      ) {
        return { jenis: "LUNAS" };
      }
      // MENUNGGU tetapi invoice tidak lagi menerima pembayaran, paid_at > TTL, grup lewat masa bayar,
      // peserta sudah dikeluarkan (K-47, DIPUTUSKAN 2026-12-24), atau pembayaran lama KEDALUWARSA/GAGAL (termasuk invoice
      // yang sudah LUNAS lewat pembayaran lain).
      return { jenis: "TERLAMBAT", dalamTtl };
    }
    case "EXPIRED":
      // Invoice TIDAK ikut kedaluwarsa di sini (job TTL §7 yang menutupnya).
      return p === "MENUNGGU" ? { jenis: "KEDALUWARSA" } : { jenis: "ABAIKAN" };
    case "FAILED":
      return p === "MENUNGGU" ? { jenis: "GAGAL" } : { jenis: "ABAIKAN" };
    case "MENUNGGU":
    case "LAINNYA":
      return { jenis: "CATAT" };
  }
}

export function hasilDariAksi(a: AksiKonfirmasi): HasilProses {
  switch (a.jenis) {
    case "LUNAS":
    case "KEDALUWARSA":
    case "GAGAL":
    case "CATAT":
      return "DIPROSES";
    case "TERLAMBAT":
      return "TERLAMBAT";
    case "NOMINAL_TIDAK_COCOK":
      return "NOMINAL_TIDAK_COCOK";
    case "ABAIKAN":
      return "DUPLIKAT";
  }
}

/** W5b: apakah status payload sama dengan status GET. Payload LAINNYA setara dengan GET menunggu/lainnya. */
export function statusSama(payload: StatusPayload, get: StatusNormal): boolean {
  if (payload === "LAINNYA") return get === "MENUNGGU" || get === "LAINNYA";
  return payload === get;
}

/** Status GET yang final (layak memicu cek durable). */
export function statusFinal(s: StatusNormal): boolean {
  return s === "PAID" || s === "EXPIRED" || s === "FAILED";
}

/**
 * W4 + W5: nilai hasil GET terhadap baris DB. null = gateway tidak mengenal pembayaran ini.
 * W5 dicek eksplisit di sini (bukan dipercaya dari adapter).
 */
export function nilaiHasilCek(
  p: PembayaranUntukKonfirmasi,
  h: HasilCekStatus,
): KonfirmasiGateway | null {
  if (!h.ditemukan) return null;
  const cocok =
    h.externalId === p.id &&
    h.jumlahRp === p.jumlahRp &&
    h.mataUang === "IDR" &&
    h.metode === p.metode &&
    h.kanal === p.kanal;
  return {
    status: h.statusNormal,
    cocok,
    paidAt: h.paidAt,
    jumlahGatewayRp: h.jumlahRp,
    mataUang: h.mataUang,
  };
}

/** Perlu job cek menurut rekonsiliasi (J-12): status DB tertinggal dari status gateway. */
export type KategoriRekon =
  | "SAMA"
  /** GET final tetapi DB tertinggal → job cek (jalur yang sama dengan webhook). */
  | "PERLU_CEK"
  /** DB LUNAS/LUNAS_TERLAMBAT tetapi gateway tidak PAID / tidak ada → alert, tanpa perubahan otomatis. */
  | "LUNAS_TIDAK_DIKONFIRMASI"
  /** DB MENUNGGU lewat kedaluwarsa tetapi gateway masih menerima pembayaran → alert (QR/VA belum ditutup). */
  | "MASIH_TERBUKA_LEWAT_TTL";

export function kategoriRekon(
  p: Pick<PembayaranUntukKonfirmasi, "status">,
  k: KonfirmasiGateway | null,
  lewatKedaluwarsa: boolean,
): KategoriRekon {
  const lunas = p.status === "LUNAS" || p.status === "LUNAS_TERLAMBAT";
  if (k === null) return lunas ? "LUNAS_TIDAK_DIKONFIRMASI" : "SAMA";
  switch (k.status) {
    case "PAID":
      if (p.status === "NOMINAL_TIDAK_COCOK") return "SAMA";
      // Nominal beda pada pembayaran lunas juga ke cek → tinjauan NOMINAL_TIDAK_COCOK.
      return lunas && k.cocok ? "SAMA" : "PERLU_CEK";
    case "EXPIRED":
    case "FAILED":
      if (lunas) return "LUNAS_TIDAK_DIKONFIRMASI";
      return p.status === "MENUNGGU" ? "PERLU_CEK" : "SAMA";
    case "MENUNGGU":
    case "LAINNYA":
      if (lunas) return "LUNAS_TIDAK_DIKONFIRMASI";
      return p.status === "MENUNGGU" && lewatKedaluwarsa && k.status === "MENUNGGU"
        ? "MASIH_TERBUKA_LEWAT_TTL"
        : "SAMA";
  }
}

// ---------------------------------------------------------------------------------------------
// Port repositori (diimplementasikan @nekat/db).

export interface MasukanTerapkan {
  readonly pembayaranId: string;
  readonly konfirmasi: KonfirmasiGateway;
  /** Waktu server saat transaksi (dipakai untuk outbox/tinjauan). */
  readonly sekarang: Date;
  /** null = job cek (tanpa baris webhook_event, §6.4). */
  readonly event: EventWebhook | null;
  /** Waktu server webhook diterima (W7). null untuk job cek. */
  readonly diterimaPada: Date | null;
}

export interface HasilTerapkan {
  readonly hasil: HasilProses;
  readonly aksi: AksiKonfirmasi["jenis"];
  /** Event webhook sudah pernah tercatat (UK `webhook_event`) → tanpa efek. */
  readonly eventDuplikat: boolean;
  /** Kredit BAYAR_TERLAMBAT ditolak karena akun pembayar dibekukan/tidak aktif → DANA_DITAHAN (F-10). */
  readonly danaDitahan: boolean;
}

export interface HasilCatatYatim {
  /** false = event yang sama sudah tercatat (DUPLIKAT). */
  readonly baru: boolean;
  /** Jumlah event yatim baru dalam jam WIB yang sama (tinjauan agregat per jam, L2). */
  readonly jumlahJamIni: number;
}

export interface RepoKonfirmasi {
  cariPembayaran(id: string): Promise<PembayaranUntukKonfirmasi | null>;
  /** L1: event dengan `event_id_gateway` ini sudah tercatat (diproses & di-commit)? */
  eventTercatat(gateway: EventWebhook["gateway"], eventIdGateway: string): Promise<boolean>;
  /**
   * W3: event tanpa pembayaran → webhook_event (pembayaran NULL) + YATIM. Tinjauan PEMBAYARAN_YATIM
   * DIAGREGASI satu baris per jam (hitungan + contoh id event), bukan satu baris per event (L2).
   */
  catatYatim(e: EventWebhook, diterimaPada: Date): Promise<HasilCatatYatim>;
  /**
   * Payload PAID membawa payment_request_id ≠ xendit_ref DB → tinjauan PEMBAYARAN_YATIM agregat per
   * pembayaran per jam WIB (hitungan + daftar ref, maks 20). Ref hanya data. `baru` = baris bucket baru.
   */
  tinjauanRefBeda(
    pembayaranId: string,
    refPayload: string,
    refDb: string | null,
    sekarang: Date,
  ): Promise<{ readonly baru: boolean }>;
  /** W6 (atau J-13 tanpa event): satu transaksi, urutan kunci §3.5, keputusan §6.2. */
  terapkan(m: MasukanTerapkan): Promise<HasilTerapkan>;
  /** Permintaan durable job `cek:{pembayaran_id}` (outbox CEK_PEMBAYARAN), commit sebelum kembali. */
  jadwalkanCek(pembayaranId: string, sekarang: Date): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Use case.

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Peristiwa log terstruktur. Hanya id & kode; tanpa payload, token, nomor VA, QR, nama/HP. */
export interface PeristiwaKonfirmasi {
  readonly jenis:
    | "WEBHOOK_YATIM"
    | "WEBHOOK_DUPLIKAT"
    | "GET_GAGAL"
    | "GET_TIDAK_DITEMUKAN"
    | "STATUS_BEDA"
    | "REF_BEDA"
    | "DITERAPKAN"
    | "CEK_MASIH_MENUNGGU";
  readonly pembayaranId?: string;
  readonly kode?: string;
  /** true = perlu alert operasional (yatim, nominal beda, dana ditahan, GET gagal berulang). */
  readonly alert?: boolean;
}

export type JawabanWebhook =
  | { readonly http: 200; readonly hasil: HasilProses | "STATUS_BEDA" }
  | { readonly http: 503; readonly hasil: "GATEWAY_GAGAL" | "STATUS_BEDA" };

export type HasilCek =
  | { readonly hasil: "TIDAK_ADA" | "TIDAK_DITEMUKAN_DI_GATEWAY" | "MASIH_MENUNGGU" }
  | { readonly hasil: HasilProses; readonly aksi: AksiKonfirmasi["jenis"] };

export interface DepLayananKonfirmasi {
  readonly repo: RepoKonfirmasi;
  readonly gateway: PaymentGateway;
  readonly jam?: () => Date;
  readonly catat?: (p: PeristiwaKonfirmasi) => void;
  /** Ambang alert lonjakan event yatim per jam (DEFAULT SEMENTARA 20, usulan WH). */
  readonly ambangYatimPerJam?: number;
}

/** Status pembayaran final di DB yang sudah mencerminkan status payload (L1: replay tanpa GET). */
function sudahFinalSama(p: PembayaranUntukKonfirmasi, s: StatusPayload): boolean {
  switch (s) {
    case "PAID":
      return (
        p.status === "LUNAS" || p.status === "LUNAS_TERLAMBAT" || p.status === "NOMINAL_TIDAK_COCOK"
      );
    case "EXPIRED":
      return p.status === "KEDALUWARSA";
    case "FAILED":
      return p.status === "GAGAL";
    case "LAINNYA":
      return false;
  }
}

export class LayananKonfirmasi {
  readonly #d: DepLayananKonfirmasi;
  readonly #jam: () => Date;

  constructor(d: DepLayananKonfirmasi) {
    this.#d = d;
    this.#jam = d.jam ?? (() => new Date());
  }

  /** Webhook (W3–W7). Token (W1) & parse (W2) sudah dilakukan rute + adapter. */
  async prosesWebhook(e: EventWebhook, diterimaPada: Date): Promise<JawabanWebhook> {
    // W3. external_id bukan UUID → pasti tidak ada (hindari galat tipe di DB).
    const p = POLA_UUID.test(e.externalId)
      ? await this.#d.repo.cariPembayaran(e.externalId.toLowerCase())
      : null;
    if (!p) {
      const r = await this.#d.repo.catatYatim(e, diterimaPada);
      const ambang = this.#d.ambangYatimPerJam ?? 20;
      // Alert: yatim pertama dalam jam itu, dan sekali saat hitungan jam itu mencapai ambang (lonjakan).
      const alert = r.baru && (r.jumlahJamIni === 1 || r.jumlahJamIni === ambang);
      this.#catat({
        jenis: r.baru ? "WEBHOOK_YATIM" : "WEBHOOK_DUPLIKAT",
        alert,
        ...(r.baru && r.jumlahJamIni >= ambang ? { kode: "YATIM_MELONJAK" } : {}),
      });
      return { http: 200, hasil: r.baru ? "YATIM" : "DUPLIKAT" };
    }

    // Ref di payload beda dengan xendit_ref tersimpan: kemungkinan tagihan Xendit lain untuk external_id
    // yang sama (yatim / pembayaran ganda). Dicek SEBELUM jalan pintas L1, supaya pembayaran ganda atas
    // pembayaran yang sudah LUNAS tetap terlihat. Ref payload belum terverifikasi (GET tidak boleh
    // memakainya, W4), jadi tinjauan DIAGREGASI per pembayaran per jam: payload palsu berulang hanya
    // menambah hitungan, bukan baris. Alert sekali per bucket.
    if (
      e.status === "PAID" &&
      e.refGateway !== null &&
      p.xenditRef !== null &&
      e.refGateway !== p.xenditRef
    ) {
      const r = await this.#d.repo.tinjauanRefBeda(p.id, e.refGateway, p.xenditRef, this.#jam());
      this.#catat({ jenis: "REF_BEDA", pembayaranId: p.id, alert: r.baru });
    }

    // L1: replay murah tanpa GET. Event yang sama sudah di-commit, ATAU status DB sudah final dan sama
    // dengan payload → 200 DUPLIKAT. Status lain (mis. PAID untuk KEDALUWARSA) tetap lewat GET.
    if (
      sudahFinalSama(p, e.status) ||
      (await this.#d.repo.eventTercatat(e.gateway, e.eventIdGateway))
    ) {
      this.#catat({ jenis: "WEBHOOK_DUPLIKAT", pembayaranId: p.id, kode: "TANPA_GET" });
      return { http: 200, hasil: "DUPLIKAT" };
    }

    // W4: GET dengan ID dari DB (xendit_ref; NULL → external_id = pembayaran.id), di luar transaksi.
    let h: HasilCekStatus;
    try {
      h = await this.#d.gateway.cekStatus({ pembayaranId: p.id, xenditRef: p.xenditRef });
    } catch (err) {
      if (!(err instanceof GalatGateway)) throw err;
      this.#catat({ jenis: "GET_GAGAL", pembayaranId: p.id, kode: err.kode });
      // M1: job cek durable untuk SEMUA status (Xendit mungkin berhenti mengulang), commit sebelum 503.
      await this.#d.repo.jadwalkanCek(p.id, this.#jam());
      return { http: 503, hasil: "GATEWAY_GAGAL" };
    }
    const k = nilaiHasilCek(p, h);
    if (k === null) this.#catat({ jenis: "GET_TIDAK_DITEMUKAN", pembayaranId: p.id });
    if (k?.status === "PAID" && k.paidAt === null) {
      // Tanpa paid_at tidak bisa menilai keterlambatan (F-11): anggap jawaban tidak valid.
      this.#catat({ jenis: "GET_GAGAL", pembayaranId: p.id, kode: "PAID_TANPA_WAKTU" });
      await this.#d.repo.jadwalkanCek(p.id, this.#jam());
      return { http: 503, hasil: "GATEWAY_GAGAL" };
    }

    // W5b: status GET ≠ payload → jangan simpan event.
    if (k === null || !statusSama(e.status, k.status)) {
      this.#catat({
        jenis: "STATUS_BEDA",
        pembayaranId: p.id,
        kode: `${e.status}/${k?.status ?? "TIDAK_DITEMUKAN"}`,
      });
      if (e.status === "PAID") {
        await this.#d.repo.jadwalkanCek(p.id, this.#jam());
        return { http: 503, hasil: "STATUS_BEDA" };
      }
      if (k !== null && statusFinal(k.status)) await this.#d.repo.jadwalkanCek(p.id, this.#jam());
      return { http: 200, hasil: "STATUS_BEDA" };
    }

    // W6 + W7.
    const r = await this.#d.repo.terapkan({
      pembayaranId: p.id,
      konfirmasi: k,
      sekarang: this.#jam(),
      event: e,
      diterimaPada,
    });
    this.#catatTerapkan(p.id, r);
    return { http: 200, hasil: r.hasil };
  }

  /**
   * J-13 `cek:{pembayaran_id}`: GET + W5 + §6.2 di jalur yang sama, tanpa webhook_event (§6.4).
   * Galat gateway DILEMPAR agar pg-boss mengulang dengan backoff.
   */
  async cek(pembayaranId: string): Promise<HasilCek> {
    const p = POLA_UUID.test(pembayaranId)
      ? await this.#d.repo.cariPembayaran(pembayaranId.toLowerCase())
      : null;
    if (!p) return { hasil: "TIDAK_ADA" };
    const h = await this.#d.gateway.cekStatus({ pembayaranId: p.id, xenditRef: p.xenditRef });
    const k = nilaiHasilCek(p, h);
    if (k === null) {
      this.#catat({ jenis: "GET_TIDAK_DITEMUKAN", pembayaranId: p.id });
      return { hasil: "TIDAK_DITEMUKAN_DI_GATEWAY" };
    }
    if (k.status === "PAID" && k.paidAt === null) {
      throw new GalatGateway("RESPONS_TIDAK_VALID", "status PAID tanpa paid_at");
    }
    if (!statusFinal(k.status)) {
      this.#catat({ jenis: "CEK_MASIH_MENUNGGU", pembayaranId: p.id });
      return { hasil: "MASIH_MENUNGGU" };
    }
    const r = await this.#d.repo.terapkan({
      pembayaranId: p.id,
      konfirmasi: k,
      sekarang: this.#jam(),
      event: null,
      diterimaPada: null,
    });
    this.#catatTerapkan(p.id, r);
    return { hasil: r.hasil, aksi: r.aksi };
  }

  #catatTerapkan(pembayaranId: string, r: HasilTerapkan): void {
    if (r.eventDuplikat) {
      this.#catat({ jenis: "WEBHOOK_DUPLIKAT", pembayaranId });
      return;
    }
    this.#catat({
      jenis: "DITERAPKAN",
      pembayaranId,
      kode: r.danaDitahan ? `${r.aksi}/DANA_DITAHAN` : r.aksi,
      alert: r.hasil === "NOMINAL_TIDAK_COCOK" || r.danaDitahan,
    });
  }

  #catat(p: PeristiwaKonfirmasi): void {
    try {
      this.#d.catat?.(p);
    } catch {
      // Log tidak boleh menggagalkan alur uang.
    }
  }
}
