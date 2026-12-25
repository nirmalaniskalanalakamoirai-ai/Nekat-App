// Tes logika murni panel penyelesaian pesanan COD (T-052b).
import { describe, expect, it } from "vitest";
import { GalatAdmin } from "./api";
import {
  gagalAntarMembatalkan,
  garisWaktuCod,
  keadaanBaris,
  nomorBuktiDariIsian,
  perluAdminKedua,
  perluMuatUlang,
  pesanHasilCod,
  pesanKeadaanCod,
  POLA_NOMOR_BUKTI_COD,
  rupiahDariIsian,
  saringPesananCod,
  type DetailPesananCodWeb,
  type IzinCod,
  type KonfirmasiTunaiWeb,
  type PesananCodWeb,
  type ResponsDetailCod,
} from "./cod-pesanan";

const KONF: KonfirmasiTunaiWeb = {
  id: "k1",
  jumlahRp: 150_000,
  nomorBukti: "NOTA-001",
  status: "MENUNGGU_PERSETUJUAN",
  perluPersetujuan: true,
  dicatatOlehNama: "Ani",
  dicatatPada: "2030-01-02T03:00:00.000Z",
  dicatatOlehSaya: false,
  diputusOlehNama: null,
  diputusPada: null,
};

const PESANAN: PesananCodWeb = {
  invoiceId: "i1",
  nomor: "INV-2030-0001",
  status: "DITERBITKAN",
  totalRp: 160_000,
  saldoDipakaiRp: 10_000,
  sisaBayarRp: 150_000,
  diterbitkanPada: "2030-01-01T00:00:00.000Z",
  slot: { tanggal: "2030-01-02", mulai: "09:00", selesai: "12:00" },
  jumlahGagalAntar: 0,
  versi: "3",
  konfirmasiMenunggu: null,
};

const DETAIL: DetailPesananCodWeb = {
  ...PESANAN,
  konfirmasi: [],
  kejadian: [],
  ambangFourEyesRp: null,
  maksJadwalUlang: null,
};

const SEMUA_IZIN: IzinCod = { catatTunai: true, setujuiTunai: true, catatAntar: true };

function respons(d: Partial<DetailPesananCodWeb>, boleh: Partial<ResponsDetailCod> = {}) {
  return {
    pesanan: { ...DETAIL, ...d },
    bolehCatatTunai: false,
    bolehPutuskanTunai: false,
    bolehCatatAntar: false,
    ...boleh,
  } satisfies ResponsDetailCod;
}

describe("penyaring daftar pesanan COD", () => {
  const daftar: PesananCodWeb[] = [
    PESANAN,
    { ...PESANAN, invoiceId: "i2", nomor: "INV-2030-0002", konfirmasiMenunggu: KONF },
    { ...PESANAN, invoiceId: "i3", nomor: "INV-2030-0003", jumlahGagalAntar: 2 },
  ];
  const id = (x: PesananCodWeb[]) => x.map((p) => p.invoiceId);

  it("saringan keadaan", () => {
    expect(id(saringPesananCod(daftar, "SEMUA"))).toEqual(["i1", "i2", "i3"]);
    expect(id(saringPesananCod(daftar, "MENUNGGU_PERSETUJUAN"))).toEqual(["i2"]);
    expect(id(saringPesananCod(daftar, "BELUM_DICATAT"))).toEqual(["i1", "i3"]);
    expect(id(saringPesananCod(daftar, "PERNAH_GAGAL"))).toEqual(["i3"]);
  });

  it("cari potongan nomor tanpa beda huruf, digabung dengan saringan", () => {
    expect(id(saringPesananCod(daftar, "SEMUA", " inv-2030-0002 "))).toEqual(["i2"]);
    expect(id(saringPesananCod(daftar, "BELUM_DICATAT", "0002"))).toEqual([]);
    expect(id(saringPesananCod(daftar, "SEMUA", "XYZ"))).toEqual([]);
  });

  it("ringkasan keadaan baris", () => {
    expect(keadaanBaris(PESANAN)).toBe("Tunai belum dicatat");
    expect(keadaanBaris({ ...PESANAN, jumlahGagalAntar: 2 })).toContain("Gagal antar 2×");
    expect(keadaanBaris({ ...PESANAN, konfirmasiMenunggu: KONF })).toBe(
      "Menunggu persetujuan admin kedua",
    );
    expect(
      keadaanBaris({ ...PESANAN, konfirmasiMenunggu: { ...KONF, dicatatOlehSaya: true } }),
    ).toContain("kamu yang mencatat");
  });
});

