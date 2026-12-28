// Use case checkout grup (T-033b). T-069: dipindah dari apps/api ke @nekat/db agar worker J-04 (terbit
// otomatis K-39) memanggil use case penerbitan yang SAMA dengan tombol host (batas modul ADR §3.1: app tidak
// mengimpor app lain); apps/api/src/checkout/layanan.ts tinggal mengekspor ulang.
//: pratinjau tagihan, pilih tujuan (LG-01), tombol Siap (K-22), dan
// penerbitan tagihan. Spesifikasi: docs/spec/T-033b-checkout-tagihan.md.
//
// Alur terbit: baca data grup (tanpa kunci) → snapshot katalog gudang grup (harga engine T-020, PG-6) →
// ongkir grup O-03 (T-031, jarak & tarif di luar transaksi) → aturan promo T-032 → `susunTagihanGrup`
// (domain murni) → `repo.terbitkan` (SATU transaksi berkunci; sidik data wajib sama). Diulang dari awal
// bila data berubah (`RencanaBasi`), reservasi promo gagal (`UlangiTanpaPromo`, dihitung ulang tanpa
// aturan itu), atau deadlock (40P01/40001). Klien tidak pernah mengirim harga, berat, ongkir, atau nominal.
import { createHmac } from "node:crypto";
import {
  bolehAlihkanKeDropPoint,
  GalatCheckout,
  galatGrup,
  hitungOngkir,
  terapkanOngkirMinimum,
  kunciTerbitBawaan,
  rangkumMuatanGrup,
  sidikCheckout,
  sidikIsiCheckout,
  susunTagihanGrup,
  type CaraBayar,
  type HasilSusunTagihan,
  type KonfigArmada,
  type KonfigurasiHarga,
  type MuatanPesertaAntar,
  type SatuanPerId,
  type SumberJarak,
  type TujuanKirim,
} from "@nekat/domain";
import {
  RencanaBasi,
  terapkanPengalihan,
  UlangiTanpaPromo,
  type DataCheckout,
  type HasilTerbit,
  type PengalihanDropPoint,
  type RepoCheckout,
  type UnitKuotasiOngkir,
} from "../repo/checkout.js";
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
  /**
   * PK-14 (T-070): satu unit armada per baris `kuotasi_ongkir` (biaya armada hasil tarif, SEBELUM ongkir minimum
   * zona AL-02). Kosong = tanpa antar rumah. Tanpa koordinat/PII.
   */
  readonly kuotasi: readonly UnitKuotasiOngkir[];
}

export type HasilPratinjau = {
  readonly data: DataCheckout;
  readonly susun: HasilSusunTagihan;
  readonly saldoRp: number;
  readonly akunId: string;
  /** T-071: perkiraan kapasitas slot gagal (SLOT_PENUH / BERAT_BELUM_DIISI); tidak menghalangi Siap. */
  readonly peringatan?: GalatCheckout | null;
  /**
   * T-069 (K-11): pilihan "lanjut harga satuan" dibuka & grup kurang akun → perkiraan total tagihan akun sesi
   * dengan harga satuan (agar pilihan diambil dengan tahu nominalnya). null = tidak berlaku / tidak terhitung.
   */
  readonly perkiraanSatuanRp?: number | null;
} | null;

