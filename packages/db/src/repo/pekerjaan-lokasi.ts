// T-078a (ADR-0002 K2, spec §5.1 butir 4): definisi "pekerjaan berjalan" per gudang/zona/drop point, dipakai
// bersama oleh pemakaian Z-03 sinkron lokasi, pemetaan lokasi inventori (gudang nonaktif yang masih berjalan,
// S-02), dan pra-cek `periksa-multi-gudang`. SQL mentah tanpa masukan pengguna (hanya konstanta status).
import { sql, type SQL } from "drizzle-orm";

/** Status grup yang sudah final (tidak ada lagi pengiriman/penagihan berjalan). */
export const STATUS_GRUP_FINAL = ["GAGAL", "BATAL", "SELESAI"] as const;

/** Status paket akhir (DITERIMA, TIDAK_DIAMBIL, dan KEMBALI T-063 IND-05). */
export const STATUS_PAKET_AKHIR_DB = ["DITERIMA", "TIDAK_DIAMBIL", "KEMBALI"] as const;

const daftar = (x: readonly string[]) => sql.raw(x.map((v) => `'${v}'`).join(", "));

/** Predikat grup belum final untuk alias `g`. */
export const grupBelumFinal = (alias = "g"): SQL =>
  sql`${sql.raw(alias)}.status NOT IN (${daftar(STATUS_GRUP_FINAL)})`;

/** Predikat paket belum akhir untuk alias `pk`. */
export const paketBelumAkhir = (alias = "pk"): SQL =>
  sql`${sql.raw(alias)}.status NOT IN (${daftar(STATUS_PAKET_AKHIR_DB)})`;

/**
 * Pesanan individu berjalan untuk alias `pi` (pesanan_individu) dan `i` (invoice-nya):
 * - sudah punya paket yang belum berstatus akhir; atau
 * - belum punya paket, belum dibatalkan, dan invoice belum final (DITERBITKAN / LUNAS menunggu picking).
 */
export const pesananIndividuBerjalan = (pi = "pi", i = "i"): SQL => {
  const p = sql.raw(pi);
  const inv = sql.raw(i);
  return sql`(
    EXISTS (SELECT 1 FROM paket pkx WHERE pkx.invoice_id = ${p}.invoice_id AND ${paketBelumAkhir("pkx")})
    OR (NOT EXISTS (SELECT 1 FROM paket pky WHERE pky.invoice_id = ${p}.invoice_id)
        AND ${p}.dibatalkan_pada IS NULL AND ${inv}.status IN ('DITERBITKAN', 'LUNAS'))
  )`;
};

/**
 * Gudang `gd.id` masih punya pekerjaan yang menempel (gudang pemenuhan, K1): grup belum final, pesanan
 * individu berjalan, paket belum akhir, atau reservasi stok AKTIF.
 */
export const gudangPunyaPekerjaan = (gd = "gd"): SQL => {
  const g = sql.raw(gd);
  return sql`(
    EXISTS (SELECT 1 FROM grup gx WHERE gx.gudang_id = ${g}.id AND ${grupBelumFinal("gx")})
    OR EXISTS (SELECT 1 FROM pesanan_individu pi JOIN invoice i ON i.id = pi.invoice_id
                WHERE pi.gudang_id = ${g}.id AND ${pesananIndividuBerjalan("pi", "i")})
    OR EXISTS (SELECT 1 FROM paket pk
                 LEFT JOIN grup gp ON gp.id = pk.grup_id
                 LEFT JOIN pesanan_individu pp ON pp.invoice_id = pk.invoice_id
                WHERE COALESCE(gp.gudang_id, pp.gudang_id) = ${g}.id AND ${paketBelumAkhir("pk")})
    OR EXISTS (SELECT 1 FROM reservasi_stok rx WHERE rx.gudang_id = ${g}.id AND rx.status = 'AKTIF')
  )`;
};
