// Repositori checkout grup / penerbitan tagihan (T-033b). Spesifikasi: docs/spec/T-033b-checkout-tagihan.md,
// docs/flow/group-order.md B-05/G2, docs/flow/pembayaran.md §3.5 butir 5, §4.1 I1/I2, §5.6, §9.
//
// URUTAN KUNCI satu transaksi penerbitan (pembayaran.md §3.5, posisi T-023/T-032 yang sudah dicatat):
//   grup FOR UPDATE → slot_kirim FOR SHARE → [T-078a: gudang FOR SHARE] → stok SKU (`stok_lokasi` gudang grup FOR UPDATE, urut sku_id)
//   → modal FOR SHARE (`satuan_jual` → modal_satuan_jual → modal_timpaan, urut satuan_jual_id; T-054/T-055)
//   → [CD-06/T-060: slot berkapasitas → kunci advisory `slot-kapasitas:{slot}` + cek Σ muatan slot]
//   → peserta_grup FOR UPDATE (urut id) → INSERT invoice (baris baru = terkunci oleh transaksi ini)
//   → invoice_peserta → baris_invoice → reservasi_stok → reservasi kuota promo (invoice FOR SHARE → aturan
//   FOR UPDATE → pemakaian; urut DISKON → GRATIS_ONGKIR, lalu aturanId, T-032 §5a.3d) → [HOST: tagihan per
//   akun → DIGANTI, tagihan gabungan + salinan baris + reservasi ulang, K-17/K-37] → kunciLedgerBatch
//   (invoice → akun FOR SHARE → akun_saldo) → debitCheckout → I2 bila saldo menutup penuh.
// Tidak ada HTTP di dalam transaksi. Harga (snapshot katalog), ongkir grup, dan aturan promo disiapkan
// pemanggil SEBELUM transaksi; di dalam kunci data grup dibaca ulang dan sidiknya wajib sama
// (`RencanaBasi` → pemanggil mengulang dari awal).
import { randomBytes } from "node:crypto";
import {
  bacaKonfigurasiGrup,
  batasTerbit,
  cekBelumLewatBatasTerbit,
  cekBolehTerbit,
  cekBolehTerbitOtomatis,
  cekBolehUbahKeranjang,
  cekZona,
  GalatCheckout,
  galatGrup,
  kunciWaTagihanDibayarHost,
  kunciWaTagihanTerbit,
  levelDariJenisPelanggan,
  namaSamaran,
  pilihDropPointPengalihan,
  rencanaPersiapan,
  sidikCheckout,
  sidikIsiCheckout,
  bolehDebitSaldoAnggota,
  beratMuatan,
  cekKapasitasSlot,
  type AturanDiskon,
  type AturanGratisOngkir,
  type BarisBarangRencana,
  type CaraBayar,
  type JenisAturanPromo,
  type KonfigArmada,
  type KonfigurasiGrup,
  type PesertaCheckout,
  type RencanaTagihan,
  type RincianPeserta,
  type TujuanKirim,
} from "@nekat/domain";
import type { NamaSumberInventory } from "@nekat/shared";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import {
  barisInvoice,
  grup,
  invoice,
  invoicePeserta,
  keranjang,
  konfigurasi,
  kuotasiOngkir,
  logAudit,
  outbox,
  pesertaGrup,
  reservasiStok,
  STATUS_PESERTA_NONAKTIF,
} from "../skema/index.js";
import { cabutSiapSemua, cekAntarTersedia, KUNCI_KONFIG_GRUP, selesaikanTujuan } from "./grup.js";
import { bacaKonfigTerbit, kunciAnggota } from "./terbit-otomatis.js";
import { debitCheckout, kunciLedgerBatch, type Tx } from "./ledger-saldo.js";
import { bacaModalEfektifTerkunci } from "./modal-efektif.js";
import { kunciGudangAktif } from "./kunci-gudang.js";
import { angkaMinimum, bacaKonfigArmada } from "./ongkir.js";
import {
  bacaAturanPromoAktif,
  bacaKonfigPromo,
  buatKuotaPromo,
  type KonfigPromoTersimpan,
} from "./promo.js";

type Pembaca = Db | Tx;

/** Kunci `konfigurasi` baru (T-033b). Nilai diisi pemilik, tidak di seed (G-05/K-06: kosong = tidak ditagih). */
export const KUNCI_KONFIG_CHECKOUT = {
  biayaAdminRp: "biaya_admin.per_akun_per_grup",
} as const;

/** `log_audit.jenis` penerbitan (juga sumber idempotensi kunci klien). */
export const JENIS_AUDIT_TERBIT = "CHECKOUT_TAGIHAN_TERBIT";

const JAM_MS = 3_600_000;
const daftarNonaktif = [...STATUS_PESERTA_NONAKTIF];

// ---------------------------------------------------------------------------------------------
// Galat alur (ditangkap layanan; bukan galat bisnis untuk klien)
// ---------------------------------------------------------------------------------------------

/** Data grup berubah antara pratinjau/ongkir (di luar transaksi) dan kunci → ulangi dari awal. */
export class RencanaBasi extends Error {
  constructor() {
    super("rencana checkout basi");
    this.name = "RencanaBasi";
  }
}

/** Reservasi promo gagal (kuota habis, batas per akun, …) → hitung ulang tanpa pasangan ini (T-032 §5a.2). */
export class UlangiTanpaPromo extends Error {
  constructor(readonly pasangan: readonly string[]) {
    super("reservasi promo gagal");
    this.name = "UlangiTanpaPromo";
  }
}

// ---------------------------------------------------------------------------------------------
// Bentuk data
// ---------------------------------------------------------------------------------------------

export interface KonfigurasiCheckoutTersimpan extends KonfigurasiGrup {
  /** `biaya_admin.per_akun_per_grup`; null = kosong (tidak ditagih). */
  readonly biayaAdminRp: number | null;
}

export interface GrupCheckout {
  readonly id: string;
  readonly kode: string;
  readonly status: string;
  readonly tagihanDiterbitkanPada: Date | null;
  readonly caraBayar: string;
  readonly minAkun: number;
  readonly zonaId: string;
  /** `zona.kode_konfig` zona grup (CU-03: web memuat alamat & drop point zona grup). */
  readonly zonaKode: string;
  /** AL-02: `zona.ongkir_minimum_rp` zona grup sudah diisi → antar rumah bisa dipilih. */
  readonly antarRumahTersedia: boolean;
  readonly gudangId: string;
  readonly hostAkunId: string;
  readonly slot: { readonly id: string; readonly status: string; readonly cutOffPada: Date };
  /** T-069 (CO-01/K-11): pilihan "lanjut harga satuan / batal" sudah ditawarkan J-04. */
  readonly pilihanGagalDibukaPada: Date | null;
  /** T-069 (CWE-367): persiapan J-04 sudah ditulis → isi grup beku (dibaca di bawah kunci grup). */
  readonly persiapanJ04Pada: Date | null;
}

export interface DataCheckout {
  readonly grup: GrupCheckout;
  /** Peserta hidup dengan akun AKTIF. */
  readonly peserta: readonly PesertaCheckout[];
  /** Nama samaran per pesertaId (K-32: hanya untuk ringkasan host "bayar semua"). */
  readonly samaran: ReadonlyMap<string, string>;
  /** Tujuan akun sesi (null bila bukan peserta hidup). */
  readonly tujuanSaya: {
    readonly caraKirim: "ANTAR_RUMAH" | "DROP_POINT" | null;
    readonly dropPoint: {
      readonly kode: string;
      readonly nama: string;
      readonly jamAmbil: string | null;
    } | null;
    readonly alamat: { readonly id: string; readonly label: string | null } | null;
    /** T-069 (K-11): `peserta_grup.pilihan_saat_gagal` akun sesi. */
    readonly pilihanSaatGagal: string;
  } | null;
  readonly konfig: KonfigurasiCheckoutTersimpan;
}

export interface PesertaOngkir {
  readonly pesertaId: string;
  /** null = alamat tanpa titik (ALAMAT_BUTUH_TITIK). Koordinat = PII: jangan dicatat. */
  readonly titik: { readonly lat: number; readonly lng: number } | null;
  /** Zona alamat == zona grup (§6a T-031). */
  readonly zonaCocok: boolean;
  /** Berat per satuan jual (gram) untuk baris keranjang peserta; null = satuan tidak tayang. */
  readonly baris: readonly {
    readonly satuanJualId: string;
    readonly qty: number;
    readonly beratGram: number | null;
  }[];
}

export interface DataOngkirGrup {
  /** `gudang.kode_konfig` cabang penerima grup (asal jarak, F-20). */
  readonly gudangKode: string | null;
  readonly peserta: readonly PesertaOngkir[];
  readonly armada: readonly KonfigArmada[];
  /** AL-02: `zona.ongkir_minimum_rp` zona grup; null = belum diisi → antar rumah tidak tersedia. */
  readonly ongkirMinimumRp: number | null;
}

export interface DataPromoCheckout {
  readonly konfig: KonfigPromoTersimpan;
  readonly diskon: readonly AturanDiskon[];
  readonly gratisOngkir: readonly AturanGratisOngkir[];
  readonly pemakaianAkun: ReadonlyMap<string, ReadonlyMap<string, number>>;
}

export interface TagihanRingkas {
  readonly id: string;
  readonly nomor: string;
  readonly status: string;
  readonly gabungan: boolean;
  readonly pembayarAkunId: string;
  readonly totalRp: number;
  readonly saldoDipakaiRp: number;
  readonly sisaBayarRp: number;
  readonly kedaluwarsaPada: Date;
}

/** Satu unit armada kuotasi ongkir grup (PK-14, T-070): biaya armada hasil tarif, tanpa PII/koordinat. */
export interface UnitKuotasiOngkir {
  readonly armadaKode: string;
  readonly beratGram: number;
  readonly jarakMeter: number;
  readonly ongkirRp: number;
  readonly rincian: Record<string, unknown>;
}

/** `kuotasi_ongkir.sumber_adapter` untuk kuotasi yang dihitung dari `tarif_armada` (panel/adapter tarif). */
export const SUMBER_KUOTASI_TARIF = "TARIF_ARMADA";

