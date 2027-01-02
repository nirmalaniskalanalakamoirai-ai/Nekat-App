// Job TTL tagihan J-01 (T-033a). Sumber wajib: docs/flow/pembayaran.md §4.1 I4, §6.2, §7, §8.2;
// docs/spec/T-010-notifikasi-job.md §4.2 J-01, §4.3 (kontrak alert); docs/spec/T-023-cutoff-grup.md §1, §8;
// keputusan K-12 (dikeluarkan + grup batal bila lunas < syarat), K-47 (DIPUTUSKAN 2026-12-24 sementara: GET
// Xendit + masa tenggang sebelum mengeluarkan; bayar setelah dikeluarkan → LUNAS_TERLAMBAT, nominal penuh ke
// saldo, tidak dihidupkan kembali), F-13, K-29.
//
// Urutan per tagihan (pembayaran.md §7):
//   1. Lewati tagihan yang bukan DITERBITKAN, belum lewat `kedaluwarsa_pada + tenggang`, atau punya
//      pembayaran NOMINAL_TIDAK_COCOK (tetap DITERBITKAN sampai admin memutuskan, K-58).
//   2. Setiap pembayaran MENUNGGU → GET status ke gateway (DI LUAR transaksi). GET gagal → JANGAN
//      kedaluwarsakan; galat dilempar agar job diulang (alert `TTL_XENDIT` bila sudah lama).
//   3. GET final (PAID/EXPIRED/FAILED) → jalur konfirmasi T-030 yang sama dengan webhook (`LayananKonfirmasi.cek`),
//      lalu baca ulang. PAID dalam TTL → LUNAS (tagihan tidak dikedaluwarsakan).
//   4. GET masih menunggu → tutup QR/VA di gateway (`kedaluwarsakan`). Gagal → tetap lanjut; tagihan
//      gateway dicatat ke outbox BATAL_PEMBAYARAN_XENDIT di transaksi langkah 5 (rekonsiliasi mencoba lagi).
//   5. Satu transaksi (repo, urutan kunci §3.5): invoice & pembayaran → KEDALUWARSA, SALDO_BALIK, reservasi
//      stok → DILEPAS, peserta → DIKELUARKAN (K-12), outbox WA-03/03s, lalu evaluasi grup (fungsi T-023:
//      akun lunas < syarat → BATAL + REFUND, aturan uang tidak diduplikasi di sini).
// PAID yang tiba setelah langkah 5 → pembayaran KEDALUWARSA → LUNAS_TERLAMBAT + BAYAR_TERLAMBAT (§6.3, T-030).
//
// Tidak ada angka bisnis di sini. `invoice.ttl_menit` & `pembayaran.tenggang_detik` dibaca dari tabel
// `konfigurasi`; kosong / rusak → gagal tertutup (tidak ada tagihan yang dikedaluwarsakan).
import {
  GalatGateway,
  type PaymentGateway,
  type StatusPembayaran,
  type StatusTagihan,
} from "./port.js";
import { nilaiHasilCek, statusFinal, type HasilCek } from "./konfirmasi.js";

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MENIT_MS = 60_000;

function uuid(nilai: string): string {
  const v = nilai.toLowerCase();
  if (!POLA_UUID.test(v)) throw new Error("ID harus UUID");
  return v;
}

/** `ttl:{invoice_id}` — kunci `job_run` J-01 DAN `singletonKey` antrean `tagihan-ttl` (T-010 §4.2). */
export function kunciJobTtl(invoiceId: string): string {
  return `ttl:${uuid(invoiceId)}`;
}

/** Satu kunci untuk WA-03 & WA-03s (T-010 §2.1): mustahil dua pesan kedaluwarsa untuk satu akun. */
export function kunciWaKedaluwarsa(invoiceId: string, akunId: string): string {
  return `wa:tagihan_kedaluwarsa:invoice:${uuid(invoiceId)}:${uuid(akunId)}`;
}

// ---- Konfigurasi (gagal tertutup) ----

/** Kunci tabel `konfigurasi` yang dibaca J-01. Nilai TIDAK diisi agen. */
export const KUNCI_KONFIG_TTL = {
  ttlMenit: "invoice.ttl_menit",
  tenggangDetik: "pembayaran.tenggang_detik",
} as const;

export interface KonfigurasiTtl {
  /** F-26/K-07 (`invoice.ttl_menit`). Hanya prasyarat: tagihan memakai snapshot `kedaluwarsa_pada`. */
  readonly ttlMenit: number;
  /** Masa tenggang teknis setelah `kedaluwarsa_pada` (K-47/TT-01; nilai diisi pemilik, kosong = tutup). 0 sah. */
  readonly tenggangDetik: number;
}

/** Batas atas sanitasi (bukan angka bisnis): menit sehari & detik satu jam. */
const TTL_MENIT_MAKS = 1_440;
const TENGGANG_DETIK_MAKS = 3_600;

