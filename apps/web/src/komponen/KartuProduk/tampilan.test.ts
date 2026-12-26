// Keputusan tampilan KartuProduk (T-008 §1.5) & teks promo. Data FIKTIF.
import { describe, expect, it } from "vitest";
import { ID_PITA_OFFLINE } from "../../jaringan/online";
import { kePromo, type KartuProdukApi } from "../../katalog/api";
import { putuskanKartu, teksPromo } from "./tampilan";

const data: KartuProdukApi = {
  id: "p-1",
  slug: null,
  nama: "Produk Fiktif",
  gambarUrl: null,
  kategori: { kode: "k", nama: "K" },
  subkategori: null,
  satuan: {
    id: "sj-1",
    kode: "PCS_1",
    isi: 1,
    harga: { hargaSatuan: 2222, hargaBelanjaBareng: 1111 },
    tersedia: true,
    statusStok: "TERSEDIA",
    labelStok: null,
  },
  jumlahPilihanSatuan: 1,
  tersedia: true,
  statusStok: "TERSEDIA",
  labelStok: null,
  promo: null,
};

const habis: KartuProdukApi = {
  ...data,
  tersedia: false,
  statusStok: "HABIS",
  labelStok: null,
  satuan: { ...data.satuan, tersedia: false, statusStok: "HABIS", labelStok: null },
};

describe("putuskanKartu", () => {
  it("default: tombol + aktif, tanpa label stok", () => {
    expect(putuskanKartu({ data, qty: 0, online: true, alasanHalaman: null })).toEqual({
      aksi: "TOMBOL_TAMBAH",
      bolehBeli: true,
      alasanHalaman: null,
      labelStok: null,
      fotoAbu: false,
      tampilHarga: true,
    });
  });

  it("qty > 0 → stepper", () => {
    expect(putuskanKartu({ data, qty: 2, online: true, alasanHalaman: null }).aksi).toBe("STEPPER");
  });

  it("stok habis (K-20): teks bukan tombol, label bawaan, foto abu", () => {
    const t = putuskanKartu({ data: habis, qty: 0, online: true, alasanHalaman: null });
    expect(t).toMatchObject({
      aksi: "TEKS_HABIS",
      bolehBeli: false,
      labelStok: "Stok habis, segera distok",
      fotoAbu: true,
    });
  });

  it("stok habis tapi sudah di keranjang → stepper (− tetap aktif), + tidak boleh", () => {
    const t = putuskanKartu({ data: habis, qty: 1, online: true, alasanHalaman: null });
    expect(t).toMatchObject({ aksi: "STEPPER", bolehBeli: false });
  });

  it("offline: alasan = pita offline, harga disembunyikan; habis tetap tombol disabled berlabel", () => {
    const t = putuskanKartu({ data: habis, qty: 0, online: false, alasanHalaman: "zona" });
    expect(t).toMatchObject({
      aksi: "TOMBOL_TAMBAH",
      bolehBeli: false,
      alasanHalaman: ID_PITA_OFFLINE,
      tampilHarga: false,
    });
  });

  it("zona belum dipilih → alasan halaman", () => {
    const t = putuskanKartu({ data, qty: 0, online: true, alasanHalaman: "catatan-zona" });
    expect(t).toMatchObject({ bolehBeli: false, alasanHalaman: "catatan-zona" });
  });

  it("stok sedang dicek (IG-02): label dicek, foto tidak abu, + disabled", () => {
    const dicek: KartuProdukApi = {
      ...data,
      tersedia: false,
      statusStok: "TIDAK_DIKETAHUI",
      labelStok: null,
      satuan: { ...data.satuan, tersedia: false, statusStok: "TIDAK_DIKETAHUI" },
    };
    const t = putuskanKartu({ data: dicek, qty: 0, online: true, alasanHalaman: null });
    expect(t).toMatchObject({ aksi: "TOMBOL_TAMBAH", bolehBeli: false, fotoAbu: false });
    expect(t.labelStok).toMatch(/dicek/);
  });
});

describe("promo (terpisah dari harga, U-09 label saja)", () => {
  const SEKARANG = Date.parse("2030-01-09T03:00:00Z");

  it("teksPromo", () => {
    expect(teksPromo(null, SEKARANG)).toBeNull();
    expect(teksPromo({ label: "Hemat FIKTIF", berlakuSampai: null }, SEKARANG)).toBe(
      "Hemat FIKTIF",
    );
    expect(
      teksPromo({ label: "Hemat FIKTIF", berlakuSampai: "2030-01-09T15:00:00Z" }, SEKARANG),
    ).toBe("Hemat FIKTIF · s.d. hari ini");
    expect(
      teksPromo({ label: "Hemat FIKTIF", berlakuSampai: "2030-01-12T05:00:00+07:00" }, SEKARANG),
    ).toBe("Hemat FIKTIF · s.d. Sabtu, 12 Jan");
  });

  it("promo yang sudah lewat tidak ditampilkan", () => {
    expect(
      teksPromo({ label: "Lama FIKTIF", berlakuSampai: "2030-01-09T02:59:59Z" }, SEKARANG),
    ).toBeNull();
    expect(
      teksPromo({ label: "Lama FIKTIF", berlakuSampai: "2030-01-09T03:00:00Z" }, SEKARANG),
    ).toBeNull();
  });

  it("kePromo: bentuk tidak dikenal → null; nominal diabaikan", () => {
    expect(kePromo(null)).toBeNull();
    expect(kePromo("promo")).toBeNull();
    expect(kePromo({ label: "  " })).toBeNull();
    expect(kePromo({ label: "x".repeat(61) })).toBeNull();
    expect(kePromo({ label: "Ok", berlakuSampai: "bukan tanggal" })).toBeNull();
    expect(kePromo({ label: " Ok ", hargaSetelahPromo: 1 })).toEqual({
      label: "Ok",
      berlakuSampai: null,
    });
  });
});