export interface PerintahTerbit {
  readonly akunId: string;
  readonly kode: string;
  readonly caraBayar: CaraBayar;
  /** Pilihan host untuk tagihan yang ia bayar (SENDIRI: tagihannya sendiri; HOST: tagihan gabungan). */
  readonly pakaiSaldo: boolean;
  /** Kunci idempotensi (klien) atau `kunciTerbitBawaan(grupId)`. */
  readonly kunci: string;
  readonly kunciDariKlien: boolean;
  /** Sidik data yang dipakai menyusun `rencana` (wajib sama di dalam kunci). */
  readonly sidik: string;
  /** null = pemanggil melihat grup sudah bertagihan (hanya jalur ulang/idempoten yang sah). */
  readonly rencana: RencanaTagihan | null;
  readonly ttlMenit: number;
  /** β K-16 yang dipakai menyusun rencana (snapshot per baris; null = tanpa promo). */
  readonly batasBawahBp: number | null;
  /** HMAC versi harga per `kanonikVersi` baris (dibentuk lapisan aplikasi, kunci dari env). */
  readonly versiHarga: (kanonik: string) => string;
  /** Rincian ongkir untuk audit (armada, unit, sisa pecahan O-01). Tanpa koordinat. */
  readonly auditOngkir: Record<string, unknown>;
  /**
   * PK-14 (T-070): unit armada kuotasi grup → `kuotasi_ongkir` (satu baris per unit, `dipakai_pada` = terbit).
   * Σ ongkir unit ≤ ongkir grup ditagih (selisih = ongkir minimum zona AL-02). Kosong/absen = tanpa kuotasi.
   */
  readonly kuotasiOngkir?: readonly UnitKuotasiOngkir[];
  /**
   * Probe R4: total tagihan yang dibayar host (SENDIRI: tagihannya sendiri; HOST: tagihan gabungan) yang ia
   * lihat & setujui. Wajib bila host memakai saldo atau bayar semua. Hanya BATAS persetujuan: tidak pernah
   * dipakai sebagai dasar nominal tagihan. Beda dengan hitungan server di dalam kunci → CHECKOUT_BERUBAH.
   */
  readonly totalDisetujuiHostRp: number | null;
  readonly sekarang: Date;
  /**
   * T-069 J-04 (K-39): penerbitan otomatis oleh SISTEM. `akunId` = host saat data dibaca (wajib masih host di
   * dalam kunci, selain itu RencanaBasi). Tanpa syarat Siap (pengeluaran sudah dilakukan J-04); tagihan
   * kedaluwarsa tepat di cut-off (N-07); saldo host mengikuti aturan Siap anggota (CK-11).
   */
  readonly sistem?: OpsiTerbitSistem;
}

export interface OpsiTerbitSistem {
  /** K-11 lanjut harga satuan (grup gagal; `grup.lanjut_satuan` ditulis di transaksi ini). */
  readonly hargaSatuanPaksa: boolean;
  /** O-08: peserta antar rumah yang dialihkan ke drop point (ongkir 0) di transaksi penerbitan. */
  readonly pengalihan: PengalihanDropPoint | null;
}

export interface PengalihanDropPoint {
  readonly dropPointId: string;
  readonly pesertaIds: readonly string[];
  /** Kode galat ongkir yang memicu pengalihan (audit). */
  readonly kodeOngkir: string;
}

/** O-08: terapkan pengalihan ke data peserta (tanpa menulis DB) — dipakai layanan & sidik di dalam kunci. */
export function terapkanPengalihan(
  peserta: readonly PesertaCheckout[],
  p: PengalihanDropPoint | null,
): PesertaCheckout[] {
  if (p === null) return [...peserta];
  const ids = new Set(p.pesertaIds);
  return peserta.map((x) =>
    ids.has(x.pesertaId) ? { ...x, caraKirim: "DROP_POINT", tujuanId: p.dropPointId } : x,
  );
}

export interface HasilTerbit {
  readonly jenis: "BARU" | "ULANG";
  readonly grupId: string;
  readonly caraBayar: CaraBayar;
  /** Tagihan yang dibayar akun sesi (host). */
  readonly tagihanSaya: readonly TagihanRingkas[];
  /** Jumlah tagihan hidup (tidak termasuk DIGANTI). */
  readonly jumlahTagihan: number;
}

export interface OpsiRepoCheckout {
  /** `INVENTORY_SOURCE`: local tidak pernah basi (T-009 §6). */
  readonly sumberStok: NamaSumberInventory;
  /** P-10 (INVENTORY_MAKS_UMUR_DATA_MENIT). */
  readonly maksUmurDataMenit: number;
  /** `SET LOCAL lock_timeout` transaksi penerbitan (ms, teknis). Bawaan 5000. */
  readonly lockTimeoutMs?: number;
}

export interface RepoCheckout {
  baca(kode: string, akunId: string): Promise<DataCheckout | null>;
  dataOngkir(grupId: string): Promise<DataOngkirGrup>;
  promo(akunIds: readonly string[]): Promise<DataPromoCheckout>;
  saldo(akunId: string): Promise<number>;
  /**
   * T-071: perkiraan kapasitas slot untuk PRATINJAU (tanpa kunci advisory, tanpa efek). `SLOT_PENUH` /
   * `BERAT_BELUM_DIISI` dilempar seperti saat terbit; terbit tetap memeriksa ulang di dalam kunci.
   */
  perkiraanKapasitas(
    slotId: string,
    baris: readonly { readonly satuanJualId: string; readonly qty: number }[],
  ): Promise<void>;
  ubahTujuan(m: {
    readonly akunId: string;
    readonly kode: string;
    readonly tujuan: TujuanKirim;
    readonly sekarang: Date;
  }): Promise<void>;
  ubahSiap(m: {
    readonly akunId: string;
    readonly kode: string;
    readonly siap: boolean;
    readonly pakaiSaldo: boolean;
    /** CK-11: total perkiraan tagihan akun ini yang disetujui (null = tidak bisa dihitung). */
    readonly totalDisetujuiRp: number | null;
    /** `sidikIsiCheckout` data yang dipakai menghitung total; wajib sama di dalam kunci (siap = true). */
    readonly sidikIsi: string | null;
    readonly sekarang: Date;
  }): Promise<void>;
  /**
   * T-069 (K-11 / CO-01): pilihan akun sesi bila grup tidak memenuhi syarat sampai batas terbit. Hanya setelah J-04
   * membuka pilihan, peserta berbarang, sebelum batas (`MELEWATI_BATAS_CHECKOUT`).
   */
  ubahPilihanGagal(m: {
    readonly akunId: string;
    readonly kode: string;
    readonly pilihan: "LANJUT_SATUAN" | "BATAL_KE_SALDO";
    readonly sekarang: Date;
  }): Promise<void>;
  /** `null` = kode tidak ada / bukan peserta (404). */
  terbitkan(m: PerintahTerbit): Promise<HasilTerbit | null>;
  /** T-069: kode link + host grup (J-04 membaca data checkout sebagai host). null = grup tidak ada. */
  identitasGrup(
    grupId: string,
  ): Promise<{ readonly kode: string; readonly hostAkunId: string } | null>;
  /**
   * T-069 O-08: drop point pengganti untuk peserta antar rumah (paling banyak dipakai peserta grup, selain itu
   * drop point aktif zona grup dengan kode terkecil). null = zona tanpa drop point aktif.
   */
  dropPointPengalihan(
    grupId: string,
  ): Promise<{ readonly id: string; readonly kode: string } | null>;
  /** Tagihan grup yang sudah terbit untuk akun sesi (tanpa kunci). */
  tagihanSaya(grupId: string, akunId: string): Promise<TagihanRingkas[]>;
}

// ---------------------------------------------------------------------------------------------
// Baca
// ---------------------------------------------------------------------------------------------

const angka = (v: unknown): number => {
  const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
  if (!/^-?\d+$/.test(s)) return Number.NaN;
  const b = BigInt(s);
  return b > BigInt(Number.MAX_SAFE_INTEGER) || b < 0n ? Number.NaN : Number(b);
};
const waktu = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));

async function bacaKonfig(db: Pembaca): Promise<KonfigurasiCheckoutTersimpan> {
  const kunci = [...Object.values(KUNCI_KONFIG_GRUP), KUNCI_KONFIG_CHECKOUT.biayaAdminRp];
  // `nilai::text` agar string jsonb ("30") tidak di-parse ulang menjadi angka oleh driver (pola T-033a).
  const baris = await db
    .select({ kunci: konfigurasi.kunci, teks: sql<string | null>`${konfigurasi.nilai}::text` })
    .from(konfigurasi)
    .where(inArray(konfigurasi.kunci, kunci));
  const peta = new Map(
    baris.map((b) => [b.kunci, b.teks === null ? null : (JSON.parse(b.teks) as unknown)]),
  );
  const grupK = bacaKonfigurasiGrup({
    minAkun: peta.get(KUNCI_KONFIG_GRUP.minAkun),
    minTotalRp: peta.get(KUNCI_KONFIG_GRUP.minTotalRp),
    ttlMenit: peta.get(KUNCI_KONFIG_GRUP.ttlMenit),
    minMenitGrupBaru: peta.get(KUNCI_KONFIG_GRUP.minMenitGrupBaru),
  });
  const b = peta.get(KUNCI_KONFIG_CHECKOUT.biayaAdminRp);
  let biayaAdminRp: number | null = null;
  if (b !== null && b !== undefined) {
    // Nilai rusak = gagal tertutup (bukan 0 diam-diam).
    if (typeof b !== "number" || !Number.isSafeInteger(b) || b < 0) {
      throw new GalatCheckout("KONFIGURASI_BELUM_SIAP");
    }
    biayaAdminRp = b;
  }
  return { ...grupK, biayaAdminRp };
}

interface BarisGrupMentah extends Record<string, unknown> {
  id: string;
  kode_link: string;
  status: string;
  tagihan_diterbitkan_pada: Date | string | null;
  cara_bayar: string;
  min_akun: number;
  zona_id: string;
  zona_kode: string;
  antar_tersedia: boolean;
  gudang_id: string;
  host_akun_id: string;
  slot_id: string;
  pilihan_gagal_dibuka_pada: Date | string | null;
  persiapan_j04_pada: Date | string | null;
}

async function bacaGrup(tx: Pembaca, kode: string, kunci: boolean): Promise<GrupCheckout | null> {
  // Kunci: grup FOR UPDATE dulu, lalu slot FOR SHARE (dua pernyataan, urutan global).
  const r = await tx.execute<BarisGrupMentah>(sql`
    SELECT g.id, g.kode_link, g.status, g.tagihan_diterbitkan_pada, g.cara_bayar, g.min_akun, g.zona_id,
           g.gudang_id, g.host_akun_id, g.slot_kirim_id AS slot_id, g.pilihan_gagal_dibuka_pada,
           g.persiapan_j04_pada,
           (SELECT z.kode_konfig FROM zona z WHERE z.id = g.zona_id) AS zona_kode,
           COALESCE((SELECT z.ongkir_minimum_rp IS NOT NULL FROM zona z WHERE z.id = g.zona_id), false)
             AS antar_tersedia
      FROM grup g WHERE g.kode_link = ${kode} ${kunci ? sql`FOR UPDATE OF g` : sql``}`);
  const g = r.rows[0];
  if (!g) return null;
  const s = await tx.execute<{ status: string; cut_off_pada: Date | string }>(sql`
    SELECT status, cut_off_pada FROM slot_kirim WHERE id = ${g.slot_id} ${kunci ? sql`FOR SHARE` : sql``}`);
  const slot = s.rows[0];
  if (!slot) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
  return {
    id: g.id,
    kode: g.kode_link,
    status: g.status,
    tagihanDiterbitkanPada:
      g.tagihan_diterbitkan_pada === null ? null : waktu(g.tagihan_diterbitkan_pada),
    caraBayar: g.cara_bayar,
    minAkun: g.min_akun,
    zonaId: g.zona_id,
    zonaKode: g.zona_kode,
    antarRumahTersedia: g.antar_tersedia,
    gudangId: g.gudang_id,
    hostAkunId: g.host_akun_id,
    slot: { id: g.slot_id, status: slot.status, cutOffPada: waktu(slot.cut_off_pada) },
    pilihanGagalDibukaPada:
      g.pilihan_gagal_dibuka_pada === null ? null : waktu(g.pilihan_gagal_dibuka_pada),
    persiapanJ04Pada: g.persiapan_j04_pada === null ? null : waktu(g.persiapan_j04_pada),
  };
}

