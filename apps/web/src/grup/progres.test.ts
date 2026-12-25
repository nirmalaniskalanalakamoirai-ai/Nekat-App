// Teks & keputusan progres grup di katalog (T-027 / T-008 §1.6). Angka FIKTIF (bukan harga/minimum NEKAT).
import { describe, expect, it } from "vitest";
import type { GrupSaya, SyaratGrup } from "./api";
import {
  batangProgres,
  chipKartu,
  grupBerjalan,
  keadaanSyarat,
  teksChip,
  teksPita,
} from "./progres";

const SEKARANG = Date.parse("2030-01-09T03:00:00Z"); // Rabu 9 Jan 2030, 10.00 WIB

const syarat = (x: Partial<SyaratGrup> = {}): SyaratGrup => ({
  akunBerbarang: 2,
  minAkun: 3,
  kurangAkun: 1,
  totalGrup: 4444,
  totalJenuh: false,
  minTotal: 5000,
  kurangRupiah: 556,
  terpenuhi: false,
  ...x,
});

const grup = (x: Partial<GrupSaya> = {}, s: Partial<SyaratGrup> = {}): GrupSaya => ({
  kode: "QW7RTY",
  pathLink: "/g/QW7RTY",
  zonaKode: "zona-uji",
  status: "DIBUKA",
  tagihanTerbit: false,
  peranSaya: "HOST",
  slot: {
    id: "s1",
    tanggal: "2030-01-10",
    mulai: "09:00:00",
    selesai: "12:00:00",
    cutOffPada: "2030-01-09T13:00:00Z",
  },
  syarat: syarat(s),
  ...x,
});

describe("teksPita (kolom Pita T-008 §1.6)", () => {
  it("kurang orang & rupiah", () => {
    expect(teksPita(grup(), false, SEKARANG)).toBe(
      "Grupmu: 2/3 orang · Rp4.444 dari Rp5.000 · kurang 1 orang dan Rp556 lagi",
    );
  });

  it("kurang orang saja → ajak tetangga", () => {
    expect(teksPita(grup({}, { kurangRupiah: 0, totalGrup: 6000 }), false, SEKARANG)).toBe(
      "Grupmu: 2/3 orang · kurang 1 orang lagi. Ajak tetangga!",
    );
  });

  it("orang cukup, belanja kurang → 'terbuka' (F-15)", () => {
    const g = grup({ status: "AKTIF" }, { akunBerbarang: 3, kurangAkun: 0 });
    expect(teksPita(g, false, SEKARANG)).toBe(
      "Grupmu terbuka · tambah belanja Rp556 lagi agar dapat Harga Belanja Bareng",
    );
  });

  it("terpenuhi", () => {
    const g = grup(
      { status: "AKTIF" },
      { akunBerbarang: 3, kurangAkun: 0, kurangRupiah: 0, terpenuhi: true },
    );
    expect(teksPita(g, false, SEKARANG)).toBe(
      "Grupmu terbuka · Harga Belanja Bareng berlaku untuk barang bertanda Harga Belanja Bareng",
    );
  });

  it("minimum belanja belum dikonfigurasi (null): tanpa angka rupiah buatan", () => {
    const kurang = grup({}, { minTotal: null, kurangRupiah: null });
    expect(teksPita(kurang, false, SEKARANG)).toBe(
      "Grupmu: 2/3 orang · kurang 1 orang lagi. Ajak tetangga!",
    );
    const cukup = grup({}, { minTotal: null, kurangRupiah: null, akunBerbarang: 3, kurangAkun: 0 });
    expect(teksPita(cukup, false, SEKARANG)).toBe(
      "Grupmu terbuka · Harga Belanja Bareng belum berlaku",
    );
    expect(teksPita(cukup, false, SEKARANG)).not.toContain("Rp");
  });

  it("minAkun dari server, tidak di-hardcode 3 (TC-UI-12g)", () => {
    const t = teksPita(grup({}, { minAkun: 4, kurangAkun: 2 }), false, SEKARANG);
    expect(t).toContain("2/4 orang");
    expect(t).not.toContain("/3");
  });

  it("kata 'terbuka' hanya bila syarat orang tercapai (TC-UI-14)", () => {
    expect(teksPita(grup(), false, SEKARANG)).not.toContain("terbuka");
    expect(teksPita(grup({}, { kurangRupiah: 0 }), false, SEKARANG)).not.toContain("terbuka");
  });

  it("> 1 grup (F-16): nama diberi jadwal kirim", () => {
    expect(teksPita(grup(), true, SEKARANG)).toMatch(/^Grupmu \(kirim besok 09\.00\): /);
  });

  it("angka dari server apa adanya, klien tidak mengurangkan", () => {
    // kurangRupiah sengaja tidak sama dengan minTotal - totalGrup: tetap ditampilkan nilai server.
    expect(teksPita(grup({}, { kurangRupiah: 1 }), false, SEKARANG)).toContain("Rp1 lagi");
  });

  it("KP-05: teks terpenuhi tidak menjanjikan 'semua barang' (K-27)", () => {
    const g = grup({}, { kurangAkun: 0, akunBerbarang: 3, kurangRupiah: 0, terpenuhi: true });
    expect(teksPita(g, false, SEKARANG)).not.toContain("semua barang");
  });

  it("tanpa kata terlarang (TC-UI-08)", () => {
    for (const g of [grup(), grup({}, { kurangAkun: 0, akunBerbarang: 3, terpenuhi: true })]) {
      expect(teksPita(g, true, SEKARANG)).not.toMatch(/Mitra|drop point|modal|tier|MOQ|zona/i);
    }
  });
});

