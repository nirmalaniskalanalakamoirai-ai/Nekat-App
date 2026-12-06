// Tes rute grup tanpa DB (T-022a): autentikasi bawaan 401, 503 tanpa layanan, validasi body ketat.
import { Writable } from "node:stream";
import { galatGrup } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { buatApp, samarkanUrlLog } from "../app.js";
import type { LayananGrup } from "./layanan.js";
import type { BatasGrup } from "./rute.js";

/** Penangkap log JSON pino (untuk tes redaksi & level). */
function penangkapLog() {
  const baris: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      baris.push(chunk.toString());
      cb();
    },
  });
  return { stream, teks: () => baris.join(""), baris };
}

/** Layanan palsu: hanya `baca` yang dipakai tes ini. */
const layananPalsu = (baca: () => Promise<unknown>) => ({ baca }) as unknown as LayananGrup;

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
    expect(samarkanUrlLog("//api//grup//AB2CDE/x")).toBe("/api/grup/[kode]/x");
    expect(samarkanUrlLog("/API/Grup/AB2CDE")).toBe("/api/grup/[kode]");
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
    // Path ganda & rute tidak dikenal (404 bawaan Fastify mencatat URL mentah) juga tersamarkan.
    await app.inject({ method: "GET", url: "/api//grup/QW7RTY" });
    const nf = await app.inject({ method: "GET", url: "/api/grup/QW7RTY/tidak/ada/sama/sekali" });
    expect(nf.statusCode).toBe(404);
    expect(nf.body).not.toContain("QW7RTY");
    await app.close();
    const log = baris.join("");
    expect(log).toContain("/api/grup/[kode]");
    expect(log).not.toContain("QW7RTY");
  });
});

describe("batas enumerasi & galat database (layanan palsu)", () => {
  const app = (baca: () => Promise<unknown>, batas: Partial<BatasGrup>, logStream?: Writable) =>
    buatApp({
      ...(logStream ? { logStream } : { logger: false }),
      grup: {
        layanan: layananPalsu(baca),
        autentikasi: () => Promise.resolve({ akunId: AKUN }),
        batas,
      },
    });

  it("burst 100 GET paralel kode tidak ada: jumlah 404 ≤ batas (tanpa celah TOCTOU)", async () => {
    let dipanggil = 0;
    const a = app(
      async () => {
        dipanggil++;
        await new Promise((r) => setTimeout(r, 5));
        return null;
      },
      { enumerasiPerAkunPerMenit: 3, permintaanPerAkunPerMenit: 1_000 },
    );
    const hasil = await Promise.all(
      Array.from({ length: 100 }, () => a.inject({ method: "GET", url: "/api/grup/ZZZZZZ" })),
    );
    const n404 = hasil.filter((x) => x.statusCode === 404).length;
    expect(n404).toBeLessThanOrEqual(3);
    expect(hasil.filter((x) => x.statusCode === 429).length).toBe(100 - n404);
    expect(dipanggil).toBeLessThanOrEqual(3);
  });

  it("hasil bukan 404 mengembalikan jatah (paralel)", async () => {
    const a = app(() => Promise.reject(Object.assign(new Error("x"), { statusCode: 400 })), {
      enumerasiPerAkunPerMenit: 3,
      permintaanPerAkunPerMenit: 1_000,
    });
    const hasil = await Promise.all(
      Array.from({ length: 20 }, () => a.inject({ method: "GET", url: "/api/grup/ZZZZZZ" })),
    );
    // Paralel: sebagian bisa 429 selama jatah sedang direservasi, tetapi tidak ada yang "habis permanen".
    expect(hasil.some((x) => x.statusCode === 400)).toBe(true);
    const lagi = await a.inject({ method: "GET", url: "/api/grup/ZZZZZZ" });
    expect(lagi.statusCode).toBe(400);
  });

  it("batas umum per IP → 429", async () => {
    const a = app(() => Promise.resolve(null), {
      permintaanPerIpPerMenit: 2,
      permintaanPerAkunPerMenit: 1_000,
      enumerasiPerAkunPerMenit: 1_000,
      enumerasiPerIpPerMenit: 1_000,
    });
    const st: number[] = [];
    for (let i = 0; i < 3; i++)
      st.push((await a.inject({ method: "GET", url: "/api/grup/ZZZZZZ" })).statusCode);
    expect(st).toEqual([404, 404, 429]);
  });

  it.each(["55P03", "57014"])(
    "SQLSTATE %s (lock/statement timeout) → 503 + Retry-After, bukan error",
    async (kode) => {
      const log = penangkapLog();
      const galat = new Error("Failed query", {
        cause: Object.assign(new Error("db"), { code: kode }),
      });
      const a = app(() => Promise.reject(galat), {}, log.stream);
      const r = await a.inject({ method: "GET", url: "/api/grup/ABCDEF" });
      await a.close();
      expect(r.statusCode).toBe(503);
      expect(r.headers["retry-after"]).toBe("2");
      expect(r.json()).toMatchObject({ kode: "GRUP_SIBUK" });
      const level = log.baris.map((b) => (JSON.parse(b) as { level: number }).level);
      expect(level.every((l) => l < 50)).toBe(true);
    },
  );

  it("galat lain tetap 500 dan dicatat error", async () => {
    const log = penangkapLog();
    const a = app(() => Promise.reject(new Error("rusak")), {}, log.stream);
    const r = await a.inject({ method: "GET", url: "/api/grup/ABCDEF" });
    await a.close();
    expect(r.statusCode).toBe(500);
    expect(log.baris.some((b) => (JSON.parse(b) as { level: number }).level === 50)).toBe(true);
  });
});