interface BarisPesertaMentah extends Record<string, unknown> {
  id: string;
  akun_id: string;
  peran: string;
  bergabung_pada: Date | string;
  cara_kirim: string | null;
  alamat_id: string | null;
  drop_point_id: string | null;
  jenis_pelanggan: string;
  nama_panggilan: string | null;
  siap: boolean;
  pakai_saldo: boolean;
  siap_total_rp: string | null;
}

async function bacaPeserta(
  tx: Pembaca,
  grupId: string,
): Promise<{ peserta: PesertaCheckout[]; samaran: Map<string, string> }> {
  const ps = await tx.execute<BarisPesertaMentah>(sql`
    SELECT p.id, p.akun_id, p.peran, p.bergabung_pada, p.cara_kirim, p.alamat_id, p.drop_point_id,
           a.jenis_pelanggan, a.nama_panggilan, k.siap_pada IS NOT NULL AS siap, k.pakai_saldo,
           k.siap_total_rp::text AS siap_total_rp
      FROM peserta_grup p
      JOIN akun a ON a.id = p.akun_id
      JOIN keranjang k ON k.id = p.keranjang_id
     WHERE p.grup_id = ${grupId}
       AND p.status NOT IN (${sql.join(
         daftarNonaktif.map((s) => sql`${s}`),
         sql`, `,
       )})
       AND a.status = 'AKTIF'
     ORDER BY p.id`);
  const it = await tx.execute<{ peserta_id: string; satuan_jual_id: string; qty: number }>(sql`
    SELECT p.id AS peserta_id, i.satuan_jual_id, i.qty
      FROM item_keranjang i JOIN peserta_grup p ON p.keranjang_id = i.keranjang_id
     WHERE p.grup_id = ${grupId}
     ORDER BY i.dibuat_pada, i.id`);
  const baris = new Map<string, { satuanJualId: string; qty: number }[]>();
  for (const b of it.rows) {
    const d = baris.get(b.peserta_id) ?? [];
    d.push({ satuanJualId: b.satuan_jual_id, qty: b.qty });
    baris.set(b.peserta_id, d);
  }
  const samaran = new Map<string, string>();
  const peserta = ps.rows.map((p): PesertaCheckout => {
    samaran.set(p.id, namaSamaran(p.nama_panggilan));
    const caraKirim =
      p.cara_kirim === "ANTAR_RUMAH" || p.cara_kirim === "DROP_POINT" ? p.cara_kirim : null;
    return {
      pesertaId: p.id,
      akunId: p.akun_id,
      peran: p.peran === "HOST" ? "HOST" : "ANGGOTA",
      bergabungPada: waktu(p.bergabung_pada),
      levelAkun: levelDariJenisPelanggan(p.jenis_pelanggan),
      caraKirim,
      tujuanId: p.alamat_id ?? p.drop_point_id,
      siap: p.siap,
      pakaiSaldo: p.pakai_saldo,
      totalDisetujuiRp: p.siap_total_rp === null ? null : angka(p.siap_total_rp),
      baris: baris.get(p.id) ?? [],
    };
  });
  return { peserta, samaran };
}

async function bacaTujuanSaya(
  tx: Pembaca,
  grupId: string,
  akunId: string,
): Promise<DataCheckout["tujuanSaya"]> {
  const r = await tx.execute<{
    cara_kirim: string | null;
    dp_kode: string | null;
    dp_nama: string | null;
    dp_jam: string | null;
    alamat_id: string | null;
    alamat_label: string | null;
    pilihan_saat_gagal: string;
  }>(sql`
    SELECT p.cara_kirim, d.kode_konfig AS dp_kode, d.nama AS dp_nama, d.jam_ambil AS dp_jam,
           a.id AS alamat_id, a.label AS alamat_label, p.pilihan_saat_gagal
      FROM peserta_grup p
      LEFT JOIN drop_point d ON d.id = p.drop_point_id
      LEFT JOIN alamat a ON a.id = p.alamat_id
     WHERE p.grup_id = ${grupId} AND p.akun_id = ${akunId}
       AND p.status NOT IN (${sql.join(
         daftarNonaktif.map((s) => sql`${s}`),
         sql`, `,
       )})`);
  const t = r.rows[0];
  if (!t) return null;
  return {
    caraKirim:
      t.cara_kirim === "ANTAR_RUMAH" || t.cara_kirim === "DROP_POINT" ? t.cara_kirim : null,
    dropPoint:
      t.dp_kode && t.dp_nama ? { kode: t.dp_kode, nama: t.dp_nama, jamAmbil: t.dp_jam } : null,
    // Hanya label (bukan teks alamat/koordinat) — respons pratinjau tidak membawa PII alamat.
    alamat: t.alamat_id ? { id: t.alamat_id, label: t.alamat_label } : null,
    pilihanSaatGagal: t.pilihan_saat_gagal,
  };
}

async function bacaTagihanSaya(
  tx: Pembaca,
  grupId: string,
  akunId: string,
): Promise<TagihanRingkas[]> {
  const r = await tx
    .select({
      id: invoice.id,
      nomor: invoice.nomor,
      status: invoice.status,
      gabungan: invoice.gabungan,
      pembayarAkunId: invoice.pembayarAkunId,
      totalRp: invoice.totalRp,
      saldoDipakaiRp: invoice.saldoDipakaiRp,
      sisaBayarRp: invoice.sisaBayarRp,
      kedaluwarsaPada: invoice.kedaluwarsaPada,
    })
    .from(invoice)
    .where(
      and(
        eq(invoice.grupId, grupId),
        eq(invoice.pembayarAkunId, akunId),
        notInArray(invoice.status, ["DIGANTI"]),
      ),
    )
    .orderBy(invoice.id);
  // Tagihan grup selalu XENDIT → kedaluwarsa terisi (CHECK `invoice_ttl_sesuai_metode`, migrasi 0022).
  return r.map((t) => ({ ...t, kedaluwarsaPada: t.kedaluwarsaPada ?? new Date(0) }));
}

// ---------------------------------------------------------------------------------------------
// Tulis
// ---------------------------------------------------------------------------------------------

export function nomorTagihan(sekarang: Date): string {
  // Nomor publik: tanggal WIB + 10 hex acak (CSPRNG). Unik dijaga UK `invoice_nomor_uk`.
  const wib = new Date(sekarang.getTime() + 7 * JAM_MS)
    .toISOString()
    .slice(0, 10)
    .replaceAll("-", "");
  return `NKT-${wib}-${randomBytes(5).toString("hex").toUpperCase()}`;
}

interface KomponenTagihan {
  readonly subtotalBarangRp: number;
  readonly potonganRp: number;
  readonly biayaAdminRp: number;
  readonly ongkirRp: number;
  readonly subsidiOngkirRp: number;
  readonly totalRp: number;
  /** 0 bila semua baris bebas PPN; null = rincian menunggu konsultan pajak (CK-06). */
  readonly ppnRp: number | null;
}

const ppnTagihan = (rs: readonly RincianPeserta[]) =>
  rs.every((r) => r.statusPpn === "BEBAS_PPN") ? 0 : null;

async function sisipkanTagihan(
  tx: Tx,
  m: {
    grupId: string;
    pembayarAkunId: string;
    gabungan: boolean;
    menggantikan: readonly string[];
    komponen: KomponenTagihan;
    ttlMenit: number;
    sekarang: Date;
    /** T-069 N-07: terbit otomatis → kedaluwarsa tepat di cut-off (≤ terbit + TTL). */
    otomatisSampai?: Date;
  },
): Promise<{ id: string; kedaluwarsaPada: Date }> {
  const penuh = m.sekarang.getTime() + m.ttlMenit * 60_000;
  const kedaluwarsaPada = new Date(
    m.otomatisSampai === undefined ? penuh : Math.min(penuh, m.otomatisSampai.getTime()),
  );
  const [b] = await tx
    .insert(invoice)
    .values({
      nomor: nomorTagihan(m.sekarang),
      grupId: m.grupId,
      pembayarAkunId: m.pembayarAkunId,
      gabungan: m.gabungan,
      status: "DITERBITKAN",
      diterbitkanPada: m.sekarang,
      ttlMenit: m.ttlMenit,
      kedaluwarsaPada,
      menggantikanInvoiceIds: [...m.menggantikan],
      subtotalBarangRp: m.komponen.subtotalBarangRp,
      potonganRp: m.komponen.potonganRp,
      biayaAdminRp: m.komponen.biayaAdminRp,
      ongkirRp: m.komponen.ongkirRp,
      subsidiOngkirRp: m.komponen.subsidiOngkirRp,
      ppnRp: m.komponen.ppnRp,
      totalRp: m.komponen.totalRp,
      saldoDipakaiRp: 0,
      sisaBayarRp: m.komponen.totalRp,
      terbitOtomatis: m.otomatisSampai !== undefined,
    })
    .returning({ id: invoice.id });
  if (!b) throw new Error("insert invoice tanpa id");
  return { id: b.id, kedaluwarsaPada };
}

