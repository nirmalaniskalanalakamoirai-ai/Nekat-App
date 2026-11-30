// Tes rute legal & persetujuan (T-017) dengan layanan palsu (tanpa DB). Semua data fiktif.
import type { DokumenLegalBerkas, DokumenLegalTersimpan, RepoPersetujuanLegal } from "@nekat/db";
import { hashIsiLegal } from "@nekat/db";
import { statusPersetujuanLegal } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { COOKIE_SESI_PEMBELI } from "../masuk/autentikasi.js";
import type { LayananMasuk } from "../masuk/layanan.js";
import { LayananLegalPg } from "./layanan.js";

const AKUN = "0193b9a0-0000-7000-8000-000000000001";
const TOKEN = "sesi-sah-" + "x".repeat(16); // token sesi palsu untuk tes (bukan rahasia)
const COOKIE = { cookie: `${COOKIE_SESI_PEMBELI}=${TOKEN}` };
const JSON_H = { "content-type": "application/json" };
const SEKARANG = new Date("2030-06-01T00:00:00Z");

const masukPalsu: LayananMasuk = {
  sesiHari: 30,
  mintaOtp: () => Promise.resolve({ ok: true, kedaluwarsaDetik: 300, kirimUlangDetik: 60 }),
  verifikasi: () => Promise.resolve({ ok: false, alasan: "TIDAK_BERLAKU" }),
  sesi: (t) =>
    Promise.resolve(
      t === TOKEN ? { akunId: AKUN, kedaluwarsaPada: new Date(Date.now() + 1e9) } : null,
    ),
  csrf: (t) => `csrf-${t}`,
  keluar: () => Promise.resolve(),
  saya: () => Promise.resolve(null),
};
const CSRF = { "x-csrf-token": `csrf-${TOKEN}` };

const ISI = { SYARAT_KETENTUAN: "# S&K\n\nisi v2", KEBIJAKAN_PRIVASI: "# Privasi\n\nisi v2" };

function dokumenDb(): DokumenLegalTersimpan[] {
  return (["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"] as const).flatMap((j) => [
    {
      id: `${j}-1`,
      jenis: j,
      versi: "1",
      berlakuMulai: new Date("2030-01-01T00:00:00Z"),
      wajibSetujuUlang: true,
      hashIsi: hashIsiLegal("lama"),
    },
    {
      id: `${j}-2`,
      jenis: j,
      versi: "2",
      berlakuMulai: new Date("2030-02-01T00:00:00Z"),
      wajibSetujuUlang: true,
      hashIsi: hashIsiLegal(ISI[j]),
    },
  ]);
}

function berkas(isiSk = ISI.SYARAT_KETENTUAN): DokumenLegalBerkas[] {
  return (["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"] as const).map((j) => {
    const isi = j === "SYARAT_KETENTUAN" ? isiSk : ISI[j];
    return {
      jenis: j,
      versi: "2",
      berkas: "x.md",
      berlakuMulai: new Date("2030-02-01T00:00:00Z"),
      wajibSetujuUlang: true,
      draf: false,
      isi,
      hashIsi: hashIsiLegal(isi),
    };
  });
}

/** Repo palsu berperilaku seperti repo PG (aturan dari domain). */
function repoPalsu(disetujui = new Set<string>()): RepoPersetujuanLegal & { dicatat: string[] } {
  const dicatat: string[] = [];
  const dok = dokumenDb();
  return {
    dicatat,
    daftarDokumen: () => Promise.resolve(dok),
    status: (_a, s) => Promise.resolve(statusPersetujuanLegal(dok, disetujui, s)),
    setujui: (p) => {
      const status = statusPersetujuanLegal(dok, disetujui, p.sekarang);
      for (const d of p.dokumen) {
        const s = status.find((x) => x.jenis === d.jenis);
        if (s?.berlaku?.versi !== d.versi) {
          return Promise.resolve({ ok: false, alasan: "VERSI_BUKAN_YANG_BERLAKU", status });
        }
      }
      let baru = 0;
      for (const d of p.dokumen) {
        const id = `${d.jenis}-${d.versi}`;
        if (!disetujui.has(id)) {
          disetujui.add(id);
          dicatat.push(`${id}/${p.kanal}`);
          baru++;
        }
      }
      return Promise.resolve({
        ok: true,
        baru,
        status: statusPersetujuanLegal(dok, disetujui, p.sekarang),
      });
    },
  };
}

function rakit(
  o: { repo?: ReturnType<typeof repoPalsu>; isiSk?: string; tanpaLegal?: boolean } = {},
) {
  const repo = o.repo ?? repoPalsu();
  const laporan: string[] = [];
  const legal = o.tanpaLegal
    ? null
    : new LayananLegalPg({
        repo,
        berkas: berkas(o.isiSk),
        sekarang: () => SEKARANG,
        lapor: (p) => laporan.push(`${p.dokumen}/${p.versi}`),
      });
  const app = buatApp({
    logger: false,
    masuk: { layanan: masukPalsu, originDiizinkan: [] },
    legal,
  });
  return { app, repo, laporan };
}

