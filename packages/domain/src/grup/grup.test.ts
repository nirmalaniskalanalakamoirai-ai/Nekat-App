// Tes unit engine grup inti (T-022a). SEMUA ANGKA FIKTIF (bukan harga/margin/minimum NEKAT; keputusan #6).
// Minimum total grup di sini = nilai uji konfigurasi, bukan angka K-23.
import { keRupiah } from "@nekat/shared";
import { describe, expect, it } from "vitest";
import {
  masukan,
  produkSederhana,
  ubahSatuan,
  ubahSku,
  uid,
} from "../katalog/fixture.test-util.js";
import { susunKatalog } from "../katalog/susun.js";
import {
  bacaKonfigurasiGrup,
  batasGabung,
  cekAkunBolehIkut,
  cekBolehUbahKeranjang,
  cekGrupMasihMengumpulkan,
  cekPindahSlotHost,
  cekSlotBolehGabung,
  cekUbahBaris,
  cekZona,
  kodeGrupDariAcak,
  namaSamaran,
  normalisasiKodeGrup,
  pilihHostPengganti,
  POLA_KODE_GRUP,
} from "./aturan.js";
import {
  hargaBarisGrup,
  hitungSyaratGrup,
  rincianKeranjangGrup,
  statusPengumpulan,
} from "./keranjang.js";
import {
  GalatGrup,
  MAKS_BARIS_KERANJANG,
  QTY_MAKS_TEKNIS,
  type KodeGalatGrup,
  type KonfigurasiGrup,
} from "./tipe.js";

const kodeGalat = (f: () => unknown): KodeGalatGrup | "TIDAK_GAGAL" => {
  try {
    f();
  } catch (e) {
    if (e instanceof GalatGrup) return e.kode;
    throw e;
  }
  return "TIDAK_GAGAL";
};

const K_UJI: KonfigurasiGrup = {
  minAkun: 3,
  minTotalRp: keRupiah(5_000),
  ttlMenit: 60,
  minMenitGrupBaru: null,
};

const SEKARANG = new Date("2030-01-01T00:00:00Z");
const menit = (m: number) => new Date(SEKARANG.getTime() + m * 60_000);

// Produk 1: Satuan 1.200, Belanja Bareng 1.100. Produk 2: tanpa Mitra Grosir (K-27). Produk 3: stok habis.
// Produk 4: MOQ grosir 10. Produk 5: tier grup dimatikan (P-21). Semua fiktif.
const snapshot = susunKatalog(
  masukan([
    produkSederhana(1),
    ubahSatuan(produkSederhana(2), { mitraRp: null }),
    ubahSku(produkSederhana(3), { stok: 0 }),
    ubahSatuan(produkSederhana(4), { moq: 10 }),
    ubahSatuan(produkSederhana(5), { bolehGrup: false }),
  ]),
);
const SP = snapshot.satuanPerId;
const sj = (n: number) => uid(3000 + n);

describe("konfigurasi grup", () => {
  it("kosong → min akun keputusan §3, minimum total null (tidak diisi agen)", () => {
    expect(
      bacaKonfigurasiGrup({
        minAkun: undefined,
        minTotalRp: null,
        ttlMenit: null,
        minMenitGrupBaru: undefined,
      }),
    ).toEqual({ minAkun: 3, minTotalRp: null, ttlMenit: null, minMenitGrupBaru: null });
  });
  it("nilai valid dipakai; min akun boleh naik", () => {
    expect(
      bacaKonfigurasiGrup({ minAkun: 4, minTotalRp: 7_000, ttlMenit: 60, minMenitGrupBaru: 90 }),
    ).toEqual({ minAkun: 4, minTotalRp: 7_000, ttlMenit: 60, minMenitGrupBaru: 90 });
  });
  it.each([
    { minAkun: 2 },
    { minAkun: 3.5 },
    { minAkun: "3" },
    { minTotalRp: -1 },
    { minTotalRp: 0 },
    { minTotalRp: 1.5 },
    { ttlMenit: 0 },
    { minMenitGrupBaru: "60" },
  ])("nilai rusak %o → gagal tertutup", (ubah) => {
    expect(
      kodeGalat(() =>
        bacaKonfigurasiGrup({
          minAkun: null,
          minTotalRp: null,
          ttlMenit: null,
          minMenitGrupBaru: null,
          ...ubah,
        }),
      ),
    ).toBe("KONFIGURASI_TIDAK_VALID");
  });
});

