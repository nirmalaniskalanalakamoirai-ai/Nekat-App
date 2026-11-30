// Tes rute grup tanpa DB (T-022a): autentikasi bawaan 401, 503 tanpa layanan, validasi body ketat.
import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { buatApp, samarkanUrlLog } from "../app.js";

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

  it("401 memakai pesan khusus grup (bukan pesan tagihan)", async () => {
    const r = await buatApp({ logger: false }).inject({ method: "GET", url: "/api/grup/ABCDEF" });
    expect(r.json()).toEqual({
      kode: "BELUM_MASUK",
      pesan: "Silakan masuk dulu untuk ikut Belanja Bareng.",
    });
  });

  it("JSON rusak / content-type salah → 400 INPUT_TIDAK_VALID (bukan 500)", async () => {
    const app = appMasuk();
    const rusak = await app.inject({
      method: "PUT",
      url: `/api/grup/ABCDEF/keranjang/${SJ}`,
      headers: { "content-type": "application/json" },
      payload: "{qty:",
    });
    expect(rusak.statusCode).toBe(400);
    expect(rusak.json()).toMatchObject({ kode: "INPUT_TIDAK_VALID" });
    const tipe = await app.inject({
      method: "PUT",
      url: `/api/grup/ABCDEF/keranjang/${SJ}`,
      headers: { "content-type": "application/x-tidak-dikenal" },
      payload: "qty=1",
    });
    expect(tipe.statusCode).toBe(400);
  });
});

describe("penyamaran kode grup di log akses", () => {
  it("samarkanUrlLog", () => {
    expect(samarkanUrlLog("/api/grup/AB2CDE")).toBe("/api/grup/[kode]");
    expect(samarkanUrlLog("/api/grup/ab2cde/keranjang/x?ref=Q")).toBe(
      "/api/grup/[kode]/keranjang/x",
    );
    expect(samarkanUrlLog("/api/grup")).toBe("/api/grup");
    expect(samarkanUrlLog("/api/katalog/produk?q=gula")).toBe("/api/katalog/produk");
  });

  it("log permintaan tidak memuat kode grup", async () => {
    const baris: string[] = [];
    const stream = new Writable({
      write(chunk: Buffer, _enc, cb) {
        baris.push(chunk.toString());
        cb();
      },
    });
    const app = buatApp({ logStream: stream });
    await app.inject({ method: "GET", url: "/api/grup/QW7RTY" });
    await app.close();
    const log = baris.join("");
    expect(log).toContain("/api/grup/[kode]");
    expect(log).not.toContain("QW7RTY");
  });
});
