// Tes integrasi ganti peran admin lewat CLI (T-072 AG-01) terhadap PostgreSQL NYATA: peran diganti seluruhnya,
// owner terakhir tidak bisa dilepas, operator (--oleh / user OS) tercatat di log_audit. SEMUA DATA FIKTIF.
// T-078b (TC-MG-017): peran operasional_gudang eksklusif (trigger INSERT & UPDATE + advisory `admin-peran`,
// dua transaksi paralel → tepat satu lolos), admin_gudang hanya untuk operasional_gudang, CLI wajib --gudang,
// ganti cakupan tercatat; sesi memuat cakupan; pra-cek melaporkan admin tanpa cakupan / gabung peran.
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { periksaMultiGudang } from "./periksa-multi-gudang.js";
import { buatRepoAuthAdmin, gantiPeranAdmin } from "./repo/admin-auth.js";
import { buatFixturPesanan, type FixturPesanan } from "./repo/fixture-pesanan.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("ganti peran admin T-072 (PostgreSQL nyata)", () => {
  let f: FixturPesanan;
  let owner = "";
  let staf = "";
  const peran = async (id: string) =>
    (await f.q(`SELECT peran_kode FROM admin_peran WHERE admin_id = $1 ORDER BY 1`, [id])).map(
      (r) => r["peran_kode"],
    );

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "peran");
    owner = await f.satu(
      "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Owner Uji', '+6281300007201') RETURNING id",
    );
    staf = await f.satu(
      "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Staf Uji', '+6281300007202') RETURNING id",
    );
    await f.q(
      `INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'owner'), ($2, 'admin')`,
      [owner, staf],
    );
  }, 60_000);

  afterAll(async () => {
    await f.tutup();
  });

  it("ganti peran + operator tercatat; owner terakhir tidak bisa dilepas; operator & peran wajib", async () => {
    const h = await gantiPeranAdmin(f.db, {
      adminId: staf,
      peran: ["cs", "operasional_senior", "cs"],
      oleh: "os:operator",
    });
    expect(h).toEqual({ sebelum: ["admin"], sesudah: ["cs", "operasional_senior"], gudang: [] });
    expect(await peran(staf)).toEqual(["cs", "operasional_senior"]);
    const [a] = await f.q(
      `SELECT data FROM log_audit WHERE jenis = 'ADMIN_PERAN_DIUBAH_CLI' AND ref_id = $1`,
      [staf],
    );
    expect(a?.["data"]).toEqual({
      sebelum: ["admin"],
      sesudah: ["cs", "operasional_senior"],
      oleh: "os:operator",
    });
    await expect(
      gantiPeranAdmin(f.db, { adminId: owner, peran: ["admin"], oleh: "Budi" }),
    ).rejects.toThrow(/Owner terakhir/);
    expect(await peran(owner)).toEqual(["owner"]);
    await expect(gantiPeranAdmin(f.db, { adminId: staf, peran: [], oleh: "x" })).rejects.toThrow(
      /Peran wajib/,
    );
    await expect(
      gantiPeranAdmin(f.db, { adminId: staf, peran: ["cs"], oleh: "  " }),
    ).rejects.toThrow(/operator/);
    await expect(
      gantiPeranAdmin(f.db, { adminId: staf, peran: ["tidak_ada"], oleh: "x" }),
    ).rejects.toThrow();
  });

  describe("T-078b operasional_gudang (TC-MG-017)", () => {
    let gudangLain = "";
    let ops = "";
    const cakupan = async (id: string) =>
      (
        await f.q(
          `SELECT g.kode_konfig FROM admin_gudang ag JOIN gudang g ON g.id = ag.gudang_id
            WHERE ag.admin_id = $1 ORDER BY 1`,
          [id],
        )
      ).map((r) => r["kode_konfig"]);
    const kodeGudang = async (id: string) =>
      String((await f.q(`SELECT kode_konfig FROM gudang WHERE id = $1`, [id]))[0]?.["kode_konfig"]);

    beforeAll(async () => {
      gudangLain = await f.satu(
        `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-peran-2', 'Gudang Peran 2', 'CABANG') RETURNING id`,
      );
      ops = await f.satu(
        "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Ops Uji', '+6281300007203') RETURNING id",
      );
    });

    it("eksklusif: gabungan peran ditolak lewat INSERT, UPDATE, dan gantiPeranAdmin", async () => {
      await f.q(
        `INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'operasional_gudang')`,
        [ops],
      );
      await expect(
        f.q(`INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'cs')`, [ops]),
      ).rejects.toMatchObject({ code: "23514" });
      // Satu perintah dua baris juga ditolak (AFTER ROW melihat baris lain dari perintah yang sama).
      const ops2 = await f.satu(
        "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Ops Dua', '+6281300007204') RETURNING id",
      );
      await expect(
        f.q(
          `INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'cs'), ($1, 'operasional_gudang')`,
          [ops2],
        ),
      ).rejects.toMatchObject({ code: "23514" });
      // UPDATE peran lain menjadi operasional_gudang pada admin yang punya dua peran → ditolak.
      await f.q(`INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'cs'), ($1, 'admin')`, [
        ops2,
      ]);
      await expect(
        f.q(
          `UPDATE admin_peran SET peran_kode = 'operasional_gudang' WHERE admin_id = $1 AND peran_kode = 'cs'`,
          [ops2],
        ),
      ).rejects.toMatchObject({ code: "23514" });
      // UPDATE admin_id (pindah baris ke admin operasional) → ditolak.
      await expect(
        f.q(`UPDATE admin_peran SET admin_id = $1 WHERE admin_id = $2 AND peran_kode = 'cs'`, [
          ops,
          ops2,
        ]),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        gantiPeranAdmin(f.db, {
          adminId: ops2,
          peran: ["operasional_gudang", "cs"],
          oleh: "x",
          gudang: [await kodeGudang(f.id.gudang)],
        }),
      ).rejects.toMatchObject({ kode: "PERAN_EKSKLUSIF" });
      await f.q(`DELETE FROM admin_peran WHERE admin_id = $1`, [ops]);
    });

    it("dua transaksi paralel (tambah admin vs tambah operasional_gudang) → tepat satu lolos", async () => {
      const target = await f.satu(
        "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Ops Paralel', '+6281300007205') RETURNING id",
      );
      const url = new URL(process.env["DATABASE_URL_TEST"] ?? "");
      const namaDb = String((await f.q(`SELECT current_database() AS id`))[0]?.["id"]);
      url.pathname = `/${namaDb}`;
      const k1 = new pg.Client({ connectionString: url.toString() });
      const k2 = new pg.Client({ connectionString: url.toString() });
      await k1.connect();
      await k2.connect();
      try {
        await k1.query("BEGIN");
        await k2.query("BEGIN");
        await k1.query(`INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'admin')`, [
          target,
        ]);
        // k2 menunggu advisory `admin-peran` yang dipegang trigger k1.
        const p2 = k2
          .query(
            `INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'operasional_gudang')`,
            [target],
          )
          .then(
            () => "lolos",
            (e: unknown) => `gagal:${String((e as { code?: string }).code)}`,
          );
        const balapan = await Promise.race([
          p2,
          new Promise((r) => {
            setTimeout(() => {
              r("menunggu");
            }, 300);
          }),
        ]);
        expect(balapan).toBe("menunggu");
        await k1.query("COMMIT");
        expect(await p2).toBe("gagal:23514");
        await k2.query("ROLLBACK");
      } finally {
        await k1.end();
        await k2.end();
      }
      expect(await peran(target)).toEqual(["admin"]);
    });

    it("admin_gudang hanya untuk operasional_gudang; CLI wajib --gudang (ditolak untuk peran lain); gudang wajib ada", async () => {
      // staf sekarang cs + operasional_senior (tes sebelumnya).
      await expect(
        f.q(`INSERT INTO admin_gudang (admin_id, gudang_id, dibuat_oleh) VALUES ($1, $2, 'x')`, [
          staf,
          f.id.gudang,
        ]),
      ).rejects.toMatchObject({ code: "23514" });
      await expect(
        gantiPeranAdmin(f.db, { adminId: ops, peran: ["operasional_gudang"], oleh: "x" }),
      ).rejects.toMatchObject({ kode: "GUDANG_WAJIB" });
      await expect(
        gantiPeranAdmin(f.db, {
          adminId: ops,
          peran: ["operasional_gudang"],
          oleh: "x",
          gudang: [" ", ""],
        }),
      ).rejects.toMatchObject({ kode: "GUDANG_WAJIB" });
      await expect(
        gantiPeranAdmin(f.db, { adminId: ops, peran: ["cs"], oleh: "x", gudang: ["g-peran-2"] }),
      ).rejects.toMatchObject({ kode: "GUDANG_DITOLAK" });
      await expect(
        gantiPeranAdmin(f.db, {
          adminId: ops,
          peran: ["operasional_gudang"],
          oleh: "x",
          gudang: ["g-peran-2", "g-tidak-ada"],
        }),
      ).rejects.toMatchObject({ kode: "GUDANG_TIDAK_ADA", message: /g-tidak-ada/ });
      expect(await peran(ops)).toEqual([]);
      expect(await cakupan(ops)).toEqual([]);
    });

    it("tugaskan, ganti cakupan seluruhnya, lepas peran → admin_gudang terhapus; setiap perubahan cakupan tercatat; sesi memuat cakupan", async () => {
      const kodeA = await kodeGudang(f.id.gudang);
      const h1 = await gantiPeranAdmin(f.db, {
        adminId: ops,
        peran: ["operasional_gudang"],
        oleh: "os:operator",
        gudang: [kodeA, " g-peran-2", kodeA],
      });
      expect(h1.gudang).toEqual([kodeA, "g-peran-2"].sort());
      expect(await cakupan(ops)).toEqual([kodeA, "g-peran-2"].sort());

      // Sesi (repo auth) memuat cakupan TERBATAS urut kode.
      const repo = buatRepoAuthAdmin(f.db);
      const idHash = Buffer.alloc(32, 3);
      await f.q(
        `UPDATE admin SET totp_aktif_pada = now(), totp_rahasia_enc = '\\x00', totp_kunci_versi = 1 WHERE id = $1`,
        [ops],
      );
      await repo.buatSesi({
        idHash,
        adminId: ops,
        faktorKeduaPada: new Date(),
        kedaluwarsaPada: new Date(Date.now() + 3_600_000),
        sekarang: new Date(),
      });
      const s1 = await repo.cariSesi(idHash, new Date(), 30);
      expect(s1?.cakupan).toEqual({
        jenis: "TERBATAS",
        gudang: [
          { id: f.id.gudang, kode: kodeA, nama: expect.any(String) as unknown },
          { id: gudangLain, kode: "g-peran-2", nama: "Gudang Peran 2" },
        ].sort((a, b) => (a.kode < b.kode ? -1 : 1)),
      });
      expect(s1?.izin).toEqual(
        [
          "pengiriman.lihat",
          "pengiriman.serah_kode",
          "pengiriman.ubah_status",
          "pengiriman.unduh_kontak",
          "pii.lihat",
          "stok.impor",
          "stok.ubah",
        ].sort(),
      );

      // Ganti cakupan seluruhnya (hanya g-peran-2).
      await gantiPeranAdmin(f.db, {
        adminId: ops,
        peran: ["operasional_gudang"],
        oleh: "Budi",
        gudang: ["g-peran-2"],
      });
      expect(await cakupan(ops)).toEqual(["g-peran-2"]);
      // Pencabutan langsung berlaku pada sesi yang sama.
      expect((await repo.cariSesi(idHash, new Date(), 30))?.cakupan).toMatchObject({
        jenis: "TERBATAS",
        gudang: [{ kode: "g-peran-2" }],
      });
      // Cakupan sama → tanpa log cakupan baru.
      await gantiPeranAdmin(f.db, {
        adminId: ops,
        peran: ["operasional_gudang"],
        oleh: "Budi",
        gudang: ["g-peran-2"],
      });
      // Lepas peran → admin_gudang terhapus, sesi SEMUA.
      await gantiPeranAdmin(f.db, { adminId: ops, peran: ["cs"], oleh: "Budi" });
      expect(await cakupan(ops)).toEqual([]);
      expect((await repo.cariSesi(idHash, new Date(), 30))?.cakupan).toEqual({ jenis: "SEMUA" });

      const log = await f.q(
        `SELECT data FROM log_audit WHERE jenis = 'ADMIN_CAKUPAN_GUDANG' AND ref_id = $1 ORDER BY id`,
        [ops],
      );
      expect(log.map((r) => r["data"])).toEqual([
        { sebelum: [], sesudah: [kodeA, "g-peran-2"].sort(), oleh: "os:operator" },
        { sebelum: [kodeA, "g-peran-2"].sort(), sesudah: ["g-peran-2"], oleh: "Budi" },
        { sebelum: ["g-peran-2"], sesudah: [], oleh: "Budi" },
      ]);
      // Tanpa PII di log cakupan.
      expect(JSON.stringify(log)).not.toMatch(/\+62|Ops Uji/);
    });

    it("alert ADMIN_TANPA_CAKUPAN sekali per hari WIB per admin", async () => {
      const repo = buatRepoAuthAdmin(f.db);
      const t = new Date("2026-12-29T03:00:00Z");
      expect(await repo.catatAlertTanpaCakupan(ops, t)).toBe(true);
      expect(await repo.catatAlertTanpaCakupan(ops, new Date(t.getTime() + 3_600_000))).toBe(false);
      expect(await repo.catatAlertTanpaCakupan(ops, new Date("2026-12-30T03:00:00Z"))).toBe(true);
      expect(await repo.catatAlertTanpaCakupan(staf, t)).toBe(true);
      const n = await f.q(
        `SELECT count(*)::int AS id FROM log_audit WHERE jenis = 'ALERT_ADMIN_TANPA_CAKUPAN'`,
      );
      expect(n[0]?.["id"]).toBe(3);
    });

    it("audit O1: perubahan admin_peran / admin_gudang di REPEATABLE READ atau SERIALIZABLE ditolak (gagal tertutup)", async () => {
      const target = await f.satu(
        "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Ops Iso', '+6281300007207') RETURNING id",
      );
      for (const iso of ["REPEATABLE READ", "SERIALIZABLE"]) {
        const k = await f.db.$client.connect();
        try {
          await k.query(`BEGIN ISOLATION LEVEL ${iso}`);
          await expect(
            k.query(`INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'cs')`, [target]),
          ).rejects.toMatchObject({ code: "23514", message: /READ COMMITTED/ });
          await k.query("ROLLBACK");
          await k.query(`BEGIN ISOLATION LEVEL ${iso}`);
          await expect(
            k.query(
              `INSERT INTO admin_gudang (admin_id, gudang_id, dibuat_oleh) VALUES ($1, $2, 'x')`,
              [target, f.id.gudang],
            ),
          ).rejects.toMatchObject({ code: "23514", message: /READ COMMITTED/ });
          await k.query("ROLLBACK");
        } finally {
          k.release();
        }
      }
      expect(await peran(target)).toEqual([]);
      // READ COMMITTED (bawaan) tetap jalan.
      await f.q(`INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'cs')`, [target]);
      expect(await peran(target)).toEqual(["cs"]);
    });

    it("audit O2: DELETE/UPDATE langsung baris operasional_gudang → admin_gudang ikut terhapus di transaksi yang sama", async () => {
      const kodeA = await kodeGudang(f.id.gudang);
      await gantiPeranAdmin(f.db, {
        adminId: ops,
        peran: ["operasional_gudang"],
        oleh: "uji",
        gudang: [kodeA],
      });
      expect(await cakupan(ops)).toEqual([kodeA]);
      await f.q(`DELETE FROM admin_peran WHERE admin_id = $1`, [ops]);
      expect(await cakupan(ops)).toEqual([]);
      // UPDATE peran operasional_gudang → peran lain juga melepas cakupan.
      await gantiPeranAdmin(f.db, {
        adminId: ops,
        peran: ["operasional_gudang"],
        oleh: "uji",
        gudang: [kodeA],
      });
      await f.q(`UPDATE admin_peran SET peran_kode = 'cs' WHERE admin_id = $1`, [ops]);
      expect(await cakupan(ops)).toEqual([]);
      // Rollback → cakupan kembali utuh (dalam transaksi yang sama).
      await gantiPeranAdmin(f.db, {
        adminId: ops,
        peran: ["operasional_gudang"],
        oleh: "uji",
        gudang: [kodeA],
      });
      const k = await f.db.$client.connect();
      try {
        await k.query("BEGIN");
        await k.query(`DELETE FROM admin_peran WHERE admin_id = $1`, [ops]);
        await k.query("ROLLBACK");
      } finally {
        k.release();
      }
      expect(await cakupan(ops)).toEqual([kodeA]);
      expect(
        (await periksaMultiGudang(f.db)).temuan.find(
          (t) => t.aturan === "ADMIN_OPERASIONAL_GUDANG_TANPA_CAKUPAN",
        )?.jumlah,
      ).toBe(0);
    });

    it("review: UPDATE admin_gudang SET admin_id = admin non-operasional → ditolak", async () => {
      // ops masih operasional_gudang bercakupan gudang A (tes sebelumnya); staf = cs + operasional_senior.
      await expect(
        f.q(`UPDATE admin_gudang SET admin_id = $1 WHERE admin_id = $2`, [staf, ops]),
      ).rejects.toMatchObject({ code: "23514" });
      expect(await cakupan(staf)).toEqual([]);
      expect((await cakupan(ops)).length).toBe(1);
    });

    it("audit O3: gudang nonaktif tidak bisa ditugaskan; cakupan sesi menyaring gudang nonaktif", async () => {
      const mati = await f.satu(
        `INSERT INTO gudang (kode_konfig, nama, jenis, aktif) VALUES ('g-peran-mati', 'Gudang Mati', 'CABANG', false) RETURNING id`,
      );
      await expect(
        gantiPeranAdmin(f.db, {
          adminId: ops,
          peran: ["operasional_gudang"],
          oleh: "uji",
          gudang: ["g-peran-mati", "g-peran-2"],
        }),
      ).rejects.toMatchObject({ kode: "GUDANG_NONAKTIF", message: /g-peran-mati/ });
      await gantiPeranAdmin(f.db, {
        adminId: ops,
        peran: ["operasional_gudang"],
        oleh: "uji",
        gudang: ["g-peran-2"],
      });
      const repo = buatRepoAuthAdmin(f.db);
      const idHash = Buffer.alloc(32, 7);
      await repo.buatSesi({
        idHash,
        adminId: ops,
        faktorKeduaPada: new Date(),
        kedaluwarsaPada: new Date(Date.now() + 3_600_000),
        sekarang: new Date(),
      });
      expect((await repo.cariSesi(idHash, new Date(), 30))?.cakupan).toMatchObject({
        jenis: "TERBATAS",
        gudang: [{ kode: "g-peran-2" }],
      });
      // Gudang cakupan dinonaktifkan (sinkron --paksa) → cakupan efektif kosong (gagal tertutup).
      await f.q(`UPDATE gudang SET aktif = false WHERE id = $1`, [gudangLain]);
      try {
        expect((await repo.cariSesi(idHash, new Date(), 30))?.cakupan).toEqual({
          jenis: "TERBATAS",
          gudang: [],
        });
      } finally {
        await f.q(`UPDATE gudang SET aktif = true WHERE id = $1`, [gudangLain]);
      }
      expect(mati).toBeTruthy();
    });

    it("pra-cek: operasional_gudang tanpa cakupan & bergabung peran lain dilaporkan (id tanpa PII)", async () => {
      const temuan = async () =>
        Object.fromEntries(
          (await periksaMultiGudang(f.db)).temuan.map((t) => [t.aturan, t] as const),
        );
      let t = await temuan();
      expect(t["ADMIN_OPERASIONAL_GUDANG_TANPA_CAKUPAN"]?.jumlah).toBe(0);
      expect(t["ADMIN_OPERASIONAL_GUDANG_GABUNG_PERAN"]?.jumlah).toBe(0);
      const kosong = await f.satu(
        "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Ops Kosong', '+6281300007206') RETURNING id",
      );
      await f.q(
        `INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'operasional_gudang')`,
        [kosong],
      );
      // Gabung peran hanya mungkin dengan trigger dimatikan (data lama / bypass superuser uji).
      const k = await f.db.$client.connect();
      try {
        await k.query("BEGIN");
        await k.query("SET LOCAL session_replication_role = replica");
        await k.query(`INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'cs')`, [kosong]);
        await k.query("COMMIT");
      } finally {
        k.release();
      }
      t = await temuan();
      expect(t["ADMIN_OPERASIONAL_GUDANG_TANPA_CAKUPAN"]?.ids).toEqual([kosong]);
      expect(t["ADMIN_OPERASIONAL_GUDANG_GABUNG_PERAN"]?.ids).toEqual([kosong]);
      await f.q(`DELETE FROM admin_peran WHERE admin_id = $1`, [kosong]);
    });

    it("T-079 audit: lepas peran operasional_gudang di REPEATABLE READ ditolak; READ COMMITTED → cakupan terhapus di bawah advisory admin-peran", async () => {
      const x = await f.satu(
        "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Ops Lepas', '+6281300007217') RETURNING id",
      );
      await f.q(
        `INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'operasional_gudang')`,
        [x],
      );
      await f.q(
        `INSERT INTO admin_gudang (admin_id, gudang_id, dibuat_oleh) VALUES ($1, $2, 'uji')`,
        [x, gudangLain],
      );
      const k = await f.db.$client.connect();
      try {
        await k.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
        await expect(
          k.query(`DELETE FROM admin_peran WHERE admin_id = $1`, [x]),
        ).rejects.toMatchObject({ code: "23514" });
        await k.query("ROLLBACK");
        // Advisory dipegang transaksi lain → lepas peran menunggu (diserialkan dengan ganti cakupan).
        const kunci = await f.db.$client.connect();
        try {
          await kunci.query("BEGIN");
          await kunci.query(`SELECT pg_advisory_xact_lock(hashtext('admin-peran'))`);
          await k.query("BEGIN");
          await k.query("SET LOCAL lock_timeout = '300ms'");
          await expect(
            k.query(`DELETE FROM admin_peran WHERE admin_id = $1`, [x]),
          ).rejects.toMatchObject({ code: "55P03" });
          await k.query("ROLLBACK");
          await kunci.query("COMMIT");
        } finally {
          kunci.release();
        }
        await k.query(`DELETE FROM admin_peran WHERE admin_id = $1`, [x]);
      } finally {
        k.release();
      }
      expect(await f.q(`SELECT 1 FROM admin_gudang WHERE admin_id = $1`, [x])).toEqual([]);
    });

    it("T-079 pra-cek: baris admin_gudang yatim (admin tanpa peran operasional_gudang) dilaporkan", async () => {
      const temuan = async () =>
        (await periksaMultiGudang(f.db)).temuan.find((t) => t.aturan === "ADMIN_GUDANG_YATIM");
      expect((await temuan())?.jumlah).toBe(0);
      const y = await f.satu(
        "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Ops Yatim', '+6281300007218') RETURNING id",
      );
      const k = await f.db.$client.connect();
      try {
        await k.query("BEGIN");
        await k.query("SET LOCAL session_replication_role = replica");
        await k.query(
          `INSERT INTO admin_gudang (admin_id, gudang_id, dibuat_oleh) VALUES ($1, $2, 'uji')`,
          [y, gudangLain],
        );
        await k.query("COMMIT");
      } finally {
        k.release();
      }
      expect((await temuan())?.ids).toEqual([y]);
      await f.q(`DELETE FROM admin_gudang WHERE admin_id = $1`, [y]);
    });
  });
});
