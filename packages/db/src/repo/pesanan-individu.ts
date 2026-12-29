// Repositori pesanan individu "Beli sendiri" (F-27, T-051). Spesifikasi: docs/flow/pembayaran.md §3.5, §4.1
// I1/I2, §9, §10.2; keputusan K-31, K-57, K-59, P-18.
//
// URUTAN KUNCI satu transaksi penerbitan (pembayaran.md §3.5 "Pesanan individu: invoice → pembayaran → akun
// (FOR SHARE) → akun_saldo", dengan posisi global slot/stok dan `status_cod` T-034):
//   kunci advisory `pesanan-individu:{akun}:{kunci}` (ruang nama khusus jalur ini; idempotensi klien)
//   → slot_kirim FOR SHARE → [T-078a: zona FOR SHARE → gudang FOR SHARE] → stok SKU (`stok_lokasi` gudang zona FOR UPDATE, urut sku_id) → modal FOR SHARE
//     (`satuan_jual` → modal_satuan_jual → modal_timpaan, urut satuan_jual_id; `bacaModalEfektifTerkunci`, T-055)
//   → [CD-06/T-060: slot berkapasitas → kunci advisory `slot-kapasitas:{slot}` + cek Σ muatan slot]
//   → INSERT invoice (baris baru = terkunci transaksi ini)
//   → [CD-07/T-060: reservasi kuota promo (invoice FOR SHARE → aturan FOR UPDATE → pemakaian; DISKON lalu
//     GRATIS_ONGKIR), posisi promo §3.5: setelah invoice, sebelum akun]
//   → [COD: `cekKelayakanCodDalamTx` = akun FOR SHARE → status_cod FOR UPDATE (CD-10: maks. 1 COD terbuka)]
//   → pesanan_individu → baris_invoice → reservasi_stok (baris baru, tanpa tunggu kunci)
//   → kunciLedgerBatch (invoice → akun FOR SHARE → akun_saldo) → debitCheckout → I2 bila saldo menutup penuh.
// Tidak ada HTTP di dalam transaksi. Harga (snapshot katalog segar) & ongkir disiapkan pemanggil SEBELUM
// transaksi; di dalam kunci tujuan/gudang/modal dibaca ulang (beda → `RencanaBasi`, pemanggil mengulang).
// Klien tidak pernah mengirim harga, ongkir, atau nominal; `totalDilihatRp` hanya batas persetujuan (probe R4).
// T-053a: COD → outbox WA `individu_cod_diterbitkan` (kunci per invoice) bersama event CodDiterbitkan.
import {
  cekSlotIndividu,
  GalatCheckout,
  levelDariJenisPelanggan,
  JENIS_AUDIT_TERBIT_INDIVIDU,
  kunciCodDiterbitkan,
  kunciWaIndividuCod,
  payloadWaIndividu,
  PESAN_TOLAK_COD,
  type CaraKirimIndividu,
  type HasilKelayakanCod,
  type KodeTolakCod,
  type AturanDiskon,
  type AturanGratisOngkir,
  type LevelHarga,
  type MetodeBayarIndividu,
  type PermintaanPesananIndividu,
  type RencanaIndividu,
  type TujuanIndividu,
} from "@nekat/domain";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import {
  barisInvoice,
  invoice,
  logAudit,
  outbox,
  pesananIndividu,
  reservasiStok,
} from "../skema/index.js";
import {
  cekModalTerkiniBaris,
  kunciDanCekKapasitasSlot,
  snapshotBerat,
  kunciDanCekStokBaris,
  nomorTagihan,
  RencanaBasi,
  UlangiTanpaPromo,
  type OpsiRepoCheckout,
} from "./checkout.js";
import { cekKelayakanCodDalamTx } from "./cod.js";
import { kunciGudangAktif, kunciZonaPenerima } from "./kunci-gudang.js";
import { KUNCI_KONFIG_GRUP } from "./grup.js";
import { debitCheckout, kunciLedgerBatch, type Tx } from "./ledger-saldo.js";
import { angkaMinimum, bacaKonfigArmada } from "./ongkir.js";
import {
  bacaAturanPromoAktif,
  bacaKonfigPromo,
  buatKuotaPromo,
  type KonfigPromoTersimpan,
} from "./promo.js";

type Pembaca = Db | Tx;

const waktu = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));
const waktuAtauNull = (v: unknown): Date | null =>
  v === null || v === undefined ? null : waktu(v);

/** COD ditolak di dalam transaksi penerbitan (rollback). Rute memetakan ke 403/422 (§10.2.6). */
export class GalatCodTerbit extends Error {
  constructor(
    readonly kode: KodeTolakCod,
    readonly batasRp: number | null,
  ) {
    super(PESAN_TOLAK_COD[kode]);
    this.name = "GalatCodTerbit";
  }
}

// ---------------------------------------------------------------------------------------------
// Bentuk data
// ---------------------------------------------------------------------------------------------

