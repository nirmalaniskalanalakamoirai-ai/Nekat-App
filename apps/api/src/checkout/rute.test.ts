// Tes rute checkout T-033b dengan layanan palsu (tanpa DB): autentikasi, body ketat (harga/berat dari
// klien ditolak), pemetaan galat → HTTP, no-store, batas laju, 404 kode rusak. SEMUA DATA FIKTIF.
import { GalatCheckout, galatGrup } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import type { LayananCheckout } from "./layanan.js";
import type { BatasCheckout } from "./rute.js";

const AKUN = "00000000-0000-7000-8000-000000000001";
const KODE = "ABCDEF";

type Panggilan = { metode: string; arg: unknown[] }[];

function layananPalsu(o: { galat?: Error; panggilan?: Panggilan } = {}) {
  const catat = (metode: string, arg: unknown[]) => {
    o.panggilan?.push({ metode, arg });
    if (o.galat) throw o.galat;
  };
  return {
    pratinjau: (...arg: unknown[]) => {
      catat("pratinjau", arg);
      return Promise.resolve(null);
    },
    ubahTujuan: (...arg: unknown[]) => {
      catat("ubahTujuan", arg);
      return Promise.resolve();
    },
    ubahSiap: (...arg: unknown[]) => {
      catat("ubahSiap", arg);
      return Promise.resolve();
    },
    terbitkan: (...arg: unknown[]) => {
      catat("terbitkan", arg);
      return Promise.resolve({
        jenis: "BARU" as const,
        grupId: "g",
        caraBayar: "SENDIRI" as const,
        jumlahTagihan: 3,
        tagihanSaya: [
          {
            id: "inv-1",
            nomor: "NKT-1",
            status: "DITERBITKAN",
            gabungan: false,
            pembayarAkunId: AKUN,
            totalRp: 2_200,
            saldoDipakaiRp: 0,
            sisaBayarRp: 2_200,
            kedaluwarsaPada: new Date("2099-01-01T00:00:00Z"),
          },
        ],
      });
    },
    tagihanSaya: () => Promise.resolve([]),
  } as unknown as LayananCheckout;
}

function app(
  o: { layanan?: LayananCheckout | null; batas?: Partial<BatasCheckout>; tolak?: "CSRF" } = {},
) {
  return buatApp({
    logger: false,
    checkout: {
      layanan: o.layanan === undefined ? layananPalsu() : o.layanan,
      autentikasi: (req) => {
        if (o.tolak) return Promise.resolve({ tolak: o.tolak });
        const h = req.headers["x-uji-akun"];
        return Promise.resolve(typeof h === "string" ? { akunId: h } : null);
      },
      ...(o.batas ? { batas: o.batas } : {}),
    },
  });
}

const terbit = (
  a: ReturnType<typeof app>,
  body: unknown,
  akun: string | null = AKUN,
  kode = KODE,
) =>
  a.inject({
    method: "POST",
    url: `/api/grup/${kode}/tagihan`,
    headers: akun ? { "x-uji-akun": akun } : {},
    payload: body as Record<string, unknown>,
  });