/**
 * Validasi nilai mentah jsonb. `null` = salah satu kosong / rusak → J-01 tidak mengedaluwarsakan apa pun
 * (gagal tertutup) dan pemanggil mengirim alert `TTL_KONFIGURASI`.
 */
export function bacaKonfigurasiTtl(nilai: {
  readonly ttlMenit: unknown;
  readonly tenggangDetik: unknown;
}): KonfigurasiTtl | null {
  const t = nilai.ttlMenit;
  const g = nilai.tenggangDetik;
  if (typeof t !== "number" || !Number.isSafeInteger(t) || t <= 0 || t > TTL_MENIT_MAKS) {
    return null;
  }
  if (typeof g !== "number" || !Number.isSafeInteger(g) || g < 0 || g > TENGGANG_DETIK_MAKS) {
    return null;
  }
  return { ttlMenit: t, tenggangDetik: g };
}

/** Saat tagihan boleh dikedaluwarsakan J-01: `kedaluwarsa_pada + tenggang`. */
export function batasTtl(kedaluwarsaPada: Date, tenggangDetik: number): Date {
  return new Date(kedaluwarsaPada.getTime() + tenggangDetik * 1_000);
}

// ---- Keputusan awal (tanpa kunci) ----

export interface PembayaranTtl {
  readonly id: string;
  readonly metode: "QRIS" | "VA";
  readonly kanal: string | null;
  readonly jumlahRp: number;
  readonly status: StatusPembayaran;
  readonly xenditRef: string | null;
}

/** Ringkasan tagihan dibaca TANPA kunci (keputusan final selalu diulang di dalam transaksi repo). */
export interface RingkasanTtl {
  readonly invoiceId: string;
  /** NULL = pesanan individu (T-051, K-57). */
  readonly grupId: string | null;
  /** §7: invoice COD tidak pernah disentuh job TTL (T-051). */
  readonly cod: boolean;
  readonly status: StatusTagihan;
  readonly kedaluwarsaPada: Date;
  readonly pembayaran: readonly PembayaranTtl[];
}

export type PraTtl =
  | { readonly jenis: "DILEWATI"; readonly status: StatusTagihan | "TIDAK_ADA" | "COD" }
  | { readonly jenis: "BELUM_WAKTUNYA"; readonly batas: Date }
  /** Pembayaran NOMINAL_TIDAK_COCOK: tagihan tetap DITERBITKAN sampai admin memutuskan (§7 langkah 3, K-58). */
  | { readonly jenis: "TINJAUAN_NOMINAL" }
  /** `jumlah_rp` pembayaran rusak / di atas 2^53 (R2): tagihan tidak disentuh, alert sekali per tagihan. */
  | { readonly jenis: "DATA_TIDAK_KONSISTEN" }
  | { readonly jenis: "PERIKSA"; readonly menunggu: readonly PembayaranTtl[] };

export function putuskanPraTtl(r: RingkasanTtl | null, sekarang: Date, k: KonfigurasiTtl): PraTtl {
  if (r === null) return { jenis: "DILEWATI", status: "TIDAK_ADA" };
  // §7 langkah 1: invoice COD dilewati (penutupan hanya lewat §10.3).
  if (r.cod) return { jenis: "DILEWATI", status: "COD" };
  if (r.status !== "DITERBITKAN") return { jenis: "DILEWATI", status: r.status };
  const batas = batasTtl(r.kedaluwarsaPada, k.tenggangDetik);
  if (sekarang.getTime() < batas.getTime()) return { jenis: "BELUM_WAKTUNYA", batas };
  if (r.pembayaran.some((p) => p.status === "NOMINAL_TIDAK_COCOK")) {
    return { jenis: "TINJAUAN_NOMINAL" };
  }
  if (r.pembayaran.some((p) => !Number.isSafeInteger(p.jumlahRp) || p.jumlahRp < 0)) {
    return { jenis: "DATA_TIDAK_KONSISTEN" };
  }
  return { jenis: "PERIKSA", menunggu: r.pembayaran.filter((p) => p.status === "MENUNGGU") };
}

// ---- Port repositori ----

export interface TagihanGagalDitutup {
  readonly pembayaranId: string;
  /** null = tutup berbasis reference_id (pembayaran tanpa xendit_ref, gateway menjawab "tidak ada"). */
  readonly xenditRef: string | null;
}

export interface MasukanKedaluwarsakan {
  readonly invoiceId: string;
  readonly sekarang: Date;
  readonly tenggangDetik: number;
  /**
   * Pembayaran MENUNGGU yang SUDAH diperiksa ke gateway (belum bayar) di putaran ini. Pembayaran MENUNGGU
   * lain yang terlihat di dalam kunci → `PERLU_ULANG` (tidak pernah dikedaluwarsakan tanpa jawaban gateway).
   */
  readonly diperiksa: readonly string[];
  /** Tagihan gateway yang gagal ditutup → outbox BATAL_PEMBAYARAN_XENDIT di transaksi yang sama. */
  readonly gagalDitutup: readonly TagihanGagalDitutup[];
}

