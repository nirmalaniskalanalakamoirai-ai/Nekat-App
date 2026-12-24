// Tes integrasi T-032 terhadap PostgreSQL NYATA: owner (CLI → kata sandi + TOTP, izin dari seed DB)
// mengatur β, membuat & mengaktifkan aturan diskon/gratis ongkir lewat /api/admin/promo (CSRF, alasan),
// lalu log_admin + log_audit terbaca. Admin tanpa izin promo.ubah ditolak. T-057: setiap mutasi wajib TOTP
// ulang (`kodeTotp`, sekali pakai, tercatat TINDAKAN_TOTP_GAGAL bila salah). SEMUA DATA & ANGKA FIKTIF.
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatRepoAdminKatalog,
  buatRepoAdminPromo,
  buatRepoAuthAdmin,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
} from "@nekat/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI } from "./palsu.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-integrasi-promo";
const ORIGIN = "https://nekat.contoh";
// Periode relatif terhadap jam tes (aturan selalu sedang berlaku saat tes dijalankan).
const MULAI = new Date(Date.now() - 86_400_000).toISOString();
const SAMPAI = new Date(Date.now() + 30 * 86_400_000).toISOString();

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

describe.skipIf(!URL_ADMIN)("panel promo T-032 (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_promo_api_${randomBytes(4).toString("hex")}`;
  let jam = new Date();
  let app: ReturnType<typeof buatApp>;
  const q = async (s: string) => (await db.$client.query<Record<string, unknown>>(s)).rows;
  const repoAuth = () => buatRepoAuthAdmin(db);

  async function masuk(hp: string, rahasia: Buffer) {
    const r1 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk",
      headers: { origin: ORIGIN },
      payload: { nomorHp: hp, kataSandi: SANDI },
    });
    const pra = cookieDari(r1.headers["set-cookie"], COOKIE_PRA);
    const r2 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk/totp",
      headers: {
        cookie: `${COOKIE_PRA}=${pra}`,
        "x-csrf-token": r1.json<{ csrfToken: string }>().csrfToken,
        origin: ORIGIN,
      },
      // Langkah TOTP baru: langkah yang sudah dipakai tindakan (T-057) tidak diterima lagi.
      payload: { kode: totp(rahasia) },
    });
    expect(r2.statusCode).toBe(200);
    return {
      cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
      "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
      origin: ORIGIN,
    };
  }

  /** Kode TOTP langkah berikutnya (satu langkah hanya diterima sekali per admin). */
  const totp = (rahasia: Buffer) => {
    jam = new Date(jam.getTime() + 31_000);
    return kodeTotp(rahasia, langkahTotp(jam));
  };

  const rahasiaOwner = buatRahasiaTotp();
  const rahasiaAdmin = buatRahasiaTotp();

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    for (const [hp, peran, rahasia] of [
      ["+6281300000732", "owner", rahasiaOwner],
      ["+6281300000733", "admin", rahasiaAdmin],
    ] as const) {
      await buatAdminBaru(
        repoAuth(),
        KONFIG_UJI,
        {
          nama: `Uji ${peran}`,
          nomorHpE164: hp,
          peran,
          kataSandi: SANDI,
          rahasiaTotp: rahasia,
          kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
        },
        { sekarang: jam, scrypt: SCRYPT_UJI },
      );
    }
    jam = new Date(jam.getTime() + 31_000);
    app = buatApp({
      logger: false,
      admin: {
        auth: new LayananAuthAdmin({
          repo: repoAuth(),
          konfig: KONFIG_UJI,
          sekarang: () => jam,
          scrypt: SCRYPT_UJI,
        }),
        katalog: buatRepoAdminKatalog(db),
        promo: buatRepoAdminPromo(db),
        // Katalog kosong: tidak ada satuan terdampak (aktivasi tidak ditolak, hanya 0 terdampak).
        dampakPromo: () => Promise.resolve([]),
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
      },
    });
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  const DISKON = {
    nama: "Diskon integrasi",
    labelTampil: "Hemat",
    jenis: "PERSEN",
    nilaiBp: 750,
    nilaiRp: null,
    cakupanJenis: "SEMUA",
    cakupanIds: [],
    level: null,
    minimalBelanjaRp: null,
    berlakuMulai: MULAI,
    berlakuSampai: SAMPAI,
    kuota: 100,
    maksPerAkun: 1,
    aktif: true,
    alasan: "Promo uji integrasi",
  };

  it("β wajib sebelum aktif; admin tidak boleh ubah β; owner boleh; aturan + log tersimpan", async () => {
    const owner = await masuk("+6281300000732", rahasiaOwner);
    const admin = await masuk("+6281300000733", rahasiaAdmin);

    const r0 = await app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon",
      headers: admin,
      payload: { ...DISKON, kodeTotp: totp(rahasiaAdmin) },
    });
    expect([r0.statusCode, r0.json<{ kode: string }>().kode]).toEqual([
      422,
      "BATAS_PROMO_BELUM_DIATUR",
    ]);

    const kAdmin = await app.inject({
      method: "PUT",
      url: "/api/admin/promo/konfigurasi",
      headers: admin,
      payload: {
        batasBawahBp: 500,
        versiSebelum: null,
        alasan: "uji β admin",
        kodeTotp: totp(rahasiaAdmin),
      },
    });
    expect(kAdmin.statusCode).toBe(403);
    const kSalah = await app.inject({
      method: "PUT",
      url: "/api/admin/promo/konfigurasi",
      headers: owner,
      payload: {
        batasBawahBp: 500,
        versiSebelum: null,
        alasan: "Isi β sesuai K-16",
        kodeTotp: "000000",
      },
    });
    // TOTP salah → 403, β tidak berubah, gagal tercatat di log_audit.
    expect([kSalah.statusCode, kSalah.json<{ kode: string }>().kode]).toEqual([
      403,
      "TOTP_TIDAK_VALID",
    ]);
    const kOwner = await app.inject({
      method: "PUT",
      url: "/api/admin/promo/konfigurasi",
      headers: owner,
      payload: {
        batasBawahBp: 500,
        versiSebelum: null,
        alasan: "Isi β sesuai K-16",
        kodeTotp: totp(rahasiaOwner),
      },
    });
    expect(kOwner.statusCode).toBe(204);

    const r1 = await app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon",
      headers: admin,
      payload: { ...DISKON, kodeTotp: totp(rahasiaAdmin) },
    });
    expect(r1.statusCode).toBe(201);
    const id = r1.json<{ id: string }>().id;

    const daftar = await app.inject({ method: "GET", url: "/api/admin/promo", headers: admin });
    const d = daftar.json<{
      konfigurasi: { batasBawahBp: number };
      diskon: { id: string; nilaiBp: number; versi: string; aktif: boolean }[];
    }>();
    expect(d.konfigurasi.batasBawahBp).toBe(500);
    const a = d.diskon.find((x) => x.id === id);
    expect(a).toMatchObject({ nilaiBp: 750, aktif: true });

    const nonaktif = await app.inject({
      method: "PATCH",
      url: `/api/admin/promo/diskon/${id}/status`,
      headers: admin,
      payload: {
        aktif: false,
        versiSebelum: a?.versi,
        alasan: "Hentikan promo",
        kodeTotp: totp(rahasiaAdmin),
      },
    });
    expect(nonaktif.statusCode).toBe(200);
    const lagi = await app.inject({
      method: "PATCH",
      url: `/api/admin/promo/diskon/${id}/status`,
      headers: admin,
      payload: {
        aktif: true,
        versiSebelum: a?.versi,
        alasan: "Versi lama",
        kodeTotp: totp(rahasiaAdmin),
      },
    });
    expect(lagi.statusCode).toBe(409);

    const g = await app.inject({
      method: "POST",
      url: "/api/admin/promo/gratis-ongkir",
      headers: admin,
      payload: {
        nama: "Gratis ongkir integrasi",
        minimalBelanjaRp: 50_000,
        zonaId: null,
        level: null,
        berlakuMulai: MULAI,
        berlakuSampai: SAMPAI,
        subsidiJenis: "MAKS",
        subsidiMaksRp: 10_000,
        kuota: null,
        maksPerAkun: null,
        aktif: true,
        alasan: "Gratis ongkir uji",
        kodeTotp: totp(rahasiaAdmin),
      },
    });
    expect(g.statusCode).toBe(201);

    const log = await app.inject({
      method: "GET",
      url: `/api/admin/log?entitasJenis=aturan_diskon&entitasId=${id}`,
      headers: owner,
    });
    expect(log.json<{ log: unknown[] }>().log).toHaveLength(2);
    const audit = await q(
      "SELECT jenis FROM log_audit WHERE jenis LIKE 'PROMO_%' OR jenis LIKE 'KONFIGURASI_PROMO%' ORDER BY id",
    );
    expect(audit.map((x) => x["jenis"])).toEqual([
      "KONFIGURASI_PROMO_DIUBAH",
      "PROMO_DISKON_DIBUAT",
      "PROMO_DISKON_DIUBAH",
      "PROMO_GRATIS_ONGKIR_DIBUAT",
    ]);
    const la = await q(
      `SELECT izin_kode, alasan FROM log_admin WHERE entitas_jenis = 'konfigurasi'`,
    );
    expect(la).toEqual([{ izin_kode: "konfigurasi.ubah", alasan: "Isi β sesuai K-16" }]);
    const gagal = await q(
      "SELECT data->>'alasan' AS alasan FROM log_audit WHERE jenis = 'TINDAKAN_TOTP_GAGAL'",
    );
    expect(gagal).toEqual([{ alasan: "TOTP_SALAH" }]);
  }, 60_000);

  it("admin tanpa izin promo.ubah (dicabut dari peran) → 403", async () => {
    await q("DELETE FROM peran_izin WHERE peran_kode = 'admin' AND izin_kode = 'promo.ubah'");
    const admin = await masuk("+6281300000733", rahasiaAdmin);
    const r = await app.inject({ method: "GET", url: "/api/admin/promo", headers: admin });
    expect(r.statusCode).toBe(403);
  });
});
