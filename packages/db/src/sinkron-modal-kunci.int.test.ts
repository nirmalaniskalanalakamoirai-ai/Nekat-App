// T-059 #1: sinkron modal Gudang (`simpanModal`) vs pembaca modal di dalam kunci (checkout / cut-off / G7,
// `bacaModalEfektifTerkunci`) terhadap PostgreSQL NYATA.
//
// Urutan kunci pembayaran.md §3.5: pembaca = `satuan_jual` FOR SHARE (urut id) → `modal_satuan_jual` FOR SHARE.
// Sebelum T-059 sinkron meng-upsert `modal_satuan_jual` per potongan 5.000 SKU tanpa mengunci `satuan_jual`, jadi
// urutan baris modal yang dikunci tidak global: potongan 1 memegang modal B, pembaca memegang modal A lalu
// menunggu B, potongan 2 menunggu A → 40P01. Kini sinkron mengunci semua `satuan_jual` target (urut id global,
// satu pernyataan) SEBELUM menyentuh modal, sehingga keduanya berserial di `satuan_jual`.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF.
import { keRupiah, type ModalSumber } from "@nekat/shared";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatFixturPesanan, type FixturPesanan } from "./repo/fixture-pesanan.test-util.js";
import { bacaModalEfektifTerkunci } from "./repo/modal-efektif.js";
import { buatRepoSinkronInventori } from "./repo/snapshot-inventori.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
/** > POTONGAN (5.000) agar sinkron melewati lebih dari satu potongan SKU. */
const JUMLAH_SKU = 5_002;
const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!URL_ADMIN)(
  "sinkron modal Gudang vs pembaca modal terkunci (PostgreSQL nyata)",
  () => {
    let f: FixturPesanan;
    /** SKU urut sesuai urutan `diminta` (= urutan potongan sinkron). */
    let skuUrut: string[] = [];
    /** satuan_jual per SKU. */
    const sjDariSku = new Map<string, string>();

    beforeAll(async () => {
      f = await buatFixturPesanan(URL_ADMIN ?? "", "sinkronmodal");
      const [p] = await f.q(
        `SELECT s.produk_id FROM satuan_jual sj JOIN sku s ON s.id = sj.sku_id WHERE sj.id = $1`,
        [f.id.sj],
      );
      await f.q(
        `INSERT INTO sku (produk_id, kode_sku, satuan_dasar)
       SELECT $1, 'SM-' || g, 'pcs' FROM generate_series(1, $2::int) g`,
        [p?.["produk_id"], JUMLAH_SKU],
      );
      await f.q(
        `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram)
       SELECT id, 'PCS_1', 1, 1000 FROM sku WHERE kode_sku LIKE 'SM-%'`,
      );
      const baris = await f.q(
        `SELECT s.id AS sku, sj.id AS sj FROM sku s JOIN satuan_jual sj ON sj.sku_id = s.id
        WHERE s.kode_sku LIKE 'SM-%' ORDER BY sj.id`,
      );
      for (const b of baris) sjDariSku.set(String(b["sku"]), String(b["sj"]));
      // Urutan diminta: satuan jual dengan id TERBESAR di potongan pertama, id TERKECIL di potongan terakhir,
      // sehingga sinkron lama mengunci modal "B" (id besar) sebelum modal "A" (id kecil) — kebalikan pembaca.
      skuUrut = baris.map((b) => String(b["sku"])).reverse();
      // Modal awal (Gudang) untuk semua satuan jual uji.
      await f.q(
        `INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, modal_gudang_rp, data_pada, disinkron_pada)
       SELECT sj.id, 5000, 'GUDANG', 5000, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z'
         FROM satuan_jual sj JOIN sku s ON s.id = sj.sku_id WHERE s.kode_sku LIKE 'SM-%'`,
      );
    }, 120_000);

    afterAll(async () => {
      await f.tutup();
    });

    const modalBaru = (rp: number, dataPada: string): ModalSumber[] =>
      skuUrut.map((skuId) => ({
        skuId,
        satuan: "PCS_1",
        modalPerSatuan: keRupiah(rp),
        dataPada,
      }));

    /** Tunggu sampai backend `pid` menunggu kunci; kembalikan potongan query yang sedang ditunggu. */
    async function tungguMenungguKunci(pid: number): Promise<string> {
      for (let i = 0; i < 500; i++) {
        const r = await f.q(`SELECT wait_event_type, query FROM pg_stat_activity WHERE pid = $1`, [
          pid,
        ]);
        if (r[0]?.["wait_event_type"] === "Lock") return String(r[0]["query"]);
        await tidur(10);
      }
      throw new Error("sinkron tidak pernah menunggu kunci");
    }

    async function pidSinkronBerikutnya(sebelum: Set<number>): Promise<number> {
      for (let i = 0; i < 500; i++) {
        const r = await f.q(
          `SELECT pid FROM pg_stat_activity
          WHERE datname = current_database() AND pid <> pg_backend_pid() AND wait_event_type = 'Lock'`,
        );
        const pid = r.map((x) => Number(x["pid"])).find((x) => !sebelum.has(x));
        if (pid !== undefined) return pid;
        await tidur(10);
      }
      throw new Error("backend sinkron yang menunggu tidak ditemukan");
    }

    it("pembaca memegang satuan_jual + modal A lalu meminta modal B saat sinkron berjalan → tanpa 40P01, sinkron menunggu di satuan_jual", async () => {
      const urutId = [...sjDariSku.values()].sort();
      const a = urutId[0] ?? "";
      const b = urutId[urutId.length - 1] ?? "";
      const pembaca: pg.PoolClient = await f.db.$client.connect();
      const pidPembaca = Number(
        (await pembaca.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]?.pid,
      );
      let selesai = false;
      try {
        await pembaca.query("BEGIN");
        // Posisi modal pembaca (§3.5): satuan_jual FOR SHARE urut id, lalu modal_satuan_jual A.
        await pembaca.query(
          `SELECT id FROM satuan_jual WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE`,
          [[a, b]],
        );
        await pembaca.query(`SELECT 1 FROM modal_satuan_jual WHERE satuan_jual_id = $1 FOR SHARE`, [
          a,
        ]);

        const repo = buatRepoSinkronInventori(f.db);
        const sinkron = repo
          .simpanModal(skuUrut, modalBaru(6_000, "2026-12-02T00:00:00Z"), new Date())
          .finally(() => {
            selesai = true;
          });
        sinkron.catch(() => undefined);
        const pidSinkron = await pidSinkronBerikutnya(new Set([pidPembaca]));
        const ditunggu = await tungguMenungguKunci(pidSinkron);
        // Sinkron tertahan di kunci satuan_jual (sebelum menyentuh modal mana pun).
        expect(ditunggu).toMatch(/FOR NO KEY UPDATE/);
        expect(selesai).toBe(false);
        // Belum ada modal yang ditulis sinkron selama menunggu.
        const ditulis = await f.q(
          `SELECT count(*)::int AS n FROM modal_satuan_jual WHERE modal_rp = 6000`,
        );
        expect(ditulis[0]?.["n"]).toBe(0);

        // Pembaca melanjutkan ke modal B: harus langsung dapat (sebelum T-059: menunggu sinkron → siklus).
        await pembaca.query("SET LOCAL lock_timeout = '3s'");
        await pembaca.query(`SELECT 1 FROM modal_satuan_jual WHERE satuan_jual_id = $1 FOR SHARE`, [
          b,
        ]);
        await pembaca.query("COMMIT");

        const r = await sinkron;
        expect(r.disimpan).toBe(JUMLAH_SKU);
        const n = await f.q(
          `SELECT count(*)::int AS n FROM modal_satuan_jual m JOIN satuan_jual sj ON sj.id = m.satuan_jual_id
           JOIN sku s ON s.id = sj.sku_id WHERE s.kode_sku LIKE 'SM-%' AND m.modal_rp = 6000`,
        );
        expect(n[0]?.["n"]).toBe(JUMLAH_SKU);
      } finally {
        await pembaca.query("ROLLBACK").catch(() => undefined);
        pembaca.release();
      }
    }, 60_000);

    it("pembaca produksi (bacaModalEfektifTerkunci) & sinkron serentak berulang → tanpa 40P01; pembaca melihat modal utuh", async () => {
      const urutId = [...sjDariSku.values()].sort();
      // Satuan jual di ujung urutan (potongan sinkron berbeda) + tengah.
      const target = [urutId[0], urutId[2_500], urutId[urutId.length - 1]].filter(
        (x): x is string => x !== undefined,
      );
      const repo = buatRepoSinkronInventori(f.db);
      const galat: unknown[] = [];
      const dilihat = new Set<number>();
      for (let putaran = 0; putaran < 3; putaran++) {
        const rp = 7_000 + putaran * 100;
        const dataPada = new Date(Date.UTC(2026, 11, 3 + putaran)).toISOString();
        const sinkron = repo.simpanModal(skuUrut, modalBaru(rp, dataPada), new Date());
        const pembaca = Array.from({ length: 4 }, () =>
          f.db.transaction(async (tx) => {
            const m = await bacaModalEfektifTerkunci(tx, [...target].reverse());
            // Satu transaksi pembaca tidak pernah melihat modal campuran (sebagian lama, sebagian baru).
            const nilai = new Set(target.map((id) => m.get(id)));
            expect(nilai.size).toBe(1);
            for (const v of nilai) if (v !== undefined) dilihat.add(v);
          }),
        );
        const hasil = await Promise.allSettled([sinkron, ...pembaca]);
        for (const h of hasil) if (h.status === "rejected") galat.push(h.reason);
      }
      expect(galat).toEqual([]);
      expect(dilihat.size).toBeGreaterThan(0);
      const akhir = await f.q(
        `SELECT DISTINCT modal_rp::int AS rp FROM modal_satuan_jual WHERE satuan_jual_id = ANY($1::uuid[])`,
        [target],
      );
      expect(akhir).toEqual([{ rp: 7_200 }]);
    }, 120_000);
  },
);
