// T-059 (audit T-046 #7): pembaca timpaan modal aktif yang LEBIH RENDAH dari modal Gudang terkini, untuk job
// harian worker (alert admin). Hanya SELECT tanpa kunci baris (tidak mengubah urutan kunci pembayaran.md §3.5)
// dan tidak menulis apa pun: keputusan mencabut/mengganti timpaan tetap di admin (panel harga).
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";

export interface HasilTimpaanDiBawahModal {
  /** Jumlah total timpaan aktif di bawah modal Gudang. */
  readonly jumlah: number;
  /** satuan_jual_id (urut id), paling banyak `batas`. */
  readonly satuanJualIds: readonly string[];
}

export interface RepoTimpaanModal {
  timpaanDiBawahModalGudang(batas: number): Promise<HasilTimpaanDiBawahModal>;
}

export function buatRepoTimpaanModal(db: Db): RepoTimpaanModal {
  return {
    async timpaanDiBawahModalGudang(batas) {
      // Definisi sama dengan `timpaanDiBawahModalGudang` (@nekat/domain) di panel harga: modal tersimpan
      // bersumber GUDANG, terisi, dan timpaan aktif < modal itu.
      const r = await db.execute<{ satuan_jual_id: string; jumlah: number }>(sql`
        SELECT t.satuan_jual_id::text AS satuan_jual_id, count(*) OVER ()::int AS jumlah
          FROM modal_timpaan t
          JOIN modal_satuan_jual m ON m.satuan_jual_id = t.satuan_jual_id
         WHERE t.dicabut_pada IS NULL
           AND m.sumber = 'GUDANG'
           AND m.modal_rp IS NOT NULL
           AND t.modal_rp < m.modal_rp
         ORDER BY t.satuan_jual_id
         LIMIT ${Math.max(1, Math.trunc(batas))}`);
      return {
        jumlah: r.rows[0]?.jumlah ?? 0,
        satuanJualIds: r.rows.map((b) => b.satuan_jual_id),
      };
    },
  };
}
