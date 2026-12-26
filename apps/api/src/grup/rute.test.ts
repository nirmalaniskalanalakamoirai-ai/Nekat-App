// Tes rute grup tanpa DB (T-022a): autentikasi bawaan 401, 503 tanpa layanan, validasi body ketat.
import { Writable } from "node:stream";
import { keRupiah } from "@nekat/shared";
import { describe, expect, it } from "vitest";
import { buatApp, samarkanUrlLog } from "../app.js";
import type { KonteksGrup, LayananGrup } from "./layanan.js";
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
  ["GET", "/api/grup/saya", undefined],
  ["GET", "/api/grup/slot-kirim?zona=zona-pilot", undefined],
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

  it("LG-01 (T-033b): gabung lewat dropPointKode diteruskan ke layanan; kode tidak sah / campuran → 400", async () => {
    const diterima: unknown[] = [];
    const app = buatApp({
      logger: false,
      grup: {
        layanan: {
          gabung: (_a: string, _k: string, t: unknown) => {
            diterima.push(t);
            return Promise.resolve(null);
          },
        } as unknown as LayananGrup,
        autentikasi: () => Promise.resolve({ akunId: AKUN }),
        batas: { enumerasiPerAkunPerMenit: 1_000, enumerasiPerIpPerMenit: 1_000 },
      },
    });
    const ok = await app.inject({
      method: "POST",
      url: "/api/grup/ABCDEF/gabung",
      payload: { tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-pusat-1" } },
    });
    expect(ok.statusCode).toBe(404); // layanan palsu: kode tidak ada
    expect(diterima).toEqual([{ jenis: "DROP_POINT", dropPointKode: "dp-pusat-1" }]);
    for (const tujuan of [
      { jenis: "DROP_POINT", dropPointKode: "DP PUSAT" },
      { jenis: "DROP_POINT", dropPointKode: "dp-1", dropPointId: SJ },
      { jenis: "ALAMAT", dropPointKode: "dp-1" },
    ]) {
      const r = await app.inject({
        method: "POST",
        url: "/api/grup/ABCDEF/gabung",
        payload: { tujuan },
      });
      expect(r.statusCode, JSON.stringify(tujuan)).toBe(400);
    }
    expect(diterima).toHaveLength(1);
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
    // T-027: rute statis "saya" bukan kode → tetap terbaca di log.
    expect(samarkanUrlLog("/api/grup/saya")).toBe("/api/grup/saya");
    expect(samarkanUrlLog("/api/grup/sayaku")).toBe("/api/grup/[kode]");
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

describe("GET /api/grup/saya (T-027, layanan palsu)", () => {
  const AKUN_LAIN = "00000000-0000-7000-8000-0000000000cc";
  // FIKTIF: angka uji, bukan harga/minimum NEKAT.
  const konteks: KonteksGrup = {
    keadaan: {
      jenis: "ANGGOTA",
      grup: {
        id: "00000000-0000-7000-8000-0000000000d1",
        kode: "QW7RTY",
        status: "DIBUKA",
        tagihanDiterbitkanPada: null,
        minAkun: 3,
        gudangId: "00000000-0000-7000-8000-0000000000d2",
        zonaId: "00000000-0000-7000-8000-0000000000d3",
      },
      slot: {
        id: "00000000-0000-7000-8000-0000000000d4",
        tanggal: "2099-01-02",
        mulai: "09:00:00",
        selesai: "12:00:00",
        cutOffPada: new Date("2099-01-01T13:00:00Z"),
        status: "DIBUKA",
      },
      saya: { pesertaId: "p-saya", peran: "ANGGOTA" },
      anggota: [
        {
          pesertaId: "p-host",
          peran: "HOST",
          samaran: "Sa***",
          saya: false,
          bergabungPada: new Date(0),
        },
      ],
      barisSemua: [{ akunId: AKUN_LAIN, satuanJualId: SJ, qty: 7 }],
      barisSaya: [{ satuanJualId: SJ, qty: 1 }],
    },
    syarat: {
      akunBerbarang: 2,
      totalGrup: keRupiah(4444),
      totalJenuh: false,
      terpenuhi: false,
      kurangAkun: 1,
      kurangRupiah: keRupiah(556),
      minAkun: 3,
      minTotal: keRupiah(5000),
    },
    satuan: new Map(),
  };

  const appSaya = (grupSaya: (akunId: string) => Promise<KonteksGrup[]>) =>
    buatApp({
      logger: false,
      grup: {
        layanan: { grupSaya } as unknown as LayananGrup,
        autentikasi: () => Promise.resolve({ akunId: AKUN }),
      },
    });

  it("200: ringkasan syarat grup milik akun sesi, akunId dari sesi, no-store", async () => {
    let diminta = "";
    const r = await appSaya((a) => {
      diminta = a;
      return Promise.resolve([konteks]);
    }).inject({ method: "GET", url: "/api/grup/saya" });
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(diminta).toBe(AKUN);
    expect(r.json()).toEqual({
      grup: [
        {
          kode: "QW7RTY",
          pathLink: "/g/QW7RTY",
          status: "DIBUKA",
          tagihanTerbit: false,
          peranSaya: "ANGGOTA",
          slot: {
            id: "00000000-0000-7000-8000-0000000000d4",
            tanggal: "2099-01-02",
            mulai: "09:00:00",
            selesai: "12:00:00",
            cutOffPada: "2099-01-01T13:00:00.000Z",
          },
          syarat: {
            akunBerbarang: 2,
            minAkun: 3,
            kurangAkun: 1,
            totalGrup: 4444,
            totalJenuh: false,
            minTotal: 5000,
            kurangRupiah: 556,
            terpenuhi: false,
          },
          // Layanan palsu tanpa kode zona → null (T-064).
          zonaKode: null,
        },
      ],
    });
  });

  it("K-32: tanpa keranjang, anggota/samaran, id akun, gudang, zona", async () => {
    const r = await appSaya(() => Promise.resolve([konteks])).inject({
      method: "GET",
      url: "/api/grup/saya",
    });
    for (const terlarang of [
      AKUN,
      AKUN_LAIN,
      "Sa***",
      "samaran",
      "anggota",
      "keranjang",
      "qtyDiKeranjang",
      "p-saya",
      "0000000000d1",
      "0000000000d2",
      "0000000000d3",
    ]) {
      expect(r.body).not.toContain(terlarang);
    }
  });

  it.each(["AKUN_DIBEKUKAN", "AKUN_DIHAPUS"] as const)(
    "akun %s → 403 dengan kode jelas, layanan tidak dipanggil",
    async (tolak) => {
      let dipanggil = false;
      const a = buatApp({
        logger: false,
        grup: {
          layanan: {
            grupSaya: () => {
              dipanggil = true;
              return Promise.resolve([]);
            },
          } as unknown as LayananGrup,
          autentikasi: () => Promise.resolve({ tolak }),
        },
      });
      const r = await a.inject({ method: "GET", url: "/api/grup/saya" });
      expect(r.statusCode).toBe(403);
      expect(r.json()).toMatchObject({ kode: tolak });
      expect(r.headers["cache-control"]).toBe("no-store");
      expect(dipanggil).toBe(false);
    },
  );

  it("tanpa grup → daftar kosong (bukan 404)", async () => {
    const r = await appSaya(() => Promise.resolve([])).inject({
      method: "GET",
      url: "/api/grup/saya",
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ grup: [] });
  });

  it("tidak memakai jatah enumerasi kode (rute statis)", async () => {
    const a = buatApp({
      logger: false,
      grup: {
        layanan: { grupSaya: () => Promise.resolve([]) } as unknown as LayananGrup,
        autentikasi: () => Promise.resolve({ akunId: AKUN }),
        batas: { enumerasiPerAkunPerMenit: 1, permintaanPerAkunPerMenit: 1_000 },
      },
    });
    const st: number[] = [];
    for (let i = 0; i < 3; i++)
      st.push((await a.inject({ method: "GET", url: "/api/grup/saya" })).statusCode);
    expect(st).toEqual([200, 200, 200]);
  });
});

describe("GET /api/grup/slot-kirim (T-033c, layanan palsu)", () => {
  const SLOT = {
    id: "00000000-0000-7000-8000-0000000000cc",
    tanggal: "2030-01-10",
    mulai: "09:00:00",
    selesai: "12:00:00",
    cutOffPada: new Date("2030-01-09T13:00:00Z"),
    status: "DIBUKA",
  };
  const appSlot = (hasil: unknown, diminta: string[] = []) =>
    buatApp({
      logger: false,
      grup: {
        layanan: {
          slotBuatGrup: (zona: string) => {
            diminta.push(zona);
            return Promise.resolve(hasil);
          },
        } as unknown as LayananGrup,
        autentikasi: () => Promise.resolve({ akunId: AKUN }),
      },
    });

  it("200: slot dari layanan (field publik saja), zona diteruskan, no-store", async () => {
    const diminta: string[] = [];
    const r = await appSlot([SLOT], diminta).inject({
      method: "GET",
      url: "/api/grup/slot-kirim?zona=zona-pilot",
    });
    expect(r.statusCode).toBe(200);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.json()).toEqual({
      slot: [
        {
          id: SLOT.id,
          tanggal: "2030-01-10",
          mulai: "09:00:00",
          selesai: "12:00:00",
          cutOffPada: "2030-01-09T13:00:00.000Z",
        },
      ],
    });
    expect(diminta).toEqual(["zona-pilot"]);
  });

  it("zona tidak dikenal → 404 ZONA_TIDAK_DITEMUKAN; kosong → daftar kosong", async () => {
    const r = await appSlot(null).inject({ method: "GET", url: "/api/grup/slot-kirim?zona=z-x" });
    expect(r.statusCode).toBe(404);
    expect(r.json<{ kode: string }>().kode).toBe("ZONA_TIDAK_DITEMUKAN");
    const k = await appSlot([]).inject({ method: "GET", url: "/api/grup/slot-kirim?zona=z-x" });
    expect(k.json()).toEqual({ slot: [] });
  });

  it("query ketat: tanpa zona / format salah / field lain → 400", async () => {
    const app = appSlot([]);
    for (const url of [
      "/api/grup/slot-kirim",
      "/api/grup/slot-kirim?zona=ZONA%20PILOT",
      "/api/grup/slot-kirim?zona=z-1&akunId=x",
    ]) {
      const r = await app.inject({ method: "GET", url });
      expect(r.statusCode, url).toBe(400);
    }
  });
});
