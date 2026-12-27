// Tes rute POST /api/ongkir/pratinjau (T-031) dengan repo palsu: autentikasi pembeli T-016c, body
// ketat (TC-OS-31), drop point = 0, antar rumah = rumus domain, gagal tertutup bila tarif kosong,
// kode galat → status HTTP, respons tanpa koordinat/jarak/tarif. Angka & koordinat FIKTIF.
import type { RepoPratinjauOngkir, TujuanPratinjau, TujuanPratinjauMasukan } from "@nekat/db";
import { type KonfigArmada, type SumberJarak } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import type { KonfigLokasi } from "../lokasi.js";
import { LayananOngkir, type PeristiwaPratinjau } from "./layanan.js";

const AKUN = "0190f1a2-0000-7000-8000-0000000000aa";
const ALAMAT = "0190f1a2-0000-7000-8000-0000000000a1";
const DP = "0190f1a2-0000-7000-8000-0000000000d1";
const SJ1 = "0190f1a2-0000-7000-8000-000000000051";
const SJ2 = "0190f1a2-0000-7000-8000-000000000052";
const SJ_NOL = "0190f1a2-0000-7000-8000-000000000050";

const LOKASI: KonfigLokasi = {
  versi: 1,
  uji: true,
  gudang: [{ kode: "gudang-uji", nama: "Gudang Uji", jenis: "PUSAT", lat: -6.2, lng: 106.6 }],
  zona: [
    {
      kode: "zona-uji",
      namaKelurahan: "Kelurahan Uji",
      gudang: "gudang-uji",
      dropPoint: [{ kode: "dp-uji", nama: "DP Uji", lat: -6.2, lng: 106.6, radiusMeter: 2500 }],
    },
  ],
};

const MOTOR: KonfigArmada = {
  kode: "MOTOR",
  aktif: true,
  kapasitasGram: 20_000,
  tarif: { dasarRp: 5_000, perKgRp: 1_000, perKmRp: 2_000 },
};
const PICKUP: KonfigArmada = {
  kode: "PICKUP",
  aktif: true,
  kapasitasGram: 500_000,
  tarif: { dasarRp: 50_000, perKgRp: 100, perKmRp: 6_000 },
};

interface OpsiPalsu {
  armada?: KonfigArmada[];
  tujuan?: TujuanPratinjau;
  mitra?: boolean;
}

function repoPalsu(o: OpsiPalsu = {}) {
  const panggilan: { akunId: string; t: TujuanPratinjauMasukan }[] = [];
  let bacaArmada = 0;
  const repo: RepoPratinjauOngkir = {
    bacaArmada: () => {
      bacaArmada++;
      return Promise.resolve(o.armada ?? [MOTOR, PICKUP]);
    },
    tujuan(akunId, t) {
      panggilan.push({ akunId, t });
      if (o.tujuan !== undefined) return Promise.resolve(o.tujuan);
      if (t.jenis === "ALAMAT") {
        return Promise.resolve(
          t.alamatId === ALAMAT
            ? {
                jenis: "ALAMAT",
                zonaKode: "zona-uji",
                zonaAktif: true,
                gudangKode: "gudang-uji",
                titik: { lat: -6.21, lng: 106.6 },
                ongkirMinimumRp: 0,
              }
            : null,
        );
      }
      return Promise.resolve({
        jenis: "DROP_POINT",
        nama: "DP Uji",
        jamAmbil: "08.00–20.00",
        zonaKode: "zona-uji",
        zonaAktif: true,
      });
    },
    beratSatuan: (ids) =>
      Promise.resolve(
        new Map(
          [
            [SJ1, 1_500],
            [SJ2, 4_000],
            [SJ_NOL, 0],
          ].filter(([id]) => ids.includes(String(id))) as [string, number][],
        ),
      ),
    hargaMitraDropPoint: () => Promise.resolve(o.mitra ?? false),
  };
  return {
    repo,
    panggilan,
    get bacaArmada() {
      return bacaArmada;
    },
  };
}

/** Jarak tetap 2.500 m (tidak bergantung koordinat). */
const jarakTetap: SumberJarak = { nama: "TETAP_UJI", jarakMeter: () => Promise.resolve(2_500) };

function siapkan(o: OpsiPalsu = {}, jarak: SumberJarak = jarakTetap) {
  const p = repoPalsu(o);
  const peristiwa: PeristiwaPratinjau[] = [];
  const app = buatApp({
    logger: false,
    ongkir: {
      layanan: new LayananOngkir({
        repo: p.repo,
        lokasi: LOKASI,
        jarak,
        catat: (x) => peristiwa.push(x),
      }),
      autentikasi: () => Promise.resolve({ akunId: AKUN }),
    },
  });
  // zonaKode wajib; bawaan zona uji (kasus yang mengirim zonaKode sendiri menimpanya).
  const kirim = (payload: unknown) =>
    app.inject({
      method: "POST",
      url: "/api/ongkir/pratinjau",
      payload: { zonaKode: "zona-uji", ...(payload as object) },
    });
  return { app, kirim, p, peristiwa };
}