export interface TujuanTerbaca {
  readonly caraKirim: CaraKirimIndividu;
  /** null = zona tidak aktif / tanpa zona (pesanan tidak bisa dibuat). */
  readonly zonaId: string | null;
  readonly gudangId: string | null;
  /** `gudang.kode_konfig` (asal jarak ongkir, F-20). */
  readonly gudangKode: string | null;
  /** Koordinat alamat (PII: jangan dicatat). null = drop point / alamat tanpa titik. */
  readonly titik: { readonly lat: number; readonly lng: number } | null;
  /** Label untuk tampilan (tanpa teks alamat). */
  readonly label: string | null;
  /**
   * AL-02: `zona.ongkir_minimum_rp` zona tujuan (diisi pemilik); null = belum diisi → antar rumah tidak
   * tersedia (gagal tertutup). Drop point tidak memakainya.
   */
  readonly ongkirMinimumRp: number | null;
  /** AL-02: zona tujuan aktif & ongkir minimum terisi → antar rumah boleh dipilih di zona ini. */
  readonly antarRumahTersedia: boolean;
}

export interface SlotIndividu {
  readonly id: string;
  readonly tanggal: string;
  readonly mulai: string;
  readonly selesai: string;
  readonly cutOffPada: Date;
}

export interface PesananIndividuRingkas {
  readonly invoiceId: string;
  readonly nomor: string;
  readonly status: string;
  readonly metodeBayar: MetodeBayarIndividu;
  readonly caraKirim: CaraKirimIndividu;
  readonly totalRp: number;
  readonly ongkirRp: number;
  /** CD-07: diskon & subsidi gratis ongkir tampil terpisah (0 bila tanpa promo). */
  readonly potonganRp: number;
  readonly subsidiOngkirRp: number;
  readonly saldoDipakaiRp: number;
  readonly sisaBayarRp: number;
  readonly diterbitkanPada: Date;
  readonly kedaluwarsaPada: Date | null;
  readonly lunasPada: Date | null;
  readonly slot: SlotIndividu;
  /** T-053a: paket individu (T-052c) bila sudah masuk pemenuhan; null = belum dikemas. Tanpa PII. */
  readonly paket: {
    readonly status: string;
    readonly dikemasPada: Date;
    readonly dikirimPada: Date | null;
    readonly siapDiambilPada: Date | null;
    readonly diterimaPada: Date | null;
    readonly tidakDiambilPada: Date | null;
    /** T-063 IND-05: barang kembali ke gudang (status KEMBALI). */
    readonly kembaliPada: Date | null;
  } | null;
  /** T-063 IND-04: berapa kali pengantaran dijadwalkan ulang (0 = belum pernah). */
  readonly jumlahJadwalUlang: number;
  /** T-063 IND-08: alasan pesanan dibatalkan NEKAT (SLOT_BATAL) — Xendit LUNAS tetap LUNAS, dana ke saldo. */
  readonly alasanBatal: string | null;
  readonly baris: readonly {
    readonly nama: string;
    readonly qty: number;
    readonly hargaRp: number;
    readonly subtotalRp: number;
    readonly dibatalkan: boolean;
  }[];
}

export interface PerintahTerbitIndividu {
  readonly akunId: string;
  readonly kunci: string;
  readonly sidik: string;
  readonly permintaan: PermintaanPesananIndividu;
  readonly rencana: RencanaIndividu;
  /** Gudang yang dipakai menyusun rencana (snapshot katalog); wajib sama di dalam kunci. */
  readonly gudangId: string;
  /** `invoice.ttl_menit` (TT-02). Wajib untuk XENDIT; null → KONFIGURASI_BELUM_SIAP. */
  readonly ttlMenit: number | null;
  readonly versiHarga: (kanonik: string) => string;
  readonly auditOngkir: Record<string, unknown>;
  /** Probe R4: total (sebelum saldo) yang dilihat & disetujui pembeli. */
  readonly totalDilihatRp: number;
  readonly sekarang: Date;
}

/** CD-07: data promo akun pembeli untuk menyusun rencana (tanpa kunci; reservasi di dalam transaksi). */
export interface DataPromoIndividu {
  readonly konfig: KonfigPromoTersimpan;
  /** null = akun tidak ada / jenis pelanggan tak dikenal → tanpa promo (gagal tertutup). */
  readonly levelAkun: LevelHarga | null;
  readonly diskon: readonly AturanDiskon[];
  readonly gratisOngkir: readonly AturanGratisOngkir[];
  /** Reservasi hidup akun per aturan (DIRESERVASI + TERPAKAI). */
  readonly pemakaianAkun: ReadonlyMap<string, number>;
}

export interface HasilTerbitIndividu {
  readonly jenis: "BARU" | "ULANG";
  readonly pesanan: PesananIndividuRingkas;
}

export interface RepoPesananIndividu {
  /** Tujuan milik akun sesi (alamat / drop point aktif). null = tidak ada / bukan milik (TUJUAN_TIDAK_VALID). */
  tujuan(akunId: string, t: TujuanIndividu): Promise<TujuanTerbaca | null>;
  /** Berat per satuan jual (gram); null = tidak tayang. */
  berat(satuanJualIds: readonly string[]): Promise<ReadonlyMap<string, number | null>>;
  armada(): ReturnType<typeof bacaKonfigArmada>;
  /** `invoice.ttl_menit` mentah (gagal tertutup di domain). */
  ttlMenit(): Promise<number | null>;
  saldo(akunId: string): Promise<number>;
  /** CD-07: aturan promo aktif + level & pemakaian akun. */
  promo(akunId: string): Promise<DataPromoIndividu>;
  /** Slot DIBUKA di zona yang cut-off-nya belum lewat (urut cut-off). */
  slotTersedia(zonaId: string, sekarang: Date): Promise<SlotIndividu[]>;
  /** Cek COD untuk tampilan (tanpa kunci; penerbitan selalu cek ulang di dalam kunci). */
  cekCod(m: {
    readonly akunId: string;
    readonly totalSebelumSaldoRp: number;
    readonly caraKirim: CaraKirimIndividu;
  }): Promise<HasilKelayakanCod>;
  terbitkan(m: PerintahTerbitIndividu): Promise<HasilTerbitIndividu>;
  /** Pesanan yang sudah dibuat dengan kunci ini (tanpa kunci baris). KUNCI_DIPAKAI bila sidik beda. */
  ulang(akunId: string, kunci: string, sidik: string): Promise<HasilTerbitIndividu | null>;
  /** Pesanan individu akun sesi (bukan milik → null, CWE-639). */
  detail(invoiceId: string, akunId: string): Promise<PesananIndividuRingkas | null>;
  daftar(akunId: string, batas: number): Promise<PesananIndividuRingkas[]>;
}