describe("teksChip (kolom Chip kartu)", () => {
  it("empat keadaan", () => {
    expect(teksChip(syarat())).toEqual({ teks: "Kurang 1 orang", nada: "group" });
    expect(teksChip(syarat({ kurangRupiah: 0 }))).toEqual({
      teks: "Kurang 1 orang",
      nada: "group",
    });
    expect(teksChip(syarat({ kurangAkun: 0, akunBerbarang: 3 }))).toEqual({
      teks: "Tambah Rp556 lagi",
      nada: "group",
    });
    expect(teksChip(syarat({ kurangAkun: 0, kurangRupiah: 0, terpenuhi: true }))).toEqual({
      teks: "Harga Belanja Bareng berlaku",
      nada: "success",
    });
  });

  it("minimum belum dikonfigurasi & orang cukup → tanpa chip", () => {
    expect(teksChip(syarat({ kurangAkun: 0, kurangRupiah: null, minTotal: null }))).toBeNull();
  });

  it("keadaanSyarat: terpenuhi menang walau field lain aneh", () => {
    expect(keadaanSyarat(syarat({ terpenuhi: true }))).toBe("TERPENUHI");
  });
});

describe("grupBerjalan & chipKartu (keputusan tampilan)", () => {
  it("hanya grup tahap pengumpulan & belum bertagihan (K-22)", () => {
    const daftar = [
      grup({ kode: "AAAAAA" }),
      grup({ kode: "BBBBBB", status: "AKTIF" }),
      grup({ kode: "CCCCCC", status: "AKTIF", tagihanTerbit: true }),
      grup({ kode: "DDDDDD", status: "TAGIHAN_TERBIT" }),
      grup({ kode: "EEEEEE", status: "DITAHAN" }),
    ];
    expect(grupBerjalan(daftar).map((g) => g.kode)).toEqual(["AAAAAA", "BBBBBB"]);
    expect(grupBerjalan(null)).toEqual([]);
    expect(grupBerjalan(undefined)).toEqual([]);
  });

  const dasar = { grup: [grup()], adaHargaGrup: true, bisaDibeli: true, online: true };

  it("tanpa login / tanpa grup → netral", () => {
    expect(chipKartu({ ...dasar, grup: [] })).toBeNull();
  });

  it("satu grup → chip", () => {
    expect(chipKartu(dasar)).toEqual({ teks: "Kurang 1 orang", nada: "group" });
  });

  it("KP-01: syarat terpenuhi → chip success TIDAK di kartu (kartu masih harga satuan)", () => {
    const g = grup({ status: "AKTIF" }, { kurangAkun: 0, kurangRupiah: 0, terpenuhi: true });
    expect(chipKartu({ ...dasar, grup: [g] })).toBeNull();
    // Kurang belanja saja tetap chip netral.
    const kr = grup({ status: "AKTIF" }, { kurangAkun: 0, akunBerbarang: 3 });
    expect(chipKartu({ ...dasar, grup: [kr] })).toEqual({
      teks: "Tambah Rp556 lagi",
      nada: "group",
    });
  });

  it("> 1 grup (U-03 belum diputuskan) → tanpa chip di kartu", () => {
    expect(chipKartu({ ...dasar, grup: [grup(), grup({ kode: "ZZZZZZ" })] })).toBeNull();
  });

  it("satuan tanpa Harga Belanja Bareng (K-27) / stok tidak bisa dibeli (K-20) / offline → tanpa chip", () => {
    expect(chipKartu({ ...dasar, adaHargaGrup: false })).toBeNull();
    expect(chipKartu({ ...dasar, bisaDibeli: false })).toBeNull();
    expect(chipKartu({ ...dasar, online: false })).toBeNull();
  });
});

describe("batangProgres", () => {
  it("orang + total, nilai dibatasi maks", () => {
    expect(batangProgres(syarat())).toEqual([
      { label: "Jumlah orang", nilai: 2, maks: 3, persen: 66, teks: "2 dari 3 orang" },
      {
        label: "Total belanja grup",
        nilai: 4444,
        maks: 5000,
        persen: 88,
        teks: "Rp4.444 dari Rp5.000",
      },
    ]);
  });

  it("lewat minimum / jenuh → 100% 'tercapai'; orang > min dibatasi", () => {
    const [orang, total] = batangProgres(
      syarat({ akunBerbarang: 5, totalGrup: 9007199254740991, totalJenuh: true }),
    );
    expect(orang).toMatchObject({ nilai: 3, persen: 100, teks: "3 orang tercapai" });
    expect(total).toMatchObject({ nilai: 5000, persen: 100, teks: "Rp5.000 tercapai" });
  });

  it("minimum belum dikonfigurasi → hanya batang orang", () => {
    expect(batangProgres(syarat({ minTotal: null, kurangRupiah: null }))).toHaveLength(1);
  });
});
