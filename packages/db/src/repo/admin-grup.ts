// Repositori panel admin grup & pesanan (T-039): bacaan grup/slot/tinjauan/pesanan (tersamar, tanpa PII
// kecuali admin ber-izin `pii.lihat` → nama & HP TERSAMAR), batal slot F-21, tutup catatan tinjauan.
// Tindakan uang G7/G8 ada di tahanan-grup.ts. Spesifikasi: docs/spec/T-039-admin-grup-pesanan.md.
//
// Batal slot (ongkir-slot §5.4, pembayaran.md §3.5 "transaksi yang mengubah slot"):
//   SEMUA grup slot asal FOR UPDATE (urut id) → kedua slot_kirim (asal & tujuan) FOR UPDATE urut id naik
//   → baca ulang grup slot asal (grup baru yang lolos sebelum kunci slot = konflik, transaksi dibatalkan)
//   → tandai asal DIBATALKAN → pindahkan grup HARGA_TERKUNCI (trigger 0016 `grup_pindah_slot`) → WA-16.
//   Harga & ongkir tagihan tetap (F-21, P-19): tidak ada baris tagihan / ledger GRUP yang disentuh.
//   T-063 IND-08: pesanan individu di slot asal (setelah kunci slot) → batal + SALDO_BALIK / REFUND ke saldo
//   pembayar + WA (`batalkanPesananIndividuSlotDalamTx`, urutan kunci di pasca-kirim.ts).
import {
  awalSlotWib,
  batasTahanGrup,
  cekSlotTujuan,
  halanganBatalSlot,
  labelPeserta,
  MAKS_BARIS_EKSPOR,
  namaSamaran,
  samarkanHp,
  STATUS_GRUP_PINDAH_SLOT,
} from "@nekat/domain";
import { sql, type SQL } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { logAdmin, logAudit, outbox } from "../skema/index.js";
import { GalatRepoAdmin, type Halaman, type KonteksLog } from "./admin-katalog.js";
import type { Tx } from "./ledger-saldo.js";
import { pesertaMilikGrup, tampilkanKontakPeserta, type KontakPenuhAdmin } from "./kontak-admin.js";
import { daftarBatalAnggotaGrup } from "./minta-batal-anggota.js";
import { batalkanPesananIndividuSlotDalamTx, type HasilBatalSlotIndividu } from "./pasca-kirim.js";

const VERSI = (kolom: SQL) => sql`(extract(epoch from ${kolom}) * 1000000)::bigint::text`;

/** Teks bigint → number; di luar batas aman → null (tidak dipotong diam-diam). */
function rp(v: unknown): number | null {
  const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : null;
  if (s === null || !/^-?\d+$/.test(s)) return null;
  const b = BigInt(s);
  return b > BigInt(Number.MAX_SAFE_INTEGER) || b < BigInt(Number.MIN_SAFE_INTEGER)
    ? null
    : Number(b);
}
const tgl = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;

// ---------------------------------------------------------------------------------------------------
// Tipe
// ---------------------------------------------------------------------------------------------------

export interface SlotRingkas {
  readonly id: string;
  readonly tanggal: string;
  readonly mulai: string;
  readonly selesai: string;
  readonly cutOffPada: Date;
  readonly status: string;
}

export interface FilterGrupAdmin {
  readonly slotId?: string;
  readonly zonaId?: string;
  readonly status?: string;
  /** Kode link grup (6 huruf), cocok persis. */
  readonly kode?: string;
}

export interface GrupRingkasAdmin {
  readonly id: string;
  readonly kode: string;
  readonly status: string;
  readonly alasanStatus: string | null;
  readonly zona: { readonly id: string; readonly nama: string };
  readonly slot: SlotRingkas;
  readonly minAkun: number;
  readonly akunBerbarang: number;
  readonly akunLunas: number;
  /** Cache (T-022a §1), hanya tampilan; keputusan selalu dihitung ulang di dalam kunci. */
  readonly totalBelanjaRp: number | null;
  readonly caraBayar: string;
  readonly tinjauanTerbuka: number;
  readonly permintaanMenunggu: boolean;
  readonly dibuatPada: Date;
}

export interface PesertaAdmin {
  readonly id: string;
  readonly label: string;
  readonly peran: string;
  readonly status: string;
  readonly caraKirim: string | null;
  readonly dropPoint: string | null;
  readonly akunStatus: string;
  readonly danaDitahan: boolean;
  readonly bergabungPada: Date;
  /** Hanya dengan `pii.lihat`: inisial nama ("B***") & HP tersamar. */
  readonly namaSamaran?: string;
  readonly hpSamaran?: string | null;
}

export interface TagihanAdmin {
  readonly id: string;
  readonly nomor: string;
  readonly status: string;
  readonly gabungan: boolean;
  readonly pembayar: string;
  readonly subtotalBarangRp: number | null;
  readonly potonganRp: number | null;
  readonly biayaAdminRp: number | null;
  readonly ongkirRp: number | null;
  readonly subsidiOngkirRp: number | null;
  readonly totalRp: number | null;
  readonly saldoDipakaiRp: number | null;
  readonly sisaBayarRp: number | null;
  readonly diterbitkanPada: Date;
  readonly kedaluwarsaPada: Date;
  readonly lunasPada: Date | null;
}

export interface PembayaranAdmin {
  readonly id: string;
  readonly invoiceId: string;
  readonly metode: string;
  readonly kanal: string | null;
  readonly jumlahRp: number | null;
  readonly status: string;
  readonly paidAtGateway: Date | null;
  readonly dibuatPada: Date;
}

export interface LedgerAdmin {
  readonly id: number;
  readonly jenis: string;
  readonly jumlahRp: number | null;
  readonly akun: string;
  readonly invoiceId: string | null;
  readonly kunci: string;
  readonly dibuatPada: Date;
}