describe("slot & batas gabung (ongkir-slot §5.2)", () => {
  const slot = (status: string, cutOff: Date) => ({
    id: "s",
    zonaId: "z",
    status,
    cutOffPada: cutOff,
  });
  it("batas = cut-off − max(TTL, min menit grup baru)", () => {
    expect(batasGabung(menit(200), K_UJI)).toEqual(menit(140));
    expect(batasGabung(menit(200), { ...K_UJI, minMenitGrupBaru: 120 })).toEqual(menit(80));
    expect(batasGabung(menit(200), { ...K_UJI, ttlMenit: null })).toEqual(menit(200));
  });
  it("slot DIBUKA sebelum batas → boleh", () => {
    expect(
      kodeGalat(() => {
        cekSlotBolehGabung(slot("DIBUKA", menit(61)), SEKARANG, K_UJI);
      }),
    ).toBe("TIDAK_GAGAL");
  });
  it("tepat di batas / sesudahnya → SLOT_TERLALU_DEKAT_CUTOFF", () => {
    expect(
      kodeGalat(() => {
        cekSlotBolehGabung(slot("DIBUKA", menit(60)), SEKARANG, K_UJI);
      }),
    ).toBe("SLOT_TERLALU_DEKAT_CUTOFF");
  });
  it("slot DITUTUP / DIBATALKAN / lewat cut-off → SLOT_DITUTUP", () => {
    for (const s of [slot("DITUTUP", menit(500)), slot("DIBATALKAN", menit(500))]) {
      expect(
        kodeGalat(() => {
          cekSlotBolehGabung(s, SEKARANG, K_UJI);
        }),
      ).toBe("SLOT_DITUTUP");
    }
    expect(
      kodeGalat(() => {
        cekSlotBolehGabung(slot("DIBUKA", menit(0)), SEKARANG, K_UJI);
      }),
    ).toBe("SLOT_DITUTUP");
  });
});

describe("zona, akun, status grup", () => {
  it("zona null → LUAR_ZONA; zona lain → ZONA_BERBEDA (F-19)", () => {
    expect(
      kodeGalat(() => {
        cekZona(null, "z1");
      }),
    ).toBe("LUAR_ZONA");
    expect(
      kodeGalat(() => {
        cekZona("z2", "z1");
      }),
    ).toBe("ZONA_BERBEDA");
    expect(
      kodeGalat(() => {
        cekZona("z1", "z1");
      }),
    ).toBe("TIDAK_GAGAL");
  });
  it("akun dibekukan / belum setuju S&K ditolak", () => {
    expect(
      kodeGalat(() => {
        cekAkunBolehIkut({ status: "DIBEKUKAN", sudahSetujuSk: true });
      }),
    ).toBe("AKUN_DIBEKUKAN");
    expect(
      kodeGalat(() => {
        cekAkunBolehIkut({ status: "AKTIF", sudahSetujuSk: false });
      }),
    ).toBe("BELUM_SETUJU_SK");
  });
  it("hanya DIBUKA/AKTIF tanpa tagihan yang masih mengumpulkan (K-22)", () => {
    for (const status of ["DIBUKA", "AKTIF"]) {
      expect(
        kodeGalat(() => {
          cekGrupMasihMengumpulkan({ status, tagihanDiterbitkanPada: null });
        }),
      ).toBe("TIDAK_GAGAL");
    }
    for (const status of ["TAGIHAN_TERBIT", "BATAL", "CUT_OFF", "HARGA_TERKUNCI"]) {
      expect(
        kodeGalat(() => {
          cekGrupMasihMengumpulkan({ status, tagihanDiterbitkanPada: null });
        }),
      ).toBe("GRUP_TUTUP");
    }
    expect(
      kodeGalat(() => {
        cekGrupMasihMengumpulkan({ status: "AKTIF", tagihanDiterbitkanPada: SEKARANG });
      }),
    ).toBe("GRUP_TUTUP");
  });
  it("ubah keranjang ditolak setelah cut-off atau slot ditutup", () => {
    const g = { status: "AKTIF", tagihanDiterbitkanPada: null };
    expect(
      kodeGalat(() => {
        cekBolehUbahKeranjang(g, { status: "DIBUKA", cutOffPada: menit(1) }, SEKARANG);
      }),
    ).toBe("TIDAK_GAGAL");
    expect(
      kodeGalat(() => {
        cekBolehUbahKeranjang(g, { status: "DIBUKA", cutOffPada: menit(0) }, SEKARANG);
      }),
    ).toBe("SLOT_DITUTUP");
    expect(
      kodeGalat(() => {
        cekBolehUbahKeranjang(g, { status: "DIBATALKAN", cutOffPada: menit(99) }, SEKARANG);
      }),
    ).toBe("SLOT_DITUTUP");
  });
});

