// T-042: minggu WIB (K-52 c DEFAULT), label ISO, pemilihan versi KPI (CD-02 DEFAULT), hitung KPI (§2 / §14 "2").
import { describe, expect, it } from "vitest";
import { AMBANG_KPI_COD_KEPUTUSAN, evaluasiMingguCod, type NilaiAmbangKpiCod } from "./aturan.js";
import {
  hitungKpiCod,
  jendelaMingguWib,
  jumlahkanMentahKpiCod,
  kunciJobKpiCod,
  kunciWaStatusCod,
  labelMingguIso,
  MENTAH_KPI_COD_KOSONG,
  mingguEvaluasiBawaan,
  mingguMulaiDari,
  mingguMulaiDariLabel,
  mingguMulaiSah,
  mingguSudahTutup,
  waktuPemilihanAmbangKpiCod,
  type MentahKpiCod,
} from "./kpi.js";

const m = (o: Partial<MentahKpiCod>): MentahKpiCod => ({ ...MENTAH_KPI_COD_KOSONG, ...o });
const A = AMBANG_KPI_COD_KEPUTUSAN;

describe("minggu WIB (K-52 c DEFAULT: Senin 00.00 – Minggu 23.59 WIB)", () => {
  it("Senin dari tanggal apa pun; hanya Senin yang sah", () => {
    expect(mingguMulaiDari("2026-12-21")).toBe("2026-12-21"); // Senin
    expect(mingguMulaiDari("2026-12-27")).toBe("2026-12-21"); // Minggu
    expect(mingguMulaiDari("2027-01-01")).toBe("2026-12-28"); // lintas tahun
    expect(mingguMulaiSah("2026-12-21")).toBe(true);
    expect(mingguMulaiSah("2026-12-22")).toBe(false);
    expect(mingguMulaiSah("2026-02-30")).toBe(false);
    expect(mingguMulaiSah(20261221)).toBe(false);
  });

  it("jendela = [Senin 00.00 WIB, Senin berikutnya 00.00 WIB) = Minggu 17.00 UTC", () => {
    const j = jendelaMingguWib("2026-12-14");
    expect(j.mulai.toISOString()).toBe("2026-12-13T17:00:00.000Z");
    expect(j.akhir.toISOString()).toBe("2026-12-20T17:00:00.000Z");
    expect(() => jendelaMingguWib("2026-12-15")).toThrow(RangeError);
  });

  it("minggu bawaan job = minggu lalu; Senin 02.17 WIB = Minggu 19.17 UTC", () => {
    // Senin 21 Des 2026 02.17 WIB.
    expect(mingguEvaluasiBawaan(new Date("2026-12-20T19:17:00Z"))).toBe("2026-12-14");
    // Minggu 20 Des 23.59 WIB masih minggu 14 Des → minggu lalu = 7 Des.
    expect(mingguEvaluasiBawaan(new Date("2026-12-20T16:59:00Z"))).toBe("2026-12-07");
  });

  it("minggu tutup hanya setelah Senin berikutnya 00.00 WIB", () => {
    expect(mingguSudahTutup("2026-12-14", new Date("2026-12-20T16:59:59Z"))).toBe(false);
    expect(mingguSudahTutup("2026-12-14", new Date("2026-12-20T17:00:00Z"))).toBe(true);
  });

  it("label ISO YYYY-Www (termasuk minggu 53 & awal tahun) dan kebalikannya", () => {
    expect(labelMingguIso("2026-12-21")).toBe("2026-W52");
    expect(labelMingguIso("2026-12-28")).toBe("2026-W53");
    expect(labelMingguIso("2027-01-04")).toBe("2027-W01");
    expect(labelMingguIso("2024-12-30")).toBe("2025-W01");
    for (const s of ["2026-12-21", "2026-12-28", "2027-01-04", "2024-12-30", "2030-01-07"]) {
      expect(mingguMulaiDariLabel(labelMingguIso(s))).toBe(s);
    }
    expect(mingguMulaiDariLabel("2027-W53")).toBeNull(); // 2027 hanya 52 minggu
    expect(mingguMulaiDariLabel("2026-W00")).toBeNull();
    expect(mingguMulaiDariLabel("kpi")).toBeNull();
    expect(kunciJobKpiCod("2026-12-21")).toBe("kpi-cod:2026-W52");
    expect(kunciWaStatusCod("a1", "2026-12-21")).toBe("wa:cod_status:akun:a1:a1:2026-W52");
  });
});

describe("CD-02 DEFAULT: versi KPI = versi berlaku di AWAL minggu yang dievaluasi", () => {
  it("acuan = Senin 00.00 WIB minggu itu (versi yang disimpan di tengah minggu → minggu berikutnya)", () => {
    expect(waktuPemilihanAmbangKpiCod("2026-12-14").toISOString()).toBe("2026-12-13T17:00:00.000Z");
  });
});

