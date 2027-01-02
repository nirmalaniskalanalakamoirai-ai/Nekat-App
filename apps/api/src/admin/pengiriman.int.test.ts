// Tes integrasi T-040 panel "Picking & antar" terhadap PostgreSQL NYATA lewat HTTP (login kata sandi + TOTP,
// izin dari seed + migrasi 0017): IDOR paket lintas slot, kontak/alamat hanya untuk pii.lihat dan setiap
// unduhan tercatat, status kirim maju + WA + log. SEMUA DATA FIKTIF.
import { randomBytes, randomUUID } from "node:crypto";
import {
  buatDb,
  buatRepoAdminKatalog,
  buatRepoAdminPengiriman,
  buatRepoAuthAdmin,
  buatRepoPengirimanWorker,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
} from "@nekat/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "../../../../packages/db/src/repo/fixture-grup-admin.test-util.js";
import {
  ALAMAT_UJI,
  grupTerkunciUji,
  terimaSemuaPicking,
} from "../../../../packages/db/src/repo/fixture-pengiriman.test-util.js";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI } from "./palsu.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-integrasi-kirim";
const ORIGIN = "https://nekat.contoh";

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

describe.skipIf(!URL_ADMIN)("panel picking & antar T-040 (PostgreSQL nyata)", () => {
  let db: Db;
  let fx: FixtureGrupAdmin;
  const namaDb = `nekat_uji_kirim_api_${randomBytes(4).toString("hex")}`;
  let jam = new Date();
  let app: ReturnType<typeof buatApp>;
  const rahasiaOwner = buatRahasiaTotp();
  const rahasiaAdmin = buatRahasiaTotp();
  const rahasiaCs = buatRahasiaTotp();
  let cs: Record<string, string> = {};
  type Header = Record<string, string>;
  let owner: Header = {};
  let adm: Header = {};
  let slotA = "";
  let slotB = "";
  let grupA = "";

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
    const r2 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk/totp",
      headers: {
        cookie: `${COOKIE_PRA}=${cookieDari(r1.headers["set-cookie"], COOKIE_PRA)}`,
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

  const paket = (grupId: string) =>
    fx.q(
      `SELECT id, status, cara_kirim, (extract(epoch from diubah_pada) * 1000000)::bigint::text AS versi
         FROM paket WHERE grup_id = $1 ORDER BY nomor`,
      [grupId],
    );

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    fx = await siapkanFixtureGrupAdmin(db, {
      cutOff: new Date(Date.now() - 86_400_000),
      awalan: randomBytes(3).toString("hex"),
    });
    for (const [hp, peran, rahasia] of [
      ["+6281300000840", "owner", rahasiaOwner],
      ["+6281300000841", "admin", rahasiaAdmin],
      ["+6281300000842", "cs", rahasiaCs],
    ] as const) {
      await buatAdminBaru(
        buatRepoAuthAdmin(db),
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
    // Peran `admin` uji TANPA pii.lihat: daftar antar hanya tanpa kontak.
    await fx.q(`DELETE FROM peran_izin WHERE peran_kode = 'admin' AND izin_kode = 'pii.lihat'`);
    await fx.q(`UPDATE armada SET kapasitas_gram = 50000, aktif = true WHERE kode = 'PICKUP'`);
    slotA = await fx.buatSlot();
    slotB = await fx.buatSlot();
    grupA = (await grupTerkunciUji(fx, slotA, [{}, {}, {}], { antarRumah: [0] })).grupId;
    await grupTerkunciUji(fx, slotB, [{}, {}, {}]);
    await terimaSemuaPicking(db);
    await buatRepoPengirimanWorker(db).bangunDaftarAntar(slotA, fx.id["gudang"] ?? "", new Date());
    app = buatApp({
      logger: false,
      admin: {
        auth: new LayananAuthAdmin({
          repo: buatRepoAuthAdmin(db),
          konfig: KONFIG_UJI,
          sekarang: () => jam,
          scrypt: SCRYPT_UJI,
        }),
        katalog: buatRepoAdminKatalog(db),
        pengiriman: buatRepoAdminPengiriman(db),
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
      },
    });
    owner = await masuk("+6281300000840", rahasiaOwner);
    adm = await masuk("+6281300000841", rahasiaAdmin);
    cs = await masuk("+6281300000842", rahasiaCs);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("izin dari migrasi/seed: owner & admin punya pengiriman.*; tanpa sesi → 401", async () => {
    const izin = await fx.q(
      `SELECT peran_kode, izin_kode FROM peran_izin WHERE izin_kode LIKE 'pengiriman.%' ORDER BY 1, 2`,
    );
    expect(izin.map((r) => `${String(r["peran_kode"])}:${String(r["izin_kode"])}`)).toEqual([
      "admin:pengiriman.lihat",
      "admin:pengiriman.retur",
      "admin:pengiriman.serah_kode",
      "admin:pengiriman.ubah_status",
      "admin:pengiriman.unduh_kontak",
      // T-072 AG-01: cs hanya lihat; operasional_senior = izin admin.
      "cs:pengiriman.lihat",
      // T-078b (MG-03): operasional_gudang tanpa retur; dibatasi cakupan gudang.
      "operasional_gudang:pengiriman.lihat",
      "operasional_gudang:pengiriman.serah_kode",
      "operasional_gudang:pengiriman.ubah_status",
      "operasional_gudang:pengiriman.unduh_kontak",
      "operasional_senior:pengiriman.lihat",
      "operasional_senior:pengiriman.retur",
      "operasional_senior:pengiriman.serah_kode",
      "operasional_senior:pengiriman.ubah_status",
      "operasional_senior:pengiriman.unduh_kontak",
      "owner:pengiriman.lihat",
      "owner:pengiriman.retur",
      "owner:pengiriman.serah_kode",
      "owner:pengiriman.ubah_status",
      "owner:pengiriman.unduh_kontak",
    ]);
    const r = await app.inject({
      method: "GET",
      url: `/api/admin/pengiriman/slot/${slotA}`,
      headers: { origin: ORIGIN },
    });
    expect(r.statusCode).toBe(401);
  });

  it("detail slot tanpa PII; unduh kontak hanya pii.lihat (admin 403, owner 200) dan tercatat", async () => {
    const d = await app.inject({
      method: "GET",
      url: `/api/admin/pengiriman/slot/${slotA}`,
      headers: adm,
    });
    expect(d.statusCode).toBe(200);
    expect(d.body).not.toContain(ALAMAT_UJI.alamatTeks);
    expect(d.body).not.toMatch(/\+62\d/);
    const isi = d.json<{
      paket: unknown[];
      daftarAntar: { versi: number } | null;
      bolehKontak: boolean;
    }>();
    expect(isi.paket).toHaveLength(3);
    expect(isi.daftarAntar?.versi).toBe(1);
    expect(isi.bolehKontak).toBe(false);

    const tolak = await app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slotA}/antar/unduh`,
      headers: adm,
      payload: { format: "csv", kontak: true },
    });
    expect(tolak.statusCode).toBe(403);
    const tanpa = await app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slotA}/antar/unduh`,
      headers: adm,
      payload: { format: "csv" },
    });
    expect(tanpa.statusCode).toBe(200);
    expect(tanpa.body).not.toContain(ALAMAT_UJI.alamatTeks);
    // Owner ber-pii.lihat tetap butuh TOTP ulang (PK-07); tanpa kode → 403 tanpa log.
    const tanpaTotp = await app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slotA}/antar/unduh`,
      headers: owner,
      payload: { format: "csv", kontak: true },
    });
    expect(tanpaTotp.statusCode).toBe(403);
    expect(tanpaTotp.json<{ kode: string }>().kode).toBe("TOTP_WAJIB");
    const dengan = await app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slotA}/antar/unduh`,
      headers: owner,
      payload: { format: "csv", kontak: true, kodeTotp: totp(rahasiaOwner) },
    });
    expect(dengan.statusCode).toBe(200);
    expect(dengan.body).toContain(ALAMAT_UJI.alamatTeks);
    // Hanya satu baris (antar rumah) memuat HP; serah drop point tidak.
    expect(dengan.body.match(/\+62\d+/g)).toHaveLength(1);
    const log = await fx.q(
      `SELECT izin_kode, sesudah->>'kontak' AS kontak FROM log_admin
        WHERE entitas_jenis = 'daftar_antar' AND entitas_id = $1 ORDER BY id`,
      [slotA],
    );
    expect(log).toEqual([
      { izin_kode: "pengiriman.lihat", kontak: "false" },
      { izin_kode: "pengiriman.unduh_kontak", kontak: "true" },
    ]);
    // Log tidak menyimpan isi kontak.
    expect(JSON.stringify(await fx.q(`SELECT sesudah FROM log_admin`))).not.toContain(
      ALAMAT_UJI.alamatTeks,
    );
  });

  it("T-072 AG-06: kontak penuh 1 paket — pii.lihat + TOTP + alasan; IDOR slot → 404; tercatat tanpa PII", async () => {
    const semua = await paket(grupA);
    const rumah = semua.find((x) => x["cara_kirim"] === "ANTAR_RUMAH");
    const dp = semua.find((x) => x["cara_kirim"] === "DROP_POINT");
    const url = (slot: string, id: unknown) =>
      `/api/admin/pengiriman/slot/${slot}/paket/${String(id)}/kontak`;
    const tanpaIzin = await app.inject({
      method: "POST",
      url: url(slotA, rumah?.["id"]),
      headers: adm,
      payload: { alasan: "uji", kodeTotp: totp(rahasiaAdmin) },
    });
    expect(tanpaIzin.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    const tanpaTotp = await app.inject({
      method: "POST",
      url: url(slotA, rumah?.["id"]),
      headers: owner,
      payload: { alasan: "uji" },
    });
    expect(tanpaTotp.statusCode).toBe(400);
    const idor = await app.inject({
      method: "POST",
      url: url(slotB, rumah?.["id"]),
      headers: owner,
      payload: { alasan: "uji idor", kodeTotp: totp(rahasiaOwner) },
    });
    expect(idor.statusCode).toBe(404);
    const ok = await app.inject({
      method: "POST",
      url: url(slotA, rumah?.["id"]),
      headers: owner,
      payload: { alasan: "Kurir tidak menemukan rumah", kodeTotp: totp(rahasiaOwner) },
    });
    expect(ok.statusCode).toBe(200);
    const k = ok.json<{ kontak: { hp: string; alamat: string; caraKirim: string } }>().kontak;
    expect(k.alamat).toBe(ALAMAT_UJI.alamatTeks);
    expect(k.hp).toMatch(/^\+62\d+$/);
    // Drop point: tanpa alamat, nama & HP tetap (CS menghubungi pembeli).
    const okDp = await app.inject({
      method: "POST",
      url: url(slotA, dp?.["id"]),
      headers: owner,
      payload: { alasan: "Paket belum diambil", kodeTotp: totp(rahasiaOwner) },
    });
    expect(okDp.json<{ kontak: { alamat: string | null } }>().kontak.alamat).toBeNull();
    const log = await fx.q(
      `SELECT entitas_id, izin_kode, sesudah FROM log_admin WHERE entitas_jenis = 'paket' ORDER BY id`,
    );
    expect(log.map((l) => l["entitas_id"])).toEqual([rumah?.["id"], dp?.["id"]]);
    expect(log[0]).toMatchObject({
      izin_kode: "pii.lihat",
      sesudah: {
        tindakan: "KONTAK_PENUH_DITAMPILKAN",
        kolom: ["nama", "hp", "alamat", "patokan", "catatanKurir"],
      },
    });
    expect(JSON.stringify(log)).not.toContain(k.hp.slice(3));
    expect(JSON.stringify(log)).not.toContain(ALAMAT_UJI.alamatTeks);
  });

  it("T-072 review: cs (pii.lihat tanpa pengiriman.unduh_kontak) → unduh/cetak berkontak 403; tombol per paket 200", async () => {
    const d = await app.inject({
      method: "GET",
      url: `/api/admin/pengiriman/slot/${slotA}`,
      headers: cs,
    });
    expect(d.json<{ bolehKontak: boolean; bolehKontakPerPaket: boolean }>()).toMatchObject({
      bolehKontak: false,
      bolehKontakPerPaket: true,
    });
    for (const format of ["csv", "cetak"] as const) {
      const r = await app.inject({
        method: "POST",
        url: `/api/admin/pengiriman/slot/${slotA}/antar/unduh`,
        headers: cs,
        payload: { format, kontak: true, kodeTotp: totp(rahasiaCs) },
      });
      expect(r.statusCode).toBe(403);
      expect(r.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
      expect(r.body).not.toContain(ALAMAT_UJI.alamatTeks);
    }
    // Tanpa kontak tetap boleh (pengiriman.lihat).
    const tanpa = await app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slotA}/antar/unduh`,
      headers: cs,
      payload: { format: "csv" },
    });
    expect(tanpa.statusCode).toBe(200);
    expect(tanpa.body).not.toContain(ALAMAT_UJI.alamatTeks);
    const rumah = (await paket(grupA)).find((x) => x["cara_kirim"] === "ANTAR_RUMAH");
    const satu = await app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slotA}/paket/${String(rumah?.["id"])}/kontak`,
      headers: cs,
      payload: { alasan: "Pembeli menelepon CS", kodeTotp: totp(rahasiaCs) },
    });
    expect(satu.statusCode).toBe(200);
    expect(satu.json<{ kontak: { alamat: string } }>().kontak.alamat).toBe(ALAMAT_UJI.alamatTeks);
    // IDOR per paket: 404 SEBELUM kode TOTP dipakai → kode yang sama masih sah setelahnya.
    const kode = totp(rahasiaCs);
    const idor = await app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slotB}/paket/${String(rumah?.["id"])}/kontak`,
      headers: cs,
      payload: { alasan: "uji idor", kodeTotp: kode },
    });
    expect(idor.statusCode).toBe(404);
    const lagi = await app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slotA}/paket/${String(rumah?.["id"])}/kontak`,
      headers: cs,
      payload: { alasan: "uji kode belum terpakai", kodeTotp: kode },
    });
    expect(lagi.statusCode).toBe(200);
  });

  it("IDOR: paket slot A lewat URL slot B → 404 tanpa efek; slot tak dikenal → 404", async () => {
    const [p] = await paket(grupA);
    const r = await app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slotB}/paket/${String(p?.["id"])}/status`,
      headers: owner,
      payload: { ke: "DIKIRIM", versiSebelum: String(p?.["versi"]), alasan: "uji idor" },
    });
    expect(r.statusCode).toBe(404);
    expect((await paket(grupA))[0]?.["status"]).toBe("DIKEMAS");
    const acak = "0190f1a2-0000-7000-8000-00000000dead";
    expect(
      (
        await app.inject({
          method: "GET",
          url: `/api/admin/pengiriman/slot/${acak}`,
          headers: owner,
        })
      ).statusCode,
    ).toBe(404);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/admin/pengiriman/slot/${acak}/antar/unduh`,
          headers: owner,
          payload: { format: "csv" },
        })
      ).statusCode,
    ).toBe(404);
  });

  it("ubah status lewat HTTP: maju 200 + WA + log; mundur 422; versi lama 409", async () => {
    const [p] = await paket(grupA);
    const url = `/api/admin/pengiriman/slot/${slotA}/paket/${String(p?.["id"])}/status`;
    const ok = await app.inject({
      method: "POST",
      url,
      headers: adm,
      payload: { ke: "DIKIRIM", versiSebelum: String(p?.["versi"]), alasan: "kurir berangkat" },
    });
    expect(ok.statusCode).toBe(200);
    const lama = await app.inject({
      method: "POST",
      url,
      headers: adm,
      payload: { ke: "DITERIMA", versiSebelum: String(p?.["versi"]), alasan: "uji versi" },
    });
    expect(lama.statusCode).toBe(409);
    const [p2] = await paket(grupA);
    const mundur = await app.inject({
      method: "POST",
      url,
      headers: adm,
      payload: { ke: "DIKEMAS", versiSebelum: String(p2?.["versi"]), alasan: "uji mundur" },
    });
    expect(mundur.statusCode).toBe(422);
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM outbox WHERE jenis = 'WA' AND payload->>'template' = 'pesanan_diantar'
           AND payload->'ref'->>'id' = $1`,
        [String(p?.["id"])],
      ),
    ).toBe(1);
    const [l] = await fx.q(
      `SELECT izin_kode, alasan, sebelum->>'status' AS dari, sesudah->>'status' AS ke FROM log_admin
        WHERE entitas_jenis = 'paket' AND entitas_id = $1`,
      [String(p?.["id"])],
    );
    expect(l).toEqual({
      izin_kode: "pengiriman.ubah_status",
      alasan: "kurir berangkat",
      dari: "DIKEMAS",
      ke: "DIKIRIM",
    });
  });

  it("AL-02 verifikasi titik: hanya antar rumah; versi; IDOR slot; idempoten; log_admin + log_audit; kolom daftar antar", async () => {
    const semua = await paket(grupA);
    const antar = semua.find((x) => x["cara_kirim"] === "ANTAR_RUMAH");
    const dp = semua.find((x) => x["cara_kirim"] === "DROP_POINT");
    const url = (slot: string, id: unknown) =>
      `/api/admin/pengiriman/slot/${slot}/paket/${String(id)}/verifikasi-titik`;
    const kirim = (slot: string, id: unknown, terverifikasi: boolean, versi: unknown) =>
      app.inject({
        method: "POST",
        url: url(slot, id),
        headers: adm,
        payload: { terverifikasi, versiSebelum: String(versi) },
      });
    expect((await kirim(slotB, antar?.["id"], true, antar?.["versi"])).statusCode).toBe(404);
    expect((await kirim(slotA, dp?.["id"], true, dp?.["versi"])).statusCode).toBe(422);
    expect((await kirim(slotA, antar?.["id"], true, "1")).statusCode).toBe(409);
    const ok = await kirim(slotA, antar?.["id"], true, antar?.["versi"]);
    expect(ok.statusCode).toBe(200);
    const h = ok.json<{ versi: string; titikDiverifikasiPada: string | null }>();
    expect(h.titikDiverifikasiPada).not.toBeNull();
    // Idempoten: centang lagi (versi apa pun) → tanpa perubahan & tanpa log baru.
    expect((await kirim(slotA, antar?.["id"], true, "1")).json()).toEqual(h);
    const [db1] = await fx.q(
      `SELECT titik_diverifikasi_pada IS NOT NULL AS v, titik_diverifikasi_oleh IS NOT NULL AS o
         FROM paket WHERE id = $1`,
      [antar?.["id"]],
    );
    expect(db1).toEqual({ v: true, o: true });
    // Detail slot memuat tanda; daftar antar (unduh tanpa kontak) memuat kolom verifikasi untuk kurir.
    const d = await app.inject({
      method: "GET",
      url: `/api/admin/pengiriman/slot/${slotA}`,
      headers: adm,
    });
    const pk = d
      .json<{ paket: { id: string; titikDiverifikasiPada: string | null }[] }>()
      .paket.find((x) => x.id === antar?.["id"]);
    expect(pk?.titikDiverifikasiPada).toBe(h.titikDiverifikasiPada);
    const csv = await app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${slotA}/antar/unduh`,
      headers: adm,
      payload: { format: "csv" },
    });
    expect(csv.body.split("\r\n")[0]).toMatch(/,verifikasi_titik$/);
    expect(csv.body).toMatch(/,SUDAH\r\n/);
    // Batalkan tanda (centang dilepas).
    const lepas = await kirim(slotA, antar?.["id"], false, h.versi);
    expect(lepas.statusCode).toBe(200);
    expect(lepas.json<{ titikDiverifikasiPada: null }>().titikDiverifikasiPada).toBeNull();
    const log = await fx.q(
      `SELECT izin_kode, sebelum->>'titikDiverifikasi' AS dari, sesudah->>'titikDiverifikasi' AS ke
         FROM log_admin WHERE entitas_jenis = 'paket' AND entitas_id = $1
          AND sesudah ? 'titikDiverifikasi' ORDER BY id`,
      [antar?.["id"]],
    );
    expect(log).toEqual([
      { izin_kode: "pengiriman.ubah_status", dari: "false", ke: "true" },
      { izin_kode: "pengiriman.ubah_status", dari: "true", ke: "false" },
    ]);
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'PAKET_VERIFIKASI_TITIK' AND ref_id = $1`,
        [String(antar?.["id"])],
      ),
    ).toBe(2);
    // DB: drop point tidak bisa ditandai (CHECK 0034).
    await expect(
      fx.q(
        `UPDATE paket SET titik_diverifikasi_pada = now(),
           titik_diverifikasi_oleh = (SELECT id FROM admin LIMIT 1) WHERE id = $1`,
        [dp?.["id"]],
      ),
    ).rejects.toThrow(/paket_verifikasi_titik_valid/);
  });

  it("tidak diambil (F-28) lewat HTTP: tanpa TOTP 403; TOTP sah → 200, peserta DITERIMA, tanpa WA", async () => {
    const dp = (await paket(grupA)).find(
      (x) => x["cara_kirim"] === "DROP_POINT" && x["status"] === "DIKEMAS",
    );
    const url = `/api/admin/pengiriman/slot/${slotA}/paket/${String(dp?.["id"])}/status`;
    const kirim = async (ke: string, tambahan: object = {}) => {
      const v = (await paket(grupA)).find((x) => x["id"] === dp?.["id"]);
      return app.inject({
        method: "POST",
        url,
        headers: adm,
        payload: { ke, versiSebelum: String(v?.["versi"]), alasan: "uji F-28", ...tambahan },
      });
    };
    expect((await kirim("SIAP_DIAMBIL")).statusCode).toBe(200);
    const tanpa = await kirim("TIDAK_DIAMBIL");
    expect(tanpa.statusCode).toBe(403);
    const salah = await kirim("TIDAK_DIAMBIL", { kodeTotp: "000000" });
    expect(salah.statusCode).toBe(403);
    expect(salah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    const ok = await kirim("TIDAK_DIAMBIL", { kodeTotp: totp(rahasiaAdmin) });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ status: string }>().status).toBe("TIDAK_DIAMBIL");
    const [r] = await fx.q(
      `SELECT pg.status FROM paket p JOIN peserta_grup pg ON pg.id = p.peserta_id WHERE p.id = $1`,
      [String(dp?.["id"])],
    );
    expect(r?.["status"]).toBe("DITERIMA");
    expect(
      await fx.angka(
        `SELECT count(*)::int AS v FROM outbox WHERE jenis = 'WA' AND payload->'ref'->>'id' = $1`,
        [String(dp?.["id"])],
      ),
    ).toBe(1); // hanya WA-13 siap diambil
    const [l] = await fx.q(
      `SELECT sesudah->>'totp' AS totp FROM log_admin
        WHERE entitas_jenis = 'paket' AND entitas_id = $1 AND sesudah->>'status' = 'TIDAK_DIAMBIL'`,
      [String(dp?.["id"])],
    );
    expect(l?.["totp"]).toBe("true");
  });

  it("T-080a (putaran 1, O4, TC-MG-069): slot 2 gudang di PG nyata — unduh tanpa gudangId 422 GUDANG_WAJIB tanpa log; per gudang 200 + nama berkas & log bergudang", async () => {
    const gB = String(
      (
        await fx.q(
          `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Cabang B', 'CABANG') RETURNING id`,
          [`g-b-${randomBytes(2).toString("hex")}`],
        )
      )[0]?.["id"],
    );
    const slot = await fx.buatSlot();
    await grupTerkunciUji(fx, slot, [{}]);
    await grupTerkunciUji(fx, slot, [{}], { gudangId: gB });
    await terimaSemuaPicking(db);
    const logAdmin = () =>
      fx.angka(
        `SELECT count(*)::int AS v FROM log_admin WHERE entitas_id = $1 AND entitas_jenis = 'daftar_picking'`,
        [slot],
      );
    const url = `/api/admin/pengiriman/slot/${slot}/picking/unduh`;
    const wajib = await app.inject({
      method: "POST",
      url,
      headers: owner,
      payload: { format: "csv" },
    });
    expect(wajib.statusCode).toBe(422);
    expect(wajib.json<{ kode: string }>().kode).toBe("GUDANG_WAJIB");
    expect(await logAdmin()).toBe(0);
    const d = await app.inject({
      method: "GET",
      url: `/api/admin/pengiriman/slot/${slot}`,
      headers: owner,
    });
    const det = d.json<{ gudang: { id: string; kode: string }[]; gudangDipilih: unknown }>();
    expect(det.gudang.length).toBe(2);
    expect(det.gudangDipilih).toBeNull();
    const kodeB = det.gudang.find((g) => g.id === gB)?.kode ?? "";
    const ok = await app.inject({
      method: "POST",
      url,
      headers: owner,
      payload: { format: "csv", gudangId: gB },
    });
    expect(ok.statusCode).toBe(200);
    expect(String(ok.headers["content-disposition"])).toContain(`-${kodeB}-`);
    const [log] = await fx.q(
      `SELECT sesudah FROM log_admin WHERE entitas_id = $1 AND entitas_jenis = 'daftar_picking'`,
      [slot],
    );
    expect(log?.["sesudah"]).toMatchObject({ gudangId: gB, sku: 1 });
    // gudangId bukan gudang pemenuhan slot → 404 identik dengan slot tak ada.
    const lain = await app.inject({
      method: "POST",
      url,
      headers: owner,
      payload: { format: "csv", gudangId: randomUUID() },
    });
    const takAda = await app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${randomUUID()}/picking/unduh`,
      headers: owner,
      payload: { format: "csv" },
    });
    expect([lain.statusCode, takAda.statusCode]).toEqual([404, 404]);
    expect(lain.body).toBe(takAda.body);
  });
});
