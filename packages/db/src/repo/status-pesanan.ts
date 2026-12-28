// Repo baca status pesanan pembeli (T-035, H-11). SEMUA query difilter `peserta_grup.akun_id = akun sesi`
// (anti-IDOR): pesanan milik akun lain = tidak ditemukan. Tidak ada kolom PII anggota lain yang dibaca
// (nama/HP/alamat tidak dipilih; K-32). Nominal tagihan hanya untuk pembayar.
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { bacaInfoSlotDipindah, type InfoSlotDipindah } from "./minta-batal-anggota.js";

export interface BarisPesananMentah {
  readonly pesertaId: string;
  readonly peran: "HOST" | "ANGGOTA";
  readonly statusPeserta: string;
  readonly caraKirim: string | null;
  readonly bergabungPada: Date;
  readonly berhentiPada: Date | null;
  readonly grupId: string;
  readonly statusGrup: string;
  readonly caraBayar: "SENDIRI" | "HOST";
  readonly kodeGrup: string;
  readonly grupDibuat: Date;
  readonly tagihanDiterbitkanPada: Date | null;
  readonly dibatalkanPada: Date | null;
  readonly slotTanggal: string;
  readonly slotMulai: string;
  readonly slotSelesai: string;
  readonly cutOffPada: Date;
  /** BS-02: semua baris BARANG tagihan aktif dikunci cut-off dengan 0 unit teralokasi (A8). */
  readonly tidakKebagianStok: boolean;
  readonly invoice: {
    readonly id: string;
    readonly status: string;
    readonly sayaPembayar: boolean;
    readonly totalRp: number;
    readonly saldoDipakaiRp: number;
    readonly sisaBayarRp: number;
    readonly kedaluwarsaPada: Date;
    readonly lunasPada: Date | null;
  } | null;
}

export interface DetailPesananMentah extends BarisPesananMentah {
  readonly namaDropPoint: string | null;
  readonly statusPembayaran: string | null;
  readonly barang: readonly {
    readonly nama: string;
    readonly qty: number;
    readonly qtyTeralokasi: number | null;
    readonly dibatalkan: boolean;
  }[];
  readonly kreditSaldoRp: number;
  /** T-067 (AG-09): grup dipindah slot F-21 → info minta batal; null = tidak terdampak. */
  readonly slotDipindah: InfoSlotDipindah | null;
}

export interface RepoStatusPesanan {
  daftar(akunId: string, batas: number): Promise<BarisPesananMentah[]>;
  /** null = tidak ada / bukan milik akun (404 yang sama, tanpa membedakan). */
  detail(akunId: string, pesertaId: string, sekarang?: Date): Promise<DetailPesananMentah | null>;
}

type Mentah = Record<string, unknown>;
const tgl = (v: unknown) => new Date(v as string | Date);
const tglAtauNull = (v: unknown) => (v === null || v === undefined ? null : tgl(v));

function keBaris(r: Mentah, akunId: string): BarisPesananMentah {
  const adaInvoice = r["inv_id"] !== null && r["inv_id"] !== undefined;
  return {
    pesertaId: String(r["peserta_id"]),
    peran: r["peran"] === "HOST" ? "HOST" : "ANGGOTA",
    statusPeserta: String(r["status_peserta"]),
    caraKirim: (r["cara_kirim"] as string | null) ?? null,
    bergabungPada: tgl(r["bergabung_pada"]),
    berhentiPada: tglAtauNull(r["dikeluarkan_pada"]) ?? tglAtauNull(r["dibatalkan_pada"]),
    grupId: String(r["grup_id"]),
    statusGrup: String(r["status_grup"]),
    caraBayar: r["cara_bayar"] === "HOST" ? "HOST" : "SENDIRI",
    kodeGrup: String(r["kode_link"]),
    grupDibuat: tgl(r["grup_dibuat"]),
    tagihanDiterbitkanPada: tglAtauNull(r["tagihan_diterbitkan_pada"]),
    dibatalkanPada: tglAtauNull(r["dibatalkan_pada"]),
    slotTanggal: String(r["slot_tanggal"]),
    slotMulai: String(r["slot_mulai"]).slice(0, 5),
    slotSelesai: String(r["slot_selesai"]).slice(0, 5),
    cutOffPada: tgl(r["cut_off_pada"]),
    tidakKebagianStok: r["tidak_kebagian_stok"] === true,
    invoice: adaInvoice
      ? {
          id: String(r["inv_id"]),
          status: String(r["inv_status"]),
          sayaPembayar: r["inv_pembayar"] === akunId,
          totalRp: Number(r["inv_total"]),
          saldoDipakaiRp: Number(r["inv_saldo"]),
          sisaBayarRp: Number(r["inv_sisa"]),
          kedaluwarsaPada: tgl(r["inv_kedaluwarsa"]),
          lunasPada: tglAtauNull(r["inv_lunas"]),
        }
      : null,
  };
}

