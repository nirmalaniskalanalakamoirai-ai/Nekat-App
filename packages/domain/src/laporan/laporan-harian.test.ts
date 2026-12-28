// Unit laporan harian T-041: tanggal WIB (batas tengah malam, properti acak), penyusun KPI (integer/BigInt,
// rasio null bila penyebut 0, tanggal tanpa data), ringkasan WA tanpa nominal (N-11), CSV aman (CWE-1236).
// SEMUA ANGKA FIKTIF.
import { describe, expect, it } from "vitest";
import {
  csvLaporanHarian,
  formatTanggalLaporan,
  geserTanggalWib,
  jendelaHariWib,
  kunciWaLaporanHarian,
  parameterWaLaporanHarian,
  periksaVersiLaporan,
  rasioBp,
  susunLaporanHarian,
  tanggalLaporanBawaan,
  tanggalWibDari,
  tanggalWibSah,
  type MentahLaporanHarian,
} from "./laporan-harian.js";

const KOSONG: MentahLaporanHarian = {
  grupDibuka: 0,
  grupDitutup: [],
  pesertaGrupTercapai: 0,
  tagihanLunas: 0,
  pesananLunas: 0,
  pembeliUnik: 0,
  pesananSelesai: 0,
  repeat: { pembeli: 0, pembeliBerulang: 0 },
  uangTagihanLunas: {
    totalRp: 0n,
    saldoDipakaiRp: 0n,
    ongkirRp: 0n,
    subsidiOngkirRp: 0n,
    biayaAdminRp: 0n,
  },
  kreditSaldo: [],
  tinjauanTerbuka: [],
  grupDitahanTerbuka: 0,
  outboxGagal: [],
  rekonsiliasi: { selesai: true, dicek: 0, beda: 0, galat: 0 },
  penerimaWa: 1,
};

const ISI: MentahLaporanHarian = {
  ...KOSONG,
  grupDibuka: 9,
  grupDitutup: [
    { status: "SELESAI", alasan: null, jumlah: 1 },
    { status: "HARGA_TERKUNCI", alasan: null, jumlah: 3 },
    { status: "DIPROSES", alasan: null, jumlah: 2 },
    { status: "LANJUT_SATUAN", alasan: null, jumlah: 1 },
    { status: "DITAHAN", alasan: "PAGAR_MODAL", jumlah: 1 },
    { status: "BATAL", alasan: "KURANG_AKUN_LUNAS", jumlah: 2 },
    { status: "GAGAL", alasan: null, jumlah: 1 },
    { status: "BATAL", alasan: "kode kecil; =1+1", jumlah: 1 },
    { status: "TAGIHAN_TERBIT", alasan: null, jumlah: 1 },
  ],
  pesertaGrupTercapai: 21,
  tagihanLunas: 15,
  pesananLunas: 18,
  pembeliUnik: 17,
  pesananSelesai: 12,
  repeat: { pembeli: 3, pembeliBerulang: 1 },
  uangTagihanLunas: {
    // Melewati 2^53 untuk memastikan jalur BigInt (fiktif).
    totalRp: 9_007_199_254_740_993n,
    saldoDipakaiRp: 12_345n,
    ongkirRp: 40_000n,
    subsidiOngkirRp: 10_000n,
    biayaAdminRp: 6_000n,
  },
  kreditSaldo: [
    { jenis: "SELISIH_HARGA", jumlah: 4, totalRp: 2_000n },
    { jenis: "REFUND", jumlah: 2, totalRp: 150_000n },
  ],
  tinjauanTerbuka: [
    { jenis: "GRUP_DITAHAN", jumlah: 1 },
    { jenis: "PICKING_GAGAL", jumlah: 2 },
  ],
  grupDitahanTerbuka: 1,
  outboxGagal: [{ jenis: "WA", jumlah: 3 }],
};