const SETUJU_V2 = {
  dokumen: [
    { jenis: "SYARAT_KETENTUAN", versi: "2" },
    { jenis: "KEBIJAKAN_PRIVASI", versi: "2" },
  ],
};

describe("GET /api/legal/:jenis (publik)", () => {
  it("versi berlaku + teks + hash, bisa di-cache publik", async () => {
    const { app } = rakit();
    const r = await app.inject({ method: "GET", url: "/api/legal/syarat" });
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("public, max-age=60");
    expect(r.json()).toMatchObject({
      jenis: "SYARAT_KETENTUAN",
      slug: "syarat",
      judul: "Syarat & Ketentuan",
      versi: "2",
      isi: ISI.SYARAT_KETENTUAN,
      hashIsi: hashIsiLegal(ISI.SYARAT_KETENTUAN).toString("hex"),
    });
    const p = await app.inject({ method: "GET", url: "/api/legal/privasi" });
    expect(p.json()).toMatchObject({ jenis: "KEBIJAKAN_PRIVASI", versi: "2" });
  });

  it.each(["kuki", "constructor", "__proto__", "SYARAT_KETENTUAN"])("slug %s → 404", async (s) => {
    const { app } = rakit();
    const r = await app.inject({ method: "GET", url: `/api/legal/${s}` });
    expect(r.statusCode).toBe(404);
    expect(r.json()).toMatchObject({ kode: "DOKUMEN_TIDAK_DITEMUKAN" });
  });

  it("isi berkas tidak cocok dengan hash versi berlaku → 503 + alert sekali, teks tidak bocor", async () => {
    const { app, laporan } = rakit({ isiSk: "# S&K\n\ndiubah diam-diam" });
    for (let i = 0; i < 2; i++) {
      const r = await app.inject({ method: "GET", url: "/api/legal/syarat" });
      expect(r.statusCode).toBe(503);
      expect(r.headers["cache-control"]).toBe("no-store");
      expect(r.body).not.toContain("diam-diam");
    }
    expect(laporan).toEqual(["SYARAT_KETENTUAN/2"]);
  });

  it("legal belum dikonfigurasi → 503", async () => {
    const { app } = rakit({ tanpaLegal: true });
    expect((await app.inject({ method: "GET", url: "/api/legal/syarat" })).statusCode).toBe(503);
  });
});

describe("GET /api/persetujuan", () => {
  it("tanpa sesi → 401", async () => {
    const { app } = rakit();
    const r = await app.inject({ method: "GET", url: "/api/persetujuan" });
    expect(r.statusCode).toBe(401);
    expect(r.headers["cache-control"]).toBe("no-store");
  });

  it("belum pernah setuju → perlu setuju versi 2", async () => {
    const { app } = rakit();
    const r = await app.inject({ method: "GET", url: "/api/persetujuan", headers: COOKIE });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      perluSetuju: true,
      dokumen: [
        {
          jenis: "SYARAT_KETENTUAN",
          slug: "syarat",
          judul: "Syarat & Ketentuan",
          versiBerlaku: "2",
          berlakuMulai: "2030-02-01T00:00:00.000Z",
          perluSetuju: true,
          alasan: "BELUM_PERNAH_SETUJU",
          versiDisetujui: null,
        },
        {
          jenis: "KEBIJAKAN_PRIVASI",
          slug: "privasi",
          judul: "Kebijakan Privasi",
          versiBerlaku: "2",
          berlakuMulai: "2030-02-01T00:00:00.000Z",
          perluSetuju: true,
          alasan: "BELUM_PERNAH_SETUJU",
          versiDisetujui: null,
        },
      ],
    });
  });

  it("setuju v1 lalu v2 wajib → VERSI_BARU (F-23)", async () => {
    const { app } = rakit({
      repo: repoPalsu(new Set(["SYARAT_KETENTUAN-1", "KEBIJAKAN_PRIVASI-1"])),
    });
    const r = await app.inject({ method: "GET", url: "/api/persetujuan", headers: COOKIE });
    const b = r.json<{ perluSetuju: boolean; dokumen: { alasan: string }[] }>();
    expect(b.perluSetuju).toBe(true);
    expect(b.dokumen.map((d) => d.alasan)).toEqual(["VERSI_BARU", "VERSI_BARU"]);
  });
});

