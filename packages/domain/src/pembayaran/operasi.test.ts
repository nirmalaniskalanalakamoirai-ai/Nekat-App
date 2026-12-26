// T-065: aturan murni operasi pembayaran (tutup tagihan, syarat terima nominal) dan bayar dengan saldo.
import { describe, expect, it } from "vitest";
import { cekBolehBayarSaldo, GalatBayar } from "./aturan.js";
import {
  alasanKoreksiOperasi,
  bacaDataNominal,
  cekBolehTerimaNominal,
  GalatOperasiPembayaran,
  hitungTutupTagihan,
  validasiAlasanOperasi,
} from "./operasi.js";

const d = (jumlahGatewayRp: number, mataUang = "IDR") => ({
  jumlahDbRp: 100_000,
  jumlahGatewayRp,
  mataUang,
});

describe("hitungTutupTagihan", () => {
  it("TERIMA_NOMINAL: kelebihan ke saldo (boleh 0); kurang bayar ditolak", () => {
    expect(hitungTutupTagihan(d(100_750), 100_000, "TERIMA_NOMINAL")).toEqual({
      jumlahSaldoRp: 750,
    });
    expect(hitungTutupTagihan(d(100_000), 100_000, "TERIMA_NOMINAL")).toEqual({ jumlahSaldoRp: 0 });
    expect(() => hitungTutupTagihan(d(99_999), 100_000, "TERIMA_NOMINAL")).toThrow(
      expect.objectContaining({ kode: "TIDAK_BISA_DITERIMA" }),
    );
  });

  it("KEMBALIKAN_KE_SALDO: seluruh nominal diterima", () => {
    expect(hitungTutupTagihan(d(99_000), 100_000, "KEMBALIKAN_KE_SALDO")).toEqual({
      jumlahSaldoRp: 99_000,
    });
  });

  it("mata uang bukan IDR / data tinjauan tidak sama dengan pembayaran → ditolak", () => {
    expect(() => hitungTutupTagihan(d(100_000, "USD"), 100_000, "KEMBALIKAN_KE_SALDO")).toThrow(
      GalatOperasiPembayaran,
    );
    expect(() => hitungTutupTagihan(d(100_000), 90_000, "KEMBALIKAN_KE_SALDO")).toThrow(
      expect.objectContaining({ kode: "DATA_TIDAK_LENGKAP" }),
    );
  });
});

describe("bacaDataNominal & validasi", () => {
  it("data lengkap dibaca; bentuk rusak gagal tertutup", () => {
    expect(
      bacaDataNominal({ jumlahDbRp: 1, jumlahGatewayRp: 2, mataUang: "IDR", lain: 1 }),
    ).toEqual({
      jumlahDbRp: 1,
      jumlahGatewayRp: 2,
      mataUang: "IDR",
    });
    for (const x of [
      null,
      {},
      { jumlahDbRp: 1, jumlahGatewayRp: 1.5, mataUang: "IDR" },
      { jumlahDbRp: "1", jumlahGatewayRp: 1, mataUang: "IDR" },
    ]) {
      expect(() => bacaDataNominal(x)).toThrow(GalatOperasiPembayaran);
    }
  });

  it("alasan 3–500 tanpa karakter kontrol; alasan koreksi dipotong 500", () => {
    expect(validasiAlasanOperasi("  ok sip  ")).toBe("ok sip");
    expect(() => validasiAlasanOperasi("ab")).toThrow(GalatOperasiPembayaran);
    expect(() => validasiAlasanOperasi("abc\u0000")).toThrow(GalatOperasiPembayaran);
    expect(alasanKoreksiOperasi("TERIMA_NOMINAL", "INV-1", "x".repeat(600))).toHaveLength(500);
  });

  it("terima nominal: hanya DITERBITKAN, dibayar ≤ batas, grup menerima, peserta menunggu", () => {
    const k = {
      invoiceStatus: "DITERBITKAN",
      paidAt: new Date(1000),
      kedaluwarsaPada: new Date(2000),
      grupMenerimaBayar: true,
      pesertaMenungguBayar: true,
    };
    expect(() => {
      cekBolehTerimaNominal(k);
    }).not.toThrow();
    for (const ubah of [
      { invoiceStatus: "KEDALUWARSA" },
      { paidAt: new Date(3000) },
      { paidAt: null },
      { grupMenerimaBayar: false },
      { pesertaMenungguBayar: false },
    ]) {
      expect(() => {
        cekBolehTerimaNominal({ ...k, ...ubah });
      }).toThrow(GalatOperasiPembayaran);
    }
  });
});

describe("cekBolehBayarSaldo (T-065, konsekuensi T-061)", () => {
  const dasar = {
    tinjauanNominal: false,
    bayarTerlambat: true,
    pesertaTidakMenunggu: false,
    saldoRp: 50_000,
    statusAkun: "AKTIF",
    jumlahDisetujuiRp: 50_000,
  };
  const kode = (f: () => void) => {
    try {
      f();
      return null;
    } catch (e) {
      return e instanceof GalatBayar ? e.kode : "LAIN";
    }
  };
  it("lolos bila saldo menutup penuh & nominal sama", () => {
    expect(
      kode(() => {
        cekBolehBayarSaldo(dasar, 50_000);
      }),
    ).toBeNull();
  });
  it("urutan tolakan", () => {
    expect(
      kode(() => {
        cekBolehBayarSaldo({ ...dasar, tinjauanNominal: true }, 50_000);
      }),
    ).toBe("PEMBAYARAN_DITINJAU");
    expect(
      kode(() => {
        cekBolehBayarSaldo({ ...dasar, pesertaTidakMenunggu: true }, 50_000);
      }),
    ).toBe("TAGIHAN_TIDAK_AKTIF");
    expect(
      kode(() => {
        cekBolehBayarSaldo({ ...dasar, bayarTerlambat: false }, 50_000);
      }),
    ).toBe("BAYAR_SALDO_TIDAK_TERSEDIA");
    expect(
      kode(() => {
        cekBolehBayarSaldo({ ...dasar, jumlahDisetujuiRp: 49_999 }, 50_000);
      }),
    ).toBe("TOTAL_BERUBAH");
    expect(
      kode(() => {
        cekBolehBayarSaldo({ ...dasar, statusAkun: "DIBEKUKAN" }, 50_000);
      }),
    ).toBe("AKUN_DIBEKUKAN");
    expect(
      kode(() => {
        cekBolehBayarSaldo({ ...dasar, saldoRp: 49_999 }, 50_000);
      }),
    ).toBe("SALDO_KURANG");
  });
});
