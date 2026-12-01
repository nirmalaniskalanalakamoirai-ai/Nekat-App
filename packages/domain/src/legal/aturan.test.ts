import type { JenisLegal } from "@nekat/shared";
import { describe, expect, it } from "vitest";
import {
  cekVersiDisetujui,
  statusPersetujuanLegal,
  sudahSetujuSemuaLegal,
  type DokumenLegalRingkas,
} from "./aturan.js";

const SK: JenisLegal = "SYARAT_KETENTUAN";
const KP: JenisLegal = "KEBIJAKAN_PRIVASI";
const SEKARANG = new Date("2030-06-01T00:00:00Z");

function dok(jenis: JenisLegal, versi: string, mulai: string, wajib: boolean): DokumenLegalRingkas {
  return {
    id: `${jenis}-${versi}`,
    jenis,
    versi,
    berlakuMulai: new Date(mulai),
    wajibSetujuUlang: wajib,
  };
}

/** Skenario F-23: v1 (wajib) → v2 (wajib) → v3 (tidak wajib) + v4 masa depan. */
const SEMUA = [SK, KP].flatMap((j) => [
  dok(j, "1", "2030-01-01T00:00:00Z", true),
  dok(j, "2", "2030-02-01T00:00:00Z", true),
  dok(j, "3", "2030-03-01T00:00:00Z", false),
  dok(j, "4", "2031-01-01T00:00:00Z", true),
]);

const setuju = (...versi: string[]) =>
  new Set(versi.flatMap((v) => (v.includes("-") ? [v] : [`${SK}-${v}`, `${KP}-${v}`])));

describe("statusPersetujuanLegal (F-23)", () => {
  it("dokumen belum ada → perlu setuju, gagal tertutup", () => {
    const s = statusPersetujuanLegal([], new Set(), SEKARANG);
    expect(s.map((x) => x.alasan)).toEqual(["DOKUMEN_BELUM_ADA", "DOKUMEN_BELUM_ADA"]);
    expect(sudahSetujuSemuaLegal(s)).toBe(false);
  });

  it("belum pernah setuju → BELUM_PERNAH_SETUJU, versi berlaku = v3 (v4 belum berlaku)", () => {
    const s = statusPersetujuanLegal(SEMUA, new Set(), SEKARANG);
    expect(s[0]?.alasan).toBe("BELUM_PERNAH_SETUJU");
    expect(s[0]?.berlaku?.versi).toBe("3");
    expect(s[0]?.wajibSejak?.versi).toBe("2");
  });

  it("v1 disetujui → v2 wajib → v3 tidak wajib: PERLU setuju (VERSI_BARU)", () => {
    const s = statusPersetujuanLegal(SEMUA, setuju("1"), SEKARANG);
    expect(s.every((x) => x.perluSetuju && x.alasan === "VERSI_BARU")).toBe(true);
    expect(sudahSetujuSemuaLegal(s)).toBe(false);
  });

  it("v2 disetujui → v3 tidak wajib tidak menuntut persetujuan baru", () => {
    const s = statusPersetujuanLegal(SEMUA, setuju("2"), SEKARANG);
    expect(sudahSetujuSemuaLegal(s)).toBe(true);
    expect(s[0]?.disetujui?.versi).toBe("2");
  });

  it("v3 disetujui → cukup", () => {
    expect(sudahSetujuSemuaLegal(statusPersetujuanLegal(SEMUA, setuju("3"), SEKARANG))).toBe(true);
  });

  it("persetujuan atas versi masa depan (v4) tidak dihitung", () => {
    expect(sudahSetujuSemuaLegal(statusPersetujuanLegal(SEMUA, setuju("4"), SEKARANG))).toBe(false);
  });

  it("setelah v4 (wajib) berlaku, persetujuan v3 tidak cukup lagi", () => {
    const nanti = new Date("2031-01-01T00:00:00Z");
    const s = statusPersetujuanLegal(SEMUA, setuju("3"), nanti);
    expect(s[0]?.alasan).toBe("VERSI_BARU");
    expect(s[0]?.berlaku?.versi).toBe("4");
  });

  it("hanya S&K terbaru, Kebijakan Privasi lama → belum semua", () => {
    const s = statusPersetujuanLegal(SEMUA, setuju(`${SK}-3`, `${KP}-1`), SEKARANG);
    expect(s[0]?.perluSetuju).toBe(false);
    expect(s[1]?.perluSetuju).toBe(true);
    expect(sudahSetujuSemuaLegal(s)).toBe(false);
  });

  it("tanpa versi wajib sama sekali: persetujuan versi berlaku mana pun cukup", () => {
    const d = [SK, KP].flatMap((j) => [
      dok(j, "1", "2030-01-01T00:00:00Z", false),
      dok(j, "2", "2030-02-01T00:00:00Z", false),
    ]);
    const s = statusPersetujuanLegal(d, setuju("1"), SEKARANG);
    expect(s[0]?.wajibSejak).toBeNull();
    expect(sudahSetujuSemuaLegal(s)).toBe(true);
  });

  it("batas tepat: dokumen berlaku_mulai = sekarang sudah berlaku", () => {
    const d = [
      dok(SK, "1", "2030-06-01T00:00:00Z", true),
      dok(KP, "1", "2030-01-01T00:00:00Z", true),
    ];
    const s = statusPersetujuanLegal(d, new Set(), SEKARANG);
    expect(s[0]?.berlaku?.versi).toBe("1");
  });
});

describe("cekVersiDisetujui", () => {
  const s = statusPersetujuanLegal(SEMUA, new Set(), SEKARANG);
  it("hanya versi yang berlaku sekarang", () => {
    expect(cekVersiDisetujui(s, SK, "3")).toMatchObject({ ok: true });
    expect(cekVersiDisetujui(s, SK, "2")).toEqual({
      ok: false,
      alasan: "VERSI_BUKAN_YANG_BERLAKU",
    });
    expect(cekVersiDisetujui(s, SK, "4")).toEqual({
      ok: false,
      alasan: "VERSI_BUKAN_YANG_BERLAKU",
    });
  });
  it("dokumen belum ada", () => {
    const kosong = statusPersetujuanLegal([], new Set(), SEKARANG);
    expect(cekVersiDisetujui(kosong, KP, "1")).toEqual({ ok: false, alasan: "DOKUMEN_BELUM_ADA" });
  });
});