describe("ubah baris (PUT qty absolut)", () => {
  const tersedia = { statusStok: "TERSEDIA" };
  it("tambah baru butuh satuan tayang + stok tidak HABIS (IG-02: sedang dicek boleh)", () => {
    expect(
      kodeGalat(() => {
        cekUbahBaris({ satuan: null, qtyLama: 0, qtyBaru: 1, jumlahBaris: 0 });
      }),
    ).toBe("PRODUK_TIDAK_TAYANG");
    expect(
      kodeGalat(() => {
        cekUbahBaris({
          satuan: { statusStok: "TIDAK_DIKETAHUI" },
          qtyLama: 0,
          qtyBaru: 1,
          jumlahBaris: 0,
        });
      }),
    ).toBe("TIDAK_GAGAL");
    for (const statusStok of ["HABIS", "TERBATAS_TAK_DIKENAL"]) {
      expect(
        kodeGalat(() => {
          cekUbahBaris({ satuan: { statusStok }, qtyLama: 0, qtyBaru: 1, jumlahBaris: 0 });
        }),
      ).toBe("STOK_TIDAK_TERSEDIA");
    }
    expect(
      kodeGalat(() => {
        cekUbahBaris({ satuan: tersedia, qtyLama: 0, qtyBaru: 5, jumlahBaris: 0 });
      }),
    ).toBe("TIDAK_GAGAL");
  });
  it("mengurangi / menghapus selalu boleh walau stok habis atau tidak tayang", () => {
    expect(
      kodeGalat(() => {
        cekUbahBaris({ satuan: null, qtyLama: 3, qtyBaru: 1, jumlahBaris: 1 });
      }),
    ).toBe("TIDAK_GAGAL");
    expect(
      kodeGalat(() => {
        cekUbahBaris({ satuan: { statusStok: "HABIS" }, qtyLama: 3, qtyBaru: 0, jumlahBaris: 1 });
      }),
    ).toBe("TIDAK_GAGAL");
  });
  it("qty tidak valid", () => {
    for (const qtyBaru of [-1, 1.5, Number.NaN, QTY_MAKS_TEKNIS + 1]) {
      expect(
        kodeGalat(() => {
          cekUbahBaris({ satuan: tersedia, qtyLama: 0, qtyBaru, jumlahBaris: 0 });
        }),
      ).toBe("QTY_TIDAK_VALID");
    }
  });
  it("batas teknis jumlah baris hanya untuk baris baru", () => {
    expect(
      kodeGalat(() => {
        cekUbahBaris({
          satuan: tersedia,
          qtyLama: 0,
          qtyBaru: 1,
          jumlahBaris: MAKS_BARIS_KERANJANG,
        });
      }),
    ).toBe("KERANJANG_PENUH");
    expect(
      kodeGalat(() => {
        cekUbahBaris({
          satuan: tersedia,
          qtyLama: 1,
          qtyBaru: 2,
          jumlahBaris: MAKS_BARIS_KERANJANG,
        });
      }),
    ).toBe("TIDAK_GAGAL");
  });
});

