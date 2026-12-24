// T-056 (AH-12b): alur utama berjalan sebagai role aplikasi `nekat_app` (DML saja) setelah migrasi oleh role
// `nekat_migrator`, dan operasi berbahaya ditolak. PostgreSQL NYATA; role uji bernama acak (tingkat cluster)
// dan dihapus di akhir. Jalan bila DATABASE_URL_TEST diisi (wajib superuser). SEMUA DATA FIKTIF.
import { XenditGateway } from "@nekat/adapters";
import { buatDb, buatRepoKonfirmasi, jalankanMigrasi, siapkanPeran, tutupDb } from "@nekat/db";
import { LayananKonfirmasi, type HargaCutoffSatuan, type PortHargaCutoff } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  mulaiMockXendit,
  type MockXendit,
} from "../../../packages/adapters/src/pembayaran/mock-xendit.test-util.js";
import {
  siapkanFixturPembayaran,
  type FixturPembayaran,
} from "../../../packages/db/src/repo/fixture-pembayaran.test-util.js";
import {
  buatPeranUji,
  hapusPeranUji,
  siapkanDbBerperan,
  urlSebagai,
  type PeranUji,
} from "../../../packages/db/src/repo/peran-uji.test-util.js";
import {
  selaraskanModalUji,
  siapkanFixtureSkenario,
  type FixtureSkenario,
} from "./cutoff/fixture-skenario.test-util.js";
import { jalankanCutoff } from "./cutoff/job.js";
import { buatWorker, perluBuatSkemaPgBoss } from "./worker.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

/** Pesan + SQLSTATE galat driver pg. */
async function galat(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const x = e as Error & { code?: string };
    return `${x.code ?? "?"} ${x.message}`;
  }
  throw new Error("Diharapkan gagal, ternyata berhasil");
}

