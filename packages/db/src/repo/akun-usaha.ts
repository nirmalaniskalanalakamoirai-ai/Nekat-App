// Primitif repo akun usaha (T-082a1; docs/spec/T-081-akun-usaha.md v0.3.1 §3.1, §3.8). Rute pengajuan (T-082a3),
// verifikasi admin (T-082b), dan outlet Franchise (T-084a) dibangun DI ATAS primitif ini.
//
// Urutan kunci (§3.8) — setiap jalur yang MEMBUAT, MENCABUT, atau MENAUTKAN status usaha:
//   advisory `akun-usaha:{akun}` (KUNCI PERTAMA di transaksinya; `denganKunciAkunUsaha`) → `akun_usaha`
//   (FOR SHARE untuk P1–P3, FOR UPDATE untuk A2–A5/cabut) → `pengajuan_mitra` / `outlet_franchise` →
//   upsert bersyarat `akun_usaha` → `akun` UPDATE (`selaraskanJenisPelanggan`).
// `anonimkan_akun` (SQL, 0039) memakai advisory yang sama SETELAH advisory global + lingkaran. Jalur pesanan usaha
// (T-083b) TIDAK mengambil advisory ini: cukup `akun_usaha` FOR SHARE (`bacaAkunUsaha(tx, id, "SHARE")`).
// `akun.jenis_pelanggan` dijaga constraint trigger `akun_usaha_selaras` saat commit; primitif di sini menulisnya
// dalam transaksi yang sama sehingga commit lolos.
import {
  jenisPelangganSelaras,
  type JenisAkunUsaha,
  type StatusAkunUsaha,
} from "@nekat/domain";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Kunci konfigurasi flag akun usaha (TANPA baris seed: tidak ada baris = mati, gagal tertutup). */
export const KUNCI_KONFIG_MITRA = {
  /** boolean: formulir pengajuan Mitra tampil & rute P1 menerima (§4.4 #3). */
  pengajuanAktif: "mitra.pengajuan_aktif",
} as const;

/** Teks kunci advisory per akun; SAMA PERSIS dengan `'akun-usaha:' || akun_id::text` di `anonimkan_akun`. */
export function teksKunciAkunUsaha(akunId: string): string {
  return `akun-usaha:${akunId.toLowerCase()}`;
}