const KERANJANG = [
  { satuanJualId: SJ1, qty: 2 },
  { satuanJualId: SJ2, qty: 1 },
];

describe("POST /api/ongkir/pratinjau — autentikasi", () => {
  it("tanpa login terkonfigurasi → 401 untuk semua permintaan, layanan tidak disentuh", async () => {
    const p = repoPalsu();
    const app = buatApp({
      logger: false,
      ongkir: { layanan: new LayananOngkir({ repo: p.repo, lokasi: LOKASI, jarak: jarakTetap }) },
    });
    const r = await app.inject({
      method: "POST",
      url: "/api/ongkir/pratinjau",
      payload: {
        tujuan: { jenis: "ALAMAT", alamatId: ALAMAT },
        zonaKode: "zona-uji",
        keranjang: KERANJANG,
      },
    });
    expect(r.statusCode).toBe(401);
    expect(r.headers["cache-control"]).toBe("no-store");
    expect(p.panggilan).toHaveLength(0);
    expect(
      (await buatApp({ logger: false }).inject({ method: "POST", url: "/api/ongkir/pratinjau" }))
        .statusCode,
    ).toBe(401);
  });

  it("sesi ditolak (CSRF / dibekukan) → 403", async () => {
    const app = buatApp({
      logger: false,
      ongkir: { layanan: null, autentikasi: () => Promise.resolve({ tolak: "CSRF" as const }) },
    });
    const r = await app.inject({ method: "POST", url: "/api/ongkir/pratinjau", payload: {} });
    expect(r.statusCode).toBe(403);
  });

  it("layanan belum siap (DB/config lokasi) → 503 setelah login", async () => {
    const app = buatApp({
      logger: false,
      ongkir: { layanan: null, autentikasi: () => Promise.resolve({ akunId: AKUN }) },
    });
    const r = await app.inject({
      method: "POST",
      url: "/api/ongkir/pratinjau",
      payload: {
        tujuan: { jenis: "ALAMAT", alamatId: ALAMAT },
        zonaKode: "zona-uji",
        keranjang: KERANJANG,
      },
    });
    expect(r.statusCode).toBe(503);
  });
});

