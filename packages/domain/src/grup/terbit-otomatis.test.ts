// T-069 J-04: aturan murni terbit otomatis (K-39, CO-01, GR-02, N-06, N-07, O-08, CK-12).
import { describe, expect, it } from "vitest";
import {
  akanDikeluarkan,
  batasTerbit,
  bolehAlihkanKeDropPoint,
  bolehUlangTerbitOtomatis,
  cekBelumLewatBatasTerbit,
  kelasGalatTerbitOtomatis,
  mulaiPeringatan,
  pilihDropPointPengalihan,
  rencanaPeringatan,
  rencanaPersiapan,
  sudahLewatBatasTerbit,
  terlindungCk12,
  type AnggotaTerbitOtomatis,
} from "./terbit-otomatis.js";
import { GalatGrup } from "./tipe.js";

const T = (iso: string) => new Date(`2026-12-28T${iso}:00.000Z`);
const CUTOFF = T("10:00");
const BATAS = T("09:00"); // TTL 60 (data uji)

let n = 0;
function a(p: Partial<AnggotaTerbitOtomatis> = {}): AnggotaTerbitOtomatis {
  n++;
  return {
    pesertaId: `p${String(n).padStart(2, "0")}`,
    akunId: `a${String(n).padStart(2, "0")}`,
    peran: "ANGGOTA",
    bergabungPada: new Date(T("07:00").getTime() + n * 1000),
    akunAktif: true,
    berbarang: true,
    siap: true,
    siapDicabut: null,
    pilihanSaatGagal: "BELUM_MEMILIH",
    diperingatkan: false,
    ...p,
  };
}

describe("batas & penjaga waktu", () => {
  it("batas = cut-off − TTL; peringatan 5 menit sebelum batas (K-39)", () => {
    expect(batasTerbit(CUTOFF, 60)).toEqual(BATAS);
    expect(mulaiPeringatan(BATAS)).toEqual(T("08:55"));
  });

  it("isi grup dibekukan tepat di batas; TTL kosong → tidak dibekukan", () => {
    expect(sudahLewatBatasTerbit(CUTOFF, 60, new Date(BATAS.getTime() - 1))).toBe(false);
    expect(sudahLewatBatasTerbit(CUTOFF, 60, BATAS)).toBe(true);
    expect(sudahLewatBatasTerbit(CUTOFF, null, T("09:59"))).toBe(false);
    expect(() => {
      cekBelumLewatBatasTerbit(CUTOFF, 60, BATAS);
    }).toThrow(GalatGrup);
    try {
      cekBelumLewatBatasTerbit(CUTOFF, 60, BATAS);
    } catch (e) {
      expect((e as GalatGrup).kode).toBe("MELEWATI_BATAS_CHECKOUT");
    }
  });
});

describe("CK-12 perlindungan Siap", () => {
  const dicabut = (olehAkunId: string | null, pada = T("08:50"), penyebab = "KERANJANG") => ({
    pada,
    penyebab,
    olehAkunId,
  });

  it("dicabut orang lain → dilindungi; N kosong = tanpa batas waktu (gagal tertutup)", () => {
    const x = a({ siap: false, siapDicabut: dicabut("lain", T("01:00")) });
    expect(terlindungCk12(x, BATAS, null)).toBe(true);
    expect(akanDikeluarkan(x, BATAS, null)).toBe(false);
  });

  it("dicabut sendiri (SENDIRI / pelaku = pemilik) → tidak dilindungi", () => {
    const x = a({ siap: false });
    expect(
      terlindungCk12({ ...x, siapDicabut: dicabut(null, T("08:50"), "SENDIRI") }, BATAS, null),
    ).toBe(false);
    expect(terlindungCk12({ ...x, siapDicabut: dicabut(x.akunId) }, BATAS, null)).toBe(false);
  });

  it("admin/sistem (pelaku null) → dilindungi", () => {
    expect(
      terlindungCk12(
        a({ siap: false, siapDicabut: dicabut(null, T("08:50"), "ADMIN") }),
        BATAS,
        null,
      ),
    ).toBe(true);
  });

  it("N terisi: hanya pencabutan dalam N menit terakhir sebelum batas", () => {
    const baru = a({ siap: false, siapDicabut: dicabut("lain", T("08:51")) });
    const lama = a({ siap: false, siapDicabut: dicabut("lain", T("08:49")) });
    expect(terlindungCk12(baru, BATAS, 10)).toBe(true);
    expect(terlindungCk12(lama, BATAS, 10)).toBe(false);
    expect(akanDikeluarkan(lama, BATAS, 10)).toBe(true);
  });

  it("belum pernah Siap / sudah Siap lagi → tidak ada perlindungan", () => {
    expect(terlindungCk12(a({ siap: false }), BATAS, null)).toBe(false);
    expect(terlindungCk12(a({ siap: true, siapDicabut: dicabut("lain") }), BATAS, null)).toBe(
      false,
    );
  });

  it("tanpa barang / akun beku tidak dikeluarkan", () => {
    expect(akanDikeluarkan(a({ siap: false, berbarang: false }), BATAS, null)).toBe(false);
    expect(akanDikeluarkan(a({ siap: false, akunAktif: false }), BATAS, null)).toBe(false);
  });
});

