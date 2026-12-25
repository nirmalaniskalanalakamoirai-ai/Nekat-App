import { readFileSync } from "node:fs";
import { Writable } from "node:stream";
import { afterAll, describe, expect, it } from "vitest";
import { buatApp, HEADER_KEAMANAN_API, responsPublikBolehCache } from "./app.js";
import { bacaKonfigLokasi } from "./lokasi.js";

describe("GET /health", () => {
  const app = buatApp({ logger: false });
  afterAll(() => app.close());

  it("mengembalikan 200 {status: ok}", async () => {
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: "ok" });
  });

  it("rute tidak dikenal mengembalikan 404", async () => {
    const res = await app.inject({ method: "GET", url: "/tidak-ada" });
    expect(res.statusCode).toBe(404);
  });
});

describe("header keamanan global (T-057)", () => {
  const app = buatApp({ logger: false });
  afterAll(() => app.close());

  it("semua respons API: nosniff, no-referrer, anti-framing (termasuk 404 & 401 & 503)", async () => {
    for (const [method, url] of [
      ["GET", "/health"],
      ["GET", "/tidak-ada"],
      ["GET", "/api/saldo"],
      ["GET", "/api/pesanan"],
      ["GET", "/api/katalog/kategori"],
      ["POST", "/api/grup"],
      ["GET", "/api/admin/saya"],
      ["POST", "/api/masuk/otp"],
    ] as const) {
      const res = await app.inject({ method, url, ...(method === "POST" ? { payload: {} } : {}) });
      for (const [nama, nilai] of Object.entries(HEADER_KEAMANAN_API))
        expect(res.headers[nama], `${method} ${url} ${nama}`).toBe(nilai);
    }
  });

  it("respons pribadi/galat → Cache-Control no-store; publik (zona, katalog, legal, health) tidak dipaksa", async () => {
    for (const url of [
      "/api/saldo",
      "/api/pesanan",
      "/api/grup/saya",
      "/api/alamat",
      "/tidak-ada",
    ]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.headers["cache-control"], url).toBe("no-store");
    }
    const h = await app.inject({ method: "GET", url: "/health" });
    expect(h.headers["cache-control"]).toBeUndefined();
    // Dicocokkan dengan POLA rute (req.routeOptions.url), bukan URL mentah (T-059).
    expect(responsPublikBolehCache("GET", "/api/katalog/produk")).toBe(true);
    expect(responsPublikBolehCache("GET", "/api/katalog/produk/:id")).toBe(true);
    expect(responsPublikBolehCache("HEAD", "/api/legal/:jenis")).toBe(true);
    expect(responsPublikBolehCache("GET", "/api/zona")).toBe(true);
    expect(responsPublikBolehCache("POST", "/api/zona/cek")).toBe(false);
    expect(responsPublikBolehCache("GET", "/api/zona/cek")).toBe(false);
    expect(responsPublikBolehCache("GET", "/api/persetujuan")).toBe(false);
    expect(responsPublikBolehCache("GET", undefined)).toBe(false);
    expect(responsPublikBolehCache("GET", "/api/katalog/produk", 503)).toBe(false);
  });

  it("URL dengan segmen titik / garis miring ganda / awalan publik tidak meminjam status publik (T-059)", async () => {
    const a = buatApp({ logger: false });
    // Rute uji pribadi di bawah awalan publik + rute publik yang menjawab 200.
    a.get("/api/katalog/rahasia-uji", () => ({ pribadi: true }));
    for (const url of [
      "/api/katalog/../saldo",
      "/api/katalog/%2e%2e/saldo",
      "/api/katalog/./../pesanan",
      "//api/saldo",
      "/api//saldo",
      "/api/katalog//kategori/../../saldo",
      "/api/katalog/rahasia-uji",
      "/api/legal/syarat/lain",
      "/api/zonax",
      "/health/../api/saldo",
      "/api/katalog/produk/x/../../../saldo",
    ]) {
      const res = await a.inject({ method: "GET", url });
      expect(res.headers["cache-control"], url).toBe("no-store");
    }
    // Rute publik yang tidak dikonfigurasi (503) juga no-store: galat tidak boleh di-cache.
    const k = await a.inject({ method: "GET", url: "/api/katalog/kategori" });
    expect(k.statusCode).toBeGreaterThanOrEqual(400);
    expect(k.headers["cache-control"]).toBe("no-store");
    // Rute publik sehat tetap tidak dipaksa no-store, walau dengan query string.
    const h = await a.inject({ method: "GET", url: "/health?x=1" });
    expect(h.statusCode).toBe(200);
    expect(h.headers["cache-control"]).toBeUndefined();
    await a.close();
  });

  it("nilai yang sudah diisi plugin tidak ditimpa", async () => {
    const a = buatApp({ logger: false });
    a.get("/api/uji-header", (_req, reply) => {
      void reply.header("cache-control", "private, max-age=5");
      void reply.header("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
      return { ok: true };
    });
    const res = await a.inject({ method: "GET", url: "/api/uji-header" });
    expect(res.headers["cache-control"]).toBe("private, max-age=5");
    expect(res.headers["content-security-policy"]).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    await a.close();
  });
});

