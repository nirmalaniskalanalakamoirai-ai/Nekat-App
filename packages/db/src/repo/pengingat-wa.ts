// Repo job pengingat WA (T-035; T-010 §4.3 J-02 `tagihan-pengingat` & J-03 `grup-pengingat`).
// Hanya MEMBACA status dan MENULIS outbox (ON CONFLICT DO NOTHING). Tidak mengubah status grup/tagihan.
// Payload tanpa nomor HP/nama/alamat (T-010 §1.1): pengirim mengambil nomor tepat sebelum kirim.
import {
  bacaKonfigurasiGrup,
  type GrupPengingat,
  type KonfigPengingatWa,
  type PesanPengingat,
} from "@nekat/domain";
import { inArray, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { konfigurasi, outbox } from "../skema/index.js";
import { KUNCI_KONFIG_GRUP } from "./grup.js";

const MENIT_MS = 60_000;

export interface RepoPengingatWa {
  /**
   * Grup DIBUKA/AKTIF yang belum lewat batas terbit. `dariMenitSebelumBatas` = hanya grup dengan
   * `sekarang ≥ batas − n menit` (null = semua). `[]` bila `invoice.ttl_menit` belum dikonfigurasi.
   */
  grupTerbuka(sekarang: Date, dariMenitSebelumBatas: number | null): Promise<GrupPengingat[]>;
  /** Tulis outbox; kembalikan jumlah baris BARU. */
  antre(pesan: readonly PesanPengingat[], sekarang: Date): Promise<number>;
  /** J-02: WA-03a untuk tagihan DITERBITKAN di jendela `kedaluwarsa − menitBayar`. Jumlah baris baru. */
  antrePengingatBayar(sekarang: Date, k: KonfigPengingatWa): Promise<number>;
}

export function buatRepoPengingatWa(db: Db): RepoPengingatWa {
  return {
    async grupTerbuka(sekarang, dariMenit) {
      const baris = await db
        .select({ kunci: konfigurasi.kunci, nilai: konfigurasi.nilai })
        .from(konfigurasi)
        .where(inArray(konfigurasi.kunci, Object.values(KUNCI_KONFIG_GRUP)));
      const peta = new Map(baris.map((b) => [b.kunci, b.nilai]));
      const k = bacaKonfigurasiGrup({
        minAkun: peta.get(KUNCI_KONFIG_GRUP.minAkun),
        minTotalRp: peta.get(KUNCI_KONFIG_GRUP.minTotalRp),
        ttlMenit: peta.get(KUNCI_KONFIG_GRUP.ttlMenit),
        minMenitGrupBaru: peta.get(KUNCI_KONFIG_GRUP.minMenitGrupBaru),
      });
      // A-04: batas terbit butuh TTL. Tanpa TTL tidak ada jam batas yang benar untuk ditulis di pesan.
      if (k.ttlMenit === null) return [];
      const ttlMs = k.ttlMenit * MENIT_MS;
      // batas = cut_off − ttl; syarat: sekarang < batas  ⇔  cut_off > sekarang + ttl.
      const cutOffMin = new Date(sekarang.getTime() + ttlMs);
      const cutOffMaks =
        dariMenit === null ? null : new Date(sekarang.getTime() + ttlMs + dariMenit * MENIT_MS);
      const g = await db.execute<{
        id: string;
        host_akun_id: string;
        cut_off_pada: Date | string;
        min_akun: number;
        akun_menambah_barang: number;
        total_belanja_rp: string | number;
      }>(sql`
        SELECT g.id, g.host_akun_id, s.cut_off_pada, g.min_akun, g.akun_menambah_barang, g.total_belanja_rp
          FROM grup g JOIN slot_kirim s ON s.id = g.slot_kirim_id
         WHERE g.status IN ('DIBUKA', 'AKTIF') AND g.tagihan_diterbitkan_pada IS NULL
           AND s.cut_off_pada > ${cutOffMin}
           ${cutOffMaks === null ? sql`` : sql`AND s.cut_off_pada <= ${cutOffMaks}`}
         ORDER BY s.cut_off_pada, g.id`);
      if (g.rows.length === 0) return [];
      const ids = sql.join(
        g.rows.map((r) => sql`${r.id}::uuid`),
        sql`, `,
      );
      const a = await db.execute<{
        grup_id: string;
        akun_id: string;
        siap: boolean;
        berbarang: boolean;
      }>(sql`
        SELECT p.grup_id, p.akun_id, k.siap_pada IS NOT NULL AS siap,
               EXISTS (SELECT 1 FROM item_keranjang i WHERE i.keranjang_id = k.id) AS berbarang
          FROM peserta_grup p JOIN keranjang k ON k.id = p.keranjang_id
         WHERE p.grup_id IN (${ids}) AND p.status = 'AKTIF'`);
      const anggota = new Map<string, { akunId: string; siap: boolean; berbarang: boolean }[]>();
      for (const r of a.rows) {
        const l = anggota.get(r.grup_id) ?? [];
        l.push({ akunId: r.akun_id, siap: r.siap, berbarang: r.berbarang });
        anggota.set(r.grup_id, l);
      }
      return g.rows.map((r): GrupPengingat => {
        const total = Number(r.total_belanja_rp);
        return {
          id: r.id,
          hostAkunId: r.host_akun_id,
          batasTerbit: new Date(new Date(r.cut_off_pada).getTime() - ttlMs),
          anggota: anggota.get(r.id) ?? [],
          kurangAkun: Math.max(0, r.min_akun - r.akun_menambah_barang),
          kurangRp: k.minTotalRp === null ? null : Math.max(0, k.minTotalRp - total),
        };
      });
    },

    async antre(pesan, sekarang) {
      let baru = 0;
      for (const p of pesan) {
        const grupId = typeof p.parameter["grupId"] === "string" ? p.parameter["grupId"] : null;
        const r = await db
          .insert(outbox)
          .values({
            grupId,
            jenis: "WA",
            kunciIdempotensi: p.kunci,
            akunId: p.akunId,
            kritis: p.kritis,
            payload: {
              template: p.template,
              versi: 1,
              peristiwa: "PENGINGAT",
              kritis: p.kritis,
              akunId: p.akunId,
              ref: { jenis: "grup", id: grupId },
              parameter: p.parameter,
            },
            kirimSetelah: sekarang,
            kedaluwarsaPesan: p.basiPada,
          })
          .onConflictDoNothing({ target: outbox.kunciIdempotensi })
          .returning({ id: outbox.id });
        baru += r.length;
      }
      return baru;
    },

    async antrePengingatBayar(sekarang, k) {
      const sampai = new Date(sekarang.getTime() + k.menitBayar * MENIT_MS);
      const minTtl = `${String(k.minTtlPengingatBayarMenit)} minutes`;
      const r = await db.execute(sql`
        INSERT INTO outbox (grup_id, jenis, kunci_idempotensi, payload, kirim_setelah, kedaluwarsa_pesan,
                            akun_id, kritis)
        SELECT i.grup_id, 'WA',
               'wa:tagihan_pengingat_bayar:invoice:' || i.id::text || ':' || i.pembayar_akun_id::text,
               jsonb_build_object(
                 'template', 'tagihan_pengingat_bayar', 'versi', 1, 'peristiwa', 'PENGINGAT_BAYAR',
                 'kritis', true, 'akunId', i.pembayar_akun_id,
                 'ref', jsonb_build_object('jenis', 'invoice', 'id', i.id),
                 'parameter', jsonb_build_object('grupId', i.grup_id, 'invoiceId', i.id)),
               ${sekarang}, i.kedaluwarsa_pada, i.pembayar_akun_id, true
          FROM invoice i
         WHERE i.status = 'DITERBITKAN' AND i.sisa_bayar_rp > 0
           -- T-051: templat WA-05 memuat grup; pesanan individu menunggu templat WA sendiri.
           AND i.jenis_pesanan = 'GRUP'
           AND i.kedaluwarsa_pada > ${sekarang} AND i.kedaluwarsa_pada <= ${sampai}
           AND i.kedaluwarsa_pada - i.diterbitkan_pada >= ${minTtl}::interval
           AND NOT EXISTS (SELECT 1 FROM pembayaran b WHERE b.invoice_id = i.id AND b.status = 'LUNAS')
        ON CONFLICT (kunci_idempotensi) DO NOTHING`);
      return r.rowCount ?? 0;
    },
  };
}
