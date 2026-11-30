import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { uraiMarkdown, uraiSebaris } from "./markdown";

const baca = (n: string) =>
  readFileSync(new URL(`../../../../docs/legal/${n}`, import.meta.url), "utf8");

describe("uraiSebaris", () => {
  it("tebal, miring, dan teks biasa", () => {
    expect(uraiSebaris("a **b** c *d*")).toEqual([
      { teks: "a " },
      { teks: "b", tebal: true },
      { teks: " c " },
      { teks: "d", miring: true },
    ]);
  });
  it("penanda tanpa pasangan & HTML tetap teks apa adanya", () => {
    expect(uraiSebaris("5 * 3 <script>x</script>")).toEqual([{ teks: "5 * 3 <script>x</script>" }]);
  });
});

describe("uraiMarkdown", () => {
  it("judul, paragraf multi-baris, daftar, tabel, garis", () => {
    const b = uraiMarkdown(
      "# J\n\nbaris 1\nbaris 2\n\n1. satu\n2. dua\n\n- a\n- b\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\n---\nakhir",
    );
    expect(b.map((x) => x.jenis)).toEqual([
      "judul",
      "paragraf",
      "daftar",
      "daftar",
      "tabel",
      "garis",
      "paragraf",
    ]);
    expect(b[1]).toEqual({
      jenis: "paragraf",
      baris: [[{ teks: "baris 1" }], [{ teks: "baris 2" }]],
    });
    expect(b[2]).toMatchObject({ bernomor: true });
    expect(b[3]).toMatchObject({ bernomor: false });
    expect(b[4]).toMatchObject({
      kepala: [[{ teks: "x" }], [{ teks: "y" }]],
      isi: [[[{ teks: "1" }], [{ teks: "2" }]]],
    });
  });

  it("baris berawalan | tanpa pemisah tabel tidak membuat putaran tanpa akhir", () => {
    expect(uraiMarkdown("| bukan tabel\nlanjut")).toEqual([
      { jenis: "paragraf", baris: [[{ teks: "| bukan tabel" }], [{ teks: "lanjut" }]] },
    ]);
  });

  it.each(["syarat-ketentuan.md", "kebijakan-privasi.md"])(
    "dokumen asli %s terurai tanpa kehilangan kata",
    (n) => {
      const md = baca(n);
      const blok = uraiMarkdown(md);
      expect(blok[0]).toMatchObject({ jenis: "judul", level: 1 });
      const teks = JSON.stringify(blok);
      // Setiap kata (tanpa tanda markdown) muncul di hasil.
      const kata = md
        .replace(/[#*|]/g, " ")
        .split(/\s+/)
        .filter((k) => k.length > 3 && !/^-+$/.test(k) && !/^\d+\.$/.test(k));
      for (const k of kata) expect(teks).toContain(k.replace(/"/g, '\\"'));
    },
  );
});