// ---------------------------------------------------------------------------------------------
// Baca
// ---------------------------------------------------------------------------------------------

async function bacaTujuan(
  q: Pembaca,
  akunId: string,
  t: TujuanIndividu,
): Promise<(TujuanTerbaca & { alamatId: string | null; dropPointId: string | null }) | null> {
  if (t.jenis === "ALAMAT") {
    const r = await q.execute<{
      id: string;
      label: string | null;
      lat: string | null;
      lng: string | null;
      zona_id: string | null;
      zona_aktif: boolean | null;
      gudang_id: string | null;
      gudang_kode: string | null;
      ongkir_minimum: string | null;
    }>(sql`
      SELECT a.id, a.label, a.lat::text AS lat, a.lng::text AS lng, z.id AS zona_id, z.aktif AS zona_aktif,
             gd.id AS gudang_id, gd.kode_konfig AS gudang_kode, z.ongkir_minimum_rp::text AS ongkir_minimum
        FROM alamat a
        LEFT JOIN zona z ON z.id = a.zona_id
        LEFT JOIN gudang gd ON gd.id = z.gudang_id
       WHERE a.id = ${t.alamatId} AND a.akun_id = ${akunId} AND a.dihapus_pada IS NULL`);
    const a = r.rows[0];
    if (!a) return null;
    const lat = a.lat === null ? Number.NaN : Number(a.lat);
    const lng = a.lng === null ? Number.NaN : Number(a.lng);
    const aktif = a.zona_aktif === true;
    return {
      caraKirim: "ANTAR_RUMAH",
      zonaId: aktif ? a.zona_id : null,
      gudangId: aktif ? a.gudang_id : null,
      gudangKode: aktif ? a.gudang_kode : null,
      titik: Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null,
      label: a.label,
      ongkirMinimumRp: aktif ? angkaMinimum(a.ongkir_minimum) : null,
      antarRumahTersedia: aktif && angkaMinimum(a.ongkir_minimum) !== null,
      alamatId: a.id,
      dropPointId: null,
    };
  }
  const r = await q.execute<{
    id: string;
    nama: string;
    zona_id: string;
    zona_aktif: boolean;
    gudang_id: string;
    gudang_kode: string;
    ongkir_minimum: string | null;
  }>(sql`
    SELECT d.id, d.nama, z.id AS zona_id, z.aktif AS zona_aktif, gd.id AS gudang_id,
           gd.kode_konfig AS gudang_kode, z.ongkir_minimum_rp::text AS ongkir_minimum
      FROM drop_point d JOIN zona z ON z.id = d.zona_id JOIN gudang gd ON gd.id = z.gudang_id
     WHERE ${"dropPointId" in t ? sql`d.id = ${t.dropPointId}` : sql`d.kode_konfig = ${t.dropPointKode}`}
       AND d.aktif`);
  const d = r.rows[0];
  if (!d) return null;
  return {
    caraKirim: "DROP_POINT",
    zonaId: d.zona_aktif ? d.zona_id : null,
    gudangId: d.zona_aktif ? d.gudang_id : null,
    gudangKode: d.zona_aktif ? d.gudang_kode : null,
    titik: null,
    label: d.nama,
    ongkirMinimumRp: null,
    antarRumahTersedia: d.zona_aktif && angkaMinimum(d.ongkir_minimum) !== null,
    alamatId: null,
    dropPointId: d.id,
  };
}

async function bacaTtl(q: Pembaca): Promise<number | null> {
  const r = await q.execute<{ teks: string | null }>(sql`
    SELECT nilai::text AS teks FROM konfigurasi WHERE kunci = ${KUNCI_KONFIG_GRUP.ttlMenit}`);
  const teks = r.rows[0]?.teks ?? null;
  if (teks === null) return null;
  const v = JSON.parse(teks) as unknown;
  // Teks / pecahan / ≤ 0 = rusak → gagal tertutup (TT-02), sama dengan checkout grup.
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
}

