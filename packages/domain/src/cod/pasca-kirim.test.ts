// Unit T-063: aturan jadwal ulang COD (IND-04, CD-09), retur paket (IND-05), slot batal berisi pesanan individu
// (IND-08), selisih tunai (AC-02). Tanpa angka bisnis.
import { describe, expect, it } from "vitest";
import {
  aksiBatalSlotIndividu,
  cekJadwalUlangCod,
  cekReturPaket,
  cekSelisihTunai,
  GalatPascaKirim,
  nominalRefundSlotBatalIndividu,
  sumberStokRetur,
  validasiJenisSelisih,
  type MasukanJadwalUlang,
} from "./pasca-kirim.js";

const SEKARANG = new Date("2030-01-01T00:00:00Z");
const jam = (h: number) => new Date(SEKARANG.getTime() + h * 3_600_000);

const dasar: MasukanJadwalUlang = {
  metodeBayar: "COD",
  statusInvoice: "DITERBITKAN",
  dibatalkan: false,
  paket: { status: "DIKIRIM", caraKirim: "ANTAR_RUMAH", antarGagal: false },
  jumlahGagalAntar: 1,
  jumlahJadwalUlang: 0,
  slotAsal: { id: "a", zonaId: "z", status: "DITUTUP", mulaiPada: jam(-2) },
  slotTujuan: { id: "b", zonaId: "z", status: "DIBUKA", mulaiPada: jam(24) },
  sekarang: SEKARANG,
};

describe("IND-04 cekJadwalUlangCod", () => {
  it("boleh: COD terbuka, paket antar rumah DIKIRIM/DIKEMAS, ada gagal antar belum dijadwal, slot sah", () => {
    expect(cekJadwalUlangCod(dasar)).toBeNull();
    expect(
      cekJadwalUlangCod({
        ...dasar,
        paket: { status: "DIKEMAS", caraKirim: "ANTAR_RUMAH", antarGagal: false },
      }),
    ).toBeNull();
    expect(
      cekJadwalUlangCod({ ...dasar, slotTujuan: { ...dasar.slotTujuan, status: "DITUTUP" } }),
    ).toBeNull();
  });

  it("menolak per syarat, urutan kode stabil", () => {
    expect(cekJadwalUlangCod({ ...dasar, metodeBayar: "XENDIT" })).toBe("BUKAN_COD");
    expect(cekJadwalUlangCod({ ...dasar, statusInvoice: "LUNAS" })).toBe("TIDAK_TERBUKA");
    expect(cekJadwalUlangCod({ ...dasar, dibatalkan: true })).toBe("TIDAK_TERBUKA");
    expect(cekJadwalUlangCod({ ...dasar, paket: null })).toBe("TANPA_PAKET");
    for (const paket of [
      { status: "SIAP_DIAMBIL", caraKirim: "ANTAR_RUMAH", antarGagal: true },
      { status: "DITERIMA", caraKirim: "ANTAR_RUMAH", antarGagal: false },
      { status: "KEMBALI", caraKirim: "ANTAR_RUMAH", antarGagal: false },
      { status: "DIKEMAS", caraKirim: "DROP_POINT", antarGagal: false },
    ]) {
      expect(cekJadwalUlangCod({ ...dasar, paket })).toBe("PAKET_TIDAK_BISA_DIJADWAL_ULANG");
    }
    // CD-09: tanpa gagal antar yang belum dijadwalkan ulang → tidak ada jadwal ulang.
    expect(cekJadwalUlangCod({ ...dasar, jumlahGagalAntar: 0 })).toBe("BELUM_ADA_GAGAL_ANTAR");
    expect(cekJadwalUlangCod({ ...dasar, jumlahGagalAntar: 2, jumlahJadwalUlang: 2 })).toBe(
      "BELUM_ADA_GAGAL_ANTAR",
    );
    expect(cekJadwalUlangCod({ ...dasar, slotTujuan: { ...dasar.slotAsal } })).toBe(
      "SLOT_TUJUAN_SAMA",
    );
    expect(cekJadwalUlangCod({ ...dasar, slotTujuan: { ...dasar.slotTujuan, zonaId: "y" } })).toBe(
      "SLOT_TUJUAN_BEDA_ZONA",
    );
    expect(
      cekJadwalUlangCod({ ...dasar, slotTujuan: { ...dasar.slotTujuan, status: "DIBATALKAN" } }),
    ).toBe("SLOT_TUJUAN_TIDAK_BERLAKU");
    expect(
      cekJadwalUlangCod({ ...dasar, slotTujuan: { ...dasar.slotTujuan, mulaiPada: SEKARANG } }),
    ).toBe("SLOT_TUJUAN_SUDAH_LEWAT");
    expect(
      cekJadwalUlangCod({
        ...dasar,
        slotAsal: { ...dasar.slotAsal, mulaiPada: jam(48) },
        slotTujuan: { ...dasar.slotTujuan, mulaiPada: jam(24) },
      }),
    ).toBe("SLOT_TUJUAN_TIDAK_SESUDAH");
  });
});

