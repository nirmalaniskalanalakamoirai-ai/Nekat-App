// Use case checkout grup (T-033b): pratinjau tagihan, pilih tujuan (LG-01), tombol Siap (K-22), dan
// penerbitan tagihan. Spesifikasi: docs/spec/T-033b-checkout-tagihan.md.
// T-069: dipindah dari apps/api ke paket bersama `@nekat/aplikasi` agar worker J-04 (terbit otomatis K-39)
// memanggil penerbitan yang SAMA (`terbitkanOtomatis` → `repo.terbitkan` mode otomatis).
//
// Alur terbit: baca data grup (tanpa kunci) → snapshot katalog gudang grup (harga engine T-020, PG-6) →
// ongkir grup O-03 (T-031, jarak & tarif di luar transaksi) → aturan promo T-032 → `susunTagihanGrup`
// (domain murni) → `repo.terbitkan` (SATU transaksi berkunci; sidik data wajib sama). Diulang dari awal
// bila data berubah (`RencanaBasi`), reservasi promo gagal (`UlangiTanpaPromo`, dihitung ulang tanpa
// aturan itu), atau deadlock (40P01/40001). Klien tidak pernah mengirim harga, berat, ongkir, atau nominal.
import { createHmac } from "node:crypto";
import {
  alihkanKeDropPoint,
  GalatCheckout,
  galatGrup,
  hitungOngkir,
  jarakGarisLurusMeter,
  kelasGalatCheckoutOtomatis,
  pilihDropPointPengalihan,
  TERBIT_OTOMATIS_MAKS_DETIK,
  TERBIT_OTOMATIS_MAKS_PERCOBAAN,
  kunciTerbitBawaan,
  rangkumMuatanGrup,
  sidikCheckout,
  sidikIsiCheckout,
  susunTagihanGrup,
  type CaraBayar,
  type DropPointPengalihan,
  type HasilSusunTagihan,
  type KelasGalatTerbitOtomatis,
  type KonfigArmada,
  type KonfigurasiHarga,
  type MuatanPesertaAntar,
  type SatuanPerId,
  type SumberJarak,
  type TujuanKirim,
} from "@nekat/domain";
import {
  RencanaBasi,
  UlangiTanpaPromo,
  type AlasanBatalJ04,
  type DataCheckout,
  type HasilTerbit,
  type RepoCheckout,
} from "@nekat/db";
import { keRupiah, type KonfigLokasi } from "@nekat/shared";
import type { LayananKatalog } from "./katalog.js";

/** Snapshot katalog gagal dimuat (H14) → 503. */
export class GalatKatalogCheckout extends Error {
  constructor(options?: { cause?: unknown }) {
    super("katalog tidak tersedia", options);
    this.name = "GalatKatalogCheckout";
  }
}

export interface OpsiLayananCheckout {
  readonly repo: RepoCheckout;
  /** `snapshot` (cache) untuk pratinjau & Siap; `snapshotSegar` (tanpa cache) WAJIB untuk penerbitan. */
  readonly katalog: Pick<LayananKatalog, "snapshot" | "snapshotSegar">;
  /** Konfigurasi engine harga yang SAMA dengan katalog (φ PPN, versi harga). */
  readonly konfigurasiHarga: KonfigurasiHarga;
  readonly lokasi: KonfigLokasi;
  /** P-10: batas umur data modal (menit) saat terbit; null = sumber local (tidak dicek). */
  readonly batasUsiaModalMenit: number | null;
  readonly jarak: SumberJarak;
  /**
   * Kunci HMAC `baris_invoice.versi_harga` (engine-harga §7: HMAC-SHA256 dengan kunci server dari env,
   * env `VERSI_HARGA_KUNCI`). Wajib; tanpa kunci layanan tidak dibuat (rute 503).
   */
  readonly kunciVersiHarga: string;
  readonly sekarang?: () => Date;
  /** Jeda antar-percobaan ulang (ms); tes memakai 0. */
  readonly jedaUlangMs?: number;
}

