// Tes integrasi T-034 terhadap PostgreSQL NYATA: rute /api/admin/cod* (login kata sandi + TOTP, izin dari seed DB)
// dan GET /api/cod/saya (pembeli). Tanpa sesi / CSRF / izin / TOTP ulang → ditolak tanpa efek; cabut manual &
// nilai KPI tercatat; cari HP hanya dengan pii.lihat; akun belum layak tidak menerima batas/hitungan.
// SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatRepoAdminCod,
  buatRepoAdminKatalog,
  buatRepoAuthAdmin,
  buatRepoCodPembeli,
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
const SANDI = "kata-sandi-integrasi-cod";
const ORIGIN = "https://nekat.contoh";

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

describe.skipIf(!URL_ADMIN)("panel COD T-034 (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_cod_api_${randomBytes(4).toString("hex")}`;
  let jam = new Date();
  let app: ReturnType<typeof buatApp>;
  const repoAuth = () => buatRepoAuthAdmin(db);
  const rahasiaOwner = buatRahasiaTotp();
  const rahasiaAdmin = buatRahasiaTotp();
  type Header = Record<string, string>;
  let owner: Header = {};
  let adm: Header = {};
  let nomor = 81500000000 + Math.floor(Math.random() * 100_000) * 10;

  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;

  const totp = (rahasia: Buffer) => {
    jam = new Date(jam.getTime() + 31_000);
    return kodeTotp(rahasia, langkahTotp(jam));
  };

  async function masuk(hp: string, rahasia: Buffer): Promise<Header> {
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
      payload: { kode: totp(rahasia) },
    });
    expect(r2.statusCode).toBe(200);
    return {
      cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
      "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
      origin: ORIGIN,
    };
  }

  async function akun(): Promise<{ id: string; hp: string }> {
    const hp = `+62${String(nomor++)}`;
    const r = await q(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
       VALUES ($1, $2, 1, now()) RETURNING id`,
      [hp, randomBytes(16)],
    );
    return { id: String(r[0]?.["id"]), hp };
  }

  /** Akun LAYAK seperti job T-042: baris netral, lalu per minggu log → UPDATE (satu transaksi). */
  async function akunLayak() {
    const a = await akun();
    const langkah = (m: number) => `
      INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum, minggu_sesudah, minggu_mulai, ambang_id)
        SELECT '${a.id}', 'EVALUASI_MINGGUAN', false, ${String(m === 3)}, ${String(m - 1)}, ${String(m)},
               DATE '2026-11-16' + ${String(m * 7)}, id
          FROM ambang_kpi_cod WHERE sumber = 'BAWAAN_KEPUTUSAN';
      UPDATE status_cod SET minggu_lolos_berturut = ${String(m)}, aktif = ${String(m === 3)} WHERE akun_id = '${a.id}';`;
    const c = await db.$client.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO status_cod (akun_id) VALUES ('${a.id}'); ${langkah(1)} ${langkah(2)} ${langkah(3)}`,
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }
    return a;
  }

  const minta = (h: Header | null, method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({
      method,
      url,
      headers: h ?? { origin: ORIGIN },
      ...(payload ? { payload } : {}),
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
    for (const [hp, peran, rahasia] of [
      ["+6281300000934", "owner", rahasiaOwner],
      ["+6281300000935", "admin", rahasiaAdmin],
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
    // Peran `admin` uji TANPA pii.lihat: HP disembunyikan & cari HP ditolak.
    await q(`DELETE FROM peran_izin WHERE peran_kode = 'admin' AND izin_kode = 'pii.lihat'`);
    app = buatApp({
      logger: false,
      cod: {
        repo: buatRepoCodPembeli(db),
        // Pengganti sesi T-016 HANYA untuk tes.
        autentikasi: (req) => {
          const h = req.headers["x-uji-akun"];
          return Promise.resolve(typeof h === "string" ? { akunId: h } : null);
        },
      },
      admin: {
        auth: new LayananAuthAdmin({
          repo: repoAuth(),
          konfig: KONFIG_UJI,
          sekarang: () => jam,
          scrypt: SCRYPT_UJI,
        }),
        katalog: buatRepoAdminKatalog(db),
        cod: buatRepoAdminCod(db),
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
      },
    });
    owner = await masuk("+6281300000934", rahasiaOwner);
    adm = await masuk("+6281300000935", rahasiaAdmin);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("pembeli: tanpa sesi 401; belum layak → tersedia false tanpa batas; layak → batas Rp500.000; no-store", async () => {
    expect((await app.inject({ method: "GET", url: "/api/cod/saya" })).statusCode).toBe(401);
    const biasa = await akun();
    const r1 = await app.inject({
      method: "GET",
      url: "/api/cod/saya",
      headers: { "x-uji-akun": biasa.id },
    });
    expect(r1.json()).toEqual({ tersedia: false, batasRp: null });
    expect(r1.headers["cache-control"]).toBe("no-store");
    const layak = await akunLayak();
    const r2 = await app.inject({
      method: "GET",
      url: "/api/cod/saya",
      headers: { "x-uji-akun": layak.id },
    });
    expect(r2.json()).toEqual({ tersedia: true, batasRp: 500_000 });
  });

  it("cabut: tanpa sesi 401, tanpa CSRF 403, TOTP salah 403, tanpa izin 403, tanpa alasan 400 — semuanya tanpa efek", async () => {
    const a = await akunLayak();
    const url = `/api/admin/cod/akun/${a.id}/cabut`;
    const d = await minta(owner, "GET", `/api/admin/cod/akun/${a.id}`);
    const versi = d.json<{ akun: { versi: string } }>().akun.versi;
    const body = { versiSebelum: versi, alasan: "uji tolak", kodeTotp: "000000" };
    expect((await minta(null, "POST", url, body)).statusCode).toBe(401);
    const tanpaCsrf = await minta(
      { cookie: owner["cookie"] ?? "", origin: ORIGIN },
      "POST",
      url,
      body,
    );
    expect(tanpaCsrf.json<{ kode: string }>().kode).toBe("CSRF_TIDAK_VALID");
    const salah = await minta(owner, "POST", url, body);
    expect(salah.statusCode).toBe(403);
    expect(salah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    expect(
      (await minta(owner, "POST", url, { versiSebelum: versi, kodeTotp: "000000" })).statusCode,
    ).toBe(400);
    expect((await minta(owner, "POST", url, { ...body, alasan: "  " })).statusCode).toBe(400);
    await q(`DELETE FROM peran_izin WHERE peran_kode = 'admin' AND izin_kode = 'cod.cabut'`);
    const tanpaIzin = await minta(adm, "POST", url, { ...body, kodeTotp: totp(rahasiaAdmin) });
    expect(tanpaIzin.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    await q(`INSERT INTO peran_izin (peran_kode, izin_kode) VALUES ('admin', 'cod.cabut')`);
    expect(
      await q(`SELECT aktif, minggu_lolos_berturut FROM status_cod WHERE akun_id = $1`, [a.id]),
    ).toEqual([{ aktif: true, minggu_lolos_berturut: 3 }]);
  });

  it("cabut berhasil (TOTP baru) → nonaktif, tercatat; TOTP yang sama tidak bisa dipakai ulang; versi lama → 409", async () => {
    const a = await akunLayak();
    const d = await minta(owner, "GET", `/api/admin/cod/akun/${a.id}`);
    expect(d.json<{ bolehCabut: boolean }>().bolehCabut).toBe(true);
    const versi = d.json<{ akun: { versi: string } }>().akun.versi;
    const kode = totp(rahasiaOwner);
    const r = await minta(owner, "POST", `/api/admin/cod/akun/${a.id}/cabut`, {
      versiSebelum: versi,
      alasan: "Penolakan barang berulang",
      kodeTotp: kode,
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ aktif: false, mingguLolosBerturut: 0 });
    // Kode TOTP sama untuk akun lain yang sah → ditolak (sekali pakai).
    const b = await akunLayak();
    const versiB = (await minta(owner, "GET", `/api/admin/cod/akun/${b.id}`)).json<{
      akun: { versi: string };
    }>().akun.versi;
    const ulang = await minta(owner, "POST", `/api/admin/cod/akun/${b.id}/cabut`, {
      versiSebelum: versiB,
      alasan: "ulang",
      kodeTotp: kode,
    });
    expect(ulang.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    // Versi lama dengan TOTP baru → 409 KONFLIK.
    const lama = await minta(owner, "POST", `/api/admin/cod/akun/${a.id}/cabut`, {
      versiSebelum: versi,
      alasan: "ulang",
      kodeTotp: totp(rahasiaOwner),
    });
    expect(lama.statusCode).toBe(409);
    const detail = await minta(owner, "GET", `/api/admin/cod/akun/${a.id}`);
    const j = detail.json<{
      akun: { kategori: string; alasanCabut: string; log: { jenis: string }[]; hpSamar: string };
      bolehCabut: boolean;
    }>();
    expect(j.akun.kategori).toBe("DICABUT_MANUAL");
    expect(j.akun.alasanCabut).toBe("Penolakan barang berulang");
    expect(j.akun.log[0]?.jenis).toBe("CABUT_MANUAL");
    expect(j.akun.hpSamar).toMatch(/\*/);
    expect(j.bolehCabut).toBe(false);
    // Akun tidak aktif & hitungan 0 → 422 (tidak ada yang dicabut).
    const kosong = await minta(owner, "POST", `/api/admin/cod/akun/${a.id}/cabut`, {
      versiSebelum: (await minta(owner, "GET", `/api/admin/cod/akun/${a.id}`)).json<{
        akun: { versi: string };
      }>().akun.versi,
      alasan: "tidak ada",
      kodeTotp: totp(rahasiaOwner),
    });
    expect(kosong.statusCode).toBe(422);
    // Log admin terlihat lewat /log dengan filter entitas.
    const log = await minta(
      owner,
      "GET",
      `/api/admin/log?entitasJenis=status_cod&entitasId=${a.id}`,
    );
    expect(log.json<{ log: { alasan: string }[] }>().log[0]?.alasan).toBe(
      "Penolakan barang berulang",
    );
    // Pembeli tidak lagi melihat COD.
    const s = await app.inject({
      method: "GET",
      url: "/api/cod/saya",
      headers: { "x-uji-akun": a.id },
    });
    expect(s.json()).toEqual({ tersedia: false, batasRp: null });
  });

  it("T-072 K-53 blokir: izin cod.blokir + TOTP + alasan; blokir akun LAYAK → nonaktif & pembeli tanpa COD; sama → 422; cs tanpa izin → 403", async () => {
    const a = await akunLayak();
    const url = `/api/admin/cod/akun/${a.id}/blokir`;
    const d0 = await minta(adm, "GET", `/api/admin/cod/akun/${a.id}`);
    expect(d0.json<{ bolehBlokir: boolean }>().bolehBlokir).toBe(true);
    const versi = d0.json<{ akun: { versi: string } }>().akun.versi;
    // Tanpa alasan → 400; TOTP salah → 403 tanpa efek.
    expect(
      (await minta(adm, "POST", url, { versiSebelum: versi, blokir: true, kodeTotp: "000000" }))
        .statusCode,
    ).toBe(400);
    const salah = await minta(adm, "POST", url, {
      versiSebelum: versi,
      blokir: true,
      alasan: "uji",
      kodeTotp: "000000",
    });
    expect(salah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    // Izin dicabut dari peran → 403 TANPA_IZIN (sebelum TOTP).
    await q(`DELETE FROM peran_izin WHERE peran_kode = 'admin' AND izin_kode = 'cod.blokir'`);
    const tanpa = await minta(adm, "POST", url, {
      versiSebelum: versi,
      blokir: true,
      alasan: "uji",
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(tanpa.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    expect(
      (await minta(adm, "GET", `/api/admin/cod/akun/${a.id}`)).json<{ bolehBlokir: boolean }>()
        .bolehBlokir,
    ).toBe(false);
    await q(`INSERT INTO peran_izin (peran_kode, izin_kode) VALUES ('admin', 'cod.blokir')`);
    const ok = await minta(adm, "POST", url, {
      versiSebelum: versi,
      blokir: true,
      alasan: "Penipuan COD berulang",
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ aktif: false, mingguLolosBerturut: 0, blokirCod: true });
    const d = (await minta(owner, "GET", `/api/admin/cod/akun/${a.id}`)).json<{
      akun: { kategori: string; blokirCod: boolean; alasanBlokir: string; versi: string };
    }>();
    expect(d.akun).toMatchObject({
      kategori: "DIBLOKIR",
      blokirCod: true,
      alasanBlokir: "Penipuan COD berulang",
    });
    // Blokir lagi → 422 sebelum TOTP dipakai.
    const sama = await minta(adm, "POST", url, {
      versiSebelum: d.akun.versi,
      blokir: true,
      alasan: "lagi",
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(sama.statusCode).toBe(422);
    const s = await app.inject({
      method: "GET",
      url: "/api/cod/saya",
      headers: { "x-uji-akun": a.id },
    });
    expect(s.json()).toEqual({ tersedia: false, batasRp: null });
    // Daftar kategori DIBLOKIR memuat akun ini.
    const daftar = await minta(owner, "GET", "/api/admin/cod?kategori=DIBLOKIR");
    expect(daftar.json<{ akun: { akunId: string }[] }>().akun.map((x) => x.akunId)).toContain(a.id);
    // Lepas blokir oleh owner.
    const lepas = await minta(owner, "POST", url, {
      versiSebelum: d.akun.versi,
      blokir: false,
      alasan: "Sudah klarifikasi",
      kodeTotp: totp(rahasiaOwner),
    });
    expect(lepas.json()).toMatchObject({ blokirCod: false, aktif: false });
  });

  it("prasyarat dicek SEBELUM TOTP dipakai: versi lama 409 / tidak ada yang dicabut 422 / akun tak ada 404, kode TOTP tetap bisa dipakai", async () => {
    const a = await akunLayak();
    const versi = (await minta(owner, "GET", `/api/admin/cod/akun/${a.id}`)).json<{
      akun: { versi: string };
    }>().akun.versi;
    const kode = totp(rahasiaOwner);
    const url = `/api/admin/cod/akun/${a.id}/cabut`;
    expect(
      (await minta(owner, "POST", url, { versiSebelum: "1", alasan: "uji", kodeTotp: kode }))
        .statusCode,
    ).toBe(409);
    expect(
      (
        await minta(
          owner,
          "POST",
          "/api/admin/cod/akun/0190f1a2-0000-7000-8000-00000000dead/cabut",
          {
            versiSebelum: "0",
            alasan: "uji",
            kodeTotp: kode,
          },
        )
      ).statusCode,
    ).toBe(404);
    const biasa = await akun();
    expect(
      (
        await minta(owner, "POST", `/api/admin/cod/akun/${biasa.id}/cabut`, {
          versiSebelum: "0",
          alasan: "uji",
          kodeTotp: kode,
        })
      ).statusCode,
    ).toBe(422);
    const ok = await minta(owner, "POST", url, {
      versiSebelum: versi,
      alasan: "uji sah",
      kodeTotp: kode,
    });
    expect(ok.statusCode).toBe(200);
  });

  it("daftar: admin tanpa pii.lihat → HP null & cari HP 403; owner bisa cari HP persis", async () => {
    const a = await akunLayak();
    const daftar = await minta(adm, "GET", "/api/admin/cod?kategori=LAYAK&perHalaman=100");
    const j = daftar.json<{
      akun: { akunId: string; hpSamar: string | null }[];
      bolehCariHp: boolean;
    }>();
    expect(j.bolehCariHp).toBe(false);
    expect(j.akun.some((x) => x.akunId === a.id)).toBe(true);
    expect(j.akun.every((x) => x.hpSamar === null)).toBe(true);
    expect(daftar.body).not.toContain(a.hp);
    const cariAdm = await minta(adm, "POST", "/api/admin/cod/cari", { hp: a.hp });
    expect(cariAdm.statusCode).toBe(403);
    // Cari lewat query tidak lagi dikenali (nomor HP tidak boleh masuk URL, CWE-598).
    expect(
      (await minta(owner, "GET", `/api/admin/cod?hp=${encodeURIComponent(a.hp)}`)).statusCode,
    ).toBe(400);
    const cari = await minta(owner, "POST", "/api/admin/cod/cari", { hp: a.hp });
    expect(cari.json<{ total: number; akun: { akunId: string }[] }>()).toMatchObject({
      total: 1,
      akun: [{ akunId: a.id }],
    });
    expect(cari.body).not.toContain(a.hp);
    expect((await minta(owner, "POST", "/api/admin/cod/cari", { hp: "0812" })).statusCode).toBe(
      400,
    );
  });

  it("nilai KPI: bawaan = usulan §2; simpan versi baru (TOTP + alasan); versi lama → 409; isian tak valid → 400", async () => {
    const p = await minta(owner, "GET", "/api/admin/cod/ambang");
    const j = p.json<{
      berlaku: { id: string; sumber: string; minSuksesBp: number };
      batasRp: number;
      bolehUbah: boolean;
    }>();
    expect(j.berlaku).toMatchObject({ sumber: "BAWAAN_KEPUTUSAN", minSuksesBp: 9500 });
    expect(j.batasRp).toBe(500_000);
    expect(j.bolehUbah).toBe(true);
    const isi = {
      versiSebelumId: j.berlaku.id,
      minPesananSelesai: 2,
      minSuksesBp: 9000,
      maksPenolakan: 0,
      maksBatalSetelahKirim: 0,
      alasan: "Evaluasi pilot minggu pertama",
    };
    expect(
      (
        await minta(owner, "POST", "/api/admin/cod/ambang", {
          ...isi,
          minSuksesBp: 10_001,
          kodeTotp: totp(rahasiaOwner),
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (await minta(owner, "POST", "/api/admin/cod/ambang", { ...isi, kodeTotp: "000000" })).json<{
        kode: string;
      }>().kode,
    ).toBe("TOTP_TIDAK_VALID");
    const ok = await minta(owner, "POST", "/api/admin/cod/ambang", {
      ...isi,
      kodeTotp: totp(rahasiaOwner),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      sumber: "ADMIN",
      minSuksesBp: 9000,
      dibuatOlehNama: "Uji owner",
    });
    // CD-01 (DIPUTUSKAN 24 Des 2026 sementara): admin tidak boleh mengubah nilai KPI (owner saja).
    const admUbah = await minta(adm, "POST", "/api/admin/cod/ambang", {
      ...isi,
      kodeTotp: totp(rahasiaAdmin),
    });
    expect(admUbah.statusCode).toBe(403);
    expect(
      (await minta(adm, "GET", "/api/admin/cod/ambang")).json<{ bolehUbah: boolean }>().bolehUbah,
    ).toBe(false);
    const konflik = await minta(owner, "POST", "/api/admin/cod/ambang", {
      ...isi,
      kodeTotp: totp(rahasiaOwner),
    });
    expect(konflik.statusCode).toBe(409);
    const p2 = await minta(owner, "GET", "/api/admin/cod/ambang");
    expect(p2.json<{ riwayat: unknown[] }>().riwayat).toHaveLength(2);
    expect(
      await q(`SELECT izin_kode FROM log_admin WHERE entitas_jenis = 'ambang_kpi_cod'`),
    ).toEqual([{ izin_kode: "cod.ambang_ubah" }]);
  });
});