/** Hasil evaluasi grup sesudah tagihan kedaluwarsa (fungsi T-023 dipakai ulang). */
export type HasilGrupSetelahTtl =
  /** Grup bukan TAGIHAN_TERBIT (sudah diproses jalur lain). */
  | { readonly jenis: "DILEWATI" }
  /** Masih ada tagihan DITERBITKAN di grup, atau syarat terpenuhi: diputuskan J-05 saat cut-off. */
  | { readonly jenis: "MENUNGGU_CUTOFF" }
  | { readonly jenis: "BATAL"; readonly refundRp: number; readonly danaDitahan: number }
  /** Evaluasi/penerapan gagal (savepoint di-rollback); kedaluwarsa tetap berlaku, J-05 menanganinya. */
  | { readonly jenis: "GAGAL"; readonly kelas: string };

export type HasilKedaluwarsakan =
  | { readonly jenis: "DILEWATI"; readonly status: string }
  | { readonly jenis: "BELUM_WAKTUNYA" }
  | { readonly jenis: "TINJAUAN_NOMINAL" }
  /** Ada pembayaran MENUNGGU yang belum diperiksa (dibuat setelah GET): ulangi. */
  | { readonly jenis: "PERLU_ULANG" }
  /** R3: `lock_timeout` habis (baris dipegang transaksi lain): diulang run berikutnya, bukan galat data. */
  | { readonly jenis: "KUNCI_SIBUK" }
  | {
      readonly jenis: "KEDALUWARSA";
      /** NULL = pesanan individu (T-051): tanpa peserta & evaluasi grup. */
      readonly grupId: string | null;
      /** Nominal SALDO_BALIK yang BARU ditulis transaksi ini (0 bila tidak memakai saldo). */
      readonly saldoBalikRp: number;
      /** SALDO_BALIK ditolak (akun dihapus) → tinjauan DANA_DITAHAN. */
      readonly saldoBalikDitahan: boolean;
      readonly pesertaDikeluarkan: number;
      readonly grup: HasilGrupSetelahTtl;
    };

export interface SapuanTtl {
  readonly invoiceId: string;
  readonly kedaluwarsaPada: Date;
}

export interface LeaseTtl {
  readonly cursor: string | null;
}

export interface RepoTtl {
  /** Nilai mentah konfigurasi (`invoice.ttl_menit`, `pembayaran.tenggang_detik`). */
  konfigurasi(): Promise<{ readonly ttlMenit: unknown; readonly tenggangDetik: unknown }>;
  /**
   * Tagihan DITERBITKAN dengan `kedaluwarsa_pada + tenggang ≤ sekarang`, tanpa pembayaran
   * NOMINAL_TIDAK_COCOK, urut kedaluwarsa (indeks `invoice_kedaluwarsa_idx`).
   */
  sapuJatuhTempo(sekarang: Date, tenggangDetik: number, batas: number): Promise<SapuanTtl[]>;
  ringkasan(invoiceId: string): Promise<RingkasanTtl | null>;
  ambilLease(
    kunci: string,
    pemegang: string,
    sekarang: Date,
    leaseMs: number,
  ): Promise<LeaseTtl | null>;
  /** SELESAI = tagihan sudah final; LEPAS = lease dibuka untuk putaran berikutnya (status BERJALAN). */
  akhiriLease(
    kunci: string,
    pemegang: string,
    sekarang: Date,
    hasil: "SELESAI" | "LEPAS",
  ): Promise<void>;
  /** Langkah 5: SATU transaksi berkunci (urutan pembayaran.md §3.5). */
  kedaluwarsakan(m: MasukanKedaluwarsakan): Promise<HasilKedaluwarsakan>;
  /**
   * Grup belum final (DIBUKA/AKTIF/TAGIHAN_TERBIT/CUT_OFF/DITAHAN) yang slotnya sudah lewat
   * `cut_off + tenggang + batas` (urut cut-off, maks `batas` baris).
   */
  grupTertahan(
    sekarang: Date,
    tenggangDetik: number,
    batasMenit: number,
    batas: number,
  ): Promise<GrupTertahan[]>;
}

// ---- Alert (T-010 §4.3) ----

