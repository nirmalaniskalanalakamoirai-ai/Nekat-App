// T-065: teks & validasi panel operasi pembayaran (server tetap memeriksa semuanya).
import { describe, expect, it } from "vitest";
import { galatNominalKonfirmasi, penjelasanTindakan } from "./operasi-pembayaran";

describe("operasi pembayaran (web)", () => {
  it("nominal konfirmasi: format rupiah & wajib sama dengan nominal Xendit", () => {
    expect(galatNominalKonfirmasi("150.500", 150_500)).toBeNull();
    expect(galatNominalKonfirmasi("Rp150500", 150_500)).toBeNull();
    expect(galatNominalKonfirmasi("150.000", 150_500)).toMatch(/tidak sama/);
    expect(galatNominalKonfirmasi("abc", 150_500)).toMatch(/rupiah/);
  });

  it("penjelasan menyebut nominal dari server", () => {
    expect(penjelasanTindakan("TERIMA_NOMINAL", 0)).toMatch(/Tidak ada kelebihan/);
    expect(penjelasanTindakan("TERIMA_NOMINAL", 500)).toMatch(/Rp500/);
    expect(penjelasanTindakan("KEMBALIKAN_KE_SALDO", 149_000)).toMatch(/149\.000/);
    expect(penjelasanTindakan("LEPAS_DANA", 30_000)).toMatch(/AKTIF/);
  });
});