describe.skipIf(!URL_ADMIN)("role DB nekat_app / nekat_migrator (PostgreSQL nyata)", () => {
  let peran: PeranUji;
  let fs: FixtureSkenario;
  let fp: FixturPembayaran;
  let mock: MockXendit;
  /** URL database fixture skenario sebagai role app / migrator / superuser. */
  let urlApp = "";
  let urlMigrator = "";
  let urlDbAdmin = "";
  const dbLain: string[] = [];

  /** Satu koneksi (BEGIN/ROLLBACK di koneksi yang sama). */
  const klien = async (url: string) => {
    const db = buatDb(url);
    db.$client.on("error", () => undefined);
    const c = await db.$client.connect();
    return {
      query: (s: string, p: unknown[] = []) => c.query<Record<string, unknown>>(s, p),
      async end() {
        c.release();
        await tutupDb(db);
      },
    };
  };
  const admin = async (s: string) => {
    const a = buatDb(URL_ADMIN ?? "");
    try {
      await a.$client.query(s);
    } finally {
      await tutupDb(a);
    }
  };

  beforeAll(async () => {
    peran = buatPeranUji();
    fs = await siapkanFixtureSkenario(URL_ADMIN ?? "", "peran", {
      siapkanDb: async (u) => (await siapkanDbBerperan(u, peran)).urlApp,
    });
    fp = await siapkanFixturPembayaran(URL_ADMIN ?? "", "nekat_uji_peran_bayar", { peran });
    mock = await mulaiMockXendit();
    const r = await fs.db.$client.query<{ d: string }>(`SELECT current_database() AS d`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${r.rows[0]?.d ?? ""}`;
    urlDbAdmin = u.toString();
    urlApp = urlSebagai(urlDbAdmin, peran.app, peran.sandi);
    urlMigrator = urlSebagai(urlDbAdmin, peran.migrator, peran.sandi);
  }, 120_000);

  afterAll(async () => {
    await mock.tutup();
    await fp.tutup();
    await fs.tutup();
    for (const d of dbLain) await admin(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`);
    await hapusPeranUji(URL_ADMIN ?? "", peran);
  });

  it("fixture & repo memakai role app: bukan superuser, bukan pemilik tabel", async () => {
    const r = await fs.db.$client.query<{ u: string; s: boolean; pemilik: string }>(
      `SELECT current_user AS u, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS s,
              pg_get_userbyid(relowner) AS pemilik FROM pg_class WHERE oid = 'ledger_saldo'::regclass`,
    );
    expect(r.rows[0]).toEqual({ u: peran.app, s: false, pemilik: peran.migrator });
  });

  // ---------- alur utama sebagai nekat_app ----------

  /** Port harga palsu (modal & harga Belanja Bareng tetap); modal juga ditulis ke DB (T-054). */
  const hargaTetap =
    (modalRp: number, mitra: number): PortHargaCutoff =>
    async ({ satuanJualIds }) => {
      await selaraskanModalUji(fs.db, satuanJualIds, modalRp);
      return {
        harga: new Map<string, HargaCutoffSatuan>(
          satuanJualIds.map((s) => [s, { modalRp, hargaPerLevel: { MITRA_GROSIR: mitra } }]),
        ),
        ppnFaktor: null,
      };
    };

  it("checkout (grup → invoice → baris BARANG ber-φ → reservasi stok) lalu cut-off J-05 → HARGA_TERKUNCI + ledger + picking", async () => {
    const barang = await fs.buatBarang();
    const slot = await fs.buatSlot();
    const { grupId, peserta } = await fs.buatGrupLunas(slot, [{}, {}, {}], barang);
    expect(peserta).toHaveLength(3);
    const [n] = await fs.q(
      `SELECT count(*)::int AS n FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
         JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1`,
      [grupId],
    );
    expect(n?.["n"]).toBe(3);

    // Harga Mitra Grosir cut-off 900 < dibayar 1.000 → selisih kembali sebagai saldo (ledger).
    await jalankanCutoff(fs.opsi(fs.waktuUji(), hargaTetap(500, 900)));
    expect((await fs.grup(grupId)).status).toBe("HARGA_TERKUNCI");
    expect(await fs.ledgerGrup(grupId)).toBe(300);
    expect(await fs.jumlahOutbox(grupId, "PICKING")).toBe(1);
  });

  it("webhook Xendit PAID → pembayaran & invoice LUNAS, webhook_event tercatat", async () => {
    const gateway = new XenditGateway({
      mode: "test",
      ambilKunci: () => mock.kunci,
      kanalVa: ["BNI"],
      baseUrlUntukTes: mock.url,
      timeoutMs: { buat: 400, cek: 400, batal: 400 },
    });
    const konfirmasi = new LayananKonfirmasi({ repo: buatRepoKonfirmasi(fp.db), gateway });
    const t = await fp.buatTagihan();
    const pid = await fp.buatPembayaran(t);
    const h = await gateway.buatPembayaran({
      pembayaranId: pid,
      invoiceId: t.invoiceId,
      jumlahRp: t.sisaBayarRp as never,
      metode: "QRIS",
      kanal: null,
      kedaluwarsaPada: new Date(Date.now() + 3_600_000),
      keterangan: "Tagihan NEKAT uji",
      namaVa: "PT Uji Merchant",
    });
    await fp.isiRef(pid, h.xenditRef);
    mock.bayar(pid);
    const j = await konfirmasi.prosesWebhook(
      {
        gateway: "xendit",
        eventIdGateway: `evt-${pid}`,
        externalId: pid,
        status: "PAID",
        jenisProduk: "QR",
        refGateway: h.xenditRef,
        payloadRedaksi: { status: "SUCCEEDED" },
      },
      new Date(),
    );
    expect(j.http).toBe(200);
    const [r] = await fp.q(
      `SELECT p.status AS p, i.status AS i,
              (SELECT count(*)::int FROM webhook_event w WHERE w.event_id_gateway = 'evt-${pid}') AS w
         FROM pembayaran p JOIN invoice i ON i.id = p.invoice_id WHERE p.id = '${pid}'`,
    );
    expect(r).toEqual({ p: "LUNAS", i: "LUNAS", w: 1 });
  });

  it("pg-boss worker sebagai nekat_app: skema `pgboss` milik app, start + antrean + kirim job", async () => {
    expect(await perluBuatSkemaPgBoss(fs.db)).toBe(false);
    const boss = buatWorker({ databaseUrl: urlApp }, { buatSkema: false });
    boss.on("error", () => undefined);
    await boss.start();
    try {
      await boss.createQueue("uji-peran");
      expect(await boss.send("uji-peran", { a: 1 })).toEqual(expect.any(String));
    } finally {
      await boss.stop({ graceful: false });
    }
  });

  // ---------- ditolak untuk nekat_app ----------

  it.each([
    ["CREATE TABLE di public", `CREATE TABLE public.t056_uji (i int)`, /42501.*schema public/],
    [
      "CREATE FUNCTION di public",
      `CREATE FUNCTION public.t056_f() RETURNS int LANGUAGE sql AS 'SELECT 1'`,
      /42501.*schema public/,
    ],
    ["CREATE SCHEMA", `CREATE SCHEMA t056_uji`, /42501.*database/],
    ["CREATE TEMP TABLE", `CREATE TEMP TABLE t056_tmp (i int)`, /42501.*temporary/],
    ["TRUNCATE ledger", `TRUNCATE ledger_saldo`, /42501.*ledger_saldo/],
    ["TRUNCATE tabel biasa", `TRUNCATE outbox`, /42501.*outbox/],
    [
      "DISABLE TRIGGER",
      `ALTER TABLE ledger_saldo DISABLE TRIGGER ledger_saldo_append_only`,
      /42501.*owner/,
    ],
    ["ALTER TABLE", `ALTER TABLE invoice ADD COLUMN t056 int`, /42501.*owner/],
    ["DROP TABLE", `DROP TABLE log_audit`, /42501.*owner/],
    ["session_replication_role", `SET session_replication_role = replica`, /42501/],
    ["tulis catatan migrasi", `DELETE FROM __drizzle_migrations`, /42501.*__drizzle_migrations/],
  ])("ditolak: %s", async (_label, sqlUji, pola) => {
    const k = await klien(urlApp);
    try {
      expect(await galat(k.query(sqlUji))).toMatch(pola);
    } finally {
      await k.end();
    }
  });

  it("UPDATE/DELETE ledger oleh app tetap ditolak trigger append-only", async () => {
    const k = await klien(urlApp);
    try {
      expect(await galat(k.query(`DELETE FROM ledger_saldo`))).toMatch(/append-only/);
    } finally {
      await k.end();
    }
  });

  // ---------- nekat_migrator ----------

  it("migrator: boleh DDL (pemilik), bukan superuser; TRUNCATE ledger tetap ditolak trigger", async () => {
    const k = await klien(urlMigrator);
    try {
      const r = await k.query(`SELECT rolsuper AS s FROM pg_roles WHERE rolname = current_user`);
      expect(r.rows[0]?.["s"]).toBe(false);
      await k.query("BEGIN");
      await k.query(`CREATE TABLE public.t056_uji (i int)`);
      await k.query(`ALTER TABLE invoice ADD COLUMN t056 int`);
      await k.query("ROLLBACK");
      expect(await galat(k.query(`TRUNCATE ledger_saldo`))).toMatch(/dilindungi: TRUNCATE/);
      expect(await galat(k.query(`CREATE TEMP TABLE t056_tmp (i int)`))).toMatch(
        /42501.*temporary/,
      );
    } finally {
      await k.end();
    }
    // Migrasi ulang sebagai migrator = no-op yang sah.
    const m = buatDb(urlMigrator);
    try {
      await jalankanMigrasi(m);
    } finally {
      await tutupDb(m);
    }
  });

  it("tabel baru buatan migrator otomatis terbaca/tertulis app (default privileges)", async () => {
    const m = await klien(urlMigrator);
    const a = await klien(urlApp);
    try {
      await m.query(`CREATE TABLE public.t056_baru (id bigserial PRIMARY KEY, v int)`);
      await a.query(`INSERT INTO t056_baru (v) VALUES (1)`);
      expect((await a.query(`SELECT count(*)::int AS n FROM t056_baru`)).rows[0]).toEqual({ n: 1 });
      expect(await galat(a.query(`TRUNCATE t056_baru`))).toMatch(/42501/);
    } finally {
      await m.query(`DROP TABLE IF EXISTS public.t056_baru`);
      await a.end();
      await m.end();
    }
  });

  it("database lama (dimigrasi superuser) + --alihkan-pemilik → semua objek public milik migrator; app jalan", async () => {
    const nama = `nekat_uji_peran_alih_${peran.app.slice(-8)}`;
    dbLain.push(nama);
    await admin(`CREATE DATABASE ${nama}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${nama}`;
    const lama = buatDb(u.toString());
    try {
      await jalankanMigrasi(lama);
      await lama.$client.query(`CREATE SCHEMA pgboss`);
      await lama.$client.query(`CREATE TABLE pgboss.lama (i int)`);
      const opsi = {
        database: nama,
        peranApp: peran.app,
        peranMigrator: peran.migrator,
        alihkanPemilik: true,
      };
      await siapkanPeran(lama.$client, opsi);
      await siapkanPeran(lama.$client, opsi); // idempoten
      const r = await lama.$client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_class c
          WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'S')
            AND pg_get_userbyid(c.relowner) <> $1`,
        [peran.migrator],
      );
      expect(r.rows[0]?.n).toBe(0);
      const f = await lama.$client.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'public'::regnamespace
            AND pg_get_userbyid(proowner) <> $1`,
        [peran.migrator],
      );
      expect(f.rows[0]?.n).toBe(0);
      const q = await lama.$client.query<{ s: string; t: string }>(
        `SELECT pg_get_userbyid(n.nspowner) AS s,
                (SELECT pg_get_userbyid(relowner) FROM pg_class WHERE oid = 'pgboss.lama'::regclass) AS t
           FROM pg_namespace n WHERE n.nspname = 'pgboss'`,
      );
      expect(q.rows[0]).toEqual({ s: peran.app, t: peran.app });
    } finally {
      await tutupDb(lama);
    }
    const m = buatDb(urlSebagai(u.toString(), peran.migrator, peran.sandi));
    const app = await klien(urlSebagai(u.toString(), peran.app, peran.sandi));
    try {
      await jalankanMigrasi(m);
      expect((await app.query(`SELECT count(*)::int AS n FROM kategori`)).rows[0]).toEqual({
        n: 0,
      });
      expect(await galat(app.query(`TRUNCATE log_audit`))).toMatch(/42501/);
    } finally {
      await app.end();
      await tutupDb(m);
    }
  });

  it("superuser tetap bisa memakai satu URL (dev lokal): DATABASE_URL_TEST tidak terpengaruh", async () => {
    const k = await klien(urlDbAdmin);
    try {
      await k.query("BEGIN");
      await k.query(`CREATE TEMP TABLE t056_tmp (i int) ON COMMIT DROP`);
      await k.query("ROLLBACK");
    } finally {
      await k.end();
    }
  });
});