describe("hitungKpiCod (nilai dari versi ambang, bukan konstanta)", () => {
  it("lolos: 2 selesai, 100%, 0 penolakan, 0 batal setelah kirim (nilai keputusan §2)", () => {
    const h = hitungKpiCod(m({ selesai: 2 }), A);
    expect(h).toEqual({
      pesananSelesai: 2,
      pesananTotal: 2,
      penolakan: 0,
      batalSetelahKirim: 0,
      suksesBp: 10_000,
      suksesPersen: "100.00",
      lolos: true,
      alasanGagal: [],
    });
  });

  it("tingkat sukses dihitung bilangan bulat tepat di ambang (19/20 = 95,00% lolos; 18/19 gagal)", () => {
    expect(hitungKpiCod(m({ selesai: 19, gagalLain: 1 }), A)).toMatchObject({
      lolos: true,
      suksesPersen: "95.00",
    });
    const h = hitungKpiCod(m({ selesai: 18, gagalLain: 1 }), A);
    expect(h).toMatchObject({
      lolos: false,
      suksesBp: 9_473,
      suksesPersen: "94.73",
      alasanGagal: ["TINGKAT_SUKSES_KURANG"],
    });
  });

  it("penolakan & batal setelah kirim masuk penyebut dan punya syarat sendiri; alasan berurutan", () => {
    const h = hitungKpiCod(m({ selesai: 1, penolakan: 1, batalSetelahKirim: 1 }), A);
    expect(h.pesananTotal).toBe(3);
    expect(h.alasanGagal).toEqual([
      "PENOLAKAN_MELEBIHI",
      "BATAL_SETELAH_KIRIM_MELEBIHI",
      "TINGKAT_SUKSES_KURANG",
      "PESANAN_SELESAI_KURANG",
    ]);
  });

  it("tanpa pesanan dihitung → sukses tak terdefinisi → gagal (kecuali ambang sukses 0%)", () => {
    const h = hitungKpiCod(MENTAH_KPI_COD_KOSONG, A);
    expect(h).toMatchObject({ pesananTotal: 0, suksesBp: null, suksesPersen: null, lolos: false });
    // Alasan utama tanpa pesanan = pesanan selesai kurang (bukan tingkat sukses).
    expect(h.alasanGagal).toEqual(["PESANAN_SELESAI_KURANG", "TINGKAT_SUKSES_KURANG"]);
    const longgar: NilaiAmbangKpiCod = { ...A, minPesananSelesai: 0, minSuksesBp: 0 };
    expect(hitungKpiCod(MENTAH_KPI_COD_KOSONG, longgar).lolos).toBe(true);
  });

  it("versi lain (admin) mengubah hasil tanpa mengubah kode", () => {
    const ketat: NilaiAmbangKpiCod = { ...A, minPesananSelesai: 5 };
    expect(hitungKpiCod(m({ selesai: 3 }), A).lolos).toBe(true);
    expect(hitungKpiCod(m({ selesai: 3 }), ketat).alasanGagal).toEqual(["PESANAN_SELESAI_KURANG"]);
    const toleran: NilaiAmbangKpiCod = { ...A, maksPenolakan: 1, minSuksesBp: 5_000 };
    expect(hitungKpiCod(m({ selesai: 2, penolakan: 1 }), toleran).lolos).toBe(true);
  });

  it("hitungan tidak sah ditolak; penjumlahan sumber", () => {
    expect(() => hitungKpiCod(m({ selesai: -1 }), A)).toThrow(RangeError);
    expect(() => hitungKpiCod(m({ selesai: 1.5 }), A)).toThrow(RangeError);
    expect(
      jumlahkanMentahKpiCod(m({ selesai: 1, gagalLain: 2 }), m({ selesai: 3, penolakan: 1 })),
    ).toEqual({ selesai: 4, gagalLain: 2, penolakan: 1, batalSetelahKirim: 0 });
  });
});

describe("rangkaian minggu (TC-COD-01..03 dengan KPI nyata)", () => {
  it("lolos, lolos, lolos → aktif; lalu gagal → dicabut + 0; lolos lagi → 1", () => {
    const ok = hitungKpiCod(m({ selesai: 2 }), A).lolos;
    const gagal = hitungKpiCod(m({ selesai: 2, penolakan: 1 }), A).lolos;
    let s = evaluasiMingguCod(null, ok);
    s = evaluasiMingguCod(s.sesudah, ok);
    s = evaluasiMingguCod(s.sesudah, ok);
    expect(s).toMatchObject({ sesudah: { aktif: true, mingguLolosBerturut: 3 }, diaktifkan: true });
    s = evaluasiMingguCod(s.sesudah, gagal);
    expect(s).toMatchObject({
      sesudah: { aktif: false, mingguLolosBerturut: 0 },
      dicabutOtomatis: true,
    });
    s = evaluasiMingguCod(s.sesudah, ok);
    expect(s.sesudah).toEqual({ aktif: false, mingguLolosBerturut: 1 });
  });
});