describe("redaksi log", () => {
  it("menyensor authorization/cookie/x-callback-token walau header dicatat langsung", async () => {
    const baris: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _enc, cb) {
        baris.push(chunk.toString());
        cb();
      },
    });
    const app = buatApp({ logStream: stream });
    app.get("/uji-log", (request) => {
      request.log.info({ headers: request.headers }, "uji");
      return { ok: true };
    });
    await app.inject({
      method: "GET",
      url: "/uji-log",
      headers: {
        authorization: "Bearer PENANDA_RAHASIA_1",
        cookie: "sesi=PENANDA_RAHASIA_2",
        "x-callback-token": "PENANDA_RAHASIA_3",
      },
    });
    await app.close();
    const log = baris.join("");
    expect(log).not.toContain("PENANDA_RAHASIA");
    expect(log).toContain("[disensor]");
  });

  it("respons /health tidak membocorkan x-powered-by", async () => {
    const app = buatApp({ logger: false });
    const res = await app.inject({ method: "GET", url: "/health" });
    await app.close();
    expect(res.headers["x-powered-by"]).toBeUndefined();
    expect(res.headers["content-type"]).toContain("application/json");
  });
});

describe("zona (T-015)", () => {
  const lokasi = bacaKonfigLokasi(
    JSON.parse(
      readFileSync(new URL("../../../config/lokasi.example.json", import.meta.url), "utf8"),
    ) as unknown,
  );

  it("config contoh bertanda uji (koordinat fiktif, keputusan #3 belum diisi)", () => {
    expect(lokasi.uji).toBe(true);
  });

  it("tanpa config: 503 ZONA_BELUM_DIATUR", async () => {
    const app = buatApp({ logger: false });
    const r = await app.inject({
      method: "POST",
      url: "/api/zona/cek",
      payload: { lat: -6.2, lng: 106.6 },
    });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ kode: "ZONA_BELUM_DIATUR" });
  });

  it("daftar zona tanpa koordinat", async () => {
    const app = buatApp({ logger: false, lokasi });
    const r = await app.inject({ method: "GET", url: "/api/zona" });
    expect(r.statusCode).toBe(200);
    expect(r.body).not.toContain("lat");
    expect(r.json()).toMatchObject({
      zona: [{ kode: "zona-pilot", dropPoint: [{ kode: "dp-pusat" }] }],
    });
  });

  it("cek: dalam zona dan di luar zona", async () => {
    const app = buatApp({ logger: false, lokasi });
    const dalam = await app.inject({
      method: "POST",
      url: "/api/zona/cek",
      payload: { lat: -6.205, lng: 106.6 },
    });
    expect(dalam.json()).toMatchObject({ status: "DALAM_ZONA", zonaKode: "zona-pilot" });
    const luar = await app.inject({
      method: "POST",
      url: "/api/zona/cek",
      payload: { lat: -6.5, lng: 107 },
    });
    expect(luar.json()).toEqual({ status: "DI_LUAR_ZONA" });
  });

  it("cek: koordinat tidak valid ditolak 400", async () => {
    const app = buatApp({ logger: false, lokasi });
    const r = await app.inject({
      method: "POST",
      url: "/api/zona/cek",
      payload: { lat: 95, lng: 106.6 },
    });
    expect(r.statusCode).toBe(400);
  });

  it("config: radius di luar 2–3 km dan kode ganda ditolak", () => {
    const salah = structuredClone(lokasi) as {
      zona: { kode: string; dropPoint: { radiusMeter: number }[] }[];
    };
    const z0 = salah.zona[0];
    if (z0?.dropPoint[0]) z0.dropPoint[0].radiusMeter = 5000;
    expect(() => bacaKonfigLokasi(salah)).toThrow(/radiusMeter/);
    const ganda = structuredClone(lokasi) as { zona: { kode: string }[] };
    if (ganda.zona[0]) ganda.zona[0].kode = "gudang-pusat";
    expect(() => bacaKonfigLokasi(ganda)).toThrow(/kode ganda/);
  });
});
