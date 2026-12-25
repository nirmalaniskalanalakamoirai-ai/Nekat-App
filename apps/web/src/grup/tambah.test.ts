// Tujuan tombol tambah (T-064; U-03 / DP-04) + tambah 1 ke grup lewat fetch palsu. Data FIKTIF.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aturCsrfPembeli } from "../masuk/api";
import { GalatGrup, type GrupSaya } from "./api";
import {
  bacaPilihanSesi,
  grupDiZona,
  grupSudahTutup,
  OPSI_KERANJANG,
  opsiAwal,
  simpanPilihanSesi,
  tambahSatuKeGrup,
  tujuanTambah,
} from "./tambah";

const grup = (kode: string): GrupSaya => ({
  kode,
  pathLink: `/g/${kode}`,
  zonaKode: "zona-uji",
  status: "DIBUKA",
  tagihanTerbit: false,
  peranSaya: "HOST",
  slot: {
    id: `s-${kode}`,
    tanggal: "2030-01-10",
    mulai: "09:00:00",
    selesai: "12:00:00",
    cutOffPada: "2030-01-09T13:00:00Z",
  },
  syarat: {
    akunBerbarang: 1,
    minAkun: 3,
    kurangAkun: 2,
    totalGrup: 0,
    totalJenuh: false,
    minTotal: null,
    kurangRupiah: null,
    terpenuhi: false,
  },
});

describe("grupDiZona (tujuan hanya grup di zona katalog aktif)", () => {
  it("grup zona lain / zona tak diketahui / tanpa zona aktif tidak ditawarkan", () => {
    const lain = { ...grup("ABCD23"), zonaKode: "zona-lain" };
    const tanpa = { ...grup("ZZZZ22"), zonaKode: null };
    const daftar = [grup("QW7RTY"), lain, tanpa];
    expect(grupDiZona(daftar, "zona-uji").map((g) => g.kode)).toEqual(["QW7RTY"]);
    expect(grupDiZona(daftar, "zona-lain").map((g) => g.kode)).toEqual(["ABCD23"]);
    expect(grupDiZona(daftar, undefined)).toEqual([]);
  });
});

describe("tujuanTambah (U-03)", () => {
  it("0 grup → keranjang biasa; 1 → grup itu; > 1 → lembar pilih", () => {
    expect(tujuanTambah([])).toEqual({ jenis: "KERANJANG" });
    expect(tujuanTambah([grup("QW7RTY")])).toEqual({ jenis: "GRUP", kode: "QW7RTY" });
    const dua = [grup("QW7RTY"), grup("ABCD23")];
    expect(tujuanTambah(dua)).toEqual({ jenis: "PILIH", grup: dua });
  });

  it("opsi awal lembar: pilihan sesi bila masih ada; grup hilang → grup pertama", () => {
    const dua = [grup("QW7RTY"), grup("ABCD23")];
    expect(opsiAwal(dua, null)).toBe("QW7RTY");
    expect(opsiAwal(dua, "ABCD23")).toBe("ABCD23");
    expect(opsiAwal(dua, OPSI_KERANJANG)).toBe(OPSI_KERANJANG);
    expect(opsiAwal(dua, "ZZZZ22")).toBe("QW7RTY");
  });

  it("grup tutup / tagihan terbit → dialihkan ke keranjang biasa; galat lain tidak", () => {
    expect(grupSudahTutup(new GalatGrup(409, "GRUP_TUTUP", "x"))).toBe(true);
    expect(grupSudahTutup(new GalatGrup(409, "SLOT_DITUTUP", "x"))).toBe(true);
    expect(grupSudahTutup(new GalatGrup(422, "STOK_TIDAK_TERSEDIA", "x"))).toBe(false);
    expect(grupSudahTutup(new Error("x"))).toBe(false);
  });
});

