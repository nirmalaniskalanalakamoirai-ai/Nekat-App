// Rute tagihan tanpa DB (T-016c): 401 tanpa login, 403 CSRF / akun dibekukan / dihapus, dan X-06 batas
// laju POST bayar per akun (429 + Retry-After). Layanan null → 503 setelah lolos autentikasi & batas.
import type { LayananBayar } from "@nekat/domain";
import type { FastifyRequest } from "fastify";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import type { HasilAutentikasiPembeli } from "../pembeli/autentikasi.js";

const AKUN_A = "0190f1a2-0000-7000-8000-0000000000aa";
const AKUN_B = "0190f1a2-0000-7000-8000-0000000000bb";
const TAGIHAN = "0190f1a2-0000-7000-8000-0000000000cc";
const URL_BAYAR = `/api/tagihan/${TAGIHAN}/bayar`;
const URL_STATUS = `/api/tagihan/${TAGIHAN}/pembayaran`;

/** Pengganti sesi HANYA untuk tes: akun dari header uji. */
const authUji = (req: FastifyRequest): Promise<HasilAutentikasiPembeli> => {
  const h = req.headers["x-uji-akun"];
  return Promise.resolve(typeof h === "string" ? { akunId: h } : null);
};

describe("rute tagihan: autentikasi (T-016c)", () => {
  it("tanpa login terkonfigurasi: GET & POST 401 sebelum validasi (gagal tertutup)", async () => {
    const app = buatApp({ logger: false });
    for (const [method, url] of [
      ["GET", URL_STATUS],
      ["POST", URL_BAYAR],
      ["POST", "/api/tagihan/bukan-uuid/bayar"],
    ] as const) {
      const r = await app.inject(
        method === "POST" ? { method, url, payload: {} } : { method, url },
      );
      expect(r.statusCode, `${method} ${url}`).toBe(401);
      expect(r.json<{ kode: string }>().kode).toBe("BELUM_MASUK");
      expect(r.headers["cache-control"]).toBe("no-store");
    }
  });

  it.each([
    ["CSRF", "CSRF_TIDAK_VALID"],
    ["AKUN_DIBEKUKAN", "AKUN_DIBEKUKAN"],
    ["AKUN_DIHAPUS", "AKUN_DIHAPUS"],
  ] as const)("penolakan %s → 403 %s (bukan 401), sebelum validasi", async (tolak, kode) => {
    const app = buatApp({
      logger: false,
      tagihan: { layanan: null, repoBaca: null, autentikasi: () => Promise.resolve({ tolak }) },
    });
    const post = await app.inject({ method: "POST", url: "/api/tagihan/x/bayar", payload: {} });
    expect(post.statusCode).toBe(403);
    expect(post.json()).toEqual({ kode, pesan: expect.any(String) as string });
    expect(post.headers["cache-control"]).toBe("no-store");
    const get = await app.inject({ method: "GET", url: URL_STATUS });
    expect(get.statusCode).toBe(403);
  });
});