describe("syarat grup (K-17, F-30, K-23)", () => {
  const b = (akunId: string, n: number, qty: number) => ({ akunId, satuanJualId: sj(n), qty });

  it("2 akun berbarang → DIBUKA, kurang 1 akun", () => {
    const s = hitungSyaratGrup([b("a", 1, 2), b("b", 1, 1)], SP, K_UJI);
    expect(s).toMatchObject({ akunBerbarang: 2, kurangAkun: 1, terpenuhi: false });
    expect(statusPengumpulan(s)).toBe("DIBUKA");
  });

  it("akun ke-3 → AKTIF; total dihitung dengan Harga Belanja Bareng (fallback satuan, K-27)", () => {
    // 2 × 1.100 + 1 × 1.200 (produk 2 tanpa Mitra) + 1 × 1.100 = 4.500 (fiktif)
    const s = hitungSyaratGrup([b("a", 1, 2), b("b", 2, 1), b("c", 1, 1)], SP, K_UJI);
    expect(s).toMatchObject({ akunBerbarang: 3, kurangAkun: 0, totalGrup: 4_500 });
    expect(s.kurangRupiah).toBe(500);
    expect(s.terpenuhi).toBe(false);
    expect(statusPengumpulan(s)).toBe("AKTIF");
  });

  it("≥ minAkun & total ≥ minimum → terpenuhi", () => {
    const s = hitungSyaratGrup([b("a", 1, 3), b("b", 1, 1), b("c", 1, 1)], SP, K_UJI);
    expect(s).toMatchObject({ totalGrup: 5_500, kurangRupiah: 0, terpenuhi: true });
  });

  it("minimum belum dikonfigurasi → tidak pernah terpenuhi, kurangRupiah null", () => {
    const s = hitungSyaratGrup([b("a", 1, 99), b("b", 1, 1), b("c", 1, 1)], SP, {
      ...K_UJI,
      minTotalRp: null,
    });
    expect(s).toMatchObject({
      kurangAkun: 0,
      kurangRupiah: null,
      terpenuhi: false,
      minTotal: null,
    });
  });

  it("satu akun dengan banyak baris dihitung sekali; baris tidak tayang diabaikan", () => {
    const s = hitungSyaratGrup(
      [b("a", 1, 1), b("a", 2, 1), b("b", 1, 1), { akunId: "c", satuanJualId: uid(999), qty: 9 }],
      SP,
      K_UJI,
    );
    expect(s.akunBerbarang).toBe(2);
    expect(s.totalGrup).toBe(1_100 + 1_200 + 1_100);
  });

  it("minAkun konfigurasi 4 dipakai (tidak hardcode 3)", () => {
    const s = hitungSyaratGrup([b("a", 1, 9), b("b", 1, 1), b("c", 1, 1)], SP, {
      ...K_UJI,
      minAkun: 4,
    });
    expect(s).toMatchObject({ kurangAkun: 1, terpenuhi: false, minAkun: 4 });
    expect(statusPengumpulan(s)).toBe("DIBUKA");
  });
});

