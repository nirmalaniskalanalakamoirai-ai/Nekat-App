// T-078a (O6, spec §5.1 butir 12 & §10): pra-cek baca-saja sebelum deploy T-078a, T-079, T-080a, T-080b.
// Melaporkan hitungan + id (tanpa PII: hanya UUID / kode_konfig). Transaksi read-only: tidak menulis apa pun.
// Data yang melanggar diperbaiki MANUSIA (tercatat), bukan oleh migrasi. Aturan yang tabel/kolomnya belum ada
// dilewati dengan catatan.
import { sql, type SQL } from "drizzle-orm";
import type { Db } from "./koneksi.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Id yang dicantumkan per aturan (sisanya cukup jumlahnya). Nilai teknis. */
export const MAKS_ID_TEMUAN = 50;

export type AturanMultiGudang =
  | "Z02_DROP_POINT_GUDANG_ZONA"
  | "MGI2_RESERVASI_GUDANG_PEMENUHAN"
  | "GRUP_PESANAN_GUDANG_RESERVASI"
  | "DAFTAR_ANTAR_CAMPUR_GUDANG"
  | "SLOT_PAKET_CAMPUR_GUDANG"
  | "PAKET_DAFTAR_ANTAR_GUDANG_NULL"
  | "PAKET_GUDANG_PEMENUHAN"
  | "DAFTAR_ANTAR_STOP_GUDANG"
  | "ADMIN_OPERASIONAL_GUDANG_TANPA_CAKUPAN"
  | "ADMIN_OPERASIONAL_GUDANG_GABUNG_PERAN"
  | "ADMIN_GUDANG_YATIM";

export interface TemuanMultiGudang {
  readonly aturan: AturanMultiGudang;
  readonly jumlah: number;
  /** Maks. `MAKS_ID_TEMUAN` id (UUID atau kode_konfig), urut. */
  readonly ids: readonly string[];
  /** Diisi bila aturan dilewati (tabel/kolom belum ada); jumlah = 0. */
  readonly dilewati?: string;
  /**
   * T-080a: temuan informatif — dilaporkan (hitungan + id) tetapi BUKAN pelanggaran dan tidak membuat exit code ≠ 0.
   * Contoh: slot yang paketnya berasal dari > 1 gudang, sah sejak daftar antar per (slot × gudang).
   */
  readonly info?: true;
}

/** Temuan yang menggagalkan pra-cek (exit code ≠ 0): bukan info, jumlah > 0. */
export function adaPelanggaranMultiGudang(h: HasilPeriksaMultiGudang): boolean {
  return h.temuan.some((t) => t.info !== true && t.jumlah > 0);
}

export interface HasilPeriksaMultiGudang {
  readonly temuan: readonly TemuanMultiGudang[];
}

async function ada(tx: Tx, tabel: string, kolom?: string): Promise<boolean> {
  const r = await tx.execute(
    kolom === undefined
      ? sql`SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ${tabel}`
      : sql`SELECT 1 FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = ${tabel} AND column_name = ${kolom}`,
  );
  return r.rows.length > 0;
}

async function hitung(tx: Tx, aturan: AturanMultiGudang, idSql: SQL): Promise<TemuanMultiGudang> {
  const r = await tx.execute<{ id: string }>(
    sql`SELECT x.id::text AS id FROM (${idSql}) x ORDER BY 1`,
  );
  const ids = r.rows.map((b) => b.id);
  return { aturan, jumlah: ids.length, ids: ids.slice(0, MAKS_ID_TEMUAN) };
}

const lewati = (aturan: AturanMultiGudang, alasan: string): TemuanMultiGudang => ({
  aturan,
  jumlah: 0,
  ids: [],
  dilewati: alasan,
});

/** Gudang pemenuhan paket (grup / pesanan individu). */
const gudangPaket = sql`COALESCE(
  (SELECT g.gudang_id FROM grup g WHERE g.id = pk.grup_id),
  (SELECT pi.gudang_id FROM pesanan_individu pi WHERE pi.invoice_id = pk.invoice_id))`;