describe("rencanaPeringatan (batas − 5 mnt)", () => {
  it("syarat diperkirakan gagal → tanpa WA-06c (anggota diberi pilihan K-11, bukan disuruh Siap)", () => {
    const r = rencanaPeringatan({
      anggota: [a(), a({ siap: false })],
      batas: BATAS,
      minAkun: 3,
      menitPerlindungan: null,
      pilihanGagalSudahDibuka: true,
    });
    expect(r.peringatkan).toEqual([]);
  });

  it("K-11 (grup < minimum, Siap mustahil): tidak ada yang dikeluarkan BELUM_SIAP; semua non-LANJUT berbarang → BATAL K-11", () => {
    const host = a({ peran: "HOST", pilihanSaatGagal: "LANJUT_SATUAN", siap: false });
    const belum = a({ siap: false });
    const siapTapiBatal = a();
    const tanpaBarang = a({ siap: false, berbarang: false });
    const r = rencanaPersiapan({
      minAkun: 3,
      batas: BATAS,
      menitPerlindungan: null,
      pilihanGagalDibuka: true,
      anggota: [host, belum, siapTapiBatal, tanpaBarang],
      hostAkunId: host.akunId,
    });
    expect(r.hasil.jenis).toBe("TERBIT_SATUAN");
    expect(r.dikeluarkan).toEqual([]);
    expect(r.batalK11).toEqual([belum.pesertaId, siapTapiBatal.pesertaId].sort());
    expect(r.hostBaru).toBeNull();
  });

  it("K-11 default (grup < minimum): tidak ada yang dikeluarkan BELUM_SIAP walau tak seorang pun Siap → BATAL", () => {
    const host = a({ peran: "HOST", siap: false });
    const r = rencanaPersiapan({
      minAkun: 3,
      batas: BATAS,
      menitPerlindungan: null,
      pilihanGagalDibuka: true,
      anggota: [host, a({ siap: false }), a({ siap: false })],
      hostAkunId: host.akunId,
    });
    expect(r.hasil).toEqual({ jenis: "BATAL", alasan: "SYARAT_GRUP_TIDAK_TERPENUHI" });
    expect(r.dikeluarkan).toEqual([]);
    expect(r.batalK11).toEqual([]);
  });

  it("WA-06c hanya untuk yang akan dikeluarkan dan belum diperingatkan", () => {
    const x = a({ siap: false });
    const sudah = a({ siap: false, diperingatkan: true });
    const lindung = a({
      siap: false,
      siapDicabut: { pada: T("08:00"), penyebab: "GABUNG", olehAkunId: "z" },
    });
    const r = rencanaPeringatan({
      anggota: [a(), a(), a(), x, sudah, lindung],
      batas: BATAS,
      minAkun: 3,
      menitPerlindungan: null,
      pilihanGagalSudahDibuka: false,
    });
    expect(r.peringatkan).toEqual([x.pesertaId]);
    expect(r.bukaPilihanGagal).toBe(false);
  });

  it("CO-01: akun siap bayar < minimum → buka pilihan K-11 ke semua anggota berbarang AKTIF (sekali)", () => {
    const siap = a();
    const belum = a({ siap: false });
    const tanpa = a({ berbarang: false });
    const beku = a({ akunAktif: false });
    const m = {
      anggota: [siap, belum, tanpa, beku],
      batas: BATAS,
      minAkun: 3,
      menitPerlindungan: null,
    };
    const r = rencanaPeringatan({ ...m, pilihanGagalSudahDibuka: false });
    expect(r.bukaPilihanGagal).toBe(true);
    expect(r.penerimaPilihanGagal).toEqual([siap.pesertaId, belum.pesertaId]);
    expect(rencanaPeringatan({ ...m, pilihanGagalSudahDibuka: true }).bukaPilihanGagal).toBe(false);
  });
});

