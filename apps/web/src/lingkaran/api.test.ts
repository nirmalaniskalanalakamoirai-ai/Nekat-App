// T-076: validasi respons API Lingkaran (spec T-074 §7.1). Data FIKTIF.
import { describe, expect, it } from "vitest";
import { keDaftar, keDetail, keHasilBelanjaLagi, keTawaran, keUndangan } from "./api";

const ring = (id: string, peranSaya = "PEMILIK") => ({
  id,
  nama: "Lingkaran A***",
  samaranPemilik: "A***",
  jumlahAnggota: 2,
  peranSaya,
});

describe("keDaftar / keTawaran", () => {
  it("entri rusak dibuang, field lain tidak dibawa", () => {
    const d = keDaftar({
      dimiliki: [{ ...ring("l1"), akunId: "rahasia" }, { id: 1 }],
      anggota: [ring("l2", "ANGGOTA")],
      ditolak: "bukan larik",
    });
    expect(d.dimiliki).toEqual([ring("l1")]);
    expect(d.anggota).toHaveLength(1);
    expect(d.ditolak).toEqual([]);
  });
  it("tawaran", () => {
    expect(
      keTawaran({
        tawaran: [{ lingkaranId: "l1", nama: "N", samaranPemilik: "A***", jumlahAnggota: 0 }, {}],
      }),
    ).toHaveLength(1);
    expect(() => keTawaran({})).toThrow();
  });
});

describe("keDetail", () => {
  it("calon tanpa daftar anggota", () => {
    const d = keDetail({
      id: "l1",
      nama: "N",
      peranSaya: "CALON",
      pemilik: { samaran: "A***" },
      jumlahAnggota: 3,
      anggota: [{ samaran: "B***" }],
    });
    expect(d).toEqual({
      jenis: "CALON",
      id: "l1",
      nama: "N",
      samaranPemilik: "A***",
      jumlahAnggota: 3,
    });
  });
  it("pemilik dengan alasan; alasan tak dikenal → null", () => {
    const dasar = {
      id: "l1",
      nama: "N",
      peranSaya: "PEMILIK",
      pemilik: { samaran: "A***" },
      anggota: [{ samaran: "B***" }],
      jumlahAnggota: 1,
      bisaBelanjaLagi: false,
    };
    expect(keDetail({ ...dasar, alasanTidakBisa: "AKUN_DIBEKUKAN" })).toMatchObject({
      jenis: "PENUH",
      anggota: ["B***"],
      alasanTidakBisa: "AKUN_DIBEKUKAN",
    });
    expect(keDetail({ ...dasar, alasanTidakBisa: "BARU_SEKALI" })).toMatchObject({
      alasanTidakBisa: null,
    });
    expect(() => keDetail({ ...dasar, peranSaya: "ADMIN" })).toThrow();
  });
});

describe("keUndangan", () => {
  const slot = {
    id: "s",
    tanggal: "2027-01-03",
    mulai: "09:00",
    selesai: "12:00",
    cutOffPada: "x",
  };
  it("lingkaran null tetap ditampilkan; keadaan tak dikenal dibuang", () => {
    const u = keUndangan({
      undangan: [
        {
          id: "u1",
          lingkaran: null,
          grup: { kode: "ABCDEF", pathLink: "/g/ABCDEF", slot, jamTutup: "2027-01-02T03:00:00Z" },
          keadaan: "KEDALUWARSA",
        },
        {
          id: "u2",
          lingkaran: { nama: "N", samaranPemilik: "A***" },
          grup: { kode: "ABCDEG", pathLink: "/g/ABCDEG", slot, jamTutup: "x" },
          keadaan: "DITOLAK",
        },
      ],
    });
    expect(u).toHaveLength(1);
    expect(u[0]?.lingkaran).toBeNull();
    expect(u[0]?.keadaan).toBe("KEDALUWARSA");
  });
});

describe("keHasilBelanjaLagi", () => {
  it("BARU / SUDAH_ADA + ringkasan angka", () => {
    const h = keHasilBelanjaLagi({
      hasil: "SUDAH_ADA",
      grup: { grup: { kode: "ABCDEF" } },
      pathLink: "/g/ABCDEF",
      undangan: { diundang: ["B***"], bedaZona: 1, belumBisa: 2 },
    });
    expect(h.hasil).toBe("SUDAH_ADA");
    expect(h.undangan).toEqual({ diundang: ["B***"], bedaZona: 1, belumBisa: 2 });
    expect(() =>
      keHasilBelanjaLagi({ hasil: "LAIN", grup: {}, pathLink: "", undangan: {} }),
    ).toThrow();
  });
});
