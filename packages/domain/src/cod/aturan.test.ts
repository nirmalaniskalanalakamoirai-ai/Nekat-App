// Tes aturan COD (T-034; pembayaran.md §10, §14 TC-COD-01..08). Angka rupiah = data uji + angka keputusan §2.
import { describe, expect, it } from "vitest";
import {
  AMBANG_KPI_COD_KEPUTUSAN,
  bacaBatasCod,
  BATAS_COD_KEPUTUSAN_RP,
  bpDariPersen,
  cabutCodManual,
  cekKelayakanCod,
  codLayak,
  evaluasiMingguCod,
  galatAmbangKpiCod,
  GalatCod,
  persenDariBp,
  tahanLolosKarenaBlokir,
  ubahBlokirCod,
  validasiAlasanCabut,
  type MasukanKelayakanCod,
} from "./aturan.js";

const LAYAK = { aktif: true, mingguLolosBerturut: 3 };
const dasar: MasukanKelayakanCod = {
  jenisPesanan: "INDIVIDU",
  statusAkun: "AKTIF",
  statusCod: LAYAK,
  totalSebelumSaldoRp: 100_000,
  caraKirim: "ANTAR_RUMAH",
  batasRp: BATAS_COD_KEPUTUSAN_RP,
  jumlahCodTerbuka: 0,
};
const kode = (m: Partial<MasukanKelayakanCod>) => {
  const h = cekKelayakanCod({ ...dasar, ...m });
  return h.boleh ? "BOLEH" : h.kode;
};

describe("T-034 kelayakan COD", () => {
  it("layak hanya bila aktif DAN ≥ 3 minggu; akun tanpa baris = tidak layak", () => {
    expect(codLayak(null)).toBe(false);
    expect(codLayak({ aktif: false, mingguLolosBerturut: 5 })).toBe(false);
    expect(codLayak({ aktif: true, mingguLolosBerturut: 2 })).toBe(false);
    expect(codLayak(LAYAK)).toBe(true);
  });

  it("TC-COD-05: total tepat Rp500.000 boleh, Rp500.001 ditolak COD_MELEBIHI_BATAS (+ batas)", () => {
    expect(kode({ totalSebelumSaldoRp: 500_000 })).toBe("BOLEH");
    const h = cekKelayakanCod({ ...dasar, totalSebelumSaldoRp: 500_001 });
    expect(h).toEqual({ boleh: false, kode: "COD_MELEBIHI_BATAS", batasRp: 500_000 });
  });

  it("TC-COD-06/P-18: dibanding total SEBELUM saldo (Rp600.000 ditolak walau saldo menutup sebagian)", () => {
    expect(kode({ totalSebelumSaldoRp: 600_000 })).toBe("COD_MELEBIHI_BATAS");
  });

  it("TC-COD-07/K-31: pesanan grup selalu COD_TIDAK_UNTUK_GRUP, bahkan untuk akun layak", () => {
    expect(kode({ jenisPesanan: "GRUP" })).toBe("COD_TIDAK_UNTUK_GRUP");
    expect(kode({ jenisPesanan: "GRUP", statusCod: null, batasRp: null })).toBe(
      "COD_TIDAK_UNTUK_GRUP",
    );
  });

  it("akun dibekukan/dihapus, tidak layak, drop point (K-59), batas kosong → ditolak dengan urutan tetap", () => {
    expect(kode({ statusAkun: "DIBEKUKAN" })).toBe("AKUN_DIBEKUKAN");
    expect(kode({ statusAkun: "DIHAPUS", statusCod: null })).toBe("AKUN_DIBEKUKAN");
    expect(kode({ statusCod: { aktif: false, mingguLolosBerturut: 2 } })).toBe("COD_TIDAK_LAYAK");
    expect(kode({ caraKirim: "DROP_POINT" })).toBe("COD_HANYA_ANTAR_RUMAH");
    expect(kode({ batasRp: null })).toBe("COD_BELUM_DIKONFIGURASI");
    expect(kode({ batasRp: 600_000 })).toBe("COD_BELUM_DIKONFIGURASI");
    expect(kode({ totalSebelumSaldoRp: 0 })).toBe("NOMINAL_TIDAK_VALID");
    expect(kode({ totalSebelumSaldoRp: 1.5 })).toBe("NOMINAL_TIDAK_VALID");
  });

  it("CD-10: maks. 1 pesanan COD terbuka per akun; hitungan rusak → ditolak (gagal tertutup)", () => {
    expect(kode({ jumlahCodTerbuka: 0 })).toBe("BOLEH");
    expect(kode({ jumlahCodTerbuka: 1 })).toBe("COD_MASIH_ADA_TERBUKA");
    expect(kode({ jumlahCodTerbuka: 3 })).toBe("COD_MASIH_ADA_TERBUKA");
    for (const n of [-1, 0.5, Number.NaN]) {
      expect(kode({ jumlahCodTerbuka: n })).toBe("COD_MASIH_ADA_TERBUKA");
    }
    // Urutan tetap: alasan kelayakan/batas lebih dulu (tidak membocorkan pesanan lain ke akun tak layak).
    expect(kode({ jumlahCodTerbuka: 1, statusCod: null })).toBe("COD_TIDAK_LAYAK");
    expect(kode({ jumlahCodTerbuka: 1, totalSebelumSaldoRp: 600_000 })).toBe("COD_MELEBIHI_BATAS");
  });

  it("batas dari konfigurasi: gagal tertutup untuk kosong / rusak / di atas keputusan", () => {
    expect(bacaBatasCod(500_000)).toBe(500_000);
    expect(bacaBatasCod(250_000)).toBe(250_000);
    for (const v of [null, undefined, "500000", 0, -1, 500_001, 1.5, Number.NaN]) {
      expect(bacaBatasCod(v)).toBeNull();
    }
  });
});

