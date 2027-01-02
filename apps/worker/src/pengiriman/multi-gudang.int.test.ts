// Tes integrasi T-080a (J-08 daftar antar per slot × gudang, picking per gudang, antar gagal MG-13) terhadap
// PostgreSQL NYATA: TC-MG-064, TC-MG-065, TC-MG-071, TC-MG-075 (regresi satu gudang). SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatPencatatAlert,
  buatRepoAdminPengiriman,
  buatRepoPengirimanWorker,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
  type RepoAdminPengiriman,
} from "@nekat/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "../../../../packages/db/src/repo/fixture-grup-admin.test-util.js";
import {
  grupTerkunciUji,
  terimaSemuaPicking,
} from "../../../../packages/db/src/repo/fixture-pengiriman.test-util.js";
import { jalankanDaftarAntar } from "./jobs.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 4) => randomBytes(n).toString("hex");

describe.skipIf(!URL_ADMIN)("T-080a daftar antar & picking per gudang (PostgreSQL nyata)", () => {
  let db: Db;
  let fx: FixtureGrupAdmin;
  let admin: RepoAdminPengiriman;
  let gA = "";
  let gB = "";
  let adminId = "";
  const namaDb = `nekat_uji_t080a_${hex()}`;
  const CUTOFF = new Date("2030-01-01T00:00:00Z");
  const q = (s: string, p: unknown[] = []) => fx.q(s, p);

  const mulaiSlot = async (slot: string) =>
    new Date(
      String(
        (
          await q(
            `SELECT ((tanggal + mulai) AT TIME ZONE 'Asia/Jakarta') AS m FROM slot_kirim WHERE id = $1`,
            [slot],
          )
        )[0]?.["m"],
      ),
    );
  const daftar = (slot: string) =>
    q(
      `SELECT d.versi, d.gudang_id, count(st.*)::int AS n FROM daftar_antar d
         LEFT JOIN daftar_antar_stop st ON st.daftar_antar_id = d.id
        WHERE d.slot_kirim_id = $1 GROUP BY d.id ORDER BY d.versi`,
      [slot],
    );
  const j08 = (sekarang: Date) =>
    jalankanDaftarAntar({
      repo: buatRepoPengirimanWorker(db),
      alert: buatPencatatAlert(db),
      sekarang: () => sekarang,
    });

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex(3) });
    admin = buatRepoAdminPengiriman(db);
    gA = fx.id["gudang"] ?? "";
    gB = String(
      (
        await q(
          `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Cabang B', 'CABANG') RETURNING id`,
          [`g-b-${hex(2)}`],
        )
      )[0]?.["id"],
    );
    await q(`UPDATE armada SET kapasitas_gram = 100000, aktif = true WHERE kode = 'PICKUP'`);
    adminId = String(
      (
        await q(
          `INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Uji', '+6281299990080') RETURNING id`,
        )
      )[0]?.["id"],
    );
  }, 60_000);

  afterAll(async () => {
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("TC-MG-064: slot berisi grup gudang A & B → dua daftar antar (versi 1 & 2, per gudang, tidak campur); ulang → tanpa versi baru", async () => {
    const slot = await fx.buatSlot();
    const a = await grupTerkunciUji(fx, slot, [{}, {}]);
    const b = await grupTerkunciUji(fx, slot, [{}], { gudangId: gB });
    expect(await terimaSemuaPicking(db)).toBe(2);
    expect(
      await q(`SELECT grup_id, gudang_id FROM paket WHERE slot_kirim_id = $1 ORDER BY grup_id`, [
        slot,
      ]),
    ).toEqual(
      [
        { grup_id: a.grupId, gudang_id: gA },
        { grup_id: a.grupId, gudang_id: gA },
        { grup_id: b.grupId, gudang_id: gB },
      ].sort((x, y) => x.grup_id.localeCompare(y.grup_id)),
    );
    await q(`UPDATE slot_kirim SET status = 'DITUTUP' WHERE id = $1`, [slot]);
    const mulai = await mulaiSlot(slot);
    expect((await j08(mulai)).dibuat).toBe(2);
    const d = await daftar(slot);
    expect(d.map((x) => x["versi"])).toEqual([1, 2]);
    expect(Object.fromEntries(d.map((x) => [String(x["gudang_id"]), x["n"]]))).toEqual({
      [gA]: 2,
      [gB]: 1,
    });
    // Idempoten: himpunan paket per (slot, gudang) sama → tanpa versi baru.
    expect((await j08(mulai)).dibuat).toBe(0);
    expect(await buatRepoPengirimanWorker(db).bangunDaftarAntar(slot, gA, mulai)).toBeNull();
    expect((await daftar(slot)).length).toBe(2);
    // Alert per (slot, gudang): satu per versi, data memuat kode gudang.
    const alert = await q(
      `SELECT data FROM log_audit WHERE jenis = 'ALERT_DAFTAR_ANTAR_SIAP' AND ref_id = $1`,
      [slot],
    );
    expect(alert.length).toBe(2);
    // Panel: slot 2 gudang → dua bagian; daftar picking per (gudang, SKU), tidak pernah dijumlah.
    const det = await admin.detailSlot(slot);
    expect(det?.gudang.map((g) => g.id).sort()).toEqual([gA, gB].sort());
    expect(det?.gudangDipilih).toBeNull();
    expect(det?.daftarAntar).toBeNull();
    expect(det?.slot.perGudang.map((p) => p.paketPerStatus["DIKEMAS"]).sort()).toEqual([1, 2]);
    expect(det?.slot.paketPerStatus["DIKEMAS"]).toBe(3);
    expect(new Set(det?.daftarPicking.map((x) => x.gudangId))).toEqual(new Set([gA, gB]));
    const bagianB = await admin.detailSlot(slot, { gudangId: gB });
    expect(bagianB?.gudangDipilih?.id).toBe(gB);
    expect(bagianB?.paket.map((p) => p.grupId)).toEqual([b.grupId]);
    expect(bagianB?.daftarAntar?.versi).toBe(
      bagianB?.slot.perGudang.find((p) => p.gudang.id === gB)?.versiDaftarAntar,
    );
    expect(bagianB?.daftarPicking.every((x) => x.gudangId === gB)).toBe(true);
    // TERBATAS B: hanya bagian B; gudang A tidak terlihat sama sekali.
    const terbatas = await admin.detailSlot(slot, { saringan: [gB] });
    expect(terbatas?.gudang.map((g) => g.id)).toEqual([gB]);
    expect(terbatas?.slot.paketPerStatus["DIKEMAS"]).toBe(1);
    expect(JSON.stringify(terbatas)).not.toContain(a.grupId);
    expect(await admin.detailSlot(slot, { saringan: [gB], gudangId: gA })).toBeNull();
    const h = await admin.daftarSlot({}, 1, 50, [gB]);
    expect(h.isi.find((s) => s.id === slot)?.perGudang.map((p) => p.gudang.id)).toEqual([gB]);
    // Unduhan per gudang tercatat bergudang.
    const log = { adminId, izinKode: "pengiriman.lihat", ipHmac: null, alasan: null };
    const u = await admin.unduhDaftarAntar(slot, gB, { kontak: false, format: "csv" }, log);
    expect(u.baris.length).toBe(1);
    const [catat] = await q(
      `SELECT sesudah FROM log_admin WHERE entitas_jenis = 'daftar_antar' AND entitas_id = $1`,
      [slot],
    );
    expect(catat?.["sesudah"]).toMatchObject({ gudangId: gB, versi: u.versi });
  });

  it("TC-MG-065: picking MENUNGGU di gudang A tidak menunda daftar antar gudang B di slot yang sama", async () => {
    const slot = await fx.buatSlot();
    const b = await grupTerkunciUji(fx, slot, [{}], { gudangId: gB });
    expect(await terimaSemuaPicking(db)).toBe(1);
    // Grup A baru mendapat picking (MENUNGGU) sesudah B diterima.
    await grupTerkunciUji(fx, slot, [{}, {}]);
    await q(`UPDATE slot_kirim SET status = 'DITUTUP' WHERE id = $1`, [slot]);
    const cal = await buatRepoPengirimanWorker(db).slotCalonDaftarAntar(50);
    expect(cal.filter((c) => c.slotId === slot)).toEqual([
      expect.objectContaining({ gudangId: gB, pickingMenunggu: 0 }),
    ]);
    // Jauh sebelum waktu siap picking: B tetap dibuat (A tidak punya paket, tidak ada calon A).
    const sebelum = new Date((await mulaiSlot(slot)).getTime() - 6 * 3_600_000);
    expect((await j08(sebelum)).dibuat).toBeGreaterThanOrEqual(1);
    const d = await daftar(slot);
    expect(d).toEqual([{ versi: 1, gudang_id: gB, n: 1 }]);
    expect(await q(`SELECT count(*)::int AS n FROM paket WHERE grup_id = $1`, [b.grupId])).toEqual([
      { n: 1 },
    ]);
  });

  it("TC-MG-071: antar gagal paket gudang lama (zona sudah pindah) → drop point pusat zona; paket.gudang_id tetap; tetap di daftar antar gudang lama", async () => {
    const slot = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slot, [{}], { antarRumah: [0] });
    await terimaSemuaPicking(db);
    await q(`UPDATE slot_kirim SET status = 'DITUTUP' WHERE id = $1`, [slot]);
    await j08(await mulaiSlot(slot));
    expect((await daftar(slot)).map((x) => x["gudang_id"])).toEqual([gA]);
    // Z-03 --paksa: zona & drop point pindah ke gudang B dalam satu transaksi (Z-02 deferrable).
    const k = await db.$client.connect();
    try {
      await k.query("BEGIN");
      await k.query(`UPDATE zona SET gudang_id = $1 WHERE id = $2`, [gB, fx.id["zona"]]);
      await k.query(`UPDATE drop_point SET gudang_id = $1 WHERE zona_id = $2`, [gB, fx.id["zona"]]);
      await k.query("COMMIT");
    } finally {
      k.release();
    }
    try {
      const [pk] = await q(
        `SELECT id, (extract(epoch from diubah_pada) * 1000000)::bigint::text AS versi FROM paket WHERE grup_id = $1`,
        [g.grupId],
      );
      const paketId = String(pk?.["id"]);
      const log = {
        adminId,
        izinKode: "pengiriman.ubah_status",
        ipHmac: null,
        alasan: "uji antar gagal",
      };
      // Admin TERBATAS gudang B (gudang zona sekarang) tidak bisa menyentuh paket gudang A.
      await expect(
        admin.ubahStatusPaket({
          slotId: slot,
          paketId,
          ke: "DIKIRIM",
          versiSebelum: String(pk?.["versi"]),
          log,
          saringanGudang: [gB],
        }),
      ).rejects.toMatchObject({ kode: "TIDAK_ADA" });
      await admin.ubahStatusPaket({
        slotId: slot,
        paketId,
        ke: "DIKIRIM",
        versiSebelum: String(pk?.["versi"]),
        log,
        saringanGudang: [gA],
      });
      const [pk2] = await q(
        `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS versi FROM paket WHERE id = $1`,
        [paketId],
      );
      await admin.ubahStatusPaket({
        slotId: slot,
        paketId,
        ke: "SIAP_DIAMBIL",
        versiSebelum: String(pk2?.["versi"]),
        log,
      });
      expect(
        await q(`SELECT status, antar_gagal, drop_point_id, gudang_id FROM paket WHERE id = $1`, [
          paketId,
        ]),
      ).toEqual([
        { status: "SIAP_DIAMBIL", antar_gagal: true, drop_point_id: fx.id["dp"], gudang_id: gA },
      ]);
      // Tetap di daftar antar gudang A (bukan gudang zona sekarang).
      const d = await admin.detailSlot(slot, { gudangId: gA });
      const stop = [
        ...(d?.daftarAntar?.tanpaArmada ?? []),
        ...(d?.daftarAntar?.unit.flatMap((u) => u.stop) ?? []),
      ];
      expect(stop.map((x) => x.paketId)).toContain(paketId);
      expect(await admin.detailSlot(slot, { gudangId: gB })).toBeNull();
    } finally {
      const k2 = await db.$client.connect();
      try {
        await k2.query("BEGIN");
        await k2.query(`UPDATE zona SET gudang_id = $1 WHERE id = $2`, [gA, fx.id["zona"]]);
        await k2.query(`UPDATE drop_point SET gudang_id = $1 WHERE zona_id = $2`, [
          gA,
          fx.id["zona"],
        ]);
        await k2.query("COMMIT");
      } finally {
        k2.release();
      }
    }
  });

  it("TC-MG-075 (regresi satu gudang): slot satu gudang → satu daftar antar, panel tanpa pemilih, unduhan tanpa gudangId", async () => {
    const slot = await fx.buatSlot();
    await grupTerkunciUji(fx, slot, [{}, {}]);
    await terimaSemuaPicking(db);
    await q(`UPDATE slot_kirim SET status = 'DITUTUP' WHERE id = $1`, [slot]);
    await j08(await mulaiSlot(slot));
    expect(await daftar(slot)).toEqual([{ versi: 1, gudang_id: gA, n: 2 }]);
    const det = await admin.detailSlot(slot);
    expect(det?.gudang.map((g) => g.id)).toEqual([gA]);
    expect(det?.gudangDipilih?.id).toBe(gA);
    expect(det?.daftarAntar?.versi).toBe(1);
    expect(det?.slot.versiDaftarAntar).toBe(1);
    expect(await admin.gudangSlot(slot)).toEqual([det?.gudangDipilih]);
  });
});