async function bacaRingkas(
  q: Pembaca,
  filter: { invoiceId?: string; akunId: string; batas?: number },
): Promise<PesananIndividuRingkas[]> {
  const r = await q.execute<{
    id: string;
    nomor: string;
    status: string;
    metode_bayar: string;
    cara_kirim: string;
    total_rp: string;
    ongkir_rp: string;
    potongan_rp: string;
    subsidi_ongkir_rp: string;
    saldo_dipakai_rp: string;
    sisa_bayar_rp: string;
    diterbitkan_pada: Date | string;
    kedaluwarsa_pada: Date | string | null;
    lunas_pada: Date | string | null;
    slot_id: string;
    tanggal: string;
    mulai: string;
    selesai: string;
    cut_off_pada: Date | string;
    paket_status: string | null;
    paket_dibuat_pada: Date | string | null;
    dikirim_pada: Date | string | null;
    siap_diambil_pada: Date | string | null;
    diterima_pada: Date | string | null;
    tidak_diambil_pada: Date | string | null;
    kembali_pada: Date | string | null;
    jumlah_jadwal_ulang: number;
    alasan_batal: string | null;
  }>(sql`
    SELECT i.id, i.nomor, i.status, i.metode_bayar, p.cara_kirim, i.total_rp::text AS total_rp,
           i.ongkir_rp::text AS ongkir_rp, i.potongan_rp::text AS potongan_rp,
           i.subsidi_ongkir_rp::text AS subsidi_ongkir_rp, i.saldo_dipakai_rp::text AS saldo_dipakai_rp,
           i.sisa_bayar_rp::text AS sisa_bayar_rp, i.diterbitkan_pada, i.kedaluwarsa_pada, i.lunas_pada,
           s.id AS slot_id, s.tanggal::text AS tanggal, s.mulai::text AS mulai, s.selesai::text AS selesai,
           s.cut_off_pada, pk.status AS paket_status, pk.dibuat_pada AS paket_dibuat_pada, pk.dikirim_pada,
           pk.siap_diambil_pada, pk.diterima_pada, pk.tidak_diambil_pada, pk.kembali_pada,
           p.jumlah_jadwal_ulang, p.alasan_batal
      FROM pesanan_individu p
      JOIN invoice i ON i.id = p.invoice_id
      JOIN slot_kirim s ON s.id = p.slot_kirim_id
      LEFT JOIN paket pk ON pk.invoice_id = p.invoice_id
     WHERE p.akun_id = ${filter.akunId}
       ${filter.invoiceId !== undefined ? sql`AND p.invoice_id = ${filter.invoiceId}` : sql``}
     ORDER BY i.diterbitkan_pada DESC, i.id DESC
     LIMIT ${filter.batas ?? 1}`);
  if (r.rows.length === 0) return [];
  const ids = r.rows.map((x) => sql`${x.id}::uuid`);
  const b = await q.execute<{
    invoice_id: string;
    nama_snapshot: string;
    qty: number;
    harga_dibayar_rp: string;
    nilai_rp: string;
    dibatalkan: boolean;
  }>(sql`
    SELECT invoice_id, nama_snapshot, qty, harga_dibayar_rp::text AS harga_dibayar_rp,
           nilai_rp::text AS nilai_rp, dibatalkan
      FROM baris_invoice
     WHERE jenis = 'BARANG' AND invoice_id IN (${sql.join(ids, sql`, `)})
     ORDER BY invoice_id, id`);
  const perInvoice = new Map<string, PesananIndividuRingkas["baris"][number][]>();
  for (const x of b.rows) {
    const d = perInvoice.get(x.invoice_id) ?? [];
    d.push({
      nama: x.nama_snapshot,
      qty: x.qty,
      hargaRp: Number(x.harga_dibayar_rp),
      subtotalRp: Number(x.nilai_rp),
      dibatalkan: x.dibatalkan,
    });
    perInvoice.set(x.invoice_id, d);
  }
  return r.rows.map((x) => ({
    invoiceId: x.id,
    nomor: x.nomor,
    status: x.status,
    metodeBayar: x.metode_bayar === "COD" ? "COD" : "XENDIT",
    caraKirim: x.cara_kirim === "DROP_POINT" ? "DROP_POINT" : "ANTAR_RUMAH",
    totalRp: Number(x.total_rp),
    ongkirRp: Number(x.ongkir_rp),
    potonganRp: Number(x.potongan_rp),
    subsidiOngkirRp: Number(x.subsidi_ongkir_rp),
    saldoDipakaiRp: Number(x.saldo_dipakai_rp),
    sisaBayarRp: Number(x.sisa_bayar_rp),
    diterbitkanPada: waktu(x.diterbitkan_pada),
    kedaluwarsaPada: waktuAtauNull(x.kedaluwarsa_pada),
    lunasPada: waktuAtauNull(x.lunas_pada),
    slot: {
      id: x.slot_id,
      tanggal: x.tanggal,
      mulai: x.mulai.slice(0, 5),
      selesai: x.selesai.slice(0, 5),
      cutOffPada: waktu(x.cut_off_pada),
    },
    paket:
      x.paket_status === null
        ? null
        : {
            status: x.paket_status,
            dikemasPada: waktu(x.paket_dibuat_pada),
            dikirimPada: waktuAtauNull(x.dikirim_pada),
            siapDiambilPada: waktuAtauNull(x.siap_diambil_pada),
            diterimaPada: waktuAtauNull(x.diterima_pada),
            tidakDiambilPada: waktuAtauNull(x.tidak_diambil_pada),
            kembaliPada: waktuAtauNull(x.kembali_pada),
          },
    jumlahJadwalUlang: x.jumlah_jadwal_ulang,
    alasanBatal: x.alasan_batal,
    baris: perInvoice.get(x.id) ?? [],
  }));
}