describe("rencanaPersiapan (di batas)", () => {
  const dasar = { minAkun: 3, batas: BATAS, menitPerlindungan: null, pilihanGagalDibuka: false };

  it("K-39: anggota belum Siap dikeluarkan; syarat tetap terpenuhi → TERBIT (GR-02)", () => {
    const host = a({ peran: "HOST" });
    const x = a({ siap: false });
    const r = rencanaPersiapan({
      ...dasar,
      anggota: [host, a(), a(), x],
      hostAkunId: host.akunId,
    });
    expect(r.dikeluarkan).toEqual([x.pesertaId]);
    expect(r.hasil).toEqual({ jenis: "TERBIT" });
    expect(r.hostBaru).toBeNull();
    expect(r.akunSiapBayar).toBe(3);
  });

  it("N-06: host berbarang belum Siap dikeluarkan; host pindah ke anggota paling awal (K-33)", () => {
    const host = a({ peran: "HOST", siap: false });
    const awal = a();
    const r = rencanaPersiapan({
      ...dasar,
      anggota: [host, awal, a(), a()],
      hostAkunId: host.akunId,
    });
    expect(r.dikeluarkan).toEqual([host.pesertaId]);
    expect(r.hostBaru).toEqual({ pesertaId: awal.pesertaId, akunId: awal.akunId });
    expect(r.hasil.jenis).toBe("TERBIT");
  });

  it("host tanpa barang tidak dikeluarkan dan tetap host", () => {
    const host = a({ peran: "HOST", siap: false, berbarang: false });
    const r = rencanaPersiapan({
      ...dasar,
      anggota: [host, a(), a(), a()],
      hostAkunId: host.akunId,
    });
    expect(r.dikeluarkan).toEqual([]);
    expect(r.hostBaru).toBeNull();
  });

  it("CK-12: anggota dilindungi tidak dikeluarkan dan ikut dihitung siap bayar", () => {
    const host = a({ peran: "HOST" });
    const lindung = a({
      siap: false,
      siapDicabut: { pada: T("08:59"), penyebab: "KERANJANG", olehAkunId: host.akunId },
    });
    const r = rencanaPersiapan({
      ...dasar,
      anggota: [host, a(), lindung],
      hostAkunId: host.akunId,
    });
    expect(r.dikeluarkan).toEqual([]);
    expect(r.hasil.jenis).toBe("TERBIT");
  });

  it("K-11 default: syarat tidak terpenuhi & pilihan belum pernah ditawarkan → BATAL", () => {
    const host = a({ peran: "HOST" });
    const r = rencanaPersiapan({
      ...dasar,
      anggota: [host, a({ pilihanSaatGagal: "LANJUT_SATUAN" }), a({ siap: false })],
      hostAkunId: host.akunId,
    });
    expect(r.hasil).toEqual({ jenis: "BATAL", alasan: "SYARAT_GRUP_TIDAK_TERPENUHI" });
    expect(r.batalK11).toEqual([]);
    expect(r.dikeluarkan).toEqual([]);
  });

  it("K-11: pilihan dibuka tanpa yang memilih lanjut → BATAL", () => {
    const host = a({ peran: "HOST", pilihanSaatGagal: "BATAL_KE_SALDO" });
    const r = rencanaPersiapan({
      ...dasar,
      pilihanGagalDibuka: true,
      anggota: [host, a()],
      hostAkunId: host.akunId,
    });
    expect(r.hasil.jenis).toBe("BATAL");
  });

  it("K-11 lanjut harga satuan: yang tidak memilih lanjut BATAL; host pindah ke anggota LANJUT", () => {
    const host = a({ peran: "HOST" });
    const lanjut = a({ pilihanSaatGagal: "LANJUT_SATUAN" });
    const batal = a({ pilihanSaatGagal: "BATAL_KE_SALDO" });
    const belum = a({ siap: false, pilihanSaatGagal: "LANJUT_SATUAN" });
    const r = rencanaPersiapan({
      ...dasar,
      minAkun: 4,
      pilihanGagalDibuka: true,
      anggota: [host, lanjut, batal, belum],
      hostAkunId: host.akunId,
    });
    expect(r.hasil).toEqual({ jenis: "TERBIT_SATUAN" });
    // Memilih lanjut = persetujuan harga satuan: anggota LANJUT yang belum Siap tidak dikeluarkan.
    expect(r.dikeluarkan).toEqual([]);
    expect(r.batalK11).toEqual([host.pesertaId, batal.pesertaId].sort());
    expect(r.hostBaru).toEqual({ pesertaId: lanjut.pesertaId, akunId: lanjut.akunId });
    expect(r.dikeluarkan).not.toContain(belum.pesertaId);
  });

  it("host anggota LANJUT tetap host pada grup lanjut harga satuan", () => {
    const host = a({ peran: "HOST", pilihanSaatGagal: "LANJUT_SATUAN" });
    const r = rencanaPersiapan({
      ...dasar,
      pilihanGagalDibuka: true,
      anggota: [host, a({ pilihanSaatGagal: "BATAL_KE_SALDO" })],
      hostAkunId: host.akunId,
    });
    expect(r.hasil.jenis).toBe("TERBIT_SATUAN");
    expect(r.hostBaru).toBeNull();
    expect(r.batalK11).toHaveLength(1);
  });
});

