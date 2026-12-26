import { describe, expect, it } from "vitest";
import { bacaRetryAfter, type BacaGrup } from "./api";
import {
  langkahIkut,
  persenAkun,
  pesanGalatAksi,
  putuskanTampilan,
  ringkasanSyarat,
  teksProgresAkun,
  pilihanPindahJadwal,
  teksSetelahKeluar,
  teksStatusGrup,
  type GalatRingkas,
} from "./tampilan";

const slot = {
  id: "s",
  tanggal: "2026-12-02",
  mulai: "09:00:00",
  selesai: "12:00:00",
  cutOffPada: "2026-12-01T13:00:00.000Z",
};

function bukanAnggota(status = "DIBUKA", bisaGabung = true, tagihanTerbit = false): BacaGrup {
  return {
    jenis: "BUKAN_ANGGOTA",
    grup: {
      kode: "AB2CDE",
      pathLink: "/g/AB2CDE",
      status,
      tagihanTerbit,
      bisaGabung,
      slot,
      akunBerbarang: 2,
      minAkun: 3,
    },
  };
}

function anggota(status = "AKTIF", tagihanTerbit = false): BacaGrup {
  return {
    jenis: "ANGGOTA",
    grup: {
      kode: "AB2CDE",
      pathLink: "/g/AB2CDE",
      status,
      tagihanTerbit,
      peranSaya: "ANGGOTA",
      slot,
      syarat: {
        akunBerbarang: 3,
        minAkun: 3,
        kurangAkun: 0,
        totalGrup: 0,
        totalJenuh: false,
        minTotal: null,
        kurangRupiah: null,
        terpenuhi: false,
      },
    },
    keranjang: { baris: [], total: 0, perbandingan: { totalSendiri: 0, totalGrup: 0, hemat: 0 } },
    anggota: [{ samaran: "S***", peran: "HOST", saya: false }],
  };
}

const galat = (status: number, kode = "X", cobaLagiDetik: number | null = null): GalatRingkas => ({
  status,
  kode,
  pesan: "pesan server",
  cobaLagiDetik,
});

