// Angka di tes ini FIKTIF (bukan harga produk).
import { describe, expect, it } from "vitest";
import {
  formatRupiah,
  labelSatuan,
  satuanPendek,
  tampilanDariKatalog,
  tampilanSesiKatalog,
  teksHarga,
  teksHargaKatalog,
} from "./format";

describe("formatRupiah (R9, TC-UI-11)", () => {
  it("rupiah penuh tanpa spasi, titik ribuan", () => {
    expect(formatRupiah(0)).toBe("Rp0");
    expect(formatRupiah(1111)).toBe("Rp1.111");
    expect(formatRupiah(9999999)).toBe("Rp9.999.999");
  });

  it("tidak pernah membulatkan / menyingkat", () => {
    const teks = formatRupiah(12345678);
    expect(teks).toBe("Rp12.345.678");
    expect(teks).not.toMatch(/rb|jt|,|\s/);
  });

  it("nilai tidak valid → null (tidak ditampilkan)", () => {
    for (const x of [1.5, -1, Number.NaN, Number.MAX_SAFE_INTEGER + 1, "1000", null, undefined]) {
      expect(formatRupiah(x)).toBeNull();
    }
  });
});

describe("label satuan (T-008 §1.3)", () => {
  it("label & satuan pendek", () => {
    expect(labelSatuan({ kode: "PCS_1", isi: 1 })).toBe("1 pcs");
    expect(labelSatuan({ kode: "PCS_3", isi: 3 })).toBe("3 pcs");
    expect(labelSatuan({ kode: "LUSIN", isi: 12 })).toBe("lusin (isi 12)");
    expect(labelSatuan({ kode: "DUS", isi: 24 })).toBe("dus (isi 24)");
    expect(labelSatuan({ kode: "KOLI", isi: 6 })).toBe("koli (isi 6)");
    expect(satuanPendek("PCS_1")).toBe("pcs");
    expect(satuanPendek("DUS")).toBe("dus");
  });
});

describe("teksHargaKatalog", () => {
  it("harga satuan + chip Harga Belanja Bareng (K-38)", () => {
    expect(teksHargaKatalog({ hargaSatuan: 2222, hargaBelanjaBareng: 1111 }, "PCS_1")).toEqual({
      coret: null,
      labelGrup: null,
      catatan: null,
      aktif: "Rp2.222",
      perSatuan: "/pcs",
      chipGrup: "Harga Belanja Bareng Rp1.111",
      nominalGrup: "Rp1.111",
      kalimat: "Rp2.222 per pcs, Harga Belanja Bareng Rp1.111.",
    });
  });

  it("tanpa harga grup (K-27) → tanpa chip & tanpa teks Belanja Bareng (TC-UI-07)", () => {
    const t = teksHargaKatalog({ hargaSatuan: 44444, hargaBelanjaBareng: null }, "DUS");
    expect(t?.chipGrup).toBeNull();
    expect(t?.kalimat).toBe("Rp44.444 per dus.");
    expect(t?.kalimat).not.toContain("Belanja Bareng");
  });

  it("harga satuan tidak valid → null (kartu tidak dirender, R5)", () => {
    expect(teksHargaKatalog({ hargaSatuan: 1.5, hargaBelanjaBareng: null }, "PCS_1")).toBeNull();
  });

  it("tidak pernah memuat kata terlarang (TC-UI-08)", () => {
    const t = teksHargaKatalog({ hargaSatuan: 2222, hargaBelanjaBareng: 1111 }, "KOLI");
    expect(JSON.stringify(t)).not.toMatch(/Mitra|drop point|modal|tier|MOQ/i);
  });
});