export type KodeAlertTtl =
  | "TTL_XENDIT"
  | "TTL_KONFIGURASI"
  | "TTL_DATA_TIDAK_KONSISTEN"
  | "TTL_EVALUASI_GRUP_GAGAL"
  | "CUTOFF_TERTAHAN"
  // T-040 (T-010 §4.2 J-06 tambahan / J-08).
  | "PICKING_BELUM_TERKIRIM"
  | "DAFTAR_ANTAR_SIAP"
  // T-052c: pesanan individu tidak bisa masuk picking (data rusak / slot sudah lewat / galat berulang).
  | "PESANAN_INDIVIDU_PERLU_TINJAUAN"
  // T-042 (J-11 KPI COD mingguan): tidak ada versi ambang sah untuk minggu itu / akun gagal dievaluasi.
  | "KPI_COD_TANPA_AMBANG"
  | "KPI_COD_GAGAL"
  | "KPI_COD_GAGAL_BERULANG"
  // T-059 (audit T-046 #7): timpaan modal aktif di bawah modal Gudang terkini — laporan harian, tanpa perubahan.
  | "TIMPAAN_DI_BAWAH_MODAL_GUDANG"
  // T-078a (CB-7): config/lokasi.json ≠ DB (rencana sinkron kering tidak kosong) — sekali per hari WIB.
  | "LOKASI_BELUM_DISINKRON"
  // T-078b: admin operasional_gudang tanpa cakupan membuka rute GUDANG — sekali per hari WIB per admin.
  | "ADMIN_TANPA_CAKUPAN";

export interface PermintaanAlert {
  readonly kode: KodeAlertTtl;
  readonly refJenis:
    "invoice" | "grup" | "konfigurasi" | "slot" | "kpi_cod" | "timpaan" | "lokasi" | "admin";
  readonly ref: string;
  /** Identitas jendela dedup (mis. jam WIB atau `w{n}`); satu alert per (kode, ref, jendela). */
  readonly jendela: string;
  /**
   * R3 (badai alert): bila diisi, (kode, ref, jendela) hanya dicatat sebagai RINCIAN; `true` dikembalikan
   * hanya untuk alert AGREGAT pertama per (kode, jendelaAgregat) dengan ref global + jumlah ref. Rincian
   * per ref cukup level warn di log.
   */
  readonly jendelaAgregat?: string;
  /** Data tanpa PII/nominal (status, alasan, hitungan). */
  readonly data?: Readonly<Record<string, string | number | boolean | null>>;
}

/** Simpan alert sekali per (kode, ref, jendela). `true` = baru (pemanggil mengirim ke kanal alert). */
export type PencatatAlert = (a: PermintaanAlert) => Promise<boolean>;

/** Jam WIB `YYYY-MM-DDTHH+07` sebagai jendela alert per jam (T-010 §4.3 `jam_WIB`). */
export function jamWibAlert(t: Date): string {
  return `${new Date(t.getTime() + 7 * 3_600_000).toISOString().slice(0, 13)}+07`;
}

/**
 * Jendela alert CUTOFF_TERTAHAN: `w0` mulai tepat di `mulai`, lalu `w1`, `w2`, … tiap `jendelaMenit`.
 * null = belum melewati `mulai`.
 */
export function jendelaSejak(mulai: Date, sekarang: Date, jendelaMenit: number): string | null {
  const lewat = sekarang.getTime() - mulai.getTime();
  if (lewat < 0) return null;
  return `w${String(Math.floor(lewat / (jendelaMenit * MENIT_MS)))}`;
}

// ---- Use case ----

/** Lease `job_run(ttl:{invoice_id})` (T-010 §4.2: batas waktu job 120 dtk). */
export const LEASE_TTL_MS = 120_000;
/** GET gagal setelah tagihan lewat batas sekian lama → alert `TTL_XENDIT` (≈ retry pg-boss habis). */
export const AMBANG_ALERT_TTL_XENDIT_MS = 5 * MENIT_MS;
/** Putaran GET → konfirmasi → baca ulang per eksekusi (status gateway berubah di tengah). */
const MAKS_PUTARAN_PERIKSA = 3;

export type HasilTtl =
  | { readonly hasil: "KONFIGURASI_KOSONG" | "LEASE_TIDAK_DIDAPAT" | "BELUM_WAKTUNYA" }
  | { readonly hasil: "DILEWATI"; readonly status: string }
  | { readonly hasil: "TINJAUAN_NOMINAL" | "PERLU_ULANG" | "DATA_TIDAK_KONSISTEN" }
  /** GET menemukan PAID / status final → jalur T-030; tagihan tidak lagi DITERBITKAN. */
  | { readonly hasil: "LUNAS_LEWAT_GET"; readonly status: string }
  | ({ readonly hasil: "KEDALUWARSA" } & Omit<
      Extract<HasilKedaluwarsakan, { jenis: "KEDALUWARSA" }>,
      "jenis"
    >);

/** Peristiwa log terstruktur: hanya kode & ID (tanpa nominal/PII). */
export interface PeristiwaTtl {
  readonly kode:
    | "TTL_GET_GAGAL"
    | "TTL_GET_FINAL"
    | "TTL_TUTUP_GAGAL"
    | "TTL_HASIL"
    | "TTL_KONFIGURASI_KOSONG"
    | "TTL_LEASE_GAGAL"
    | "TTL_DATA_TIDAK_KONSISTEN"
    | "TTL_EVALUASI_GRUP_GAGAL"
    | "TTL_KUNCI_SIBUK";
  readonly invoiceId?: string;
  readonly pembayaranId?: string;
  readonly keterangan?: string;
  readonly alert?: boolean;
}

