// CD-06: kapasitas slot kirim (fungsi murni). SEMUA ANGKA FIKTIF.
import { describe, expect, it } from "vitest";
import { beratMuatan, cekKapasitasSlot } from "./kapasitas-slot.js";
import { GalatCheckout } from "./tipe.js";

const kode = (f: () => void) => {
  try {
    f();
    return "OK";
  } catch (e) {
    if (e instanceof GalatCheckout) return e.kode;
    throw e;
  }
};

const kap = (kapasitasGram: number | null, terpakaiGram: number, tambahanGram: number) =>
  kode(() => {
    cekKapasitasSlot({ kapasitasGram, terpakaiGram, tambahanGram });
  });

describe("cekKapasitasSlot (CD-06)", () => {
  it("kapasitas NULL = tanpa batas", () => {
    expect(kap(null, 9e12, 1)).toBe("OK");
  });

  it("tepat sama dengan kapasitas boleh; lebih 1 gram → SLOT_PENUH", () => {
    expect(kap(1_000, 600, 400)).toBe("OK");
    expect(kap(1_000, 600, 401)).toBe("SLOT_PENUH");
  });

  it("data rusak → SLOT_PENUH (gagal tertutup)", () => {
    expect(kap(0, 0, 0)).toBe("SLOT_PENUH");
    expect(kap(10, -1, 0)).toBe("SLOT_PENUH");
    expect(kap(10, 0, 0.5)).toBe("SLOT_PENUH");
    expect(kap(Number.NaN, 0, 0)).toBe("SLOT_PENUH");
  });
});

describe("beratMuatan (BS-04)", () => {
  it("Σ berat × qty", () => {
    const berat = new Map<string, number | null>([
      ["a", 250],
      ["b", 100],
    ]);
    expect(
      beratMuatan(
        [
          { satuanJualId: "a", qty: 3 },
          { satuanJualId: "b", qty: 5 },
        ],
        berat,
      ),
    ).toBe(1_250);
  });

  it("berat tidak diketahui / 0 / tidak ada → BERAT_BELUM_DIISI dengan id (urut, unik)", () => {
    const berat = new Map<string, number | null>([
      ["a", 250],
      ["b", null],
      ["c", 0],
    ]);
    let rincian: readonly string[] | undefined;
    try {
      beratMuatan(
        [
          { satuanJualId: "a", qty: 3 },
          { satuanJualId: "x", qty: 1 },
          { satuanJualId: "c", qty: 2 },
          { satuanJualId: "b", qty: 5 },
          { satuanJualId: "c", qty: 1 },
        ],
        berat,
      );
    } catch (e) {
      if (!(e instanceof GalatCheckout)) throw e;
      expect(e.kode).toBe("BERAT_BELUM_DIISI");
      rincian = e.rincian.satuanJualIds;
    }
    expect(rincian).toEqual(["b", "c", "x"]);
  });

  it("qty rusak → SLOT_PENUH", () => {
    expect(
      kode(() => {
        beratMuatan([{ satuanJualId: "a", qty: -1 }], new Map([["a", 1]]));
      }),
    ).toBe("SLOT_PENUH");
  });

  it("melewati batas aman → SLOT_PENUH", () => {
    const berat = new Map([["a", Number.MAX_SAFE_INTEGER]]);
    expect(
      kode(() => {
        beratMuatan([{ satuanJualId: "a", qty: 2 }], berat);
      }),
    ).toBe("SLOT_PENUH");
  });
});
