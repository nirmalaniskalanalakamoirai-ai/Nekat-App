// Sumber tujuan web (LG-01/CK-01) & pilihan slot Buat Grup (T-033c). Data FIKTIF.
import { describe, expect, it } from "vitest";
import type { ZonaPublik } from "../zona/api";
import type { SlotGrup } from "./api";
import {
  kodeTerpilih,
  produkAsal,
  satuanAsal,
  opsiDropPoint,
  opsiDropPointUntukTujuan,
  slotTerpilih,
  tandaiSlot,
  tujuanDropPoint,
} from "./tujuan";

const daftar: ZonaPublik[] = [
  {
    kode: "zona-a",
    namaKelurahan: "Kelurahan A",
    dropPoint: [
      {
        kode: "dp-a-pusat",
        nama: "Toko Pusat A",
        alamatPublik: "Jl. Fiktif 1",
        jamAmbil: "08.00–20.00",
      },
      { kode: "dp-a-2", nama: "Warung A2", alamatPublik: null, jamAmbil: null },
    ],
  },
  {
    kode: "zona-b",
    namaKelurahan: "Kelurahan B",
    dropPoint: [{ kode: "dp-b-pusat", nama: "Toko Pusat B", alamatPublik: null, jamAmbil: null }],
  },
];

const zonaA = {
  zonaKode: "zona-a",
  namaKelurahan: "Kelurahan A",
  dropPointKode: "dp-a-2",
  dropPointNama: "Warung A2",
};

describe("opsiDropPoint (CK-01: bawaan = drop point pusat = pertama)", () => {
  it("zona ada di daftar: semua drop point zona, bawaan = pusat (bukan yang terdekat tersimpan)", () => {
    const o = opsiDropPoint(daftar, zonaA);
    expect(o.opsi.map((d) => d.kode)).toEqual(["dp-a-pusat", "dp-a-2"]);
    expect(o.bawaan).toBe("dp-a-pusat");
  });

  it("daftar belum/gagal dimuat: cadangan drop point yang tersimpan bersama zona", () => {
    const o = opsiDropPoint(undefined, zonaA);
    expect(o.opsi.map((d) => d.kode)).toEqual(["dp-a-2"]);
    expect(o.bawaan).toBe("dp-a-2");
  });

  it("tanpa zona / zona tersimpan sudah tidak ada di konfigurasi → kosong", () => {
    expect(opsiDropPoint(daftar, null)).toEqual({ opsi: [], bawaan: null });
    expect(opsiDropPoint(daftar, { ...zonaA, zonaKode: "zona-hilang" })).toEqual({
      opsi: [],
      bawaan: null,
    });
  });

  it("checkout: opsi mengikuti zona drop point peserta, bukan zona tersimpan di HP", () => {
    const o = opsiDropPointUntukTujuan(daftar, "dp-b-pusat", zonaA);
    expect(o.opsi.map((d) => d.kode)).toEqual(["dp-b-pusat"]);
    expect(opsiDropPointUntukTujuan(daftar, null, zonaA).bawaan).toBe("dp-a-pusat");
    expect(opsiDropPointUntukTujuan(daftar, "dp-tak-dikenal", zonaA).bawaan).toBe("dp-a-pusat");
  });

  it("kodeTerpilih: pilihan sah dipakai, pilihan basi → bawaan", () => {
    const o = opsiDropPoint(daftar, zonaA);
    expect(kodeTerpilih(o, null)).toBe("dp-a-pusat");
    expect(kodeTerpilih(o, "dp-a-2")).toBe("dp-a-2");
    expect(kodeTerpilih(o, "dp-b-pusat")).toBe("dp-a-pusat");
    expect(kodeTerpilih({ opsi: [], bawaan: null }, "dp-a-2")).toBeNull();
  });

  it("tujuanDropPoint: body LG-01 dengan dropPointKode", () => {
    expect(tujuanDropPoint("dp-a-pusat")).toEqual({
      jenis: "DROP_POINT",
      dropPointKode: "dp-a-pusat",
    });
    expect(tujuanDropPoint(null)).toBeNull();
  });
});

describe("slot Buat Grup (U-03 DEFAULT: maks 1 grup per akun per slot)", () => {
  const slot = (id: string): SlotGrup => ({
    id,
    tanggal: "2030-01-10",
    mulai: "09:00:00",
    selesai: "12:00:00",
    cutOffPada: "2030-01-09T13:00:00Z",
  });

  it("slot yang sudah punya grup saya ditandai; bawaan = slot pertama tanpa grup saya", () => {
    const d = tandaiSlot([slot("s1"), slot("s2")], [{ kode: "QW7RTY", slot: { id: "s1" } }]);
    expect(d.map((x) => x.kodeGrupSaya)).toEqual(["QW7RTY", null]);
    expect(slotTerpilih(d, null)).toBe("s2");
    expect(slotTerpilih(d, "s1")).toBe("s1");
    expect(slotTerpilih(d, "s-basi")).toBe("s2");
  });

  it("semua slot sudah punya grup → slot pertama (tombol buat nonaktif di halaman); kosong → null", () => {
    const d = tandaiSlot([slot("s1")], [{ kode: "QW7RTY", slot: { id: "s1" } }]);
    expect(slotTerpilih(d, null)).toBe("s1");
    expect(slotTerpilih([], null)).toBeNull();
    expect(tandaiSlot([slot("s1")], null)[0]?.kodeGrupSaya).toBeNull();
  });
});

describe("produkAsal (state navigasi Buat Grup dari detail produk)", () => {
  it("hanya /p/{uuid} atau /p/{slug} (DP-01); selain itu null", () => {
    const p = "/p/0b9c3a52-1111-4222-8333-444455556666";
    expect(produkAsal({ dariProduk: p })).toBe(p);
    expect(produkAsal({ dariProduk: "/p/minyak-goreng-2l" })).toBe("/p/minyak-goreng-2l");
    expect(produkAsal({ dariProduk: "/p/Minyak" })).toBeNull();
    expect(produkAsal({ dariProduk: "//evil.example/p/x" })).toBeNull();
    for (const s of [null, "x", { dariProduk: "/akun" }, { dariProduk: `${p}/../akun` }, {}]) {
      expect(produkAsal(s)).toBeNull();
    }
  });
});

describe("satuanAsal (CU-07 / U-03: barang dari detail ikut ke grup baru)", () => {
  it("hanya UUID satuan jual; selain itu null", () => {
    const id = "0b9c3a52-1111-4222-8333-444455556666";
    expect(satuanAsal({ satuanJualId: id })).toBe(id);
    for (const s of [null, {}, { satuanJualId: null }, { satuanJualId: "sj-1" }, "x"]) {
      expect(satuanAsal(s)).toBeNull();
    }
  });
});