/** Baris tagihan satu peserta (K-15) + reservasi stok per baris BARANG (A-07). */
async function tulisBarisPeserta(
  tx: Tx,
  m: {
    invoiceId: string;
    r: RincianPeserta;
    gudangId: string;
    batasBawahBp: number | null;
    versiHarga: (kanonik: string) => string;
    /** BS-04: berat satuan terkunci (gram) untuk snapshot baris. */
    berat: ReadonlyMap<string, number>;
  },
): Promise<void> {
  const { r } = m;
  for (const b of r.baris) {
    const pakaiPromo = b.potonganRp + b.subsidiOngkirRp > 0;
    const [baris] = await tx
      .insert(barisInvoice)
      .values({
        invoiceId: m.invoiceId,
        pesertaId: r.pesertaId,
        jenis: "BARANG",
        satuanJualId: b.satuanJualId,
        namaSnapshot: b.namaSnapshot,
        qty: b.qty,
        levelHarga: b.levelHarga,
        hargaDibayarRp: b.hargaRp,
        modalSnapshotRp: b.modalRp,
        versiHarga: m.versiHarga(b.kanonikVersi),
        potonganBarisRp: b.potonganRp,
        subsidiOngkirBarisRp: b.subsidiOngkirRp,
        bebasPpn: b.bebasPpn,
        // CK-06: rincian PPN baris kena PPN menunggu konsultan pajak (K-28); bebas PPN = 0.
        ppnBarisRp: b.bebasPpn ? 0 : null,
        nilaiRp: b.nilaiRp,
        ppnFaktorPembilang: b.phi.pembilang,
        ppnFaktorPenyebut: b.phi.penyebut,
        promoBatasBawahBp: pakaiPromo ? m.batasBawahBp : null,
        beratGramSnapshot: snapshotBerat(m.berat.get(b.satuanJualId)),
      })
      .returning({ id: barisInvoice.id });
    if (!baris) throw new Error("insert baris tanpa id");
    await tx.insert(reservasiStok).values({
      barisInvoiceId: baris.id,
      skuId: b.skuId,
      gudangId: m.gudangId,
      qtySatuanDasar: b.qty * b.isiSatuanDasar,
      status: "AKTIF",
    });
  }
  // Baris non-barang per peserta: Σ nilai semua baris peserta = bagiannya di total tagihan (CO-10).
  const lain: { jenis: string; nama: string; nilai: number }[] = [
    { jenis: "DISKON", nama: "Diskon", nilai: 0 - Number(r.potonganRp) },
    { jenis: "BIAYA_ADMIN", nama: "Biaya admin", nilai: r.biayaAdminRp },
    { jenis: "ONGKIR", nama: "Ongkir", nilai: r.ongkirRp },
    { jenis: "SUBSIDI_ONGKIR", nama: "Gratis ongkir", nilai: 0 - Number(r.subsidiOngkirRp) },
  ];
  for (const x of lain) {
    if (x.nilai === 0) continue;
    await tx.insert(barisInvoice).values({
      invoiceId: m.invoiceId,
      pesertaId: r.pesertaId,
      jenis: x.jenis,
      namaSnapshot: x.nama,
      qty: 1,
      nilaiRp: x.nilai,
    });
  }
}

/**
 * Stok SKU di gudang (posisi "stok SKU" urutan kunci): FOR UPDATE urut sku_id, lalu Σ reservasi. Dipakai
 * penerbitan grup dan pesanan individu (T-051).
 */
export async function kunciDanCekStokBaris(
  tx: Tx,
  gudangId: string,
  baris: readonly BarisBarangRencana[],
  o: Pick<OpsiRepoCheckout, "sumberStok" | "maksUmurDataMenit">,
  sekarang: Date,
): Promise<void> {
  const perSku = new Map<string, { butuh: bigint; satuan: Set<string> }>();
  for (const b of baris) {
    const x = perSku.get(b.skuId) ?? { butuh: 0n, satuan: new Set<string>() };
    x.butuh += BigInt(b.qty) * BigInt(b.isiSatuanDasar);
    x.satuan.add(b.satuanJualId);
    perSku.set(b.skuId, x);
  }
  const skuIds = [...perSku.keys()].sort();
  if (skuIds.length === 0) return;
  const daftar = sql.join(
    skuIds.map((s) => sql`${s}::uuid`),
    sql`, `,
  );
  const stok = await tx.execute<{ sku_id: string; tersedia: string; data_pada: Date | string }>(sql`
    SELECT sku_id, tersedia::text AS tersedia, data_pada FROM stok_lokasi
     WHERE gudang_id = ${gudangId} AND sku_id IN (${daftar})
     ORDER BY sku_id FOR UPDATE`);
  // T-066 (mode lokal): `tersedia` = stok rak yang belum dipicking, jadi unit teralokasi grup HARGA_TERKUNCI
  // (reservasi TERPAKAI sejak cut-off, belum dipicking) ikut dikurangkan — rumus yang sama dengan klaim
  // CO-06 cut-off. Saat picking diterima grup → DIPROSES dan unit itu pindah menjadi pengurangan `tersedia`
  // (repo pengiriman) di bawah kunci stok yang sama, jadi stok bebas tidak melonjak di antaranya.
  // Mode Gudang: tetap Σ reservasi AKTIF (semantik `tersedia` milik Gudang).
  const res =
    o.sumberStok === "local"
      ? await tx.execute<{ sku_id: string; n: string }>(sql`
    SELECT sku_id, SUM(n)::text AS n FROM (
      SELECT sku_id, qty_satuan_dasar::bigint AS n FROM reservasi_stok
       WHERE gudang_id = ${gudangId} AND sku_id IN (${daftar}) AND status = 'AKTIF'
      UNION ALL
      -- Dari sisi grup (sedikit & sementara) agar tidak memindai riwayat reservasi TERPAKAI.
      SELECT r.sku_id, COALESCE(b.qty_teralokasi, 0)::bigint * sj.isi_satuan_dasar AS n
        FROM grup g
        JOIN invoice i ON i.grup_id = g.id
        JOIN baris_invoice b ON b.invoice_id = i.id
        JOIN reservasi_stok r ON r.baris_invoice_id = b.id
        JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
       WHERE g.status = 'HARGA_TERKUNCI' AND r.status = 'TERPAKAI'
         AND r.gudang_id = ${gudangId} AND r.sku_id IN (${daftar})
    ) x GROUP BY sku_id`)
      : await tx.execute<{ sku_id: string; n: string }>(sql`
    SELECT sku_id, sum(qty_satuan_dasar)::text AS n FROM reservasi_stok
     WHERE gudang_id = ${gudangId} AND sku_id IN (${daftar}) AND status = 'AKTIF'
     GROUP BY sku_id`);
  const tersedia = new Map(stok.rows.map((r) => [r.sku_id, r]));
  const dipesan = new Map(res.rows.map((r) => [r.sku_id, BigInt(r.n)]));
  const kurang = new Set<string>();
  let basi = false;
  for (const sku of skuIds) {
    const s = tersedia.get(sku);
    const kebutuhan = perSku.get(sku);
    if (!kebutuhan) continue;
    if (!s) {
      for (const id of kebutuhan.satuan) kurang.add(id);
      continue;
    }
    // P-10/T-009 §6: data Gudang lebih tua dari batas (atau di masa depan) = tidak diketahui, bukan habis.
    const umur = sekarang.getTime() - waktu(s.data_pada).getTime();
    if (o.sumberStok !== "local" && (umur > o.maksUmurDataMenit * 60_000 || umur < -60_000)) {
      basi = true;
    }
    if (BigInt(s.tersedia) - (dipesan.get(sku) ?? 0n) < kebutuhan.butuh) {
      for (const id of kebutuhan.satuan) kurang.add(id);
    }
  }
  if (basi) throw new GalatCheckout("STOK_SEDANG_DICEK");
  if (kurang.size > 0) {
    throw new GalatCheckout("STOK_KURANG", { satuanJualIds: [...kurang].sort() });
  }
}

interface ReservasiPromoPerlu {
  readonly jenis: JenisAturanPromo;
  readonly aturanId: string;
  readonly invoiceId: string;
  readonly akunId: string;
}

/** T-032 §5a.3d: DISKON lalu GRATIS_ONGKIR, di dalam jenis urut aturanId (lalu tagihan). */
function urutReservasi(xs: ReservasiPromoPerlu[]): ReservasiPromoPerlu[] {
  const bobot = (j: JenisAturanPromo) => (j === "DISKON" ? 0 : 1);
  return [...xs].sort(
    (a, b) =>
      bobot(a.jenis) - bobot(b.jenis) ||
      (a.aturanId < b.aturanId ? -1 : a.aturanId > b.aturanId ? 1 : 0) ||
      (a.invoiceId < b.invoiceId ? -1 : a.invoiceId > b.invoiceId ? 1 : 0),
  );
}

function reservasiDari(
  rs: readonly RincianPeserta[],
  invoicePerPeserta: ReadonlyMap<string, string>,
): ReservasiPromoPerlu[] {
  const hasil: ReservasiPromoPerlu[] = [];
  for (const r of rs) {
    const invoiceId = invoicePerPeserta.get(r.pesertaId);
    if (!invoiceId) continue;
    if (r.diskonAturanId) {
      hasil.push({ jenis: "DISKON", aturanId: r.diskonAturanId, invoiceId, akunId: r.akunId });
    }
    if (r.gratisOngkir.aturanId) {
      hasil.push({
        jenis: "GRATIS_ONGKIR",
        aturanId: r.gratisOngkir.aturanId,
        invoiceId,
        akunId: r.akunId,
      });
    }
  }
  return urutReservasi(hasil);
}

const kuota = buatKuotaPromo();

async function reservasiSemua(tx: Tx, xs: readonly ReservasiPromoPerlu[]): Promise<void> {
  const gagal: string[] = [];
  for (const x of xs) {
    const h = await kuota.reservasi(tx, x);
    if (!h.ok) {
      // Reservasi rantai lama yang aturannya berakhir wajib dilepas (T-032 §5a.3e) — transaksi ini
      // di-rollback seluruhnya oleh pemanggil, jadi cukup dicatat sebagai pasangan yang dikecualikan.
      gagal.push(`${x.akunId}:${x.aturanId}`);
    }
  }
  if (gagal.length > 0) throw new UlangiTanpaPromo(gagal);
}

async function tulisOutboxWa(
  tx: Tx,
  o: {
    template: "tagihan_terbit" | "tagihan_dibayar_host";
    kunci: string;
    grupId: string;
    invoiceId: string;
    akunId: string;
    sekarang: Date;
    kedaluwarsaPada: Date;
  },
): Promise<void> {
  // Payload hanya id (T-010 §1.0). Nama grup & jam diambil pengirim tepat sebelum kirim.
  await tx
    .insert(outbox)
    .values({
      grupId: o.grupId,
      jenis: "WA",
      kunciIdempotensi: o.kunci,
      payload: {
        template: o.template,
        versi: 1,
        peristiwa: "TAGIHAN_TERBIT",
        kritis: true,
        akunId: o.akunId,
        ref: { jenis: "invoice", id: o.invoiceId },
        parameter: { grupId: o.grupId, invoiceId: o.invoiceId },
      },
      kirimSetelah: o.sekarang,
      kedaluwarsaPesan: o.kedaluwarsaPada,
    })
    .onConflictDoNothing({ target: outbox.kunciIdempotensi });
}

/** Cache `grup.akun_lunas` dihitung ulang dari peserta (pola T-030). */
async function hitungUlangAkunLunas(tx: Tx, grupId: string): Promise<void> {
  await tx.execute(sql`
    UPDATE grup SET akun_lunas = (
      SELECT count(DISTINCT p.akun_id) FROM peserta_grup p
       WHERE p.grup_id = ${grupId}
         AND p.status IN ('LUNAS', 'TERKUNCI', 'DIPROSES', 'DIKIRIM', 'SIAP_DIAMBIL', 'DITERIMA',
                          'DITOLAK', 'DANA_DITAHAN', 'TIDAK_DIAMBIL'))
     WHERE id = ${grupId}`);
}

