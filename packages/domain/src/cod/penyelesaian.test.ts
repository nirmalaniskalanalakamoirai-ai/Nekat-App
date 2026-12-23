// Tes unit penyelesaian COD (T-051; pembayaran.md §10.3, K-55, K-60). Angka = data uji, bukan keputusan.
import { describe, expect, it } from "vitest";
import {
  bacaAmbangFourEyesCod,
  bacaMaksJadwalUlangCod,
  cekJumlahTunai,
  GalatPenyelesaianCod,
  perluPersetujuanKeduaCod,
  putuskanGagalAntar,
  validasiAlasanCod,
  validasiNomorBuktiCod,
} from "./penyelesaian.js";

const kodeGalat = (f: () => unknown) => {
  try {
    f();
    return "OK";
  } catch (e) {
    if (e instanceof GalatPenyelesaianCod) return e.kode;
    throw e;
  }
};

describe("K-60 four-eyes konfirmasi tunai", () => {
  it("ambang kosong / rusak → null → SETIAP konfirmasi butuh admin kedua (gagal tertutup)", () => {
    for (const v of [null, undefined, "100000", 1.5, -1, Number.NaN, {}]) {
      expect(bacaAmbangFourEyesCod(v)).toBeNull();
    }
    expect(perluPersetujuanKeduaCod(1, null)).toBe(true);
    expect(perluPersetujuanKeduaCod(10_000_000, null)).toBe(true);
  });
  it("ambang terisi: di atas ambang butuh admin kedua; sama/di bawah tidak", () => {
    expect(bacaAmbangFourEyesCod(50_000)).toBe(50_000);
    expect(perluPersetujuanKeduaCod(50_000, 50_000)).toBe(false);
    expect(perluPersetujuanKeduaCod(50_001, 50_000)).toBe(true);
    expect(perluPersetujuanKeduaCod(1, 0)).toBe(true);
  });
});

describe("§10.3 gagal antar", () => {
  it("maks kosong → tidak pernah batal otomatis", () => {
    expect(bacaMaksJadwalUlangCod(null)).toBeNull();
    expect(bacaMaksJadwalUlangCod("2")).toBeNull();
    expect(bacaMaksJadwalUlangCod(101)).toBeNull();
    for (let n = 0; n < 50; n++) {
      expect(putuskanGagalAntar(n, null)).toEqual({ percobaanKe: n + 1, batalkan: false });
    }
  });
  it("maks 2 → gagal ke-1 & ke-2 dijadwal ulang, ke-3 batal; maks 0 → gagal pertama batal", () => {
    expect(putuskanGagalAntar(0, 2).batalkan).toBe(false);
    expect(putuskanGagalAntar(1, 2).batalkan).toBe(false);
    expect(putuskanGagalAntar(2, 2)).toEqual({ percobaanKe: 3, batalkan: true });
    expect(putuskanGagalAntar(0, 0).batalkan).toBe(true);
    expect(() => putuskanGagalAntar(-1, 2)).toThrow(RangeError);
  });
});

describe("validasi", () => {
  it("nomor bukti & alasan wajib", () => {
    expect(validasiNomorBuktiCod("  NOTA-0012/XII  ")).toBe("NOTA-0012/XII");
    expect(kodeGalat(() => validasiNomorBuktiCod("ab"))).toBe("BUKTI_TIDAK_VALID");
    expect(kodeGalat(() => validasiNomorBuktiCod("nota 1"))).toBe("BUKTI_TIDAK_VALID");
    expect(kodeGalat(() => validasiAlasanCod("  "))).toBe("ALASAN_WAJIB");
    expect(kodeGalat(() => validasiAlasanCod("ok\u0007ok"))).toBe("ALASAN_WAJIB");
    expect(validasiAlasanCod(" diterima kurir ")).toBe("diterima kurir");
  });
  it("jumlah tunai wajib = sisa bayar (selisih tunai belum dibangun)", () => {
    expect(
      kodeGalat(() => {
        cekJumlahTunai(25_000, 25_000);
      }),
    ).toBe("OK");
    expect(
      kodeGalat(() => {
        cekJumlahTunai(24_999, 25_000);
      }),
    ).toBe("JUMLAH_BEDA");
    expect(
      kodeGalat(() => {
        cekJumlahTunai(0, 0);
      }),
    ).toBe("JUMLAH_BEDA");
  });
});
