// TMP-I-25 (T-087, T-086 §10.5): pagar CI `scripts/cek-flag-tempo.js` dengan fixture berkas sementara.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const SKRIP = fileURLToPath(new URL("../../../scripts/cek-flag-tempo.js", import.meta.url));
const REPO = fileURLToPath(new URL("../../../", import.meta.url));

function jalankan(akar: string): { kode: number; keluaran: string } {
  try {
    const keluaran = execFileSync(process.execPath, [SKRIP, "--akar", akar], {
      encoding: "utf8",
      stdio: "pipe",
    });
    return { kode: 0, keluaran };
  } catch (e) {
    const x = e as { status: number; stderr: string };
    return { kode: x.status, keluaran: x.stderr };
  }
}

describe("TMP-I-25 pagar CI cek-flag-tempo", () => {
  const folder: string[] = [];
  const fixture = (berkas: Record<string, string>) => {
    const akar = mkdtempSync(join(tmpdir(), "cek-flag-tempo-"));
    folder.push(akar);
    for (const [p, isi] of Object.entries(berkas)) {
      const penuh = join(akar, p);
      mkdirSync(join(penuh, ".."), { recursive: true });
      writeFileSync(penuh, isi);
    }
    return akar;
  };
  afterEach(() => {
    for (const f of folder.splice(0)) rmSync(f, { recursive: true, force: true });
  });

  it("migrasi yang menyalakan flag → keluar ≠ 0 dan menyebut berkasnya", () => {
    const akar = fixture({
      "packages/db/migrasi/9999_nyala.sql": `UPDATE konfigurasi\n  SET nilai = 'true'::jsonb\n WHERE kunci = 'tempo.aktif';\n`,
    });
    const h = jalankan(akar);
    expect(h.kode).not.toBe(0);
    expect(h.keluaran).toContain("packages/db/migrasi/9999_nyala.sql:3");
  });

  it("config / kode non-tes lewat konstanta → gagal; berkas *.test.ts / *.test-util.ts dikecualikan", () => {
    expect(jalankan(fixture({ "config/tempo.json": `{ "tempo.aktif": true }` })).kode).not.toBe(0);
    expect(
      jalankan(fixture({ "apps/api/src/x.ts": `await setel(KUNCI_TEMPO_AKTIF, true);` })).kode,
    ).not.toBe(0);
    const bersih = fixture({
      "packages/db/src/a.test-util.ts": `await f.setKonfig("tempo.aktif", true);`,
      "packages/db/src/b.test.ts": `await f.setKonfig("tempo.aktif", true);`,
      "packages/db/migrasi/0001.sql": `INSERT INTO konfigurasi VALUES ('tempo.aktif', 'false'::jsonb);`,
    });
    expect(jalankan(bersih)).toMatchObject({ kode: 0 });
  });

  it("repo saat ini bersih", () => {
    expect(jalankan(REPO)).toMatchObject({ kode: 0 });
  });
});