describe("garis waktu detail", () => {
  it("gabung kejadian antar + konfirmasi + keputusan, urut waktu", () => {
    const b = garisWaktuCod({
      kejadian: [
        {
          percobaanKe: 1,
          jenis: "GAGAL_ANTAR",
          alasan: "Rumah kosong",
          membatalkan: false,
          adminNama: "Budi",
          dibuatPada: "2030-01-02T01:00:00.000Z",
        },
      ],
      konfirmasi: [
        {
          ...KONF,
          id: "k0",
          status: "DITOLAK",
          dicatatPada: "2030-01-02T02:00:00.000Z",
          diputusOlehNama: "Citra",
          diputusPada: "2030-01-02T02:30:00.000Z",
        },
        KONF,
      ],
    });
    expect(b.map((x) => x.kunci)).toEqual(["antar-1", "tunai-k0", "putus-k0", "tunai-k1"]);
    expect(b[0]?.judul).toBe("Gagal antar (percobaan ke-1)");
    expect(b[2]).toMatchObject({
      judul: "Konfirmasi tunai ditolak",
      oleh: "Citra",
      nada: "bahaya",
    });
    expect(b[3]).toMatchObject({ nada: "menunggu", oleh: "Ani" });
    expect(b[3]?.rincian).toContain("butuh persetujuan admin kedua");
  });

  it("penolakan yang membatalkan ditandai", () => {
    const [b] = garisWaktuCod({
      konfirmasi: [],
      kejadian: [
        {
          percobaanKe: 1,
          jenis: "DITOLAK",
          alasan: "Pembeli menolak",
          membatalkan: true,
          adminNama: null,
          dibuatPada: "2030-01-02T01:00:00.000Z",
        },
      ],
    });
    expect(b).toMatchObject({ nada: "bahaya", oleh: "admin" });
    expect(b?.rincian).toContain("pesanan dibatalkan");
  });
});

describe("aturan tampilan (salinan domain, server tetap memutus)", () => {
  it("K-60: ambang kosong = semua butuh admin kedua; di atas ambang saja", () => {
    expect(perluAdminKedua(1, null)).toBe(true);
    expect(perluAdminKedua(100_000, 100_000)).toBe(false);
    expect(perluAdminKedua(100_001, 100_000)).toBe(true);
  });

  it("§10.3: gagal antar membatalkan hanya bila melebihi maks; maks kosong tidak pernah", () => {
    expect(gagalAntarMembatalkan(5, null)).toBe(false);
    expect(gagalAntarMembatalkan(1, 2)).toBe(false);
    expect(gagalAntarMembatalkan(2, 2)).toBe(true);
    expect(gagalAntarMembatalkan(0, 0)).toBe(true);
  });
});

describe("pesan keadaan detail", () => {
  it("pesanan tertutup: tidak ada tindakan", () => {
    const [p] = pesanKeadaanCod(respons({ status: "LUNAS" }), SEMUA_IZIN);
    expect(p).toContain("sudah lunas");
  });

  it("pencatat tidak bisa menyetujui catatannya sendiri", () => {
    const r = respons({ konfirmasiMenunggu: { ...KONF, dicatatOlehSaya: true } });
    expect(pesanKeadaanCod(r, SEMUA_IZIN)[0]).toContain("harus diambil admin lain");
  });

  it("menunggu: tanpa izin menyetujui vs boleh memutus", () => {
    const r = respons({ konfirmasiMenunggu: KONF });
    expect(pesanKeadaanCod(r, { ...SEMUA_IZIN, setujuiTunai: false })[0]).toContain(
      "tidak punya izin menyetujui",
    );
    const boleh = respons({ konfirmasiMenunggu: KONF }, { bolehPutuskanTunai: true });
    expect(pesanKeadaanCod(boleh, SEMUA_IZIN)[0]).toContain("Menunggu persetujuanmu");
    expect(pesanKeadaanCod(boleh, SEMUA_IZIN)[0]).toContain("Ani");
  });

  it("terbuka tanpa konfirmasi: sebut izin yang tidak dimiliki", () => {
    expect(pesanKeadaanCod(respons({}), SEMUA_IZIN)).toEqual([]);
    expect(
      pesanKeadaanCod(respons({}), { catatTunai: false, setujuiTunai: false, catatAntar: false }),
    ).toHaveLength(2);
  });
});