describe("putuskanTampilan", () => {
  it("kode format salah = tidak ditemukan (tanpa panggil API)", () => {
    expect(
      putuskanTampilan({ kodeValid: false, data: undefined, galat: null, online: true }),
    ).toEqual({
      jenis: "TIDAK_DITEMUKAN",
    });
  });

  it("offline tanpa data → OFFLINE, bukan skeleton tanpa akhir (query dijeda)", () => {
    expect(
      putuskanTampilan({ kodeValid: true, data: undefined, galat: null, online: false }),
    ).toEqual({ jenis: "OFFLINE" });
    // Data lama tetap ditampilkan saat offline.
    expect(
      putuskanTampilan({ kodeValid: true, data: anggota(), galat: null, online: false }).jenis,
    ).toBe("ANGGOTA");
    // Kode rusak tetap 404 walau offline.
    expect(
      putuskanTampilan({ kodeValid: false, data: undefined, galat: null, online: false }).jenis,
    ).toBe("TIDAK_DITEMUKAN");
  });

  it("403 akun dibekukan/dihapus → tampilan sendiri (tanpa Coba lagi)", () => {
    const t = (k: string) =>
      putuskanTampilan({ kodeValid: true, data: undefined, galat: galat(403, k), online: true });
    expect(t("AKUN_DIBEKUKAN").jenis).toBe("AKUN_TIDAK_AKTIF");
    expect(t("AKUN_DIHAPUS").jenis).toBe("AKUN_TIDAK_AKTIF");
    expect(t("AKSES_DITOLAK").jenis).toBe("GALAT");
  });

  it("memuat", () => {
    expect(
      putuskanTampilan({ kodeValid: true, data: undefined, galat: null, online: true }).jenis,
    ).toBe("MEMUAT");
  });

  it("galat 404 / 401 / 429 / 503 GRUP_SIBUK / jaringan / lain", () => {
    const t = (g: GalatRingkas) =>
      putuskanTampilan({ kodeValid: true, data: undefined, galat: g, online: true });
    expect(t(galat(404, "GRUP_TIDAK_DITEMUKAN"))).toEqual({ jenis: "TIDAK_DITEMUKAN" });
    expect(t(galat(401, "BELUM_MASUK"))).toEqual({ jenis: "BELUM_MASUK" });
    expect(t(galat(429, "TERLALU_SERING", 30))).toEqual({ jenis: "TERLALU_SERING", detik: 30 });
    expect(t(galat(503, "GRUP_SIBUK", 2))).toEqual({ jenis: "SIBUK", detik: 2 });
    expect(t(galat(503, "GRUP_BELUM_SIAP"))).toEqual({ jenis: "GALAT", pesan: "pesan server" });
    expect(t(galat(0, "JARINGAN"))).toEqual({ jenis: "OFFLINE" });
  });

  it("bukan anggota: ikut hanya bila mengumpulkan & bisaGabung", () => {
    const t = (d: BacaGrup) =>
      putuskanTampilan({ kodeValid: true, data: d, galat: null, online: true });
    expect(t(bukanAnggota())).toEqual({ jenis: "BUKAN_ANGGOTA", bisaIkut: true, bisaAjak: true });
    expect(t(bukanAnggota("AKTIF", false))).toEqual({
      jenis: "BUKAN_ANGGOTA",
      bisaIkut: false,
      bisaAjak: true,
    });
    expect(t(bukanAnggota("CUT_OFF"))).toEqual({
      jenis: "BUKAN_ANGGOTA",
      bisaIkut: false,
      bisaAjak: false,
    });
    // K-22: tagihan terbit → tidak bisa ikut & tombol ajak tidak dirender (TC-UI-43).
    expect(t(bukanAnggota("AKTIF", true, true))).toEqual({
      jenis: "BUKAN_ANGGOTA",
      bisaIkut: false,
      bisaAjak: false,
    });
  });

  it("anggota: keluar & ajak hanya selama mengumpulkan", () => {
    const t = (d: BacaGrup) =>
      putuskanTampilan({ kodeValid: true, data: d, galat: null, online: true });
    expect(t(anggota())).toEqual({ jenis: "ANGGOTA", bisaKeluar: true, bisaAjak: true });
    expect(t(anggota("TAGIHAN_TERBIT", true))).toEqual({
      jenis: "ANGGOTA",
      bisaKeluar: false,
      bisaAjak: false,
    });
  });

  it("data lama tetap dipakai walau ada galat refetch", () => {
    expect(
      putuskanTampilan({ kodeValid: true, data: anggota(), galat: null, online: true }).jenis,
    ).toBe("ANGGOTA");
  });
});

describe("teks status & progres", () => {
  it("status", () => {
    // U-08: "Kurang {x} orang" / "Grup terbuka" persis.
    expect(teksStatusGrup("DIBUKA", false, 2)).toBe("Kurang 2 orang");
    expect(teksStatusGrup("AKTIF", false, 0)).toBe("Grup terbuka");
    expect(teksStatusGrup("TAGIHAN_TERBIT", true, 0)).toBe("Tagihan sudah terbit");
    expect(teksStatusGrup("DITAHAN", false, 0)).toBe("Pesanan sedang kami periksa");
    expect(teksStatusGrup("BATAL", false, 0)).toBe("Grup batal");
    expect(teksStatusGrup("SELESAI", false, 0)).toBe("Grup sudah ditutup");
  });
  it("progres dari minAkun server (tidak hardcode 3)", () => {
    expect(teksProgresAkun(2, 3)).toBe("2 akun · syarat 3 akun");
    expect(teksProgresAkun(1, 5)).toBe("1 akun · syarat 5 akun");
    expect(persenAkun(2, 4)).toBe(50);
    expect(persenAkun(9, 3)).toBe(100);
    expect(persenAkun(1, 0)).toBe(0);
  });
});