async function ulangTerbit(tx: Tx, g: GrupCheckout, m: PerintahTerbit): Promise<HasilTerbit> {
  // T-069: J-04 menemukan grup sudah bertagihan (host/run lain lebih dulu) → tanpa efek.
  if (m.sistem) throw new GalatCheckout("TAGIHAN_SUDAH_TERBIT");
  if (m.akunId !== g.hostAkunId) throw new GalatCheckout("BUKAN_HOST");
  const [a] = await tx
    .select({ data: logAudit.data })
    .from(logAudit)
    .where(and(eq(logAudit.jenis, JENIS_AUDIT_TERBIT), eq(logAudit.refId, g.id)))
    .limit(1);
  const data = (a?.data ?? {}) as { kunci?: unknown; caraBayar?: unknown };
  const sama = !m.kunciDariKlien || data.kunci === m.kunci || data.kunci === undefined;
  if (!sama || data.caraBayar !== m.caraBayar) throw new GalatCheckout("TAGIHAN_SUDAH_TERBIT");
  const semua = await tx
    .select({ id: invoice.id })
    .from(invoice)
    .where(and(eq(invoice.grupId, g.id), notInArray(invoice.status, ["DIGANTI"])));
  return {
    jenis: "ULANG",
    grupId: g.id,
    caraBayar: m.caraBayar,
    tagihanSaya: await bacaTagihanSaya(tx, g.id, m.akunId),
    jumlahTagihan: semua.length,
  };
}

