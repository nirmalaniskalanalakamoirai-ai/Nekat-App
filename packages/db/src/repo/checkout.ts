// Repositori checkout grup / penerbitan tagihan (T-033b). Spesifikasi: docs/spec/T-033b-checkout-tagihan.md,
// docs/flow/group-order.md B-05/G2, docs/flow/pembayaran.md §3.5 butir 5, §4.1 I1/I2, §5.6, §9.
//
// URUTAN KUNCI satu transaksi penerbitan (pembayaran.md §3.5, posisi T-023/T-032 yang sudah dicatat):
//   grup FOR UPDATE → slot_kirim FOR SHARE → stok SKU (`stok_lokasi` gudang grup FOR UPDATE, urut sku_id)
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
  alihkanKeDropPoint,
  bacaKonfigurasiGrup,
  cekBolehTerbit,
  cekSebelumBatasTerbit,
  kunciWaKirimDialihkan,
  pesertaSetelahBatas,
  cekBolehUbahKeranjang,
  cekZona,
  GalatCheckout,
  galatGrup,
  kunciWaTagihanDibayarHost,
  kunciWaTagihanTerbit,
  levelDariJenisPelanggan,
  namaSamaran,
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
  type RencanaBatasTerbit,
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
  logAudit,
  outbox,
  pesertaGrup,
  reservasiStok,
  STATUS_PESERTA_NONAKTIF,
} from "../skema/index.js";
import {
  bacaKonfigurasi as bacaKonfigurasiGrupTersimpan,
  cabutSiapSemua,
  KUNCI_KONFIG_GRUP,
  selesaikanTujuan,
} from "./grup.js";
import {
  batalkanGrupJ04,
  rencanaBatasDalamKunci,
  terapkanPengeluaranJ04,
  type AlasanBatalJ04,
  type HasilBatalJ04,
} from "./terbit-otomatis.js";
import { debitCheckout, kunciLedgerBatch, type Tx } from "./ledger-saldo.js";
import { bacaModalEfektifTerkunci } from "./modal-efektif.js";
import { bacaKonfigArmada } from "./ongkir.js";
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
  readonly gudangId: string;
  readonly hostAkunId: string;
  readonly slot: { readonly id: string; readonly status: string; readonly cutOffPada: Date };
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
   * Probe R4: total tagihan yang dibayar host (SENDIRI: tagihannya sendiri; HOST: tagihan gabungan) yang ia
   * lihat & setujui. Wajib bila host memakai saldo atau bayar semua. Hanya BATAS persetujuan: tidak pernah
   * dipakai sebagai dasar nominal tagihan. Beda dengan hitungan server di dalam kunci → CHECKOUT_BERUBAH.
   */
  readonly totalDisetujuiHostRp: number | null;
  readonly sekarang: Date;
  /**
   * T-069 (J-04, K-39): penerbitan OTOMATIS oleh sistem pada batas terbit. Transaksi yang sama dengan tombol
   * host, dengan perbedaan: aktor SISTEM; keputusan batas (pengeluaran belum Siap, host pengganti N-06, CK-12)
   * dibaca ulang & diterapkan di dalam kunci (sidik wajib sama); cara bayar SENDIRI; saldo setiap peserta
   * (termasuk host) hanya didebit sesuai persetujuan Siap-nya (CK-11); `kedaluwarsa_pada = cut_off` (N-07(b));
   * pengalihan O-08 diterapkan. `akunId` = host (setelah pengganti) hanya untuk ringkasan hasil.
   */
  readonly otomatis?: {
    readonly sidikBatas: string;
    /** O-08: pesertaId → drop_point.id (peserta antar rumah yang dialihkan). */
    readonly pengalihan: ReadonlyMap<string, string>;
  };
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

/** T-069: data penerbitan otomatis (peserta SISA setelah keputusan batas, host pengganti sudah diterapkan). */
export type DataTerbitOtomatis =
  | {
      readonly jenis: "SIAP";
      readonly data: DataCheckout;
      readonly rencana: RencanaBatasTerbit;
      readonly sidikBatas: string;
      readonly batas: Date;
    }
  | { readonly jenis: "DILEWATI"; readonly sebab: string };

/** Drop point aktif zona grup (kandidat O-08). */
export interface DropPointZonaGrup {
  readonly id: string;
  readonly kode: string;
}

