// Unit aturan mulai bayar T-061: WH-05 + K-47 (DIPUTUSKAN 2026-12-24, sementara) — bayar ulang ditolak.
import { describe, expect, it } from "vitest";
import { cekBolehBayarUlang, GalatBayar } from "./aturan.js";

const bersih = { tinjauanNominal: false, bayarTerlambat: false, pesertaTidakMenunggu: false };

function kode(k: Parameters<typeof cekBolehBayarUlang>[0]): string | null {
  try {
    cekBolehBayarUlang(k);
    return null;
  } catch (e) {
    if (e instanceof GalatBayar) return e.kode;
    throw e;
  }
}

describe("cekBolehBayarUlang (WH-05, K-47)", () => {
  it("tanpa tinjauan, tanpa LUNAS_TERLAMBAT, peserta menunggu bayar → boleh", () => {
    expect(kode(bersih)).toBeNull();
  });

  it("tinjauan nominal terbuka → PEMBAYARAN_DITINJAU (didahulukan)", () => {
    expect(
      kode({
        tinjauanNominal: true,
        bayarTerlambat: true,
        pesertaTidakMenunggu: true,
      }),
    ).toBe("PEMBAYARAN_DITINJAU");
  });

  it("ada LUNAS_TERLAMBAT → PEMBAYARAN_TERLAMBAT_ADA; pesan menyebut Poin NEKAT, tanpa nominal", () => {
    let pesan = "";
    try {
      cekBolehBayarUlang({ ...bersih, bayarTerlambat: true, pesertaTidakMenunggu: true });
    } catch (e) {
      expect(e).toBeInstanceOf(GalatBayar);
      expect((e as GalatBayar).kode).toBe("PEMBAYARAN_TERLAMBAT_ADA");
      pesan = (e as Error).message;
    }
    expect(pesan).toMatch(/Poin NEKAT/);
    expect(pesan).not.toMatch(/\d/);
  });

  it("peserta sudah tidak menunggu bayar (mis. DIKELUARKAN) → TAGIHAN_TIDAK_AKTIF", () => {
    expect(kode({ ...bersih, pesertaTidakMenunggu: true })).toBe("TAGIHAN_TIDAK_AKTIF");
  });
});