describe("N-07 retry & galat", () => {
  it("kelas galat", () => {
    expect(kelasGalatTerbitOtomatis("GRUP_TUTUP")).toBe("TUTUP");
    expect(kelasGalatTerbitOtomatis("TAGIHAN_SUDAH_TERBIT")).toBe("TUTUP");
    expect(kelasGalatTerbitOtomatis("MELEWATI_BATAS_TERBIT")).toBe("TUTUP");
    expect(kelasGalatTerbitOtomatis("STOK_SEDANG_DICEK")).toBe("SEMENTARA");
    expect(kelasGalatTerbitOtomatis("KATALOG_TIDAK_TERSEDIA")).toBe("SEMENTARA");
    expect(kelasGalatTerbitOtomatis("CHECKOUT_BERUBAH")).toBe("SEMENTARA");
    expect(kelasGalatTerbitOtomatis("DB_SEMENTARA")).toBe("SEMENTARA");
    expect(kelasGalatTerbitOtomatis("SLOT_PENUH")).toBe("FINAL");
    expect(kelasGalatTerbitOtomatis("STOK_KURANG")).toBe("FINAL");
    expect(kelasGalatTerbitOtomatis("GALAT_LAIN")).toBe("FINAL");
  });

  it("O-08: hanya tarif / ongkir minimum tidak tersedia yang dialihkan ke drop point", () => {
    for (const k of [
      "ONGKIR_TIDAK_TERSEDIA",
      "ONGKIR_MINIMUM_KOSONG",
      "ARMADA_KOSONG",
      "TARIF_TIDAK_VALID",
    ]) {
      expect(bolehAlihkanKeDropPoint(k)).toBe(true);
    }
    for (const k of [
      "ALAMAT_BUTUH_TITIK",
      "ZONA_BERBEDA",
      "BERAT_BELUM_DIISI",
      "ZONA_BELUM_DIATUR",
      "TUJUAN_TIDAK_VALID",
      "JARAK_TIDAK_TERSEDIA",
      "ARMADA_TIDAK_CUKUP",
      undefined,
    ]) {
      expect(bolehAlihkanKeDropPoint(k)).toBe(false);
    }
  });

  it("maks 3 percobaan, dalam jendela detik, sebelum cut-off", () => {
    const m = { mulai: BATAS, maksDetik: 60, cutOffPada: CUTOFF };
    expect(bolehUlangTerbitOtomatis({ ...m, percobaan: 1, sekarang: T("09:00") })).toBe(true);
    expect(bolehUlangTerbitOtomatis({ ...m, percobaan: 3, sekarang: T("09:00") })).toBe(false);
    expect(
      bolehUlangTerbitOtomatis({
        ...m,
        percobaan: 1,
        sekarang: new Date(BATAS.getTime() + 60_000),
      }),
    ).toBe(false);
    expect(
      bolehUlangTerbitOtomatis({
        ...m,
        percobaan: 1,
        sekarang: T("09:00"),
        cutOffPada: T("09:00"),
      }),
    ).toBe(false);
  });
});

describe("O-08 drop point pengalihan", () => {
  const dp = (id: string, kode: string) => ({ id, kode });
  it("paling banyak dipakai peserta (aktif); seri → kode terkecil", () => {
    const aktif = [dp("1", "dp-c"), dp("2", "dp-a"), dp("3", "dp-b")];
    expect(
      pilihDropPointPengalihan([dp("1", "dp-c"), dp("1", "dp-c"), dp("3", "dp-b")], aktif),
    ).toEqual(dp("1", "dp-c"));
    expect(pilihDropPointPengalihan([dp("1", "dp-c"), dp("3", "dp-b")], aktif)).toEqual(
      dp("3", "dp-b"),
    );
  });
  it("tidak ada peserta drop point → drop point aktif zona kode terkecil; tanpa drop point → null", () => {
    expect(pilihDropPointPengalihan([dp("9", "dp-z")], [dp("1", "dp-c"), dp("2", "dp-a")])).toEqual(
      dp("2", "dp-a"),
    );
    expect(pilihDropPointPengalihan([], [])).toBeNull();
  });
});