// ---------------------------------------------------------------------------------------------
// Tulis
// ---------------------------------------------------------------------------------------------

/**
 * Pesanan yang sudah dibuat dengan (akun, kunci) ini. Sidik sama → ULANG; beda → KUNCI_DIPAKAI; tidak ada → null.
 * Dipakai DI DALAM kunci advisory (penerbitan) dan SEBELUM penyusunan ulang harga (permintaan ulang klien
 * setelah timeout tidak boleh gagal hanya karena harga/ongkir berubah sesudah pesanan dibuat).
 */
async function ulangDariKunci(
  tx: Pembaca,
  m: Pick<PerintahTerbitIndividu, "akunId" | "kunci" | "sidik">,
): Promise<HasilTerbitIndividu | null> {
  const [ada] = await tx
    .select({ invoiceId: pesananIndividu.invoiceId })
    .from(pesananIndividu)
    .where(
      and(eq(pesananIndividu.akunId, m.akunId), eq(pesananIndividu.kunciIdempotensi, m.kunci)),
    );
  if (!ada) return null;
  const [a] = await tx
    .select({ data: logAudit.data })
    .from(logAudit)
    .where(and(eq(logAudit.jenis, JENIS_AUDIT_TERBIT_INDIVIDU), eq(logAudit.refId, ada.invoiceId)))
    .limit(1);
  const sidik = (a?.data as { sidik?: unknown } | undefined)?.sidik;
  // Kunci sama, isi beda → bukan pesanan kedua, bukan pesanan lama: tolak (klien wajib kunci baru).
  if (sidik !== m.sidik) throw new GalatCheckout("KUNCI_DIPAKAI");
  const [p] = await bacaRingkas(tx, { invoiceId: ada.invoiceId, akunId: m.akunId });
  if (!p) throw new Error("pesanan individu hilang");
  return { jenis: "ULANG", pesanan: p };
}

