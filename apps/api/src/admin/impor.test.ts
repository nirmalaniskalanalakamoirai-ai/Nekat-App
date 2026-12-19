// Tes rute impor CSV produk (T-038) dengan repo palsu: sesi ber-TOTP, RBAC `produk.impor`, CSRF, batas laju,
// batas ukuran body, pra-cek SEBELUM TOTP dipakai (berkas/tanda beda → 409 tanpa membuang kode), kunci
// idempotensi (ulang → hasil tersimpan), belum dikonfigurasi → 503. SEMUA DATA FIKTIF.
import {
  GalatImpor,
  type ImporTersimpan,
  type PerintahTerapkanImpor,
  type RepoImporProduk,
} from "@nekat/db";
import { KOLOM_IMPOR, type KategoriImpor } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI, RepoAuthPalsu, repoKatalogPalsu } from "./palsu.test-util.js";

const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const HP = "+6281200000038";
const SANDI = "kata-sandi-uji-impor-01";
const ORIGIN = "https://nekat.contoh";
const KAT: KategoriImpor[] = [
  {
    id: "k-gula",
    kode: "gula",
    nama: "Gula",
    aktif: true,
    induk: { id: "k-s", kode: "sembako", nama: "Sembako", aktif: true, berinduk: false },
  },
];

function repoPalsu() {
  const diterapkan: PerintahTerapkanImpor[] = [];
  const tersimpan = new Map<string, ImporTersimpan>();
  const repo: RepoImporProduk = {
    muatKonteks: () =>
      Promise.resolve({
        kategori: KAT,
        skuAda: new Map(),
        produkAda: new Map(),
        beratSatuan: new Map(),
      }),
    cariKunci: (k) => Promise.resolve(tersimpan.get(k) ?? null),
    terakhirDenganHash: () => Promise.resolve(null),
    terapkan(p) {
      const r = p.rencanakan({
        kategori: KAT,
        skuAda: new Map(),
        produkAda: new Map(),
        beratSatuan: new Map(),
      });
      diterapkan.push(p);
      const ringkasan = { ringkas: r.ringkas };
      tersimpan.set(p.kunci, {
        id: "imp-1",
        kunci: p.kunci,
        hashBerkas: p.hashBerkas,
        adminId: p.log.adminId,
        ringkasan,
        dibuatPada: new Date(),
      });
      return Promise.resolve({
        diulang: false as const,
        id: "imp-1",
        ringkasan: {
          namaBerkas: null,
          ringkas: { ...r.ringkas, ditolakDb: 0, produkDiterapkan: r.produk.length },
          baris: [],
        },
      });
    },
  };
  return { repo, diterapkan };
}

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

async function siapkan(
  o: { repo?: RepoImporProduk | null; peran?: string[]; batas?: number } = {},
) {
  let jam = new Date("2026-12-19T03:00:00Z");
  const auth = new RepoAuthPalsu();
  const rahasia = buatRahasiaTotp();
  const { id } = await buatAdminBaru(
    auth,
    KONFIG_UJI,
    {
      nama: "Admin Impor",
      nomorHpE164: HP,
      peran: "owner",
      kataSandi: SANDI,
      rahasiaTotp: rahasia,
      kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
    },
    { sekarang: jam, scrypt: SCRYPT_UJI },
  );
  const palsu = repoPalsu();
  const app = buatApp({
    logger: false,
    admin: {
      auth: new LayananAuthAdmin({
        repo: auth,
        konfig: KONFIG_UJI,
        sekarang: () => jam,
        scrypt: SCRYPT_UJI,
      }),
      katalog: repoKatalogPalsu(),
      imporProduk: o.repo === undefined ? palsu.repo : o.repo,
      sumberInventori: "local",
      originDiizinkan: KONFIG_UJI.originDiizinkan,
      batasMasukPerMenit: 100,
      ...(o.batas !== undefined ? { batasImporPerMenit: o.batas } : {}),
    },
  });
  jam = new Date(jam.getTime() + 30_000);
  const r1 = await app.inject({
    method: "POST",
    url: "/api/admin/masuk",
    headers: { origin: ORIGIN },
    payload: { nomorHp: HP, kataSandi: SANDI },
  });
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
  auth.aturPeran(id, o.peran ?? ["impor_harga_uji"]);
  return {
    app,
    palsu,
    h: {
      cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
      "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
      origin: ORIGIN,
    },
    totpBaru() {
      jam = new Date(jam.getTime() + 30_000);
      return kodeTotp(rahasia, langkahTotp(jam));
    },
  };
}