describe("tanggal WIB", () => {
  it("validasi kalender: tahun kabisat, tanggal mustahil, format", () => {
    expect(tanggalWibSah("2028-02-29")).toBe(true);
    expect(tanggalWibSah("2027-02-29")).toBe(false);
    expect(tanggalWibSah("2026-13-01")).toBe(false);
    expect(tanggalWibSah("2026-1-01")).toBe(false);
    expect(tanggalWibSah("2026-12-20T00:00")).toBe(false);
    expect(tanggalWibSah(20261220)).toBe(false);
    expect(() => jendelaHariWib("2026-02-30")).toThrow(RangeError);
  });

  it("batas tengah malam WIB = 17.00 UTC hari sebelumnya", () => {
    expect(tanggalWibDari(new Date("2026-12-19T16:59:59.999Z"))).toBe("2026-12-19");
    expect(tanggalWibDari(new Date("2026-12-19T17:00:00.000Z"))).toBe("2026-12-20");
    const j = jendelaHariWib("2026-12-20");
    expect(j.mulai.toISOString()).toBe("2026-12-19T17:00:00.000Z");
    expect(j.akhir.toISOString()).toBe("2026-12-20T17:00:00.000Z");
  });

  it("tanggal laporan bawaan = kemarin WIB (06.07 WIB = 23.07 UTC hari sebelumnya, TC-NJ-24)", () => {
    // 20 Des 06.07 WIB → laporan 19 Des.
    expect(tanggalLaporanBawaan(new Date("2026-12-19T23:07:00Z"))).toBe("2026-12-19");
    // 19 Des 23.59 WIB → laporan 18 Des (belum lewat tengah malam WIB).
    expect(tanggalLaporanBawaan(new Date("2026-12-19T16:59:00Z"))).toBe("2026-12-18");
    // Lintas tahun & bulan.
    expect(tanggalLaporanBawaan(new Date("2026-12-31T17:30:00Z"))).toBe("2026-12-31");
    expect(tanggalLaporanBawaan(new Date("2027-01-01T16:00:00Z"))).toBe("2026-12-31");
    expect(geserTanggalWib("2028-03-01", -1)).toBe("2028-02-29");
  });

  it("properti: untuk instan acak, instan ada di jendela tanggal WIB-nya; jendela 24 jam & bersambung", () => {
    let benih = 41;
    const acak = () => {
      benih = (benih * 1_103_515_245 + 12_345) % 2_147_483_648;
      return benih / 2_147_483_648;
    };
    const awal = Date.parse("2026-01-01T00:00:00Z");
    const rentang = 4 * 365 * 86_400_000;
    for (let i = 0; i < 2_000; i++) {
      const t = new Date(awal + Math.floor(acak() * rentang));
      const tgl = tanggalWibDari(t);
      const j = jendelaHariWib(tgl);
      expect(t.getTime()).toBeGreaterThanOrEqual(j.mulai.getTime());
      expect(t.getTime()).toBeLessThan(j.akhir.getTime());
      expect(j.akhir.getTime() - j.mulai.getTime()).toBe(86_400_000);
      expect(jendelaHariWib(geserTanggalWib(tgl, 1)).mulai.getTime()).toBe(j.akhir.getTime());
      expect(tanggalLaporanBawaan(t)).toBe(geserTanggalWib(tgl, -1));
    }
  });

  it("format WA-30 & kunci outbox", () => {
    expect(formatTanggalLaporan("2026-12-19")).toBe("19 Des 2026");
    expect(formatTanggalLaporan("2027-01-01")).toBe("1 Jan 2027");
    expect(kunciWaLaporanHarian("2026-12-19", "abc")).toBe(
      "wa:admin_laporan_harian:laporan:20261219:abc",
    );
  });
});

describe("rasio basis poin (BigInt)", () => {
  it("dibulatkan ke bawah, null bila penyebut 0, tidak melebihi 10.000", () => {
    expect(rasioBp(0, 0)).toBeNull();
    expect(rasioBp(1, 3)).toBe(3333);
    expect(rasioBp(2, 3)).toBe(6666);
    expect(rasioBp(7, 7)).toBe(10_000);
    expect(rasioBp(0, 5)).toBe(0);
    expect(rasioBp(Number.MAX_SAFE_INTEGER - 1, Number.MAX_SAFE_INTEGER)).toBe(9_999);
    expect(() => rasioBp(4, 3)).toThrow(RangeError);
    expect(() => rasioBp(-1, 3)).toThrow(RangeError);
    expect(() => rasioBp(1.5, 3)).toThrow(RangeError);
  });
});