/** Bagian LayananKonfirmasi (T-030) yang dipakai ulang: J-13 `cek` = jalur webhook tanpa event. */
export interface KonfirmasiUntukTtl {
  cek(pembayaranId: string): Promise<HasilCek>;
}

export interface DepLayananTtl {
  readonly repo: RepoTtl;
  readonly gateway: Pick<PaymentGateway, "cekStatus" | "kedaluwarsakan">;
  readonly konfirmasi: KonfirmasiUntukTtl;
  readonly alert: PencatatAlert;
  readonly pemegang: string;
  readonly jam?: () => Date;
  readonly catat?: (p: PeristiwaTtl) => void;
  /** Jam monoton untuk anggaran waktu (bawaan `performance.now`-setara `Date.now`). */
  readonly jamMs?: () => number;
  /** Anggaran total panggilan gateway per eksekusi, di bawah `expireInSeconds` 120 antrean. */
  readonly anggaranMs?: number;
}

/** Anggaran bawaan panggilan gateway per eksekusi J-01 (batas job 120 dtk, sisakan ruang transaksi). */
export const ANGGARAN_GATEWAY_TTL_MS = 80_000;

export class LayananTtl {
  readonly #d: DepLayananTtl;
  readonly #jam: () => Date;

  readonly #jamMs: () => number;

  constructor(d: DepLayananTtl) {
    this.#d = d;
    this.#jam = d.jam ?? (() => new Date());
    this.#jamMs = d.jamMs ?? (() => Date.now());
  }