export interface RepoCheckout {
  baca(kode: string, akunId: string): Promise<DataCheckout | null>;
  /** T-069 J-04: baca grup pada batas terbit (tanpa kunci, snapshot repeatable read). */
  bacaTerbitOtomatis(grupId: string, sekarang: Date): Promise<DataTerbitOtomatis>;
  /** T-069 O-08: drop point aktif di zona grup. */
  dropPointZona(grupId: string): Promise<DropPointZonaGrup[]>;
  /** T-069 J-04: BATAL grup (syarat tidak terpenuhi / tanpa host AKTIF / terbit otomatis gagal). */
  batalkanTerbitOtomatis(m: {
    readonly grupId: string;
    readonly slotId: string;
    readonly alasan: AlasanBatalJ04;
    readonly sidikBatas: string | null;
    readonly kodeGalat: string | null;
    readonly sekarang: Date;
  }): Promise<HasilBatalJ04>;
  dataOngkir(grupId: string): Promise<DataOngkirGrup>;
  promo(akunIds: readonly string[]): Promise<DataPromoCheckout>;
  saldo(akunId: string): Promise<number>;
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
  /** `null` = kode tidak ada / bukan peserta (404). */
  terbitkan(m: PerintahTerbit): Promise<HasilTerbit | null>;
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
  gudang_id: string;
  host_akun_id: string;
  slot_id: string;
}

async function bacaGrup(tx: Pembaca, kode: string, kunci: boolean): Promise<GrupCheckout | null> {
  // Kunci: grup FOR UPDATE dulu, lalu slot FOR SHARE (dua pernyataan, urutan global).
  const r = await tx.execute<BarisGrupMentah>(sql`
    SELECT g.id, g.kode_link, g.status, g.tagihan_diterbitkan_pada, g.cara_bayar, g.min_akun, g.zona_id,
           g.gudang_id, g.host_akun_id, g.slot_kirim_id AS slot_id
      FROM grup g WHERE g.kode_link = ${kode} ${kunci ? sql`FOR UPDATE` : sql``}`);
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
    gudangId: g.gudang_id,
    hostAkunId: g.host_akun_id,
    slot: { id: g.slot_id, status: slot.status, cutOffPada: waktu(slot.cut_off_pada) },
  };
}