describe("harga baris grup (engine-harga §5.1/§5.2)", () => {
  const info = (n: number) => SP.get(sj(n));

  it("syarat belum: Harga Satuan aktif + Harga Belanja Bareng sebagai info", () => {
    expect(hargaBarisGrup(info(1), 2, false)).toEqual({
      hargaAktif: 1_200,
      jenisHarga: "SATUAN",
      hargaSatuan: 1_200,
      hargaGrup: 1_100,
      hargaCoret: null,
      keteranganHarga: null,
      subtotal: 2_400,
      subtotalSendiri: 2_400,
      subtotalGrup: 2_200,
      jenuh: false,
    });
  });

  it("syarat terpenuhi: Harga Mitra Grosir walau 1 pcs (K-09/K-14), coret Harga Satuan", () => {
    expect(hargaBarisGrup(info(1), 1, true)).toMatchObject({
      hargaAktif: 1_100,
      jenisHarga: "GRUP",
      hargaGrup: null,
      hargaCoret: 1_200,
      keteranganHarga: "GRUP_BERLAKU",
    });
  });

  it("K-27 tanpa Mitra Grosir / P-21 tier grup mati → harga satuan + GROSIR_TIDAK_TERSEDIA", () => {
    for (const n of [2, 5]) {
      expect(hargaBarisGrup(info(n), 1, true)).toMatchObject({
        hargaAktif: 1_200,
        jenisHarga: "SATUAN",
        hargaCoret: null,
        keteranganHarga: "GROSIR_TIDAK_TERSEDIA",
      });
    }
  });

  it("TC-GO-05: P-05 MOQ grosir terpenuhi walau syarat grup belum → GROSIR_MOQ", () => {
    expect(hargaBarisGrup(info(4), 10, false)).toMatchObject({
      hargaAktif: 1_100,
      jenisHarga: "GROSIR_MOQ",
    });
    expect(hargaBarisGrup(info(4), 9, false)).toMatchObject({ jenisHarga: "SATUAN" });
  });

  it("tidak tayang → null", () => {
    expect(hargaBarisGrup(undefined, 1, true)).toBeNull();
  });

  it("rincian keranjang: total, perbandingan grup vs sendiri (K-18)", () => {
    const syarat = hitungSyaratGrup([], SP, K_UJI);
    const r = rincianKeranjangGrup(
      [
        { satuanJualId: sj(1), qty: 2 },
        { satuanJualId: sj(2), qty: 1 },
        { satuanJualId: uid(999), qty: 1 },
      ],
      SP,
      syarat,
    );
    expect(r.total).toBe(2_400 + 1_200);
    expect(r.totalSendiri).toBe(3_600);
    expect(r.totalGrup).toBe(2_200 + 1_200);
    expect(r.hemat).toBe(200);
    expect(r.baris[2]?.harga).toBeNull();
  });

  it("overflow qty × harga → jenuh, TIDAK melempar (jalur baca tidak boleh gagal)", () => {
    const h = hargaBarisGrup(info(1), Number.MAX_SAFE_INTEGER, false);
    expect(h).toMatchObject({ jenuh: true, subtotal: Number.MAX_SAFE_INTEGER });
    const r = rincianKeranjangGrup(
      [
        { satuanJualId: sj(1), qty: Number.MAX_SAFE_INTEGER },
        { satuanJualId: sj(2), qty: 1 },
      ],
      SP,
      hitungSyaratGrup([], SP, K_UJI),
    );
    expect(r).toMatchObject({ jenuh: true, total: Number.MAX_SAFE_INTEGER });
    expect(hargaBarisGrup(info(1), 3, false)?.jenuh).toBe(false);
  });

  it("total syarat jenuh dihitung BigInt: tetap terpenuhi, tidak melempar", () => {
    const besar = Number.MAX_SAFE_INTEGER;
    const s = hitungSyaratGrup(
      [
        { akunId: "a", satuanJualId: sj(1), qty: besar },
        { akunId: "b", satuanJualId: sj(1), qty: besar },
        { akunId: "c", satuanJualId: sj(1), qty: 1 },
      ],
      SP,
      K_UJI,
    );
    expect(s).toMatchObject({
      totalJenuh: true,
      totalGrup: Number.MAX_SAFE_INTEGER,
      kurangRupiah: 0,
      terpenuhi: true,
    });
    expect(hitungSyaratGrup([], SP, K_UJI).totalJenuh).toBe(false);
  });

  it("stok habis tetap punya harga (K-20 tampil), aturan tambah yang menolak", () => {
    expect(info(3)?.satuan.stok.status).toBe("HABIS");
    expect(hargaBarisGrup(info(3), 1, false)?.hargaAktif).toBe(1_200);
  });
});

describe("host pengganti (K-33)", () => {
  it("anggota paling awal bergabung; seri → id terkecil", () => {
    const p = (id: string, t: number, akunAktif = true) => ({
      id,
      akunId: `a-${id}`,
      peran: "ANGGOTA",
      bergabungPada: menit(t),
      akunAktif,
    });
    expect(pilihHostPengganti([p("c", 5), p("b", 2), p("a", 2)])?.id).toBe("a");
    expect(pilihHostPengganti([])).toBeNull();
  });
  it("akun AKTIF diutamakan walau bergabung lebih akhir; semua dibekukan → null (GR-04, grup batal)", () => {
    const p = (id: string, t: number, akunAktif: boolean) => ({
      id,
      akunId: `a-${id}`,
      peran: "ANGGOTA",
      bergabungPada: menit(t),
      akunAktif,
    });
    expect(pilihHostPengganti([p("a", 1, false), p("b", 9, true)])?.id).toBe("b");
    expect(pilihHostPengganti([p("b", 9, false), p("a", 1, false)])).toBeNull();
  });
});

