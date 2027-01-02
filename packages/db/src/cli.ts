// CLI @nekat/db. URL database dari environment (tidak pernah dicetak).
//   node dist/cli.js migrasi
//     memakai DATABASE_URL_MIGRASI (role pemilik/DDL, mis. nekat_migrator) bila diisi, selain itu DATABASE_URL.
//   node dist/cli.js siapkan-peran [--cetak] [--alihkan-pemilik] [--tanpa-skema-antrean]   (T-056)
//     Buat/selaraskan role nekat_migrator & nekat_app (idempoten). Koneksi: DATABASE_URL_ADMIN (superuser /
//     pemilik database ber-CREATEROLE) bila diisi, selain itu DATABASE_URL. Password opsional dari
//     NEKAT_MIGRATOR_SANDI / NEKAT_APP_SANDI (kosong → role baru NOLOGIN, role lama tidak diubah).
//     --cetak               cetak SQL saja (tanpa password), tidak menyambung ke database
//     --alihkan-pemilik     alihkan pemilik objek public → nekat_migrator, skema antrean → nekat_app
//     --tanpa-skema-antrean jangan buat skema pg-boss `pgboss` milik nekat_app
//   Panduan: docs/panduan/peran-database.md.
//   node dist/cli.js seed
//   node dist/cli.js sinkron-lokasi [--config <path>] [--kering] [--izinkan-uji] [--paksa]   (T-015b)
//     --config       default: $LOKASI_CONFIG atau config/lokasi.json (relatif ke direktori kerja)
//     --kering       pratinjau: tampilkan rencana perubahan, tidak menulis apa pun
//     --izinkan-uji  izinkan config bertanda "uji": true (koordinat fiktif; staging/uji saja)
//     --paksa        lepas/pindah gudang walau masih ada slot DIBUKA / grup belum final / pesanan individu
//                    berjalan / paket belum selesai (Z-03; dicatat)
//   Env MULTI_GUDANG_AKTIF (T-078a, F2-30): selain "true", config dengan > 1 gudang ditolak (tidak bisa --paksa).
//   Exit 1 bila gagal atau (mode kering) ada konflik yang akan menolak sinkron.
//   node dist/cli.js periksa-multi-gudang   (T-078a, pra-cek baca-saja sebelum deploy T-078a/T-079/T-080a/T-080b)
//     Melaporkan hitungan & id (tanpa PII) pelanggaran aturan multi-gudang. Tidak menulis apa pun. Exit 1 bila ada
//     temuan.
//   node dist/cli.js muat-legal [--folder <path>] [--kering] [--izinkan-draf]   (T-017)
//     --folder        default: $LEGAL_DIR atau docs/legal (berisi versi.json; relatif ke direktori kerja)
//     --kering        pratinjau, tidak menulis apa pun
//     --izinkan-draf  izinkan entri `draf: true` (dev/staging saja; production menunggu SK-02)
//   Idempoten: versi yang sudah ada (hash & tanggal sama) dilewati. Konflik → tidak ada yang ditulis, exit 1.
//   Versi pengganti wajib berlaku ≥ jam DB + LEGAL_JEDA_MINIMAL_MENIT (bawaan 5, 1–10080).
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { bacaKonfigLokasi } from "@nekat/shared";
import { buatDb, jalankanMigrasi } from "./koneksi.js";
import { bacaDokumenLegal } from "./legal/manifes.js";
import { appMasihBisaTulisJurnal, siapkanPeran, sqlSiapkanPeran, type OpsiPeran } from "./peran.js";
import { muatDokumenLegal } from "./repo/persetujuan-legal.js";
import { jalankanSeed } from "./seed.js";
import {
  adaPelanggaranMultiGudang,
  periksaMultiGudang,
  teksTemuanMultiGudang,
} from "./periksa-multi-gudang.js";
import {
  bacaMultiGudangAktif,
  ENV_MULTI_GUDANG,
  sidikIsiKonfig,
  sinkronLokasi,
  teksPerubahanLokasi,
} from "./sinkron-lokasi.js";

const PEMAKAIAN =
  "Pemakaian: cli.js migrasi | seed | siapkan-peran [--cetak] [--alihkan-pemilik] [--tanpa-skema-antrean]" +
  " | sinkron-lokasi [--config <path>] [--kering] [--izinkan-uji] [--paksa]" +
  " | periksa-multi-gudang" +
  " | muat-legal [--folder <path>] [--kering] [--izinkan-draf]";

const [perintah, ...sisa] = process.argv.slice(2);