describe("IND-05 retur", () => {
  it("sumber stok: local → LOKAL, lainnya → GUDANG (gagal tertutup)", () => {
    expect(sumberStokRetur("local")).toBe("LOKAL");
    expect(sumberStokRetur("gudang")).toBe("GUDANG");
    expect(sumberStokRetur("")).toBe("GUDANG");
  });

  it("hanya pesanan individu DIBATALKAN dengan paket DIKEMAS/DIKIRIM", () => {
    const ok = { jenisPesanan: "INDIVIDU", statusInvoice: "DIBATALKAN", statusPaket: "DIKIRIM" };
    expect(cekReturPaket(ok)).toBeNull();
    expect(cekReturPaket({ ...ok, statusPaket: "DIKEMAS" })).toBeNull();
    expect(cekReturPaket({ ...ok, jenisPesanan: "GRUP" })).toBe("BUKAN_PESANAN_INDIVIDU");
    expect(cekReturPaket({ ...ok, statusInvoice: "DITERBITKAN" })).toBe("PESANAN_BELUM_BATAL");
    expect(cekReturPaket({ ...ok, statusPaket: null })).toBe("TANPA_PAKET");
    expect(cekReturPaket({ ...ok, statusPaket: "KEMBALI" })).toBe("PAKET_TIDAK_BISA_DIRETUR");
    expect(cekReturPaket({ ...ok, statusPaket: "DITERIMA" })).toBe("PAKET_TIDAK_BISA_DIRETUR");
  });
});

describe("IND-08 aksiBatalSlotIndividu", () => {
  const m = {
    metodeBayar: "COD",
    statusInvoice: "DITERBITKAN",
    dibatalkan: false,
    adaPaket: false,
    adaKonfirmasiAtauSelisihHidup: false,
    adaPembayaranTinjauan: false,
  };
  it("COD / Xendit terbit → BATALKAN; Xendit LUNAS → REFUND; final / sudah batal → LEWATI", () => {
    expect(aksiBatalSlotIndividu(m)).toEqual({ jenis: "BATALKAN" });
    expect(aksiBatalSlotIndividu({ ...m, metodeBayar: "XENDIT" })).toEqual({ jenis: "BATALKAN" });
    expect(aksiBatalSlotIndividu({ ...m, metodeBayar: "XENDIT", statusInvoice: "LUNAS" })).toEqual({
      jenis: "REFUND",
    });
    for (const s of ["KEDALUWARSA", "DIBATALKAN", "DIGANTI"]) {
      expect(aksiBatalSlotIndividu({ ...m, statusInvoice: s })).toEqual({ jenis: "LEWATI" });
    }
    expect(aksiBatalSlotIndividu({ ...m, dibatalkan: true, adaPaket: true })).toEqual({
      jenis: "LEWATI",
    });
  });
  it("halangan: paket ada, catatan tunai hidup, pembayaran ditinjau, COD lunas tanpa paket", () => {
    expect(aksiBatalSlotIndividu({ ...m, adaPaket: true })).toEqual({
      jenis: "HALANGAN",
      kode: "ADA_PESANAN_INDIVIDU_DIPROSES",
    });
    expect(aksiBatalSlotIndividu({ ...m, adaKonfirmasiAtauSelisihHidup: true })).toEqual({
      jenis: "HALANGAN",
      kode: "ADA_KONFIRMASI_TUNAI",
    });
    expect(
      aksiBatalSlotIndividu({ ...m, metodeBayar: "XENDIT", adaPembayaranTinjauan: true }),
    ).toEqual({ jenis: "HALANGAN", kode: "ADA_TINJAUAN_PEMBAYARAN" });
    expect(aksiBatalSlotIndividu({ ...m, statusInvoice: "LUNAS" })).toEqual({
      jenis: "HALANGAN",
      kode: "COD_LUNAS_TANPA_PAKET",
    });
  });
  it("nominal refund = total − yang sudah kembali, tidak negatif", () => {
    expect(nominalRefundSlotBatalIndividu(25_000, 0)).toBe(25_000);
    expect(nominalRefundSlotBatalIndividu(25_000, 5_000)).toBe(20_000);
    expect(nominalRefundSlotBatalIndividu(25_000, 25_000)).toBe(0);
    expect(() => nominalRefundSlotBatalIndividu(25_000, -1)).toThrow(RangeError);
    expect(() => nominalRefundSlotBatalIndividu(0.5, 0)).toThrow(RangeError);
  });
});

describe("AC-02 selisih tunai", () => {
  it("hanya 0 ≤ diterima < sisa; mengembalikan selisih", () => {
    expect(cekSelisihTunai(0, 30_000)).toBe(30_000);
    expect(cekSelisihTunai(25_000, 30_000)).toBe(5_000);
    for (const [d, s] of [
      [30_000, 30_000],
      [30_001, 30_000],
      [-1, 30_000],
      [1.5, 30_000],
      [0, 0],
    ] as const) {
      expect(() => cekSelisihTunai(d, s)).toThrow(GalatPascaKirim);
    }
  });
  it("jenis hanya PIUTANG / KERUGIAN", () => {
    expect(validasiJenisSelisih("PIUTANG")).toBe("PIUTANG");
    expect(validasiJenisSelisih("KERUGIAN")).toBe("KERUGIAN");
    expect(() => validasiJenisSelisih("LAIN")).toThrow(GalatPascaKirim);
  });
});
