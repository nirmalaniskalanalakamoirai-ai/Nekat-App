// T-055 (temuan audit T-054 "ganti timpaan"): pembaca modal efektif di dalam kunci (checkout, pesanan individu,
// cut-off, G7) wajib mengunci `satuan_jual` FOR SHARE sebelum membaca modal/timpaan, karena penulis (admin harga
// T-037, impor T-038) mencabut timpaan lama lalu menyisipkan timpaan baru di bawah `satuan_jual` FOR UPDATE.
// Tes ini mereproduksi balapan itu dengan dua koneksi nyata. Jalan bila DATABASE_URL_TEST diisi. ANGKA FIKTIF.
import { randomBytes } from "node:crypto";
import type { BarisBarangRencana } from "@nekat/domain";
import { sql } from "drizzle-orm";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatDb, jalankanMigrasi, tutupDb, type Db } from "./koneksi.js";
import { cekModalTerkiniBaris, RencanaBasi } from "./repo/checkout.js";
import { bacaModalEfektifTerkunci } from "./repo/modal-efektif.js";
import { jalankanSeed } from "./seed.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!URL_ADMIN)(
  "T-055 modal efektif terkunci: race ganti timpaan (PostgreSQL nyata)",
  () => {
    let db: Db;
    let url = "";
    const namaDb = `nekat_uji_modal_${randomBytes(4).toString("hex")}`;
    let admin = "";
    let produk = "";

    const satu = async (s: string, p: unknown[] = []) =>
      String((await db.$client.query<{ id: string }>(s, p)).rows[0]?.id);

    beforeAll(async () => {
      const a = new pg.Client({ connectionString: URL_ADMIN });
      await a.connect();
      await a.query(`CREATE DATABASE ${namaDb}`);
      await a.end();
      const u = new URL(URL_ADMIN ?? "");
      u.pathname = `/${namaDb}`;
      url = u.toString();
      db = buatDb(url);
      await jalankanMigrasi(db);
      await jalankanSeed(db);
      admin = await satu(
        `INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Uji', '+6280000005501') RETURNING id`,
      );
      produk = await satu(
        `INSERT INTO produk (kategori_id, nama, bebas_ppn) SELECT id, 'Produk Uji', true FROM kategori
        WHERE kode = 'gula' RETURNING id`,
      );
    }, 60_000);

    afterAll(async () => {
      await tutupDb(db);
      const a = new pg.Client({ connectionString: URL_ADMIN });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
      await a.end();
    });

    /** Satuan jual dengan modal satuan + satu timpaan aktif (fiktif). */
    const barang = async (modalSatuan: number, timpaan: number) => {
      const sku = await satu(
        `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
        [produk, `UJI-${randomBytes(3).toString("hex")}`],
      );
      const sj = await satu(
        `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_1', 1, 1000)
       RETURNING id`,
        [sku],
      );
      await db.$client.query(
        `INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, data_pada) VALUES ($1, $2, 'MANUAL', now())`,
        [sj, modalSatuan],
      );
      const t = await satu(
        `INSERT INTO modal_timpaan (satuan_jual_id, modal_rp, catatan, dibuat_oleh) VALUES ($1, $2, 'uji', $3)
       RETURNING id`,
        [sj, timpaan, admin],
      );
      return { sj, timpaan: t };
    };

    /**
     * Penulis seperti admin harga T-037 (`produk` → `satuan_jual` FOR UPDATE → cabut timpaan lama → sisip baru),
     * transaksi DIBIARKAN terbuka sampai `commit()` dipanggil.
     */
    const gantiTimpaan = async (b: { sj: string; timpaan: string }, baru: number) => {
      const c = new pg.Client({ connectionString: url });
      await c.connect();
      await c.query("BEGIN");
      await c.query(`SELECT id FROM produk WHERE id = $1 FOR UPDATE`, [produk]);
      await c.query(`SELECT id FROM satuan_jual WHERE id = $1 FOR UPDATE`, [b.sj]);
      await c.query(
        `UPDATE modal_timpaan SET dicabut_pada = now(), dicabut_oleh = $2 WHERE id = $1`,
        [b.timpaan, admin],
      );
      await c.query(
        `INSERT INTO modal_timpaan (satuan_jual_id, modal_rp, catatan, dibuat_oleh) VALUES ($1, $2, 'uji baru', $3)`,
        [b.sj, baru, admin],
      );
      return {
        commit: async () => {
          await c.query("COMMIT");
          await c.end();
        },
      };
    };

    /** Tunggu sampai ada sesi di database uji yang menunggu kunci baris (pembaca benar-benar terblokir). */
    const tungguAdaYangMenunggu = async () => {
      for (let i = 0; i < 250; i++) {
        const r = await db.$client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if ((r.rows[0]?.n ?? 0) > 0) return;
        await tidur(20);
      }
      throw new Error("tidak ada sesi yang menunggu kunci");
    };

    it("kontrol (bug lama): tanpa kunci satuan_jual, pembaca jatuh ke modal satuan yang basi", async () => {
      const b = await barang(500, 700);
      const w = await gantiTimpaan(b, 900);
      // Urutan kunci SEBELUM T-055: modal_satuan_jual lalu modal_timpaan FOR SHARE (tanpa satuan_jual).
      const baca = db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT modal_rp FROM modal_satuan_jual WHERE satuan_jual_id = ${b.sj} FOR SHARE`,
        );
        const t = await tx.execute<{ modal_rp: string }>(sql`
        SELECT modal_rp::text FROM modal_timpaan
         WHERE satuan_jual_id = ${b.sj} AND dicabut_pada IS NULL FOR SHARE`);
        return t.rows.map((r) => r.modal_rp);
      });
      await tungguAdaYangMenunggu();
      await w.commit();
      // Baris timpaan lama ditunggu lalu dibuang (kini dicabut); baris baru tidak ada di snapshot pernyataan →
      // tidak ada timpaan → modal efektif = modal satuan 500 (bukan 700 lama, bukan 900 baru).
      expect(await baca).toEqual([]);
    });

    it("pembaca menunggu penulis (satuan_jual FOR SHARE lebih dulu) → membaca timpaan BARU", async () => {
      const b = await barang(500, 700);
      const w = await gantiTimpaan(b, 900);
      const baca = db.transaction((tx) => bacaModalEfektifTerkunci(tx, [b.sj]));
      await tungguAdaYangMenunggu();
      await w.commit();
      expect((await baca).get(b.sj)).toBe(900);
    });

    it("pembaca lebih dulu → penulis menunggu sampai transaksi pembaca selesai (modal stabil di dalamnya)", async () => {
      const b = await barang(500, 700);
      let lepas: () => void = () => undefined;
      const tahan = new Promise<void>((r) => {
        lepas = r;
      });
      let dibaca: number | undefined;
      const pembaca = db.transaction(async (tx) => {
        dibaca = (await bacaModalEfektifTerkunci(tx, [b.sj])).get(b.sj);
        await tahan;
        // Masih di transaksi yang sama: modal efektif tidak berubah di bawah kaki pembaca.
        return (await bacaModalEfektifTerkunci(tx, [b.sj])).get(b.sj);
      });
      for (let i = 0; i < 250 && dibaca === undefined; i++) await tidur(10);
      const penulis = gantiTimpaan(b, 900);
      await tungguAdaYangMenunggu();
      lepas();
      expect(await pembaca).toBe(700);
      expect(dibaca).toBe(700);
      await (await penulis).commit();
      expect((await db.transaction((tx) => bacaModalEfektifTerkunci(tx, [b.sj]))).get(b.sj)).toBe(
        900,
      );
    });

    it("checkout `cekModalTerkiniBaris`: rencana bermodal lama yang kebetulan sama dengan modal satuan → RencanaBasi", async () => {
      // Timpaan lama 500 = modal satuan 500: dengan bug lama, pembaca jatuh ke modal satuan 500 = rencana →
      // tagihan terbit dengan modal 500 padahal modal efektif sudah 900.
      const b = await barang(500, 500);
      const w = await gantiTimpaan(b, 900);
      const rencana = [{ satuanJualId: b.sj, modalRp: 500 }] as unknown as BarisBarangRencana[];
      // Galat ditangkap sejak awal (ditolak saat penulis commit, sebelum `expect` menunggu).
      const cek = db
        .transaction((tx) => cekModalTerkiniBaris(tx, rencana))
        .then(
          () => null,
          (e: unknown) => e,
        );
      await tungguAdaYangMenunggu();
      await w.commit();
      expect(await cek).toBeInstanceOf(RencanaBasi);
    });

    it("banyak satuan: dikunci urut id, satuan tanpa modal tidak ada di hasil", async () => {
      const b1 = await barang(500, 700);
      const b2 = await barang(300, 400);
      const sj3 = await satu(
        `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram)
       SELECT sku_id, 'DUS', 10, 1000 FROM satuan_jual WHERE id = $1 RETURNING id`,
        [b1.sj],
      );
      const m = await db.transaction((tx) =>
        bacaModalEfektifTerkunci(tx, [b2.sj, sj3, b1.sj, b2.sj]),
      );
      expect(Object.fromEntries(m)).toEqual({ [b1.sj]: 700, [b2.sj]: 400 });
      expect(await db.transaction((tx) => bacaModalEfektifTerkunci(tx, []))).toEqual(new Map());
    });
  },
);
