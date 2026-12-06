import { describe, expect, it } from "vitest";
import type { ZonaPublik } from "../zona/api";
import {
  keteranganTombolIkut,
  kodeTerpilih,
  namaTerpilih,
  siapkanPilihan,
  teksSetelahIkut,
  tujuanDariPilihan,
} from "./tujuan";

// Data fiktif (bukan lokasi nyata).
const dp = (kode: string, nama: string) => ({ kode, nama, alamatPublik: null, jamAmbil: null });
const DAFTAR: ZonaPublik[] = [
  {
    kode: "z-dua",
    namaKelurahan: "Kelurahan Dua",
    dropPoint: [dp("dp-a", "Warung A"), dp("dp-b", "Warung B")],
  },
  { kode: "z-satu", namaKelurahan: "Kelurahan Satu", dropPoint: [dp("dp-c", "Warung C")] },
  { kode: "z-kosong", namaKelurahan: "Kelurahan Kosong", dropPoint: [] },
];

describe("pemilihan tempat ambil (T-024b, LG-01)", () => {
  it("tanpa zona / zona tidak dikenal / zona tanpa drop point", () => {
    expect(siapkanPilihan(null, DAFTAR)).toEqual({ jenis: "BELUM_ADA_ZONA" });
    expect(siapkanPilihan("z-hilang", DAFTAR)).toEqual({ jenis: "ZONA_TIDAK_DIKENAL" });
    expect(siapkanPilihan("z-kosong", DAFTAR)).toEqual({ jenis: "ZONA_TIDAK_DIKENAL" });
    expect(siapkanPilihan("z-dua", [])).toEqual({ jenis: "ZONA_TIDAK_DIKENAL" });
  });

  it("beberapa drop point: TIDAK ada pilihan bawaan; pengguna wajib memilih", () => {
    const p = siapkanPilihan("z-dua", DAFTAR);
    expect(p).toMatchObject({ jenis: "SIAP", terpilihAwal: null, namaKelurahan: "Kelurahan Dua" });
    expect(kodeTerpilih(p, null)).toBeNull();
    expect(tujuanDariPilihan(p, null)).toBeNull();
    expect(tujuanDariPilihan(p, "dp-b")).toEqual({ jenis: "DROP_POINT", dropPointKode: "dp-b" });
    expect(namaTerpilih(p, "dp-b")).toBe("Warung B");
  });

  it("satu drop point: langsung terpilih (tetap ditampilkan)", () => {
    const p = siapkanPilihan("z-satu", DAFTAR);
    expect(p).toMatchObject({ jenis: "SIAP", terpilihAwal: "dp-c" });
    expect(p.jenis === "SIAP" && p.dropPoint.length).toBe(1);
    expect(tujuanDariPilihan(p, null)).toEqual({ jenis: "DROP_POINT", dropPointKode: "dp-c" });
    expect(namaTerpilih(p, null)).toBe("Warung C");
  });

  it("kode di luar daftar zona (mis. zona diganti setelah memilih) diabaikan", () => {
    const p = siapkanPilihan("z-dua", DAFTAR);
    expect(tujuanDariPilihan(p, "dp-c")).toBeNull();
    expect(namaTerpilih(p, "dp-c")).toBeNull();
    const satu = siapkanPilihan("z-satu", DAFTAR);
    expect(tujuanDariPilihan(satu, "dp-a")).toBeNull();
    expect(tujuanDariPilihan({ jenis: "BELUM_ADA_ZONA" }, "dp-a")).toBeNull();
  });

  it("keterangan tombol Ikut grup: memuat / gagal / tanpa zona / belum memilih / siap", () => {
    const siap = siapkanPilihan("z-dua", DAFTAR);
    const k = (o: Partial<Parameters<typeof keteranganTombolIkut>[0]>) =>
      keteranganTombolIkut({ pilihan: null, memuat: false, gagal: false, tujuan: null, ...o });
    expect(k({ memuat: true })).toBe("Daftar tempat ambil sedang dimuat…");
    expect(k({ gagal: true })).toMatch(/belum termuat/);
    expect(k({})).toBe("Daftar tempat ambil belum termuat.");
    expect(k({ pilihan: { jenis: "BELUM_ADA_ZONA" } })).toMatch(/Pilih zonamu/);
    expect(k({ pilihan: { jenis: "ZONA_TIDAK_DIKENAL" } })).toMatch(/Pilih ulang zonamu/);
    expect(k({ pilihan: siap })).toBe("Pilih tempat ambil barang dulu.");
    expect(k({ pilihan: siap, tujuan: tujuanDariPilihan(siap, "dp-a") })).toBeNull();
    // Data lama masih ada saat refetch gagal: pilihan sah tetap boleh dipakai.
    expect(k({ pilihan: siap, gagal: true, tujuan: tujuanDariPilihan(siap, "dp-a") })).toBeNull();
  });

  it("kalimat setelah ikut tanpa harga", () => {
    expect(teksSetelahIkut("Warung C")).toBe(
      "Kamu sudah ikut grup. Barang kamu diambil di Warung C. Belum bayar sekarang — tagihan terbit nanti.",
    );
    expect(teksSetelahIkut(null)).toBe(
      "Kamu sudah ikut grup. Belum bayar sekarang — tagihan terbit nanti.",
    );
  });
});