describe("POST /api/ongkir/pratinjau — hasil", () => {
  it("antar rumah: berat dari server, armada terkecil cukup, rumus eksak; tanpa jarak/tarif/koordinat", async () => {
    const { kirim, p, peristiwa } = siapkan();
    const r = await kirim({ tujuan: { jenis: "ALAMAT", alamatId: ALAMAT }, keranjang: KERANJANG });
    expect(r.statusCode).toBe(200);
    // B = 2×1.500 + 4.000 = 7.000 g → MOTOR; 5.000 + 7×1.000 + 2,5×2.000 = 17.000.
    expect(r.json()).toEqual({
      caraKirim: "ANTAR_RUMAH",
      ongkirRp: 17_000,
      perkiraan: true,
      beratGram: 7_000,
      armada: [{ kode: "MOTOR", jumlahUnit: 1 }],
    });
    expect(r.body).not.toMatch(/lat|lng|jarak|tarif/i);
    expect(p.panggilan[0]).toEqual({ akunId: AKUN, t: { jenis: "ALAMAT", alamatId: ALAMAT } });
    expect(peristiwa).toEqual([
      { hasil: "OK", caraKirim: "ANTAR_RUMAH", sumberJarak: "TETAP_UJI", jumlahUnitArmada: 1 },
    ]);
    expect(JSON.stringify(peristiwa)).not.toMatch(/-6\.2|106\.6/);
  });

  it("drop point (id atau kode): ongkir 0, tarif tidak dibaca, flag Mitra O-05 bawaan mati", async () => {
    const a = siapkan({ armada: [] });
    const r = await a.kirim({
      tujuan: { jenis: "DROP_POINT", dropPointId: DP },
      keranjang: KERANJANG,
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      caraKirim: "DROP_POINT",
      ongkirRp: 0,
      dropPoint: { nama: "DP Uji", jamAmbil: "08.00–20.00" },
      hargaMitraDropPoint: false,
    });
    expect(a.p.bacaArmada).toBe(0);
    const b = siapkan({ mitra: true });
    const k = await b.kirim({
      tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-uji" },
      keranjang: [{ satuanJualId: SJ_NOL, qty: 1 }],
    });
    expect(k.statusCode).toBe(200);
    expect(k.json<{ hargaMitraDropPoint: boolean }>().hargaMitraDropPoint).toBe(true);
  });

  it("gagal tertutup: tarif armada aktif kosong → 503 ONGKIR_TIDAK_TERSEDIA; tanpa armada → 503", async () => {
    const kosong: KonfigArmada = { ...MOTOR, tarif: { dasarRp: 5_000, perKgRp: null, perKmRp: 1 } };
    for (const [armada, kode] of [
      [[kosong, PICKUP], "ONGKIR_TIDAK_TERSEDIA"],
      [[], "ARMADA_KOSONG"],
      [[{ ...MOTOR, aktif: false }], "ARMADA_KOSONG"],
    ] as const) {
      const { kirim } = siapkan({ armada: [...armada] });
      const r = await kirim({
        tujuan: { jenis: "ALAMAT", alamatId: ALAMAT },
        keranjang: KERANJANG,
      });
      expect(r.statusCode).toBe(503);
      expect(r.json<{ kode: string }>().kode).toBe(kode);
    }
  });

  it("kode galat → status: tujuan, zona, titik, berat, satuan, armada tidak cukup, jarak", async () => {
    const kasus: [OpsiPalsu, unknown, number, string, SumberJarak?][] = [
      [
        {},
        { tujuan: { jenis: "ALAMAT", alamatId: SJ1 }, keranjang: KERANJANG },
        422,
        "TUJUAN_TIDAK_VALID",
      ],
      [
        {
          tujuan: {
            jenis: "ALAMAT",
            zonaKode: null,
            zonaAktif: false,
            gudangKode: null,
            titik: null,
            ongkirMinimumRp: 0,
          },
        },
        { tujuan: { jenis: "ALAMAT", alamatId: ALAMAT }, keranjang: KERANJANG },
        403,
        "LUAR_ZONA",
      ],
      [
        {},
        {
          tujuan: { jenis: "ALAMAT", alamatId: ALAMAT },
          zonaKode: "zona-lain",
          keranjang: KERANJANG,
        },
        403,
        "ZONA_BERBEDA",
      ],
      [
        {
          tujuan: {
            jenis: "ALAMAT",
            zonaKode: "zona-uji",
            zonaAktif: true,
            gudangKode: "gudang-uji",
            titik: null,
            ongkirMinimumRp: 0,
          },
        },
        { tujuan: { jenis: "ALAMAT", alamatId: ALAMAT }, keranjang: KERANJANG },
        422,
        "ALAMAT_BUTUH_TITIK",
      ],
      [
        {
          tujuan: {
            jenis: "ALAMAT",
            zonaKode: "zona-uji",
            zonaAktif: true,
            gudangKode: "gudang-hilang",
            titik: { lat: -6.2, lng: 106.6 },
            ongkirMinimumRp: 0,
          },
        },
        { tujuan: { jenis: "ALAMAT", alamatId: ALAMAT }, keranjang: KERANJANG },
        503,
        "ZONA_BELUM_DIATUR",
      ],
      // AL-02: ongkir minimum zona belum diisi pemilik → antar rumah zona ini tidak tersedia.
      [
        {
          tujuan: {
            jenis: "ALAMAT",
            zonaKode: "zona-uji",
            zonaAktif: true,
            gudangKode: "gudang-uji",
            titik: { lat: -6.21, lng: 106.6 },
            ongkirMinimumRp: null,
          },
        },
        { tujuan: { jenis: "ALAMAT", alamatId: ALAMAT }, keranjang: KERANJANG },
        503,
        "ONGKIR_MINIMUM_KOSONG",
      ],
      [
        {},
        {
          tujuan: { jenis: "ALAMAT", alamatId: ALAMAT },
          keranjang: [{ satuanJualId: SJ_NOL, qty: 1 }, ...KERANJANG],
        },
        422,
        "BERAT_BELUM_DIISI",
      ],
      [
        {},
        {
          tujuan: { jenis: "ALAMAT", alamatId: ALAMAT },
          keranjang: [{ satuanJualId: DP, qty: 1 }],
        },
        422,
        "SATUAN_TIDAK_DIKENAL",
      ],
      [
        { armada: [MOTOR] },
        {
          tujuan: { jenis: "ALAMAT", alamatId: ALAMAT },
          keranjang: [{ satuanJualId: SJ2, qty: 10 }],
        },
        200,
        "",
      ],
      [
        { armada: [{ ...MOTOR, kapasitasGram: 3_000 }] },
        {
          tujuan: { jenis: "ALAMAT", alamatId: ALAMAT },
          keranjang: [{ satuanJualId: SJ2, qty: 1 }],
        },
        422,
        "ARMADA_TIDAK_CUKUP",
      ],
      [
        {},
        { tujuan: { jenis: "ALAMAT", alamatId: ALAMAT }, keranjang: KERANJANG },
        503,
        "JARAK_TIDAK_TERSEDIA",
        { nama: "RUSAK", jarakMeter: () => Promise.reject(new Error("-6.21,106.6 gagal")) },
      ],
    ];
    for (const [opsi, body, status, kode, jarak] of kasus) {
      const { kirim } = siapkan(opsi, jarak);
      const r = await kirim(body);
      expect(r.statusCode, kode).toBe(status);
      if (kode) {
        expect(r.json<{ kode: string }>().kode).toBe(kode);
        expect(r.body).not.toMatch(/106\.6/);
      }
    }
  });

  it("berat > armada terbesar dipecah: 40.000 g dengan MOTOR saja → 2 unit", async () => {
    const { kirim } = siapkan({ armada: [MOTOR] });
    const r = await kirim({
      tujuan: { jenis: "ALAMAT", alamatId: ALAMAT },
      keranjang: [{ satuanJualId: SJ2, qty: 10 }],
    });
    expect(r.json<{ armada: unknown }>().armada).toEqual([{ kode: "MOTOR", jumlahUnit: 2 }]);
  });
});