describe("T-034 cabut manual & evaluasi mingguan (port T-042)", () => {
  it("TC-COD-08: alasan wajib (dipangkas, 3..500, tanpa karakter kontrol)", () => {
    expect(validasiAlasanCabut("  dugaan penipuan  ")).toBe("dugaan penipuan");
    for (const a of ["", "  ", "ab", "x".repeat(501), "abc\u0000def"]) {
      expect(() => validasiAlasanCabut(a)).toThrow(GalatCod);
    }
  });

  it("cabut: aktif atau hitungan berjalan → nonaktif & hitungan 0 (K-53 DEFAULT); tanpa apa pun → galat", () => {
    expect(cabutCodManual(LAYAK)).toEqual({ aktif: false, mingguLolosBerturut: 0 });
    expect(cabutCodManual({ aktif: false, mingguLolosBerturut: 2 })).toEqual({
      aktif: false,
      mingguLolosBerturut: 0,
    });
    expect(() => cabutCodManual(null)).toThrow(/Tidak ada yang dicabut/);
    expect(() => cabutCodManual({ aktif: false, mingguLolosBerturut: 0 })).toThrow(GalatCod);
  });

  it("TC-COD-01: 3 minggu lolos berturut → aktif di minggu ke-3", () => {
    let s = evaluasiMingguCod(null, true);
    expect(s.sesudah).toEqual({ aktif: false, mingguLolosBerturut: 1 });
    s = evaluasiMingguCod(s.sesudah, true);
    expect(s.diaktifkan).toBe(false);
    s = evaluasiMingguCod(s.sesudah, true);
    expect(s).toEqual({
      sesudah: { aktif: true, mingguLolosBerturut: 3 },
      dicabutOtomatis: false,
      diaktifkan: true,
    });
    s = evaluasiMingguCod(s.sesudah, true);
    expect(s.sesudah).toEqual({ aktif: true, mingguLolosBerturut: 4 });
    expect(s.diaktifkan).toBe(false);
  });

  it("TC-COD-02/03: lolos, lolos, gagal, lolos → 1,2,0,1; aktif lalu gagal → cabut otomatis", () => {
    const urut = [true, true, false, true].reduce<number[]>((acc, l) => {
      const sebelum =
        acc.length === 0 ? null : { aktif: false, mingguLolosBerturut: acc.at(-1) ?? 0 };
      return [...acc, evaluasiMingguCod(sebelum, l).sesudah.mingguLolosBerturut];
    }, []);
    expect(urut).toEqual([1, 2, 0, 1]);
    expect(evaluasiMingguCod({ aktif: true, mingguLolosBerturut: 7 }, false)).toEqual({
      sesudah: { aktif: false, mingguLolosBerturut: 0 },
      dicabutOtomatis: true,
      diaktifkan: false,
    });
  });

  it("setelah cabut manual (0) akun bisa lolos lagi lewat 3 minggu baru (K-53 DEFAULT)", () => {
    let s = cabutCodManual(LAYAK);
    for (let i = 0; i < 3; i++) s = evaluasiMingguCod(s, true).sesudah;
    expect(codLayak(s)).toBe(true);
  });
});