describe("rute tagihan: X-06 batas POST bayar per akun", () => {
  function rakit(maks: number) {
    let jam = 1_000_000;
    const app = buatApp({
      logger: false,
      tagihan: {
        layanan: null,
        repoBaca: null,
        autentikasi: authUji,
        batasBayarPerAkunPerMenit: maks,
        jamBatasMs: () => jam,
      },
    });
    const bayar = (akun: string) =>
      app.inject({
        method: "POST",
        url: URL_BAYAR,
        headers: { "x-uji-akun": akun },
        payload: { metode: "QRIS" },
      });
    return {
      app,
      bayar,
      maju: (ms: number) => {
        jam += ms;
      },
    };
  }

  it("melewati batas → 429 TERLALU_SERING + Retry-After; akun lain tidak terpengaruh; jendela baru pulih", async () => {
    const t = rakit(3);
    for (let i = 0; i < 3; i++) expect((await t.bayar(AKUN_A)).statusCode).toBe(503);
    const lebih = await t.bayar(AKUN_A);
    expect(lebih.statusCode).toBe(429);
    expect(lebih.json()).toMatchObject({ kode: "TERLALU_SERING" });
    expect(Number(lebih.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    expect(Number(lebih.headers["retry-after"])).toBeLessThanOrEqual(60);
    expect(lebih.headers["cache-control"]).toBe("no-store");
    // Per akun, bukan global.
    expect((await t.bayar(AKUN_B)).statusCode).toBe(503);
    // Jendela 1 menit berikutnya: boleh lagi.
    t.maju(60_000);
    expect((await t.bayar(AKUN_A)).statusCode).toBe(503);
  });

  it("GET status tidak dihitung ke batas bayar; tanpa sesi tidak menghabiskan jatah", async () => {
    const t = rakit(1);
    for (let i = 0; i < 5; i++) {
      const g = await t.app.inject({
        method: "GET",
        url: URL_STATUS,
        headers: { "x-uji-akun": AKUN_A },
      });
      expect(g.statusCode).toBe(503);
      const anon = await t.app.inject({ method: "POST", url: URL_BAYAR, payload: {} });
      expect(anon.statusCode).toBe(401);
    }
    expect((await t.bayar(AKUN_A)).statusCode).toBe(503);
    expect((await t.bayar(AKUN_A)).statusCode).toBe(429);
  });

  it("bawaan 10 per menit bila tidak diatur", async () => {
    const app = buatApp({
      logger: false,
      tagihan: { layanan: null, repoBaca: null, autentikasi: authUji },
    });
    const kode: number[] = [];
    for (let i = 0; i < 11; i++) {
      const r = await app.inject({
        method: "POST",
        url: URL_BAYAR,
        headers: { "x-uji-akun": AKUN_A },
        payload: { metode: "QRIS" },
      });
      kode.push(r.statusCode);
    }
    expect(kode.slice(0, 10).every((k) => k === 503)).toBe(true);
    expect(kode[10]).toBe(429);
  });
});

describe("rute tagihan: C16-01 & bayar-saldo (T-065)", () => {
  const URL_SALDO = `/api/tagihan/${TAGIHAN}/bayar-saldo`;

  it("akun DIBEKUKAN (penolakan membawa akunId): GET status lolos autentikasi; POST bayar & bayar-saldo 403", async () => {
    const app = buatApp({
      logger: false,
      tagihan: {
        layanan: null,
        repoBaca: null,
        repoBayarSaldo: null,
        autentikasi: () => Promise.resolve({ tolak: "AKUN_DIBEKUKAN", akunId: AKUN_A }),
      },
    });
    // Lolos autentikasi → repo null → 503 (bukan 403).
    expect((await app.inject({ method: "GET", url: URL_STATUS })).statusCode).toBe(503);
    for (const [url, payload] of [
      [URL_BAYAR, { metode: "QRIS" }],
      [URL_SALDO, { jumlahDisetujuiRp: 1000 }],
    ] as const) {
      const r = await app.inject({ method: "POST", url, payload });
      expect(r.statusCode).toBe(403);
      expect(r.json()).toMatchObject({ kode: "AKUN_DIBEKUKAN" });
    }
  });

  it("bayar-saldo: body divalidasi (nominal bulat positif, tanpa isian lain), repo null → 503, galat domain → status", async () => {
    const app = buatApp({
      logger: false,
      tagihan: { layanan: null, repoBaca: null, autentikasi: authUji },
    });
    const h = { "x-uji-akun": AKUN_A };
    for (const payload of [
      {},
      { jumlahDisetujuiRp: 0 },
      { jumlahDisetujuiRp: 1.5 },
      { jumlahDisetujuiRp: 1, akunId: AKUN_B },
    ]) {
      const r = await app.inject({ method: "POST", url: URL_SALDO, headers: h, payload });
      expect(r.statusCode).toBe(400);
    }
    expect(
      (
        await app.inject({
          method: "POST",
          url: URL_SALDO,
          headers: h,
          payload: { jumlahDisetujuiRp: 5 },
        })
      ).statusCode,
    ).toBe(503);
    const { GalatBayar } = await import("@nekat/domain");
    const kode = [
      "SALDO_KURANG",
      "TOTAL_BERUBAH",
      "BAYAR_SALDO_TIDAK_TERSEDIA",
      "TAGIHAN_TIDAK_DITEMUKAN",
    ] as const;
    for (const k of kode) {
      const appG = buatApp({
        logger: false,
        tagihan: {
          layanan: null,
          repoBaca: null,
          autentikasi: authUji,
          repoBayarSaldo: { bayar: () => Promise.reject(new GalatBayar(k, "uji")) },
        },
      });
      const r = await appG.inject({
        method: "POST",
        url: URL_SALDO,
        headers: h,
        payload: { jumlahDisetujuiRp: 5 },
      });
      expect(r.statusCode).toBe(k === "TAGIHAN_TIDAK_DITEMUKAN" ? 404 : 409);
      expect(r.json()).toEqual({ kode: k, pesan: "uji" });
    }
  });
});

describe("rute tagihan: audit O-3 akun dibekukan membaca tanpa instruksi bayar", () => {
  it("GET status oleh akun DIBEKUKAN: pembayaran MENUNGGU tanpa instruksi, metodeTersedia kosong; akun aktif tetap melihatnya", async () => {
    const { keRupiah } = await import("@nekat/shared");
    const repoBaca = {
      baca: () =>
        Promise.resolve({
          tagihan: {
            id: TAGIHAN,
            nomor: "INV-UJI",
            status: "DITERBITKAN" as const,
            totalRp: keRupiah(10_000),
            saldoDipakaiRp: keRupiah(0),
            sisaBayarRp: keRupiah(10_000),
            kedaluwarsaPada: new Date(Date.now() + 3_600_000),
            gabungan: false,
            jenis: "GRUP" as const,
          },
          pembayaran: {
            id: "0190f1a2-0000-7000-8000-0000000000dd",
            invoiceId: TAGIHAN,
            metode: "QRIS" as const,
            kanal: null,
            jumlahRp: keRupiah(10_000),
            status: "MENUNGGU" as const,
            xenditRef: "qr-uji",
            instruksi: { jenis: "QRIS" as const, qrString: "000201uji" },
            kedaluwarsaPada: new Date(Date.now() + 3_600_000),
            kunciIdempotensi: `bayar:${TAGIHAN}:1`,
            alasanGagal: null,
          },
        }),
    };
    const layanan = { gateway: { kanalVa: ["BNI"] } } as unknown as LayananBayar;
    const rakit = (beku: boolean) =>
      buatApp({
        logger: false,
        tagihan: {
          layanan,
          repoBaca,
          autentikasi: () =>
            Promise.resolve(
              beku ? { tolak: "AKUN_DIBEKUKAN", akunId: AKUN_A } : { akunId: AKUN_A },
            ),
        },
      });
    const beku = await rakit(true).inject({ method: "GET", url: URL_STATUS });
    expect(beku.statusCode).toBe(200);
    expect(beku.json()).toMatchObject({
      metodeTersedia: [],
      pembayaran: { instruksi: null },
      hanyaBaca: true,
    });
    const aktif = await rakit(false).inject({ method: "GET", url: URL_STATUS });
    expect(
      aktif.json<{ metodeTersedia: unknown[]; pembayaran: { instruksi: unknown } }>().pembayaran
        .instruksi,
    ).not.toBeNull();
    expect(aktif.json<{ metodeTersedia: unknown[] }>().metodeTersedia).toHaveLength(2);
    // Akun aktif: penanda hanya-baca tidak dikirim (FE menampilkan jalan bayar seperti biasa).
    expect(aktif.json<{ hanyaBaca?: boolean }>().hanyaBaca).toBeUndefined();
  });
});