describe("ikut grup", () => {
  it("langkah", () => {
    expect(langkahIkut(false, null)).toBe("PILIH_ZONA");
    expect(langkahIkut(true, null)).toBe("TUJUAN_BELUM_TERSEDIA");
    expect(langkahIkut(true, { jenis: "DROP_POINT", dropPointId: "x" })).toBe("GABUNG");
    // T-033c putaran 2: daftar zona masih dimuat → tahan (bawaan pusat zona, bukan cadangan HP).
    expect(langkahIkut(true, { jenis: "DROP_POINT", dropPointId: "x" }, true)).toBe("MEMUAT_ZONA");
    expect(langkahIkut(false, null, true)).toBe("PILIH_ZONA");
  });

  it("galat gabung → pesan + aksi", () => {
    expect(pesanGalatAksi(galat(401, "BELUM_MASUK")).aksi).toBe("MASUK");
    expect(pesanGalatAksi(galat(403, "BELUM_SETUJU_SK")).aksi).toBe("SETUJU_SK");
    expect(pesanGalatAksi(galat(403, "ZONA_BERBEDA")).aksi).toBe("PILIH_ZONA");
    expect(pesanGalatAksi(galat(409, "SUDAH_ANGGOTA")).aksi).toBe("MUAT_ULANG");
    expect(pesanGalatAksi(galat(409, "GRUP_TUTUP")).pesan).toBe("Grup sudah ditutup.");
    expect(pesanGalatAksi(galat(503, "GRUP_SIBUK")).aksi).toBe("COBA_LAGI");
    expect(pesanGalatAksi(galat(429, "TERLALU_SERING")).aksi).toBe("COBA_LAGI");
    expect(pesanGalatAksi(galat(403, "AKUN_DIBEKUKAN")).aksi).toBeNull();
    expect(pesanGalatAksi(galat(403, "AKUN_DIHAPUS")).pesan).toMatch(/dihapus/);
    expect(pesanGalatAksi(galat(403, "CSRF_TIDAK_VALID")).aksi).toBe("MUAT_ULANG");
    expect(pesanGalatAksi(galat(403, "AKSES_DITOLAK"))).toEqual({
      pesan: "pesan server",
      aksi: null,
    });
  });

  it("teks setelah keluar (K-33)", () => {
    expect(teksSetelahKeluar({ hostDipindah: false, grupBatal: false })).toBe(
      "Kamu keluar dari grup.",
    );
    expect(teksSetelahKeluar({ hostDipindah: true, grupBatal: false })).toMatch(/host pindah/);
    expect(teksSetelahKeluar({ hostDipindah: false, grupBatal: true })).toMatch(/dibatalkan/);
  });

  it("O-09: pilihan pindah jadwal tidak memuat slot grup sekarang", () => {
    expect(pilihanPindahJadwal([{ id: "a" }, { id: "b" }, { id: "c" }], "b")).toEqual([
      { id: "a" },
      { id: "c" },
    ]);
    expect(pilihanPindahJadwal([], "b")).toEqual([]);
  });
});

describe("ringkasanSyarat", () => {
  it("bukan anggota: kurang akun dihitung dari jumlah, total tidak diketahui", () => {
    expect(ringkasanSyarat(bukanAnggota())).toEqual({
      akunBerbarang: 2,
      minAkun: 3,
      kurangAkun: 1,
      syaratAjakan: { kurangAkun: 1, kurangRupiah: null, terpenuhi: false },
    });
  });
  it("anggota: memakai syarat server", () => {
    expect(ringkasanSyarat(anggota()).kurangAkun).toBe(0);
    expect(ringkasanSyarat(anggota()).minAkun).toBe(3);
  });
});

describe("Retry-After", () => {
  it("hanya detik bulat 1–600", () => {
    expect(bacaRetryAfter("2")).toBe(2);
    expect(bacaRetryAfter(" 30 ")).toBe(30);
    expect(bacaRetryAfter("9999")).toBe(600);
    expect(bacaRetryAfter("0")).toBeNull();
    expect(bacaRetryAfter(null)).toBeNull();
    expect(bacaRetryAfter("Wed, 21 Oct 2026 07:28:00 GMT")).toBeNull();
    expect(bacaRetryAfter("-1")).toBeNull();
  });
});