describe("T-034 nilai KPI COD", () => {
  it("bawaan = usulan keputusan §2 (final §14 '2') dan sah", () => {
    expect(AMBANG_KPI_COD_KEPUTUSAN).toEqual({
      minPesananSelesai: 2,
      minSuksesBp: 9500,
      maksPenolakan: 0,
      maksBatalSetelahKirim: 0,
    });
    expect(galatAmbangKpiCod(AMBANG_KPI_COD_KEPUTUSAN)).toEqual([]);
  });

  it("isian tidak valid disebut per nama", () => {
    expect(
      galatAmbangKpiCod({
        minPesananSelesai: -1,
        minSuksesBp: 10_001,
        maksPenolakan: 0.5,
        maksBatalSetelahKirim: 1_001,
      }),
    ).toEqual(["minPesananSelesai", "minSuksesBp", "maksPenolakan", "maksBatalSetelahKirim"]);
  });

  it("basis poin ↔ numeric(5,2) tanpa float", () => {
    expect(persenDariBp(9500)).toBe("95.00");
    expect(persenDariBp(9555)).toBe("95.55");
    expect(persenDariBp(5)).toBe("0.05");
    expect(persenDariBp(10_000)).toBe("100.00");
    expect(() => persenDariBp(10_001)).toThrow(GalatCod);
    expect(bpDariPersen("95.00")).toBe(9500);
    expect(bpDariPersen("95.5")).toBe(9550);
    expect(bpDariPersen("100")).toBe(10_000);
    expect(bpDariPersen("100.01")).toBeNull();
    expect(bpDariPersen("abc")).toBeNull();
  });
});

describe("K-53 blokir COD (T-072)", () => {
  it("blokir: COD aktif / hitungan berjalan ikut dicabut ke 0; akun netral tanpa cabut", () => {
    expect(ubahBlokirCod({ aktif: true, mingguLolosBerturut: 5 }, false, true)).toEqual({
      sesudah: { aktif: false, mingguLolosBerturut: 0 },
      ikutCabut: true,
    });
    expect(ubahBlokirCod({ aktif: false, mingguLolosBerturut: 2 }, false, true).ikutCabut).toBe(
      true,
    );
    expect(ubahBlokirCod(null, false, true)).toEqual({
      sesudah: { aktif: false, mingguLolosBerturut: 0 },
      ikutCabut: false,
    });
  });
  it("lepas blokir tidak memberi COD (status tetap); blokir yang sama → BLOKIR_SAMA", () => {
    expect(ubahBlokirCod({ aktif: false, mingguLolosBerturut: 0 }, true, false)).toEqual({
      sesudah: { aktif: false, mingguLolosBerturut: 0 },
      ikutCabut: false,
    });
    expect(() => ubahBlokirCod(null, true, true)).toThrow(GalatCod);
    expect(() => ubahBlokirCod(null, false, false)).toThrow(/tidak sedang diblokir/);
  });
  it("evaluasi: diblokir → lolos ditahan; minggu berakhir sebelum lepas blokir → ditahan; gagal tidak ditahan", () => {
    const t = new Date("2030-01-14T00:00:00Z");
    expect(tahanLolosKarenaBlokir({ blokirCod: true, blokirDiubahPada: t }, t, true)).toBe(true);
    expect(tahanLolosKarenaBlokir({ blokirCod: true, blokirDiubahPada: t }, t, false)).toBe(false);
    const lepas = new Date(t.getTime() + 1);
    expect(tahanLolosKarenaBlokir({ blokirCod: false, blokirDiubahPada: lepas }, t, true)).toBe(
      true,
    );
    expect(
      tahanLolosKarenaBlokir(
        { blokirCod: false, blokirDiubahPada: new Date(t.getTime() - 1) },
        t,
        true,
      ),
    ).toBe(false);
    expect(tahanLolosKarenaBlokir({ blokirCod: false, blokirDiubahPada: null }, t, true)).toBe(
      false,
    );
  });
});
