// Uji unit aturan Lingkaran Belanja (T-075a; docs/spec/T-074-lingkaran-belanja.md §15.1). Tanpa angka bisnis:
// batas di tes = angka uji.
import { describe, expect, it } from "vitest";
import {
  acakUrutan,
  bacaBatasLingkaran,
  batasSimpanSetuju,
  cekBatasAnggota,
  cekBatasPerAkun,
  cekGerbangKebijakan,
  fiturLingkaranAktif,
  keputusanWaUndangan,
  layakDitawari,
  namaLingkaranTampil,
  pilihPewaris,
  PRASYARAT_WA_MARKETING_SK05,
  sanitasiNamaLingkaran,
  urutKandidatPewaris,
  versiKebijakanMin,
} from "./aturan.js";
import { GalatLingkaran, type KodeGalatLingkaran } from "./tipe.js";

const kodeGalat = (f: () => unknown): KodeGalatLingkaran | null => {
  try {
    f();
    return null;
  } catch (e) {
    if (e instanceof GalatLingkaran) return e.kode;
    throw e;
  }
};

describe("LB-U-01 sanitasi nama lingkaran", () => {
  it("trim, baris baru/tab jadi satu spasi", () => {
    expect(sanitasiNamaLingkaran("  Arisan\tRT\n05  ")).toBe("Arisan RT 05");
    expect(sanitasiNamaLingkaran("Ibu-ibu\r\nGang Mawar")).toBe("Ibu-ibu Gang Mawar");
  });
  it("null/undefined = nama bawaan", () => {
    expect(sanitasiNamaLingkaran(null)).toBeNull();
    expect(sanitasiNamaLingkaran(undefined)).toBeNull();
  });
  it("1 dan 40 karakter lolos; 0 dan 41 ditolak", () => {
    expect(sanitasiNamaLingkaran("A")).toBe("A");
    expect(sanitasiNamaLingkaran("x".repeat(40))).toBe("x".repeat(40));
    expect(kodeGalat(() => sanitasiNamaLingkaran(""))).toBe("NAMA_TIDAK_VALID");
    expect(kodeGalat(() => sanitasiNamaLingkaran(" \n\t "))).toBe("NAMA_TIDAK_VALID");
    expect(kodeGalat(() => sanitasiNamaLingkaran("x".repeat(41)))).toBe("NAMA_TIDAK_VALID");
  });
  it("pola URL ditolak", () => {
    for (const n of ["cek https://x.y", "www.contoh", "wa.me/62", "promo.com", "toko.id murah"]) {
      expect(
        kodeGalat(() => sanitasiNamaLingkaran(n)),
        n,
      ).toBe("NAMA_TIDAK_VALID");
    }
  });
  it("deret angka ≥ 6 ditolak (termasuk dipisah spasi/titik/strip); 5 angka lolos", () => {
    for (const n of ["RT 081234", "08 12-34.56", "123456"]) {
      expect(
        kodeGalat(() => sanitasiNamaLingkaran(n)),
        n,
      ).toBe("NAMA_TIDAK_VALID");
    }
    expect(sanitasiNamaLingkaran("Blok 12345")).toBe("Blok 12345");
  });
  it("emoji boleh; panjang dihitung per code point (sama dengan char_length)", () => {
    expect(sanitasiNamaLingkaran("Tetangga 🏠🛒")).toBe("Tetangga 🏠🛒");
    expect(sanitasiNamaLingkaran("🏠".repeat(40))).toBe("🏠".repeat(40));
    expect(kodeGalat(() => sanitasiNamaLingkaran("🏠".repeat(41)))).toBe("NAMA_TIDAK_VALID");
  });
});

describe("LB-U-02 nama bawaan dari samaran pemilik", () => {
  it("nama tersimpan menang", () => {
    expect(namaLingkaranTampil("Arisan", "Sri")).toBe("Arisan");
  });
  it("nama kosong → samaran pemilik saat ini; tanpa nama panggilan → 'Anggota'", () => {
    expect(namaLingkaranTampil(null, "sri")).toBe("Lingkaran S***");
    expect(namaLingkaranTampil(null, null)).toBe("Lingkaran Anggota");
    expect(namaLingkaranTampil(null, "  ")).toBe("Lingkaran Anggota");
  });
});

