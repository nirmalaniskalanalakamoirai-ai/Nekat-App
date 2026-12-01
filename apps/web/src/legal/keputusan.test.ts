import { describe, expect, it } from "vitest";
import {
  akunTidakAktif,
  kesiapanSetuju,
  PESAN_BELUM_SIAP,
  tindakanSetelahGagal,
  type TeksTampil,
} from "./keputusan";

const STATUS = [
  { jenis: "SYARAT_KETENTUAN" as const, versiBerlaku: "3" },
  { jenis: "KEBIJAKAN_PRIVASI" as const, versiBerlaku: "3" },
];
const teks = (vSk = "3", vKp = "3"): TeksTampil[] => [
  { jenis: "SYARAT_KETENTUAN", versi: vSk, hashIsi: "a".repeat(64) },
  { jenis: "KEBIJAKAN_PRIVASI", versi: vKp, hashIsi: "b".repeat(64) },
];

describe("kesiapanSetuju (tombol Setuju & lanjut H-08)", () => {
  it("tanpa centang → aria-disabled dengan alasan BELUM_CENTANG", () => {
    expect(kesiapanSetuju({ centang: false, sibuk: false, status: STATUS, teks: teks() })).toEqual({
      siap: false,
      alasan: "BELUM_CENTANG",
    });
  });

  it("teks belum termuat → diblokir walau sudah dicentang", () => {
    expect(
      kesiapanSetuju({ centang: true, sibuk: false, status: STATUS, teks: [teks()[0], undefined] }),
    ).toEqual({ siap: false, alasan: "TEKS_DIMUAT" });
  });

  it("teks lembar ≠ versi status → diblokir (VERSI_BEDA)", () => {
    expect(
      kesiapanSetuju({ centang: true, sibuk: false, status: STATUS, teks: teks("3", "2") }),
    ).toEqual({ siap: false, alasan: "VERSI_BEDA" });
  });

  it("teks gagal dimuat → alasan TEKS_GAGAL (bukan 'Memuat dokumen…')", () => {
    const k = kesiapanSetuju({
      centang: true,
      sibuk: false,
      status: STATUS,
      teks: [teks()[0], undefined],
      teksGagal: true,
    });
    expect(k).toEqual({ siap: false, alasan: "TEKS_GAGAL" });
    expect(PESAN_BELUM_SIAP.TEKS_GAGAL).not.toMatch(/Memuat/);
  });

  it("sibuk → diblokir (tidak kirim ganda)", () => {
    expect(kesiapanSetuju({ centang: true, sibuk: true, status: STATUS, teks: teks() })).toEqual({
      siap: false,
      alasan: "SIBUK",
    });
  });

  it("siap: mengirim versi + hash teks yang termuat", () => {
    expect(kesiapanSetuju({ centang: true, sibuk: false, status: STATUS, teks: teks() })).toEqual({
      siap: true,
      dikirim: [
        { jenis: "SYARAT_KETENTUAN", versi: "3", hashIsi: "a".repeat(64) },
        { jenis: "KEBIJAKAN_PRIVASI", versi: "3", hashIsi: "b".repeat(64) },
      ],
    });
  });

  it("tidak ada dokumen berlaku → tidak pernah siap", () => {
    const kosong = STATUS.map((s) => ({ ...s, versiBerlaku: null }));
    expect(kesiapanSetuju({ centang: true, sibuk: false, status: kosong, teks: [] }).siap).toBe(
      false,
    );
  });
});

describe("tindakanSetelahGagal", () => {
  it("409 VERSI_BERUBAH → muat ulang status; 401 → masuk; 0 → jaringan; lain → galat", () => {
    expect(tindakanSetelahGagal({ status: 409, kode: "VERSI_BERUBAH" })).toBe("MUAT_ULANG");
    expect(tindakanSetelahGagal({ status: 401, kode: "BELUM_MASUK" })).toBe("MASUK");
    expect(tindakanSetelahGagal({ status: 0, kode: "JARINGAN" })).toBe("JARINGAN");
    expect(tindakanSetelahGagal({ status: 403, kode: "AKUN_DIBEKUKAN" })).toBe("AKUN_TIDAK_AKTIF");
    expect(tindakanSetelahGagal({ status: 403, kode: "AKUN_DIHAPUS" })).toBe("AKUN_TIDAK_AKTIF");
    expect(tindakanSetelahGagal({ status: 403, kode: "CSRF_TIDAK_VALID" })).toBe("GALAT");
  });
});

describe("akunTidakAktif (layar H-08 untuk akun dibekukan)", () => {
  it("hanya kode akun T-016c", () => {
    expect(akunTidakAktif("AKUN_DIBEKUKAN")).toBe(true);
    expect(akunTidakAktif("AKUN_DIHAPUS")).toBe(true);
    expect(akunTidakAktif("LEGAL_BELUM_SIAP")).toBe(false);
  });
});
