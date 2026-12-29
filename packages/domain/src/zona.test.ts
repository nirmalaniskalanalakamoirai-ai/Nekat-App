import { describe, expect, it } from "vitest";
import {
  jarakMeter,
  koordinatValid,
  periksaTumpangTindihZona,
  tentukanZona,
  TOLERANSI_SERI_METER,
  type ZonaLayanan,
} from "./zona.js";

// Titik uji fiktif di sekitar Tangerang (bukan alamat nyata).
const DP_A = { kode: "dp-a", nama: "Drop point A", lat: -6.2, lng: 106.6, radiusMeter: 2500 };
const DP_B = { kode: "dp-b", nama: "Drop point B", lat: -6.2, lng: 106.63, radiusMeter: 2500 };
const ZONA: ZonaLayanan[] = [
  { kode: "zona-a", namaKelurahan: "Kelurahan A", dropPoint: [DP_A] },
  { kode: "zona-b", namaKelurahan: "Kelurahan B", dropPoint: [DP_B] },
];

describe("jarakMeter", () => {
  it("0 untuk titik yang sama", () => {
    expect(jarakMeter(DP_A, DP_A)).toBe(0);
  });
  it("1 derajat bujur di ekuator ≈ 111,2 km", () => {
    expect(jarakMeter({ lat: 0, lng: 0 }, { lat: 0, lng: 1 })).toBeCloseTo(111_195, -2);
  });
  it("simetris", () => {
    expect(jarakMeter(DP_A, DP_B)).toBeCloseTo(jarakMeter(DP_B, DP_A), 6);
  });
});

describe("tentukanZona", () => {
  it("di dalam radius → zona drop point itu", () => {
    const r = tentukanZona({ lat: -6.21, lng: 106.6 }, ZONA); // ±1,1 km dari A
    expect(r).toMatchObject({ status: "DALAM_ZONA", zonaKode: "zona-a", dropPointKode: "dp-a" });
  });
  it("tepat di batas radius masih masuk, sedikit di luar tidak", () => {
    const derajatPerMeter = 1 / 111_195;
    const pas = tentukanZona({ lat: -6.2 + 2499 * derajatPerMeter, lng: 106.6 }, ZONA.slice(0, 1));
    const lewat = tentukanZona(
      { lat: -6.2 + 2510 * derajatPerMeter, lng: 106.6 },
      ZONA.slice(0, 1),
    );
    expect(pas.status).toBe("DALAM_ZONA");
    expect(lewat.status).toBe("DI_LUAR_ZONA");
  });
  it("zona tumpang tindih → drop point terdekat menang", () => {
    const r = tentukanZona({ lat: -6.2, lng: 106.62 }, ZONA); // ±1,1 km dari B, ±2,2 km dari A
    expect(r).toMatchObject({ status: "DALAM_ZONA", zonaKode: "zona-b" });
  });
  it("jauh dari semua drop point → di luar zona", () => {
    expect(tentukanZona({ lat: -6.5, lng: 107 }, ZONA)).toEqual({ status: "DI_LUAR_ZONA" });
  });
  it("koordinat tidak valid → di luar zona", () => {
    expect(tentukanZona({ lat: Number.NaN, lng: 106.6 }, ZONA).status).toBe("DI_LUAR_ZONA");
    expect(tentukanZona({ lat: 91, lng: 106.6 }, ZONA).status).toBe("DI_LUAR_ZONA");
  });
  it("jarak dibulatkan ke 10 m", () => {
    const r = tentukanZona({ lat: -6.2037, lng: 106.6 }, ZONA);
    expect(r.status === "DALAM_ZONA" && r.jarakMeter % 10).toBe(0);
  });
  it("tanpa konfigurasi zona → di luar zona", () => {
    expect(tentukanZona({ lat: -6.2, lng: 106.6 }, []).status).toBe("DI_LUAR_ZONA");
  });
});

describe("koordinatValid", () => {
  it("menolak Infinity", () => {
    expect(koordinatValid({ lat: Number.POSITIVE_INFINITY, lng: 0 })).toBe(false);
  });
});

// T-078a (F2-08): tumpang tindih zona. Koordinat FIKTIF.
describe("tentukanZona seri & tumpang tindih (T-078a)", () => {
  const dp = (kode: string, lat: number, lng: number, radiusMeter = 2500) => ({
    kode,
    nama: `DP ${kode}`,
    lat,
    lng,
    radiusMeter,
  });
  const titik = { lat: -6.2, lng: 106.65 };
  // Dua drop point berjarak sama dari `titik` (simetris di garis bujur).
  const zonaB = { kode: "zona-b", namaKelurahan: "B", dropPoint: [dp("dp-b", -6.2, 106.64)] };
  const zonaA = { kode: "zona-a", namaKelurahan: "A", dropPoint: [dp("dp-z", -6.2, 106.66)] };

  it("TC-MG-001: jarak seri → kode zona alfabet; urutan berkas dibalik → hasil sama", () => {
    const h1 = tentukanZona(titik, [zonaB, zonaA]);
    const h2 = tentukanZona(titik, [zonaA, zonaB]);
    expect(h1).toMatchObject({ status: "DALAM_ZONA", zonaKode: "zona-a", dropPointKode: "dp-z" });
    expect(h2).toEqual(h1);
  });

  it("TC-MG-001: zona sama, drop point seri → kode drop point alfabet", () => {
    const z = {
      kode: "zona-c",
      namaKelurahan: "C",
      dropPoint: [dp("dp-y", -6.2, 106.66), dp("dp-x", -6.2, 106.64)],
    };
    expect(tentukanZona(titik, [z])).toMatchObject({ dropPointKode: "dp-x" });
    expect(tentukanZona(titik, [{ ...z, dropPoint: [...z.dropPoint].reverse() }])).toMatchObject({
      dropPointKode: "dp-x",
    });
  });

  it("bukan seri (lebih dekat > toleransi) → yang terdekat tetap menang, apa pun kodenya", () => {
    const dekat = {
      kode: "zona-z",
      namaKelurahan: "Z",
      dropPoint: [dp("dp-dekat", -6.2, 106.651)],
    };
    expect(tentukanZona(titik, [zonaA, dekat])).toMatchObject({ zonaKode: "zona-z" });
    expect(TOLERANSI_SERI_METER).toBe(1);
  });

  it("TC-MG-002: peringatan per pasangan drop point zona berbeda yang beririsan; tanpa koordinat", () => {
    const w = periksaTumpangTindihZona([
      { ...zonaB, gudang: "g-1" },
      { ...zonaA, gudang: "g-2" },
      // Jauh (≈ 11 km) → tidak beririsan.
      {
        kode: "zona-jauh",
        namaKelurahan: "J",
        gudang: "g-1",
        dropPoint: [dp("dp-jauh", -6.2, 106.75)],
      },
    ]);
    expect(w).toEqual([
      "drop point dp-b (zona zona-b, gudang g-1) tumpang tindih dengan dp-z (zona zona-a, gudang g-2)",
    ]);
    expect(w.join(" ")).not.toMatch(/106|-6\.|meter|\bm\b/);
    // Satu zona dengan dua drop point berdekatan bukan tumpang tindih antar-zona.
    expect(
      periksaTumpangTindihZona([
        {
          kode: "z",
          namaKelurahan: "Z",
          gudang: "g",
          dropPoint: [dp("a", -6.2, 106.6), dp("b", -6.2, 106.601)],
        },
      ]),
    ).toEqual([]);
  });
});