async function terbitkanDalam(tx: Tx, m: PerintahTerbit, o: OpsiRepoCheckout) {
  const lockMs = Math.trunc(o.lockTimeoutMs ?? 5_000);
  await tx.execute(sql.raw(`SET LOCAL lock_timeout = ${String(lockMs)}`));

  // 1–2. grup FOR UPDATE → slot FOR SHARE.
  const g = await bacaGrup(tx, m.kode, true);
  if (!g) return null;
  // Idempoten (K-22: satu penerbitan per grup): grup sudah bertagihan → kembalikan hasil lama.
  if (g.tagihanDiterbitkanPada !== null) return ulangTerbit(tx, g, m);
  // T-078a (K2, MG-02): gudang pemenuhan FOR SHARE (sesudah slot) — gudang nonaktif tidak menerbitkan tagihan
  // baru. Grup yang sudah bertagihan tidak terdampak (dikembalikan di atas). Berlaku manual & J-04.
  if (!(await kunciGudangAktif(tx, g.gudangId))) throw new GalatCheckout("GUDANG_NONAKTIF");

  // Data grup dibaca ulang di dalam kunci; wajib sama dengan yang dipakai menyusun rencana.
  const { peserta: pesertaDb } = await bacaPeserta(tx, g.id);
  if (!pesertaDb.some((p) => p.akunId === m.akunId)) {
    if (m.sistem) throw new RencanaBasi();
    return null;
  }
  const sistem = m.sistem ?? null;
  if (sistem) {
    // T-069 J-04: host berubah sejak data dibaca (mis. host lama dikeluarkan) → ulangi dari awal.
    if (g.hostAkunId !== m.akunId) throw new RencanaBasi();
    cekBolehTerbitOtomatis({
      statusGrup: g.status,
      statusSlot: g.slot.status,
      cutOffPada: g.slot.cutOffPada,
      ttlMenit: m.ttlMenit,
      sekarang: m.sekarang,
    });
    // O-08: peserta yang dialihkan wajib masih antar rumah (data tidak berubah sejak ongkir dihitung).
    const alih = new Set(sistem.pengalihan?.pesertaIds ?? []);
    if (
      pesertaDb.filter((p) => alih.has(p.pesertaId) && p.caraKirim === "ANTAR_RUMAH").length !==
      alih.size
    ) {
      throw new RencanaBasi();
    }
  } else {
    // CWE-367: terbit manual yang menunggu kunci sampai sesudah persiapan J-04 → sama dengan lewat batas (A-04).
    if (g.persiapanJ04Pada !== null) throw new GalatCheckout("MELEWATI_BATAS_TERBIT");
    cekBolehTerbit({
      akunSesiId: m.akunId,
      hostAkunId: g.hostAkunId,
      statusGrup: g.status,
      statusSlot: g.slot.status,
      cutOffPada: g.slot.cutOffPada,
      ttlMenit: m.ttlMenit,
      sekarang: m.sekarang,
      peserta: pesertaDb,
    });
  }
  const peserta = terapkanPengalihan(pesertaDb, sistem?.pengalihan ?? null);
  const rencana = m.rencana;
  if (rencana === null || sidikCheckout(peserta) !== m.sidik) throw new RencanaBasi();
  if (sistem && rencana.jenisHargaGrup === "GRUP" && sistem.hargaSatuanPaksa)
    throw new RencanaBasi();
  // Probe R4: persetujuan host atas nominal yang dibayarnya, dibandingkan dengan rencana di dalam kunci.
  if (!sistem && (m.caraBayar === "HOST" || m.pakaiSaldo)) {
    const totalHost =
      m.caraBayar === "HOST"
        ? rencana.gabungan.totalRp
        : (rencana.peserta.find((r) => r.akunId === g.hostAkunId)?.totalRp ?? 0);
    if (m.totalDisetujuiHostRp !== totalHost) {
      throw new GalatCheckout("CHECKOUT_BERUBAH", { totalTerbaruRp: totalHost });
    }
  }

  // 3. stok SKU (A-07: reservasi saat tagihan terbit, P-08).
  await kunciDanCekStokBaris(
    tx,
    g.gudangId,
    rencana.peserta.flatMap((p) => p.baris),
    o,
    m.sekarang,
  );

  // 3b. K-15/P-10 (putaran 1): modal TERKINI dibaca ulang di dalam transaksi (posisi stok SKU). Rencana
  // disusun dari snapshot katalog di luar transaksi; modal yang berbeda → RencanaBasi (ulang dari awal),
  // sehingga tagihan tidak pernah memakai modal basi. T-055: `satuan_jual` FOR SHARE lebih dulu (race ganti
  // timpaan oleh admin/impor yang memegang `satuan_jual` FOR UPDATE).
  await cekModalTerkiniBaris(
    tx,
    rencana.peserta.flatMap((p) => p.baris),
  );

  // 3c. CD-06: kapasitas slot (antar rumah + drop point), setelah stok & modal, sebelum peserta/invoice.
  // BS-04: berat yang dibaca di sini (satuan_jual FOR SHARE) di-snapshot ke baris tagihan.
  const beratTerkunci = await kunciDanCekKapasitasSlot(
    tx,
    g.slot.id,
    rencana.peserta.flatMap((p) => p.baris),
  );

  // 4. peserta FOR UPDATE (urut id).
  await tx
    .select({ id: pesertaGrup.id })
    .from(pesertaGrup)
    .where(and(eq(pesertaGrup.grupId, g.id), notInArray(pesertaGrup.status, daftarNonaktif)))
    .orderBy(pesertaGrup.id)
    .for("update");
  // 4a. T-069 (CWE-367): penerbitan SISTEM hanya sesudah persiapan J-04, dan isi grup di bawah kunci wajib masih
  // sesuai rencana persiapan: tidak ada anggota AKTIF berbarang yang kini akan dikeluarkan / BATAL K-11 (mis. akun
  // beku diaktifkan lagi sesudah persiapan) dan hasil sama → selain itu RencanaBasi (ulang / N-07).
  if (sistem) {
    if (g.persiapanJ04Pada === null) throw new RencanaBasi();
    const kt = await bacaKonfigTerbit(tx);
    if (kt.ttlMenit === null) throw new GalatCheckout("KONFIGURASI_BELUM_SIAP");
    const ulang = rencanaPersiapan({
      anggota: await kunciAnggota(tx, g.id),
      hostAkunId: g.hostAkunId,
      minAkun: g.minAkun,
      batas: batasTerbit(g.slot.cutOffPada, kt.ttlMenit),
      menitPerlindungan: kt.menitPerlindungan,
      pilihanGagalDibuka: g.pilihanGagalDibukaPada !== null,
    });
    const harap = sistem.hargaSatuanPaksa ? "TERBIT_SATUAN" : "TERBIT";
    if (
      ulang.dikeluarkan.length > 0 ||
      ulang.batalK11.length > 0 ||
      ulang.hostBaru !== null ||
      ulang.hasil.jenis !== harap
    ) {
      throw new RencanaBasi();
    }
  }

  // 4b. T-069 O-08: peserta antar rumah → drop point (ongkir 0), di bawah kunci peserta, sebelum tagihan.
  const pengalihan = sistem?.pengalihan ?? null;
  if (pengalihan !== null && pengalihan.pesertaIds.length > 0) {
    const u = await tx
      .update(pesertaGrup)
      .set({
        caraKirim: "DROP_POINT",
        dropPointId: pengalihan.dropPointId,
        alamatId: null,
        diubahPada: m.sekarang,
      })
      .where(
        and(
          inArray(pesertaGrup.id, [...pengalihan.pesertaIds]),
          eq(pesertaGrup.caraKirim, "ANTAR_RUMAH"),
        ),
      )
      .returning({ id: pesertaGrup.id });
    if (u.length !== pengalihan.pesertaIds.length) throw new RencanaBasi();
  }
  const otomatisSampai = sistem ? g.slot.cutOffPada : undefined;

  const ppn = (rs: readonly RincianPeserta[]) => ppnTagihan(rs);
  const tagihanBaru: {
    id: string;
    pembayar: string;
    kedaluwarsaPada: Date;
    pakaiSaldo: boolean;
  }[] = [];

  if (m.caraBayar === "SENDIRI") {
    // 5. Satu tagihan per akun berbarang (pembayar = akun itu sendiri).
    const perPeserta = new Map<string, string>();
    const pesertaPerId = new Map(peserta.map((p) => [p.pesertaId, p]));
    for (const r of rencana.peserta) {
      const t = await sisipkanTagihan(tx, {
        grupId: g.id,
        pembayarAkunId: r.akunId,
        gabungan: false,
        menggantikan: [],
        komponen: { ...r, ppnRp: ppn([r]) },
        ttlMenit: m.ttlMenit,
        sekarang: m.sekarang,
        ...(otomatisSampai ? { otomatisSampai } : {}),
      });
      perPeserta.set(r.pesertaId, t.id);
      await tx
        .insert(invoicePeserta)
        .values({ invoiceId: t.id, pesertaId: r.pesertaId, grupId: g.id });
      await tulisBarisPeserta(tx, {
        invoiceId: t.id,
        r,
        gudangId: g.gudangId,
        batasBawahBp: m.batasBawahBp,
        versiHarga: m.versiHarga,
        berat: beratTerkunci,
      });
      tagihanBaru.push({
        id: t.id,
        pembayar: r.akunId,
        kedaluwarsaPada: t.kedaluwarsaPada,
        // Host memilih lewat tombol Terbitkan; anggota lewat Siap (CK-03), dan hanya bila total saat ini
        // ≤ total yang ia setujui (CK-11, probe P11). Selain itu tagihan terbit tanpa saldo.
        // T-069: terbit otomatis — host juga mengikuti pilihan Siap-nya (tidak ada tombol Terbitkan).
        pakaiSaldo:
          r.akunId === g.hostAkunId && !sistem
            ? m.pakaiSaldo
            : bolehDebitSaldoSiap(pesertaPerId.get(r.pesertaId), r.totalRp),
      });
    }
    // 6. Kuota promo (setelah baris, sebelum saldo).
    await reservasiSemua(tx, reservasiDari(rencana.peserta, perPeserta));
  } else {
    // K-17/K-37 + T-032 §5a.1/3f: tagihan per akun (perantara, pembayar = host) memegang reservasi promo
    // per akun (UK satu promo per tagihan), lalu DIGANTI oleh SATU tagihan gabungan atas host.
    const perantara = new Map<string, string>();
    for (const r of rencana.peserta) {
      const t = await sisipkanTagihan(tx, {
        grupId: g.id,
        pembayarAkunId: g.hostAkunId,
        gabungan: false,
        menggantikan: [],
        komponen: { ...r, ppnRp: ppn([r]) },
        ttlMenit: m.ttlMenit,
        sekarang: m.sekarang,
        ...(otomatisSampai ? { otomatisSampai } : {}),
      });
      perantara.set(r.pesertaId, t.id);
      await tx
        .insert(invoicePeserta)
        .values({ invoiceId: t.id, pesertaId: r.pesertaId, grupId: g.id });
    }
    await reservasiSemua(tx, reservasiDari(rencana.peserta, perantara));
    const lamaIds = [...perantara.values()].sort();
    // invoice_peserta perantara dinonaktifkan SELAGI masih DITERBITKAN (trigger 0010 §3e), lalu DIGANTI.
    await tx
      .update(invoicePeserta)
      .set({ aktif: false, diubahPada: m.sekarang })
      .where(inArray(invoicePeserta.invoiceId, lamaIds));
    await tx
      .update(invoice)
      .set({ status: "DIGANTI" })
      .where(and(inArray(invoice.id, lamaIds), eq(invoice.status, "DITERBITKAN")));
    const gab = rencana.gabungan;
    const t = await sisipkanTagihan(tx, {
      grupId: g.id,
      pembayarAkunId: g.hostAkunId,
      gabungan: true,
      menggantikan: lamaIds,
      komponen: { ...gab, ppnRp: ppn(rencana.peserta) },
      ttlMenit: m.ttlMenit,
      sekarang: m.sekarang,
      ...(otomatisSampai ? { otomatisSampai } : {}),
    });
    const keG = new Map<string, string>();
    for (const r of rencana.peserta) {
      keG.set(r.pesertaId, t.id);
      await tx
        .insert(invoicePeserta)
        .values({ invoiceId: t.id, pesertaId: r.pesertaId, grupId: g.id });
      // Ongkir per peserta antar tetap ditulis per peserta (ongkir-slot §6.2, T-023 §10).
      await tulisBarisPeserta(tx, {
        invoiceId: t.id,
        r,
        gudangId: g.gudangId,
        batasBawahBp: m.batasBawahBp,
        versiHarga: m.versiHarga,
        berat: beratTerkunci,
      });
    }
    // Reservasi lama dianggap milik tagihan gabungan (rantai K-37): panggilan ini idempoten (baru: false).
    await reservasiSemua(tx, reservasiDari(rencana.peserta, keG));
    tagihanBaru.push({
      id: t.id,
      pembayar: g.hostAkunId,
      kedaluwarsaPada: t.kedaluwarsaPada,
      pakaiSaldo: m.pakaiSaldo,
    });
  }

  // 7. Peserta berbarang → MENUNGGU_BAYAR; alamat disalin (F-25: tidak bisa diganti setelah terbit).
  const berbarang = rencana.peserta.map((p) => p.pesertaId);
  await tx
    .update(pesertaGrup)
    .set({ status: "MENUNGGU_BAYAR", diubahPada: m.sekarang })
    .where(and(inArray(pesertaGrup.id, berbarang), eq(pesertaGrup.status, "AKTIF")));
  await tx.execute(sql`
    UPDATE peserta_grup p
       SET alamat_snapshot = jsonb_build_object('label', a.label, 'alamatTeks', a.alamat_teks,
                                                'patokan', a.patokan, 'catatanKurir', a.catatan_kurir,
                                                'lat', a.lat, 'lng', a.lng)
      FROM alamat a
     WHERE a.id = p.alamat_id AND p.cara_kirim = 'ANTAR_RUMAH'
       AND p.id IN (${sql.join(
         berbarang.map((id) => sql`${id}::uuid`),
         sql`, `,
       )})`);

  // 8. Grup → TAGIHAN_TERBIT (K-22: keranjang & anggota terkunci; trigger 0004/0010).
  const [gu] = await tx
    .update(grup)
    .set({
      status: "TAGIHAN_TERBIT",
      tagihanDiterbitkanPada: m.sekarang,
      caraBayar: m.caraBayar,
      hargaGrupBerlaku: rencana.jenisHargaGrup === "GRUP",
      akunMenambahBarang: rencana.syarat.akunBerbarang,
      totalBelanjaRp: rencana.syarat.totalGrup,
      diubahPada: m.sekarang,
      ...(sistem?.hargaSatuanPaksa ? { lanjutSatuan: true } : {}),
    })
    .where(and(eq(grup.id, g.id), inArray(grup.status, ["DIBUKA", "AKTIF"])))
    .returning({ id: grup.id });
  if (!gu) throw new GalatCheckout("GRUP_TUTUP");

  // 8b. PK-14 (T-070): kuotasi ongkir grup yang dipakai tagihan ini — satu baris per unit armada (biaya armada,
  //     dasar "biaya kirim per order" LH-03). Sekali per grup (UK grup + urutan; transisi grup di atas sekali).
  const unitKuotasi = m.kuotasiOngkir ?? [];
  if (unitKuotasi.length > 0) {
    let biaya = 0n;
    for (const u of unitKuotasi) biaya += BigInt(u.ongkirRp);
    if (rencana.ongkir.grupRp === 0 || biaya > BigInt(rencana.ongkir.grupRp)) {
      // Galat bisnis (bukan 500): kuotasi tidak cocok dengan ongkir yang ditagih → host diminta muat ulang.
      throw new GalatCheckout("ONGKIR_TIDAK_TERSEDIA", { kodeOngkir: "KUOTASI_TIDAK_COCOK" });
    }
    await tx
      .insert(kuotasiOngkir)
      .values(
        unitKuotasi.map((u, i) => ({
          grupId: g.id,
          pesertaId: null,
          armadaKode: u.armadaKode,
          beratGram: u.beratGram,
          jarakMeter: u.jarakMeter,
          ongkirRp: u.ongkirRp,
          sumberAdapter: SUMBER_KUOTASI_TARIF,
          berlakuSampai: m.sekarang,
          urutanArmada: i + 1,
          rincian: {
            ...u.rincian,
            ...(i === 0
              ? { ongkirDitagihGrupRp: rencana.ongkir.grupRp, unit: unitKuotasi.length }
              : {}),
          },
          dipakaiPada: m.sekarang,
        })),
      )
      .onConflictDoNothing();
  }

  // 9. Saldo (SETELAH promo): kunciLedgerBatch lalu debitCheckout per tagihan yang memilih pakai saldo.
  const pakai = tagihanBaru.filter((t) => t.pakaiSaldo);
  if (pakai.length > 0) {
    await kunciLedgerBatch(tx, {
      invoiceIds: pakai.map((t) => t.id),
      akunIds: pakai.map((t) => t.pembayar),
    });
    for (const t of [...pakai].sort((a, b) => (a.id < b.id ? -1 : 1))) {
      const h = await debitCheckout(tx, { akunId: t.pembayar, invoiceId: t.id });
      if (!h.ok) continue; // akun dibekukan di antara baca & kunci: tagihan terbit tanpa saldo
      if (h.sisaBayarRp === 0) {
        // I2 (§4.1, §5.5): saldo menutup penuh → LUNAS seketika, tanpa Xendit; peserta → LUNAS.
        await tx
          .update(invoice)
          .set({ status: "LUNAS", lunasPada: m.sekarang })
          .where(and(eq(invoice.id, t.id), eq(invoice.status, "DITERBITKAN")));
        await tx.execute(sql`
          UPDATE peserta_grup SET status = 'LUNAS', diubah_pada = ${m.sekarang}
           WHERE status = 'MENUNGGU_BAYAR'
             AND id IN (SELECT peserta_id FROM invoice_peserta WHERE invoice_id = ${t.id} AND aktif)`);
      }
    }
    await hitungUlangAkunLunas(tx, g.id);
  }

  // 10. Outbox WA-04 / WA-04b (T-010 §2.1) untuk tagihan yang masih harus dibayar.
  const status = await tx
    .select({ id: invoice.id, status: invoice.status })
    .from(invoice)
    .where(
      inArray(
        invoice.id,
        tagihanBaru.map((t) => t.id),
      ),
    );
  const hidup = new Set(status.filter((s) => s.status === "DITERBITKAN").map((s) => s.id));
  for (const t of tagihanBaru) {
    // WA-04b (T-010 §2.1: "non-host bila HOST"): anggota diberi tahu host yang membayar, juga bila
    // tagihan gabungan langsung LUNAS lewat saldo (I2). WA-04 hanya untuk tagihan yang masih harus dibayar.
    if (m.caraBayar === "HOST") {
      for (const r of rencana.peserta) {
        if (r.akunId === g.hostAkunId) continue;
        await tulisOutboxWa(tx, {
          template: "tagihan_dibayar_host",
          kunci: kunciWaTagihanDibayarHost(t.id, r.akunId),
          grupId: g.id,
          invoiceId: t.id,
          akunId: r.akunId,
          sekarang: m.sekarang,
          kedaluwarsaPada: t.kedaluwarsaPada,
        });
      }
    }
    if (!hidup.has(t.id)) continue;
    await tulisOutboxWa(tx, {
      template: "tagihan_terbit",
      kunci: kunciWaTagihanTerbit(t.id, t.pembayar),
      grupId: g.id,
      invoiceId: t.id,
      akunId: t.pembayar,
      sekarang: m.sekarang,
      kedaluwarsaPada: t.kedaluwarsaPada,
    });
  }

  // 10b. T-069 O-08: WA-04c ke peserta yang dialihkan ke drop point (template katalog; menunggu Meta, N-01).
  if (pengalihan !== null) {
    const akunAlih = peserta.filter((p) => pengalihan.pesertaIds.includes(p.pesertaId));
    for (const p of akunAlih) {
      await tx
        .insert(outbox)
        .values({
          grupId: g.id,
          jenis: "WA",
          kunciIdempotensi: `wa:tagihan_kirim_dialihkan:grup:${g.id}:${p.akunId}`,
          payload: {
            template: "tagihan_kirim_dialihkan",
            versi: 1,
            peristiwa: "TAGIHAN_KIRIM_DIALIHKAN",
            kritis: true,
            akunId: p.akunId,
            ref: { jenis: "grup", id: g.id },
            parameter: { grupId: g.id, dropPointId: pengalihan.dropPointId },
          },
          kirimSetelah: m.sekarang,
          kedaluwarsaPesan: g.slot.cutOffPada,
        })
        .onConflictDoNothing({ target: outbox.kunciIdempotensi });
    }
  }

  // 11. Audit (append-only) + kunci idempotensi. Tanpa modal/margin/PII.
  await tx.insert(logAudit).values({
    jenis: JENIS_AUDIT_TERBIT,
    aktor: sistem ? "SISTEM" : "PENGGUNA",
    refJenis: "grup",
    refId: g.id,
    data: {
      akunId: m.akunId,
      kunci: m.kunci,
      caraBayar: m.caraBayar,
      jenisHargaGrup: rencana.jenisHargaGrup,
      tagihanIds: tagihanBaru.map((t) => t.id),
      // CK-11: anggota yang memilih pakai saldo tetapi totalnya melebihi yang disetujui (saldo tidak dipakai).
      saldoTidakDipakai:
        m.caraBayar === "SENDIRI"
          ? peserta
              .filter((p) => (sistem !== null || p.akunId !== g.hostAkunId) && p.pakaiSaldo)
              .filter((p) => {
                const r = rencana.peserta.find((x) => x.pesertaId === p.pesertaId);
                return r !== undefined && !bolehDebitSaldoAnggota(p, r.totalRp);
              })
              .map((p) => p.pesertaId)
          : [],
      jumlahPeserta: rencana.peserta.length,
      ...(sistem
        ? {
            terbitOtomatis: true,
            hargaSatuanPaksa: sistem.hargaSatuanPaksa,
            pengalihanO08:
              pengalihan === null
                ? null
                : {
                    dropPointId: pengalihan.dropPointId,
                    jumlahPeserta: pengalihan.pesertaIds.length,
                    kodeOngkir: pengalihan.kodeOngkir,
                  },
          }
        : {}),
      ongkir: { grupRp: rencana.ongkir.grupRp, ...m.auditOngkir },
      peringatanPromo: rencana.peserta.flatMap((p) =>
        p.peringatanAdmin.map((x) => ({
          kode: x.kode,
          aturanId: x.aturanId,
          satuanJualId: x.idSatuanJual,
        })),
      ),
    },
  });

  return {
    jenis: "BARU" as const,
    grupId: g.id,
    caraBayar: m.caraBayar,
    tagihanSaya: await bacaTagihanSaya(tx, g.id, m.akunId),
    jumlahTagihan: tagihanBaru.length,
  };
}