const CSV = [
  KOLOM_IMPOR.join(","),
  KOLOM_IMPOR.map(
    (k) =>
      ({
        sku_sumber: "U-1",
        kode_satuan: "PCS_1",
        nama: "Uji",
        kategori: "sembako",
        subkategori: "gula",
        berat_gram: "5",
      })[k as string] ?? "",
  ).join(","),
].join("\n");
const B64 = Buffer.from(CSV).toString("base64");

interface Pratinjau {
  hashBerkas: string;
  tandaPratinjau: string;
  kunci: string;
}

describe("rute impor produk", () => {
  it("503 bila repo belum dikonfigurasi; 401 tanpa sesi; 403 tanpa produk.impor", async () => {
    const t0 = await siapkan({ repo: null });
    const r0 = await t0.app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/pratinjau",
      headers: t0.h,
      payload: { berkasBase64: B64 },
    });
    expect(r0.statusCode).toBe(503);
    const t = await siapkan({ peran: ["cs_uji"] });
    expect(
      (await t.app.inject({ method: "GET", url: "/api/admin/impor-produk/template" })).statusCode,
    ).toBe(401);
    for (const [method, url] of [
      ["GET", "/api/admin/impor-produk/template"],
      ["POST", "/api/admin/impor-produk/pratinjau"],
      ["POST", "/api/admin/impor-produk/terapkan"],
    ] as const) {
      const r = await t.app.inject({
        method,
        url,
        headers: t.h,
        ...(method === "POST" ? { payload: {} } : {}),
      });
      expect(r.statusCode, url).toBe(403);
    }
  });

  it("CSRF wajib; body > batas → 413; base64 tidak ketat → 400", async () => {
    const t = await siapkan();
    const tanpa = await t.app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/pratinjau",
      headers: { cookie: t.h.cookie, origin: ORIGIN },
      payload: { berkasBase64: B64 },
    });
    expect(tanpa.statusCode).toBe(403);
    const besar = await t.app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/pratinjau",
      headers: t.h,
      payload: { berkasBase64: "A".repeat(3_200_000) },
    });
    expect(besar.statusCode).toBe(413);
    const rusak = await t.app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/pratinjau",
      headers: t.h,
      payload: { berkasBase64: "YQ" }, // tanpa padding → tidak lolos decode ketat
    });
    expect(rusak.statusCode).toBe(400);
  });

  it("pratinjau → konfirmasi; berkas/tanda beda → 409 SEBELUM TOTP dipakai; kunci ulang → hasil tersimpan", async () => {
    const t = await siapkan();
    const p = (
      await t.app.inject({
        method: "POST",
        url: "/api/admin/impor-produk/pratinjau",
        headers: t.h,
        payload: { berkasBase64: B64 },
      })
    ).json<Pratinjau & { ringkas: { baru: number } }>();
    expect(p.ringkas.baru).toBe(1);
    const kode = t.totpBaru();
    const kirim = (o: Record<string, unknown>) =>
      t.app.inject({
        method: "POST",
        url: "/api/admin/impor-produk/terapkan",
        headers: t.h,
        payload: {
          berkasBase64: B64,
          hashBerkas: p.hashBerkas,
          tandaPratinjau: p.tandaPratinjau,
          kunci: p.kunci,
          alasan: "Impor uji",
          kodeTotp: kode,
          ...o,
        },
      });
    const bedaBerkas = await kirim({ berkasBase64: Buffer.from(`${CSV}\n`).toString("base64") });
    expect(bedaBerkas.statusCode).toBe(409);
    const bedaTanda = await kirim({ tandaPratinjau: "f".repeat(64) });
    expect(bedaTanda.statusCode).toBe(409);
    expect(bedaTanda.json<{ kode: string }>().kode).toBe("PRATINJAU_BERUBAH");
    // Kode TOTP yang sama masih berlaku (tidak terbuang oleh pra-cek yang gagal).
    const ok = await kirim({});
    expect(ok.statusCode, ok.body).toBe(200);
    expect(t.palsu.diterapkan).toHaveLength(1);
    expect(t.palsu.diterapkan[0]?.log).toMatchObject({
      izinKode: "produk.impor",
      alasan: "Impor uji",
    });
    const ulang = await kirim({ kodeTotp: "000000" });
    expect(ulang.json<{ diulang: boolean }>().diulang).toBe(true);
    expect(t.palsu.diterapkan).toHaveLength(1);
    const totpSalah = await kirim({
      kunci: "0190f1a2-0000-7000-8000-000000000999",
      kodeTotp: "000000",
    });
    expect(totpSalah.statusCode).toBe(403);
  });

  it("GalatImpor dari repo dipetakan: PRATINJAU_BERUBAH → 409, TIDAK_ADA_PERUBAHAN → 422", async () => {
    for (const [kode, status] of [
      ["PRATINJAU_BERUBAH", 409],
      ["TIDAK_ADA_PERUBAHAN", 422],
    ] as const) {
      const p0 = repoPalsu();
      const t = await siapkan({
        repo: { ...p0.repo, terapkan: () => Promise.reject(new GalatImpor(kode, "uji")) },
      });
      const p = (
        await t.app.inject({
          method: "POST",
          url: "/api/admin/impor-produk/pratinjau",
          headers: t.h,
          payload: { berkasBase64: B64 },
        })
      ).json<Pratinjau>();
      const r = await t.app.inject({
        method: "POST",
        url: "/api/admin/impor-produk/terapkan",
        headers: t.h,
        payload: {
          berkasBase64: B64,
          hashBerkas: p.hashBerkas,
          tandaPratinjau: p.tandaPratinjau,
          kunci: p.kunci,
          alasan: "Impor uji",
          kodeTotp: t.totpBaru(),
        },
      });
      expect(r.statusCode).toBe(status);
      expect(r.json<{ kode: string }>().kode).toBe(kode);
    }
  });

  it("batas laju per admin → 429 + Retry-After", async () => {
    const t = await siapkan({ batas: 2 });
    const kirim = () =>
      t.app.inject({
        method: "POST",
        url: "/api/admin/impor-produk/pratinjau",
        headers: t.h,
        payload: { berkasBase64: B64 },
      });
    expect((await kirim()).statusCode).toBe(200);
    expect((await kirim()).statusCode).toBe(200);
    const r = await kirim();
    expect(r.statusCode).toBe(429);
    expect(r.headers["retry-after"]).toBeDefined();
  });
});