if (
  perintah !== "migrasi" &&
  perintah !== "seed" &&
  perintah !== "siapkan-peran" &&
  perintah !== "sinkron-lokasi" &&
  perintah !== "periksa-multi-gudang" &&
  perintah !== "muat-legal"
) {
  console.error(PEMAKAIAN);
  process.exit(1);
}

const isiEnv = (n: string) => {
  const v = process.env[n];
  return v === undefined || v === "" ? undefined : v;
};
// T-056: migrasi boleh memakai role terpisah (pemilik/DDL); perintah lain memakai role aplikasi.
const namaEnvUrl =
  perintah === "migrasi" && isiEnv("DATABASE_URL_MIGRASI")
    ? "DATABASE_URL_MIGRASI"
    : perintah === "siapkan-peran" && isiEnv("DATABASE_URL_ADMIN")
      ? "DATABASE_URL_ADMIN"
      : "DATABASE_URL";
const url = isiEnv(namaEnvUrl);

let argPeran: { cetak: boolean; opsi: OpsiPeran } | null = null;
if (perintah === "siapkan-peran") {
  try {
    const { values } = parseArgs({
      args: sisa,
      options: {
        cetak: { type: "boolean", default: false },
        "alihkan-pemilik": { type: "boolean", default: false },
        "tanpa-skema-antrean": { type: "boolean", default: false },
        database: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    });
    const database =
      values.database ?? (url ? decodeURIComponent(new URL(url).pathname.slice(1)) : "");
    if (!database) throw new Error("nama database tidak diketahui (isi URL atau --database)");
    argPeran = {
      cetak: values.cetak,
      opsi: {
        database,
        alihkanPemilik: values["alihkan-pemilik"],
        ...(values["tanpa-skema-antrean"] ? { skemaAntrean: null } : {}),
        // --cetak tidak pernah mencetak password.
        ...(values.cetak
          ? {}
          : { sandiApp: isiEnv("NEKAT_APP_SANDI"), sandiMigrator: isiEnv("NEKAT_MIGRATOR_SANDI") }),
      },
    };
  } catch (e) {
    console.error(`${(e as Error).message}\n${PEMAKAIAN}`);
    process.exit(1);
  }
  if (argPeran.cetak) {
    for (const s of sqlSiapkanPeran(argPeran.opsi)) console.log(`${s};`);
    process.exit(0);
  }
}

if (!url) {
  console.error(`${namaEnvUrl} belum diatur.`);
  process.exit(1);
}

let argSinkron: { config: string; kering: boolean; izinkanUji: boolean; paksa: boolean } | null =
  null;
if (perintah === "sinkron-lokasi") {
  try {
    const { values } = parseArgs({
      args: sisa,
      options: {
        config: { type: "string" },
        kering: { type: "boolean", default: false },
        "izinkan-uji": { type: "boolean", default: false },
        paksa: { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: false,
    });
    argSinkron = {
      config: values.config ?? process.env["LOKASI_CONFIG"] ?? "config/lokasi.json",
      kering: values.kering,
      izinkanUji: values["izinkan-uji"],
      paksa: values.paksa,
    };
  } catch (e) {
    console.error(`${(e as Error).message}\n${PEMAKAIAN}`);
    process.exit(1);
  }
}

let argLegal: { folder: string; kering: boolean; izinkanDraf: boolean; jedaMenit: number } | null =
  null;
if (perintah === "muat-legal") {
  try {
    const { values } = parseArgs({
      args: sisa,
      options: {
        folder: { type: "string" },
        kering: { type: "boolean", default: false },
        "izinkan-draf": { type: "boolean", default: false },
      },
      strict: true,
      allowPositionals: false,
    });
    const jedaTeks = process.env["LEGAL_JEDA_MINIMAL_MENIT"] ?? "";
    const jedaMenit = jedaTeks === "" ? 5 : Number(jedaTeks);
    if (!Number.isInteger(jedaMenit) || jedaMenit < 1 || jedaMenit > 10_080) {
      throw new Error("LEGAL_JEDA_MINIMAL_MENIT harus bilangan bulat 1–10080");
    }
    argLegal = {
      jedaMenit,
      folder: values.folder ?? process.env["LEGAL_DIR"] ?? "docs/legal",
      kering: values.kering,
      izinkanDraf: values["izinkan-draf"],
    };
  } catch (e) {
    console.error(`${(e as Error).message}\n${PEMAKAIAN}`);
    process.exit(1);
  }
}

const db = buatDb(url);
try {
  if (perintah === "migrasi") {
    await jalankanMigrasi(db);
    console.log(`Migrasi selesai (${namaEnvUrl}).`);
    if (await appMasihBisaTulisJurnal(db.$client)) {
      console.warn(
        "PERINGATAN: role nekat_app masih punya hak atas __drizzle_migrations. Jalankan `cli.js siapkan-peran` lagi.",
      );
    }
  } else if (argPeran) {
    await siapkanPeran(db.$client, argPeran.opsi);
    console.log(
      `Role siap di database ${argPeran.opsi.database}. Jalankan ulang perintah ini setelah migrasi pertama.`,
    );
  } else if (perintah === "seed") {
    await jalankanSeed(db);
    console.log("Seed selesai.");
  } else if (argLegal) {
    const dokumen = await bacaDokumenLegal(argLegal.folder);
    const hasil = await muatDokumenLegal(db, dokumen, {
      kering: argLegal.kering,
      izinkanDraf: argLegal.izinkanDraf,
      jedaMinimalMs: argLegal.jedaMenit * 60_000,
    });
    const awalan = hasil.kering ? "[kering] " : "";
    for (const d of hasil.sudahAda) console.log(`${awalan}sudah ada: ${d}`);
    for (const d of hasil.ditambah)
      console.log(`${awalan}${hasil.kering ? "akan ditambah" : "ditambah"}: ${d}`);
    for (const k of hasil.konflik) console.log(`${awalan}KONFLIK: ${k}`);
    if (hasil.konflik.length > 0) {
      console.log(`${awalan}Muat dokumen legal DITOLAK: tidak ada yang ditulis.`);
      process.exitCode = 1;
    } else {
      console.log(
        `${awalan}Muat dokumen legal: ${String(hasil.ditambah.length)} versi baru${hasil.kering ? " (belum diterapkan)" : " dimuat & dicatat di log_audit"}.`,
      );
    }
  } else if (perintah === "periksa-multi-gudang") {
    const h = await periksaMultiGudang(db);
    for (const baris of teksTemuanMultiGudang(h)) console.log(baris);
    if (adaPelanggaranMultiGudang(h)) process.exitCode = 1;
  } else if (argSinkron) {
    const isi = await readFile(argSinkron.config, "utf8");
    const konfig = bacaKonfigLokasi(JSON.parse(isi) as unknown);
    const hasil = await sinkronLokasi(db, konfig, {
      kering: argSinkron.kering,
      izinkanUji: argSinkron.izinkanUji,
      paksa: argSinkron.paksa,
      sidikKonfig: sidikIsiKonfig(isi),
      multiGudangAktif: bacaMultiGudangAktif(process.env[ENV_MULTI_GUDANG]),
    });
    const awalan = hasil.kering ? "[kering] " : "";
    for (const p of hasil.perubahan) console.log(awalan + teksPerubahanLokasi(p));
    if (hasil.kering) {
      for (const g of hasil.ringkasGudang) {
        console.log(
          `${awalan}gudang ${g.kode}: zona ${g.zona.join(", ") || "-"}; ${String(g.langkah)} langkah`,
        );
      }
    }
    for (const w of hasil.peringatan) console.log(`${awalan}PERINGATAN: ${w}`);
    if (hasil.grupBelumTerbitDiGudangDilepas > 0 && (hasil.kering || argSinkron.paksa)) {
      console.log(
        `${awalan}PERINGATAN: ${String(hasil.grupBelumTerbitDiGudangDilepas)} grup belum terbit tagihan di gudang ` +
          `yang dilepas akan ditolak GUDANG_NONAKTIF dan dibatalkan J-04 berikutnya (tanpa uang bergerak, MG-02).`,
      );
    }
    for (const k of hasil.konflik) console.log(`${awalan}KONFLIK: ${k}`);
    for (const k of hasil.konflikPemakaian) {
      const label = argSinkron.paksa ? "DIPAKSA" : "KONFLIK (bisa --paksa)";
      console.log(`${awalan}${label}: ${k}`);
    }
    const ditolak =
      hasil.konflik.length > 0 || (hasil.konflikPemakaian.length > 0 && !argSinkron.paksa);
    if (hasil.kering && ditolak) {
      console.log(`${awalan}Sinkron akan DITOLAK karena konflik di atas.`);
      process.exitCode = 1;
    }
    console.log(
      hasil.perubahan.length === 0
        ? `${awalan}Sinkron lokasi: DB sudah sesuai ${argSinkron.config}.`
        : `${awalan}Sinkron lokasi: ${hasil.perubahan.length} perubahan${hasil.kering ? " (belum diterapkan)" : " diterapkan & dicatat di log_audit"}.`,
    );
  }
} catch (e) {
  console.error(`Gagal: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.$client.end();
}