describe("POST /api/ongkir/pratinjau — body ketat (TC-OS-31)", () => {
  it("ongkir/berat/akun dari klien, satuan ganda, qty 0, keranjang kosong, tujuan ganda → 400", async () => {
    const { app, kirim, p } = siapkan();
    const dasar = { tujuan: { jenis: "ALAMAT", alamatId: ALAMAT }, keranjang: KERANJANG };
    for (const body of [
      { ...dasar, ongkirRp: 0 },
      { ...dasar, akunId: AKUN },
      { ...dasar, keranjang: [{ satuanJualId: SJ1, qty: 1, beratGram: 1 }] },
      { ...dasar, keranjang: [] },
      { ...dasar, keranjang: [{ satuanJualId: SJ1, qty: 0 }] },
      { ...dasar, keranjang: [{ satuanJualId: SJ1, qty: 1.5 }] },
      {
        ...dasar,
        keranjang: [
          { satuanJualId: SJ1, qty: 1 },
          { satuanJualId: SJ1.toUpperCase(), qty: 2 },
        ],
      },
      { ...dasar, tujuan: { jenis: "ALAMAT", alamatId: ALAMAT, lat: 1 } },
      { ...dasar, tujuan: { jenis: "DROP_POINT", dropPointId: DP, dropPointKode: "dp-uji" } },
      { ...dasar, tujuan: { jenis: "DROP_POINT", dropPointKode: "DP UJI" } },
      { ...dasar, keranjang: Array.from({ length: 201 }, () => ({ satuanJualId: SJ1, qty: 1 })) },
    ]) {
      const r = await kirim(body);
      expect(r.statusCode, JSON.stringify(body).slice(0, 120)).toBe(400);
    }
    // zonaKode wajib (tanpa / format salah → 400).
    for (const zonaKode of [undefined, "", "Zona Uji"]) {
      const r = await app.inject({
        method: "POST",
        url: "/api/ongkir/pratinjau",
        payload: { ...dasar, zonaKode },
      });
      expect(r.statusCode).toBe(400);
    }
    expect(p.panggilan).toHaveLength(0);
  });

  it("drop point / alamat di zona lain dari zonaKode → 403 ZONA_BERBEDA, tarif tidak dibaca", async () => {
    for (const tujuan of [
      { jenis: "DROP_POINT", dropPointId: DP },
      { jenis: "DROP_POINT", dropPointKode: "dp-uji" },
      { jenis: "ALAMAT", alamatId: ALAMAT },
    ]) {
      const s = siapkan();
      const r = await s.kirim({ tujuan, zonaKode: "zona-lain", keranjang: KERANJANG });
      expect(r.statusCode).toBe(403);
      expect(r.json<{ kode: string }>().kode).toBe("ZONA_BERBEDA");
      expect(s.p.bacaArmada).toBe(0);
    }
  });

  it("batas laju per akun → 429 + Retry-After", async () => {
    const pr = repoPalsu();
    const app = buatApp({
      logger: false,
      ongkir: {
        layanan: new LayananOngkir({ repo: pr.repo, lokasi: LOKASI, jarak: jarakTetap }),
        autentikasi: () => Promise.resolve({ akunId: AKUN }),
        batasPerAkunPerMenit: 2,
      },
    });
    const kirim = () =>
      app.inject({
        method: "POST",
        url: "/api/ongkir/pratinjau",
        payload: {
          tujuan: { jenis: "DROP_POINT", dropPointId: DP },
          zonaKode: "zona-uji",
          keranjang: KERANJANG,
        },
      });
    expect((await kirim()).statusCode).toBe(200);
    expect((await kirim()).statusCode).toBe(200);
    const r = await kirim();
    expect(r.statusCode).toBe(429);
    expect(r.headers["retry-after"]).toBeDefined();
  });
});