async function kodeGrupDariId(tx: Pembaca, grupId: string): Promise<string | null> {
  const r = await tx.execute<{ kode_link: string }>(
    sql`SELECT kode_link FROM grup WHERE id = ${grupId}`,
  );
  return r.rows[0]?.kode_link ?? null;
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
  }>(sql`
    SELECT p.cara_kirim, d.kode_konfig AS dp_kode, d.nama AS dp_nama, d.jam_ambil AS dp_jam,
           a.id AS alamat_id, a.label AS alamat_label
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
    /** T-069 (N-07(b)): terbit otomatis → kedaluwarsa = cut-off (tidak pernah lebih lama dari terbit + TTL). */
    kedaluwarsaOtomatis?: Date;
  },
): Promise<{ id: string; kedaluwarsaPada: Date }> {
  const kedaluwarsaPada =
    m.kedaluwarsaOtomatis ?? new Date(m.sekarang.getTime() + m.ttlMenit * 60_000);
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
      terbitOtomatis: m.kedaluwarsaOtomatis !== undefined,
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
  const res = await tx.execute<{ sku_id: string; n: string }>(sql`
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
    template: "tagihan_terbit" | "tagihan_dibayar_host" | "tagihan_kirim_dialihkan";
    kunci: string;
    grupId: string;
    invoiceId: string;
    akunId: string;
    sekarang: Date;
    kedaluwarsaPada: Date;
    /** O-08 (WA-04c): drop point tujuan pengalihan (nama diambil pengirim). */
    dropPointId?: string;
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
        peristiwa:
          o.template === "tagihan_kirim_dialihkan" ? "TAGIHAN_KIRIM_DIALIHKAN" : "TAGIHAN_TERBIT",
        kritis: true,
        akunId: o.akunId,
        ref: { jenis: "invoice", id: o.invoiceId },
        parameter: {
          grupId: o.grupId,
          invoiceId: o.invoiceId,
          ...(o.dropPointId === undefined ? {} : { dropPointId: o.dropPointId }),
        },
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

/** T-069: grup sudah bertagihan saat J-04 sampai (terbit manual / run lain) → tanpa efek. */
async function ulangOtomatis(tx: Tx, g: GrupCheckout): Promise<HasilTerbit> {
  const semua = await tx
    .select({ id: invoice.id })
    .from(invoice)
    .where(and(eq(invoice.grupId, g.id), notInArray(invoice.status, ["DIGANTI"])));
  return {
    jenis: "ULANG",
    grupId: g.id,
    caraBayar: g.caraBayar === "HOST" ? "HOST" : "SENDIRI",
    tagihanSaya: [],
    jumlahTagihan: semua.length,
  };
}

/**
 * T-069 (J-04): syarat waktu & status terbit OTOMATIS. Hanya pada `batas ≤ sekarang < cut_off` (A-04 tidak pernah
 * dilonggarkan: tagihan kedaluwarsa tepat di cut-off). Siap dicek lewat keputusan batas (yang belum Siap sudah
 * dikeluarkan; yang dilindungi CK-12 ikut ditagih tanpa saldo), bukan `ANGGOTA_BELUM_SIAP`.
 */
function cekBolehTerbitOtomatis(m: {
  statusGrup: string;
  statusSlot: string;
  cutOffPada: Date;
  batas: Date;
  sekarang: Date;
}): void {
  if (m.statusGrup !== "DIBUKA" && m.statusGrup !== "AKTIF") throw new GalatCheckout("GRUP_TUTUP");
  if (m.statusSlot !== "DIBUKA") throw new GalatCheckout("SLOT_DITUTUP");
  if (m.sekarang.getTime() >= m.cutOffPada.getTime()) {
    throw new GalatCheckout("MELEWATI_BATAS_TERBIT");
  }
  // Sebelum batas tidak pernah terbit otomatis (pemanggil membaca ulang; tanpa efek).
  if (m.sekarang.getTime() < m.batas.getTime()) throw new RencanaBasi();
}

async function terbitkanDalam(tx: Tx, m: PerintahTerbit, o: OpsiRepoCheckout) {
  const lockMs = Math.trunc(o.lockTimeoutMs ?? 5_000);
  await tx.execute(sql.raw(`SET LOCAL lock_timeout = ${String(lockMs)}`));

  // 1–2. grup FOR UPDATE → slot FOR SHARE.
  const g = await bacaGrup(tx, m.kode, true);
  if (!g) return null;
  // Idempoten (K-22: satu penerbitan per grup): grup sudah bertagihan → kembalikan hasil lama.
  if (g.tagihanDiterbitkanPada !== null) {
    return m.otomatis ? ulangOtomatis(tx, g) : ulangTerbit(tx, g, m);
  }

  // Data grup dibaca ulang di dalam kunci; wajib sama dengan yang dipakai menyusun rencana.
  let { peserta } = await bacaPeserta(tx, g.id);
  let hostAkunId = g.hostAkunId;
  let batasOtomatis: Awaited<ReturnType<typeof rencanaBatasDalamKunci>> = null;
  if (m.otomatis) {
    // T-069 (J-04): keputusan batas (K-39 + N-06 + CK-12) dihitung ulang di dalam kunci grup. Semua penulis
    // peserta/keranjang grup pengumpulan memegang kunci grup lebih dulu, jadi bacaan ini stabil sampai commit.
    batasOtomatis = await rencanaBatasDalamKunci(tx, g.id, g.slot.cutOffPada);
    if (batasOtomatis?.sidik !== m.otomatis.sidikBatas) throw new RencanaBasi();
    const r = batasOtomatis.rencana;
    if (r.jenis !== "LANJUT") throw new RencanaBasi();
    cekBolehTerbitOtomatis({
      statusGrup: g.status,
      statusSlot: g.slot.status,
      cutOffPada: g.slot.cutOffPada,
      batas: batasOtomatis.batas,
      sekarang: m.sekarang,
    });
    peserta = pesertaSetelahBatas(peserta, r);
    hostAkunId = r.hostBaru?.akunId ?? g.hostAkunId;
  } else {
    if (!peserta.some((p) => p.akunId === m.akunId)) return null;
    cekBolehTerbit({
      akunSesiId: m.akunId,
      hostAkunId: g.hostAkunId,
      statusGrup: g.status,
      statusSlot: g.slot.status,
      cutOffPada: g.slot.cutOffPada,
      ttlMenit: m.ttlMenit,
      sekarang: m.sekarang,
      peserta,
    });
  }
  const rencana = m.rencana;
  if (rencana === null || sidikCheckout(peserta) !== m.sidik) throw new RencanaBasi();
  const pengalihan = m.otomatis?.pengalihan ?? new Map<string, string>();
  if (pengalihan.size > 0) {
    // O-08: hanya peserta sisa yang memang antar rumah; drop point aktif di zona grup.
    for (const id of pengalihan.keys()) {
      if (peserta.find((p) => p.pesertaId === id)?.caraKirim !== "ANTAR_RUMAH") {
        throw new RencanaBasi();
      }
    }
    const dpIds = [...new Set(pengalihan.values())];
    const dp = await tx.execute<{ id: string }>(sql`
      SELECT id FROM drop_point WHERE id IN (${sql.join(
        dpIds.map((x) => sql`${x}::uuid`),
        sql`, `,
      )}) AND aktif AND zona_id = ${g.zonaId}`);
    if (dp.rows.length !== dpIds.length) throw new RencanaBasi();
    peserta = alihkanKeDropPoint(peserta, pengalihan);
  }
  // Probe R4: persetujuan host atas nominal yang dibayarnya, dibandingkan dengan rencana di dalam kunci.
  if (!m.otomatis && (m.caraBayar === "HOST" || m.pakaiSaldo)) {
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
  await kunciDanCekKapasitasSlot(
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

  if (m.otomatis && batasOtomatis) {
    // 4b. K-39/N-06: keluarkan yang belum Siap (WA-06d) + host pengganti, lalu O-08 pengalihan cara kirim.
    await terapkanPengeluaranJ04(tx, {
      grupId: g.id,
      rencana: batasOtomatis.rencana,
      batas: batasOtomatis.batas,
      cutOffPada: g.slot.cutOffPada,
      sekarang: m.sekarang,
    });
    for (const [pesertaId, dropPointId] of pengalihan) {
      const u = await tx
        .update(pesertaGrup)
        .set({
          caraKirim: "DROP_POINT",
          alamatId: null,
          dropPointId,
          kirimDialihkanPada: m.sekarang,
          diubahPada: m.sekarang,
        })
        .where(
          and(
            eq(pesertaGrup.id, pesertaId),
            eq(pesertaGrup.status, "AKTIF"),
            eq(pesertaGrup.caraKirim, "ANTAR_RUMAH"),
          ),
        )
        .returning({ id: pesertaGrup.id });
      if (u.length !== 1) throw new RencanaBasi();
    }
  }

  const ppn = (rs: readonly RincianPeserta[]) => ppnTagihan(rs);
  const tagihanBaru: {
    id: string;
    pembayar: string;
    kedaluwarsaPada: Date;
    pakaiSaldo: boolean;
  }[] = [];

  if (m.otomatis && m.caraBayar !== "SENDIRI") throw new GalatCheckout("KONFIGURASI_BELUM_SIAP");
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
        ...(m.otomatis ? { kedaluwarsaOtomatis: g.slot.cutOffPada } : {}),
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
      });
      tagihanBaru.push({
        id: t.id,
        pembayar: r.akunId,
        kedaluwarsaPada: t.kedaluwarsaPada,
        // Host memilih lewat tombol Terbitkan; anggota lewat Siap (CK-03), dan hanya bila total saat ini
        // ≤ total yang ia setujui (CK-11, probe P11). Selain itu tagihan terbit tanpa saldo.
        // T-069: terbit otomatis — tidak ada persetujuan host di tombol, jadi host pun hanya lewat Siap-nya.
        pakaiSaldo:
          r.akunId === g.hostAkunId && !m.otomatis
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
    })
    .where(and(eq(grup.id, g.id), inArray(grup.status, ["DIBUKA", "AKTIF"])))
    .returning({ id: grup.id });
  if (!gu) throw new GalatCheckout("GRUP_TUTUP");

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
  // 10b. O-08 (WA-04c): peserta yang cara kirimnya dialihkan, per tagihan yang memuatnya (SENDIRI: satu per akun).
  for (const r of rencana.peserta) {
    const dp = pengalihan.get(r.pesertaId);
    const t = tagihanBaru.find((x) => x.pembayar === r.akunId);
    if (dp === undefined || !t) continue;
    await tulisOutboxWa(tx, {
      template: "tagihan_kirim_dialihkan",
      kunci: kunciWaKirimDialihkan(t.id, r.akunId),
      grupId: g.id,
      invoiceId: t.id,
      akunId: r.akunId,
      sekarang: m.sekarang,
      kedaluwarsaPada: t.kedaluwarsaPada,
      dropPointId: dp,
    });
  }

  // 11. Audit (append-only) + kunci idempotensi. Tanpa modal/margin/PII.
  await tx.insert(logAudit).values({
    jenis: JENIS_AUDIT_TERBIT,
    aktor: m.otomatis ? "SISTEM" : "PENGGUNA",
    refJenis: "grup",
    refId: g.id,
    data: {
      akunId: m.otomatis ? null : m.akunId,
      ...(m.otomatis
        ? {
            otomatis: true,
            hostAkunId,
            dikeluarkan: batasOtomatis?.rencana.dikeluarkan.length ?? 0,
            dialihkanO08: [...pengalihan.keys()].sort(),
          }
        : {}),
      kunci: m.kunci,
      caraBayar: m.caraBayar,
      jenisHargaGrup: rencana.jenisHargaGrup,
      tagihanIds: tagihanBaru.map((t) => t.id),
      // CK-11: anggota yang memilih pakai saldo tetapi totalnya melebihi yang disetujui (saldo tidak dipakai).
      saldoTidakDipakai:
        m.caraBayar === "SENDIRI"
          ? peserta
              .filter(
                (p) => (m.otomatis !== undefined || p.akunId !== g.hostAkunId) && p.pakaiSaldo,
              )
              .filter((p) => {
                const r = rencana.peserta.find((x) => x.pesertaId === p.pesertaId);
                return r !== undefined && !bolehDebitSaldoAnggota(p, r.totalRp);
              })
              .map((p) => p.pesertaId)
          : [],
      jumlahPeserta: rencana.peserta.length,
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
  baris: readonly { readonly satuanJualId: string; readonly qty: number }[],
): Promise<void> {
  const k = await tx.execute<{ kapasitas: string | null }>(
    sql`SELECT kapasitas_gram::text AS kapasitas FROM slot_kirim WHERE id = ${slotId}`,
  );
  const kapasitas = k.rows[0]?.kapasitas ?? null;
  if (kapasitas === null) return;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`slot-kapasitas:${slotId}`}))`);
  const ids = [...new Set(baris.map((b) => b.satuanJualId))];
  const berat = new Map<string, number | null>();
  if (ids.length > 0) {
    const r = await tx.execute<{ id: string; berat_gram: number | null }>(sql`
      SELECT id, berat_gram FROM satuan_jual
       WHERE id IN (${sql.join(
         ids.map((x) => sql`${x}::uuid`),
         sql`, `,
       )})`);
    for (const x of r.rows) berat.set(x.id, x.berat_gram);
  }
  // Muatan hidup slot: baris BARANG aktif dari tagihan DITERBITKAN/LUNAS — grup di slot (kecuali BATAL/GAGAL)
  // dan pesanan individu di slot. qty teralokasi (setelah cut-off) bila sudah ada.
  const t = await tx.execute<{ gram: string }>(sql`
    SELECT COALESCE(sum(x.gram), 0)::text AS gram FROM (
      SELECT sj.berat_gram::bigint * COALESCE(b.qty_teralokasi, b.qty) AS gram
        FROM grup g
        JOIN invoice i ON i.grup_id = g.id
        JOIN baris_invoice b ON b.invoice_id = i.id
        JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
       WHERE g.slot_kirim_id = ${slotId} AND g.status NOT IN ('BATAL', 'GAGAL')
         AND i.status IN ('DITERBITKAN', 'LUNAS') AND b.jenis = 'BARANG' AND NOT b.dibatalkan
      UNION ALL
      SELECT sj.berat_gram::bigint * COALESCE(b.qty_teralokasi, b.qty) AS gram
        FROM pesanan_individu p
        JOIN invoice i ON i.id = p.invoice_id
        JOIN baris_invoice b ON b.invoice_id = i.id
        JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
       WHERE p.slot_kirim_id = ${slotId}
         AND i.status IN ('DITERBITKAN', 'LUNAS') AND b.jenis = 'BARANG' AND NOT b.dibatalkan
    ) x`);
  const terpakai = Number(t.rows[0]?.gram ?? "0");
  cekKapasitasSlot({
    kapasitasGram: Number(kapasitas),
    terpakaiGram: terpakai,
    tambahanGram: beratMuatan(baris, berat),
  });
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
  // T-069 (K-39/J-04): tujuan & Siap terkunci setelah batas terbit (cut-off − TTL).
  cekSebelumBatasTerbit(
    g.slot.cutOffPada,
    (await bacaKonfigurasiGrupTersimpan(tx)).ttlMenit,
    sekarang,
  );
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
        // CK-11: tujuan mengubah ongkir grup & pembagiannya → Siap semua anggota dicabut (CK-12: oleh akun ini).
        await cabutSiapSemua(tx, g.id, m.sekarang, m.akunId);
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
            // CK-12 (T-069): Siap ditekan → jejak pencabutan hapus; batal Siap sendiri → dicabut OLEH akun
            // ini (tidak dilindungi). Batal saat memang belum Siap tidak menghapus jejak pencabutan orang lain.
            siapDicabutPada: m.siap
              ? null
              : sql`CASE WHEN ${keranjang.siapPada} IS NOT NULL THEN ${m.sekarang}::timestamptz ELSE ${keranjang.siapDicabutPada} END`,
            siapDicabutOlehAkunId: m.siap
              ? null
              : sql`CASE WHEN ${keranjang.siapPada} IS NOT NULL THEN ${m.akunId}::uuid ELSE ${keranjang.siapDicabutOlehAkunId} END`,
            diubahPada: m.sekarang,
          })
          .where(eq(keranjang.id, p.keranjangId));
      }),

    terbitkan: (m) => db.transaction((tx) => terbitkanDalam(tx, m, o)),

    bacaTerbitOtomatis: (grupId, sekarang) =>
      db.transaction(
        async (tx): Promise<DataTerbitOtomatis> => {
          const kode = await kodeGrupDariId(tx, grupId);
          const g = kode === null ? null : await bacaGrup(tx, kode, false);
          if (!g) return { jenis: "DILEWATI", sebab: "GRUP_TIDAK_ADA" };
          if (g.tagihanDiterbitkanPada !== null)
            return { jenis: "DILEWATI", sebab: "SUDAH_TERBIT" };
          if (g.status !== "DIBUKA" && g.status !== "AKTIF") {
            return { jenis: "DILEWATI", sebab: "BUKAN_PENGUMPULAN" };
          }
          if (g.slot.status !== "DIBUKA" || sekarang.getTime() >= g.slot.cutOffPada.getTime()) {
            return { jenis: "DILEWATI", sebab: "LEWAT_CUTOFF" };
          }
          const b = await rencanaBatasDalamKunci(tx, g.id, g.slot.cutOffPada);
          if (!b) return { jenis: "DILEWATI", sebab: "TTL_KOSONG" };
          if (sekarang.getTime() < b.batas.getTime()) {
            return { jenis: "DILEWATI", sebab: "BELUM_BATAS" };
          }
          const [{ peserta, samaran }, konfig] = [
            await bacaPeserta(tx, g.id),
            await bacaKonfig(tx),
          ];
          const r = b.rencana;
          const sisa = r.jenis === "LANJUT" ? pesertaSetelahBatas(peserta, r) : [];
          const hostAkunId = (r.jenis === "LANJUT" ? r.hostBaru?.akunId : null) ?? g.hostAkunId;
          return {
            jenis: "SIAP",
            data: {
              grup: { ...g, hostAkunId },
              peserta: sisa,
              samaran,
              tujuanSaya: null,
              konfig,
            },
            rencana: r,
            sidikBatas: b.sidik,
            batas: b.batas,
          };
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),

    async dropPointZona(grupId) {
      const r = await db.execute<{ id: string; kode: string }>(sql`
        SELECT d.id, d.kode_konfig AS kode FROM drop_point d JOIN grup g ON g.zona_id = d.zona_id
         WHERE g.id = ${grupId} AND d.aktif ORDER BY d.kode_konfig`);
      return r.rows.map((x) => ({ id: x.id, kode: x.kode }));
    },

    batalkanTerbitOtomatis: (m) => batalkanGrupJ04(db, m),

    tagihanSaya: (grupId, akunId) => bacaTagihanSaya(db, grupId, akunId),
  };
}

async function kodeGudangGrup(db: Db, grupId: string): Promise<string | null> {
  const r = await db.execute<{ kode: string }>(sql`
    SELECT gd.kode_konfig AS kode FROM grup g JOIN gudang gd ON gd.id = g.gudang_id WHERE g.id = ${grupId}`);
  return r.rows[0]?.kode ?? null;
}