describe("putaran 1 review (API)", () => {
  it("CWE-770: 5.000 baris ganda → respons pratinjau < 2 MB", async () => {
    const t = await siapkan({ batas: 100 });
    const baris = Array.from({ length: 5_000 }, () => "DUP-1,PCS_1").join("\n");
    const r = await t.app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/pratinjau",
      headers: t.h,
      payload: {
        berkasBase64: Buffer.from(`sku_sumber,kode_satuan\n${baris}\n`).toString("base64"),
      },
    });
    expect(r.statusCode).toBe(200);
    expect(r.body.length).toBeLessThan(2 * 1024 * 1024);
    const j = r.json<{ ringkas: { galat: number }; baris: { galat: { pesan: string }[] }[] }>();
    expect(j.ringkas.galat).toBe(5_000);
    expect(j.baris[0]?.galat[0]?.pesan).toContain("dan 4.990 lainnya");
  });

  it("template pemisah titik koma untuk Excel id-ID", async () => {
    const t = await siapkan();
    const r = await t.app.inject({
      method: "GET",
      url: "/api/admin/impor-produk/template?pemisah=titik-koma",
      headers: t.h,
    });
    expect(r.statusCode).toBe(200);
    expect(r.body.split("\r\n")[0]).toBe(`\uFEFF${KOLOM_IMPOR.join(";")}`);
    expect(r.headers["content-disposition"]).toContain("titik-koma");
  });

  it("tanpa produk.ubah: kolom produk (nama/kategori/berat) ditolak per baris", async () => {
    const t = await siapkan({ peran: ["impor_uji"] });
    const r = await t.app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/pratinjau",
      headers: t.h,
      payload: { berkasBase64: B64 },
    });
    const j = r.json<{ baris: { galat: { kode: string }[] }[] }>();
    expect(j.baris[0]?.galat.map((g) => g.kode)).toEqual(["IZIN_PRODUK_DIPERLUKAN"]);
  });
});
