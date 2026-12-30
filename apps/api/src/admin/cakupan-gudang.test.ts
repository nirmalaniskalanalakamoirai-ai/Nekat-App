// T-078b (ADR-0002 K4, spec T-077 §5A): lapis cakupan gudang di hook preValidation admin, tanpa PostgreSQL
// (repo palsu). TC-MG-029: rute admin TANPA `cakupanGudang` (dan dengan `izinAdmin` yang dipegang) → admin
// TERBATAS 403 TANPA_IZIN, handler tidak dipanggil; admin SEMUA → 200. Juga: urutan sesi → CSRF → cakupan →
// izin → validasi body; GUDANG di luar cakupan → 404 identik; nol cakupan → 403 + alert sekali per hari.
// SEMUA DATA FIKTIF.
import type { FastifyInstance } from "fastify";
import { describe, expect, it, vi } from "vitest";
import { buatApp } from "../app.js";
import { buatAdminBaru, GalatBuatAdmin } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp, type ParameterScrypt } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI, RepoAuthPalsu, repoKatalogPalsu } from "./palsu.test-util.js";
import type { AlatCakupanGudang } from "./rute.js";

const SCRYPT_UJI: ParameterScrypt = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-uji-panjang-01";
const ORIGIN = "https://nekat.contoh";
const HP_OWNER = "+6281200007801";
const HP_STAF = "+6281200007802";
const G_A = { id: "00000000-0000-7000-8000-00000000000a", kode: "g-a", nama: "Gudang A" };
const G_B = { id: "00000000-0000-7000-8000-00000000000b", kode: "g-b", nama: "Gudang B" };
/** Gudang yang "ada" di rute uji GUDANG (selain itu = id tidak ada). */
const GUDANG_ADA = new Set([G_A.id, G_B.id]);
const TIDAK_ADA = { kode: "TIDAK_ADA", pesan: "Gudang tidak ditemukan." };

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m) return m[1] ?? "";
  }
  return "";
}

async function siapkan() {
  let jam = new Date("2026-12-29T03:00:00Z");
  const repo = new RepoAuthPalsu();
  const rahasia = buatRahasiaTotp();
  const ids: Record<string, string> = {};
  for (const [hp, peran] of [
    [HP_OWNER, "owner"],
    [HP_STAF, "admin"],
  ] as const) {
    const { id } = await buatAdminBaru(
      repo,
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
    ids[peran] = id;
  }
  const staf = ids["admin"] ?? "";
  repo.aturPeran(staf, ["operasional_gudang"]);
  repo.aturGudang(staf, [G_B]);
  const katalog = repoKatalogPalsu();
  const saringanGudang: (readonly string[] | null | undefined)[] = [];
  katalog.daftarGudang = (g) => {
    saringanGudang.push(g);
    return Promise.resolve(
      [G_A, G_B]
        .filter((x) => g === null || g === undefined || g.includes(x.id))
        .map((x) => ({ ...x, aktif: true, jumlahZonaAktif: 1 })),
    );
  };
  const panggilanHandler: string[] = [];
  const ruteUji = (r: FastifyInstance, alat: AlatCakupanGudang) => {
    // Rute TANPA cakupanGudang (lupa diklasifikasi) dengan izin yang dipegang operasional_gudang.
    r.get("/uji/tanpa-kelas", { config: { izinAdmin: "stok.ubah" } }, () => {
      panggilanHandler.push("tanpa-kelas");
      return { ok: true };
    });
    r.post("/uji/tanpa-kelas", { config: { izinAdmin: "pii.lihat" } }, () => {
      panggilanHandler.push("tanpa-kelas-post");
      return { ok: true };
    });
    // Rute GUDANG: gudang dari parameter; di luar cakupan → 404 IDENTIK dengan id tidak ada.
    r.get<{ Params: { gudangId: string } }>(
      "/uji/gudang/:gudangId",
      { config: { izinAdmin: "stok.ubah", cakupanGudang: "GUDANG" } },
      (req, reply) => {
        panggilanHandler.push("gudang");
        if (!GUDANG_ADA.has(req.params.gudangId) || !alat.boleh(req, req.params.gudangId)) {
          return reply.code(404).send(TIDAK_ADA);
        }
        return { gudangId: req.params.gudangId };
      },
    );
  };
  const auth = new LayananAuthAdmin({
    repo,
    konfig: KONFIG_UJI,
    sekarang: () => jam,
    scrypt: SCRYPT_UJI,
  });
  const app = buatApp({
    logger: false,
    admin: {
      auth,
      katalog,
      sumberInventori: "local",
      originDiizinkan: KONFIG_UJI.originDiizinkan,
      batasMasukPerMenit: 100,
      ruteUji,
    },
  });

  async function masuk(hp: string): Promise<Record<string, string>> {
    jam = new Date(jam.getTime() + 31_000);
    const r1 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk",
      headers: { origin: ORIGIN },
      payload: { nomorHp: hp, kataSandi: SANDI },
    });
    expect(r1.statusCode).toBe(200);
    const r2 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk/totp",
      headers: {
        cookie: `${COOKIE_PRA}=${cookieDari(r1.headers["set-cookie"], COOKIE_PRA)}`,
        "x-csrf-token": r1.json<{ csrfToken: string }>().csrfToken,
        origin: ORIGIN,
      },
      payload: { kode: kodeTotp(rahasia, langkahTotp(jam)) },
    });
    expect(r2.statusCode).toBe(200);
    return {
      cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
      "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
      origin: ORIGIN,
    };
  }

  const minta = (
    h: Record<string, string>,
    method: "GET" | "POST" | "PUT",
    url: string,
    payload?: unknown,
  ) =>
    app.inject({
      method,
      url,
      headers: { ...h, ...(method === "GET" ? {} : { "content-type": "application/json" }) },
      ...(method === "GET" ? {} : { payload: JSON.stringify(payload ?? {}) }),
    });

  return { app, repo, ids, staf, masuk, minta, panggilanHandler, saringanGudang, katalog };
}

