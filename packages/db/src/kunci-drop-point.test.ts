// T-078a (ADR-0002 §5 butir 2, aturan tetap; catatan reviewer T-077): transaksi grup/pesanan TIDAK PERNAH mengambil
// kunci baris (FOR SHARE / FOR UPDATE / FOR NO KEY UPDATE / FOR KEY SHARE) pada `drop_point`. Drop point dibaca
// tanpa kunci; hanya FOR KEY SHARE lewat pemeriksaan FK. Gabung memegang `gudang` FOR SHARE tanpa zona: kunci baris
// `drop_point` di sana bisa saling menunggu dengan sinkron lokasi (drop point FOR NO KEY UPDATE → tunggu gudang).
// Pagar statis atas sumber repo transaksi grup/pesanan (bukan sinkron lokasi, yang memang mengunci drop point).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const REPO_GRUP_PESANAN = [
  "repo/grup.ts",
  "repo/checkout.ts",
  "repo/pesanan-individu.ts",
  "repo/kunci-gudang.ts",
  "repo/terbit-otomatis.ts",
  "repo/minta-batal-anggota.ts",
];

/** Rantai drizzle yang memilih dari `dropPoint` lalu memanggil `.for(` sebelum pernyataan berakhir. */
const POLA_DRIZZLE = /\.from\(\s*dropPoint\s*\)(?:(?!;)[\s\S])*?\.for\(/g;
/** SQL mentah: FROM/JOIN drop_point … FOR <kunci> dalam satu literal template. */
const POLA_SQL =
  /`[^`]*\b(?:FROM|JOIN)\s+"?drop_point"?\b[^`]*\bFOR\s+(?:NO\s+KEY\s+UPDATE|KEY\s+SHARE|SHARE|UPDATE)\b[^`]*`/gi;

function temuanKunciDropPoint(sumber: string): string[] {
  return [...(sumber.match(POLA_DRIZZLE) ?? []), ...(sumber.match(POLA_SQL) ?? [])];
}

describe("aturan tetap: tanpa kunci baris drop_point di transaksi grup/pesanan (T-078a)", () => {
  it("pola mendeteksi pelanggaran (kontrol positif) dan tidak salah tangkap baca tanpa kunci", () => {
    expect(
      temuanKunciDropPoint(
        `await tx.select({ id: dropPoint.id }).from(dropPoint).where(x).for("share");`,
      ),
    ).toHaveLength(1);
    expect(
      temuanKunciDropPoint("sql`SELECT id FROM drop_point WHERE id = ${x} FOR UPDATE`"),
    ).toHaveLength(1);
    expect(
      temuanKunciDropPoint("sql`SELECT d.id FROM grup g JOIN drop_point d ON true FOR SHARE OF g`"),
    ).toHaveLength(1);
    expect(
      temuanKunciDropPoint(
        `const [d] = await tx.select({ id: dropPoint.id }).from(dropPoint).where(eq(dropPoint.aktif, true));\nawait tx.select().from(alamat).for("share");`,
      ),
    ).toEqual([]);
  });

  it.each(REPO_GRUP_PESANAN)("%s tidak mengunci drop_point", (berkas) => {
    const sumber = readFileSync(new URL(`./${berkas}`, import.meta.url), "utf8");
    expect(temuanKunciDropPoint(sumber)).toEqual([]);
  });
});
