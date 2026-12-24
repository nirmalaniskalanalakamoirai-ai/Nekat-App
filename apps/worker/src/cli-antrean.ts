// T-056: pasang/migrasikan skema antrean pg-boss sebagai role PEMILIK (langkah deploy setelah `cli.js migrasi`).
//   node dist/cli-antrean.js migrasi
// URL: DATABASE_URL_MIGRASI (nekat_migrator) bila diisi, selain itu DATABASE_URL (dev lokal). Tidak dicetak.
import { pasangSkemaAntrean } from "./worker.js";

const [perintah] = process.argv.slice(2);
if (perintah !== "migrasi") {
  console.error("Pemakaian: cli-antrean.js migrasi");
  process.exit(1);
}
const isi = (n: string) => {
  const v = process.env[n];
  return v === undefined || v === "" ? undefined : v;
};
const namaEnv = isi("DATABASE_URL_MIGRASI") ? "DATABASE_URL_MIGRASI" : "DATABASE_URL";
const url = isi(namaEnv);
if (!url) {
  console.error(`${namaEnv} belum diatur.`);
  process.exit(1);
}
try {
  await pasangSkemaAntrean(url);
  console.log(`Skema antrean pg-boss siap (${namaEnv}).`);
} catch (e) {
  console.error(`Gagal: ${(e as Error).message}`);
  process.exitCode = 1;
}
