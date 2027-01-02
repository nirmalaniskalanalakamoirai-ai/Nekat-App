// T-076: logika tampilan Lingkaran Belanja (spec T-074 §9). Data FIKTIF.
import { describe, expect, it } from "vitest";
import {
  catatPeran,
  bacaPetaPeran,
  jadiPemilikBaru,
  judulLingkaran,
  jumlahUndanganBaru,
  KALIMAT_HITUNGAN_ZONA,
  namaDariIsian,
  pesanGalatLingkaran,
  statusFiturDari,
  teksAlasanTidakBisa,
  teksKeadaanUndangan,
  teksPersetujuan,
  teksRingkasanUndangan,
  teksSetelahKeluar,
} from "./logika";

const g = (status: number, kode: string, cobaLagiDetik: number | null = null) => ({
  status,
  kode,
  pesan: "pesan server",
  cobaLagiDetik,
});

describe("teksPersetujuan (R-03, isi tidak boleh dikurangi)", () => {
  const t = teksPersetujuan("H***");
  it("menyebut pemilik, samaran saja, hitungan zona dari riwayat belanja, dan cara keluar", () => {
    expect(t).toContain("H*** bisa mengundangmu lagi");
    expect(t).toContain(
      "hanya melihat nama samaranmu, tanpa nomor HP, alamat, atau isi belanjaanmu",
    );
    expect(t).toContain("pemilik melihat jumlah anggota yang berada di zona lain");
    expect(t).toContain(KALIMAT_HITUNGAN_ZONA);
    expect(t).toContain("tanpa menyebut nama");
    expect(t).toContain("Pengaturan → Lingkaran");
  });
  it("tanpa angka bisnis", () => {
    expect(t).not.toMatch(/\d/);
  });
});

describe("judulLingkaran", () => {
  it("tidak menggandakan kata 'Lingkaran' pada nama bawaan", () => {
    expect(judulLingkaran("Lingkaran H***")).toBe("Lingkaran H***");
    expect(judulLingkaran("Tetangga Blok C")).toBe("Lingkaran Tetangga Blok C");
    expect(judulLingkaran("lingkaran kita")).toBe("lingkaran kita");
    expect(judulLingkaranTanpaSpasi()).toBe("Lingkaran Lingkarana");
  });
});
const judulLingkaranTanpaSpasi = () => judulLingkaran("Lingkarana");

describe("namaDariIsian", () => {
  it("kosong = nama bawaan (null); baris baru/tab dirapikan", () => {
    expect(namaDariIsian("   ")).toBeNull();
    expect(namaDariIsian(" Blok\tC\n ")).toBe("Blok C");
  });
});

describe("teksRingkasanUndangan", () => {
  it("angka saja untuk beda zona & belum bisa", () => {
    expect(teksRingkasanUndangan({ diundang: ["A***", "B***"], bedaZona: 1, belumBisa: 0 })).toBe(
      "2 diundang · 1 beda zona · 0 belum bisa diundang",
    );
  });
});

describe("keadaan undangan", () => {
  it("teks per keadaan", () => {
    expect(teksKeadaanUndangan("BARU")).toBeNull();
    expect(teksKeadaanUndangan("DITERIMA")).toBe("Kamu sudah ikut");
    expect(teksKeadaanUndangan("KEDALUWARSA")).toBe("Undangan ini sudah tidak berlaku");
    expect(teksKeadaanUndangan("BENTROK_SLOT")).toBe("Kamu sudah ikut grup lain di jadwal ini");
  });
  it("lencana hanya menghitung BARU", () => {
    expect(jumlahUndanganBaru(undefined)).toBe(0);
    expect(
      jumlahUndanganBaru([{ keadaan: "BARU" }, { keadaan: "KEDALUWARSA" }, { keadaan: "BARU" }]),
    ).toBe(2);
  });
});

describe("statusFiturDari", () => {
  it("404 = flag mati (semua pintu masuk disembunyikan), 503 = belum siap", () => {
    expect(statusFiturDari(null)).toBe("AKTIF");
    expect(statusFiturDari({ status: 404, kode: "FITUR_NONAKTIF" })).toBe("MATI");
    expect(statusFiturDari({ status: 401, kode: "BELUM_MASUK" })).toBe("BELUM_MASUK");
    expect(statusFiturDari({ status: 503, kode: "LINGKARAN_BELUM_SIAP" })).toBe("BELUM_SIAP");
    expect(statusFiturDari({ status: 500, kode: "INTERNAL" })).toBe("GALAT");
  });
});