describe("LB-U-03 kelayakan tawaran (§5.2)", () => {
  const ikut = (statusGrup: string, statusPeserta = "LUNAS") => [{ statusGrup, statusPeserta }];
  const dasar = { akunAktif: true, pemilik: false, punyaBarisAnggota: false };

  it.each(["HARGA_TERKUNCI", "DIPROSES", "SELESAI"])("grup %s → ditawari", (s) => {
    expect(layakDitawari({ ...dasar, keikutsertaan: ikut(s) })).toBe(true);
  });
  it.each([
    "DIBUKA",
    "AKTIF",
    "TAGIHAN_TERBIT",
    "CUT_OFF",
    "DITAHAN",
    "LANJUT_SATUAN",
    "GAGAL",
    "BATAL",
  ])("grup %s → tidak ditawari", (s) => {
    expect(layakDitawari({ ...dasar, keikutsertaan: ikut(s) })).toBe(false);
  });
  it.each(["DIKELUARKAN", "BATAL", "DIREFUND", "DANA_DITAHAN"])(
    "peserta %s → tidak ditawari",
    (p) => {
      expect(layakDitawari({ ...dasar, keikutsertaan: ikut("SELESAI", p) })).toBe(false);
    },
  );
  it.each(["AKTIF", "LUNAS", "DIPROSES", "DITERIMA", "TIDAK_DIAMBIL"])(
    "peserta %s → ditawari",
    (p) => {
      expect(layakDitawari({ ...dasar, keikutsertaan: ikut("SELESAI", p) })).toBe(true);
    },
  );
  it("pemilik / sudah punya baris SETUJU atau DITOLAK / akun beku → tidak", () => {
    const k = ikut("SELESAI");
    expect(layakDitawari({ ...dasar, pemilik: true, keikutsertaan: k })).toBe(false);
    expect(layakDitawari({ ...dasar, punyaBarisAnggota: true, keikutsertaan: k })).toBe(false);
    expect(layakDitawari({ ...dasar, akunAktif: false, keikutsertaan: k })).toBe(false);
  });
  it("tanpa keikutsertaan → tidak; satu grup berhasil cukup", () => {
    expect(layakDitawari({ ...dasar, keikutsertaan: [] })).toBe(false);
    expect(
      layakDitawari({
        ...dasar,
        keikutsertaan: [
          { statusGrup: "BATAL", statusPeserta: "BATAL" },
          { statusGrup: "DIPROSES", statusPeserta: "DIPROSES" },
        ],
      }),
    ).toBe(true);
  });
});

describe("LB-U-07 urutan pewaris (§6.4)", () => {
  const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));
  it("disetujui_pada terawal; seri → akun_id terkecil", () => {
    const k = [
      { akunId: "c", disetujuiPada: t(5), akunAktif: true },
      { akunId: "b", disetujuiPada: t(1), akunAktif: true },
      { akunId: "a", disetujuiPada: t(1), akunAktif: true },
    ];
    expect(pilihPewaris(k)?.akunId).toBe("a");
    expect(urutKandidatPewaris(k).map((x) => x.akunId)).toEqual(["a", "b", "c"]);
  });
  it("akun beku/dihapus diabaikan", () => {
    const k = [
      { akunId: "a", disetujuiPada: t(0), akunAktif: false },
      { akunId: "b", disetujuiPada: t(9), akunAktif: true },
    ];
    expect(pilihPewaris(k)?.akunId).toBe("b");
  });
  it("kosong / semua beku → null (lingkaran dihapus)", () => {
    expect(pilihPewaris([])).toBeNull();
    expect(pilihPewaris([{ akunId: "a", disetujuiPada: t(0), akunAktif: false }])).toBeNull();
  });
});

describe("LB-U-08 env batas gagal tertutup", () => {
  it("terisi sah → angka", () => {
    const h = bacaBatasLingkaran({
      LINGKARAN_MAKS_ANGGOTA: "7",
      LINGKARAN_MAKS_PER_AKUN: " 3 ",
      LINGKARAN_MAKS_ULANG_PER_SLOT: "2",
    });
    expect(h.batas).toEqual({ maksAnggota: 7, maksPerAkun: 3, maksUlangPerSlot: 2 });
    expect(h.peringatan).toEqual([]);
  });
  it.each([
    ["kosong", undefined, "KOSONG"],
    ["string kosong", "", "KOSONG"],
    ["nol", "0", "TIDAK_SAH"],
    ["negatif", "-1", "TIDAK_SAH"],
    ["pecahan", "1.5", "TIDAK_SAH"],
    ["teks", "sepuluh", "TIDAK_SAH"],
    ["eksponen", "1e3", "TIDAK_SAH"],
    ["terlalu besar", "99999999999", "TIDAK_SAH"],
  ] as const)("%s → null + peringatan", (_n, nilai, alasan) => {
    const env: Record<string, string | undefined> = {
      LINGKARAN_MAKS_ANGGOTA: nilai,
      LINGKARAN_MAKS_PER_AKUN: "3",
      LINGKARAN_MAKS_ULANG_PER_SLOT: "2",
    };
    const h = bacaBatasLingkaran(env);
    expect(h.batas.maksAnggota).toBeNull();
    expect(h.peringatan).toEqual([{ env: "LINGKARAN_MAKS_ANGGOTA", alasan }]);
    expect(kodeGalat(() => batasSimpanSetuju(h.batas))).toBe("LINGKARAN_BELUM_SIAP");
  });
  it("simpan/setuju butuh MAKS_ANGGOTA dan MAKS_PER_AKUN; MAKS_ULANG tidak", () => {
    expect(batasSimpanSetuju({ maksAnggota: 2, maksPerAkun: 1, maksUlangPerSlot: null })).toEqual({
      maksAnggota: 2,
      maksPerAkun: 1,
    });
    expect(
      kodeGalat(() =>
        batasSimpanSetuju({ maksAnggota: 2, maksPerAkun: null, maksUlangPerSlot: 1 }),
      ),
    ).toBe("LINGKARAN_BELUM_SIAP");
  });
  it("hitungan batas: < maks lolos, ≥ maks ditolak", () => {
    expect(
      kodeGalat(() => {
        cekBatasAnggota(1, 2);
      }),
    ).toBeNull();
    expect(
      kodeGalat(() => {
        cekBatasAnggota(2, 2);
      }),
    ).toBe("LINGKARAN_PENUH");
    expect(
      kodeGalat(() => {
        cekBatasPerAkun(0, 1);
      }),
    ).toBeNull();
    expect(
      kodeGalat(() => {
        cekBatasPerAkun(1, 1);
      }),
    ).toBe("BATAS_LINGKARAN_AKUN");
  });
});