export interface TinjauanAdmin {
  readonly id: string;
  readonly jenis: string;
  readonly entitasJenis: string;
  readonly entitasId: string;
  readonly status: string;
  readonly alasan: string | null;
  readonly catatan: string | null;
  readonly dibuatPada: Date;
  readonly selesaiPada: Date | null;
  readonly grup: { readonly id: string; readonly kode: string; readonly status: string } | null;
}

export interface PermintaanLepasTahanAdmin {
  readonly id: string;
  readonly status: string;
  readonly hasil: string | null;
  readonly percobaan: number;
  readonly dibuatPada: Date;
  readonly selesaiPada: Date | null;
}

export interface DetailGrupAdmin extends GrupRingkasAdmin {
  readonly versi: string;
  readonly gudang: string;
  readonly menitSiapPicking: number | null;
  /** Hanya untuk DITAHAN: batas tahan F-13 (awal slot − menit siap picking). */
  readonly batasTahan: Date | null;
  readonly peserta: readonly PesertaAdmin[];
  readonly tagihan: readonly TagihanAdmin[];
  readonly pembayaran: readonly PembayaranAdmin[];
  readonly ledger: readonly LedgerAdmin[];
  readonly tinjauan: readonly TinjauanAdmin[];
  readonly permintaanLepasTahan: readonly PermintaanLepasTahanAdmin[];
  /** T-067 (AG-09): anggota yang minta batal setelah slot dipindah F-21 (label tanpa PII). */
  readonly batalAnggota: readonly BatalAnggotaAdmin[];
}

export interface BatalAnggotaAdmin {
  readonly peserta: string;
  /** Penerima dana (label akun pembayar; mode HOST = host). */
  readonly penerimaDana: string;
  readonly jumlahRp: number;
  readonly slotBatalId: string;
  readonly dibuatPada: Date;
}

export interface SlotAdmin extends SlotRingkas {
  readonly zona: { readonly id: string; readonly nama: string };
  readonly kapasitasGram: number | null;
  readonly menitSiapPicking: number | null;
  readonly versi: string;
  readonly grupPerStatus: Readonly<Record<string, number>>;
  /** T-080a: gudang PENERIMA zona saat ini (K1; bisa berubah). Gudang pemenuhan per grup ada di panel pengiriman. */
  readonly gudang: { readonly id: string; readonly kode: string; readonly nama: string };
}

export interface FilterSlotAdmin {
  readonly zonaId?: string;
  readonly status?: string;
  /** Hanya slot dengan tanggal ≥ ini (YYYY-MM-DD). */
  readonly dariTanggal?: string;
}

export interface FilterTinjauanAdmin {
  readonly jenis?: string;
  readonly status?: string;
}

export interface FilterPesananAdmin {
  readonly status?: string;
  readonly kodeGrup?: string;
  /** Awalan nomor tagihan. */
  readonly nomor?: string;
  readonly zonaId?: string;
  readonly slotId?: string;
  readonly dariTanggal?: string;
  readonly sampaiTanggal?: string;
}

export interface PesananAdmin {
  readonly id: string;
  readonly nomor: string;
  readonly status: string;
  readonly gabungan: boolean;
  readonly grup: { readonly id: string; readonly kode: string; readonly status: string };
  readonly zona: string;
  readonly slot: { readonly tanggal: string; readonly mulai: string; readonly selesai: string };
  readonly jumlahPeserta: number;
  readonly totalRp: number | null;
  readonly saldoDipakaiRp: number | null;
  readonly sisaBayarRp: number | null;
  readonly diterbitkanPada: Date;
  readonly lunasPada: Date | null;
  readonly pembayaranTerakhir: { readonly metode: string; readonly status: string } | null;
}

export interface HasilBatalSlot {
  readonly slotDibatalkan: boolean;
  readonly dipindah: readonly string[];
  /** Grup HARGA_TERKUNCI yang tidak dipindah (kapasitas slot tujuan belum bisa dihitung, AG-04). */
  readonly perluSlotLain: readonly string[];
  /** T-063 IND-08: pesanan individu di slot ini yang dibatalkan / dananya dikembalikan. */
  readonly individu: HasilBatalSlotIndividu;
}

export interface RepoAdminGrup {
  /**
   * AG-06 (T-072): kontak penuh (nama, HP, alamat) satu peserta, dicatat log_admin + log_audit. Peserta wajib milik
   * grup (selain itu TIDAK_ADA). Izin `pii.lihat` + TOTP ulang dicek rute.
   */
  kontakPeserta(
    grupId: string,
    pesertaId: string,
    log: KonteksLog & { readonly alasan: string },
  ): Promise<KontakPenuhAdmin>;
  /** AG-06: peserta milik grup (prasyarat sebelum TOTP dipakai). */
  pesertaMilikGrup(grupId: string, pesertaId: string): Promise<boolean>;
  /** Zona untuk filter panel (id + nama kelurahan). */
  daftarZona(): Promise<{ readonly id: string; readonly nama: string }[]>;
  daftarGrup(
    f: FilterGrupAdmin,
    halaman: number,
    perHalaman: number,
  ): Promise<Halaman<GrupRingkasAdmin>>;
  detailGrup(id: string, o: { readonly pii: boolean }): Promise<DetailGrupAdmin | null>;
  daftarSlot(f: FilterSlotAdmin, halaman: number, perHalaman: number): Promise<Halaman<SlotAdmin>>;
  batalkanSlot(m: {
    readonly slotId: string;
    readonly slotTujuanId: string;
    readonly versiSebelum: string;
    readonly abaikanKapasitas: boolean;
    readonly log: KonteksLog & { readonly alasan: string };
    readonly sekarang?: Date;
  }): Promise<HasilBatalSlot>;
  daftarTinjauan(
    f: FilterTinjauanAdmin,
    halaman: number,
    perHalaman: number,
  ): Promise<Halaman<TinjauanAdmin>>;
  tutupTinjauanGrup(id: string, log: KonteksLog & { readonly alasan: string }): Promise<void>;
  daftarPesanan(
    f: FilterPesananAdmin,
    halaman: number,
    perHalaman: number,
  ): Promise<Halaman<PesananAdmin>>;
  /** Ekspor ringkas (tanpa PII) maks MAKS_BARIS_EKSPOR baris + log_admin. */
  eksporPesanan(f: FilterPesananAdmin, log: KonteksLog): Promise<PesananAdmin[]>;
}

