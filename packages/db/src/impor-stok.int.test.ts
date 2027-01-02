// Tes integrasi T-079 (stok per gudang) terhadap PostgreSQL NYATA: impor CSV stok atomik & idempoten (TC-MG-031),
// paralel impor × aturStok tanpa deadlock (TC-MG-032), koreksi di bawah terikat (TC-MG-033). Jalan bila
// DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF.
import { randomBytes, randomUUID } from "node:crypto";
import {
  rencanakanImporStok,
  uraiBarisImporStok,
  bacaBerkasImporStok,
  type BarisImporStok,
} from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatDb, jalankanMigrasi, tutupDb, type Db } from "./koneksi.js";
import {
  buatRepoAdminKatalog,
  GalatRepoAdmin,
  GalatStokDiBawahTerikat,
  type KonteksLog,
} from "./repo/admin-katalog.js";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "./repo/fixture-grup-admin.test-util.js";
import { grupTerkunciUji, terimaSemuaPicking } from "./repo/fixture-pengiriman.test-util.js";
import { buatRepoImporStok, GalatImporStok, type RepoImporStok } from "./repo/impor-stok.js";
import { jalankanSeed } from "./seed.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 3) => randomBytes(n).toString("hex");

describe.skipIf(!URL_ADMIN)("T-079 stok per gudang (PostgreSQL nyata)", () => {
  let db: Db;
  const nama = `nekat_uji_stok_gudang_${hex(4)}`;
  let fx: FixtureGrupAdmin;
  let repo: RepoImporStok;
  let adminId = "";
  let gA = "";
  let gB = "";
  let kodeA = "";
  const kodeB = `gb-${hex()}`;

  const log = (): KonteksLog & { alasan: string } => ({
    adminId,
    izinKode: "stok.impor",
    ipHmac: null,
    alasan: "uji impor stok",
  });
  const urai = (csv: string): BarisImporStok[] => {
    const h = bacaBerkasImporStok(new TextEncoder().encode(csv));
    if (!h.ok) throw new Error(JSON.stringify(h.galat));
    return h.baris.map(uraiBarisImporStok);
  };
  const terapkan = (csv: string, o: { kunci?: string; konfirmasi?: boolean } = {}) => {
    const baris = urai(csv);
    const skuSumber = baris.flatMap((b) => (b.skuSumber ? [b.skuSumber] : []));
    return repo.terapkan({
      kunci: o.kunci ?? randomUUID(),
      hashBerkas: "a".repeat(64),
      namaBerkas: null,
      skuSumber,
      konfirmasiDiBawahTerikat: o.konfirmasi ?? false,
      rencanakan: (d) => rencanakanImporStok(baris, { ...d, cakupan: null }),
      log: log(),
    });
  };
  const stok = async (sku: string, g: string) =>
    (
      await fx.q(
        `SELECT tersedia::text AS t FROM stok_lokasi WHERE sku_id = $1 AND gudang_id = $2`,
        [sku, g],
      )
    )[0]?.["t"];
  const kodeSku = async (sku: string) =>
    String((await fx.q(`SELECT kode_sku FROM sku WHERE id = $1`, [sku]))[0]?.["kode_sku"]);

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${nama}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${nama}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    const awalan = hex();
    fx = await siapkanFixtureGrupAdmin(db, { cutOff: new Date("2030-01-01T00:00:00Z"), awalan });
    gA = fx.id["gudang"] ?? "";
    kodeA = `g-${awalan}`;
    gB = String(
      (
        await fx.q(
          `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Gudang B', 'CABANG') RETURNING id`,
          [kodeB],
        )
      )[0]?.["id"],
    );
    adminId = String(
      (
        await fx.q(
          "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Stok', '+6281300007901') RETURNING id",
        )
      )[0]?.["id"],
    );
    repo = buatRepoImporStok(db);
  }, 60_000);

  afterAll(async () => {
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${nama} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("TC-MG-031: pindah A → B (dua baris) atomik + log per baris; ulang kunci → diulang; baris galat → tidak ada yang diterapkan", async () => {
    const g = await fx.buatGrup(await fx.buatSlot(), [{ qty: 1 }]);
    const k = await kodeSku(g.sku);
    const kunci = randomUUID();
    const csv = `sku_sumber,kode_gudang,tersedia,tersedia_sebelum\n${k},${kodeA},999990,1000000\n${k},${kodeB},10,\n`;
    const h = await terapkan(csv, { kunci });
    expect(h.diulang).toBe(false);
    expect(await stok(g.sku, gA)).toBe("999990");
    expect(await stok(g.sku, gB)).toBe("10");
    if (h.diulang) throw new Error("tak terduga");
    expect(h.ringkasan.ringkas).toMatchObject({ baru: 1, ubah: 1, galat: 0 });
    expect(h.ringkasan.perGudang.map((x) => x.kode).sort()).toEqual([kodeA, kodeB].sort());
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_admin WHERE entitas_jenis = 'stok_lokasi' AND entitas_id LIKE $1`,
        [`${g.sku}:%`],
      ),
    ).toBe(2);
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'IMPOR_STOK' AND ref_id = $1`,
        [h.id],
      ),
    ).toBe(1);
    // Ulang kunci (berkas & admin sama) → hasil tersimpan, tanpa efek.
    const ulang = await terapkan(csv, { kunci });
    expect(ulang.diulang).toBe(true);
    expect(
      await fx.angka(`SELECT count(*)::int AS v FROM impor_stok WHERE kunci = $1`, [kunci]),
    ).toBe(1);
    // Satu baris galat (gudang tak dikenal) → seluruh berkas ditolak, baris sah tidak ditulis.
    await expect(
      terapkan(`sku_sumber,kode_gudang,tersedia\n${k},${kodeB},55\n${k},g-tak-ada,1\n`),
    ).rejects.toMatchObject({ kode: "ADA_BARIS_GALAT" });
    expect(await stok(g.sku, gB)).toBe("10");
    // impor_stok append-only.
    await expect(fx.q(`DELETE FROM impor_stok WHERE id = $1`, [h.id])).rejects.toThrow();
  }, 60_000);

  it("TC-MG-033: di bawah terikat — aturStok tanpa konfirmasi 409 (terikat), dengan konfirmasi tersimpan + log; impor sama; tanpa ledger/invoice", async () => {
    const g = await fx.buatGrup(await fx.buatSlot(), [{ qty: 3 }, { qty: 2 }]);
    const k = await kodeSku(g.sku);
    const katalog = buatRepoAdminKatalog(db);
    const jejakUang = async () =>
      JSON.stringify(
        await fx.q(
          `SELECT (SELECT count(*) FROM ledger_saldo) AS l,
                  (SELECT json_agg(json_build_object('s', status, 't', total_rp) ORDER BY id) FROM invoice) AS i,
                  (SELECT json_agg(status ORDER BY id) FROM reservasi_stok WHERE sku_id = $1) AS r`,
          [g.sku],
        ),
      );
    const uang = await jejakUang();
    const daftar = await katalog.daftarStok({ gudangId: gA, cari: k, halaman: 1, perHalaman: 10 });
    expect(daftar?.isi[0]).toMatchObject({ tersedia: 1000000, terikat: 5, bebas: 999995 });
    expect(
      await katalog.daftarStok({ gudangId: randomUUID(), halaman: 1, perHalaman: 10 }),
    ).toBeNull();
    const konteks = { adminId, izinKode: "stok.ubah", ipHmac: null, alasan: "opname" };
    const e = await katalog.aturStok(g.sku, gA, 4, 1000000, konteks).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GalatStokDiBawahTerikat);
    expect((e as GalatStokDiBawahTerikat).terikat).toBe(5);
    expect(await stok(g.sku, gA)).toBe("1000000");
    await katalog.aturStok(g.sku, gA, 4, 1000000, konteks, { konfirmasiDiBawahTerikat: true });
    expect(await stok(g.sku, gA)).toBe("4");
    const [audit] = await fx.q(
      `SELECT data FROM log_audit WHERE jenis = 'STOK_DI_BAWAH_TERIKAT' AND ref_id = $1`,
      [`${g.sku}:${gA}`],
    );
    expect(audit?.["data"]).toMatchObject({ sumber: "PANEL", tersedia: 4, terikat: 5 });
    // Impor: di bawah terikat tanpa konfirmasi → ditolak; dengan konfirmasi → diterapkan + log.
    const csv = `sku_sumber,kode_gudang,tersedia\n${k},${kodeA},3\n`;
    await expect(terapkan(csv)).rejects.toMatchObject({ kode: "STOK_DI_BAWAH_TERIKAT" });
    expect(await stok(g.sku, gA)).toBe("4");
    await terapkan(csv, { konfirmasi: true });
    expect(await stok(g.sku, gA)).toBe("3");
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'STOK_DI_BAWAH_TERIKAT' AND ref_id = $1`,
        [`${g.sku}:${gA}`],
      ),
    ).toBe(2);
    expect(await jejakUang()).toBe(uang);
    // Kunci optimistik tetap berlaku.
    await expect(katalog.aturStok(g.sku, gA, 9, 1000000, konteks)).rejects.toBeInstanceOf(
      GalatRepoAdmin,
    );
  }, 60_000);

  it("TC-MG-032: dua impor + aturStok bersilangan ×8 (dua gudang × dua SKU) → tanpa deadlock", async () => {
    const g1 = await fx.buatGrup(await fx.buatSlot(), [{ qty: 1 }]);
    const g2 = await fx.buatGrup(await fx.buatSlot(), [{ qty: 1 }]);
    const [k1, k2] = [await kodeSku(g1.sku), await kodeSku(g2.sku)];
    const katalog = buatRepoAdminKatalog(db);
    const konteks = { adminId, izinKode: "stok.ubah", ipHmac: null, alasan: "uji paralel" };
    const galat: unknown[] = [];
    for (let putaran = 0; putaran < 8; putaran++) {
      const n = 100 + putaran;
      const tugas = [
        terapkan(
          `sku_sumber,kode_gudang,tersedia\n${k2},${kodeB},${String(n)}\n${k1},${kodeA},${String(n)}\n`,
        ),
        terapkan(
          `sku_sumber,kode_gudang,tersedia\n${k1},${kodeB},${String(n + 1)}\n${k2},${kodeA},${String(n + 1)}\n`,
        ),
        (async () => {
          const s = await stok(g2.sku, gA);
          return katalog.aturStok(g2.sku, gA, n + 2, s === undefined ? null : Number(s), konteks);
        })(),
        (async () => {
          const s = await stok(g1.sku, gB);
          return katalog.aturStok(g1.sku, gB, n + 3, s === undefined ? null : Number(s), konteks);
        })(),
      ];
      for (const r of await Promise.allSettled(tugas)) {
        if (r.status === "rejected") galat.push(r.reason);
      }
    }
    // Yang boleh gagal: kunci optimistik (KONFLIK) & rencana berubah (tanda/konteks). Tidak pernah 40P01.
    for (const e of galat) {
      expect((e as { code?: string }).code).not.toBe("40P01");
      const ok =
        (e instanceof GalatRepoAdmin && e.kode === "KONFLIK") ||
        (e instanceof GalatImporStok && e.kode === "TIDAK_ADA_PERUBAHAN");
      expect(ok, String(e)).toBe(true);
    }
    expect(galat.length).toBeLessThan(32);
  }, 120_000);

  it("carry-over T-079: rencana kedua di luar baris yang dikunci → PRATINJAU_BERUBAH, tidak ada yang ditulis", async () => {
    const g = await fx.buatGrup(await fx.buatSlot(), [{ qty: 1 }]);
    const k = await kodeSku(g.sku);
    const satu = urai(`sku_sumber,kode_gudang,tersedia\n${k},${kodeA},777\n`);
    const dua = urai(`sku_sumber,kode_gudang,tersedia\n${k},${kodeA},777\n${k},${kodeB},778\n`);
    let panggilan = 0;
    const sebelumA = await stok(g.sku, gA);
    await expect(
      repo.terapkan({
        kunci: randomUUID(),
        hashBerkas: "b".repeat(64),
        namaBerkas: null,
        skuSumber: [k],
        konfirmasiDiBawahTerikat: true,
        // Pembacaan pertama (penentu kunci) hanya 1 baris; pembacaan kedua (keputusan) 2 baris.
        rencanakan: (d) =>
          rencanakanImporStok(panggilan++ === 0 ? satu : dua, { ...d, cakupan: null }),
        log: log(),
      }),
    ).rejects.toMatchObject({ kode: "PRATINJAU_BERUBAH" });
    expect(await stok(g.sku, gA)).toBe(sebelumA);
    expect(await stok(g.sku, gB)).toBeUndefined();
  });

  it("carry-over T-079: impor stok × picking lokal (INSERT paket + stok keluar) × pola kunci checkout bersilangan ×8 → tanpa deadlock, stok tidak negatif", async () => {
    const galat: unknown[] = [];
    for (let putaran = 0; putaran < 8; putaran++) {
      const slot = await fx.buatSlot();
      const g = await grupTerkunciUji(fx, slot, [{ qty: 2 }, { qty: 1 }]);
      const k = await kodeSku(g.sku);
      await fx.q(
        `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 50, now(), now())
         ON CONFLICT DO NOTHING`,
        [g.sku, gB],
      );
      const n = 500 + putaran;
      const tugas = [
        // Impor: sku FOR NO KEY UPDATE → stok_lokasi (gA, gB) FOR UPDATE.
        terapkan(
          `sku_sumber,kode_gudang,tersedia\n${k},${kodeB},${String(n)}\n${k},${kodeA},${String(n)}\n`,
          { konfirmasi: true },
        ),
        // Picking diterima (mode lokal): grup FOR UPDATE → stok_lokasi gA FOR UPDATE → paket → stok keluar.
        terimaSemuaPicking(db),
        // Pola kunci checkout (tanpa kunci sku): stok_lokasi FOR UPDATE urut (gudang_id, sku_id).
        (async () => {
          const kl = await db.$client.connect();
          try {
            await kl.query("BEGIN");
            await kl.query("SET LOCAL lock_timeout = '20s'");
            await kl.query(
              `SELECT tersedia FROM stok_lokasi WHERE sku_id = $1 ORDER BY gudang_id, sku_id FOR UPDATE`,
              [g.sku],
            );
            await kl.query(`UPDATE stok_lokasi SET diubah_pada = now() WHERE sku_id = $1`, [g.sku]);
            await kl.query("COMMIT");
          } catch (e) {
            await kl.query("ROLLBACK");
            throw e;
          } finally {
            kl.release();
          }
        })(),
      ];
      for (const r of await Promise.allSettled(tugas)) {
        if (r.status === "rejected") galat.push(r.reason);
      }
      expect(
        await fx.q(`SELECT count(*)::int AS n FROM paket WHERE grup_id = $1`, [g.grupId]),
      ).toEqual([{ n: 2 }]);
    }
    for (const e of galat) expect((e as { code?: string }).code, String(e)).not.toBe("40P01");
    expect(galat).toEqual([]);
    expect(await fx.angka(`SELECT count(*)::int AS v FROM stok_lokasi WHERE tersedia < 0`)).toBe(0);
  }, 120_000);
});