const bolehDebitSaldoSiap = (p: PesertaCheckout | undefined, total: number) =>
  p !== undefined && bolehDebitSaldoAnggota(p, total);

/**
 * Modal efektif (timpaan aktif P-25 ?? modal satuan) dikunci FOR SHARE, urut satuan; wajib = snapshot rencana.
 * `satuan_jual` dikunci FOR SHARE lebih dulu (T-055, race ganti timpaan; `bacaModalEfektifTerkunci`).
 * Beda → `RencanaBasi` (pemanggil mengulang dari awal). Dipakai grup & pesanan individu (T-051).
 */
export async function cekModalTerkiniBaris(
  tx: Tx,
  baris: readonly BarisBarangRencana[],
): Promise<void> {
  if (baris.length === 0) return;
  const efektif = await bacaModalEfektifTerkunci(
    tx,
    baris.map((b) => b.satuanJualId),
  );
  for (const b of baris) {
    if (efektif.get(b.satuanJualId) !== b.modalRp) throw new RencanaBasi();
  }
}

/**
 * CD-06 (DIPUTUSKAN 24 Des 2026 sementara; ongkir-slot.md §5.3): kapasitas `slot_kirim.kapasitas_gram` ditegakkan
 * di transaksi penerbitan (checkout grup & pesanan individu). Pemanggil WAJIB sudah memegang `slot_kirim` FOR
 * SHARE (kapasitas & status tidak berubah sampai commit) dan `satuan_jual` FOR SHARE untuk baris barunya
 * (`cekModalTerkiniBaris`, berat tidak berubah). Kapasitas NULL = tanpa batas → tanpa kunci tambahan.
 * Kapasitas terisi → kunci advisory `slot-kapasitas:{slot}` (serial antarpenerbit slot yang sama; posisi
 * sesudah modal, sebelum peserta/invoice — penerbit lain tidak memegang kunci sesudah posisi ini saat
 * menunggu, jadi tanpa siklus) lalu Σ muatan dihitung ulang dari baris tagihan hidup (READ COMMITTED: commit
 * penerbit sebelumnya sudah terlihat). Melebihi → `SLOT_PENUH` (rollback seluruh penerbitan).
 */