describe("susunLaporanHarian", () => {
  it("tanggal tanpa data: semua 0, rasio null (bukan 0%), biaya kirim & cek saldo BELUM_TERSEDIA", () => {
    const { hitungan: h, nominal: n } = susunLaporanHarian("2026-12-19", KOSONG);
    expect(h.grup).toMatchObject({ dibuka: 0, ditutup: 0, tercapai: 0, tingkatTercapaiBp: null });
    expect(h.repeat).toMatchObject({
      pembeli: 0,
      repeatRateBp: null,
      dari: "2026-11-20",
      sampai: "2026-12-19",
      jendelaHari: 30,
    });
    expect(h.biayaKirimPerOrder.status).toBe("BELUM_TERSEDIA");
    expect(h.operasional.cekSaldo.status).toBe("BELUM_TERSEDIA");
    expect(h.wa).toEqual({ grupTutup: 0, pesanan: 0, butirPerluTindakan: 0, penerima: 1 });
    expect(n.tagihanLunas.totalRp).toBe("0");
    expect(n.kreditSaldoRp).toEqual({});
  });

  it("T-052c pesanan individu: field opsional, definisi grup & WA-30 tidak berubah, angka tidak sah ditolak", () => {
    const tanpa = susunLaporanHarian("2026-12-19", KOSONG).hitungan;
    expect(tanpa.pesanan.individu).toBeUndefined();
    expect(tanpa.operasional.codLewatSlot).toBeUndefined();
    const { hitungan: h } = susunLaporanHarian("2026-12-19", {
      ...ISI,
      individu: { lunas: 4, codTerbit: 2, selesai: 3, codLewatSlot: 1 },
    });
    expect(h.pesanan).toMatchObject({
      pesananLunas: 18,
      individu: { lunas: 4, codTerbit: 2, selesai: 3 },
    });
    expect(h.operasional.codLewatSlot).toBe(1);
    expect(h.wa.pesanan).toBe(18);
    expect(h.biayaKirimPerOrder.status).toBe("BELUM_TERSEDIA");
    expect(() =>
      susunLaporanHarian("2026-12-19", {
        ...ISI,
        individu: { lunas: -1, codTerbit: 0, selesai: 0, codLewatSlot: 0 },
      }),
    ).toThrow();
  });

  it("kohort grup tutup per status, tingkat tercapai, alasan batal (kode tak sah → TANPA_ALASAN)", () => {
    const { hitungan: h } = susunLaporanHarian("2026-12-19", ISI);
    expect(h.grup).toEqual({
      dibuka: 9,
      ditutup: 13,
      tercapai: 6,
      lanjutSatuan: 1,
      ditahan: 1,
      batal: 4,
      belumDievaluasi: 1,
      batalPerAlasan: { KURANG_AKUN_LUNAS: 2, TANPA_ALASAN: 2 },
      tingkatTercapaiBp: 4615, // 6/13
      pesertaGrupTercapai: 21,
    });
    expect(h.repeat.repeatRateBp).toBe(3333);
    expect(h.kreditSaldo).toEqual({ REFUND: 2, SELISIH_HARGA: 4 });
    expect(h.operasional.tinjauanTerbukaTotal).toBe(3);
    // Butir = tinjauan 3 + outbox gagal 3 + rekonsiliasi SELESAI 0.
    expect(h.wa).toEqual({ grupTutup: 13, pesanan: 18, butirPerluTindakan: 6, penerima: 1 });
  });

  it("nominal BigInt tanpa kehilangan presisi; hitungan TIDAK memuat Rupiah apa pun", () => {
    const { hitungan, nominal } = susunLaporanHarian("2026-12-19", ISI);
    expect(nominal.tagihanLunas.totalRp).toBe("9007199254740993");
    expect(nominal.kreditSaldoRp).toEqual({ REFUND: "150000", SELISIH_HARGA: "2000" });
    const teks = JSON.stringify(hitungan);
    for (const v of ["9007199254740993", "150000", "12345", "40000", "10000", "6000", "2000"]) {
      expect(teks).not.toContain(v);
    }
    expect(teks).not.toMatch(/Rp"/);
  });

  it("rekonsiliasi belum selesai / tidak ada → +1 butir perlu tindakan (TC-NJ-33)", () => {
    const belum = susunLaporanHarian("2026-12-19", {
      ...KOSONG,
      rekonsiliasi: { selesai: false, dicek: 5, beda: 1, galat: 2 },
    }).hitungan;
    expect(belum.operasional.rekonsiliasi).toEqual({
      status: "BELUM_SELESAI",
      dicek: 5,
      beda: 1,
      galat: 2,
    });
    expect(belum.wa.butirPerluTindakan).toBe(1);
    const tidakAda = susunLaporanHarian("2026-12-19", { ...KOSONG, rekonsiliasi: null }).hitungan;
    expect(tidakAda.operasional.rekonsiliasi.status).toBe("TIDAK_ADA");
    expect(tidakAda.wa.butirPerluTindakan).toBe(1);
  });

  it("deterministik terhadap urutan baris; agregat tidak masuk akal ditolak", () => {
    const balik = {
      ...ISI,
      grupDitutup: [...ISI.grupDitutup].reverse(),
      kreditSaldo: [...ISI.kreditSaldo].reverse(),
      tinjauanTerbuka: [...ISI.tinjauanTerbuka].reverse(),
    };
    expect(JSON.stringify(susunLaporanHarian("2026-12-19", balik).hitungan)).toBe(
      JSON.stringify(susunLaporanHarian("2026-12-19", ISI).hitungan),
    );
    expect(() =>
      susunLaporanHarian("2026-12-19", {
        ...KOSONG,
        repeat: { pembeli: 1, pembeliBerulang: 2 },
      }),
    ).toThrow(RangeError);
    expect(() => susunLaporanHarian("2026-12-19", { ...KOSONG, grupDibuka: -1 })).toThrow(
      RangeError,
    );
    expect(() =>
      susunLaporanHarian("2026-12-19", {
        ...KOSONG,
        grupDitutup: [{ status: "ANEH", alasan: null, jumlah: 1 }],
      }),
    ).toThrow(RangeError);
    expect(() =>
      susunLaporanHarian("2026-12-19", { ...KOSONG, pesananLunas: 1, pembeliUnik: 2 }),
    ).toThrow(RangeError);
    expect(() => susunLaporanHarian("2026-02-30", KOSONG)).toThrow(RangeError);
  });

  it("parameter WA-30 hanya tanggal + 3 hitungan (N-11)", () => {
    const p = parameterWaLaporanHarian(susunLaporanHarian("2026-12-19", ISI).hitungan);
    expect(p).toEqual({ tanggal: "2026-12-19", grupTutup: 13, pesanan: 18, butir: 6 });
    expect(Object.keys(p).some((k) => /rp|nominal|total/i.test(k))).toBe(false);
  });

  it("periksaVersiLaporan", () => {
    expect(() => {
      periksaVersiLaporan({ versi: 1 });
    }).not.toThrow();
    expect(() => {
      periksaVersiLaporan({ versi: 2 });
    }).not.toThrow();
    expect(() => {
      periksaVersiLaporan({ versi: 3 });
    }).toThrow();
    expect(() => {
      periksaVersiLaporan(null);
    }).toThrow();
  });

  it("T-070 LH-03: laporan baru versi 2; tanpa data biaya kirim → BELUM_TERSEDIA", () => {
    const l = susunLaporanHarian("2026-12-19", KOSONG);
    expect(l.hitungan.versi).toBe(2);
    expect(l.nominal.versi).toBe(2);
    expect(l.hitungan.biayaKirimPerOrder.status).toBe("BELUM_TERSEDIA");
  });

  it("T-070 LH-03: biaya kirim per order = ⌊Σ kuotasi ÷ pesanan lunas⌋ (BigInt); hitungan tanpa Rupiah", () => {
    const l = susunLaporanHarian("2026-12-19", {
      ...KOSONG,
      biayaKirim: {
        biayaKirimRp: 9_007_199_254_740_993n,
        pesananLunas: 4,
        grupTercapai: 2,
        grupTanpaKuotasi: 1,
        penanggungan: [
          { jenis: "GRATIS_ONGKIR", jumlah: 2, totalRp: 300n },
          { jenis: "ALOKASI_PARSIAL", jumlah: 1, totalRp: 50n },
        ],
      },
    });
    expect(l.hitungan.biayaKirimPerOrder).toEqual({
      status: "TERSEDIA",
      pesananLunas: 4,
      grupTercapai: 2,
      grupTanpaKuotasi: 1,
      penanggungan: { ALOKASI_PARSIAL: 1, GRATIS_ONGKIR: 2 },
    });
    expect(JSON.stringify(l.hitungan)).not.toContain("9007199254740993");
    expect(l.nominal.biayaKirimPerOrder).toEqual({
      status: "TERSEDIA",
      biayaKirimRp: "9007199254740993",
      perOrderRp: "2251799813685248",
      penanggunganOngkirRp: { ALOKASI_PARSIAL: "50", GRATIS_ONGKIR: "300" },
      penanggunganTotalRp: "350",
    });
    // Pembagi 0 → null (bukan Rp0 palsu).
    const nol = susunLaporanHarian("2026-12-19", {
      ...KOSONG,
      biayaKirim: {
        biayaKirimRp: 0n,
        pesananLunas: 0,
        grupTercapai: 0,
        grupTanpaKuotasi: 0,
        penanggungan: [],
      },
    });
    expect(nol.nominal.biayaKirimPerOrder).toMatchObject({ status: "TERSEDIA", perOrderRp: null });
    expect(() =>
      susunLaporanHarian("2026-12-19", {
        ...KOSONG,
        biayaKirim: {
          biayaKirimRp: 0n,
          pesananLunas: 0,
          grupTercapai: 0,
          grupTanpaKuotasi: 1,
          penanggungan: [],
        },
      }),
    ).toThrow(RangeError);
  });
});

describe("csvLaporanHarian", () => {
  const l = susunLaporanHarian("2026-12-19", ISI);

  it("tanpa nominal: tidak ada kolom/angka Rupiah; rasio dalam bp; CRLF", () => {
    const csv = csvLaporanHarian([{ hitungan: l.hitungan }], false);
    const [kepala, baris] = csv.split("\r\n");
    expect(kepala).not.toMatch(/_rp/);
    expect(baris?.startsWith("2026-12-19,9,13,6,1,1,4,1,4615,21,15,18,17,12,3,1,3333,6,3,1,3,")).toBe(
      true,
    );
    expect(csv).not.toContain("9007199254740993");
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("dengan nominal: kolom Rupiah ditambah; tanpa data nominal → galat (tidak diam-diam kosong)", () => {
    const csv = csvLaporanHarian([l], true);
    expect(csv.split("\r\n")[0]).toContain("nilai_tagihan_lunas_rp");
    expect(csv).toContain("9007199254740993");
    expect(csv).toContain(",152000,,,\r\n");
    expect(() => csvLaporanHarian([{ hitungan: l.hitungan }], true)).toThrow();
  });

  it("snapshot v1 tersimpan (JSON, BELUM_TERSEDIA tanpa field v2) dibaca CSV v2: kolom biaya kirim kosong", () => {
    // Bentuk persis yang ditulis T-041 (v1) ke kolom jsonb: versi 1, biayaKirimPerOrder hanya status + alasan.
    const v1 = JSON.parse(
      JSON.stringify({
        hitungan: {
          ...l.hitungan,
          versi: 1,
          biayaKirimPerOrder: { status: "BELUM_TERSEDIA", alasan: "belum dicatat" },
        },
        nominal: {
          ...l.nominal,
          versi: 1,
          biayaKirimPerOrder: { status: "BELUM_TERSEDIA", alasan: "belum dicatat" },
        },
      }),
    ) as typeof l;
    expect(() => {
      periksaVersiLaporan(v1.hitungan);
      periksaVersiLaporan(v1.nominal);
    }).not.toThrow();
    const tanpa = csvLaporanHarian([{ hitungan: v1.hitungan }], false);
    expect(tanpa).toBe(csvLaporanHarian([{ hitungan: l.hitungan }], false));
    const dengan = csvLaporanHarian([v1], true);
    const [kepala, baris] = dengan.split("\r\n");
    expect(kepala?.split(",").slice(-3)).toEqual([
      "biaya_kirim_rp",
      "biaya_kirim_per_order_rp",
      "penanggungan_ongkir_rp",
    ]);
    expect(baris?.endsWith(",152000,,,")).toBe(true);
    expect(baris?.split(",")).toHaveLength(kepala?.split(",").length ?? -1);
  });

  it("rasio kosong untuk penyebut 0 (sel kosong, bukan 0)", () => {
    const k = susunLaporanHarian("2026-12-18", KOSONG);
    const baris = csvLaporanHarian([k], false).split("\r\n")[1] ?? "";
    expect(baris.split(",")[8]).toBe("");
    expect(baris.split(",")[16]).toBe("");
  });
});