  /** Penanda anggaran per eksekusi: true = habis, hentikan sebelum panggilan gateway berikutnya. */
  #anggaran(): () => boolean {
    const mulai = this.#jamMs();
    const batas = this.#d.anggaranMs ?? ANGGARAN_GATEWAY_TTL_MS;
    return () => this.#jamMs() - mulai > batas;
  }

  /** Konfigurasi sah atau null (+ alert sekali per jam). */
  async konfigurasi(): Promise<KonfigurasiTtl | null> {
    const k = bacaKonfigurasiTtl(await this.#d.repo.konfigurasi());
    if (k === null) {
      // Level alert hanya bila pencatat menyatakan BARU (dedup per jam), selain itu cukup peringatan (R1).
      const baru = await this.#d.alert({
        kode: "TTL_KONFIGURASI",
        refJenis: "konfigurasi",
        ref: `${KUNCI_KONFIG_TTL.ttlMenit}|${KUNCI_KONFIG_TTL.tenggangDetik}`,
        jendela: jamWibAlert(this.#jam()),
      });
      this.#catat({ kode: "TTL_KONFIGURASI_KOSONG", alert: baru });
    }
    return k;
  }

  /** Sapu tiap menit: tagihan jatuh tempo → antrean per tagihan. Konfigurasi kosong → tidak ada apa pun. */
  async sapu(kirim: (invoiceId: string) => Promise<void>, batas = 500): Promise<number> {
    const k = await this.konfigurasi();
    if (k === null) return 0;
    const daftar = await this.#d.repo.sapuJatuhTempo(this.#jam(), k.tenggangDetik, batas);
    for (const t of daftar) await kirim(t.invoiceId);
    return daftar.length;
  }

  /**
   * J-01 untuk satu tagihan. Galat gateway pada GET dilempar (pg-boss mengulang dengan backoff); tagihan
   * TIDAK pernah dikedaluwarsakan tanpa jawaban gateway untuk setiap pembayaran MENUNGGU.
   */
  async proses(invoiceIdMentah: string, idJob?: string): Promise<HasilTtl> {
    const invoiceId = uuid(invoiceIdMentah);
    const k = await this.konfigurasi();
    if (k === null) return { hasil: "KONFIGURASI_KOSONG" };
    const kunci = kunciJobTtl(invoiceId);
    // R3: pemegang lease = proses + id job pg-boss (dua job paralel di satu proses tidak berbagi lease).
    const pemegang = idJob ? `${this.#d.pemegang}:${idJob.slice(0, 64)}` : this.#d.pemegang;
    const lease = await this.#d.repo.ambilLease(kunci, pemegang, this.#jam(), LEASE_TTL_MS);
    if (lease === null) return { hasil: "LEASE_TIDAK_DIDAPAT" };
    let akhir: "SELESAI" | "LEPAS" = "LEPAS";
    try {
      const h = await this.#prosesDalamLease(invoiceId, k);
      if (h.hasil === "DILEWATI" || h.hasil === "KEDALUWARSA" || h.hasil === "LUNAS_LEWAT_GET") {
        akhir = "SELESAI";
      }
      this.#catat({ kode: "TTL_HASIL", invoiceId, keterangan: h.hasil });
      return h;
    } finally {
      // Galat mengakhiri lease tidak boleh menutupi hasil/galat utama: lease habis sendiri (120 dtk).
      await this.#d.repo.akhiriLease(kunci, pemegang, this.#jam(), akhir).catch((e: unknown) => {
        this.#catat({
          kode: "TTL_LEASE_GAGAL",
          invoiceId,
          keterangan: e instanceof Error ? e.name : "GalatLain",
        });
      });
    }
  }

  async #prosesDalamLease(invoiceId: string, k: KonfigurasiTtl): Promise<HasilTtl> {
    const waktuHabis = this.#anggaran();
    /** Jalur konfirmasi T-030 sudah dijalankan J-01 ini (label LUNAS_LEWAT_GET hanya bila benar, R2). */
    let konfirmasiDijalankan = false;
    /** R3: tutup gateway menjawab TIDAK_AKTIF tetapi GET tetap menunggu (loop senyap). */
    let tidakAktif = 0;
    let terakhir: RingkasanTtl | null = null;
    for (let putaran = 0; putaran < MAKS_PUTARAN_PERIKSA; putaran++) {
      const r = await this.#d.repo.ringkasan(invoiceId);
      terakhir = r;
      const pra = putuskanPraTtl(r, this.#jam(), k);
      switch (pra.jenis) {
        case "DILEWATI":
          return konfirmasiDijalankan && pra.status === "LUNAS"
            ? { hasil: "LUNAS_LEWAT_GET", status: pra.status }
            : { hasil: "DILEWATI", status: pra.status };
        case "BELUM_WAKTUNYA":
          return { hasil: "BELUM_WAKTUNYA" };
        case "TINJAUAN_NOMINAL":
          return { hasil: "TINJAUAN_NOMINAL" };
        case "DATA_TIDAK_KONSISTEN": {
          const baru = await this.#d.alert({
            kode: "TTL_DATA_TIDAK_KONSISTEN",
            refJenis: "invoice",
            ref: invoiceId,
            // Sekali per tagihan (bukan per jam): data rusak tidak membaik sendiri.
            jendela: "sekali",
            jendelaAgregat: jamWibAlert(this.#jam()),
            data: { alasan: "JUMLAH_RP_TIDAK_AMAN" },
          });
          this.#catat({ kode: "TTL_DATA_TIDAK_KONSISTEN", invoiceId, alert: baru });
          return { hasil: "DATA_TIDAK_KONSISTEN" };
        }
        case "PERIKSA":
          break;
      }
      if (r === null) return { hasil: "DILEWATI", status: "TIDAK_ADA" };
      const periksa = await this.#periksaGateway(r, pra.menunggu, k, waktuHabis);
      if (periksa === "BACA_ULANG_KONFIRMASI") konfirmasiDijalankan = true;
      if (periksa === "BACA_ULANG") tidakAktif++;
      if (periksa === "BACA_ULANG" || periksa === "BACA_ULANG_KONFIRMASI") continue;
      if (periksa === "WAKTU_HABIS") return { hasil: "PERLU_ULANG" };
      const h = await this.#d.repo.kedaluwarsakan({
        invoiceId,
        sekarang: this.#jam(),
        tenggangDetik: k.tenggangDetik,
        diperiksa: periksa.diperiksa,
        gagalDitutup: periksa.gagalDitutup,
      });
      switch (h.jenis) {
        case "PERLU_ULANG":
          continue;
        case "KUNCI_SIBUK":
          this.#catat({ kode: "TTL_KUNCI_SIBUK", invoiceId });
          return { hasil: "PERLU_ULANG" };
        case "DILEWATI":
          return { hasil: "DILEWATI", status: h.status };
        case "BELUM_WAKTUNYA":
        case "TINJAUAN_NOMINAL":
          return { hasil: h.jenis };
        case "KEDALUWARSA":
          if (h.grup.jenis === "GAGAL") {
            // R3: kedaluwarsa tetap berlaku, tetapi evaluasi grup (K-12) gagal → alert, bukan hanya log_audit.
            const baru = await this.#d.alert({
              kode: "TTL_EVALUASI_GRUP_GAGAL",
              refJenis: "grup",
              ref: h.grupId ?? invoiceId,
              jendela: jamWibAlert(this.#jam()),
              jendelaAgregat: jamWibAlert(this.#jam()),
              data: { kelas: h.grup.kelas },
            });
            this.#catat({
              kode: "TTL_EVALUASI_GRUP_GAGAL",
              invoiceId,
              keterangan: h.grup.kelas,
              alert: baru,
            });
          }
          return {
            hasil: "KEDALUWARSA",
            grupId: h.grupId,
            saldoBalikRp: h.saldoBalikRp,
            saldoBalikDitahan: h.saldoBalikDitahan,
            pesertaDikeluarkan: h.pesertaDikeluarkan,
            grup: h.grup,
          };
      }
    }
    if (tidakAktif > 0 && terakhir !== null) {
      // R3: tutup terus TIDAK_AKTIF padahal GET menunggu → alert bila sudah lewat ambang (bukan loop senyap).
      await this.#alertGetGagal(terakhir, "", "TIDAK_AKTIF_BERULANG", k);
    }
    return { hasil: "PERLU_ULANG" };
  }

  /**
   * Langkah 2–4. `BACA_ULANG` = status gateway final / berubah → jalur konfirmasi T-030 sudah dijalankan,
   * baca ringkasan lagi sebelum memutuskan.
   */
  async #periksaGateway(
    r: RingkasanTtl,
    menunggu: readonly PembayaranTtl[],
    k: KonfigurasiTtl,
    waktuHabis: () => boolean,
  ): Promise<
    | "BACA_ULANG"
    | "BACA_ULANG_KONFIRMASI"
    | "WAKTU_HABIS"
    | { readonly diperiksa: string[]; readonly gagalDitutup: TagihanGagalDitutup[] }
  > {
    const diperiksa: string[] = [];
    const gagalDitutup: TagihanGagalDitutup[] = [];
    for (const p of menunggu) {
      if (waktuHabis()) return "WAKTU_HABIS";
      let h;
      try {
        h = await this.#d.gateway.cekStatus({ pembayaranId: p.id, xenditRef: p.xenditRef });
        if (!h.ditemukan && !h.pasti) {
          // R1 (probe P6a): 404 GET per ref / pencarian tidak tersedia = TIDAK TAHU, bukan "tidak ada".
          // Pembeli bisa saja sudah membayar tepat waktu → galat sementara, job diulang + alert TTL_XENDIT.
          throw new GalatGateway(
            "RESPONS_TIDAK_VALID",
            "status pembayaran di gateway tidak diketahui (tidak ditemukan, tidak pasti)",
          );
        }
        if (h.ditemukan && h.externalId !== p.id) {
          // R3: jawaban untuk pembayaran lain → tidak bisa dipakai untuk memutuskan.
          throw new GalatGateway("RESPONS_TIDAK_VALID", "external_id gateway tidak cocok");
        }
        if (h.ditemukan && h.statusNormal === "LAINNYA") {
          // R3: AUTHORIZED/PENDING dsb. bukan "masih menunggu dibayar": jangan tutup & kedaluwarsakan.
          throw new GalatGateway("RESPONS_TIDAK_VALID", "status gateway belum final (LAINNYA)");
        }
      } catch (e) {
        if (e instanceof GalatGateway) await this.#alertGetGagal(r, p.id, e.kode, k);
        throw e;
      }
      const konf = nilaiHasilCek({ ...p, invoiceId: r.invoiceId }, h);
      if (konf === null) {
        // Jawaban "tidak ada" yang PASTI (pencarian reference_id sah, daftar kosong): tidak ada tagihan
        // gateway yang bisa dibayar → aman dikedaluwarsakan. Tetap catat permintaan tutup berbasis
        // reference_id (outbox) agar rekonsiliasi memeriksa ulang bila tagihan muncul belakangan.
        diperiksa.push(p.id);
        gagalDitutup.push({ pembayaranId: p.id, xenditRef: null });
        continue;
      }
      if (statusFinal(konf.status)) {
        // PAID/EXPIRED/FAILED → keputusan §6.2 lewat jalur yang sama dengan webhook (J-13). GET diulang di
        // dalam `cek` (sumber kebenaran tetap gateway); galat dilempar → job diulang.
        this.#catat({
          kode: "TTL_GET_FINAL",
          invoiceId: r.invoiceId,
          pembayaranId: p.id,
          keterangan: konf.status,
        });
        if (waktuHabis()) return "WAKTU_HABIS";
        await this.#d.konfirmasi.cek(p.id);
        return "BACA_ULANG_KONFIRMASI";
      }
      // Hanya MENUNGGU yang lanjut ke tutup & kedaluwarsa (R3; LAINNYA sudah ditolak di atas).
      if (konf.status !== "MENUNGGU") {
        throw new GalatGateway("RESPONS_TIDAK_VALID", "status gateway tidak dikenal");
      }
      // Masih menunggu di gateway → tutup QR/VA (§7 langkah 4).
      const ref = p.xenditRef ?? (h.ditemukan ? h.xenditRef : null);
      if (ref !== null) {
        if (waktuHabis()) return "WAKTU_HABIS";
        try {
          await this.#d.gateway.kedaluwarsakan({ pembayaranId: p.id, xenditRef: ref });
        } catch (e) {
          if (!(e instanceof GalatGateway)) throw e;
          if (e.kode === "TIDAK_AKTIF") {
            // Status berubah di antara GET dan tutup (mis. baru dibayar): periksa ulang.
            this.#catat({
              kode: "TTL_TUTUP_GAGAL",
              invoiceId: r.invoiceId,
              pembayaranId: p.id,
              keterangan: e.kode,
            });
            return "BACA_ULANG";
          }
          this.#catat({
            kode: "TTL_TUTUP_GAGAL",
            invoiceId: r.invoiceId,
            pembayaranId: p.id,
            keterangan: e.kode,
          });
          gagalDitutup.push({ pembayaranId: p.id, xenditRef: ref });
        }
      }
      diperiksa.push(p.id);
    }
    return { diperiksa, gagalDitutup };
  }

  async #alertGetGagal(
    r: RingkasanTtl,
    pembayaranId: string,
    kode: string,
    k: KonfigurasiTtl,
  ): Promise<void> {
    const sekarang = this.#jam();
    const lewat = sekarang.getTime() - batasTtl(r.kedaluwarsaPada, k.tenggangDetik).getTime();
    const baru =
      lewat >= AMBANG_ALERT_TTL_XENDIT_MS &&
      (await this.#d.alert({
        kode: "TTL_XENDIT",
        refJenis: "invoice",
        ref: r.invoiceId,
        jendela: jamWibAlert(sekarang),
        jendelaAgregat: jamWibAlert(sekarang),
        data: { kodeGalat: kode },
      }));
    this.#catat({
      kode: "TTL_GET_GAGAL",
      invoiceId: r.invoiceId,
      pembayaranId,
      keterangan: kode,
      alert: baru,
    });
  }

  #catat(p: PeristiwaTtl): void {
    try {
      this.#d.catat?.(p);
    } catch {
      // Log tidak boleh menggagalkan alur uang.
    }
  }
}

