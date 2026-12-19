// Tes logika halaman impor CSV (T-038): base64 byte apa adanya (BOM ikut), saringan, laporan galat aman dari
// injeksi formula saat dibuka di spreadsheet. DATA FIKTIF.
import { describe, expect, it } from "vitest";
import {
  keBase64,
  labelAlasan,
  laporanCsv,
  laporanDitolakCsv,
  perluPratinjauUlang,
  saringBaris,
  type BarisPratinjau,
} from "./impor";

const baris = (o: Partial<BarisPratinjau>): BarisPratinjau => ({
  nomor: 2,
  skuSumber: "A-1",
  kodeSatuan: "PCS_1",
  nama: "Uji",
  aksi: "BARU",
  produkBaru: true,
  tayang: false,
  alasanTidakTayang: [],
  kolomBerubah: [],
  perubahan: [],
  galat: [],
  peringatan: [],
  ...o,
});

describe("impor web", () => {
  it("keBase64: byte mentah termasuk BOM & UTF-8 multi-byte, berkas besar dipotong aman", () => {
    const b = new Uint8Array([0xef, 0xbb, 0xbf, 0x61, 0xc3, 0xa9]);
    expect(keBase64(b)).toBe(Buffer.from(b).toString("base64"));
    const besar = new Uint8Array(200_000).map((_, i) => i % 251);
    expect(keBase64(besar)).toBe(Buffer.from(besar).toString("base64"));
  });

  it("saring per aksi", () => {
    const d = [baris({ nomor: 2 }), baris({ nomor: 3, aksi: "GALAT" })];
    expect(saringBaris(d, "GALAT").map((x) => x.nomor)).toEqual([3]);
    expect(saringBaris(d, "semua")).toHaveLength(2);
  });

  it("laporan CSV menetralkan sel berformula (termasuk spasi & lebar penuh) dan mengutip pemisah", () => {
    const t = laporanCsv([
      baris({
        skuSumber: "-X",
        aksi: "GALAT",
        galat: [{ kolom: "nama", kode: "SEL_FORMULA", pesan: "Ditolak, rumus" }],
      }),
    ]);
    expect(t.startsWith("\uFEFF")).toBe(true);
    expect(t).toContain(`2,"'-X",PCS_1,GALAT,galat,nama,SEL_FORMULA,"Ditolak, rumus"\r\n`);
  });

  it("label alasan Indonesia, pratinjau ulang untuk 409 berubah/kunci, laporan DITOLAK_DB aman", () => {
    expect(labelAlasan("MODAL_KOSONG")).toBe("Modal kosong");
    expect(labelAlasan("KODE_LAIN")).toBe("KODE_LAIN");
    expect(perluPratinjauUlang("KUNCI_DIPAKAI")).toBe(true);
    expect(perluPratinjauUlang("PRATINJAU_BERUBAH")).toBe(true);
    expect(perluPratinjauUlang("TOTP_TIDAK_VALID")).toBe(false);
    const t = laporanDitolakCsv([
      { nomor: 2, aksi: "DITOLAK_DB", kodeGalat: ["HARGA_DI_BAWAH_MODAL"] },
      { nomor: 3, aksi: "BARU", kodeGalat: [] },
    ]);
    expect(t).toBe("\uFEFFbaris,hasil,kode\r\n2,DITOLAK_DB,HARGA_DI_BAWAH_MODAL\r\n");
  });
});