describe("T-078b cakupan gudang admin (hook runtime, repo palsu)", () => {
  it("TC-MG-029: rute tanpa cakupanGudang → TERBATAS 403 TANPA_IZIN (handler tidak dipanggil); SEMUA → 200", async () => {
    const l = await siapkan();
    const terbatas = await l.masuk(HP_STAF);
    const owner = await l.masuk(HP_OWNER);

    const t = await l.minta(terbatas, "GET", "/api/admin/uji/tanpa-kelas");
    expect(t.statusCode).toBe(403);
    expect(t.json()).toEqual({
      kode: "TANPA_IZIN",
      pesan: "Peranmu tidak punya akses ke menu ini.",
    });
    const tp = await l.minta(terbatas, "POST", "/api/admin/uji/tanpa-kelas");
    expect(tp.statusCode).toBe(403);
    expect(l.panggilanHandler).toEqual([]);

    const o = await l.minta(owner, "GET", "/api/admin/uji/tanpa-kelas");
    expect(o.statusCode).toBe(200);
    expect(l.panggilanHandler).toEqual(["tanpa-kelas"]);
    await l.app.close();
  });

  it("403 cakupan identik dengan 403 tanpa izin; sebelum validasi body & handler; CSRF tetap diperiksa lebih dulu", async () => {
    const l = await siapkan();
    const terbatas = await l.masuk(HP_STAF);
    // Rute nyata GLOBAL dengan izin yang DIPEGANG operasional_gudang (pengiriman.lihat; stok = GUDANG sejak T-079).
    const stok = await l.minta(terbatas, "GET", "/api/admin/pengiriman/slot/bukan-uuid");
    expect(stok.statusCode).toBe(403);
    // Pembanding: admin tanpa izin (peran cs_uji) di rute ber-izin.
    const owner = await l.masuk(HP_OWNER);
    l.repo.aturPeran(l.ids["owner"] ?? "", ["cs_uji"]);
    const tanpaIzin = await l.minta(owner, "GET", "/api/admin/pengiriman/slot/bukan-uuid");
    expect(tanpaIzin.statusCode).toBe(403);
    expect(stok.body).toBe(tanpaIzin.body);
    // Mutasi dengan body tidak sah → 403 (bukan 400): cakupan sebelum validasi.
    const put = await l.minta(
      terbatas,
      "POST",
      "/api/admin/pengiriman/slot/bukan-uuid/picking/unduh",
      { salah: true },
    );
    expect(put.statusCode).toBe(403);
    expect(put.body).toBe(tanpaIzin.body);
    // CSRF salah → 403 CSRF (bukan TANPA_IZIN): sesi & CSRF sebelum cakupan.
    const csrf = await l.minta(
      { ...terbatas, "x-csrf-token": "salah" },
      "POST",
      "/api/admin/pengiriman/slot/bukan-uuid/picking/unduh",
      {},
    );
    expect(csrf.statusCode).toBe(403);
    expect(csrf.json<{ kode: string }>().kode).toBe("CSRF_TIDAK_VALID");
    // Tanpa sesi → 401.
    expect((await l.minta({ origin: ORIGIN }, "GET", "/api/admin/stok")).statusCode).toBe(401);
    // Katalog tidak pernah disentuh.
    expect(l.katalog.panggilan.filter((p) => p !== "daftarGudang")).toEqual([]);
    await l.app.close();
  });

  it("DIRI lolos: /saya memuat cakupan TERBATAS; admin lama = SEMUA; /keluar jalan", async () => {
    const l = await siapkan();
    const terbatas = await l.masuk(HP_STAF);
    const saya = await l.minta(terbatas, "GET", "/api/admin/saya");
    expect(saya.statusCode).toBe(200);
    expect(saya.json<{ admin: { cakupan: unknown; peran: string[] } }>().admin).toMatchObject({
      peran: ["operasional_gudang"],
      cakupan: { jenis: "TERBATAS", gudang: [G_B] },
    });
    const owner = await l.masuk(HP_OWNER);
    const so = await l.minta(owner, "GET", "/api/admin/saya");
    expect(so.json<{ admin: { cakupan: unknown } }>().admin.cakupan).toEqual({ jenis: "SEMUA" });
    expect((await l.minta(terbatas, "POST", "/api/admin/keluar")).statusCode).toBe(204);
    expect((await l.minta(terbatas, "GET", "/api/admin/saya")).statusCode).toBe(401);
    await l.app.close();
  });

  it("TC-MG-019 (unit): GET /gudang TERBATAS → hanya gudang cakupan; SEMUA → semua; GUDANG di luar cakupan → 404 identik id tak ada", async () => {
    const l = await siapkan();
    const terbatas = await l.masuk(HP_STAF);
    const owner = await l.masuk(HP_OWNER);
    const g = await l.minta(terbatas, "GET", "/api/admin/gudang");
    expect(g.statusCode).toBe(200);
    expect(g.json<{ gudang: { kode: string }[] }>().gudang.map((x) => x.kode)).toEqual(["g-b"]);
    expect(l.saringanGudang.at(-1)).toEqual([G_B.id]);
    const go = await l.minta(owner, "GET", "/api/admin/gudang");
    expect(go.json<{ gudang: { kode: string }[] }>().gudang.map((x) => x.kode)).toEqual([
      "g-a",
      "g-b",
    ]);
    expect(l.saringanGudang.at(-1)).toBeNull();

    // Rute GUDANG ber-id: gudang lain (ada) = gudang tidak ada (status + body identik).
    const lain = await l.minta(terbatas, "GET", `/api/admin/uji/gudang/${G_A.id}`);
    const takAda = await l.minta(
      terbatas,
      "GET",
      "/api/admin/uji/gudang/00000000-0000-7000-8000-0000000000ff",
    );
    expect(lain.statusCode).toBe(404);
    expect(lain.body).toBe(takAda.body);
    expect((await l.minta(terbatas, "GET", `/api/admin/uji/gudang/${G_B.id}`)).statusCode).toBe(
      200,
    );
    expect((await l.minta(owner, "GET", `/api/admin/uji/gudang/${G_A.id}`)).statusCode).toBe(200);
    await l.app.close();
  });

  it("TC-MG-019 (unit): TERBATAS nol cakupan → rute GUDANG 403 + alert sekali per hari; pencabutan cakupan langsung berlaku", async () => {
    const l = await siapkan();
    const terbatas = await l.masuk(HP_STAF);
    expect((await l.minta(terbatas, "GET", "/api/admin/gudang")).statusCode).toBe(200);
    // Cakupan dicabut (dibaca ulang setiap permintaan, tanpa login ulang).
    l.repo.aturGudang(l.staf, []);
    for (let i = 0; i < 2; i++) {
      const r = await l.minta(terbatas, "GET", "/api/admin/gudang");
      expect(r.statusCode).toBe(403);
      expect(r.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    }
    expect([...l.repo.alertTanpaCakupan]).toEqual([`${l.staf}:2026-12-29`]);
    expect(l.panggilanHandler).toEqual([]);
    // DIRI tetap lolos.
    expect((await l.minta(terbatas, "GET", "/api/admin/saya")).statusCode).toBe(200);
    // Peran operasional dilepas → SEMUA (admin biasa).
    l.repo.aturPeran(l.staf, ["admin"]);
    expect((await l.minta(terbatas, "GET", "/api/admin/uji/tanpa-kelas")).statusCode).toBe(200);
    await l.app.close();
  });

  it("audit O4: ruteUji ditolak saat NODE_ENV=production (plugin admin gagal dirakit)", async () => {
    vi.stubEnv("NODE_ENV", "production");
    try {
      const repo = new RepoAuthPalsu();
      const app = buatApp({
        logger: false,
        admin: {
          auth: new LayananAuthAdmin({ repo, konfig: KONFIG_UJI, scrypt: SCRYPT_UJI }),
          katalog: repoKatalogPalsu(),
          sumberInventori: "local",
          originDiizinkan: KONFIG_UJI.originDiizinkan,
          ruteUji: () => undefined,
        },
      });
      await expect(app.ready()).rejects.toThrow(/ruteUji hanya untuk tes/);
      await app.close().catch(() => undefined);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("review: buat admin dengan peran operasional_gudang ditolak (arahkan ke peran --gudang)", async () => {
    const jam = new Date("2026-12-29T03:00:00Z");
    const repo = new RepoAuthPalsu();
    const rahasia = buatRahasiaTotp();
    const dasar = {
      nama: "Uji",
      kataSandi: SANDI,
      rahasiaTotp: rahasia,
      kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
    };
    await buatAdminBaru(
      repo,
      KONFIG_UJI,
      { ...dasar, nomorHpE164: HP_OWNER, peran: "owner" },
      { sekarang: jam, scrypt: SCRYPT_UJI },
    );
    const p = buatAdminBaru(
      repo,
      KONFIG_UJI,
      { ...dasar, nomorHpE164: HP_STAF, peran: "operasional_gudang" },
      { sekarang: jam, scrypt: SCRYPT_UJI },
    );
    await expect(p).rejects.toBeInstanceOf(GalatBuatAdmin);
    await expect(p).rejects.toThrow(/peran --peran operasional_gudang --gudang/);
    expect(repo.admin.size).toBe(1);
  });
});