// ---- CUTOFF_TERTAHAN (T-023 §8, T-010 J-05) ----

/** Grup yang belum final setelah cut-off (dibaca repo, tanpa kunci). */
export interface GrupTertahan {
  readonly grupId: string;
  readonly status: string;
  /** MENUNGGU_TAGIHAN (tagihan DITERBITKAN / peserta MENUNGGU_BAYAR), DITAHAN, atau BELUM_FINAL. */
  readonly alasan: "MENUNGGU_TAGIHAN" | "DITAHAN" | "BELUM_FINAL";
  /**
   * Alasan tahan grup (`grup.alasan_status`, mis. `HARGA_TIDAK_TERSEDIA`, `DI_BAWAH_MODAL`) bila DITAHAN;
   * null untuk status lain (T-059, tindak lanjut T-023b: admin langsung tahu sebab tanpa membuka grup).
   */
  readonly alasanTahan: string | null;
  readonly cutOffPada: Date;
}

export interface OpsiCutoffTertahan {
  /** Batas sesudah `cut_off + tenggang` (env `CUTOFF_TERTAHAN_MENIT`, DEFAULT 5, T-010 J-05). */
  readonly batasMenit: number;
  /** Alert diulang sekali per jendela per grup (env `CUTOFF_TERTAHAN_JENDELA_MENIT`, DEFAULT 60). */
  readonly jendelaMenit: number;
}