/** Batas percobaan ulang satu permintaan terbit (teknis). */
const PERCOBAAN_MAKS = 4;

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
  /** AL-02: `zona.ongkir_minimum_rp` zona tujuan; null = belum diisi → ONGKIR_MINIMUM_KOSONG. */
  ongkirMinimumRp: number | null,
): OngkirGrup {
  const r = rangkumMuatanGrup(muatan);
  if (r === null) return tolakOngkir("INPUT_TIDAK_VALID");
  const h = hitungOngkir({ caraKirim: "ANTAR_RUMAH", ...r, armada });
  if (!h.ok) return tolakOngkir(h.kode);
  if (h.caraKirim !== "ANTAR_RUMAH") return tolakOngkir("INPUT_TIDAK_VALID");
  const m = terapkanOngkirMinimum(h.ongkirRp, ongkirMinimumRp);
  if (!m.ok) return tolakOngkir(m.kode);
  const kuotasi: UnitKuotasiOngkir[] = [];
  for (const x of h.muatan) {
    for (let i = 0; i < x.jumlahUnit; i++) {
      kuotasi.push({
        armadaKode: x.armadaKode,
        beratGram: x.beratGramPerUnit,
        jarakMeter: h.jarakMeter,
        ongkirRp: x.ongkirRpPerUnit,
        rincian: {
          sumberJarak: namaSumberJarak,
          // O-01: pecahan < Rp1 dibuang per unit (per-seribu rupiah).
          sisaPecahanPer1000: x.sisaPecahanPer1000PerUnit,
        },
      });
    }
  }
  return {
    kuotasi,
    ongkirRp: m.ongkirRp,
    audit: {
      ongkirHitungRp: h.ongkirRp,
      ongkirMinimumRp,
      tambahanMinimumRp: m.tambahanRp,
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
    if (antar.size === 0) return { ongkirRp: 0, audit: { pesertaAntar: 0 }, kuotasi: [] };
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
    return ongkirDariMuatan(muatan, d.armada, this.#o.jarak.nama, d.ongkirMinimumRp);
  }

  async #susun(
    data: DataCheckout,
    satuan: SatuanPerId,
    ongkirGrupRp: number,
    dikecualikan: ReadonlySet<string>,
    hargaSatuanPaksa = false,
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
      ...(hargaSatuanPaksa ? { hargaSatuanPaksa: true } : {}),
    });
    return { susun, batasBawahBp: promo.konfig.batasBawahBp };
  }

  /** Pratinjau checkout per grup untuk akun sesi. `null` = kode tidak ada / bukan peserta (404). */
  async pratinjau(akunId: string, kode: string): Promise<HasilPratinjau> {
    const data = await this.#o.repo.baca(kode, akunId);
    if (data?.tujuanSaya == null) return null;
    const satuan = await this.#satuan(data.grup.gudangId);
    let susun: HasilSusunTagihan;
    let perkiraanSatuanRp: number | null = null;
    try {
      const ongkir = await this.ongkirGrup(data);
      susun = (await this.#susun(data, satuan, ongkir.ongkirRp, new Set())).susun;
      if (
        !susun.ok &&
        susun.galat.kode === "KURANG_AKUN" &&
        data.grup.pilihanGagalDibukaPada !== null &&
        data.grup.tagihanDiterbitkanPada === null
      ) {
        const s = (await this.#susun(data, satuan, ongkir.ongkirRp, new Set(), true)).susun;
        perkiraanSatuanRp = s.ok
          ? (s.rencana.peserta.find((x) => x.akunId === akunId)?.totalRp ?? null)
          : null;
      }
    } catch (e) {
      if (!(e instanceof GalatCheckout)) throw e;
      susun = { ok: false, galat: e };
    }
    // T-071: kapasitas slot (CD-06/BS-04) diperkirakan di pratinjau agar host tahu lebih awal; TIDAK
    // menghalangi Siap (terbit tetap memeriksa ulang di dalam kunci).
    let peringatan: GalatCheckout | null = null;
    if (susun.ok && data.grup.tagihanDiterbitkanPada === null) {
      try {
        await this.#o.repo.perkiraanKapasitas(
          data.grup.slot.id,
          susun.rencana.peserta.flatMap((p) => p.baris),
        );
      } catch (e) {
        if (
          !(e instanceof GalatCheckout) ||
          (e.kode !== "SLOT_PENUH" && e.kode !== "BERAT_BELUM_DIISI")
        ) {
          throw e;
        }
        peringatan = e;
      }
    }
    return {
      data,
      susun,
      saldoRp: await this.#o.repo.saldo(akunId),
      akunId,
      peringatan,
      perkiraanSatuanRp,
    };
  }

  tagihanSaya(grupId: string, akunId: string) {
    return this.#o.repo.tagihanSaya(grupId, akunId);
  }

  /** T-069 (K-11 / CO-01): pilihan "lanjut harga satuan / batal" bila grup tidak memenuhi syarat. */
  async ubahPilihanGagal(
    akunId: string,
    kode: string,
    pilihan: "LANJUT_SATUAN" | "BATAL_KE_SALDO",
  ): Promise<void> {
    await this.#o.repo.ubahPilihanGagal({ akunId, kode, pilihan, sekarang: this.#sekarang() });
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
      let kuotasiOngkir: readonly UnitKuotasiOngkir[] = [];
      if (!sudah) {
        // Galat bisnis yang pasti (bukan host, belum siap, …) diperiksa ulang di dalam kunci; di sini
        // hanya pemeriksaan murah agar ongkir/katalog tidak dihitung untuk permintaan bukan host.
        if (data.grup.hostAkunId !== akunId) throw new GalatCheckout("BUKAN_HOST");
        // Penerbitan: snapshot segar (tanpa cache); modal dicek ulang lagi di dalam transaksi.
        const satuan = await this.#satuan(data.grup.gudangId, true);
        const ongkir = await this.ongkirGrup(data);
        auditOngkir = ongkir.audit;
        kuotasiOngkir = ongkir.kuotasi;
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
          kuotasiOngkir,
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
   * T-069 J-04 (K-39): terbitkan tagihan grup oleh SISTEM dengan use case yang SAMA dengan tombol host (snapshot
   * katalog segar, ongkir O-03, promo, `susunTagihanGrup`, `repo.terbitkan` berkunci). Cara bayar `SENDIRI` (pilihan
   * host tidak tersimpan sebelum terbit; bayar semua butuh persetujuan total gabungan oleh host, probe R4).
   * O-08: ongkir antar tidak bisa dihitung karena tarif mati / ongkir minimum zona kosong (AL-02) →
   * peserta antar rumah dialihkan ke drop point (ongkir 0) di transaksi penerbitan + WA-04c.
   * Galat dilempar apa adanya (GalatCheckout / GalatKatalogCheckout / galat DB); J-04 yang menggolongkan & mengulang.
   */
  async terbitkanOtomatis(
    grupId: string,
    p: { readonly hargaSatuanPaksa: boolean },
  ): Promise<HasilTerbitOtomatis> {
    const dikecualikan = new Set<string>();
    let terakhir: unknown = null;
    for (let i = 0; i < PERCOBAAN_MAKS; i++) {
      if (i > 0 && (this.#o.jedaUlangMs ?? 25) > 0) {
        await tidur((this.#o.jedaUlangMs ?? 25) * i);
      }
      const id = await this.#o.repo.identitasGrup(grupId);
      if (id === null) throw new GalatCheckout("GRUP_TUTUP");
      const asli = await this.#o.repo.baca(id.kode, id.hostAkunId);
      if (asli?.tujuanSaya == null) throw new GalatCheckout("GRUP_TUTUP");
      if (asli.grup.tagihanDiterbitkanPada !== null)
        throw new GalatCheckout("TAGIHAN_SUDAH_TERBIT");
      if (asli.konfig.ttlMenit === null) throw new GalatCheckout("KONFIGURASI_BELUM_SIAP");
      const satuan = await this.#satuan(asli.grup.gudangId, true);
      let data = asli;
      let pengalihan: PengalihanDropPoint | null = null;
      let ongkir: OngkirGrup;
      try {
        ongkir = await this.ongkirGrup(asli);
      } catch (e) {
        // O-08 hanya untuk tarif / ongkir minimum yang tidak tersedia; masalah data per peserta (alamat tanpa titik,
        // zona berbeda, berat kosong, …) tidak dialihkan diam-diam.
        if (
          !(e instanceof GalatCheckout) ||
          e.kode !== "ONGKIR_TIDAK_TERSEDIA" ||
          !bolehAlihkanKeDropPoint(e.rincian.kodeOngkir)
        ) {
          throw e;
        }
        const dp = await this.#o.repo.dropPointPengalihan(grupId);
        if (dp === null) throw e;
        pengalihan = {
          dropPointId: dp.id,
          pesertaIds: asli.peserta
            .filter((x) => x.caraKirim === "ANTAR_RUMAH" && x.baris.some((b) => b.qty > 0))
            .map((x) => x.pesertaId)
            .sort(),
          kodeOngkir: e.rincian.kodeOngkir ?? "TIDAK_DIKETAHUI",
        };
        data = { ...asli, peserta: terapkanPengalihan(asli.peserta, pengalihan) };
        // O-08: semua peserta antar dialihkan ke drop point → tanpa kiriman armada → tanpa baris kuotasi PK-14.
        ongkir = { ongkirRp: 0, audit: { pesertaAntar: 0 }, kuotasi: [] };
      }
      const h = await this.#susun(data, satuan, ongkir.ongkirRp, dikecualikan, p.hargaSatuanPaksa);
      if (!h.susun.ok) throw h.susun.galat;
      try {
        const hasil = await this.#o.repo.terbitkan({
          akunId: id.hostAkunId,
          kode: id.kode,
          caraBayar: "SENDIRI",
          pakaiSaldo: false,
          kunci: kunciTerbitBawaan(grupId),
          kunciDariKlien: false,
          sidik: sidikCheckout(data.peserta),
          rencana: h.susun.rencana,
          ttlMenit: asli.konfig.ttlMenit,
          batasBawahBp: h.batasBawahBp,
          versiHarga: this.#versi,
          auditOngkir: ongkir.audit,
          // PK-14 (T-070): penerbitan sistem J-04 mencatat kuotasi armada yang sama dengan tombol host.
          kuotasiOngkir: ongkir.kuotasi,
          totalDisetujuiHostRp: null,
          sekarang: this.#sekarang(),
          sistem: { hargaSatuanPaksa: p.hargaSatuanPaksa, pengalihan },
        });
        if (hasil === null) throw new RencanaBasi();
        return {
          jumlahTagihan: hasil.jumlahTagihan,
          jenisHargaGrup: h.susun.rencana.jenisHargaGrup,
          pesertaDialihkan: pengalihan?.pesertaIds.length ?? 0,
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
    throw terakhir;
  }
}

/** Hasil `terbitkanOtomatis` (hanya hitungan; untuk log J-04 tanpa PII). */
export interface HasilTerbitOtomatis {
  readonly jumlahTagihan: number;
  readonly jenisHargaGrup: "GRUP" | "SATUAN";
  readonly pesertaDialihkan: number;
}