describe("T-024b (LG-01): tujuan kode drop point", () => {
  /** Layanan palsu: mencatat tujuan yang diteruskan rute, lalu menolak (konteks tidak dibutuhkan). */
  const appCatat = () => {
    const dicatat: unknown[] = [];
    const tolak = (t: unknown) => {
      dicatat.push(t);
      return Promise.reject(galatGrup("TUJUAN_TIDAK_VALID"));
    };
    const layanan = {
      gabung: (_a: string, _k: string, t: unknown) => tolak(t),
      buat: (_a: string, _s: string, t: unknown) => tolak(t),
    } as unknown as LayananGrup;
    const app = buatApp({
      logger: false,
      grup: { layanan, autentikasi: () => Promise.resolve({ akunId: AKUN }) },
    });
    return { app, dicatat };
  };

  it("bentuk kode diteruskan sebagai DROP_POINT_KODE (huruf kecil); bentuk id lama tetap", async () => {
    const { app, dicatat } = appCatat();
    const g = await app.inject({
      method: "POST",
      url: "/api/grup/ABCDEF/gabung",
      payload: { tujuan: { jenis: "DROP_POINT", dropPointKode: "DP-Melati-1" } },
    });
    expect(g.statusCode).toBe(422);
    expect(g.json()).toMatchObject({ kode: "TUJUAN_TIDAK_VALID" });
    const b = await app.inject({
      method: "POST",
      url: "/api/grup",
      payload: { slotKirimId: SJ, tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-melati-1" } },
    });
    expect(b.statusCode).toBe(422);
    const lama = await app.inject({
      method: "POST",
      url: "/api/grup/ABCDEF/gabung",
      payload: { tujuan: { jenis: "DROP_POINT", dropPointId: SJ.toUpperCase() } },
    });
    expect(lama.statusCode).toBe(422);
    expect(dicatat).toEqual([
      { jenis: "DROP_POINT_KODE", dropPointKode: "dp-melati-1" },
      { jenis: "DROP_POINT_KODE", dropPointKode: "dp-melati-1" },
      { jenis: "DROP_POINT", dropPointId: SJ },
    ]);
  });

  it("bentuk kode tidak sah → 400 (sebelum layanan)", async () => {
    const { app, dicatat } = appCatat();
    for (const tujuan of [
      { jenis: "DROP_POINT", dropPointKode: "" },
      { jenis: "DROP_POINT", dropPointKode: "dp melati" },
      { jenis: "DROP_POINT", dropPointKode: "dp--1" },
      { jenis: "DROP_POINT", dropPointKode: "x".repeat(65) },
      { jenis: "DROP_POINT", dropPointKode: 12 },
      { jenis: "DROP_POINT", dropPointKode: "dp-1", dropPointId: SJ },
      { jenis: "DROP_POINT", dropPointKode: "dp-1", zonaKode: "z-1" },
      { jenis: "ALAMAT", dropPointKode: "dp-1" },
    ]) {
      const r = await app.inject({
        method: "POST",
        url: "/api/grup/ABCDEF/gabung",
        payload: { tujuan },
      });
      expect(r.statusCode, JSON.stringify(tujuan)).toBe(400);
      expect(r.json()).toEqual({ kode: "INPUT_TIDAK_VALID", pesan: "Permintaan tidak valid." });
    }
    expect(dicatat).toEqual([]);
  });
});