describe("LB-U-12 gerbang versi Kebijakan Privasi berdasarkan berlaku_mulai (§5.4)", () => {
  const d = (id: string, hari: number) => ({ id, berlakuMulai: new Date(Date.UTC(2026, 0, hari)) });
  it("D_akun <, =, > D_min", () => {
    expect(kodeGalat(() => cekGerbangKebijakan(d("min", 10), d("akun", 9)))).toBe(
      "PERLU_SETUJU_KEBIJAKAN_BARU",
    );
    expect(cekGerbangKebijakan(d("min", 10), d("akun", 10))).toBe("akun");
    expect(cekGerbangKebijakan(d("min", 10), d("akun", 11))).toBe("akun");
  });
  it("teks versi 'lebih besar' tapi tanggal lebih awal → ditolak (yang dibandingkan hanya tanggal)", () => {
    // Pemanggil menyerahkan dokumen; teks versi tidak pernah dipakai pembanding.
    const akunV10 = { id: "v10", berlakuMulai: new Date(Date.UTC(2026, 0, 1)) };
    const minV2 = { id: "v2", berlakuMulai: new Date(Date.UTC(2026, 5, 1)) };
    expect(kodeGalat(() => cekGerbangKebijakan(minV2, akunV10))).toBe(
      "PERLU_SETUJU_KEBIJAKAN_BARU",
    );
  });
  it("kunci kosong / tidak cocok dokumen → gagal tertutup 503", () => {
    expect(kodeGalat(() => cekGerbangKebijakan(null, d("akun", 1)))).toBe("LINGKARAN_BELUM_SIAP");
    expect(versiKebijakanMin(null)).toBeNull();
    expect(versiKebijakanMin("")).toBeNull();
    expect(versiKebijakanMin(3)).toBeNull();
    expect(versiKebijakanMin(" 2027-01 ")).toBe("2027-01");
  });
  it("akun tanpa persetujuan sah → perlu setuju", () => {
    expect(kodeGalat(() => cekGerbangKebijakan(d("min", 1), null))).toBe(
      "PERLU_SETUJU_KEBIJAKAN_BARU",
    );
  });
});

describe("flag & G1 WhatsApp (§4, §8)", () => {
  it("fitur.lingkaran: hanya jsonb true", () => {
    expect(fiturLingkaranAktif(true)).toBe(true);
    for (const v of [false, "true", 1, null, undefined, {}])
      expect(fiturLingkaranAktif(v)).toBe(false);
  });
  it("LB-U-10 (dibangun lebih awal untuk T-075b): G1 selalu log saja di T-075", () => {
    expect(PRASYARAT_WA_MARKETING_SK05).toBe(false);
    for (const v of [true, false, null, "true"]) {
      expect(keputusanWaUndangan(v)).toEqual({ kirim: false, alasan: "TEMPLATE_BELUM_DISETUJUI" });
    }
    expect(keputusanWaUndangan(true, true)).toEqual({ kirim: true });
    expect(keputusanWaUndangan("true", true).kirim).toBe(false);
  });
});

describe("acakUrutan", () => {
  it("permutasi dari isi yang sama, memakai sumber acak yang disuntik", () => {
    const h = acakUrutan(["a", "b", "c", "d"], () => 0);
    expect([...h].sort()).toEqual(["a", "b", "c", "d"]);
    expect(h).not.toEqual(["a", "b", "c", "d"]);
    expect(acakUrutan([], () => 0)).toEqual([]);
  });
});