async function terbitkanDalam(
  tx: Tx,
  m: PerintahTerbitIndividu,
  o: OpsiRepoCheckout,
): Promise<HasilTerbitIndividu> {
  const lockMs = Math.trunc(o.lockTimeoutMs ?? 5_000);
  await tx.execute(sql.raw(`SET LOCAL lock_timeout = ${String(lockMs)}`));
  // 0. Idempotensi klien: satu penerbit per (akun, kunci); permintaan ulang → pesanan yang sama.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext(${`pesanan-individu:${m.akunId}:${m.kunci}`}))`,
  );
  const ulang = await ulangDariKunci(tx, m);
  if (ulang) return ulang;

  const p = m.permintaan;
  // Tujuan & gudang dibaca ulang; wajib sama dengan yang dipakai menyusun rencana.
  const t = await bacaTujuan(tx, m.akunId, p.tujuan);
  if (!t) throw new GalatCheckout("SLOT_TIDAK_TERSEDIA");
  if (t.gudangId !== null && t.gudangId !== m.gudangId) throw new RencanaBasi();
  // Alamat (antar rumah) dikunci FOR SHARE & disalin sekarang (F-25): alamat yang dihapus / diubah di tengah
  // penerbitan tidak pernah tersalin setengah jadi.
  let alamatSnapshot: Record<string, unknown> | null = null;
  if (t.caraKirim === "ANTAR_RUMAH") {
    const ar = await tx.execute<{ snap: Record<string, unknown> }>(sql`
      SELECT jsonb_build_object('label', a.label, 'alamatTeks', a.alamat_teks, 'patokan', a.patokan,
                                'catatanKurir', a.catatan_kurir, 'lat', a.lat, 'lng', a.lng) AS snap
        FROM alamat a
       WHERE a.id = ${t.alamatId} AND a.akun_id = ${m.akunId} AND a.dihapus_pada IS NULL
       FOR SHARE`);
    alamatSnapshot = ar.rows[0]?.snap ?? null;
    if (alamatSnapshot === null) throw new GalatCheckout("SLOT_TIDAK_TERSEDIA");
  }

  // 1. slot_kirim FOR SHARE (status/cut-off tidak berubah sampai commit).
  const sr = await tx.execute<{
    zona_id: string;
    status: string;
    cut_off_pada: Date | string;
    slot_selesai: Date | string;
  }>(sql`
    SELECT zona_id, status, cut_off_pada,
           ((tanggal + selesai) AT TIME ZONE 'Asia/Jakarta') AS slot_selesai
      FROM slot_kirim WHERE id = ${p.slotId} FOR SHARE`);
  const slot = sr.rows[0];
  if (!slot) throw new GalatCheckout("SLOT_TIDAK_TERSEDIA");
  cekSlotIndividu({
    metode: p.metode,
    statusSlot: slot.status,
    cutOffPada: waktu(slot.cut_off_pada),
    zonaSlotId: slot.zona_id,
    zonaTujuanId: t.zonaId,
    ttlMenit: m.ttlMenit,
    sekarang: m.sekarang,
  });
  if (t.gudangId === null || t.zonaId === null) throw new GalatCheckout("SLOT_TIDAK_TERSEDIA");
  // 1b. T-078a (ADR-0002 §5 butir 2): zona FOR SHARE → gudang penerima di bawah kunci; beda dengan rencana (zona
  //     baru dipindah sinkron) → RencanaBasi. Lalu gudang FOR SHARE: nonaktif → GUDANG_NONAKTIF (MG-02).
  const zt = await kunciZonaPenerima(tx, t.zonaId);
  if (!zt?.aktif) throw new GalatCheckout("SLOT_TIDAK_TERSEDIA");
  if (zt.gudangId !== t.gudangId || zt.gudangId !== m.gudangId) throw new RencanaBasi();
  if (!(await kunciGudangAktif(tx, zt.gudangId))) throw new GalatCheckout("GUDANG_NONAKTIF");
  // 2. stok SKU → 3. modal terkini (FOR SHARE).
  const rencana = m.rencana;
  await kunciDanCekStokBaris(tx, t.gudangId, rencana.baris, o, m.sekarang);
  await cekModalTerkiniBaris(tx, rencana.baris);
  // 3b. CD-06: kapasitas slot (antar rumah & drop point sama-sama diangkut), sebelum invoice.
  // BS-04: berat terkunci yang sama di-snapshot ke baris tagihan.
  const beratTerkunci = await kunciDanCekKapasitasSlot(tx, p.slotId, rencana.baris);
  // Probe R4: pembeli menyetujui total yang IA LIHAT (sebelum saldo). Beda → muat ulang.
  if (m.totalDilihatRp !== rencana.totalRp) {
    throw new GalatCheckout("CHECKOUT_BERUBAH", { totalTerbaruRp: rencana.totalRp });
  }

  // 4. invoice (I1). COD: tanpa TTL (tidak pernah disapu job TTL, §7).
  const cod = p.metode === "COD";
  const ttl = cod ? null : m.ttlMenit;
  if (!cod && ttl === null) throw new GalatCheckout("KONFIGURASI_BELUM_SIAP");
  const kedaluwarsaPada = ttl === null ? null : new Date(m.sekarang.getTime() + ttl * 60_000);
  const [inv] = await tx
    .insert(invoice)
    .values({
      nomor: nomorTagihan(m.sekarang),
      grupId: null,
      jenisPesanan: "INDIVIDU",
      metodeBayar: p.metode,
      pembayarAkunId: m.akunId,
      gabungan: false,
      status: "DITERBITKAN",
      diterbitkanPada: m.sekarang,
      ttlMenit: ttl,
      kedaluwarsaPada,
      subtotalBarangRp: rencana.subtotalBarangRp,
      potonganRp: rencana.potonganRp,
      biayaAdminRp: rencana.biayaAdminRp,
      ongkirRp: rencana.ongkirRp,
      subsidiOngkirRp: rencana.subsidiOngkirRp,
      ppnRp: rencana.statusPpn === "BEBAS_PPN" ? 0 : null,
      totalRp: rencana.totalRp,
      saldoDipakaiRp: 0,
      sisaBayarRp: rencana.totalRp,
    })
    .returning({ id: invoice.id });
  if (!inv) throw new Error("insert invoice tanpa id");
  const invoiceId = inv.id;

  // 4b. COD: `COD.cekKelayakan` di dalam transaksi (akun FOR SHARE → status_cod FOR SHARE), total sebelum
  // saldo (P-18), SEBELUM akun_saldo (dan sebelum baris lain disisipkan). Urutan aturan domain:
  // jenis → akun → kelayakan → cara kirim (K-59; trigger DB juga menolak) → batas. Gagal → rollback.
  // 4a. CD-07: kuota promo (posisi promo §3.5: setelah invoice, sebelum akun). Gagal (kuota habis, batas per
  // akun, …) → rollback; pemanggil menyusun ulang tanpa aturan itu (T-032 §5a.2, sama dengan grup).
  const promoPerlu = [
    ...(rencana.diskonAturanId === null
      ? []
      : [{ jenis: "DISKON" as const, aturanId: rencana.diskonAturanId }]),
    ...(rencana.gratisOngkir.aturanId === null
      ? []
      : [{ jenis: "GRATIS_ONGKIR" as const, aturanId: rencana.gratisOngkir.aturanId }]),
  ];
  const promoGagal: string[] = [];
  for (const x of promoPerlu) {
    const h = await kuota.reservasi(tx, { ...x, invoiceId, akunId: m.akunId });
    if (!h.ok) promoGagal.push(`${m.akunId}:${x.aturanId}`);
  }
  if (promoGagal.length > 0) throw new UlangiTanpaPromo(promoGagal);

  if (cod) {
    const h = await cekKelayakanCodDalamTx(tx, {
      akunId: m.akunId,
      jenisPesanan: "INDIVIDU",
      totalSebelumSaldoRp: rencana.totalRp,
      caraKirim: t.caraKirim,
      // CD-10: status_cod FOR UPDATE (serial per akun) + hitung COD terbuka selain invoice ini.
      mode: "TERBIT",
      invoiceIdBaru: invoiceId,
    });
    if (!h.boleh)
      throw new GalatCodTerbit(h.kode, h.kode === "COD_MELEBIHI_BATAS" ? h.batasRp : null);
  }

  // 5. pesanan_individu: alamat disalin di dalam transaksi (F-25: tidak bisa diganti setelah terbit).
  await tx.execute(sql`
    INSERT INTO pesanan_individu (invoice_id, akun_id, kunci_idempotensi, zona_id, gudang_id, slot_kirim_id,
                                  cara_kirim, alamat_id, drop_point_id, alamat_snapshot)
    VALUES (${invoiceId}, ${m.akunId}, ${m.kunci}, ${t.zonaId}, ${t.gudangId}, ${p.slotId}, ${t.caraKirim},
            ${t.alamatId}, ${t.dropPointId},
            ${alamatSnapshot === null ? null : JSON.stringify(alamatSnapshot)}::jsonb)`);

  // 6. baris BARANG (K-15 snapshot) + reservasi stok (A-07), lalu ongkir.
  for (const b of rencana.baris) {
    const [baris] = await tx
      .insert(barisInvoice)
      .values({
        invoiceId,
        pesertaId: null,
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
        ppnBarisRp: b.bebasPpn ? 0 : null,
        nilaiRp: b.nilaiRp,
        ppnFaktorPembilang: b.phi.pembilang,
        ppnFaktorPenyebut: b.phi.penyebut,
        // Snapshot β hanya untuk baris berpromo (CHECK lantai 0014/0024, sama dengan grup).
        promoBatasBawahBp: b.potonganRp + b.subsidiOngkirRp > 0 ? rencana.batasBawahBp : null,
        beratGramSnapshot: snapshotBerat(beratTerkunci.get(b.satuanJualId)),
      })
      .returning({ id: barisInvoice.id });
    if (!baris) throw new Error("insert baris tanpa id");
    await tx.insert(reservasiStok).values({
      barisInvoiceId: baris.id,
      skuId: b.skuId,
      gudangId: t.gudangId,
      qtySatuanDasar: b.qty * b.isiSatuanDasar,
      status: "AKTIF",
    });
  }
  // Baris non-barang: Σ nilai semua baris = total tagihan (CO-10). Promo tampil terpisah (CD-07).
  const lain = [
    { jenis: "DISKON", nama: "Diskon", nilai: 0 - Number(rencana.potonganRp) },
    { jenis: "ONGKIR", nama: "Ongkir", nilai: Number(rencana.ongkirRp) },
    { jenis: "SUBSIDI_ONGKIR", nama: "Gratis ongkir", nilai: 0 - Number(rencana.subsidiOngkirRp) },
  ];
  for (const x of lain) {
    if (x.nilai === 0) continue;
    await tx.insert(barisInvoice).values({
      invoiceId,
      pesertaId: null,
      jenis: x.jenis,
      namaSnapshot: x.nama,
      qty: 1,
      nilaiRp: x.nilai,
    });
  }

  // 7. Saldo (§9): kunciLedgerBatch lalu debitCheckout. Saldo menutup penuh → I2 (LUNAS seketika).
  let saldoDipakai = 0;
  let lunas = false;
  if (p.pakaiSaldo) {
    await kunciLedgerBatch(tx, { invoiceIds: [invoiceId], akunIds: [m.akunId] });
    const h = await debitCheckout(tx, { akunId: m.akunId, invoiceId });
    if (h.ok) {
      saldoDipakai = h.dipakaiRp;
      if (h.sisaBayarRp === 0) {
        // COD yang lunas penuh dengan saldo bukan COD (tidak ada tunai yang ditagih): ditolak, pembeli memilih
        // bayar online/saldo. Rollback seluruh penerbitan (saldo tidak terdebit).
        if (cod) throw new GalatCheckout("COD_LUNAS_DENGAN_SALDO");
        await tx
          .update(invoice)
          .set({ status: "LUNAS", lunasPada: m.sekarang })
          .where(and(eq(invoice.id, invoiceId), eq(invoice.status, "DITERBITKAN")));
        lunas = true;
      }
    }
  }

  // 8. Event CodDiterbitkan (§10.2.5): pesanan COD boleh masuk picking. Payload hanya id (tanpa PII/uang).
  if (cod && !lunas) {
    await tx
      .insert(outbox)
      .values({
        jenis: "COD_DITERBITKAN",
        kunciIdempotensi: kunciCodDiterbitkan(invoiceId),
        payload: {
          versi: 1,
          invoiceId,
          akunId: m.akunId,
          slotId: p.slotId,
          caraKirim: t.caraKirim,
        },
        kirimSetelah: m.sekarang,
      })
      .onConflictDoNothing({ target: outbox.kunciIdempotensi });
    // T-053a (IND-06): WA "siapkan uang tunai Rp{sisa}" ke pembeli sendiri (nominal miliknya, tanpa grupId).
    // Basi = akhir slot kirim (setelah barang diantar pesan ini tidak berguna lagi).
    await tx
      .insert(outbox)
      .values({
        jenis: "WA",
        kunciIdempotensi: kunciWaIndividuCod(invoiceId, m.akunId),
        payload: payloadWaIndividu({
          template: "individu_cod_diterbitkan",
          peristiwa: "COD_DITERBITKAN",
          akunId: m.akunId,
          ref: { jenis: "invoice", id: invoiceId },
          invoiceId,
          nominalRp: rencana.totalRp - saldoDipakai,
        }),
        kirimSetelah: m.sekarang,
        kedaluwarsaPesan: waktu(slot.slot_selesai),
      })
      .onConflictDoNothing({ target: outbox.kunciIdempotensi });
  }

  // 9. Audit (append-only) + sidik idempotensi. Tanpa modal/margin/PII.
  await tx.insert(logAudit).values({
    jenis: JENIS_AUDIT_TERBIT_INDIVIDU,
    aktor: "PENGGUNA",
    refJenis: "invoice",
    refId: invoiceId,
    data: {
      akunId: m.akunId,
      kunci: m.kunci,
      sidik: m.sidik,
      metode: p.metode,
      caraKirim: t.caraKirim,
      slotId: p.slotId,
      jumlahBaris: rencana.baris.length,
      saldoDipakaiRp: saldoDipakai,
      lunasLewatSaldo: lunas,
      ongkir: { ongkirRp: rencana.ongkirRp, ...m.auditOngkir },
      promo: {
        diskonAturanId: rencana.diskonAturanId,
        gratisOngkirAturanId: rencana.gratisOngkir.aturanId,
        potonganRp: rencana.potonganRp,
        subsidiOngkirRp: rencana.subsidiOngkirRp,
      },
    },
  });

  const [hasil] = await bacaRingkas(tx, { invoiceId, akunId: m.akunId });
  if (!hasil) throw new Error("pesanan individu hilang setelah terbit");
  return { jenis: "BARU", pesanan: hasil };
}