// ---------------------------------------------------------------------------------------------------
// Implementasi
// ---------------------------------------------------------------------------------------------------

const SLOT_KOLOM = sql`s.id AS slot_id, s.tanggal::text AS slot_tanggal,
  to_char(s.mulai, 'HH24:MI') AS slot_mulai, to_char(s.selesai, 'HH24:MI') AS slot_selesai,
  s.cut_off_pada AS slot_cut_off, s.status AS slot_status`;

function slotDari(r: Record<string, unknown>): SlotRingkas {
  return {
    id: String(r["slot_id"]),
    tanggal: String(r["slot_tanggal"]),
    mulai: String(r["slot_mulai"]),
    selesai: String(r["slot_selesai"]),
    cutOffPada: tgl(r["slot_cut_off"]) ?? new Date(0),
    status: String(r["slot_status"]),
  };
}

function grupDari(r: Record<string, unknown>): GrupRingkasAdmin {
  return {
    id: String(r["id"]),
    kode: String(r["kode_link"]),
    status: String(r["status"]),
    alasanStatus: (r["alasan_status"] as string | null) ?? null,
    zona: { id: String(r["zona_id"]), nama: String(r["zona_nama"]) },
    slot: slotDari(r),
    minAkun: Number(r["min_akun"]),
    akunBerbarang: Number(r["akun_menambah_barang"]),
    akunLunas: Number(r["akun_lunas"]),
    totalBelanjaRp: rp(r["total_belanja_rp"]),
    caraBayar: String(r["cara_bayar"]),
    tinjauanTerbuka: Number(r["tinjauan_terbuka"] ?? 0),
    permintaanMenunggu: Boolean(r["permintaan_menunggu"]),
    dibuatPada: tgl(r["dibuat_pada"]) ?? new Date(0),
  };
}

const GRUP_SELECT = sql`
  g.id, g.kode_link, g.status, g.alasan_status, g.zona_id, z.nama_kelurahan AS zona_nama, g.min_akun,
  g.akun_menambah_barang, g.akun_lunas, g.total_belanja_rp::text AS total_belanja_rp, g.cara_bayar,
  g.dibuat_pada, ${SLOT_KOLOM},
  (SELECT count(*)::int FROM antrean_tinjauan t WHERE t.entitas_jenis = 'grup' AND t.entitas_id = g.id
      AND t.status = 'TERBUKA') AS tinjauan_terbuka,
  EXISTS (SELECT 1 FROM permintaan_lepas_tahan p WHERE p.grup_id = g.id AND p.status = 'MENUNGGU')
    AS permintaan_menunggu`;

function filterGrup(f: FilterGrupAdmin): SQL {
  const syarat: SQL[] = [sql`TRUE`];
  if (f.slotId) syarat.push(sql`g.slot_kirim_id = ${f.slotId}`);
  if (f.zonaId) syarat.push(sql`g.zona_id = ${f.zonaId}`);
  if (f.status) syarat.push(sql`g.status = ${f.status}`);
  if (f.kode) syarat.push(sql`g.kode_link = ${f.kode}`);
  return sql.join(syarat, sql` AND `);
}