describe("host pindah slot sebelum tagihan terbit (O-09)", () => {
  const konfig = { minAkun: 3, minTotalRp: null, ttlMenit: 60, minMenitGrupBaru: null };
  const slot = (id: string, cutOffMenit: number, o: { status?: string; zonaId?: string } = {}) => ({
    id,
    zonaId: o.zonaId ?? "z1",
    status: o.status ?? "DIBUKA",
    cutOffPada: menit(cutOffMenit),
  });
  const grup = { status: "AKTIF", tagihanDiterbitkanPada: null, zonaId: "z1" };
  const cek = (m: Partial<Parameters<typeof cekPindahSlotHost>[0]>) => () => {
    cekPindahSlotHost({
      grup,
      asal: slot("a", 30),
      tujuan: slot("b", 600),
      sekarang: SEKARANG,
      konfig,
      ...m,
    });
  };
  it("lolos: asal masih bisa diubah (walau lewat batas terbit), tujuan zona sama & sebelum batas grup baru", () => {
    expect(cek({})).not.toThrow();
  });
  it("ditolak sesuai kode", () => {
    expect(cek({ grup: { ...grup, tagihanDiterbitkanPada: SEKARANG } })).toThrow(
      expect.objectContaining({ kode: "GRUP_TUTUP" }),
    );
    expect(cek({ asal: slot("a", -1) })).toThrow(expect.objectContaining({ kode: "SLOT_DITUTUP" }));
    expect(cek({ tujuan: slot("a", 600) })).toThrow(expect.objectContaining({ kode: "SLOT_SAMA" }));
    expect(cek({ tujuan: slot("b", 600, { zonaId: "z2" }) })).toThrow(
      expect.objectContaining({ kode: "ZONA_BERBEDA" }),
    );
    expect(cek({ tujuan: slot("b", 600, { status: "DITUTUP" }) })).toThrow(
      expect.objectContaining({ kode: "SLOT_DITUTUP" }),
    );
    expect(cek({ tujuan: slot("b", 59) })).toThrow(
      expect.objectContaining({ kode: "SLOT_TERLALU_DEKAT_CUTOFF" }),
    );
  });
});

describe("kode grup & samaran", () => {
  it("kode dari byte acak selalu cocok format CHECK DB", () => {
    for (let i = 0; i < 256; i++) {
      const k = kodeGrupDariAcak(Uint8Array.from([i, 255 - i, i * 7, i * 13, i ^ 0x5a, 31]));
      expect(k).toMatch(POLA_KODE_GRUP);
    }
  });
  it("normalisasi kode: huruf kecil diterima, karakter ambigu ditolak", () => {
    expect(normalisasiKodeGrup("ab2cde")).toBe("AB2CDE");
    expect(normalisasiKodeGrup("AB0CDE")).toBeNull();
    expect(normalisasiKodeGrup("ABCDE")).toBeNull();
    expect(normalisasiKodeGrup("ABCDEFG")).toBeNull();
  });
  it("samaran tanpa nama lengkap", () => {
    expect(namaSamaran("siti")).toBe("S***");
    expect(namaSamaran(null)).toBe("Anggota");
    expect(namaSamaran("  ")).toBe("Anggota");
  });
});

describe("snapshot katalog → peta satuan internal (PG-6)", () => {
  it("satuan di peta adalah objek yang SAMA dengan entri kartu/detail", () => {
    const p = snapshot.produkPerId.get(uid(1001));
    expect(SP.get(sj(1))?.satuan).toBe(p?.varian[0]?.satuan[0]);
    expect(SP.get(sj(1))?.tabel.idSatuanJual).toBe(sj(1));
  });
  it("satuan yang tidak tayang tidak ada di peta", () => {
    const s = susunKatalog(masukan([ubahSatuan(produkSederhana(9), { satuanRp: null })]));
    expect(s.satuanPerId.size).toBe(0);
  });
});
