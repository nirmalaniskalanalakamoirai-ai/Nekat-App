// Job pembersihan data harian (T-072):
//   AL-04 (DIPUTUSKAN 24 Des 2026 sesuai default, minimisasi data): alamat yang sudah dihapus pembeli (soft delete
//         `dihapus_pada`) dan melewati masa simpan teknis →
//           - TIDAK dirujuk FK mana pun (peserta_grup.alamat_id, pesanan_individu.alamat_id) → baris DIHAPUS;
//           - masih dirujuk FK → kolom PII (alamat_teks, patokan, catatan_kurir, lat, lng) DIKOSONGKAN +
//             `dianonimkan_pada` (pesanan menyimpan salinan alamat sendiri `alamat_snapshot` F-25, jadi riwayat
//             pesanan & daftar antar tidak berubah). Label & zona dipertahankan (bukan PII, dipakai tampilan).
//   W-06: penghitung gagal OTP per (nomor, IP) yang sudah lewat hari dihapus (hanya hari WIB berjalan yang dibaca).
//
// MASA SIMPAN = konstanta TEKNIS (bukan angka bisnis/hukum): jendela agar job pemulihan/investigasi insiden &
// penanganan keluhan pembeli masih bisa melihat alamat yang baru dihapus; diubah lewat kode + review. Alamat yang
// baru dihapus tidak bisa dipakai lagi oleh checkout (selalu memeriksa `dihapus_pada IS NULL` di bawah kunci).
//
// Konkurensi: kandidat dikunci FOR UPDATE SKIP LOCKED (worker ganda tidak memproses baris yang sama). Pembuat
// rujukan FK baru memegang FOR KEY SHARE pada baris alamat → menunggu / ditunggu; alamat terhapus memang tidak bisa
// dirujuk lagi. DELETE hanya baris tanpa rujukan (NOT EXISTS dievaluasi di bawah kunci); sisanya dianonimkan.
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { logAudit } from "../skema/index.js";

/** AL-04: masa simpan teknis alamat terhapus sebelum dihapus/dianonimkan (hari). */
export const RETENSI_ALAMAT_TERHAPUS_HARI = 30;
/** W-06: penghitung gagal OTP per (nomor, IP) disimpan sekian hari WIB (pemantauan singkat), lalu dihapus. */
export const RETENSI_OTP_GAGAL_IP_HARI = 7;
/** Baris per transaksi (batch kecil: kunci singkat). */
export const BATCH_PEMBERSIHAN = 500;

export interface HasilPembersihanAlamat {
  readonly dihapus: number;
  readonly dianonimkan: number;
}

export interface RepoPembersihan {
  /** Satu batch AL-04 (maks `batas` alamat). Pemanggil mengulang sampai jumlah < batas. */
  bersihkanAlamatBatch(sekarang: Date, batas?: number): Promise<HasilPembersihanAlamat>;
  /** W-06: hapus penghitung gagal OTP per (nomor, IP) dengan tanggal < `tanggalBatas` (YYYY-MM-DD WIB). */
  bersihkanOtpGagalIp(tanggalBatas: string): Promise<number>;
}

export function buatRepoPembersihan(db: Db): RepoPembersihan {
  return {
    bersihkanAlamatBatch: (sekarang, batas = BATCH_PEMBERSIHAN) =>
      db.transaction(async (tx) => {
        const batasWaktu = new Date(sekarang.getTime() - RETENSI_ALAMAT_TERHAPUS_HARI * 86_400_000);
        const calon = await tx.execute<{ id: string; dirujuk: boolean }>(sql`
          SELECT a.id,
                 (EXISTS (SELECT 1 FROM peserta_grup p WHERE p.alamat_id = a.id)
                  OR EXISTS (SELECT 1 FROM pesanan_individu pi WHERE pi.alamat_id = a.id)) AS dirujuk
            FROM alamat a
           WHERE a.dihapus_pada IS NOT NULL AND a.dianonimkan_pada IS NULL
             AND a.dihapus_pada < ${batasWaktu}
           ORDER BY a.dihapus_pada, a.id
           LIMIT ${batas}
           FOR UPDATE OF a SKIP LOCKED`);
        if (calon.rows.length === 0) return { dihapus: 0, dianonimkan: 0 };
        const id = (xs: { id: string }[]) =>
          sql.join(
            xs.map((x) => sql`${x.id}::uuid`),
            sql`, `,
          );
        const bebas = calon.rows.filter((c) => !c.dirujuk);
        const dirujuk = calon.rows.filter((c) => c.dirujuk);
        let dihapus = 0;
        let dianonimkan = 0;
        if (bebas.length > 0) {
          // NOT EXISTS diulang di pernyataan yang sama (lapis kedua; FK RESTRICT tetap pagar terakhir).
          const d = await tx.execute(sql`
            DELETE FROM alamat a
             WHERE a.id IN (${id(bebas)})
               AND NOT EXISTS (SELECT 1 FROM peserta_grup p WHERE p.alamat_id = a.id)
               AND NOT EXISTS (SELECT 1 FROM pesanan_individu pi WHERE pi.alamat_id = a.id)`);
          dihapus = d.rowCount ?? 0;
        }
        // Yang dirujuk (atau yang ternyata tidak terhapus di atas) → kolom PII dikosongkan.
        const sisa = [...dirujuk, ...(dihapus < bebas.length ? bebas : [])];
        if (sisa.length > 0) {
          const u = await tx.execute(sql`
            UPDATE alamat
               SET alamat_teks = NULL, patokan = NULL, catatan_kurir = NULL, lat = NULL, lng = NULL,
                   dianonimkan_pada = ${sekarang}, diubah_pada = now()
             WHERE id IN (${id(sisa)}) AND dianonimkan_pada IS NULL`);
          dianonimkan = u.rowCount ?? 0;
        }
        // Ringkasan tanpa PII & tanpa id akun.
        await tx.insert(logAudit).values({
          jenis: "ALAMAT_DIBERSIHKAN",
          aktor: "SISTEM",
          refJenis: "alamat",
          refId: null,
          data: { dihapus, dianonimkan, retensiHari: RETENSI_ALAMAT_TERHAPUS_HARI },
        });
        return { dihapus, dianonimkan };
      }),

    async bersihkanOtpGagalIp(tanggalBatas) {
      const r = await db.execute(
        sql`DELETE FROM otp_gagal_ip_harian WHERE tanggal < ${tanggalBatas}::date`,
      );
      return r.rowCount ?? 0;
    },
  };
}