export interface OngkirGrup {
  readonly ongkirRp: number;
  readonly audit: Record<string, unknown>;
}

export type HasilPratinjau = {
  readonly data: DataCheckout;
  readonly susun: HasilSusunTagihan;
  readonly saldoRp: number;
  readonly akunId: string;
} | null;

/** Batas percobaan ulang satu permintaan terbit (teknis). */
const PERCOBAAN_MAKS = 4;

/** T-069: hasil penerbitan otomatis J-04 (tanpa PII/nominal). */
export type HasilTerbitOtomatis =
  | {
      readonly jenis: "TERBIT";
      readonly hasil: HasilTerbit;
      readonly dikeluarkan: number;
      readonly dialihkanO08: number;
      readonly percobaan: number;
    }
  | {
      readonly jenis: "BATAL";
      readonly alasan: AlasanBatalJ04;
      /** Kode galat terakhir (TERBIT_OTOMATIS_GAGAL) atau syarat (KURANG_AKUN). */
      readonly kodeGalat: string | null;
      readonly dikeluarkan: number;
      readonly percobaan: number;
    }
  /** Keadaan grup berubah / belum waktunya: tanpa efek. */
  | { readonly jenis: "DILEWATI"; readonly sebab: string };

export interface OpsiTerbitOtomatis {
  /** N-07: anggaran retry di dalam satu run (ms). Bawaan & maksimum 60 dtk. */
  readonly maksMs?: number;
  /** N-07: maksimum percobaan (bawaan 3). */
  readonly maksPercobaan?: number;
  /** Jeda antar-percobaan (ms); bawaan 10 dtk × urutan, dipotong sisa anggaran. Tes memakai 0. */
  readonly jedaMs?: number;
}

/** Galat yang layak diulang di dalam satu run (H14 / data basi / DB sementara). */
function kelasGalatOtomatis(e: unknown): KelasGalatTerbitOtomatis {
  if (e instanceof GalatCheckout) return kelasGalatCheckoutOtomatis(e);
  if (e instanceof GalatKatalogCheckout || e instanceof RencanaBasi) return "SEMENTARA";
  if (e instanceof UlangiTanpaPromo) return "SEMENTARA";
  // Galat DB/jaringan (deadlock, lock_timeout, koneksi putus) atau tak dikenal: sementara — habis anggaran →
  // BATAL TERBIT_OTOMATIS_GAGAL (N-07). Galat bisnis grup (GalatGrup) tidak muncul di jalur ini.
  return "SEMENTARA";
}

function kodeGalat(e: unknown): string {
  if (e instanceof GalatCheckout) return e.kode;
  if (e instanceof GalatKatalogCheckout) return "KATALOG_TIDAK_TERSEDIA";
  const pg = kodePg(e);
  return pg === null ? "GALAT_TEKNIS" : `PG_${pg}`;
}