describe("POST /api/persetujuan", () => {
  const post = (
    app: ReturnType<typeof rakit>["app"],
    payload: unknown,
    headers: Record<string, string> = { ...JSON_H, ...COOKIE, ...CSRF },
  ) =>
    app.inject({
      method: "POST",
      url: "/api/persetujuan",
      headers,
      payload: JSON.stringify(payload),
    });

  it("sukses lalu idempoten (baru 2 → 0), kanal bawaan PWA", async () => {
    const { app, repo } = rakit();
    const r1 = await post(app, SETUJU_V2);
    expect(r1.statusCode).toBe(200);
    expect(r1.json()).toMatchObject({ perluSetuju: false, baru: 2 });
    const r2 = await post(app, SETUJU_V2);
    expect(r2.json()).toMatchObject({ perluSetuju: false, baru: 0 });
    expect(repo.dicatat).toEqual(["SYARAT_KETENTUAN-2/PWA", "KEBIJAKAN_PRIVASI-2/PWA"]);
  });

  it("versi lama → 409 VERSI_BERUBAH + status terbaru, tidak ada yang dicatat", async () => {
    const { app, repo } = rakit();
    const r = await post(app, { dokumen: [{ jenis: "SYARAT_KETENTUAN", versi: "1" }] });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toMatchObject({
      kode: "VERSI_BERUBAH",
      status: { perluSetuju: true, dokumen: [{ versiBerlaku: "2" }, { versiBerlaku: "2" }] },
    });
    expect(repo.dicatat).toEqual([]);
  });

  it("teks versi berlaku tidak tersedia → 503, tidak dicatat", async () => {
    const { app, repo } = rakit({ isiSk: "lain" });
    const r = await post(app, SETUJU_V2);
    expect(r.statusCode).toBe(503);
    expect(repo.dicatat).toEqual([]);
  });

  it("tanpa sesi → 401; tanpa / salah CSRF → 403", async () => {
    const { app, repo } = rakit();
    expect((await post(app, SETUJU_V2, { ...JSON_H, ...CSRF })).statusCode).toBe(401);
    const tanpa = await post(app, SETUJU_V2, { ...JSON_H, ...COOKIE });
    expect(tanpa.statusCode).toBe(403);
    expect(tanpa.json()).toMatchObject({ kode: "CSRF_TIDAK_VALID" });
    const salah = await post(app, SETUJU_V2, { ...JSON_H, ...COOKIE, "x-csrf-token": "csrf-lain" });
    expect(salah.statusCode).toBe(403);
    expect(repo.dicatat).toEqual([]);
  });

  it("bukan JSON → 415; lintas situs → 403", async () => {
    const { app } = rakit();
    const form = await app.inject({
      method: "POST",
      url: "/api/persetujuan",
      headers: { "content-type": "application/x-www-form-urlencoded", ...COOKIE, ...CSRF },
      payload: "a=1",
    });
    expect(form.statusCode).toBe(415);
    const lintas = await post(app, SETUJU_V2, {
      ...JSON_H,
      ...COOKIE,
      ...CSRF,
      origin: "https://jahat.contoh",
    });
    expect(lintas.statusCode).toBe(403);
    expect(lintas.json()).toMatchObject({ kode: "ORIGIN_DITOLAK" });
    const sfs = await post(app, SETUJU_V2, {
      ...JSON_H,
      ...COOKIE,
      ...CSRF,
      "sec-fetch-site": "cross-site",
    });
    expect(sfs.statusCode).toBe(403);
  });

  it.each([
    ["kosong", { dokumen: [] }],
    [
      "jenis ganda",
      {
        dokumen: [
          { jenis: "SYARAT_KETENTUAN", versi: "2" },
          { jenis: "SYARAT_KETENTUAN", versi: "2" },
        ],
      },
    ],
    ["jenis tidak dikenal", { dokumen: [{ jenis: "KUKI", versi: "2" }] }],
    ["kanal tidak dikenal", { ...SETUJU_V2, kanal: "WEB" }],
    [
      "field tambahan (akunId dari body)",
      { ...SETUJU_V2, akunId: "0193b9a0-0000-7000-8000-000000000099" },
    ],
    ["versi terlalu panjang", { dokumen: [{ jenis: "SYARAT_KETENTUAN", versi: "x".repeat(40) }] }],
  ])("body tidak valid (%s) → 400", async (_n, body) => {
    const { app, repo } = rakit();
    const r = await post(app, body);
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ kode: "INPUT_TIDAK_VALID" });
    expect(repo.dicatat).toEqual([]);
  });

  it("kanal APP dicatat apa adanya", async () => {
    const { app, repo } = rakit();
    expect((await post(app, { ...SETUJU_V2, kanal: "APP" })).statusCode).toBe(200);
    expect(repo.dicatat).toEqual(["SYARAT_KETENTUAN-2/APP", "KEBIJAKAN_PRIVASI-2/APP"]);
  });

  it("login belum dikonfigurasi → 503", async () => {
    const app = buatApp({ logger: false });
    const r = await app.inject({ method: "GET", url: "/api/persetujuan", headers: COOKIE });
    expect(r.statusCode).toBe(503);
  });
});
