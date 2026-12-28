// Format panel laporan harian (T-041): persen dari basis poin (null → "—", bukan 0%), Rupiah BigInt tanpa
// kehilangan presisi, tanggal panjang tanpa geser zona, rentang bawaan unduhan. SEMUA ANGKA FIKTIF.
import { describe, expect, it } from "vitest";
import {
  biayaKirimTersedia,
  jumlahRupiah,
  label,
  LABEL_KREDIT,
  persenBp,
  rentangBawaan,
  rupiahTeks,
  tanggalPanjang,
  tanggalPendek,
} from "./laporan";

describe("format laporan harian", () => {
  it("persen dari basis poin", () => {
    expect(persenBp(null)).toBe("—");
    expect(persenBp(0)).toBe("0,00%");
    expect(persenBp(4615)).toBe("46,15%");
    expect(persenBp(10_000)).toBe("100,00%");
    expect(persenBp(5)).toBe("0,05%");
  });

  it("Rupiah dari string BigInt (melewati 2^53 tanpa pembulatan)", () => {
    expect(rupiahTeks("9007199254740993")).toBe("Rp9.007.199.254.740.993");
    expect(rupiahTeks("0")).toBe("Rp0");
    expect(rupiahTeks("999")).toBe("Rp999");
    expect(rupiahTeks("1.5")).toBe("—");
    expect(jumlahRupiah(["9007199254740993", "7"])).toBe("9007199254741000");
    expect(jumlahRupiah([])).toBe("0");
  });

  it("tanggal panjang = tanggal kalender (tanpa geser zona)", () => {
    expect(tanggalPanjang("2026-12-19")).toBe("Sabtu, 19 Desember 2026");
    expect(tanggalPanjang("2027-01-01")).toBe("Jumat, 1 Januari 2027");
    expect(tanggalPanjang("x")).toBe("x");
    expect(tanggalPendek("2026-12-19")).toBe("Sab, 19 Des 2026");
  });

  it("label & rentang bawaan 30 hari", () => {
    expect(label(LABEL_KREDIT, "REFUND")).toBe("Refund ke saldo");
    expect(label(LABEL_KREDIT, "KODE_BARU")).toBe("kode baru");
    expect(rentangBawaan("2026-12-19")).toEqual({ dari: "2026-11-20", sampai: "2026-12-19" });
    expect(rentangBawaan(null)).toBeNull();
  });
});

describe("snapshot laporan v1 dibaca panel v2 (T-070)", () => {
  it("v1 (BELUM_TERSEDIA) → kartu biaya kirim tidak menampilkan angka; v2 TERSEDIA → tampil", () => {
    const v1 = {
      versi: 1,
      biayaKirimPerOrder: {
        status: "BELUM_TERSEDIA",
        alasan: "Biaya armada belum dicatat sistem.",
      },
    };
    expect(biayaKirimTersedia(v1)).toBe(false);
    expect(biayaKirimTersedia({ biayaKirimPerOrder: null })).toBe(false);
    expect(biayaKirimTersedia({})).toBe(false);
    const v2 = { versi: 2, biayaKirimPerOrder: { status: "TERSEDIA", pesananLunas: 3 } };
    expect(biayaKirimTersedia(v2)).toBe(true);
  });
});
