// Tes rute pengaturan akun T-071 (H-13; W-05, N-10, SK-08 d) dengan repo palsu (tanpa DB): autentikasi,
// body ketat (akunId/field lain → 400), beku boleh GET saja (C16-01), CSRF ditolak, batas laju, no-store,
// akun selalu dari sesi. SEMUA DATA FIKTIF.
import type { RepoPengaturanAkun, UbahPengaturanAkun } from "@nekat/db";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import type { HasilAutentikasiPembeli } from "../pembeli/autentikasi.js";
import type { BatasAkun } from "./rute.js";

const AKUN = "00000000-0000-7000-8000-0000000000a1";
const LAIN = "00000000-0000-7000-8000-0000000000b2";

function repoPalsu() {
  const panggilan: { metode: string; akunId?: string; u?: UbahPengaturanAkun }[] = [];
  const repo: RepoPengaturanAkun = {
    baca: (akunId) => {
      panggilan.push({ metode: "baca", akunId });
      return Promise.resolve({ waOptin: true, pengingatAjak: true });
    },
    ubah: (akunId, u) => {
      panggilan.push({ metode: "ubah", akunId, u });
      return Promise.resolve({
        waOptin: u.waOptin ?? true,
        pengingatAjak: u.pengingatAjak ?? true,
      });
    },
    ringkasanAturan: () => {
      panggilan.push({ metode: "ringkasan" });
      return Promise.resolve({ minAkun: null, batasBayarMenit: 45 });
    },
  };
  return { repo, panggilan };
}

function app(
  o: {
    repo?: RepoPengaturanAkun | null;
    sesi?: HasilAutentikasiPembeli;
    batas?: Partial<BatasAkun>;
  } = {},
) {
  return buatApp({
    logger: false,
    akun: {
      repo: o.repo === undefined ? repoPalsu().repo : o.repo,
      autentikasi: () => Promise.resolve(o.sesi === undefined ? { akunId: AKUN } : o.sesi),
      ...(o.batas ? { batas: o.batas } : {}),
    },
  });
}

const put = (a: ReturnType<typeof app>, payload: unknown) =>
  a.inject({ method: "PUT", url: "/api/akun/pengaturan", payload: payload as object });

describe("rute akun T-071", () => {
  it("tanpa sesi → 401 di semua rute, repo tidak disentuh", async () => {
    const { repo, panggilan } = repoPalsu();
    const a = app({ repo, sesi: null });
    for (const [method, url] of [
      ["GET", "/api/akun/pengaturan"],
      ["PUT", "/api/akun/pengaturan"],
      ["GET", "/api/akun/ringkasan-aturan"],
    ] as const) {
      const r = await a.inject({ method, url, ...(method === "PUT" ? { payload: {} } : {}) });
      expect(r.statusCode, url).toBe(401);
    }
    expect(panggilan).toEqual([]);
  });

  it("GET pengaturan & ringkasan: akun dari sesi, no-store; kosong → null", async () => {
    const { repo, panggilan } = repoPalsu();
    const a = app({ repo });
    const g = await a.inject({ method: "GET", url: "/api/akun/pengaturan" });
    expect(g.statusCode).toBe(200);
    expect(g.json()).toEqual({ waOptin: true, pengingatAjak: true });
    expect(g.headers["cache-control"]).toBe("no-store");
    const r = await a.inject({ method: "GET", url: "/api/akun/ringkasan-aturan" });
    expect(r.json()).toEqual({ minAkun: null, batasBayarMenit: 45 });
    expect(panggilan[0]).toEqual({ metode: "baca", akunId: AKUN });
    // Query akun lain diabaikan? Tidak: query apa pun ditolak (ketat).
    expect(
      (await a.inject({ method: "GET", url: `/api/akun/pengaturan?akunId=${LAIN}` })).statusCode,
    ).toBe(400);
  });

  it("PUT: body ketat — akunId / field tak dikenal / kosong / tipe salah → 400 tanpa efek", async () => {
    const { repo, panggilan } = repoPalsu();
    const a = app({ repo });
    for (const body of [
      {},
      { akunId: LAIN, waOptin: false },
      { waOptin: "false" },
      { pengingatAjak: 0 },
      { waOptin: false, lain: 1 },
      [],
    ]) {
      expect((await put(a, body)).statusCode, JSON.stringify(body)).toBe(400);
    }
    expect(panggilan).toEqual([]);
    const ok = await put(a, { waOptin: false });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ waOptin: false, pengingatAjak: true });
    expect(panggilan).toEqual([{ metode: "ubah", akunId: AKUN, u: { waOptin: false } }]);
  });

  it("C16-01: akun DIBEKUKAN boleh GET, PUT → 403; dihapus / CSRF → 403 semua", async () => {
    const { repo, panggilan } = repoPalsu();
    const beku = app({ repo, sesi: { tolak: "AKUN_DIBEKUKAN", akunId: AKUN } });
    expect((await beku.inject({ method: "GET", url: "/api/akun/pengaturan" })).statusCode).toBe(
      200,
    );
    const p = await put(beku, { pengingatAjak: false });
    expect(p.statusCode).toBe(403);
    expect(p.json()).toMatchObject({ kode: "AKUN_DIBEKUKAN" });
    for (const tolak of ["AKUN_DIHAPUS", "CSRF"] as const) {
      const a = app({ repo, sesi: { tolak } });
      expect((await put(a, { waOptin: false })).statusCode, tolak).toBe(403);
    }
    expect(panggilan.filter((x) => x.metode === "ubah")).toEqual([]);
  });

  it("batas laju: ubah per akun per menit → 429 + Retry-After", async () => {
    const a = app({ batas: { ubahPerAkunPerMenit: 2 } });
    expect((await put(a, { waOptin: true })).statusCode).toBe(200);
    expect((await put(a, { waOptin: true })).statusCode).toBe(200);
    const r = await put(a, { waOptin: true });
    expect(r.statusCode).toBe(429);
    expect(r.headers["retry-after"]).toBeDefined();
  });

  it("tanpa repo → 503 setelah lolos autentikasi", async () => {
    const a = app({ repo: null });
    expect((await a.inject({ method: "GET", url: "/api/akun/pengaturan" })).statusCode).toBe(503);
  });
});