export async function kunciDanCekKapasitasSlot(
  tx: Tx,
  slotId: string,
  baris: readonly {
    readonly satuanJualId: string;
    readonly qty: number;
    /**
     * BS-04: berat snapshot baris yang SUDAH terbit (jadwal ulang pesanan, T-063). `undefined`/null = baca
     * berat satuan saat ini (baris baru / baris lama tanpa snapshot).
     */
    readonly beratSnapshotGram?: number | null;
  }[],
  /** `kunci: false` = perkiraan pratinjau (tanpa advisory lock). Bawaan true (penerbitan). */
  opsi: { readonly kunci?: boolean } = {},
): Promise<ReadonlyMap<string, number>> {
  // BS-04: berat satuan dibaca DI DALAM transaksi (pemanggil memegang `satuan_jual` FOR SHARE) — nilai yang
  // sama dipakai untuk cek kapasitas dan snapshot baris tagihan.
  const berat = await bacaBeratSatuan(
    tx,
    baris.map((b) => b.satuanJualId),
  );
  const k = await tx.execute<{ kapasitas: string | null }>(
    sql`SELECT kapasitas_gram::text AS kapasitas FROM slot_kirim WHERE id = ${slotId}`,
  );
  const kapasitas = k.rows[0]?.kapasitas ?? null;
  if (kapasitas === null) return berat;
  // BS-04: barang tanpa berat ditolak SEBELUM kunci slot (tidak menahan penerbit lain).
  const beratBaris = new Map<string, number | null>();
  const barisCek = baris.map((b, i) => {
    const kunci = `${String(i)}:${b.satuanJualId}`;
    beratBaris.set(kunci, b.beratSnapshotGram ?? berat.get(b.satuanJualId) ?? null);
    return { satuanJualId: kunci, qty: b.qty };
  });
  let tambahanGram: number;
  try {
    tambahanGram = beratMuatan(barisCek, beratBaris);
  } catch (e) {
    if (e instanceof GalatCheckout && e.kode === "BERAT_BELUM_DIISI") {
      const ids = new Set((e.rincian.satuanJualIds ?? []).map((x) => x.slice(x.indexOf(":") + 1)));
      throw new GalatCheckout("BERAT_BELUM_DIISI", { satuanJualIds: [...ids].sort() });
    }
    throw e;
  }
  if (opsi.kunci !== false) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`slot-kapasitas:${slotId}`}))`);
  }
  const terpakai = await muatanSlotGram(tx, slotId);
  cekKapasitasSlot({
    kapasitasGram: Number(kapasitas),
    terpakaiGram: terpakai,
    tambahanGram,
  });
  return berat;
}

/**
 * Muatan hidup slot: baris BARANG aktif dari tagihan DITERBITKAN/LUNAS — grup di slot (kecuali BATAL/GAGAL)
 * dan pesanan individu di slot. qty teralokasi (setelah cut-off) bila sudah ada. Berat = snapshot baris
 * (BS-04); baris lama tanpa snapshot memakai berat satuan saat ini.
 * T-075b: dipakai juga pemilihan slot "Belanja Bareng lagi" (tanpa kunci) agar perhitungan "penuh" SAMA.
 */
export async function muatanSlotGram(tx: Tx, slotId: string): Promise<number> {
  const t = await tx.execute<{ gram: string }>(sql`
    SELECT COALESCE(sum(x.gram), 0)::text AS gram FROM (
      SELECT COALESCE(b.berat_gram_snapshot, sj.berat_gram)::bigint * COALESCE(b.qty_teralokasi, b.qty) AS gram
        FROM grup g
        JOIN invoice i ON i.grup_id = g.id
        JOIN baris_invoice b ON b.invoice_id = i.id
        JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
       WHERE g.slot_kirim_id = ${slotId} AND g.status NOT IN ('BATAL', 'GAGAL')
         AND i.status IN ('DITERBITKAN', 'LUNAS') AND b.jenis = 'BARANG' AND NOT b.dibatalkan
      UNION ALL
      SELECT COALESCE(b.berat_gram_snapshot, sj.berat_gram)::bigint * COALESCE(b.qty_teralokasi, b.qty) AS gram
        FROM pesanan_individu p
        JOIN invoice i ON i.id = p.invoice_id
        JOIN baris_invoice b ON b.invoice_id = i.id
        JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
       WHERE p.slot_kirim_id = ${slotId} AND p.dibatalkan_pada IS NULL
         AND i.status IN ('DITERBITKAN', 'LUNAS') AND b.jenis = 'BARANG' AND NOT b.dibatalkan
    ) x`);
  return Number(t.rows[0]?.gram ?? "0");
}

/** BS-04: berat ≤ 0 / tidak diketahui = "belum diisi" → snapshot NULL (pembaca memakai berat terkini). */
export const snapshotBerat = (g: number | undefined): number | null =>
  g !== undefined && Number.isSafeInteger(g) && g > 0 ? g : null;

/** Berat satuan jual saat ini (gram) — dibaca di transaksi pemanggil (BS-04 snapshot). */
export async function bacaBeratSatuan(
  tx: Tx,
  satuanJualIds: readonly string[],
): Promise<ReadonlyMap<string, number>> {
  const ids = [...new Set(satuanJualIds)];
  const berat = new Map<string, number>();
  if (ids.length === 0) return berat;
  const r = await tx.execute<{ id: string; berat_gram: number | string }>(sql`
    SELECT id, berat_gram FROM satuan_jual
     WHERE id IN (${sql.join(
       ids.map((x) => sql`${x}::uuid`),
       sql`, `,
     )})`);
  for (const x of r.rows) berat.set(x.id, Number(x.berat_gram));
  return berat;
}

async function kunciPesertaSaya(tx: Tx, kode: string, akunId: string, sekarang: Date) {
  const g = await bacaGrup(tx, kode, true);
  if (!g) throw galatGrup("GRUP_TIDAK_DITEMUKAN");
  const [p] = await tx
    .select({
      id: pesertaGrup.id,
      keranjangId: pesertaGrup.keranjangId,
      caraKirim: pesertaGrup.caraKirim,
      alamatId: pesertaGrup.alamatId,
      dropPointId: pesertaGrup.dropPointId,
    })
    .from(pesertaGrup)
    .where(
      and(
        eq(pesertaGrup.grupId, g.id),
        eq(pesertaGrup.akunId, akunId),
        notInArray(pesertaGrup.status, daftarNonaktif),
      ),
    )
    .for("update");
  // Bukan anggota → 404 (tidak membedakan grup ada/tidak, CWE-639).
  if (!p) throw galatGrup("GRUP_TIDAK_DITEMUKAN");
  // K-22 / F-25: hanya selama grup mengumpulkan, slot DIBUKA, sebelum cut-off.
  cekBolehUbahKeranjang(
    { status: g.status, tagihanDiterbitkanPada: g.tagihanDiterbitkanPada },
    g.slot,
    sekarang,
  );
  // T-069 (K-39/A-04): setelah batas terbit, Siap & tujuan dibekukan (J-04 memproses).
  cekBelumLewatBatasTerbit(g.slot.cutOffPada, (await bacaKonfig(tx)).ttlMenit, sekarang);
  // CWE-367: `sekarang` diambil sebelum kunci → penanda persiapan J-04 (ditulis di bawah kunci grup yang sama).
  if (g.persiapanJ04Pada !== null) throw galatGrup("MELEWATI_BATAS_CHECKOUT");
  return { g, p };
}

export function buatRepoCheckout(db: Db, o: OpsiRepoCheckout): RepoCheckout {
  return {
    baca: (kode, akunId) =>
      db.transaction(
        async (tx): Promise<DataCheckout | null> => {
          const g = await bacaGrup(tx, kode, false);
          if (!g) return null;
          const [{ peserta, samaran }, tujuanSaya, konfig] = [
            await bacaPeserta(tx, g.id),
            await bacaTujuanSaya(tx, g.id, akunId),
            await bacaKonfig(tx),
          ];
          return { grup: g, peserta, samaran, tujuanSaya, konfig };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),

    async dataOngkir(grupId) {
      const ps = await db.execute<{
        id: string;
        lat: string | null;
        lng: string | null;
        zona_cocok: boolean;
        gudang_kode: string | null;
      }>(sql`
        SELECT p.id, a.lat::text AS lat, a.lng::text AS lng, (a.zona_id = g.zona_id) AS zona_cocok,
               gd.kode_konfig AS gudang_kode
          FROM peserta_grup p
          JOIN grup g ON g.id = p.grup_id
          JOIN gudang gd ON gd.id = g.gudang_id
          JOIN akun ak ON ak.id = p.akun_id
          LEFT JOIN alamat a ON a.id = p.alamat_id AND a.akun_id = p.akun_id AND a.dihapus_pada IS NULL
         WHERE p.grup_id = ${grupId} AND p.cara_kirim = 'ANTAR_RUMAH' AND ak.status = 'AKTIF'
           AND p.status NOT IN (${sql.join(
             daftarNonaktif.map((s) => sql`${s}`),
             sql`, `,
           )})
         ORDER BY p.id`);
      const it = await db.execute<{
        peserta_id: string;
        satuan_jual_id: string;
        qty: number;
        berat_gram: number | null;
      }>(sql`
        SELECT p.id AS peserta_id, i.satuan_jual_id, i.qty,
               CASE WHEN sj.tayang THEN sj.berat_gram END AS berat_gram
          FROM item_keranjang i
          JOIN peserta_grup p ON p.keranjang_id = i.keranjang_id
          JOIN satuan_jual sj ON sj.id = i.satuan_jual_id
         WHERE p.grup_id = ${grupId} AND p.cara_kirim = 'ANTAR_RUMAH'`);
      const baris = new Map<string, PesertaOngkir["baris"][number][]>();
      for (const b of it.rows) {
        const d = baris.get(b.peserta_id) ?? [];
        d.push({ satuanJualId: b.satuan_jual_id, qty: b.qty, beratGram: b.berat_gram });
        baris.set(b.peserta_id, d);
      }
      const ke = (v: string | null) => (v === null ? null : Number(v));
      return {
        gudangKode: ps.rows[0]?.gudang_kode ?? (await kodeGudangGrup(db, grupId)),
        peserta: ps.rows.map((p) => {
          const lat = ke(p.lat);
          const lng = ke(p.lng);
          return {
            pesertaId: p.id,
            titik:
              lat !== null && lng !== null && Number.isFinite(lat) && Number.isFinite(lng)
                ? { lat, lng }
                : null,
            zonaCocok: p.zona_cocok,
            baris: baris.get(p.id) ?? [],
          };
        }),
        armada: await bacaKonfigArmada(db),
        ongkirMinimumRp: angkaMinimum(
          (
            await db.execute<{ m: string | null }>(sql`
              SELECT z.ongkir_minimum_rp::text AS m FROM grup g JOIN zona z ON z.id = g.zona_id
               WHERE g.id = ${grupId}`)
          ).rows[0]?.m ?? null,
        ),
      };
    },

    async promo(akunIds) {
      const [konfig, aturan] = await Promise.all([bacaKonfigPromo(db), bacaAturanPromoAktif(db)]);
      const pemakaian = new Map<string, Map<string, number>>();
      if (akunIds.length > 0) {
        const r = await db.execute<{ akun_id: string; aturan: string; n: number }>(sql`
          SELECT akun_id, COALESCE(aturan_diskon_id, aturan_gratis_ongkir_id) AS aturan, count(*)::int AS n
            FROM pemakaian_promo
           WHERE akun_id IN (${sql.join(
             akunIds.map((a) => sql`${a}::uuid`),
             sql`, `,
           )}) AND status IN ('DIRESERVASI', 'TERPAKAI')
           GROUP BY akun_id, COALESCE(aturan_diskon_id, aturan_gratis_ongkir_id)`);
        for (const x of r.rows) {
          const m = pemakaian.get(x.akun_id) ?? new Map<string, number>();
          m.set(x.aturan, x.n);
          pemakaian.set(x.akun_id, m);
        }
      }
      return {
        konfig,
        diskon: aturan.diskon,
        gratisOngkir: aturan.gratisOngkir,
        pemakaianAkun: pemakaian,
      };
    },

    perkiraanKapasitas: (slotId, baris) =>
      db.transaction(async (tx) => {
        await kunciDanCekKapasitasSlot(tx, slotId, baris, { kunci: false });
      }),

    async saldo(akunId) {
      const r = await db.execute<{ saldo: string }>(
        sql`SELECT saldo_rp::text AS saldo FROM akun_saldo WHERE akun_id = ${akunId}`,
      );
      const n = angka(r.rows[0]?.saldo ?? "0");
      return Number.isNaN(n) ? 0 : n;
    },

    ubahTujuan: (m) =>
      db.transaction(async (tx) => {
        const { g, p } = await kunciPesertaSaya(tx, m.kode, m.akunId, m.sekarang);
        // §6a T-031 / §8.1: tujuan milik akun sesi dan zona == zona grup (cek ulang di server).
        const t = await selesaikanTujuan(tx, m.akunId, m.tujuan);
        cekZona(t.zonaId, g.zonaId);
        // AL-02: zona tanpa ongkir minimum → antar rumah ditolak (422) tanpa mencabut Siap.
        cekAntarTersedia(t);
        // Nilai sama → tanpa efek (tidak mencabut Siap siapa pun; idempoten).
        if (
          p.caraKirim === t.kolom.caraKirim &&
          p.alamatId === t.kolom.alamatId &&
          p.dropPointId === t.kolom.dropPointId
        ) {
          return;
        }
        await tx
          .update(pesertaGrup)
          .set({ ...t.kolom, diubahPada: m.sekarang })
          .where(eq(pesertaGrup.id, p.id));
        // CK-11: tujuan mengubah ongkir grup & pembagiannya → Siap semua anggota dicabut.
        await cabutSiapSemua(tx, g.id, m.sekarang, { penyebab: "TUJUAN", olehAkunId: m.akunId });
      }),

    ubahSiap: (m) =>
      db.transaction(async (tx) => {
        const { g, p } = await kunciPesertaSaya(tx, m.kode, m.akunId, m.sekarang);
        if (m.siap) {
          // Total yang disetujui wajib dihitung dari isi grup yang masih sama (di bawah kunci grup).
          const { peserta } = await bacaPeserta(tx, g.id);
          if (m.sidikIsi === null || sidikIsiCheckout(peserta) !== m.sidikIsi)
            throw new RencanaBasi();
        }
        await tx
          .update(keranjang)
          .set({
            siapPada: m.siap ? m.sekarang : null,
            pakaiSaldo: m.siap && m.pakaiSaldo,
            siapTotalRp: m.siap ? m.totalDisetujuiRp : null,
            diubahPada: m.sekarang,
            // T-069 (CK-12): Siap lagi menghapus jejak pencabutan; batal Siap sendiri = SENDIRI (tidak dilindungi).
            siapDicabutPada: m.siap ? null : m.sekarang,
            siapDicabutPenyebab: m.siap ? null : "SENDIRI",
            siapDicabutOlehAkunId: m.siap ? null : m.akunId,
          })
          .where(eq(keranjang.id, p.keranjangId));
      }),

    ubahPilihanGagal: (m) =>
      db.transaction(async (tx) => {
        const { g, p } = await kunciPesertaSaya(tx, m.kode, m.akunId, m.sekarang);
        if (g.pilihanGagalDibukaPada === null) throw galatGrup("PILIHAN_GAGAL_TIDAK_TERSEDIA");
        const b = await tx.execute(sql`
          SELECT 1 FROM item_keranjang WHERE keranjang_id = ${p.keranjangId} AND qty > 0 LIMIT 1`);
        if (b.rows.length === 0) throw galatGrup("PILIHAN_GAGAL_TIDAK_TERSEDIA");
        await tx
          .update(pesertaGrup)
          .set({ pilihanSaatGagal: m.pilihan, diubahPada: m.sekarang })
          .where(eq(pesertaGrup.id, p.id));
      }),

    terbitkan: (m) => db.transaction((tx) => terbitkanDalam(tx, m, o)),

    async identitasGrup(grupId) {
      const [g] = await db
        .select({ kode: grup.kodeLink, hostAkunId: grup.hostAkunId })
        .from(grup)
        .where(eq(grup.id, grupId));
      return g ?? null;
    },

    async dropPointPengalihan(grupId) {
      const dipakai = await db.execute<{ id: string; kode: string }>(sql`
        SELECT d.id, d.kode_konfig AS kode FROM peserta_grup p JOIN drop_point d ON d.id = p.drop_point_id
         WHERE p.grup_id = ${grupId} AND p.cara_kirim = 'DROP_POINT'
           AND p.status NOT IN (${sql.join(
             daftarNonaktif.map((x) => sql`${x}`),
             sql`, `,
           )})`);
      const aktif = await db.execute<{ id: string; kode: string }>(sql`
        SELECT d.id, d.kode_konfig AS kode FROM drop_point d JOIN grup g ON g.zona_id = d.zona_id
         WHERE g.id = ${grupId} AND d.aktif`);
      return pilihDropPointPengalihan(dipakai.rows, aktif.rows);
    },

    tagihanSaya: (grupId, akunId) => bacaTagihanSaya(db, grupId, akunId),
  };
}

async function kodeGudangGrup(db: Db, grupId: string): Promise<string | null> {
  const r = await db.execute<{ kode: string }>(sql`
    SELECT gd.kode_konfig AS kode FROM grup g JOIN gudang gd ON gd.id = g.gudang_id WHERE g.id = ${grupId}`);
  return r.rows[0]?.kode ?? null;
}