/** Saat alert pertama: `cut_off + tenggang + batas`. */
export function mulaiAlertTertahan(
  cutOffPada: Date,
  tenggangDetik: number,
  batasMenit: number,
): Date {
  return new Date(cutOffPada.getTime() + tenggangDetik * 1_000 + batasMenit * MENIT_MS);
}

export interface HasilAlertTertahan {
  readonly diperiksa: number;
  readonly dikirim: number;
}

/**
 * Alert `CUTOFF_TERTAHAN`: sekali per grup per jendela. Konfigurasi tenggang kosong → dianggap 0 (alert
 * lebih awal = arah aman; tagihan tetap tidak dikedaluwarsakan tanpa konfigurasi).
 */
export async function alertCutoffTertahan(d: {
  readonly repo: Pick<RepoTtl, "konfigurasi" | "grupTertahan">;
  readonly alert: PencatatAlert;
  readonly opsi: OpsiCutoffTertahan;
  readonly jam?: () => Date;
  readonly kirim?: (g: GrupTertahan) => void;
  readonly batas?: number;
}): Promise<HasilAlertTertahan> {
  const sekarang = (d.jam ?? (() => new Date()))();
  const k = bacaKonfigurasiTtl(await d.repo.konfigurasi());
  const tenggang = k?.tenggangDetik ?? 0;
  const daftar = await d.repo.grupTertahan(sekarang, tenggang, d.opsi.batasMenit, d.batas ?? 500);
  let dikirim = 0;
  for (const g of daftar) {
    const jendela = jendelaSejak(
      mulaiAlertTertahan(g.cutOffPada, tenggang, d.opsi.batasMenit),
      sekarang,
      d.opsi.jendelaMenit,
    );
    if (jendela === null) continue;
    const baru = await d.alert({
      kode: "CUTOFF_TERTAHAN",
      refJenis: "grup",
      ref: g.grupId,
      jendela,
      jendelaAgregat: jamWibAlert(sekarang),
      data: { status: g.status, alasan: g.alasan, alasanTahan: g.alasanTahan },
    });
    if (baru) {
      dikirim++;
      d.kirim?.(g);
    }
  }
  return { diperiksa: daftar.length, dikirim };
}