const kuota = buatKuotaPromo();

export function buatRepoPesananIndividu(db: Db, o: OpsiRepoCheckout): RepoPesananIndividu {
  return {
    async tujuan(akunId, t) {
      const r = await bacaTujuan(db, akunId, t);
      if (!r) return null;
      return {
        caraKirim: r.caraKirim,
        zonaId: r.zonaId,
        gudangId: r.gudangId,
        gudangKode: r.gudangKode,
        titik: r.titik,
        label: r.label,
        ongkirMinimumRp: r.ongkirMinimumRp,
        antarRumahTersedia: r.antarRumahTersedia,
      };
    },

    async berat(ids) {
      if (ids.length === 0) return new Map();
      const r = await db.execute<{ id: string; berat_gram: number | null }>(sql`
        SELECT id, CASE WHEN tayang THEN berat_gram END AS berat_gram FROM satuan_jual
         WHERE id IN (${sql.join(
           ids.map((x) => sql`${x}::uuid`),
           sql`, `,
         )})`);
      return new Map(r.rows.map((x) => [x.id, x.berat_gram]));
    },

    armada: () => bacaKonfigArmada(db),

    ttlMenit: () => bacaTtl(db),

    async saldo(akunId) {
      const r = await db.execute<{ saldo: string }>(
        sql`SELECT saldo_rp::text AS saldo FROM akun_saldo WHERE akun_id = ${akunId}`,
      );
      const n = Number(r.rows[0]?.saldo ?? "0");
      return Number.isSafeInteger(n) && n >= 0 ? n : 0;
    },

    async promo(akunId) {
      const [konfig, aturan, akun, pakai] = await Promise.all([
        bacaKonfigPromo(db),
        bacaAturanPromoAktif(db),
        db.execute<{ jenis_pelanggan: string }>(
          sql`SELECT jenis_pelanggan FROM akun WHERE id = ${akunId}`,
        ),
        db.execute<{ aturan: string; n: number }>(sql`
          SELECT COALESCE(aturan_diskon_id, aturan_gratis_ongkir_id) AS aturan, count(*)::int AS n
            FROM pemakaian_promo
           WHERE akun_id = ${akunId} AND status IN ('DIRESERVASI', 'TERPAKAI')
           GROUP BY COALESCE(aturan_diskon_id, aturan_gratis_ongkir_id)`),
      ]);
      const jenis = akun.rows[0]?.jenis_pelanggan;
      return {
        konfig,
        levelAkun: jenis === undefined ? null : levelDariJenisPelanggan(jenis),
        diskon: aturan.diskon,
        gratisOngkir: aturan.gratisOngkir,
        pemakaianAkun: new Map(pakai.rows.map((x) => [x.aturan, x.n])),
      };
    },

    async slotTersedia(zonaId, sekarang) {
      const r = await db.execute<{
        id: string;
        tanggal: string;
        mulai: string;
        selesai: string;
        cut_off_pada: Date | string;
      }>(sql`
        SELECT id, tanggal::text AS tanggal, mulai::text AS mulai, selesai::text AS selesai, cut_off_pada
          FROM slot_kirim
         WHERE zona_id = ${zonaId} AND status = 'DIBUKA' AND cut_off_pada > ${sekarang}
         ORDER BY cut_off_pada, id LIMIT 14`);
      return r.rows.map((x) => ({
        id: x.id,
        tanggal: x.tanggal,
        mulai: x.mulai.slice(0, 5),
        selesai: x.selesai.slice(0, 5),
        cutOffPada: waktu(x.cut_off_pada),
      }));
    },

    // Transaksi singkat (FOR SHARE tidak boleh di transaksi read-only); hanya tampilan.
    cekCod: (m) =>
      db.transaction((tx) =>
        cekKelayakanCodDalamTx(tx, {
          akunId: m.akunId,
          jenisPesanan: "INDIVIDU",
          totalSebelumSaldoRp: m.totalSebelumSaldoRp,
          caraKirim: m.caraKirim,
        }),
      ),

    terbitkan: (m) => db.transaction((tx) => terbitkanDalam(tx, m, o)),

    ulang: (akunId, kunci, sidik) => ulangDariKunci(db, { akunId, kunci, sidik }),

    async detail(invoiceId, akunId) {
      const [p] = await bacaRingkas(db, { invoiceId, akunId });
      return p ?? null;
    },

    daftar: (akunId, batas) => bacaRingkas(db, { akunId, batas }),
  };
}