describe("teksHarga (T-008 §1.4, T-027)", () => {
  it("katalog: tampilanDariKatalog = harga satuan aktif, tanpa coret (R3)", () => {
    expect(tampilanDariKatalog({ hargaSatuan: 2222, hargaBelanjaBareng: 1111 })).toEqual({
      hargaAktif: 2222,
      hargaCoret: null,
      hargaGrup: 1111,
      keterangan: null,
    });
  });

  it("coret hanya bila > harga aktif (P-17/R3)", () => {
    const dasar = { hargaAktif: 1111, hargaGrup: null, keterangan: null } as const;
    expect(teksHarga({ ...dasar, hargaCoret: 2222 }, "PCS_1")?.coret).toBe("Rp2.222");
    expect(teksHarga({ ...dasar, hargaCoret: 1111 }, "PCS_1")?.coret).toBeNull();
    expect(teksHarga({ ...dasar, hargaCoret: 999 }, "PCS_1")?.coret).toBeNull();
    expect(teksHarga({ ...dasar, hargaCoret: 1.5 }, "PCS_1")?.coret).toBeNull();
  });

  it("kalimat sr dengan coret diawali 'Harga satuan' (TC-UI-05)", () => {
    const t = teksHarga(
      { hargaAktif: 1111, hargaCoret: 2222, hargaGrup: null, keterangan: "GRUP_BERLAKU" },
      "DUS",
    );
    expect(t?.kalimat).toBe(
      "Harga satuan Rp2.222, sekarang Rp1.111 per dus, Harga Belanja Bareng.",
    );
    expect(t?.labelGrup).toBe("Harga Belanja Bareng");
    expect(t?.chipGrup).toBeNull();
  });

  it("GROSIR_TIDAK_TERSEDIA: catatan, tanpa coret & tanpa chip (K-27)", () => {
    const t = teksHarga(
      { hargaAktif: 2222, hargaCoret: 3333, hargaGrup: 1111, keterangan: "GROSIR_TIDAK_TERSEDIA" },
      "PCS_1",
    );
    expect(t).toMatchObject({ coret: null, labelGrup: null, chipGrup: null });
    expect(t?.catatan).toBe("Tidak dapat Harga Belanja Bareng");
    expect(t?.kalimat).toBe("Rp2.222 per pcs, Tidak dapat Harga Belanja Bareng.");
  });

  it("hargaGrup tidak valid → chip tidak tampil (bukan angka keliru)", () => {
    const t = teksHarga(
      { hargaAktif: 2222, hargaCoret: null, hargaGrup: -5, keterangan: null },
      "PCS_1",
    );
    expect(t?.chipGrup).toBeNull();
  });
});

describe("tampilanSesiKatalog (T-064, KP-01)", () => {
  const dasar = { hargaSatuan: 2222, hargaBelanjaBareng: 1111 };
  it("tanpa sesi / keterangan null → konteks KATALOG (harga satuan + chip Belanja Bareng)", () => {
    expect(tampilanSesiKatalog(dasar)).toEqual(tampilanDariKatalog(dasar));
    expect(
      tampilanSesiKatalog({
        ...dasar,
        sesi: { hargaAktif: 2222, hargaCoret: null, keteranganHarga: null },
      }),
    ).toEqual(tampilanDariKatalog(dasar));
  });
  it("GRUP_BERLAKU → harga grup, coret harga satuan, label; tanpa chip", () => {
    const t = tampilanSesiKatalog({
      ...dasar,
      sesi: { hargaAktif: 1111, hargaCoret: 2222, keteranganHarga: "GRUP_BERLAKU" },
    });
    const teks = teksHarga(t, "PCS_1");
    expect(teks?.aktif).toBe("Rp1.111");
    expect(teks?.coret).toBe("Rp2.222");
    expect(teks?.labelGrup).toBe("Harga Belanja Bareng");
    expect(teks?.chipGrup).toBeNull();
  });
  it("GROSIR_TIDAK_TERSEDIA (K-27) → harga satuan + catatan, tanpa coret", () => {
    const t = tampilanSesiKatalog({
      hargaSatuan: 2222,
      hargaBelanjaBareng: null,
      sesi: { hargaAktif: 2222, hargaCoret: 9999, keteranganHarga: "GROSIR_TIDAK_TERSEDIA" },
    });
    const teks = teksHarga(t, "DUS");
    expect(teks?.coret).toBeNull();
    expect(teks?.catatan).toBe("Tidak dapat Harga Belanja Bareng");
  });
});