/** Ambil advisory `akun-usaha:{akun}`. Wajib kunci PERTAMA transaksi; pakai `denganKunciAkunUsaha` bila bisa. */
export async function kunciAkunUsaha(tx: Tx, akunId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${teksKunciAkunUsaha(akunId)}))`);
}

/** Transaksi baru yang mengambil advisory `akun-usaha:{akun}` sebagai kunci pertama, lalu menjalankan `fn`. */
export async function denganKunciAkunUsaha<T>(
  db: Db,
  akunId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await kunciAkunUsaha(tx, akunId);
    return fn(tx);
  });
}

export interface BarisAkunUsaha {
  readonly akunId: string;
  readonly jenis: JenisAkunUsaha;
  readonly status: StatusAkunUsaha;
  readonly pengajuanMitraId: string | null;
  readonly outletFranchiseId: string | null;
  readonly izinkanAjukanUlang: boolean;
  readonly versi: number;
}

/** Baca `akun_usaha` milik akun dengan kunci baris (SHARE: P1–P3 & pesanan usaha; UPDATE: cabut/A2–A5). */
export async function bacaAkunUsaha(
  tx: Tx,
  akunId: string,
  kunci: "SHARE" | "UPDATE",
): Promise<BarisAkunUsaha | null> {
  const mode = kunci === "SHARE" ? sql`FOR SHARE` : sql`FOR UPDATE`;
  const r = await tx.execute<{
    akun_id: string;
    jenis: JenisAkunUsaha;
    status: StatusAkunUsaha;
    pengajuan_mitra_id: string | null;
    outlet_franchise_id: string | null;
    izinkan_ajukan_ulang: boolean;
    versi: string;
  }>(sql`SELECT akun_id, jenis, status, pengajuan_mitra_id, outlet_franchise_id, izinkan_ajukan_ulang,
                versi::text AS versi
           FROM akun_usaha WHERE akun_id = ${akunId} ${mode}`);
  const b = r.rows[0];
  if (!b) return null;
  return {
    akunId: b.akun_id,
    jenis: b.jenis,
    status: b.status,
    pengajuanMitraId: b.pengajuan_mitra_id,
    outletFranchiseId: b.outlet_franchise_id,
    izinkanAjukanUlang: b.izinkan_ajukan_ulang,
    versi: Number(b.versi),
  };
}

export type MasukanAktifkanAkunUsaha =
  | {
      readonly akunId: string;
      readonly jenis: "MITRA_GROSIR";
      readonly pengajuanMitraId: string;
      readonly aktifSejak: Date;
    }
  | {
      readonly akunId: string;
      readonly jenis: "FRANCHISE";
      readonly outletFranchiseId: string;
      readonly aktifSejak: Date;
    };

/**
 * Upsert bersyarat (§3.1, B4): baris baru, atau baris DICABUT yang di-UPDATE menjadi AKTIF dengan rujukan baru.
 * `SUDAH_AKUN_USAHA` = akun sudah AKTIF sebagai Mitra atau Franchise (rowCount 0) → caller rollback + 409.
 * Pemanggil wajib sudah memegang advisory `akun-usaha:{akun}` dan memanggil `selaraskanJenisPelanggan` sesudahnya.
 */
export async function upsertAkunUsahaAktif(
  tx: Tx,
  m: MasukanAktifkanAkunUsaha,
): Promise<"OK" | "SUDAH_AKUN_USAHA"> {
  const pengajuan = m.jenis === "MITRA_GROSIR" ? m.pengajuanMitraId : null;
  const outlet = m.jenis === "FRANCHISE" ? m.outletFranchiseId : null;
  const r = await tx.execute(sql`
    INSERT INTO akun_usaha (akun_id, jenis, status, pengajuan_mitra_id, outlet_franchise_id, aktif_sejak)
    VALUES (${m.akunId}, ${m.jenis}, 'AKTIF', ${pengajuan}, ${outlet}, ${m.aktifSejak.toISOString()})
    ON CONFLICT (akun_id) DO UPDATE SET
      jenis = EXCLUDED.jenis, status = 'AKTIF', pengajuan_mitra_id = EXCLUDED.pengajuan_mitra_id,
      outlet_franchise_id = EXCLUDED.outlet_franchise_id, aktif_sejak = EXCLUDED.aktif_sejak,
      dicabut_pada = NULL, dicabut_oleh = NULL, alasan_cabut = NULL, izinkan_ajukan_ulang = false,
      versi = akun_usaha.versi + 1
    WHERE akun_usaha.status = 'DICABUT'`);
  return (r.rowCount ?? 0) === 1 ? "OK" : "SUDAH_AKUN_USAHA";
}

/**
 * Cabut status usaha AKTIF oleh admin (A4 / F-3). `versiSebelum` (opsional) = konkurensi optimistis panel.
 * `TIDAK_AKTIF` = tidak ada baris AKTIF; `KONFLIK` = versi berbeda. Pencabutan sistem (hapus akun) hanya lewat
 * `anonimkan_akun` (alasan `AKUN_DIHAPUS`, tanpa admin), bukan lewat fungsi ini.
 */
export async function cabutAkunUsaha(
  tx: Tx,
  m: {
    readonly akunId: string;
    readonly dicabutOleh: string;
    readonly alasan: string;
    readonly sekarang: Date;
    readonly versiSebelum?: number;
  },
): Promise<"OK" | "TIDAK_AKTIF" | "KONFLIK"> {
  const syaratVersi = m.versiSebelum === undefined ? sql`` : sql` AND versi = ${m.versiSebelum}`;
  const r = await tx.execute(sql`
    UPDATE akun_usaha SET status = 'DICABUT', dicabut_pada = ${m.sekarang.toISOString()},
                          dicabut_oleh = ${m.dicabutOleh}, alasan_cabut = ${m.alasan}, versi = versi + 1
     WHERE akun_id = ${m.akunId} AND status = 'AKTIF'${syaratVersi}`);
  if ((r.rowCount ?? 0) === 1) return "OK";
  const ada = await tx.execute<{ status: string }>(
    sql`SELECT status FROM akun_usaha WHERE akun_id = ${m.akunId}`,
  );
  return ada.rows[0]?.status === "AKTIF" ? "KONFLIK" : "TIDAK_AKTIF";
}

/**
 * Tulis `akun.jenis_pelanggan` sesuai `akun_usaha` (aturan `akun_usaha_selaras`) di transaksi yang sama.
 * `wajibAkunAktif` (A1 setujui, F-2 tautkan): `rowCount = 0` → `AKUN_TIDAK_AKTIF` (akun DIBEKUKAN/DIHAPUS; hapus
 * akun menang, R-8) → caller rollback + 409. Tanpa syarat (cabut): akun beku tetap diselaraskan.
 */
export async function selaraskanJenisPelanggan(
  tx: Tx,
  akunId: string,
  opsi: { readonly wajibAkunAktif: boolean },
): Promise<"OK" | "AKUN_TIDAK_AKTIF"> {
  const usaha = await bacaAkunUsaha(tx, akunId, "SHARE");
  const jenis = jenisPelangganSelaras(usaha);
  const syarat = opsi.wajibAkunAktif ? sql` AND status = 'AKTIF'` : sql``;
  const r = await tx.execute(sql`
    UPDATE akun SET jenis_pelanggan = ${jenis}, diubah_pada = now() WHERE id = ${akunId}${syarat}`);
  return (r.rowCount ?? 0) === 1 ? "OK" : "AKUN_TIDAK_AKTIF";
}

/**
 * Flag `mitra.pengajuan_aktif`. Tidak ada baris = mati. Nilai bukan boolean JSON = mati + `sah: false` (caller
 * mencatat `log_audit KONFIGURASI_TIDAK_SAH`, §3.6).
 */
export async function bacaFlagPengajuanMitra(
  db: Db | Tx,
): Promise<{ readonly aktif: boolean; readonly sah: boolean }> {
  const r = await db.execute<{ t: string | null; v: string | null }>(
    sql`SELECT jsonb_typeof(nilai) AS t, nilai::text AS v FROM konfigurasi WHERE kunci = ${KUNCI_KONFIG_MITRA.pengajuanAktif}`,
  );
  const b = r.rows[0];
  if (!b || b.t === null) return { aktif: false, sah: true };
  if (b.t !== "boolean") return { aktif: false, sah: false };
  return { aktif: b.v === "true", sah: true };
}