describe("pesanGalatLingkaran", () => {
  it("kode slot belanja lagi → pesan ramah + aksi", () => {
    expect(pesanGalatLingkaran(g(409, "TIDAK_ADA_SLOT")).pesan).toMatch(/^Belum ada jadwal kirim/);
    expect(pesanGalatLingkaran(g(409, "SLOT_PENUH"))).toMatchObject({
      pesan: "Jadwal kirim terdekat sudah penuh. Pilih jadwal lain.",
      aksi: "PILIH_JADWAL",
    });
    for (const k of [
      "SLOT_DITUTUP",
      "SLOT_TERLALU_DEKAT_CUTOFF",
      "BATAS_ULANG_SLOT",
      "SUDAH_PUNYA_GRUP_DI_SLOT",
    ]) {
      expect(pesanGalatLingkaran(g(409, k)).aksi).toBe("PILIH_JADWAL");
    }
    expect(pesanGalatLingkaran(g(409, "LINGKARAN_BEDA_ZONA")).pesan).toContain("zona lain");
    expect(pesanGalatLingkaran(g(409, "LINGKARAN_KOSONG")).pesan).toContain("Belum ada anggota");
  });
  it("sibuk / 429 → hitung mundur Retry-After", () => {
    expect(pesanGalatLingkaran(g(503, "LINGKARAN_SIBUK", 2))).toEqual({
      pesan: "Sedang ramai, coba lagi.",
      aksi: "COBA_LAGI",
      tunggu: 2,
    });
    expect(pesanGalatLingkaran(g(429, "TERLALU_SERING", 30)).tunggu).toBe(30);
  });
  it("env kosong → belum tersedia", () => {
    expect(pesanGalatLingkaran(g(503, "LINGKARAN_BELUM_SIAP")).pesan).toBe(
      "Lingkaran Belanja belum tersedia. Coba lagi nanti.",
    );
  });
  it("persetujuan: kebijakan baru → H-08; penuh/batas → netral & sembunyikan", () => {
    expect(pesanGalatLingkaran(g(403, "BELUM_SETUJU_SK")).aksi).toBe("SETUJU_SK");
    expect(pesanGalatLingkaran(g(409, "PERLU_SETUJU_KEBIJAKAN_BARU")).aksi).toBe("SETUJU_SK");
    expect(pesanGalatLingkaran(g(409, "LINGKARAN_PENUH")).aksi).toBe("SEMBUNYIKAN");
    expect(pesanGalatLingkaran(g(409, "BATAS_LINGKARAN_AKUN")).aksi).toBe("SEMBUNYIKAN");
  });
  it("404 satu pesan untuk semua sebab; 401 → masuk; jaringan → coba lagi", () => {
    expect(pesanGalatLingkaran(g(404, "LINGKARAN_TIDAK_DITEMUKAN")).pesan).toBe(
      "Lingkaran tidak ditemukan.",
    );
    expect(pesanGalatLingkaran(g(404, "FITUR_NONAKTIF")).pesan).toBe("Lingkaran tidak ditemukan.");
    expect(pesanGalatLingkaran(g(401, "BELUM_MASUK")).aksi).toBe("MASUK");
    expect(pesanGalatLingkaran(g(0, "JARINGAN")).aksi).toBe("COBA_LAGI");
  });
});

describe("alasan & keluar", () => {
  it("akun beku → pesan CS; bukan pemilik → tanpa teks", () => {
    expect(teksAlasanTidakBisa("AKUN_DIBEKUKAN")).toBe("Akunmu sedang dibekukan, hubungi CS.");
    expect(teksAlasanTidakBisa("BUKAN_PEMILIK")).toBeNull();
    expect(teksAlasanTidakBisa(null)).toBeNull();
  });
  it("teks setelah keluar", () => {
    expect(teksSetelahKeluar({ pemilikDipindah: false, lingkaranDihapus: true })).toContain(
      "dihapus",
    );
    expect(teksSetelahKeluar({ pemilikDipindah: true, lingkaranDihapus: false })).toContain(
      "Kepemilikan pindah",
    );
  });
});

describe("banner pemilik baru (peran terlihat di HP)", () => {
  it("ANGGOTA → PEMILIK saja yang memicu banner", () => {
    expect(jadiPemilikBaru("ANGGOTA", "PEMILIK")).toBe(true);
    expect(jadiPemilikBaru(undefined, "PEMILIK")).toBe(false);
    expect(jadiPemilikBaru("PEMILIK", "PEMILIK")).toBe(false);
  });
  it("peta peran: baca aman & entri dibatasi", () => {
    expect(bacaPetaPeran("bukan json")).toEqual({});
    expect(bacaPetaPeran('{"a":"ANGGOTA","b":"X"}')).toEqual({ a: "ANGGOTA" });
    let p = {};
    for (let i = 0; i < 60; i++) p = catatPeran(p, `id-${String(i)}`, "ANGGOTA");
    expect(Object.keys(p)).toHaveLength(50);
    expect(catatPeran(p, "id-59", "PEMILIK")["id-59"]).toBe("PEMILIK");
  });
});