function kodePg(err: unknown): string | null {
  let e: unknown = err;
  for (let i = 0; i < 4 && typeof e === "object" && e !== null; i++) {
    const kode = (e as { code?: unknown }).code;
    if (typeof kode === "string" && /^[0-9A-Z]{5}$/.test(kode)) return kode;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

const tolakOngkir = (kodeOngkir: string): never => {
  throw new GalatCheckout("ONGKIR_TIDAK_TERSEDIA", { kodeOngkir });
};

/**
 * Muatan satu tujuan antar rumah (T-031): berat Σ (gram), unit terberat, jarak gudang penerima → titik alamat.
 * Dipakai checkout grup (per peserta) dan pesanan individu (T-051). Koordinat tidak pernah dicatat.
 */
export async function muatanSatuTujuan(
  lokasi: KonfigLokasi,
  jarak: SumberJarak,
  gudangKode: string | null,
  titik: { readonly lat: number; readonly lng: number } | null,
  baris: readonly {
    readonly satuanJualId: string;
    readonly qty: number;
    readonly beratGram: number | null;
  }[],
): Promise<Omit<MuatanPesertaAntar, "pesertaId">> {
  const asal = lokasi.gudang.find((g) => g.kode === gudangKode);
  if (!asal) tolakOngkir("ZONA_BELUM_DIATUR");
  if (titik === null) tolakOngkir("ALAMAT_BUTUH_TITIK");
  let berat = 0n;
  let terberat = 0;
  for (const b of baris) {
    if (b.beratGram === null)
      throw new GalatCheckout("PRODUK_TIDAK_TAYANG", { satuanJualIds: [b.satuanJualId] });
    if (b.beratGram === 0) tolakOngkir("BERAT_BELUM_DIISI");
    berat += BigInt(b.beratGram) * BigInt(b.qty);
    terberat = Math.max(terberat, b.beratGram);
  }
  let jarakMeter = Number.NaN;
  try {
    jarakMeter = await jarak.jarakMeter(
      { lat: asal?.lat ?? Number.NaN, lng: asal?.lng ?? Number.NaN },
      titik ?? { lat: Number.NaN, lng: Number.NaN },
    );
  } catch {
    // Pesan galat tidak diteruskan (bisa memuat koordinat).
    tolakOngkir("JARAK_TIDAK_TERSEDIA");
  }
  if (!Number.isSafeInteger(jarakMeter) || jarakMeter < 0) tolakOngkir("JARAK_TIDAK_TERSEDIA");
  if (berat > BigInt(Number.MAX_SAFE_INTEGER)) throw new GalatCheckout("NOMINAL_TIDAK_VALID");
  return { beratGram: Number(berat), beratUnitTerberatGram: terberat, jarakMeter };
}

/** O-03/CK-02: satu kiriman (berat Σ, jarak terjauh) → ongkir armada terkecil yang cukup (T-031). */
export function ongkirDariMuatan(
  muatan: readonly MuatanPesertaAntar[],
  armada: readonly KonfigArmada[],
  namaSumberJarak: string,
): OngkirGrup {
  const r = rangkumMuatanGrup(muatan);
  if (r === null) return tolakOngkir("INPUT_TIDAK_VALID");
  const h = hitungOngkir({ caraKirim: "ANTAR_RUMAH", ...r, armada });
  if (!h.ok) return tolakOngkir(h.kode);
  if (h.caraKirim !== "ANTAR_RUMAH") return tolakOngkir("INPUT_TIDAK_VALID");
  return {
    ongkirRp: h.ongkirRp,
    audit: {
      pesertaAntar: muatan.length,
      sumberJarak: namaSumberJarak,
      beratGram: h.beratGram,
      armada: h.muatan.map((x) => ({ kode: x.armadaKode, jumlahUnit: x.jumlahUnit })),
      // O-01: pecahan < Rp1 dibuang (pembeli diuntungkan), dicatat per-seribu rupiah.
      sisaPecahanPer1000: h.sisaPecahanPer1000.toString(),
    },
  };
}

export class LayananCheckout {
  readonly #o: OpsiLayananCheckout;
  readonly #sekarang: () => Date;

  constructor(o: OpsiLayananCheckout) {
    if (o.kunciVersiHarga.length < 32) throw new Error("VERSI_HARGA_KUNCI minimal 32 karakter");
    this.#o = o;
    this.#sekarang = o.sekarang ?? (() => new Date());
  }

  /** `hv1:` + 16 hex HMAC-SHA256 (tidak bisa ditebak ulang dari modal; tidak dikirim ke klien). */
  #versi = (kanonik: string): string =>
    `hv1:${createHmac("sha256", this.#o.kunciVersiHarga).update(kanonik).digest("hex").slice(0, 16)}`;

  async #satuan(gudangId: string, segar = false): Promise<SatuanPerId> {
    try {
      const k = this.#o.katalog;
      return (await (segar ? k.snapshotSegar(gudangId) : k.snapshot(gudangId))).satuanPerId;
    } catch (err) {
      throw new GalatKatalogCheckout({ cause: err });
    }
  }

  /**
   * O-03 + CK-02: ongkir satu kiriman untuk semua peserta antar rumah berbarang (berat Σ, jarak terjauh
   * dari gudang penerima grup). 0 bila tidak ada peserta antar. Koordinat tidak pernah dicatat.
   */
  async ongkirGrup(data: DataCheckout): Promise<OngkirGrup> {
    const antar = new Set(
      data.peserta
        .filter((p) => p.caraKirim === "ANTAR_RUMAH" && p.baris.some((b) => b.qty > 0))
        .map((p) => p.pesertaId),
    );
    if (antar.size === 0) return { ongkirRp: 0, audit: { pesertaAntar: 0 } };
    const tolak = (kodeOngkir: string): never => {
      throw new GalatCheckout("ONGKIR_TIDAK_TERSEDIA", { kodeOngkir });
    };
    const d = await this.#o.repo.dataOngkir(data.grup.id);
    if (!this.#o.lokasi.gudang.some((g) => g.kode === d.gudangKode)) tolak("ZONA_BELUM_DIATUR");
    const muatan: MuatanPesertaAntar[] = [];
    for (const p of d.peserta) {
      if (!antar.has(p.pesertaId)) continue;
      if (!p.zonaCocok) tolak("ZONA_BERBEDA");
      muatan.push({
        pesertaId: p.pesertaId,
        ...(await muatanSatuTujuan(this.#o.lokasi, this.#o.jarak, d.gudangKode, p.titik, p.baris)),
      });
    }
    if (muatan.length !== antar.size) tolak("TUJUAN_TIDAK_VALID");
    return ongkirDariMuatan(muatan, d.armada, this.#o.jarak.nama);
  }

  async #susun(
    data: DataCheckout,
    satuan: SatuanPerId,
    ongkirGrupRp: number,
    dikecualikan: ReadonlySet<string>,
  ): Promise<{ susun: HasilSusunTagihan; batasBawahBp: number | null }> {
    const promo = await this.#o.repo.promo(data.peserta.map((p) => p.akunId));
    const susun = susunTagihanGrup({
      grup: {
        id: data.grup.id,
        zonaId: data.grup.zonaId,
        minAkun: data.grup.minAkun,
        hostAkunId: data.grup.hostAkunId,
      },
      peserta: data.peserta,
      satuan,
      konfig: {
        minTotalRp: data.konfig.minTotalRp,
        biayaAdminRp: data.konfig.biayaAdminRp === null ? null : keRupiah(data.konfig.biayaAdminRp),
        harga: this.#o.konfigurasiHarga,
        promo: { batasBawahBp: promo.konfig.batasBawahBp },
        batasUsiaModalMenit: this.#o.batasUsiaModalMenit,
      },
      promo: {
        diskon: promo.diskon,
        gratisOngkir: promo.gratisOngkir,
        pemakaianAkun: promo.pemakaianAkun,
        dikecualikan,
      },
      ongkirGrupRp,
      sekarang: this.#sekarang(),
    });
    return { susun, batasBawahBp: promo.konfig.batasBawahBp };
  }

  /** Pratinjau checkout per grup untuk akun sesi. `null` = kode tidak ada / bukan peserta (404). */
  async pratinjau(akunId: string, kode: string): Promise<HasilPratinjau> {
    const data = await this.#o.repo.baca(kode, akunId);
    if (data?.tujuanSaya == null) return null;
    const satuan = await this.#satuan(data.grup.gudangId);
    let susun: HasilSusunTagihan;
    try {
      const ongkir = await this.ongkirGrup(data);
      susun = (await this.#susun(data, satuan, ongkir.ongkirRp, new Set())).susun;
    } catch (e) {
      if (!(e instanceof GalatCheckout)) throw e;
      susun = { ok: false, galat: e };
    }
    return { data, susun, saldoRp: await this.#o.repo.saldo(akunId), akunId };
  }

  tagihanSaya(grupId: string, akunId: string) {
    return this.#o.repo.tagihanSaya(grupId, akunId);
  }

  async ubahTujuan(akunId: string, kode: string, tujuan: TujuanKirim): Promise<void> {
    await this.#o.repo.ubahTujuan({ akunId, kode, tujuan, sekarang: this.#sekarang() });
  }

  /**
   * K-22 + CK-11: menekan Siap menyimpan total perkiraan tagihan akun ini (yang ia lihat di pratinjau). Saat
   * terbit saldonya hanya didebit bila totalnya tidak melebihi nilai ini. Isi grup berubah di antara hitung &
   * simpan → diulang; tetap berubah → CHECKOUT_BERUBAH.
   */
  async ubahSiap(
    akunId: string,
    kode: string,
    siap: boolean,
    pakaiSaldo: boolean,
    totalDilihatRp: number | null = null,
  ): Promise<void> {
    if (!siap) {
      await this.#o.repo.ubahSiap({
        akunId,
        kode,
        siap,
        pakaiSaldo: false,
        totalDisetujuiRp: null,
        sidikIsi: null,
        sekarang: this.#sekarang(),
      });
      return;
    }
    for (let i = 0; i < PERCOBAAN_MAKS; i++) {
      const data = await this.#o.repo.baca(kode, akunId);
      if (data?.tujuanSaya == null) throw galatGrup("GRUP_TIDAK_DITEMUKAN");
      let total: number | null = null;
      try {
        const satuan = await this.#satuan(data.grup.gudangId);
        const ongkir = await this.ongkirGrup(data);
        const h = await this.#susun(data, satuan, ongkir.ongkirRp, new Set());
        if (h.susun.ok) {
          total = h.susun.rencana.peserta.find((p) => p.akunId === akunId)?.totalRp ?? null;
        }
      } catch (e) {
        if (!(e instanceof GalatCheckout)) throw e;
      }
      // Probe R4: anggota menyetujui total yang IA LIHAT. Server tidak pernah menyimpan total lain sebagai
      // persetujuan: beda (atau tidak terhitung) → 409 dengan total terbaru agar pratinjau dimuat ulang.
      if (total === null || totalDilihatRp !== total) {
        throw new GalatCheckout(
          "CHECKOUT_BERUBAH",
          total === null ? {} : { totalTerbaruRp: total },
        );
      }
      try {
        await this.#o.repo.ubahSiap({
          akunId,
          kode,
          siap,
          pakaiSaldo,
          totalDisetujuiRp: total,
          sidikIsi: sidikIsiCheckout(data.peserta),
          sekarang: this.#sekarang(),
        });
        return;
      } catch (e) {
        if (!(e instanceof RencanaBasi)) throw e;
      }
    }
    throw new GalatCheckout("CHECKOUT_BERUBAH");
  }

  /** Terbitkan tagihan (host saja). `null` = kode tidak ada / bukan peserta (404). */
  async terbitkan(
    akunId: string,
    kode: string,
    p: {
      readonly caraBayar: CaraBayar;
      readonly pakaiSaldo: boolean;
      readonly kunci: string | null;
      /** Probe R4: total yang dilihat host (batas persetujuan, bukan dasar tagihan). */
      readonly totalDisetujuiRp: number | null;
    },
  ): Promise<HasilTerbit | null> {
    const dikecualikan = new Set<string>();
    let terakhir: unknown = null;
    for (let i = 0; i < PERCOBAAN_MAKS; i++) {
      if (i > 0 && (this.#o.jedaUlangMs ?? 25) > 0) {
        await tidur((this.#o.jedaUlangMs ?? 25) * i);
      }
      const data = await this.#o.repo.baca(kode, akunId);
      if (data?.tujuanSaya == null) return null;
      const sudah = data.grup.tagihanDiterbitkanPada !== null;
      if (!sudah && data.konfig.ttlMenit === null)
        throw new GalatCheckout("KONFIGURASI_BELUM_SIAP");
      let rencana = null;
      let batasBawahBp: number | null = null;
      let auditOngkir: Record<string, unknown> = {};
      if (!sudah) {
        // Galat bisnis yang pasti (bukan host, belum siap, …) diperiksa ulang di dalam kunci; di sini
        // hanya pemeriksaan murah agar ongkir/katalog tidak dihitung untuk permintaan bukan host.
        if (data.grup.hostAkunId !== akunId) throw new GalatCheckout("BUKAN_HOST");
        // Penerbitan: snapshot segar (tanpa cache); modal dicek ulang lagi di dalam transaksi.
        const satuan = await this.#satuan(data.grup.gudangId, true);
        const ongkir = await this.ongkirGrup(data);
        auditOngkir = ongkir.audit;
        const h = await this.#susun(data, satuan, ongkir.ongkirRp, dikecualikan);
        if (!h.susun.ok) throw h.susun.galat;
        rencana = h.susun.rencana;
        batasBawahBp = h.batasBawahBp;
      }
      try {
        return await this.#o.repo.terbitkan({
          akunId,
          kode,
          caraBayar: p.caraBayar,
          pakaiSaldo: p.pakaiSaldo,
          kunci: p.kunci ?? kunciTerbitBawaan(data.grup.id),
          kunciDariKlien: p.kunci !== null,
          sidik: sidikCheckout(data.peserta),
          rencana,
          ttlMenit: data.konfig.ttlMenit ?? 1,
          batasBawahBp,
          versiHarga: this.#versi,
          auditOngkir,
          totalDisetujuiHostRp: p.totalDisetujuiRp,
          sekarang: this.#sekarang(),
        });
      } catch (e) {
        terakhir = e;
        if (e instanceof RencanaBasi) continue;
        if (e instanceof GalatCheckout) throw e;
        if (e instanceof UlangiTanpaPromo) {
          for (const x of e.pasangan) dikecualikan.add(x);
          continue;
        }
        const pg = kodePg(e);
        if (pg === "40P01" || pg === "40001") continue;
        throw e;
      }
    }
    if (terakhir instanceof RencanaBasi || terakhir instanceof UlangiTanpaPromo) {
      throw new GalatCheckout("CHECKOUT_BERUBAH");
    }
    throw terakhir;
  }

  /**
   * T-069 J-04 (K-39): pada `batas` (cut-off − TTL) keluarkan anggota belum Siap (CK-12, N-06) dan terbitkan
   * tagihan lewat transaksi penerbitan yang SAMA dengan tombol host (aktor SISTEM, cara bayar SENDIRI,
   * `kedaluwarsa_pada = cut_off`). Syarat tidak terpenuhi (K-17, GR-02) → BATAL `TAGIHAN_TIDAK_TERBIT`; tanpa
   * host AKTIF (GR-04) → BATAL `TIDAK_ADA_HOST_AKTIF`; galat teknis diulang di dalam run ini saja (N-07: ≤ 60
   * dtk, maks 3 percobaan) lalu BATAL `TERBIT_OTOMATIS_GAGAL` (pemanggil memasang alert). Idempoten: grup yang
   * sudah bertagihan / lewat cut-off / dipindah slot → DILEWATI tanpa efek.
   */
  async terbitkanOtomatis(
    grupId: string,
    slotId: string,
    o: OpsiTerbitOtomatis = {},
  ): Promise<HasilTerbitOtomatis> {
    const maksMs = Math.min(o.maksMs ?? TERBIT_OTOMATIS_MAKS_DETIK * 1000, 60_000);
    const maksPercobaan = Math.min(
      o.maksPercobaan ?? TERBIT_OTOMATIS_MAKS_PERCOBAAN,
      TERBIT_OTOMATIS_MAKS_PERCOBAAN,
    );
    const mulai = Date.now();
    const dikecualikan = new Set<string>();
    let terakhir: string;
    let percobaan = 0;
    for (;;) {
      percobaan++;
      try {
        return await this.#percobaanOtomatis(grupId, slotId, dikecualikan, percobaan);
      } catch (e) {
        const kelas = kelasGalatOtomatis(e);
        if (kelas === "SELESAI") return { jenis: "DILEWATI", sebab: kodeGalat(e) };
        terakhir = kodeGalat(e);
        const jeda = o.jedaMs ?? 10_000 * percobaan;
        const sisa = maksMs - (Date.now() - mulai);
        if (kelas !== "SEMENTARA" || percobaan >= maksPercobaan || sisa <= jeda) break;
        if (jeda > 0) await tidur(jeda);
      }
    }
    const b = await this.#o.repo.batalkanTerbitOtomatis({
      grupId,
      slotId,
      alasan: "TERBIT_OTOMATIS_GAGAL",
      sidikBatas: null,
      kodeGalat: terakhir,
      sekarang: this.#sekarang(),
    });
    if (b.jenis === "DILEWATI") return { jenis: "DILEWATI", sebab: b.sebab };
    return {
      jenis: "BATAL",
      alasan: b.alasan,
      kodeGalat: terakhir,
      dikeluarkan: b.dikeluarkan,
      percobaan,
    };
  }

  /** O-08: setiap peserta antar rumah berbarang → drop point aktif zona grup terdekat (garis lurus). */
  async #pengalihanO08(data: DataCheckout): Promise<Map<string, string>> {
    const antar = data.peserta.filter(
      (p) => p.caraKirim === "ANTAR_RUMAH" && p.baris.some((b) => b.qty > 0),
    );
    const hasil = new Map<string, string>();
    if (antar.length === 0) return hasil;
    const koordinat = new Map<string, { lat: number; lng: number }>();
    for (const z of this.#o.lokasi.zona) {
      for (const d of z.dropPoint) koordinat.set(d.kode, { lat: d.lat, lng: d.lng });
    }
    const kandidat: DropPointPengalihan[] = (await this.#o.repo.dropPointZona(data.grup.id)).map(
      (d) => ({ id: d.id, kode: d.kode, titik: koordinat.get(d.kode) ?? null }),
    );
    const titik = new Map(
      (await this.#o.repo.dataOngkir(data.grup.id)).peserta.map((p) => [p.pesertaId, p.titik]),
    );
    for (const p of antar) {
      const dp = pilihDropPointPengalihan(
        titik.get(p.pesertaId) ?? null,
        kandidat,
        jarakGarisLurusMeter,
      );
      if (!dp) throw new GalatCheckout("ONGKIR_TIDAK_TERSEDIA", { kodeOngkir: "TANPA_DROP_POINT" });
      hasil.set(p.pesertaId, dp.id);
    }
    return hasil;
  }

  async #percobaanOtomatis(
    grupId: string,
    slotId: string,
    dikecualikan: Set<string>,
    percobaan: number,
  ): Promise<HasilTerbitOtomatis> {
    let terakhir: unknown = null;
    for (let i = 0; i < PERCOBAAN_MAKS; i++) {
      const sekarang = this.#sekarang();
      const d = await this.#o.repo.bacaTerbitOtomatis(grupId, sekarang);
      if (d.jenis === "DILEWATI") return d;
      if (d.data.grup.slot.id !== slotId) return { jenis: "DILEWATI", sebab: "SLOT_BERUBAH" };
      const batal = async (alasan: AlasanBatalJ04, kode: string | null) => {
        const b = await this.#o.repo.batalkanTerbitOtomatis({
          grupId,
          slotId,
          alasan,
          sidikBatas: d.sidikBatas,
          kodeGalat: kode,
          sekarang: this.#sekarang(),
        });
        return b.jenis === "BATAL"
          ? ({
              jenis: "BATAL",
              alasan: b.alasan,
              kodeGalat: kode,
              dikeluarkan: b.dikeluarkan,
              percobaan,
            } as const)
          : null;
      };
      if (d.rencana.jenis === "BATAL") {
        const b = await batal(d.rencana.alasan, null);
        if (b) return b;
        continue; // keputusan berubah di antara baca & kunci → baca ulang
      }
      if (d.data.konfig.ttlMenit === null) throw new GalatCheckout("KONFIGURASI_BELUM_SIAP");
      const satuan = await this.#satuan(d.data.grup.gudangId, true);
      let data = d.data;
      let pengalihan = new Map<string, string>();
      let ongkir: OngkirGrup;
      try {
        ongkir = await this.ongkirGrup(data);
      } catch (e) {
        if (!(e instanceof GalatCheckout) || e.kode !== "ONGKIR_TIDAK_TERSEDIA") throw e;
        // O-08 (DIPUTUSKAN 24 Des, sementara): ongkir grup tidak bisa dihitung saat terbit otomatis → peserta
        // antar rumah dialihkan ke drop point (ongkir 0) + WA-04c + keterangan di tagihan.
        pengalihan = await this.#pengalihanO08(data);
        data = { ...data, peserta: alihkanKeDropPoint(data.peserta, pengalihan) };
        ongkir = { ...(await this.ongkirGrup(data)), audit: { o08: true, pesertaAntar: 0 } };
      }
      const h = await this.#susun(data, satuan, ongkir.ongkirRp, dikecualikan);
      if (!h.susun.ok) {
        if (kelasGalatCheckoutOtomatis(h.susun.galat) === "SYARAT") {
          const b = await batal("TAGIHAN_TIDAK_TERBIT", h.susun.galat.kode);
          if (b) return b;
          continue;
        }
        throw h.susun.galat;
      }
      try {
        const hasil = await this.#o.repo.terbitkan({
          akunId: d.data.grup.hostAkunId,
          kode: d.data.grup.kode,
          caraBayar: "SENDIRI",
          pakaiSaldo: false,
          kunci: kunciTerbitBawaan(grupId),
          kunciDariKlien: false,
          // Sidik peserta SISA sebelum pengalihan O-08 (pengalihan diperiksa terpisah di dalam kunci).
          sidik: sidikCheckout(d.data.peserta),
          rencana: h.susun.rencana,
          ttlMenit: d.data.konfig.ttlMenit,
          batasBawahBp: h.batasBawahBp,
          versiHarga: this.#versi,
          auditOngkir: ongkir.audit,
          totalDisetujuiHostRp: null,
          sekarang,
          otomatis: { sidikBatas: d.sidikBatas, pengalihan },
        });
        if (hasil === null) return { jenis: "DILEWATI", sebab: "GRUP_TIDAK_ADA" };
        if (hasil.jenis === "ULANG") return { jenis: "DILEWATI", sebab: "SUDAH_TERBIT" };
        return {
          jenis: "TERBIT",
          hasil,
          dikeluarkan: d.rencana.dikeluarkan.length,
          dialihkanO08: pengalihan.size,
          percobaan,
        };
      } catch (e) {
        terakhir = e;
        if (e instanceof RencanaBasi) continue;
        if (e instanceof UlangiTanpaPromo) {
          for (const x of e.pasangan) dikecualikan.add(x);
          continue;
        }
        const pg = kodePg(e);
        if (pg === "40P01" || pg === "40001") continue;
        throw e;
      }
    }
    if (terakhir instanceof RencanaBasi || terakhir instanceof UlangiTanpaPromo) {
      throw new GalatCheckout("CHECKOUT_BERUBAH");
    }
    throw terakhir instanceof Error ? terakhir : new GalatCheckout("CHECKOUT_BERUBAH");
  }
}
