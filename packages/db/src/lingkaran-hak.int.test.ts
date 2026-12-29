// T-075a hak DB Lingkaran Belanja (docs/spec/T-074-lingkaran-belanja.md §3.6, §3.7) terhadap PostgreSQL NYATA
// dengan role terpisah (T-056): migrasi sebagai migrator, aplikasi sebagai role app, laporan sebagai role baca.
//   - LB-I-32 (hak): `anonimkan_akun` dijalankan pemilik (migrator, jalur operator/retensi) → trigger menghapus
//     keanggotaan & undangan, memindahkan/menghapus lingkaran tanpa galat izin; role app TIDAK boleh menjalankannya
//     tetapi punya DML penuh pada 4 tabel baru.
//   - LB-I-44: role laporan hanya diberi SELECT pada `v_lingkaran_ringkas` → tabel dasar `permission denied`;
//     view tanpa kolom id akun.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatDb, tutupDb, type Db } from "./koneksi.js";
import {
  buatPeranUji,
  hapusPeranUji,
  siapkanDbBerperan,
  urlSebagai,
  type PeranUji,
} from "./repo/peran-uji.test-util.js";
import { jalankanSeed } from "./seed.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("T-075a hak DB lingkaran (role terpisah, PostgreSQL nyata)", () => {
  const namaDb = `nekat_uji_lkr_hak_${randomBytes(4).toString("hex")}`;
  const peran: PeranUji = buatPeranUji();
  const peranLaporan = `laporan_ro_uji_${randomBytes(4).toString("hex")}`;
  let urlDb = "";
  let app: Db;
  let mig: Db;
  let nomor = 0;

  const q = async (d: Db, s: string, p: unknown[] = []) =>
    (await d.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (d: Db, s: string, p: unknown[] = []) => String((await q(d, s, p))[0]?.["id"]);
  const admin = async (s: string, url = URL_ADMIN ?? "") => {
    const k = new pg.Client({ connectionString: url });
    await k.connect();
    try {
      await k.query(s);
    } finally {
      await k.end();
    }
  };

  let zona = "";
  let gudang = "";
  let dok = "";

  const akun = (nama = "Uji") =>
    satu(
      app,
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, nama_panggilan)
       VALUES ($1, $2, 1, now(), $3) RETURNING id`,
      [`+62813990${String(++nomor).padStart(5, "0")}`, randomBytes(16), nama],
    );

  async function grup(host: string, status = "HARGA_TERKUNCI"): Promise<string> {
    const slot = await satu(
      app,
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
       VALUES ($1, DATE '2031-01-01' + $2::int, '09:00', '12:00', '2030-12-01T00:00:00Z') RETURNING id`,
      [zona, nomor++],
    );
    const abjad = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let n = nomor * 7919 + 12345;
    let kode = "";
    for (let i = 0; i < 6; i++) {
      kode += abjad[n % 32] ?? "A";
      n = Math.floor(n / 32);
    }
    const g = await satu(
      app,
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [kode, host, zona, slot, gudang],
    );
    if (status !== "DIBUKA") {
      await q(app, `UPDATE grup SET status = $2, tagihan_diterbitkan_pada = now() WHERE id = $1`, [
        g,
        status,
      ]);
    }
    return g;
  }

  async function lingkaran(pemilik: string, anggota: string[], asal = "SIMPAN") {
    const g = await grup(pemilik);
    const l = await satu(
      app,
      `INSERT INTO lingkaran (pemilik_akun_id, zona_id, dibuat_dari_grup_id) VALUES ($1, $2, $3) RETURNING id`,
      [pemilik, zona, g],
    );
    await q(app, `INSERT INTO grup_lingkaran (grup_id, lingkaran_id, asal) VALUES ($1, $2, $3)`, [
      g,
      l,
      asal,
    ]);
    for (const [i, a] of anggota.entries()) {
      await q(
        app,
        `INSERT INTO anggota_lingkaran (lingkaran_id, akun_id, status, disetujui_pada, sumber, dokumen_legal_id)
         VALUES ($1, $2, 'SETUJU', now() - make_interval(secs => 100 - $3::int), 'PENGATURAN', $4)`,
        [l, a, i, dok],
      );
    }
    return { l, g };
  }

  beforeAll(async () => {
    await admin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    urlDb = u.toString();
    const { urlApp, urlMigrator } = await siapkanDbBerperan(urlDb, peran);
    app = buatDb(urlApp);
    mig = buatDb(urlMigrator);
    await jalankanSeed(app);
    gudang = await satu(
      app,
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-hak', 'Gudang', 'PUSAT') RETURNING id`,
    );
    zona = await satu(
      app,
      `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ('z-hak', 'Kel', $1) RETURNING id`,
      [gudang],
    );
    dok = await satu(
      app,
      `INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai) VALUES ('KEBIJAKAN_PRIVASI', 'kp-hak', $1, now())
       RETURNING id`,
      [randomBytes(32)],
    );
    // Role laporan: hanya view agregat.
    await admin(
      `CREATE ROLE ${peranLaporan} LOGIN PASSWORD '${peran.sandi}' NOSUPERUSER NOCREATEDB NOCREATEROLE`,
    );
    await admin(`GRANT CONNECT ON DATABASE ${namaDb} TO ${peranLaporan}`);
    await admin(`GRANT USAGE ON SCHEMA public TO ${peranLaporan}`, urlDb);
    await admin(`GRANT SELECT ON v_lingkaran_ringkas TO ${peranLaporan}`, urlDb);
  }, 120_000);

  afterAll(async () => {
    await tutupDb(app);
    await tutupDb(mig);
    await admin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await admin(`DROP ROLE IF EXISTS ${peranLaporan}`);
    await hapusPeranUji(URL_ADMIN ?? "", peran);
  });

  it("LB-I-32 (hak): role app punya DML penuh pada 4 tabel baru tetapi tidak boleh menjalankan anonimkan_akun", async () => {
    const p = await akun("Pemilik");
    const x = await akun("Xena");
    const { l, g } = await lingkaran(p, [x]);
    await q(app, `UPDATE lingkaran SET nama = 'Uji Hak' WHERE id = $1`, [l]);
    await q(app, `INSERT INTO undangan_grup (grup_id, akun_id, lingkaran_id) VALUES ($1, $2, $3)`, [
      g,
      x,
      l,
    ]);
    await q(
      app,
      `UPDATE undangan_grup SET status = 'DIBATALKAN', diputus_pada = now() WHERE grup_id = $1`,
      [g],
    );
    await q(app, `DELETE FROM undangan_grup WHERE grup_id = $1`, [g]);
    await q(app, `DELETE FROM anggota_lingkaran WHERE lingkaran_id = $1`, [l]);
    expect(
      (await q(app, `SELECT count(*)::int AS n FROM grup_lingkaran WHERE grup_id = $1`, [g]))[0],
    ).toEqual({
      n: 1,
    });
    await expect(q(app, `SELECT anonimkan_akun($1)`, [x])).rejects.toThrow(/permission denied/);
    // O4: pewaris jalur SISTEM hanya untuk pemilik; UPDATE akun → DIHAPUS oleh role app di luar anonimkan_akun
    // gagal tertutup di trigger (satu-satunya jalur DIHAPUS tetap anonimkan_akun).
    await expect(q(app, `SELECT lingkaran_pindah_pemilik($1)`, [l])).rejects.toThrow(
      /permission denied/,
    );
    const pemilik2 = await akun("Pemilik Dua");
    await lingkaran(pemilik2, []);
    await expect(
      q(app, `UPDATE akun SET status = 'DIHAPUS' WHERE id = $1`, [pemilik2]),
    ).rejects.toThrow(/permission denied/);
  });

  it("LB-I-32/33 (hak): anonimkan_akun oleh pemilik fungsi (migrator) → trigger menghapus keanggotaan & undangan, memindahkan / menghapus lingkaran tanpa galat izin", async () => {
    const p = await akun("Pemilik");
    const x = await akun("Xena");
    const w = await akun("Waris");
    const { l: l1, g } = await lingkaran(p, [x, w]);
    const { l: l2 } = await lingkaran(x, []);
    await q(app, `INSERT INTO undangan_grup (grup_id, akun_id, lingkaran_id) VALUES ($1, $2, $3)`, [
      g,
      x,
      l1,
    ]);
    await q(mig, `SELECT anonimkan_akun($1)`, [x]);
    expect(
      await q(app, `SELECT akun_id FROM anggota_lingkaran WHERE lingkaran_id = $1`, [l1]),
    ).toEqual([{ akun_id: w }]);
    expect(
      await q(app, `SELECT count(*)::int AS n FROM undangan_grup WHERE akun_id = $1`, [x]),
    ).toEqual([{ n: 0 }]);
    expect(await q(app, `SELECT count(*)::int AS n FROM lingkaran WHERE id = $1`, [l2])).toEqual([
      { n: 0 },
    ]);
    await q(mig, `SELECT anonimkan_akun($1)`, [p]);
    expect(await q(app, `SELECT pemilik_akun_id FROM lingkaran WHERE id = $1`, [l1])).toEqual([
      { pemilik_akun_id: w },
    ]);
    const [f] = await q(
      app,
      `SELECT prosecdef, proconfig::text AS c FROM pg_proc WHERE oid = 'anonimkan_akun(uuid)'::regprocedure`,
    );
    expect(f).toEqual({ prosecdef: true, c: '{"search_path=pg_catalog, public, pg_temp"}' });
  });

  it("LB-I-44: role laporan hanya membaca v_lingkaran_ringkas (agregat tanpa id akun); tabel dasar permission denied", async () => {
    const p = await akun("Pemilik");
    const a1 = await akun("Satu");
    const a2 = await akun("Dua");
    await lingkaran(p, [a1, a2]);
    await lingkaran(a1, [], "SIMPAN");
    const { g } = await lingkaran(a2, []);
    const ulang = await grup(a2);
    await q(
      app,
      `INSERT INTO grup_lingkaran (grup_id, lingkaran_id, asal)
                  SELECT $1, lingkaran_id, 'ULANG' FROM grup_lingkaran WHERE grup_id = $2`,
      [ulang, g],
    );
    const lap = buatDb(urlSebagai(urlDb, peranLaporan, peran.sandi));
    try {
      const v = await q(lap, `SELECT * FROM v_lingkaran_ringkas WHERE zona_id = $1`, [zona]);
      const total = (k: string) => v.reduce((s, r) => s + Number(r[k]), 0);
      expect(total("lingkaran_baru")).toBeGreaterThanOrEqual(3);
      expect(total("anggota_setuju_baru")).toBeGreaterThanOrEqual(2);
      expect(total("grup_ulang")).toBe(1);
      const kolom = await q(
        app,
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'v_lingkaran_ringkas' ORDER BY 1`,
      );
      expect(kolom.map((c) => c["column_name"])).toEqual([
        "anggota_setuju_baru",
        "grup_ulang",
        "lingkaran_baru",
        "minggu",
        "zona_id",
      ]);
      for (const t of [
        "lingkaran",
        "anggota_lingkaran",
        "grup_lingkaran",
        "undangan_grup",
        "akun",
      ]) {
        await expect(q(lap, `SELECT 1 FROM ${t} LIMIT 1`), t).rejects.toThrow(/permission denied/);
      }
    } finally {
      await tutupDb(lap);
    }
  });
});