describe("hasil tindakan & kunci optimistik", () => {
  it("pesan hasil dari balasan server", () => {
    expect(
      pesanHasilCod({
        statusInvoice: "DITERBITKAN",
        versi: "4",
        statusKonfirmasi: "MENUNGGU_PERSETUJUAN",
      }),
    ).toContain("Menunggu persetujuan admin kedua");
    expect(
      pesanHasilCod({ statusInvoice: "LUNAS", versi: "4", statusKonfirmasi: "DISETUJUI" }),
    ).toBe("Pesanan lunas.");
    expect(
      pesanHasilCod({ statusInvoice: "DITERBITKAN", versi: "4", statusKonfirmasi: "DITOLAK" }),
    ).toContain("ditolak");
    expect(pesanHasilCod({ statusInvoice: "DIBATALKAN", versi: "4", saldoBalikRp: 10_000 })).toBe(
      "Pesanan dibatalkan. Saldo Rp10.000 dikembalikan ke pembeli.",
    );
    expect(pesanHasilCod({ statusInvoice: "DIBATALKAN", versi: "4", saldoBalikRp: 0 })).toBe(
      "Pesanan dibatalkan.",
    );
    expect(pesanHasilCod({ statusInvoice: "DITERBITKAN", versi: "4" })).toContain(
      "dijadwalkan ulang",
    );
  });

  it("409 / 404 → muat ulang; galat lain tidak", () => {
    expect(perluMuatUlang(new GalatAdmin(409, "KONFLIK", "x"))).toBe(true);
    expect(perluMuatUlang(new GalatAdmin(404, "TIDAK_ADA", "x"))).toBe(true);
    expect(perluMuatUlang(new GalatAdmin(403, "TOTP_TIDAK_VALID", "x"))).toBe(false);
    expect(perluMuatUlang(new GalatAdmin(422, "DITOLAK", "x"))).toBe(false);
    expect(perluMuatUlang(new Error("x"))).toBe(false);
  });
});

describe("isian form", () => {
  it("pola nomor bukti sama persis dengan POLA_NOMOR_BUKTI_COD domain", () => {
    expect(POLA_NOMOR_BUKTI_COD.source).toBe("^[A-Za-z0-9/._-]{3,64}$");
    expect(nomorBuktiDariIsian(" NOTA/01.a_b-2 ")).toBe("NOTA/01.a_b-2");
    for (const x of ["", "ab", "a b c", "x".repeat(65), "NOTA#1", "<b>"]) {
      expect(nomorBuktiDariIsian(x)).toBeNull();
    }
  });

  it("rupiah dari isian", () => {
    expect(rupiahDariIsian("150000")).toBe(150_000);
    expect(rupiahDariIsian("150.000")).toBe(150_000);
    expect(rupiahDariIsian("Rp 1.250.000")).toBe(1_250_000);
    expect(rupiahDariIsian("rp150.000,00")).toBe(150_000);
    for (const x of ["", "0", "-5", "150,5", "15.00", "1.5", "abc", "9".repeat(20)]) {
      expect(rupiahDariIsian(x)).toBeNull();
    }
  });
});

