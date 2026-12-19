// Pagar urutan migrasi (T-039 putaran 1): jurnal drizzle wajib idx berurutan, `when` naik ketat, tag cocok
// dengan berkas .sql. Migrator drizzle melewati migrasi ber-`when` lebih kecil dari yang sudah diterapkan.
import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bacaJurnalMigrasi, FOLDER_MIGRASI, periksaJurnalMigrasi } from "./koneksi.js";

describe("jurnal migrasi", () => {
  it("jurnal repo sah: idx berurutan, when naik ketat, setiap .sql punya entri", () => {
    const berkas = readdirSync(FOLDER_MIGRASI).filter((f) => f.endsWith(".sql"));
    expect(periksaJurnalMigrasi(bacaJurnalMigrasi(), berkas)).toEqual([]);
  });

  it("mendeteksi when tidak naik, idx loncat, tag salah, berkas tanpa entri", () => {
    const e = [
      { idx: 0, when: 10, tag: "0000_a" },
      { idx: 2, when: 30, tag: "0002_c" },
      { idx: 2, when: 20, tag: "0001_b" },
    ];
    const m = periksaJurnalMigrasi(e, ["0000_a.sql", "0002_c.sql", "0003_d.sql"]);
    expect(m.some((x) => x.includes("idx 2 pada posisi 1"))).toBe(true);
    expect(m.some((x) => x.includes("when 0001_b"))).toBe(true);
    expect(m.some((x) => x.includes("tag 0001_b"))).toBe(true);
    expect(m.some((x) => x.includes("0001_b.sql tidak ada"))).toBe(true);
    expect(m.some((x) => x.includes("0003_d.sql tidak ada di jurnal"))).toBe(true);
  });
});
