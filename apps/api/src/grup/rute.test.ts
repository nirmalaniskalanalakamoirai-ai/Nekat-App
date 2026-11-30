// Tes rute grup tanpa DB (T-022a): autentikasi bawaan 401, 503 tanpa layanan, validasi body ketat.
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";

const AKUN = "00000000-0000-7000-8000-0000000000aa";
const SJ = "00000000-0000-7000-8000-0000000000bb";

const RUTE = [
  ["POST", "/api/grup", { slotKirimId: SJ, tujuan: { jenis: "DROP_POINT", dropPointId: SJ } }],
  ["GET", "/api/grup/ABCDEF", undefined],
  ["POST", "/api/grup/ABCDEF/gabung", { tujuan: { jenis: "DROP_POINT", dropPointId: SJ } }],
  ["PUT", `/api/grup/ABCDEF/keranjang/${SJ}`, { qty: 1 }],
  ["DELETE", `/api/grup/ABCDEF/keranjang/${SJ}`, undefined],
  ["POST", "/api/grup/ABCDEF/keluar", undefined],
] as const;

describe("rute grup (tanpa DB)", () => {
  it("bawaan (T-016 belum disuntikkan): semua 401 + no-store", async () => {
    const app = buatApp({ logger: false });
    for (const [method, url, payload] of RUTE) {
      const r = await app.inject({
        method,
        url,
        headers: { "x-uji-akun": AKUN },
        ...(payload ? { payload } : {}),
      });
      expect(r.statusCode, `${method} ${url}`).toBe(401);
      expect(r.headers["cache-control"]).toBe("no-store");
    }
  });

  const appMasuk = () =>
    buatApp({
      logger: false,
      grup: { layanan: null, autentikasi: () => Promise.resolve({ akunId: AKUN }) },
    });

  it("lolos autentikasi tanpa layanan → 503", async () => {
    const app = appMasuk();
    for (const [method, url, payload] of RUTE) {
      const r = await app.inject({ method, url, ...(payload ? { payload } : {}) });
      expect(r.statusCode, `${method} ${url}`).toBe(503);
    }
  });

  it("body ketat: akunId/harga dari klien → 400; qty bukan bilangan bulat positif → 400", async () => {
    const app = appMasuk();
    const kasus = [
      [
        "POST",
        "/api/grup",
        { slotKirimId: SJ, tujuan: { jenis: "DROP_POINT", dropPointId: SJ }, akunId: AKUN },
      ],
      [
        "POST",
        "/api/grup",
        { slotKirimId: SJ, tujuan: { jenis: "DROP_POINT", dropPointId: SJ, zonaId: SJ } },
      ],
      ["PUT", `/api/grup/ABCDEF/keranjang/${SJ}`, { qty: 1, harga: 1 }],
      ["PUT", `/api/grup/ABCDEF/keranjang/${SJ}`, { qty: 0 }],
      ["PUT", `/api/grup/ABCDEF/keranjang/${SJ}`, { qty: -2 }],
      ["PUT", `/api/grup/ABCDEF/keranjang/bukan-uuid`, { qty: 1 }],
    ] as const;
    for (const [method, url, payload] of kasus) {
      const r = await app.inject({ method, url, payload });
      expect(r.statusCode, JSON.stringify(payload)).toBe(400);
      expect(r.json()).toEqual({ kode: "INPUT_TIDAK_VALID", pesan: "Permintaan tidak valid." });
    }
  });
});