function filterPesanan(f: FilterPesananAdmin): SQL {
  const syarat: SQL[] = [sql`TRUE`];
  if (f.status) syarat.push(sql`i.status = ${f.status}`);
  if (f.kodeGrup) syarat.push(sql`g.kode_link = ${f.kodeGrup}`);
  if (f.nomor) {
    const pola = `${f.nomor.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    syarat.push(sql`i.nomor LIKE ${pola}`);
  }
  if (f.zonaId) syarat.push(sql`g.zona_id = ${f.zonaId}`);
  if (f.slotId) syarat.push(sql`g.slot_kirim_id = ${f.slotId}`);
  if (f.dariTanggal) syarat.push(sql`s.tanggal >= ${f.dariTanggal}::date`);
  if (f.sampaiTanggal) syarat.push(sql`s.tanggal <= ${f.sampaiTanggal}::date`);
  return sql.join(syarat, sql` AND `);
}

const PESANAN_SELECT = sql`
  i.id, i.nomor, i.status, i.gabungan, g.id AS grup_id, g.kode_link, g.status AS grup_status,
  z.nama_kelurahan AS zona_nama, s.tanggal::text AS slot_tanggal, to_char(s.mulai, 'HH24:MI') AS slot_mulai,
  to_char(s.selesai, 'HH24:MI') AS slot_selesai,
  (SELECT count(*)::int FROM invoice_peserta ip WHERE ip.invoice_id = i.id AND ip.aktif) AS jumlah_peserta,
  i.total_rp::text AS total_rp, i.saldo_dipakai_rp::text AS saldo_dipakai_rp,
  i.sisa_bayar_rp::text AS sisa_bayar_rp, i.diterbitkan_pada, i.lunas_pada,
  (SELECT p.metode FROM pembayaran p WHERE p.invoice_id = i.id ORDER BY p.dibuat_pada DESC, p.id DESC LIMIT 1)
    AS bayar_metode,
  (SELECT p.status FROM pembayaran p WHERE p.invoice_id = i.id ORDER BY p.dibuat_pada DESC, p.id DESC LIMIT 1)
    AS bayar_status`;

const PESANAN_FROM = sql`FROM invoice i JOIN grup g ON g.id = i.grup_id
  JOIN zona z ON z.id = g.zona_id JOIN slot_kirim s ON s.id = g.slot_kirim_id`;

function pesananDari(r: Record<string, unknown>): PesananAdmin {
  const metode = r["bayar_metode"] as string | null;
  return {
    id: String(r["id"]),
    nomor: String(r["nomor"]),
    status: String(r["status"]),
    gabungan: Boolean(r["gabungan"]),
    grup: {
      id: String(r["grup_id"]),
      kode: String(r["kode_link"]),
      status: String(r["grup_status"]),
    },
    zona: String(r["zona_nama"]),
    slot: {
      tanggal: String(r["slot_tanggal"]),
      mulai: String(r["slot_mulai"]),
      selesai: String(r["slot_selesai"]),
    },
    jumlahPeserta: Number(r["jumlah_peserta"] ?? 0),
    totalRp: rp(r["total_rp"]),
    saldoDipakaiRp: rp(r["saldo_dipakai_rp"]),
    sisaBayarRp: rp(r["sisa_bayar_rp"]),
    diterbitkanPada: tgl(r["diterbitkan_pada"]) ?? new Date(0),
    lunasPada: tgl(r["lunas_pada"]),
    pembayaranTerakhir: metode ? { metode, status: String(r["bayar_status"]) } : null,
  };
}

/** Grup pemilik entitas tinjauan (grup / peserta_grup / invoice / pembayaran). */
const GRUP_TINJAUAN = sql`(
  CASE t.entitas_jenis
    WHEN 'grup' THEN t.entitas_id
    WHEN 'peserta_grup' THEN (SELECT p.grup_id FROM peserta_grup p WHERE p.id = t.entitas_id)
    WHEN 'invoice' THEN (SELECT i.grup_id FROM invoice i WHERE i.id = t.entitas_id)
    WHEN 'pembayaran' THEN (SELECT i.grup_id FROM pembayaran b JOIN invoice i ON i.id = b.invoice_id
                             WHERE b.id = t.entitas_id)
  END)`;

/** `data.alasan` tinjauan (kode, tanpa PII); kunci lain tidak dikirim ke panel. */
function tinjauanDari(r: Record<string, unknown>): TinjauanAdmin {
  const data = (r["data"] ?? null) as Record<string, unknown> | null;
  const alasan = data && typeof data["alasan"] === "string" ? data["alasan"] : null;
  const grupId = r["grup_id"] as string | null;
  return {
    id: String(r["id"]),
    jenis: String(r["jenis"]),
    entitasJenis: String(r["entitas_jenis"]),
    entitasId: String(r["entitas_id"]),
    status: String(r["status"]),
    alasan,
    catatan: (r["catatan"] as string | null) ?? null,
    dibuatPada: tgl(r["dibuat_pada"]) ?? new Date(0),
    selesaiPada: tgl(r["selesai_pada"]),
    grup: grupId
      ? { id: grupId, kode: String(r["grup_kode"]), status: String(r["grup_status"]) }
      : null,
  };
}

async function catatAdmin(
  tx: Tx,
  log: KonteksLog,
  entitasJenis: string,
  entitasId: string | null,
  sebelum: Record<string, unknown> | null,
  sesudah: Record<string, unknown> | null,
) {
  await tx.insert(logAdmin).values({
    adminId: log.adminId,
    izinKode: log.izinKode,
    entitasJenis,
    entitasId,
    sebelum,
    sesudah,
    alasan: log.alasan,
    ipHmac: log.ipHmac,
  });
}

/** Jam tampil WA-16 "dd-mm-yyyy HH:MM–HH:MM WIB" (tanpa PII). */
const jadwal = (s: { tanggal: string; mulai: string; selesai: string }) =>
  `${s.tanggal.split("-").reverse().join("-")} ${s.mulai}–${s.selesai} WIB`;

export function buatRepoAdminGrup(db: Db): RepoAdminGrup {
  return {
    kontakPeserta: (grupId, pesertaId, log) => tampilkanKontakPeserta(db, grupId, pesertaId, log),
    pesertaMilikGrup: (grupId, pesertaId) => pesertaMilikGrup(db, grupId, pesertaId),

    async daftarZona() {
      const r = await db.execute<{ id: string; nama: string }>(
        sql`SELECT id, nama_kelurahan AS nama FROM zona ORDER BY nama_kelurahan, id`,
      );
      return r.rows.map((z) => ({ id: z.id, nama: z.nama }));
    },

    async daftarGrup(f, halaman, perHalaman) {
      const w = filterGrup(f);
      const [isi, total] = await Promise.all([
        db.execute(sql`
          SELECT ${GRUP_SELECT} FROM grup g
            JOIN zona z ON z.id = g.zona_id JOIN slot_kirim s ON s.id = g.slot_kirim_id
           WHERE ${w}
           ORDER BY s.cut_off_pada DESC, g.id DESC
           LIMIT ${perHalaman} OFFSET ${(halaman - 1) * perHalaman}`),
        db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM grup g WHERE ${w}`),
      ]);
      return { isi: isi.rows.map(grupDari), total: total.rows[0]?.n ?? 0 };
    },

    async detailGrup(id, o) {
      const r = await db.execute(sql`
        SELECT ${GRUP_SELECT}, ${VERSI(sql`g.diubah_pada`)} AS versi, gd.nama AS gudang_nama,
               s.menit_siap_picking
          FROM grup g
          JOIN zona z ON z.id = g.zona_id JOIN slot_kirim s ON s.id = g.slot_kirim_id
          JOIN gudang gd ON gd.id = g.gudang_id
         WHERE g.id = ${id}`);
      const b = r.rows[0];
      if (!b) return null;
      const ringkas = grupDari(b);
      const menit = (b["menit_siap_picking"] as number | null) ?? null;
      const mulai = awalSlotWib(ringkas.slot.tanggal, ringkas.slot.mulai);

      const [ps, inv, bayar, led, tj, pm, batal] = await Promise.all([
        db.execute(sql`
          SELECT p.id, p.akun_id, p.peran, p.status, p.cara_kirim, p.dana_ditahan, p.bergabung_pada,
                 dp.nama AS drop_point, a.status AS akun_status,
                 ${o.pii ? sql`a.nama_panggilan, a.nomor_hp_e164` : sql`NULL AS nama_panggilan, NULL AS nomor_hp_e164`}
            FROM peserta_grup p JOIN akun a ON a.id = p.akun_id
            LEFT JOIN drop_point dp ON dp.id = p.drop_point_id
           WHERE p.grup_id = ${id} ORDER BY p.bergabung_pada, p.id`),
        db.execute(sql`
          SELECT i.id, i.nomor, i.status, i.gabungan, i.pembayar_akun_id,
                 i.subtotal_barang_rp::text AS subtotal, i.potongan_rp::text AS potongan,
                 i.biaya_admin_rp::text AS biaya_admin, i.ongkir_rp::text AS ongkir,
                 i.subsidi_ongkir_rp::text AS subsidi, i.total_rp::text AS total,
                 i.saldo_dipakai_rp::text AS saldo, i.sisa_bayar_rp::text AS sisa,
                 i.diterbitkan_pada, i.kedaluwarsa_pada, i.lunas_pada
            FROM invoice i WHERE i.grup_id = ${id} ORDER BY i.diterbitkan_pada, i.id`),
        db.execute(sql`
          SELECT b.id, b.invoice_id, b.metode, b.kanal, b.jumlah_rp::text AS jumlah, b.status,
                 b.paid_at_gateway, b.dibuat_pada
            FROM pembayaran b JOIN invoice i ON i.id = b.invoice_id
           WHERE i.grup_id = ${id} ORDER BY b.dibuat_pada, b.id`),
        db.execute(sql`
          SELECT l.id, l.jenis, l.jumlah_rp::text AS jumlah, l.akun_id, l.invoice_id,
                 l.kunci_idempotensi, l.dibuat_pada
            FROM ledger_saldo l
           WHERE l.invoice_id IN (SELECT i.id FROM invoice i WHERE i.grup_id = ${id})
           ORDER BY l.id LIMIT 500`),
        db.execute(sql`
          SELECT t.*, ${GRUP_TINJAUAN} AS grup_id, g.kode_link AS grup_kode, g.status AS grup_status
            FROM antrean_tinjauan t LEFT JOIN grup g ON g.id = ${id}
           WHERE ${GRUP_TINJAUAN} = ${id}
           ORDER BY t.dibuat_pada DESC LIMIT 100`),
        db.execute(sql`
          SELECT id, status, hasil, percobaan, dibuat_pada, selesai_pada
            FROM permintaan_lepas_tahan WHERE grup_id = ${id} ORDER BY dibuat_pada DESC LIMIT 20`),
        daftarBatalAnggotaGrup(db, id),
      ]);

      // Label stabil per akun (urut bergabung): pembayar & ledger memakai label yang sama, tanpa PII.
      const labelAkun = new Map<string, string>();
      const peserta: PesertaAdmin[] = ps.rows.map((p, i) => {
        const label = labelPeserta(i + 1, p["peran"] === "HOST");
        const akunId = String(p["akun_id"]);
        if (!labelAkun.has(akunId)) labelAkun.set(akunId, label);
        return {
          id: String(p["id"]),
          label,
          peran: String(p["peran"]),
          status: String(p["status"]),
          caraKirim: (p["cara_kirim"] as string | null) ?? null,
          dropPoint: (p["drop_point"] as string | null) ?? null,
          akunStatus: String(p["akun_status"]),
          danaDitahan: Boolean(p["dana_ditahan"]),
          bergabungPada: tgl(p["bergabung_pada"]) ?? new Date(0),
          ...(o.pii
            ? {
                namaSamaran: namaSamaran((p["nama_panggilan"] as string | null) ?? null),
                hpSamaran: samarkanHp((p["nomor_hp_e164"] as string | null) ?? null),
              }
            : {}),
        };
      });
      const akunLabel = (akunId: unknown) => labelAkun.get(String(akunId)) ?? "Akun lain";
      const labelPesertaId = new Map(peserta.map((p) => [p.id, p.label]));

      return {
        ...ringkas,
        versi: String(b["versi"]),
        gudang: String(b["gudang_nama"]),
        menitSiapPicking: menit,
        batasTahan: ringkas.status === "DITAHAN" && mulai ? batasTahanGrup(mulai, menit) : null,
        peserta,
        tagihan: inv.rows.map((i) => ({
          id: String(i["id"]),
          nomor: String(i["nomor"]),
          status: String(i["status"]),
          gabungan: Boolean(i["gabungan"]),
          pembayar: akunLabel(i["pembayar_akun_id"]),
          subtotalBarangRp: rp(i["subtotal"]),
          potonganRp: rp(i["potongan"]),
          biayaAdminRp: rp(i["biaya_admin"]),
          ongkirRp: rp(i["ongkir"]),
          subsidiOngkirRp: rp(i["subsidi"]),
          totalRp: rp(i["total"]),
          saldoDipakaiRp: rp(i["saldo"]),
          sisaBayarRp: rp(i["sisa"]),
          diterbitkanPada: tgl(i["diterbitkan_pada"]) ?? new Date(0),
          kedaluwarsaPada: tgl(i["kedaluwarsa_pada"]) ?? new Date(0),
          lunasPada: tgl(i["lunas_pada"]),
        })),
        pembayaran: bayar.rows.map((x) => ({
          id: String(x["id"]),
          invoiceId: String(x["invoice_id"]),
          metode: String(x["metode"]),
          kanal: (x["kanal"] as string | null) ?? null,
          jumlahRp: rp(x["jumlah"]),
          status: String(x["status"]),
          paidAtGateway: tgl(x["paid_at_gateway"]),
          dibuatPada: tgl(x["dibuat_pada"]) ?? new Date(0),
        })),
        ledger: led.rows.map((l) => ({
          id: Number(l["id"]),
          jenis: String(l["jenis"]),
          jumlahRp: rp(l["jumlah"]),
          akun: akunLabel(l["akun_id"]),
          invoiceId: (l["invoice_id"] as string | null) ?? null,
          kunci: String(l["kunci_idempotensi"]),
          dibuatPada: tgl(l["dibuat_pada"]) ?? new Date(0),
        })),
        tinjauan: tj.rows.map(tinjauanDari),
        permintaanLepasTahan: pm.rows.map((x) => ({
          id: String(x["id"]),
          status: String(x["status"]),
          hasil: (x["hasil"] as string | null) ?? null,
          percobaan: Number(x["percobaan"]),
          dibuatPada: tgl(x["dibuat_pada"]) ?? new Date(0),
          selesaiPada: tgl(x["selesai_pada"]),
        })),
        batalAnggota: batal.map((b) => ({
          peserta: labelPesertaId.get(b.pesertaId) ?? "Peserta lain",
          penerimaDana: akunLabel(b.pembayarAkunId),
          jumlahRp: b.jumlahRp,
          slotBatalId: b.slotBatalId,
          dibuatPada: b.dibuatPada,
        })),
      };
    },

    async daftarSlot(f, halaman, perHalaman) {
      const syarat: SQL[] = [sql`TRUE`];
      if (f.zonaId) syarat.push(sql`s.zona_id = ${f.zonaId}`);
      if (f.status) syarat.push(sql`s.status = ${f.status}`);
      if (f.dariTanggal) syarat.push(sql`s.tanggal >= ${f.dariTanggal}::date`);
      const w = sql.join(syarat, sql` AND `);
      const [isi, total] = await Promise.all([
        db.execute(sql`
          SELECT ${SLOT_KOLOM}, s.zona_id, z.nama_kelurahan AS zona_nama, s.kapasitas_gram::text AS kapasitas,
                 gd.id AS gudang_id, gd.kode_konfig AS gudang_kode, gd.nama AS gudang_nama,
                 s.menit_siap_picking, ${VERSI(sql`s.diubah_pada`)} AS versi,
                 COALESCE((SELECT jsonb_object_agg(x.status, x.n) FROM
                   (SELECT g.status, count(*)::int AS n FROM grup g WHERE g.slot_kirim_id = s.id
                     GROUP BY g.status) x), '{}'::jsonb) AS grup_per_status
            FROM slot_kirim s JOIN zona z ON z.id = s.zona_id JOIN gudang gd ON gd.id = z.gudang_id
           WHERE ${w}
           ORDER BY s.tanggal DESC, s.mulai DESC, s.id
           LIMIT ${perHalaman} OFFSET ${(halaman - 1) * perHalaman}`),
        db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM slot_kirim s WHERE ${w}`),
      ]);
      return {
        isi: isi.rows.map((r) => ({
          ...slotDari(r),
          zona: { id: String(r["zona_id"]), nama: String(r["zona_nama"]) },
          kapasitasGram: rp(r["kapasitas"]),
          menitSiapPicking: (r["menit_siap_picking"] as number | null) ?? null,
          versi: String(r["versi"]),
          grupPerStatus: (r["grup_per_status"] ?? {}) as Record<string, number>,
          gudang: {
            id: String(r["gudang_id"]),
            kode: String(r["gudang_kode"]),
            nama: String(r["gudang_nama"]),
          },
        })),
        total: total.rows[0]?.n ?? 0,
      };
    },

    batalkanSlot: (m) =>
      db.transaction(async (tx) => {
        const sekarang = m.sekarang ?? new Date();
        // 1. Semua grup slot asal FOR UPDATE (urut id) — SEBELUM kunci slot (pembayaran.md §3.5).
        const terkunci = await tx.execute<{ id: string }>(
          sql`SELECT id FROM grup WHERE slot_kirim_id = ${m.slotId} ORDER BY id FOR UPDATE`,
        );
        // 2. Kedua slot FOR UPDATE, urut id naik (pemindahan berlawanan arah tidak deadlock).
        const slotR = await tx.execute(sql`
          SELECT s.id, s.zona_id, s.status, s.tanggal::text AS tanggal, to_char(s.mulai, 'HH24:MI') AS mulai,
                 to_char(s.selesai, 'HH24:MI') AS selesai, s.kapasitas_gram, s.cut_off_pada,
                 ${VERSI(sql`s.diubah_pada`)} AS versi
            FROM slot_kirim s WHERE s.id IN (${m.slotId}, ${m.slotTujuanId})
           ORDER BY s.id FOR UPDATE`);
        const asal = slotR.rows.find((s) => s["id"] === m.slotId);
        const tujuan = slotR.rows.find((s) => s["id"] === m.slotTujuanId);
        if (!asal) throw new GalatRepoAdmin("TIDAK_ADA", "Slot tidak ditemukan.");
        if (!tujuan) throw new GalatRepoAdmin("TIDAK_ADA", "Slot pengganti tidak ditemukan.");
        if (String(asal["versi"]) !== m.versiSebelum) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Data slot sudah berubah. Muat ulang lalu periksa lagi.",
          );
        }
        // 3. Baca ulang grup slot asal SETELAH kunci slot: grup yang belum terkunci = konflik (coba lagi).
        const grupR = await tx.execute<{ id: string; status: string }>(
          sql`SELECT id, status FROM grup WHERE slot_kirim_id = ${m.slotId} ORDER BY id`,
        );
        const idTerkunci = new Set(terkunci.rows.map((g) => g.id));
        if (grupR.rows.some((g) => !idTerkunci.has(g.id))) {
          throw new GalatRepoAdmin("KONFLIK", "Ada grup baru di slot ini. Coba lagi.");
        }
        const halangan = halanganBatalSlot(grupR.rows.map((g) => g.status));
        if (halangan) {
          const pesan: Record<typeof halangan, string> = {
            SLOT_BELUM_CUTOFF:
              "Masih ada grup yang harganya belum dikunci. Pembatalan slot sebelum harga dikunci menunggu keputusan O-10.",
            ADA_GRUP_DITAHAN:
              "Masih ada grup DITAHAN di slot ini. Selesaikan dulu (lepas tahanan atau batalkan grup).",
            ADA_GRUP_DIPROSES:
              "Ada grup yang sudah diproses (picking/pengiriman). Pembatalan slot untuk grup itu belum diatur.",
            ADA_GRUP_STATUS_LAIN:
              "Ada grup berstatus yang belum diatur F-21 (mis. CUT_OFF / LANJUT_SATUAN). Laporkan ke tim teknis.",
          };
          throw new GalatRepoAdmin("DITOLAK", pesan[halangan]);
        }
        const mulaiTujuan = awalSlotWib(String(tujuan["tanggal"]), String(tujuan["mulai"]));
        const cek = cekSlotTujuan(
          {
            id: m.slotId,
            zonaId: String(asal["zona_id"]),
            status: String(asal["status"]),
            mulaiPada: new Date(0),
          },
          {
            id: m.slotTujuanId,
            zonaId: String(tujuan["zona_id"]),
            status: String(tujuan["status"]),
            mulaiPada: mulaiTujuan ?? new Date(0),
            // BT-02: cut-off slot pengganti dibaca di bawah kunci slot (FOR UPDATE di atas).
            cutOffPada: new Date(tujuan["cut_off_pada"] as string | Date),
          },
          sekarang,
        );
        if (cek) {
          const pesan: Record<typeof cek, string> = {
            SLOT_TUJUAN_SAMA: "Slot pengganti harus berbeda dari slot yang dibatalkan.",
            SLOT_TUJUAN_BEDA_ZONA: "Slot pengganti harus di zona yang sama.",
            SLOT_TUJUAN_TIDAK_DIBUKA: "Slot pengganti harus berstatus DIBUKA.",
            SLOT_TUJUAN_SUDAH_LEWAT: "Slot pengganti sudah dimulai atau lewat.",
            SLOT_TUJUAN_LEWAT_CUTOFF:
              "Batas pesan (cut-off) slot pengganti sudah lewat. Pilih slot yang cut-off-nya belum lewat agar anggota masih bisa minta batal.",
          };
          throw new GalatRepoAdmin("DITOLAK", pesan[cek]);
        }
        const statusAsal = String(asal["status"]);
        const pindahkan = grupR.rows
          .filter((g) => STATUS_GRUP_PINDAH_SLOT.includes(g.status))
          .map((g) => g.id);
        // T-063 IND-08: pesanan individu di slot ini → batal + dana kembali (halangan → seluruh batal slot ditolak).
        const individu = await batalkanPesananIndividuSlotDalamTx(tx, {
          slotId: m.slotId,
          sekarang,
        });
        const adaIndividu = individu.dibatalkan + individu.direfund > 0;
        if (statusAsal === "DIBATALKAN" && pindahkan.length === 0 && !adaIndividu) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Slot sudah dibatalkan dan tidak ada grup yang perlu dipindah.",
          );
        }
        // 4. Kapasitas: pemakaian_slot belum ada (T-040), jadi Σ muatan slot tujuan tidak bisa dihitung.
        //    Slot tujuan berkapasitas → grup tidak dipindah kecuali admin mengabaikan kapasitas (tercatat).
        const berkapasitas = tujuan["kapasitas_gram"] !== null;
        const bolehPindah = !berkapasitas || m.abaikanKapasitas;
        const dipindah = bolehPindah ? pindahkan : [];
        const perluSlotLain = bolehPindah ? [] : pindahkan;

        // 5. Tandai asal DIBATALKAN (update bersyarat).
        let slotDibatalkan = false;
        if (statusAsal !== "DIBATALKAN") {
          const u = await tx.execute(sql`
            UPDATE slot_kirim SET status = 'DIBATALKAN'
             WHERE id = ${m.slotId} AND status IN ('DIBUKA', 'DITUTUP')`);
          if (u.rowCount !== 1)
            throw new GalatRepoAdmin("KONFLIK", "Status slot berubah. Coba lagi.");
          slotDibatalkan = true;
        }
        // 6. Pindahkan grup (trigger 0016 memeriksa ulang asal DIBATALKAN, tujuan DIBUKA zona sama,
        //    status HARGA_TERKUNCI) + WA-16 per akun peserta TERKUNCI (kunci T-010 §2.1).
        const jadwalBaru = jadwal({
          tanggal: String(tujuan["tanggal"]),
          mulai: String(tujuan["mulai"]),
          selesai: String(tujuan["selesai"]),
        });
        for (const grupId of dipindah) {
          const u = await tx.execute(sql`
            UPDATE grup SET slot_kirim_id = ${m.slotTujuanId}
             WHERE id = ${grupId} AND slot_kirim_id = ${m.slotId} AND status = 'HARGA_TERKUNCI'`);
          if (u.rowCount !== 1) throw new Error("pindah grup tidak berlaku di dalam kunci");
          // T-067 (AG-09): catatan pindah slot = dasar "anggota minta batal" (kunci ledger memakai slot asal).
          await tx.execute(sql`
            INSERT INTO pindah_slot_grup (grup_id, slot_asal_id, slot_tujuan_id)
            VALUES (${grupId}, ${m.slotId}, ${m.slotTujuanId})`);
          const akun = await tx.execute<{ akun_id: string }>(sql`
            SELECT DISTINCT akun_id FROM peserta_grup
             WHERE grup_id = ${grupId} AND status = 'TERKUNCI' ORDER BY akun_id`);
          for (const a of akun.rows) {
            await tx
              .insert(outbox)
              .values({
                grupId,
                jenis: "WA",
                kunciIdempotensi: `wa:slot_dipindah:grup:${grupId}:${a.akun_id}:${m.slotTujuanId}`,
                payload: {
                  template: "slot_dipindah",
                  versi: 1,
                  peristiwa: "SLOT_DIPINDAH",
                  kritis: true,
                  akunId: a.akun_id,
                  ref: { jenis: "grup", id: grupId },
                  parameter: { grupId, slotTujuanId: m.slotTujuanId, jadwalBaru },
                },
                kirimSetelah: sekarang,
                kedaluwarsaPesan: mulaiTujuan,
              })
              .onConflictDoNothing({ target: outbox.kunciIdempotensi });
          }
        }
        // 7. Log admin (alasan) + audit (tanpa PII).
        await catatAdmin(
          tx,
          m.log,
          "slot_kirim",
          m.slotId,
          { status: statusAsal },
          {
            status: "DIBATALKAN",
            slotTujuanId: m.slotTujuanId,
            dipindah: dipindah.length,
            perluSlotLain: perluSlotLain.length,
            kapasitasDiabaikan: berkapasitas && m.abaikanKapasitas,
            individu,
          },
        );
        await tx.insert(logAudit).values({
          jenis: "SLOT_DIBATALKAN",
          aktor: "ADMIN",
          refJenis: "slot_kirim",
          refId: m.slotId,
          data: {
            adminId: m.log.adminId,
            slotTujuanId: m.slotTujuanId,
            dipindah,
            perluSlotLain,
            kapasitasDiabaikan: berkapasitas && m.abaikanKapasitas,
            // AG-05: permintaan picking lama memuat jadwal slot asal; T-040 wajib menerbitkan ulang.
            pickingPerluUlang: dipindah.length,
            individu,
          },
        });
        return { slotDibatalkan, dipindah, perluSlotLain, individu };
      }),

    async daftarTinjauan(f, halaman, perHalaman) {
      const syarat: SQL[] = [sql`TRUE`];
      if (f.jenis) syarat.push(sql`t.jenis = ${f.jenis}`);
      if (f.status) syarat.push(sql`t.status = ${f.status}`);
      const w = sql.join(syarat, sql` AND `);
      const [isi, total] = await Promise.all([
        db.execute(sql`
          SELECT x.*, g.kode_link AS grup_kode, g.status AS grup_status FROM (
            SELECT t.id, t.jenis, t.entitas_jenis, t.entitas_id, t.status, t.data, t.catatan,
                   t.dibuat_pada, t.selesai_pada, ${GRUP_TINJAUAN} AS grup_id
              FROM antrean_tinjauan t WHERE ${w}
             ORDER BY t.dibuat_pada DESC, t.id DESC
             LIMIT ${perHalaman} OFFSET ${(halaman - 1) * perHalaman}) x
          LEFT JOIN grup g ON g.id = x.grup_id
          ORDER BY x.dibuat_pada DESC, x.id DESC`),
        db.execute<{ n: number }>(
          sql`SELECT count(*)::int AS n FROM antrean_tinjauan t WHERE ${w}`,
        ),
      ]);
      return { isi: isi.rows.map(tinjauanDari), total: total.rows[0]?.n ?? 0 };
    },

    tutupTinjauanGrup: (id, log) =>
      db.transaction(async (tx) => {
        // grup FOR UPDATE dulu (urutan §3.5), lalu baris tinjauan.
        const t0 = await tx.execute<{ entitas_id: string; jenis: string; entitas_jenis: string }>(
          sql`SELECT entitas_id, jenis, entitas_jenis FROM antrean_tinjauan WHERE id = ${id}`,
        );
        const awal = t0.rows[0];
        if (!awal) throw new GalatRepoAdmin("TIDAK_ADA", "Catatan tinjauan tidak ditemukan.");
        if (awal.jenis !== "GRUP_DITAHAN" || awal.entitas_jenis !== "grup") {
          throw new GalatRepoAdmin(
            "DITOLAK",
            "Tindakan untuk jenis tinjauan ini belum ditetapkan dokumen (lihat keputusan terbuka).",
          );
        }
        const g = await tx.execute<{ status: string }>(
          sql`SELECT status FROM grup WHERE id = ${awal.entitas_id} FOR UPDATE`,
        );
        const t = await tx.execute<{ status: string }>(
          sql`SELECT status FROM antrean_tinjauan WHERE id = ${id} FOR UPDATE`,
        );
        if (t.rows[0]?.status !== "TERBUKA") {
          throw new GalatRepoAdmin("KONFLIK", "Catatan tinjauan sudah ditutup.");
        }
        const status = g.rows[0]?.status;
        if (status === undefined || status === "DITAHAN") {
          throw new GalatRepoAdmin(
            "DITOLAK",
            "Grup masih DITAHAN: pilih lepas tahanan atau batalkan grup, bukan menutup catatan.",
          );
        }
        await tx.execute(sql`
          UPDATE antrean_tinjauan
             SET status = 'SELESAI', ditangani_oleh = ${log.adminId}, catatan = ${log.alasan},
                 selesai_pada = now()
           WHERE id = ${id} AND status = 'TERBUKA'`);
        await catatAdmin(
          tx,
          log,
          "antrean_tinjauan",
          id,
          { status: "TERBUKA" },
          { status: "SELESAI", grupStatus: status },
        );
      }),

    async daftarPesanan(f, halaman, perHalaman) {
      const w = filterPesanan(f);
      const [isi, total] = await Promise.all([
        db.execute(sql`
          SELECT ${PESANAN_SELECT} ${PESANAN_FROM} WHERE ${w}
           ORDER BY i.diterbitkan_pada DESC, i.id DESC
           LIMIT ${perHalaman} OFFSET ${(halaman - 1) * perHalaman}`),
        db.execute<{ n: number }>(sql`SELECT count(*)::int AS n ${PESANAN_FROM} WHERE ${w}`),
      ]);
      return { isi: isi.rows.map(pesananDari), total: total.rows[0]?.n ?? 0 };
    },

    eksporPesanan: (f, log) =>
      db.transaction(async (tx) => {
        const r = await tx.execute(sql`
          SELECT ${PESANAN_SELECT} ${PESANAN_FROM} WHERE ${filterPesanan(f)}
           ORDER BY i.diterbitkan_pada DESC, i.id DESC LIMIT ${MAKS_BARIS_EKSPOR}`);
        // Setiap unduhan dicatat (O-12 rekomendasi): siapa, kapan, filter, jumlah baris — tanpa isi.
        await catatAdmin(tx, log, "pesanan_ekspor", null, null, {
          filter: { ...f },
          jumlahBaris: r.rows.length,
        });
        return r.rows.map(pesananDari);
      }),
  };
}
