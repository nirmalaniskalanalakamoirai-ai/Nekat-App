// Tes integrasi T-071 pengaturan akun (H-13; W-05, N-10, SK-08 d) terhadap PostgreSQL NYATA:
// - status bawaan tanpa baris akun_notifikasi (belum opt-in, pengingat nyala);
// - cabut opt-in → penerima WA dianggap tidak opt-in (rumus sama dengan outbox-wa), opt-in ulang PENGATURAN;
// - idempoten (tanpa log ganda), pengingat ajak tercatat;
// - ringkasan aturan H-08: konfigurasi kosong / rusak → null (tanpa angka bawaan), terisi → angka.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatDb, jalankanMigrasi, tutupDb, type Db } from "./koneksi.js";
import { angkaKonfigPositif, buatRepoPengaturanAkun } from "./repo/pengaturan-akun.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe("angkaKonfigPositif", () => {
  it("angka / teks angka positif ≤ maks; selain itu null", () => {
    expect(angkaKonfigPositif(3, 10)).toBe(3);
    expect(angkaKonfigPositif("45", 100)).toBe(45);
    for (const v of [null, undefined, 0, -1, 1.5, "abc", "", "1e3", 11, {}, true]) {
      expect(angkaKonfigPositif(v, 10), typeof v).toBeNull();
    }
  });
});

describe.skipIf(!URL_ADMIN)("pengaturan akun T-071 (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_akun_${randomBytes(4).toString("hex")}`;
  let nomor = 81790000000;
  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const akunBaru = async () =>
    String(
      (
        await q(
          `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
           VALUES ($1, $2, 1, now()) RETURNING id`,
          [`+62${String(nomor++)}`, randomBytes(16)],
        )
      )[0]?.["id"],
    );

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    db.$client.on("error", () => undefined);
    await jalankanMigrasi(db);
  });

  afterAll(async () => {
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("bawaan, cabut, idempoten, opt-in ulang PENGATURAN, pengingat ajak; log tanpa PII", async () => {
    const repo = buatRepoPengaturanAkun(db);
    const a = await akunBaru();
    expect(await repo.baca(a)).toEqual({ waOptin: false, pengingatAjak: true });
    await q(
      `INSERT INTO akun_notifikasi (akun_id, wa_optin_pada, wa_optin_sumber)
       VALUES ($1, now() - interval '1 day', 'LOGIN_OTP')`,
      [a],
    );
    expect(await repo.baca(a)).toEqual({ waOptin: true, pengingatAjak: true });
    expect(await repo.ubah(a, { waOptin: false })).toEqual({ waOptin: false, pengingatAjak: true });
    expect(await repo.ubah(a, { waOptin: false })).toEqual({ waOptin: false, pengingatAjak: true });
    expect(await repo.ubah(a, { pengingatAjak: false })).toEqual({
      waOptin: false,
      pengingatAjak: false,
    });
    const t = new Date(Date.now() + 1_000);
    expect(await repo.ubah(a, { waOptin: true }, t)).toEqual({
      waOptin: true,
      pengingatAjak: false,
    });
    const [n] = await q(
      `SELECT wa_optin_sumber AS s, wa_optin_dicabut_pada AS c FROM akun_notifikasi WHERE akun_id = $1`,
      [a],
    );
    expect(n).toEqual({ s: "PENGATURAN", c: null });
    const log = await q(
      `SELECT jenis, data FROM log_audit WHERE ref_jenis = 'akun' AND ref_id = $1 ORDER BY id`,
      [a],
    );
    expect(log.map((x) => x["jenis"])).toEqual([
      "WA_OPTIN_DICABUT",
      "PENGINGAT_AJAK_DIUBAH",
      "WA_OPTIN",
    ]);
    expect(JSON.stringify(log)).not.toMatch(/\+62|nomor/);
    // Akun tanpa baris akun_notifikasi: ubah membuat baris dengan bawaan kolom.
    const b = await akunBaru();
    expect(await repo.ubah(b, { waOptin: false })).toEqual({ waOptin: false, pengingatAjak: true });
    expect(
      (await q(`SELECT count(*)::int AS n FROM log_audit WHERE ref_id = $1`, [b]))[0]?.["n"],
    ).toBe(0);
  });

  it("cabut opt-in selalu SESUDAH opt-in terakhir walau jam opt-in lebih maju (status jadi tidak opt-in)", async () => {
    const repo = buatRepoPengaturanAkun(db);
    const a = await akunBaru();
    await q(
      `INSERT INTO akun_notifikasi (akun_id, wa_optin_pada, wa_optin_sumber)
       VALUES ($1, now() + interval '1 hour', 'LOGIN_OTP')`,
      [a],
    );
    expect(await repo.baca(a)).toMatchObject({ waOptin: true });
    expect(await repo.ubah(a, { waOptin: false })).toMatchObject({ waOptin: false });
    const [r] = await q(
      `SELECT wa_optin_dicabut_pada > wa_optin_pada AS sesudah FROM akun_notifikasi WHERE akun_id = $1`,
      [a],
    );
    expect(r).toEqual({ sesudah: true });
  });

  it("ringkasan aturan H-08: kosong / rusak → null; terisi → angka", async () => {
    const repo = buatRepoPengaturanAkun(db);
    await q(`DELETE FROM konfigurasi WHERE kunci IN ('grup.min_akun', 'invoice.ttl_menit')`);
    expect(await repo.ringkasanAturan()).toEqual({ minAkun: null, batasBayarMenit: null });
    await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('grup.min_akun', '"x"'),
             ('invoice.ttl_menit', '-5')`);
    expect(await repo.ringkasanAturan()).toEqual({ minAkun: null, batasBayarMenit: null });
    await q(`UPDATE konfigurasi SET nilai = '4' WHERE kunci = 'grup.min_akun'`);
    await q(`UPDATE konfigurasi SET nilai = '45' WHERE kunci = 'invoice.ttl_menit'`);
    expect(await repo.ringkasanAturan()).toEqual({ minAkun: 4, batasBayarMenit: 45 });
  });
});
