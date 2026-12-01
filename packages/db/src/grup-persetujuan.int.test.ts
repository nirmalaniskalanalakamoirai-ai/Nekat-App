// Tes integrasi persetujuan S&K/Kebijakan Privasi untuk buat/gabung grup (T-022a, keputusan §3, F-23).
// PostgreSQL NYATA; jalan bila DATABASE_URL_TEST diisi. Dokumen & hash fiktif.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatDb, jalankanMigrasi, tutupDb, type Db } from "./koneksi.js";
// Fungsi tunggal F-23 (T-017) yang dipakai gerbang grup di repo/grup.ts.
import { sudahSetujuSk } from "./repo/persetujuan-legal.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("persetujuan S&K untuk grup (F-23)", () => {
  let db: Db;
  const namaDb = `nekat_uji_grupsk_${randomBytes(4).toString("hex")}`;
  let nomorHp = 81600000000;
  const q = async (s: string) => (await db.$client.query<Record<string, unknown>>(s)).rows;
  const satu = async (s: string) => String((await q(s))[0]?.["id"]);
  const sqlAdmin = async (s: string) => {
    const a = buatDb(URL_ADMIN ?? "");
    try {
      await a.$client.query(s);
    } finally {
      await tutupDb(a);
    }
  };
  const SEKARANG = new Date("2030-06-01T00:00:00Z");

  const akunBaru = () =>
    satu(`INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
      VALUES ('+62${String(nomorHp++)}', '\\x${randomBytes(16).toString("hex")}', 1, now()) RETURNING id`);
  const dokumen = (jenis: string, versi: string, mulai: string, wajib: boolean) =>
    satu(`INSERT INTO dokumen_legal (jenis, versi, hash_isi, berlaku_mulai, wajib_setuju_ulang)
      VALUES ('${jenis}', '${versi}', '\\x${randomBytes(8).toString("hex")}', '${mulai}', ${String(wajib)}) RETURNING id`);
  const setuju = (akun: string, dok: string) =>
    q(`INSERT INTO persetujuan_legal (akun_id, dokumen_legal_id, disetujui_pada, kanal)
      VALUES ('${akun}', '${dok}', now(), 'PWA')`);
  const cek = (akun: string) => db.transaction((tx) => sudahSetujuSk(tx, akun, SEKARANG));

  const doc: Record<string, string> = {};

  beforeAll(async () => {
    await sqlAdmin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
  });

  afterAll(async () => {
    await tutupDb(db);
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  it("dokumen belum ada → ditolak (gagal tertutup)", async () => {
    expect(await cek(await akunBaru())).toBe(false);
  });

  it("v1 disetujui → v2 wajib → v3 tidak wajib: persetujuan v1 saja DITOLAK; v2 atau v3 cukup", async () => {
    for (const j of ["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"]) {
      doc[`${j}1`] = await dokumen(j, "1", "2030-01-01T00:00:00Z", true);
      doc[`${j}2`] = await dokumen(j, "2", "2030-02-01T00:00:00Z", true);
      doc[`${j}3`] = await dokumen(j, "3", "2030-03-01T00:00:00Z", false);
      // Versi masa depan (belum berlaku) tidak memengaruhi.
      doc[`${j}4`] = await dokumen(j, "4", "2031-01-01T00:00:00Z", true);
    }
    const lama = await akunBaru();
    for (const j of ["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"])
      await setuju(lama, doc[`${j}1`] ?? "");
    expect(await cek(lama)).toBe(false);

    const v2 = await akunBaru();
    for (const j of ["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"]) await setuju(v2, doc[`${j}2`] ?? "");
    expect(await cek(v2)).toBe(true);

    const v3 = await akunBaru();
    for (const j of ["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"]) await setuju(v3, doc[`${j}3`] ?? "");
    expect(await cek(v3)).toBe(true);

    // Hanya S&K terbaru, Kebijakan Privasi lama → ditolak.
    const sebagian = await akunBaru();
    await setuju(sebagian, doc["SYARAT_KETENTUAN3"] ?? "");
    await setuju(sebagian, doc["KEBIJAKAN_PRIVASI1"] ?? "");
    expect(await cek(sebagian)).toBe(false);
  });
});
