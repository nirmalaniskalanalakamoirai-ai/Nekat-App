import { describe, expect, it } from "vitest";
import { JENIS_LEGAL, SLUG_LEGAL, slugDariJenisLegal, TEKS_PERSETUJUAN_WAJIB } from "./legal.js";

// Kesamaan TEKS_PERSETUJUAN_WAJIB dengan docs/legal/kebijakan-privasi.md diuji di
// packages/db/src/legal/manifes.test.ts (paket ini tanpa modul Node).

describe("slug legal", () => {
  it("dua arah konsisten untuk semua jenis", () => {
    for (const j of JENIS_LEGAL) expect(SLUG_LEGAL[slugDariJenisLegal(j)]).toBe(j);
    expect(Object.keys(SLUG_LEGAL)).toHaveLength(JENIS_LEGAL.length);
  });

  it("teks persetujuan wajib tidak kosong dan tanpa kotak centang", () => {
    expect(TEKS_PERSETUJUAN_WAJIB.length).toBeGreaterThan(20);
    expect(TEKS_PERSETUJUAN_WAJIB).not.toContain("☐");
  });
});