describe("T-063 jadwal ulang, retur, selisih tunai", () => {
  const PASCA = {
    jumlahJadwalUlang: 1,
    dibatalkanPada: null,
    paket: {
      id: "p1",
      status: "DIKEMAS",
      caraKirim: "ANTAR_RUMAH",
      antarGagal: false,
      kembaliPada: null,
    },
    jadwalUlang: [
      {
        ke: 1,
        slotAsal: {
          id: "s1",
          tanggal: "2030-01-02",
          mulai: "09:00",
          selesai: "12:00",
          status: "DITUTUP",
        },
        slotTujuan: {
          id: "s2",
          tanggal: "2030-01-03",
          mulai: "09:00",
          selesai: "12:00",
          status: "DIBUKA",
        },
        adminNama: "Budi",
        alasan: "tidak di rumah",
        dibuatPada: "2030-01-02T06:00:00.000Z",
      },
    ],
    retur: null,
    selisih: [
      {
        id: "x1",
        sisaBayarRp: 150_000,
        jumlahDiterimaRp: 140_000,
        selisihRp: 10_000,
        jenis: "PIUTANG",
        nomorBukti: "NOTA-9",
        status: "MENUNGGU_PERSETUJUAN",
        dicatatOlehNama: "Ani",
        dicatatOlehSaya: false,
        dicatatPada: "2030-01-03T06:00:00.000Z",
        diputusOlehNama: null,
        diputusPada: null,
      },
    ],
    selisihMenunggu: null,
    sumberStokRetur: "LOKAL" as const,
  };

  it("garis waktu memuat jadwal ulang & selisih tunai, urut waktu", () => {
    const b = garisWaktuCod({ konfirmasi: [], kejadian: [], pascaKirim: PASCA });
    expect(b.map((x) => x.judul)).toEqual(["Dijadwalkan ulang (ke-1)", "Selisih tunai dicatat"]);
    expect(b[0]?.rincian).toContain("2030-01-02 · 09:00–12:00 → 2030-01-03 · 09:00–12:00");
    expect(b[1]?.rincian).toContain("selisih Rp10.000");
    expect(b[1]?.nada).toBe("menunggu");
  });

  it("pesan keadaan: selisih menunggu (pencatat / owner / tanpa izin) dan pesanan batal perlu retur", () => {
    const [pertama] = PASCA.selisih;
    if (!pertama) throw new Error("fixture");
    const s = { ...pertama, dicatatOlehSaya: true };
    expect(
      pesanKeadaanCod(respons({ pascaKirim: { ...PASCA, selisihMenunggu: s } }), SEMUA_IZIN)[0],
    ).toMatch(/owner lain/);
    expect(
      pesanKeadaanCod(
        respons(
          { pascaKirim: { ...PASCA, selisihMenunggu: { ...s, dicatatOlehSaya: false } } },
          { bolehPutuskanSelisih: true },
        ),
        SEMUA_IZIN,
      )[0],
    ).toMatch(/keputusanmu/);
    expect(
      pesanKeadaanCod(respons({ status: "DIBATALKAN" }, { bolehRetur: true }), SEMUA_IZIN)[0],
    ).toMatch(/Catat barang kembali/);
  });

  it("pesan hasil tindakan T-063", () => {
    expect(
      pesanHasilCod({
        statusInvoice: "DITERBITKAN",
        versi: "4",
        statusSelisih: "MENUNGGU_PERSETUJUAN",
      }),
    ).toMatch(/persetujuan owner/);
    expect(
      pesanHasilCod({
        statusInvoice: "DIBATALKAN",
        versi: "4",
        statusPaket: "KEMBALI",
        stokDikembalikan: true,
      }),
    ).toMatch(/stok sudah dikembalikan/);
    expect(
      pesanHasilCod({
        statusInvoice: "DIBATALKAN",
        versi: "4",
        statusPaket: "KEMBALI",
        stokDikembalikan: false,
      }),
    ).toMatch(/hitung ulang stok/);
    expect(
      pesanHasilCod({ statusInvoice: "DITERBITKAN", versi: "4", statusPaket: "DIKEMAS" }),
    ).toMatch(/dijadwalkan ulang/);
  });
});