describe("rute checkout T-033b", () => {
  it("tanpa sesi → 401; CSRF/akun beku → 403 (hook T-016c); tanpa layanan → 503 setelah login", async () => {
    expect((await terbit(app(), {}, null)).statusCode).toBe(401);
    expect((await terbit(app({ tolak: "CSRF" }), {})).statusCode).toBe(403);
    const r = await terbit(app({ layanan: null }), { caraBayar: "SENDIRI", pakaiSaldo: false });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ kode: "CHECKOUT_BELUM_SIAP" });
  });

  it("body ketat: harga, berat, ongkir, nominal, akunId, kunci rusak → 400 tanpa memanggil layanan", async () => {
    const panggilan: Panggilan = [];
    const a = app({ layanan: layananPalsu({ panggilan }) });
    for (const body of [
      {},
      { caraBayar: "SENDIRI" },
      { caraBayar: "LAIN", pakaiSaldo: false },
      { caraBayar: "SENDIRI", pakaiSaldo: false, hargaRp: 1 },
      { caraBayar: "SENDIRI", pakaiSaldo: false, beratGram: 1 },
      { caraBayar: "SENDIRI", pakaiSaldo: false, ongkirRp: 0 },
      { caraBayar: "SENDIRI", pakaiSaldo: false, totalRp: 0 },
      { caraBayar: "SENDIRI", pakaiSaldo: false, akunId: AKUN },
      { caraBayar: "SENDIRI", pakaiSaldo: false, kunciIdempotensi: "pendek" },
      { caraBayar: "SENDIRI", pakaiSaldo: false, kunciIdempotensi: "spasi tidak boleh!!" },
      // Probe R4: bayar semua / pakai saldo tanpa total disetujui; total negatif / pecahan.
      { caraBayar: "HOST", pakaiSaldo: false },
      { caraBayar: "SENDIRI", pakaiSaldo: true },
      { caraBayar: "SENDIRI", pakaiSaldo: true, totalDisetujuiRp: -1 },
      { caraBayar: "SENDIRI", pakaiSaldo: true, totalDisetujuiRp: 1.5 },
    ]) {
      const r = await terbit(a, body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
    }
    const tujuan = await a.inject({
      method: "PUT",
      url: `/api/grup/${KODE}/tujuan`,
      headers: { "x-uji-akun": AKUN },
      payload: { tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-1" }, zonaId: "x" },
    });
    expect(tujuan.statusCode).toBe(400);
    const siap = await a.inject({
      method: "PUT",
      url: `/api/grup/${KODE}/siap`,
      headers: { "x-uji-akun": AKUN },
      payload: { siap: true, saldoRp: 1 },
    });
    expect(siap.statusCode).toBe(400);
    expect(panggilan).toEqual([]);
  });

  it("201 + no-store; akunId dari sesi; kode dinormalisasi; kode rusak → 404", async () => {
    const panggilan: Panggilan = [];
    const a = app({ layanan: layananPalsu({ panggilan }) });
    const r = await terbit(
      a,
      {
        caraBayar: "HOST",
        pakaiSaldo: true,
        kunciIdempotensi: "kunci-uji-0001",
        totalDisetujuiRp: 6_600,
      },
      AKUN,
      "abcdef",
    );
    expect(r.statusCode).toBe(201);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(r.json()).toMatchObject({
      ulang: false,
      jumlahTagihan: 3,
      tagihanSaya: [{ totalRp: 2_200 }],
    });
    expect(r.body).not.toContain(AKUN);
    expect(panggilan[0]).toEqual({
      metode: "terbitkan",
      arg: [
        AKUN,
        KODE,
        { caraBayar: "HOST", pakaiSaldo: true, kunci: "kunci-uji-0001", totalDisetujuiRp: 6_600 },
      ],
    });
    expect(
      (await terbit(a, { caraBayar: "SENDIRI", pakaiSaldo: false }, AKUN, "AB-123")).statusCode,
    ).toBe(404);
  });

  it("LG-01: tujuan lewat dropPointKode diteruskan sebagai kode; 204", async () => {
    const panggilan: Panggilan = [];
    const a = app({ layanan: layananPalsu({ panggilan }) });
    const r = await a.inject({
      method: "PUT",
      url: `/api/grup/${KODE}/tujuan`,
      headers: { "x-uji-akun": AKUN },
      payload: { tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-pusat-1" } },
    });
    expect(r.statusCode).toBe(204);
    expect(panggilan[0]?.arg[2]).toEqual({ jenis: "DROP_POINT", dropPointKode: "dp-pusat-1" });
  });

  it("pemetaan galat checkout & grup → HTTP + rincian aman", async () => {
    const kasus: [Error, number, string][] = [
      [new GalatCheckout("BUKAN_HOST"), 403, "BUKAN_HOST"],
      [new GalatCheckout("ANGGOTA_BELUM_SIAP", { jumlah: 2 }), 409, "ANGGOTA_BELUM_SIAP"],
      [new GalatCheckout("STOK_KURANG", { satuanJualIds: ["sj-1"] }), 422, "STOK_KURANG"],
      [new GalatCheckout("STOK_SEDANG_DICEK"), 503, "STOK_SEDANG_DICEK"],
      [
        new GalatCheckout("ONGKIR_TIDAK_TERSEDIA", { kodeOngkir: "ARMADA_KOSONG" }),
        503,
        "ONGKIR_TIDAK_TERSEDIA",
      ],
      [new GalatCheckout("TAGIHAN_SUDAH_TERBIT"), 409, "TAGIHAN_SUDAH_TERBIT"],
      [new GalatCheckout("KONFIGURASI_BELUM_SIAP"), 503, "KONFIGURASI_BELUM_SIAP"],
      [galatGrup("ZONA_BERBEDA"), 403, "ZONA_BERBEDA"],
      [galatGrup("GRUP_TIDAK_DITEMUKAN"), 404, "GRUP_TIDAK_DITEMUKAN"],
      [Object.assign(new Error("lock"), { code: "55P03" }), 503, "GRUP_SIBUK"],
      [new Error("rahasia query $1"), 500, "INTERNAL"],
    ];
    for (const [galat, status, kode] of kasus) {
      const r = await terbit(app({ layanan: layananPalsu({ galat }) }), {
        caraBayar: "SENDIRI",
        pakaiSaldo: false,
      });
      expect(r.statusCode, kode).toBe(status);
      expect(r.json()).toMatchObject({ kode });
      expect(r.body).not.toContain("rahasia");
    }
    const s = await terbit(
      app({
        layanan: layananPalsu({
          galat: new GalatCheckout("STOK_KURANG", { satuanJualIds: ["sj-1"] }),
        }),
      }),
      { caraBayar: "SENDIRI", pakaiSaldo: false },
    );
    expect(s.json()).toMatchObject({ rincian: { satuanJualIds: ["sj-1"] } });
  });

  it("batas laju POST tagihan per akun → 429 + Retry-After", async () => {
    const a = app({ batas: { terbitPerAkunPerMenit: 2 } });
    const body = { caraBayar: "SENDIRI", pakaiSaldo: false };
    expect((await terbit(a, body)).statusCode).toBe(201);
    expect((await terbit(a, body)).statusCode).toBe(201);
    const r = await terbit(a, body);
    expect(r.statusCode).toBe(429);
    expect(r.headers["retry-after"]).toBeDefined();
  });

  it("CU-05: query pratinjau ketat — pakaiSaldo hanya literal 1", async () => {
    const a = app();
    const get = (q: string) =>
      a.inject({
        method: "GET",
        url: `/api/grup/${KODE}/checkout${q}`,
        headers: { "x-uji-akun": AKUN },
      });
    expect((await get("?pakaiSaldo=1")).statusCode).toBe(404);
    expect((await get("?pakaiSaldo=1&mode=HOST")).statusCode).toBe(404);
    for (const q of ["?pakaiSaldo=0", "?pakaiSaldo=true", "?pakaiSaldo=", "?saldo=1"]) {
      expect((await get(q)).statusCode).toBe(400);
    }
  });

  it("pratinjau bukan peserta / kode tidak ada → 404", async () => {
    const r = await app().inject({
      method: "GET",
      url: `/api/grup/${KODE}/checkout`,
      headers: { "x-uji-akun": AKUN },
    });
    expect(r.statusCode).toBe(404);
  });
});
