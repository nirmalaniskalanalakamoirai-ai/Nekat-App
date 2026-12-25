// Unit WA pesanan individu (T-053a): kunci outbox deterministik (ADR §3.3), pilihan varian poin, payload tanpa
// grup id dan tanpa PII.
import { describe, expect, it } from "vitest";
import {
  kunciWaIndividuCod,
  kunciWaIndividuJadwalUlang,
  kunciWaIndividuSlotBatal,
  templateWaSlotBatalIndividu,
  kunciWaIndividuKedaluwarsa,
  kunciWaIndividuPembayaran,
  kunciWaIndividuTerlambat,
  payloadWaIndividu,
  templateWaKedaluwarsaIndividu,
} from "./individu-wa.js";
import { definisiTemplateWa } from "./templat.js";

const INV = "11111111-1111-4111-8111-111111111111";
const AKUN = "22222222-2222-4222-8222-222222222222";
const BAYAR = "33333333-3333-4333-8333-333333333333";

describe("WA pesanan individu (T-053a)", () => {
  it("kunci: wa:{template}:{ref_jenis}:{ref_id}:{akun_id}; huruf kecil; bukan UUID → galat", () => {
    expect(kunciWaIndividuPembayaran(BAYAR, AKUN)).toBe(
      `wa:individu_pembayaran_diterima:pembayaran:${BAYAR}:${AKUN}`,
    );
    expect(kunciWaIndividuKedaluwarsa(INV.toUpperCase(), AKUN)).toBe(
      `wa:individu_tagihan_kedaluwarsa:invoice:${INV}:${AKUN}`,
    );
    expect(kunciWaIndividuCod(INV, AKUN)).toBe(
      `wa:individu_cod_diterbitkan:invoice:${INV}:${AKUN}`,
    );
    expect(kunciWaIndividuTerlambat(BAYAR, AKUN)).toBe(
      `wa:individu_pembayaran_terlambat:pembayaran:${BAYAR}:${AKUN}`,
    );
    expect(() => kunciWaIndividuCod("bukan-uuid", AKUN)).toThrow();
  });

  it("varian kedaluwarsa: poin kembali > 0 → _poin (satu kunci untuk keduanya)", () => {
    expect(templateWaKedaluwarsaIndividu(0)).toBe("individu_tagihan_kedaluwarsa");
    expect(templateWaKedaluwarsaIndividu(1)).toBe("individu_tagihan_kedaluwarsa_poin");
  });

  it("payload: template ada di katalog, kritis sesuai katalog, tanpa grupId/PII", () => {
    const p = payloadWaIndividu({
      template: "individu_cod_diterbitkan",
      peristiwa: "COD_DITERBITKAN",
      akunId: AKUN,
      ref: { jenis: "invoice", id: INV },
      invoiceId: INV,
      nominalRp: 125000,
    });
    expect(p).toEqual({
      template: "individu_cod_diterbitkan",
      versi: 1,
      peristiwa: "COD_DITERBITKAN",
      kritis: true,
      akunId: AKUN,
      ref: { jenis: "invoice", id: INV },
      parameter: { invoiceId: INV, nominalRp: 125000 },
    });
    expect(definisiTemplateWa(String(p["template"]))?.kritis).toBe(p["kritis"]);
    expect(JSON.stringify(p)).not.toMatch(/grup/i);
  });
});

describe("WA T-063: jadwal ulang (IND-04) & slot batal (IND-08)", () => {
  it("kunci deterministik; jadwal ulang per ke-n; slot batal satu kunci untuk kedua varian", () => {
    expect(kunciWaIndividuJadwalUlang(INV, AKUN, 2)).toBe(
      `wa:individu_jadwal_ulang:invoice:${INV}:${AKUN}:2`,
    );
    expect(kunciWaIndividuSlotBatal(INV.toUpperCase(), AKUN)).toBe(
      `wa:individu_slot_batal:invoice:${INV}:${AKUN}`,
    );
    expect(templateWaSlotBatalIndividu(0)).toBe("individu_slot_batal");
    expect(templateWaSlotBatalIndividu(25_000)).toBe("individu_slot_batal_dana");
  });
  it("template ada di katalog, kritis, tanpa tombol, tanpa kata grup", () => {
    for (const k of ["individu_jadwal_ulang", "individu_slot_batal", "individu_slot_batal_dana"]) {
      const d = definisiTemplateWa(k);
      expect(d, k).not.toBeNull();
      expect(d?.kritis).toBe(true);
      expect(d?.tombol).toBeNull();
      expect(d?.teks).not.toMatch(/grup/i);
    }
    expect(definisiTemplateWa("individu_jadwal_ulang")?.parameter).toEqual(["jadwalKirim"]);
    expect(definisiTemplateWa("individu_slot_batal_dana")?.parameter).toEqual(["nominalRp"]);
  });
});
