import { describe, expect, it } from "vitest";
import {
  ALFABET_KODE_AMBIL,
  catatPercobaanSalah,
  formatKodeAmbil,
  KEBIJAKAN_KODE_AMBIL,
  kodeAmbilDariAcak,
  kodeAmbilDiblokir,
  kodeAmbilSah,
  kodeAmbilTerkunci,
  normalisasiKodeAmbil,
  paketDiambilDiDropPoint,
  PANJANG_KODE_AMBIL,
  serahButuhBukti,
} from "./kode-ambil.js";

describe("kode ambil (T-062, PK-11)", () => {
  it("alfabet tanpa karakter ambigu, 31 simbol unik", () => {
    expect(ALFABET_KODE_AMBIL).toHaveLength(31);
    expect(new Set(ALFABET_KODE_AMBIL).size).toBe(31);
    for (const c of "01OIL") expect(ALFABET_KODE_AMBIL).not.toContain(c);
  });

  it("normalisasi & validasi: huruf kecil, spasi, tanda hubung diterima; ambigu ditolak", () => {
    expect(normalisasiKodeAmbil(" ab3-k9z ")).toBe("AB3K9Z");
    expect(kodeAmbilSah("ab3-k9z")).toBe(true);
    expect(kodeAmbilSah("AB3K9")).toBe(false);
    expect(kodeAmbilSah("AB3K9ZZ")).toBe(false);
    expect(kodeAmbilSah("AB0K9Z")).toBe(false);
    expect(kodeAmbilSah("ABOK9Z")).toBe(false);
    expect(kodeAmbilSah("AB1K9Z")).toBe(false);
    expect(kodeAmbilSah("AB3K9Z'")).toBe(false);
  });

  it("format tampilan ABC-123", () => {
    expect(formatKodeAmbil("ab3k9z")).toBe("AB3-K9Z");
    expect(formatKodeAmbil("AB")).toBe("AB");
  });

  it("dari byte acak: menolak byte ≥ 248 (tanpa bias), null bila kurang", () => {
    expect(kodeAmbilDariAcak(Uint8Array.from([0, 1, 2, 3, 4, 5]))).toBe("234567");
    expect(kodeAmbilDariAcak(Uint8Array.from([248, 255, 0, 31, 30, 62, 1, 2]))).toBe("22Z234");
    expect(kodeAmbilDariAcak(Uint8Array.from([0, 1, 2, 250, 251]))).toBeNull();
    const k = kodeAmbilDariAcak(Uint8Array.from({ length: 16 }, (_, i) => i * 13));
    expect(k).toHaveLength(PANJANG_KODE_AMBIL);
    expect(kodeAmbilSah(k ?? "")).toBe(true);
  });

  it("paket drop point = SIAP_DIAMBIL + drop point tujuan", () => {
    expect(paketDiambilDiDropPoint({ status: "SIAP_DIAMBIL", dropPointId: "x" })).toBe(true);
    expect(paketDiambilDiDropPoint({ status: "SIAP_DIAMBIL", dropPointId: null })).toBe(false);
    expect(paketDiambilDiDropPoint({ status: "DIKEMAS", dropPointId: "x" })).toBe(false);
    expect(paketDiambilDiDropPoint({ status: "DITERIMA", dropPointId: "x" })).toBe(false);
  });

  it("serah butuh bukti hanya SIAP_DIAMBIL → DITERIMA", () => {
    expect(serahButuhBukti({ dari: "SIAP_DIAMBIL", ke: "DITERIMA" })).toBe(true);
    expect(serahButuhBukti({ dari: "DIKIRIM", ke: "DITERIMA" })).toBe(false);
    expect(serahButuhBukti({ dari: "SIAP_DIAMBIL", ke: "TIDAK_DIAMBIL" })).toBe(false);
  });

  it("salah berulang: dikunci pada percobaan ke-5, jatah penuh setelah kunci lewat", () => {
    const t0 = new Date("2026-12-24T03:00:00Z");
    let k = { percobaanGagal: 0, terkunciSampai: null as Date | null };
    for (let i = 1; i < KEBIJAKAN_KODE_AMBIL.batasGagal; i++) {
      const h = catatPercobaanSalah(k, t0);
      expect(h.baruTerkunci).toBe(false);
      expect(h.sisaPercobaan).toBe(KEBIJAKAN_KODE_AMBIL.batasGagal - i);
      k = h;
    }
    const kunci = catatPercobaanSalah(k, t0);
    expect(kunci).toMatchObject({ baruTerkunci: true, percobaanGagal: 0, sisaPercobaan: 0 });
    expect(kunci.terkunciSampai?.getTime()).toBe(
      t0.getTime() + KEBIJAKAN_KODE_AMBIL.lamaKunciMenit * 60_000,
    );
    expect(kodeAmbilTerkunci(kunci, t0)).toBe(true);
    expect(kodeAmbilTerkunci(kunci, new Date(kunci.terkunciSampai?.getTime() ?? 0))).toBe(false);
    expect(kodeAmbilTerkunci({ percobaanGagal: 3, terkunciSampai: null }, t0)).toBe(false);
  });

  it("blokir permanen setelah 15 salah total", () => {
    expect(kodeAmbilDiblokir(14)).toBe(false);
    expect(kodeAmbilDiblokir(KEBIJAKAN_KODE_AMBIL.batasGagalTotal)).toBe(true);
    expect(kodeAmbilDiblokir(20)).toBe(true);
  });
});