/** Kolom bersama daftar & detail. `p` = peserta_grup milik akun. */
const KOLOM = sql`
  p.id AS peserta_id, p.peran, p.status AS status_peserta, p.cara_kirim, p.bergabung_pada,
  p.dikeluarkan_pada, p.drop_point_id,
  g.id AS grup_id, g.status AS status_grup, g.cara_bayar, g.kode_link, g.dibuat_pada AS grup_dibuat,
  g.tagihan_diterbitkan_pada, g.dibatalkan_pada,
  to_char(s.tanggal, 'YYYY-MM-DD') AS slot_tanggal, s.mulai::text AS slot_mulai,
  s.selesai::text AS slot_selesai, s.cut_off_pada,
  i.id AS inv_id, i.status AS inv_status, i.pembayar_akun_id::text AS inv_pembayar, i.total_rp AS inv_total,
  i.saldo_dipakai_rp AS inv_saldo, i.sisa_bayar_rp AS inv_sisa, i.kedaluwarsa_pada AS inv_kedaluwarsa,
  i.lunas_pada AS inv_lunas,
  (p.status IN ('DIREFUND', 'DANA_DITAHAN') AND i.id IS NOT NULL
   AND EXISTS (SELECT 1 FROM baris_invoice bx
                WHERE bx.invoice_id = i.id AND bx.peserta_id = p.id AND bx.jenis = 'BARANG' AND NOT bx.dibatalkan)
   AND NOT EXISTS (SELECT 1 FROM baris_invoice bx
                    WHERE bx.invoice_id = i.id AND bx.peserta_id = p.id AND bx.jenis = 'BARANG'
                      AND NOT bx.dibatalkan AND (bx.qty_teralokasi IS NULL OR bx.qty_teralokasi > 0)))
    AS tidak_kebagian_stok`;

const DARI = sql`
  FROM peserta_grup p
  JOIN grup g ON g.id = p.grup_id
  JOIN slot_kirim s ON s.id = g.slot_kirim_id
  LEFT JOIN LATERAL (
    SELECT i.* FROM invoice_peserta ip JOIN invoice i ON i.id = ip.invoice_id
     WHERE ip.peserta_id = p.id
     ORDER BY ip.aktif DESC, i.diterbitkan_pada DESC
     LIMIT 1) i ON true`;

export function buatRepoStatusPesanan(db: Db): RepoStatusPesanan {
  return {
    async daftar(akunId, batas) {
      const r = await db.execute<Mentah>(sql`
        SELECT ${KOLOM} ${DARI}
         WHERE p.akun_id = ${akunId}
         ORDER BY p.bergabung_pada DESC, p.id
         LIMIT ${batas}`);
      return r.rows.map((b) => keBaris(b, akunId));
    },

    async detail(akunId, pesertaId, sekarang = new Date()) {
      const r = await db.execute<Mentah>(sql`
        SELECT ${KOLOM}, dp.nama AS nama_drop_point ${DARI}
          LEFT JOIN drop_point dp ON dp.id = p.drop_point_id
         WHERE p.id = ${pesertaId} AND p.akun_id = ${akunId}`);
      const b = r.rows[0];
      if (!b) return null;
      const dasar = keBaris(b, akunId);
      const [barang, bayar, kredit] = await Promise.all([
        db.execute<{
          nama_snapshot: string;
          qty: number;
          qty_teralokasi: number | null;
          dibatalkan: boolean;
        }>(
          dasar.invoice
            ? sql`
          SELECT bi.nama_snapshot, bi.qty, bi.qty_teralokasi, bi.dibatalkan
            FROM baris_invoice bi
           WHERE bi.peserta_id = ${pesertaId} AND bi.jenis = 'BARANG'
             AND bi.invoice_id = ${dasar.invoice.id}
           ORDER BY bi.dibuat_pada, bi.id`
            : // Sebelum tagihan terbit: isi keranjang grup MILIK akun ini saja (K-32).
              sql`
          SELECT concat_ws(' ', pr.nama, sk.nama_varian) AS nama_snapshot, ik.qty,
                 NULL::int AS qty_teralokasi, false AS dibatalkan
            FROM peserta_grup p
            JOIN item_keranjang ik ON ik.keranjang_id = p.keranjang_id
            JOIN satuan_jual sj ON sj.id = ik.satuan_jual_id
            JOIN sku sk ON sk.id = sj.sku_id
            JOIN produk pr ON pr.id = sk.produk_id
           WHERE p.id = ${pesertaId} AND p.akun_id = ${akunId}
           ORDER BY ik.dibuat_pada, ik.id`,
        ),
        dasar.invoice?.sayaPembayar
          ? db.execute<{ status: string }>(sql`
              SELECT status FROM pembayaran WHERE invoice_id = ${dasar.invoice.id}
               ORDER BY dibuat_pada DESC, id DESC LIMIT 1`)
          : Promise.resolve({ rows: [] as { status: string }[] }),
        db.execute<{ jumlah: string | null }>(sql`
          SELECT COALESCE(sum(l.jumlah_rp), 0)::text AS jumlah FROM ledger_saldo l
           WHERE l.akun_id = ${akunId} AND l.jumlah_rp > 0
             AND l.jenis IN ('SELISIH_HARGA', 'REFUND', 'REFUND_ONGKIR', 'SALDO_BALIK', 'BAYAR_TERLAMBAT')
             AND l.invoice_id IN (SELECT invoice_id FROM invoice_peserta WHERE peserta_id = ${pesertaId})`),
      ]);
      return {
        ...dasar,
        namaDropPoint: (b["nama_drop_point"] as string | null) ?? null,
        statusPembayaran: bayar.rows[0]?.status ?? null,
        barang: barang.rows.map((x) => ({
          nama: x.nama_snapshot,
          qty: x.qty,
          qtyTeralokasi: x.qty_teralokasi,
          dibatalkan: x.dibatalkan,
        })),
        kreditSaldoRp: Number(kredit.rows[0]?.jumlah ?? 0),
        slotDipindah: await bacaInfoSlotDipindah(db, {
          akunId,
          pesertaId,
          statusPeserta: dasar.statusPeserta,
          grupId: dasar.grupId,
          sekarang,
        }),
      };
    },
  };
}