export async function periksaMultiGudang(db: Db): Promise<HasilPeriksaMultiGudang> {
  return db.transaction(
    async (tx) => {
      const temuan: TemuanMultiGudang[] = [];
      // Z-02 (MG-I4): drop point yang gudangnya ≠ gudang zonanya.
      temuan.push(
        await hitung(
          tx,
          "Z02_DROP_POINT_GUDANG_ZONA",
          sql`SELECT d.kode_konfig AS id FROM drop_point d JOIN zona z ON z.id = d.zona_id
               WHERE d.gudang_id <> z.gudang_id`,
        ),
      );
      // MG-I2: reservasi yang gudangnya ≠ gudang pemenuhan pemilik baris invoice.
      const reservasiSalah = sql`
        FROM reservasi_stok r
        JOIN baris_invoice b ON b.id = r.baris_invoice_id
        JOIN invoice i ON i.id = b.invoice_id
        LEFT JOIN grup g ON g.id = i.grup_id
        LEFT JOIN pesanan_individu pi ON pi.invoice_id = i.id
       WHERE r.gudang_id IS DISTINCT FROM COALESCE(g.gudang_id, pi.gudang_id)`;
      temuan.push(
        await hitung(tx, "MGI2_RESERVASI_GUDANG_PEMENUHAN", sql`SELECT r.id ${reservasiSalah}`),
      );
      // Sisi pemilik: grup / pesanan individu yang punya reservasi di gudang lain.
      temuan.push(
        await hitung(
          tx,
          "GRUP_PESANAN_GUDANG_RESERVASI",
          sql`SELECT DISTINCT COALESCE(g.id, pi.invoice_id) AS id ${reservasiSalah}`,
        ),
      );
      // Daftar antar yang stopnya memuat paket dari > 1 gudang pemenuhan (wajib bersih sebelum T-080a).
      temuan.push(
        await hitung(
          tx,
          "DAFTAR_ANTAR_CAMPUR_GUDANG",
          sql`SELECT s.daftar_antar_id AS id FROM daftar_antar_stop s JOIN paket pk ON pk.id = s.paket_id
               GROUP BY s.daftar_antar_id HAVING count(DISTINCT ${gudangPaket}) > 1`,
        ),
      );
      const bergudang =
        (await ada(tx, "paket", "gudang_id")) && (await ada(tx, "daftar_antar", "gudang_id"));
      // Slot yang paketnya berasal dari > 1 gudang pemenuhan. Sebelum T-080a = pelanggaran (daftar antar & panel
      // per slot mencampur muatan; ADR-0002 §4.2). Sejak T-080a (kolom ada) = INFO: J-08 menyusun daftar antar
      // per (slot × gudang), operator cukup tahu slot mana yang terpecah.
      const slotCampur = await hitung(
        tx,
        "SLOT_PAKET_CAMPUR_GUDANG",
        bergudang
          ? sql`SELECT pk.slot_kirim_id AS id FROM paket pk WHERE pk.gudang_id IS NOT NULL
                 GROUP BY pk.slot_kirim_id HAVING count(DISTINCT pk.gudang_id) > 1`
          : sql`SELECT pk.slot_kirim_id AS id FROM paket pk
                 GROUP BY pk.slot_kirim_id HAVING count(DISTINCT ${gudangPaket}) > 1`,
      );
      temuan.push(bergudang ? { ...slotCampur, info: true } : slotCampur);
      // T-080a: kolom gudang_id paket/daftar antar belum ada sebelum T-080a.
      if (bergudang) {
        temuan.push(
          await hitung(
            tx,
            "PAKET_DAFTAR_ANTAR_GUDANG_NULL",
            sql`SELECT id FROM paket WHERE gudang_id IS NULL
                UNION ALL SELECT id FROM daftar_antar WHERE gudang_id IS NULL`,
          ),
        );
        // MG-I3: gudang paket ≠ gudang pemenuhan grup/pesanan (dicegah trigger 0041; data lewat bypass).
        temuan.push(
          await hitung(
            tx,
            "PAKET_GUDANG_PEMENUHAN",
            sql`SELECT pk.id FROM paket pk
                 WHERE pk.gudang_id IS NOT NULL AND pk.gudang_id IS DISTINCT FROM ${gudangPaket}`,
          ),
        );
        // MG-I3: stop daftar antar yang gudang paketnya ≠ gudang daftar antar. Id = daftar_antar_id.
        temuan.push(
          await hitung(
            tx,
            "DAFTAR_ANTAR_STOP_GUDANG",
            sql`SELECT DISTINCT s.daftar_antar_id AS id FROM daftar_antar_stop s
                  JOIN paket pk ON pk.id = s.paket_id JOIN daftar_antar d ON d.id = s.daftar_antar_id
                 WHERE pk.gudang_id IS DISTINCT FROM d.gudang_id`,
          ),
        );
      } else {
        temuan.push(
          lewati(
            "PAKET_DAFTAR_ANTAR_GUDANG_NULL",
            "kolom gudang_id paket/daftar_antar belum ada (T-080a)",
          ),
          lewati("PAKET_GUDANG_PEMENUHAN", "kolom gudang_id paket belum ada (T-080a)"),
          lewati("DAFTAR_ANTAR_STOP_GUDANG", "kolom gudang_id daftar_antar belum ada (T-080a)"),
        );
      }
      // T-078b: admin operasional_gudang tanpa cakupan (MG-04: nol gudang = tanpa akses, dilaporkan).
      if (await ada(tx, "admin_gudang")) {
        temuan.push(
          await hitung(
            tx,
            "ADMIN_OPERASIONAL_GUDANG_TANPA_CAKUPAN",
            sql`SELECT ap.admin_id AS id FROM admin_peran ap
                 WHERE ap.peran_kode = 'operasional_gudang'
                   AND NOT EXISTS (SELECT 1 FROM admin_gudang ag WHERE ag.admin_id = ap.admin_id)`,
          ),
        );
        // MG-04: operasional_gudang bergabung peran lain (dicegah trigger 0039; data sebelum trigger / bypass).
        temuan.push(
          await hitung(
            tx,
            "ADMIN_OPERASIONAL_GUDANG_GABUNG_PERAN",
            sql`SELECT ap.admin_id AS id FROM admin_peran ap
                 WHERE ap.peran_kode = 'operasional_gudang'
                   AND EXISTS (SELECT 1 FROM admin_peran x
                                WHERE x.admin_id = ap.admin_id AND x.peran_kode <> 'operasional_gudang')`,
          ),
        );
        // T-079 (audit T-078b): baris `admin_gudang` yatim — admin tidak (lagi) berperan operasional_gudang
        // (dicegah trigger 0039/0040; data lewat bypass trigger / sebelum 0040). Id = admin_id.
        temuan.push(
          await hitung(
            tx,
            "ADMIN_GUDANG_YATIM",
            sql`SELECT DISTINCT ag.admin_id AS id FROM admin_gudang ag
                 WHERE NOT EXISTS (SELECT 1 FROM admin_peran ap
                                    WHERE ap.admin_id = ag.admin_id AND ap.peran_kode = 'operasional_gudang')`,
          ),
        );
      } else {
        temuan.push(
          lewati("ADMIN_OPERASIONAL_GUDANG_TANPA_CAKUPAN", "tabel admin_gudang belum ada (T-078b)"),
          lewati("ADMIN_OPERASIONAL_GUDANG_GABUNG_PERAN", "tabel admin_gudang belum ada (T-078b)"),
          lewati("ADMIN_GUDANG_YATIM", "tabel admin_gudang belum ada (T-078b)"),
        );
      }
      return { temuan };
    },
    { accessMode: "read only" },
  );
}

/** Keluaran CLI: satu baris per aturan (tanpa PII). */
export function teksTemuanMultiGudang(h: HasilPeriksaMultiGudang): string[] {
  const baris = h.temuan.map((t) => {
    if (t.dilewati !== undefined) return `DILEWATI ${t.aturan}: ${t.dilewati}`;
    if (t.info === true) {
      return `INFO ${t.aturan}: ${String(t.jumlah)}${t.ids.length > 0 ? ` — ${t.ids.join(", ")}` : ""}`;
    }
    if (t.jumlah === 0) return `OK ${t.aturan}: 0`;
    const sisa = t.jumlah > t.ids.length ? ` (+${String(t.jumlah - t.ids.length)} lainnya)` : "";
    return `TEMUAN ${t.aturan}: ${String(t.jumlah)} — ${t.ids.join(", ")}${sisa}`;
  });
  const total = h.temuan.reduce((n, t) => n + (t.info === true ? 0 : t.jumlah), 0);
  baris.push(
    total === 0
      ? "Pra-cek multi-gudang: bersih."
      : `Pra-cek multi-gudang: ${String(total)} temuan. Perbaiki data (tercatat) sebelum migrasi.`,
  );
  return baris;
}
