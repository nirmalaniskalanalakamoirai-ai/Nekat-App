// AU-U-15 (T-082a1): mesin status pengajuan Mitra (spec T-081 §4.1) — semua transisi sah diterima, semua yang
// tidak sah ditolak; aturan keselarasan `jenis_pelanggan` sama dengan trigger `akun_usaha_selaras`.
import { describe, expect, it } from "vitest";
import {
  AKSI_PENGAJUAN_MITRA,
  jenisPelangganSelaras,
  pengajuanMitraHidup,
  STATUS_PENGAJUAN_MITRA,
  transisiPengajuanMitra,
  type AksiPengajuanMitra,
  type StatusPengajuanMitra,
} from "./status.js";

/** Daftar transisi sah persis menurut diagram §4.1 (asal, aksi, tujuan). */
const SAH: readonly (readonly [
  StatusPengajuanMitra | null,
  AksiPengajuanMitra,
  StatusPengajuanMitra,
])[] = [
  [null, "KIRIM", "AJUAN"],
  ["AJUAN", "SETUJUI", "DIVERIFIKASI"],
  ["AJUAN", "MINTA_PERBAIKAN", "PERLU_PERBAIKAN"],
  ["PERLU_PERBAIKAN", "KIRIM_PERBAIKAN", "AJUAN"],
  ["AJUAN", "TOLAK", "DITOLAK"],
  ["PERLU_PERBAIKAN", "TOLAK", "DITOLAK"],
  ["AJUAN", "TARIK", "DITARIK"],
  ["PERLU_PERBAIKAN", "TARIK", "DITARIK"],
  ["DIVERIFIKASI", "CABUT", "DICABUT"],
  ["DICABUT", "IZINKAN_AJUKAN_ULANG", "DICABUT"],
  ["AJUAN", "HAPUS_AKUN", "DITARIK"],
  ["PERLU_PERBAIKAN", "HAPUS_AKUN", "DITARIK"],
  ["DIVERIFIKASI", "HAPUS_AKUN", "DICABUT"],
  ["DITOLAK", "HAPUS_AKUN", "DITOLAK"],
  ["DICABUT", "HAPUS_AKUN", "DICABUT"],
  ["DITARIK", "HAPUS_AKUN", "DITARIK"],
];

describe("AU-U-15 mesin status pengajuan Mitra", () => {
  it("setiap transisi sah diterima dengan tujuan yang benar", () => {
    for (const [asal, aksi, tujuan] of SAH) {
      expect(transisiPengajuanMitra(asal, aksi), `${String(asal)} --${aksi}-->`).toEqual({
        ok: true,
        tujuan,
      });
    }
  });

  it("SEMUA kombinasi (asal × aksi) lain ditolak TRANSISI_TIDAK_SAH (pencacahan lengkap)", () => {
    const sah = new Set(SAH.map(([a, k]) => `${String(a)}|${k}`));
    let ditolak = 0;
    for (const asal of [null, ...STATUS_PENGAJUAN_MITRA]) {
      for (const aksi of AKSI_PENGAJUAN_MITRA) {
        if (sah.has(`${String(asal)}|${aksi}`)) continue;
        expect(transisiPengajuanMitra(asal, aksi), `${String(asal)} --${aksi}-->`).toEqual({
          ok: false,
          kode: "TRANSISI_TIDAK_SAH",
        });
        ditolak++;
      }
    }
    expect(ditolak).toBe(
      (STATUS_PENGAJUAN_MITRA.length + 1) * AKSI_PENGAJUAN_MITRA.length - SAH.length,
    );
  });

  it("tidak ada aksi pemohon/admin yang keluar dari status akhir DITOLAK/DITARIK (pengajuan baru = KIRIM)", () => {
    for (const asal of ["DITOLAK", "DITARIK"] as const) {
      for (const aksi of AKSI_PENGAJUAN_MITRA.filter((a) => a !== "HAPUS_AKUN")) {
        expect(transisiPengajuanMitra(asal, aksi).ok).toBe(false);
      }
    }
  });

  it("status hidup = AJUAN, PERLU_PERBAIKAN, DIVERIFIKASI; HAPUS_AKUN selalu mengakhiri status hidup", () => {
    expect(STATUS_PENGAJUAN_MITRA.filter(pengajuanMitraHidup)).toEqual([
      "AJUAN",
      "PERLU_PERBAIKAN",
      "DIVERIFIKASI",
    ]);
    for (const asal of STATUS_PENGAJUAN_MITRA) {
      const h = transisiPengajuanMitra(asal, "HAPUS_AKUN");
      expect(h.ok && !pengajuanMitraHidup(h.tujuan)).toBe(true);
    }
  });

  it("jenisPelangganSelaras: AKTIF → jenis; DICABUT / tanpa baris → PERORANGAN", () => {
    expect(jenisPelangganSelaras(null)).toBe("PERORANGAN");
    expect(jenisPelangganSelaras({ jenis: "MITRA_GROSIR", status: "AKTIF" })).toBe("MITRA_GROSIR");
    expect(jenisPelangganSelaras({ jenis: "FRANCHISE", status: "AKTIF" })).toBe("FRANCHISE");
    expect(jenisPelangganSelaras({ jenis: "MITRA_GROSIR", status: "DICABUT" })).toBe("PERORANGAN");
    expect(jenisPelangganSelaras({ jenis: "FRANCHISE", status: "DICABUT" })).toBe("PERORANGAN");
  });
});
