// T-069: use case katalog dipindah ke @nekat/db (`packages/db/src/layanan/katalog.ts`) agar worker J-04 menyusun
// snapshot katalog penerbitan dengan kode yang SAMA. Modul ini hanya mengekspor ulang.
export { LayananKatalog, type OpsiLayananKatalog } from "@nekat/db";
