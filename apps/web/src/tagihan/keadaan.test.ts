// T-065: keadaan H-10 untuk tolakan WH-05/K-47 dan QR lama terbayar terlambat (tanpa "Coba lagi").
import { keRupiah, type TagihanBayar } from "@nekat/shared";
import { describe, expect, it } from "vitest";
import { keadaanDari, kodeTolakBayar, tandaStatus } from "./keadaan";

const ID = "0190f1a2-0000-7000-8000-000000000001";
const PID = "0190f1a2-0000-7000-8000-000000000002";

function data(
  status: TagihanBayar["tagihan"]["status"],
  p: {
    status: NonNullable<TagihanBayar["pembayaran"]>["status"];
    tahap?: "SIAP" | "MENYIAPKAN";
  } | null,
): TagihanBayar {
  return {
    tagihan: {
      id: ID,
      nomor: "INV-1",
      status,
      totalRp: keRupiah(10_000),
      saldoDipakaiRp: keRupiah(0),
      sisaBayarRp: keRupiah(10_000),
      kedaluwarsaPada: "2026-12-25T10:00:00.000Z",
      gabungan: false,
    },
    pembayaran: p
      ? {
          id: PID,
          metode: "QRIS",
          kanal: null,
          jumlahRp: keRupiah(10_000),
          status: p.status,
          tahap: p.tahap ?? "SIAP",
          instruksi: null,
          kedaluwarsaPada: "2026-12-25T10:00:00.000Z",
          alasanGagal: null,
        }
      : null,
    metodeTersedia: [],
    waktuServer: "2026-12-25T09:00:00.000Z",
    hasil: null,
  };
}

describe("keadaanDari (T-065)", () => {
  it("QR lama LUNAS_TERLAMBAT saat tagihan masih aktif → BAYAR_SALDO; waktu habis / tagihan final → TERLAMBAT", () => {
    expect(keadaanDari(data("DITERBITKAN", { status: "LUNAS_TERLAMBAT" }), 600, false)).toBe(
      "BAYAR_SALDO",
    );
    expect(keadaanDari(data("DITERBITKAN", { status: "LUNAS_TERLAMBAT" }), 0, false)).toBe(
      "TERLAMBAT",
    );
    expect(keadaanDari(data("KEDALUWARSA", { status: "LUNAS_TERLAMBAT" }), 600, false)).toBe(
      "TERLAMBAT",
    );
    expect(keadaanDari(data("LUNAS", { status: "LUNAS_TERLAMBAT" }), 600, false)).toBe("LUNAS");
  });

  it("tolakan POST 409 → keadaan bersih tanpa pilihan metode", () => {
    const d = data("DITERBITKAN", null);
    expect(keadaanDari(d, 600, false)).toBe("PILIH_METODE");
    expect(keadaanDari(d, 600, false, "PEMBAYARAN_DITINJAU")).toBe("DIPERIKSA");
    expect(keadaanDari(d, 600, false, "PEMBAYARAN_TERLAMBAT_ADA")).toBe("BAYAR_SALDO");
    expect(keadaanDari(d, 600, false, "TAGIHAN_TIDAK_AKTIF")).toBe("TIDAK_AKTIF");
    // Waktu habis tetap didahulukan (server yang menutup).
    expect(keadaanDari(d, 0, false, "PEMBAYARAN_TERLAMBAT_ADA")).toBe("WAKTU_HABIS");
  });

  it("kode tolakan hanya tiga kode WH-05/K-47; tanda berubah saat status server berubah", () => {
    expect(kodeTolakBayar("PEMBAYARAN_DITINJAU")).toBe("PEMBAYARAN_DITINJAU");
    expect(kodeTolakBayar("PEMBAYARAN_TERLAMBAT_ADA")).toBe("PEMBAYARAN_TERLAMBAT_ADA");
    expect(kodeTolakBayar("TAGIHAN_TIDAK_AKTIF")).toBe("TAGIHAN_TIDAK_AKTIF");
    expect(kodeTolakBayar("TAGIHAN_KEDALUWARSA")).toBeNull();
    expect(tandaStatus(data("DITERBITKAN", { status: "MENUNGGU" }))).not.toBe(
      tandaStatus(data("DITERBITKAN", { status: "LUNAS_TERLAMBAT" })),
    );
  });
});
