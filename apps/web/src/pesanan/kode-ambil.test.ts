import { describe, expect, it } from "vitest";
import { GalatPesanan } from "./api";
import { ejaKodeAmbil, pesanGalatKodeAmbil, T_KODE, tampilKodeAmbil } from "./kode-ambil";

describe("T-062 kode ambil di halaman pesanan", () => {
  it("tampilan ABC-DEF & ejaan pembaca layar", () => {
    expect(tampilKodeAmbil("ab3k9z")).toBe("AB3-K9Z");
    expect(tampilKodeAmbil("AB")).toBe("AB");
    expect(ejaKodeAmbil("AB3K9Z")).toBe("A B 3, K 9 Z");
  });

  it("teks: nama drop point, kunci sementara dalam WIB, kode tidak lewat WA", () => {
    expect(T_KODE.tunjukkan("DP Melati")).toContain("DP Melati");
    expect(T_KODE.tunjukkan(null)).toContain("drop point");
    expect(T_KODE.terkunci("2026-12-24T03:15:00Z")).toContain("10.15 WIB");
    expect(T_KODE.rahasia).toContain("WhatsApp");
  });

  it("pesan galat: 503/429 pakai pesan server, lainnya generik", () => {
    expect(
      pesanGalatKodeAmbil(new GalatPesanan(503, "KODE_AMBIL_NONAKTIF", "Belum tersedia.")),
    ).toBe("Belum tersedia.");
    expect(pesanGalatKodeAmbil(new GalatPesanan(404, "X", "rahasia"))).toBe(T_KODE.gagal);
    expect(pesanGalatKodeAmbil(new Error("x"))).toBe(T_KODE.gagal);
  });
});
