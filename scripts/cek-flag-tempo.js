// Pagar CI `cek-flag-tempo` (T-087, docs/spec/T-086-tempo.md §10.5 lapis DB & CI).
//
// Tempo E1 tidak boleh dinyalakan oleh migrasi, seed, konfigurasi, atau kode non-tes. Skrip ini gagal (exit 1) bila
// ada berkas yang menyebut kunci flag tempo (literal `tempo.aktif` atau konstanta `KUNCI_TEMPO_AKTIF`) dengan kata
// `true` dalam jarak JENDELA baris. Pengecualian HANYA berkas tes: `*.test.ts` dan `*.test-util.ts`.
// Pola sengaja kasar (lebih baik positif palsu yang ditinjau manusia daripada flag menyala diam-diam): kode yang
// hanya MEMBACA flag tidak boleh menulis kata itu di dekat kuncinya.
//
// Pemakaian: node scripts/cek-flag-tempo.js [--akar <folder>]   (bawaan: akar repo)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const JENDELA = 3;
const POLA_KUNCI = /tempo\.aktif|KUNCI_TEMPO_AKTIF/;
const POLA_NYALA = /\btrue\b/i;
const EKSTENSI = /\.(ts|tsx|js|mjs|cjs|sql|json|ya?ml|env)$|\.env(\..+)?$/;
const PENGECUALIAN = /\.test\.ts$|\.test-util\.ts$/;
const LEWATI_FOLDER = new Set(["node_modules", "dist", ".git", "coverage", "playwright-report"]);

const argumen = process.argv.slice(2);
const iAkar = argumen.indexOf("--akar");
const akar =
  iAkar >= 0 && argumen[iAkar + 1]
    ? argumen[iAkar + 1]
    : fileURLToPath(new URL("..", import.meta.url));

/** Folder yang dipindai: migrasi, seed, config, dan kode sumber app/paket. */
function daftarAkarPindai() {
  const hasil = [join(akar, "packages", "db", "migrasi"), join(akar, "config")];
  for (const induk of ["apps", "packages"]) {
    let isi;
    try {
      isi = readdirSync(join(akar, induk));
    } catch {
      continue;
    }
    for (const n of isi) hasil.push(join(akar, induk, n, "src"));
  }
  return hasil;
}

function* jelajah(folder) {
  let isi;
  try {
    isi = readdirSync(folder);
  } catch {
    return;
  }
  for (const n of isi) {
    if (LEWATI_FOLDER.has(n)) continue;
    const p = join(folder, n);
    const st = statSync(p);
    if (st.isDirectory()) yield* jelajah(p);
    else if (EKSTENSI.test(n)) yield p;
  }
}

const temuan = [];
for (const a of daftarAkarPindai()) {
  for (const berkas of jelajah(a)) {
    if (PENGECUALIAN.test(berkas)) continue;
    const baris = readFileSync(berkas, "utf8").split(/\r?\n/);
    baris.forEach((b, i) => {
      if (!POLA_KUNCI.test(b)) return;
      const dari = Math.max(0, i - JENDELA);
      const sampai = Math.min(baris.length - 1, i + JENDELA);
      for (let j = dari; j <= sampai; j++) {
        if (POLA_NYALA.test(baris[j] ?? "")) {
          temuan.push(`${relative(akar, berkas).split(sep).join("/")}:${i + 1}`);
          return;
        }
      }
    });
  }
}

if (temuan.length > 0) {
  console.error("cek-flag-tempo: flag tempo tampak dinyalakan di luar berkas tes:");
  for (const t of temuan) console.error(`  ${t}`);
  console.error(
    "Tempo hanya dinyalakan owner lewat tab Gerbang (T-086 §10.5). Tes: pakai *.test-util.ts.",
  );
  process.exit(1);
}
console.log("cek-flag-tempo: bersih");