describe("pilihan sesi", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("disimpan di sessionStorage; penyimpanan diblokir → null tanpa galat", () => {
    const isi = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (k: string) => isi.get(k) ?? null,
        setItem: (k: string, v: string) => isi.set(k, v),
      },
    });
    expect(bacaPilihanSesi()).toBeNull();
    simpanPilihanSesi({ jenis: "GRUP", kode: "QW7RTY" });
    expect(bacaPilihanSesi()).toBe("QW7RTY");
    simpanPilihanSesi({ jenis: "KERANJANG" });
    expect(bacaPilihanSesi()).toBe(OPSI_KERANJANG);
    vi.stubGlobal("window", {
      get sessionStorage(): Storage {
        throw new Error("diblokir");
      },
    });
    expect(bacaPilihanSesi()).toBeNull();
    expect(() => {
      simpanPilihanSesi({ jenis: "KERANJANG" });
    }).not.toThrow();
  });
});

describe("tambahSatuKeGrup", () => {
  const panggil: { method: string; url: string; body: string | null }[] = [];
  const json = (status: number, isi: unknown) =>
    new Response(JSON.stringify(isi), {
      status,
      headers: { "content-type": "application/json" },
    });
  const anggota = (qty: number, tagihanTerbit = false, terpenuhi = false) => ({
    jenis: "ANGGOTA",
    grup: { kode: "QW7RTY", tagihanTerbit, syarat: { terpenuhi } },
    keranjang: { baris: qty > 0 ? [{ satuanJualId: "sj-1", qty }] : [] },
  });

  beforeEach(() => {
    panggil.length = 0;
    aturCsrfPembeli("tok");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    aturCsrfPembeli(null);
  });

  function pasang(baca: unknown, hasilPut: unknown = {}) {
    panggil.length = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        const method = init?.method ?? "GET";
        panggil.push({ method, url, body: typeof init?.body === "string" ? init.body : null });
        return Promise.resolve(method === "GET" ? json(200, baca) : json(200, hasilPut));
      }),
    );
  }

  it("qty server + 1 lewat PUT absolut (baris baru → 1, baris ada → n + 1)", async () => {
    pasang(anggota(0));
    expect((await tambahSatuKeGrup("QW7RTY", "sj-1")).qty).toBe(1);
    expect(panggil.map((p) => `${p.method} ${p.url}`)).toEqual([
      "GET /api/grup/QW7RTY",
      "PUT /api/grup/QW7RTY/keranjang/sj-1",
    ]);
    expect(panggil[1]?.body).toBe(JSON.stringify({ qty: 1 }));

    pasang(anggota(4));
    expect((await tambahSatuKeGrup("QW7RTY", "sj-1")).qty).toBe(5);
    expect(panggil[1]?.body).toBe(JSON.stringify({ qty: 5 }));
  });

  it("syaratBerubah hanya bila terpenuhi berubah (KP-01: katalog tidak dimuat ulang tanpa perlu)", async () => {
    pasang(anggota(1, false, false), { grup: { syarat: { terpenuhi: false } } });
    expect((await tambahSatuKeGrup("QW7RTY", "sj-1")).syaratBerubah).toBe(false);
    pasang(anggota(1, false, false), { grup: { syarat: { terpenuhi: true } } });
    expect((await tambahSatuKeGrup("QW7RTY", "sj-1")).syaratBerubah).toBe(true);
    pasang(anggota(1, false, true), {});
    expect((await tambahSatuKeGrup("QW7RTY", "sj-1")).syaratBerubah).toBe(true);
  });

  it("tagihan sudah terbit → GRUP_TUTUP tanpa PUT; bukan anggota → 404", async () => {
    pasang(anggota(1, true));
    await expect(tambahSatuKeGrup("QW7RTY", "sj-1")).rejects.toMatchObject({ kode: "GRUP_TUTUP" });
    expect(panggil.some((p) => p.method === "PUT")).toBe(false);

    pasang({ jenis: "BUKAN_ANGGOTA", grup: { kode: "QW7RTY" } });
    await expect(tambahSatuKeGrup("QW7RTY", "sj-1")).rejects.toMatchObject({ status: 404 });
  });
});
