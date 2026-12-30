#!/usr/bin/env node
// Penjalan E2E lajur A (T-043, docs/test/rencana-tes.md §1 L4, RT-05). Dipanggil lewat `pnpm e2e`.
//
// Dua mode:
//   1. PAKAI ULANG tumpukan yang sudah jalan: isi E2E_BASE_URL + E2E_DATABASE_URL (+ E2E_DEV_OTP_TOKEN bila
//      API memakai DEV_OTP_TOKEN). Hanya Playwright yang dijalankan.
//   2. NYALAKAN tumpukan sendiri (bawaan), urutan sama dengan scripts/codespace-mulai.sh:
//      PostgreSQL → migrasi → seed → sinkron lokasi (uji) → muat legal (draf) → API + worker + web.
//      - PostgreSQL: E2E_PG_ADMIN_URL (mis. service container CI) → database baru `nekat_e2e_<acak>`;
//        kosong → initdb PostgreSQL 16 sekali pakai di direktori tmp, port acak (dihapus setelah selesai).
//      - Butuh hasil `pnpm build` (dist/ api, worker, db; apps/web/dist). `--build` = build dulu.
//      - Semua kunci dibuat ACAK per run (bukan rahasia, tidak dicetak). Gateway pembayaran: `palsu`.
//
// `--tumpukan-saja`: nyalakan tumpukan, cetak env untuk mode 1 (ke berkas test-results/tumpukan/env.sh, izin
// 600), lalu tunggu Ctrl+C. Berguna untuk menulis/men-debug tes: `pnpm e2e --tumpukan-saja` di satu terminal,
// lalu `. apps/e2e/test-results/tumpukan/env.sh && pnpm --filter @nekat/e2e test --ui` di terminal lain.
//
// Argumen lain diteruskan apa adanya ke `playwright test` (mis. `pnpm e2e -- --repeat-each=10`).
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  chownSync,
  writeFileSync,
  openSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const DIR_E2E = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolve(DIR_E2E, "../..");
const DIR_LOG = join(DIR_E2E, "test-results", "tumpukan");
const PG_BIN = process.env["E2E_PG_BIN"] ?? "/usr/lib/postgresql/16/bin";

const argumen = process.argv.slice(2).filter((a) => a !== "--");
const perluBuild = argumen.includes("--build");
const tumpukanSaja = argumen.includes("--tumpukan-saja");
const argPlaywright = argumen.filter((a) => a !== "--build" && a !== "--tumpukan-saja");

const anak = [];
const pembersih = [];
let sedangBerhenti = false;

const log = (pesan) => process.stdout.write(`[e2e] ${pesan}\n`);
const acak = (byte) => randomBytes(byte).toString("base64");

function portBebas() {
  return new Promise((ok, gagal) => {
    const s = createServer();
    s.unref();
    s.on("error", gagal);
    s.listen(0, "127.0.0.1", () => {
      const alamat = s.address();
      s.close(() => {
        ok(typeof alamat === "object" && alamat ? alamat.port : 0);
      });
    });
  });
}

function jalankanSinkron(perintah, args, opsi = {}) {
  const r = spawnSync(perintah, args, { stdio: "inherit", cwd: ROOT, ...opsi });
  if (r.status !== 0) {
    throw new Error(`perintah gagal (${String(r.status)}): ${perintah} ${args.join(" ")}`);
  }
}

/** Proses latar; log ke test-results/tumpukan/<nama>.log (ikut diunggah CI saat gagal). */
function jalankanLatar(nama, perintah, args, env, cwd = ROOT) {
  mkdirSync(DIR_LOG, { recursive: true });
  const fd = openSync(join(DIR_LOG, `${nama}.log`), "a");
  const p = spawn(perintah, args, { cwd, env, stdio: ["ignore", fd, fd] });
  p.on("exit", (kode, sinyal) => {
    if (!sedangBerhenti) {
      log(
        `✗ proses ${nama} berhenti (${String(kode ?? sinyal)}); lihat ${join(DIR_LOG, `${nama}.log`)}`,
      );
    }
  });
  anak.push({ nama, p });
  return p;
}

async function tungguHttp(nama, url, maksDetik = 90) {
  const batas = Date.now() + maksDetik * 1000;
  let galat = "";
  while (Date.now() < batas) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (r.ok) {
        log(`✓ ${nama} siap (${url})`);
        return;
      }
      galat = `HTTP ${String(r.status)}`;
    } catch (e) {
      galat = e instanceof Error ? e.message : String(e);
    }
    // Menunggu proses start (bukan menunggu jam di dalam tes); jeda poll pendek.
    await new Promise((ok) => setTimeout(ok, 250));
  }
  throw new Error(`${nama} tidak siap dalam ${String(maksDetik)} dtk (${galat})`);
}

async function tungguPg(url, maksDetik = 30) {
  const batas = Date.now() + maksDetik * 1000;
  while (Date.now() < batas) {
    const r = spawnSync(join(PG_BIN, "pg_isready"), ["-d", url], { stdio: "ignore" });
    if (r.status === 0) return;
    await new Promise((ok) => setTimeout(ok, 250));
  }
  throw new Error("PostgreSQL tidak siap");
}

/** PostgreSQL 16 sekali pakai (initdb di tmp, port acak). Root → dijalankan sebagai user postgres. */
async function nyalakanPgLokal() {
  if (!existsSync(join(PG_BIN, "initdb"))) {
    throw new Error(
      `initdb tidak ditemukan di ${PG_BIN}. Isi E2E_PG_BIN, atau E2E_PG_ADMIN_URL ke PostgreSQL yang sudah jalan.`,
    );
  }
  const dir = mkdtempSync(join(tmpdir(), "nekat-e2e-pg-"));
  const data = join(dir, "data");
  const port = await portBebas();
  const root = process.getuid?.() === 0;
  const sebagai = (args) =>
    root ? ["runuser", ["-u", "postgres", "--", ...args]] : [args[0], args.slice(1)];
  if (root) chownSync(dir, Number(spawnSync("id", ["-u", "postgres"]).stdout.toString().trim()), 0);
  const [c1, a1] = sebagai([
    join(PG_BIN, "initdb"),
    "-D",
    data,
    "-U",
    "postgres",
    "--auth=trust",
    "--encoding=UTF8",
    "--locale=C",
  ]);
  jalankanSinkron(c1, a1, { stdio: "ignore" });
  const [c2, a2] = sebagai([
    join(PG_BIN, "pg_ctl"),
    "-D",
    data,
    "-l",
    join(dir, "pg.log"),
    "-w",
    "-o",
    `-p ${String(port)} -k ${dir} -c listen_addresses=127.0.0.1 -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c max_connections=200`,
    "start",
  ]);
  jalankanSinkron(c2, a2, { stdio: "ignore" });
  pembersih.push(() => {
    const [c3, a3] = sebagai([join(PG_BIN, "pg_ctl"), "-D", data, "-m", "immediate", "stop"]);
    spawnSync(c3, a3, { stdio: "ignore" });
    rmSync(dir, { recursive: true, force: true });
  });
  const url = `postgres://postgres@127.0.0.1:${String(port)}/postgres`;
  await tungguPg(url);
  log(`✓ PostgreSQL 16 sekali pakai di port ${String(port)}`);
  return url;
}

async function siapkanDb(urlAdmin) {
  const nama = `nekat_e2e_${randomBytes(4).toString("hex")}`;
  const c = new pg.Client({ connectionString: urlAdmin });
  await c.connect();
  try {
    await c.query(`CREATE DATABASE ${nama}`);
  } finally {
    await c.end();
  }
  const u = new URL(urlAdmin);
  u.pathname = `/${nama}`;
  log(`database uji: ${nama}`);
  return u.toString();
}

/**
 * Database uji di PostgreSQL milik orang lain (E2E_PG_ADMIN_URL) dihapus setelah run lokal agar tidak
 * menumpuk. Di CI (service container sekali pakai) dibiarkan. E2E_SIMPAN_DB=1 = simpan untuk debugging.
 */
let dbUntukDihapus = null;

async function hapusDbUji() {
  if (!dbUntukDihapus) return;
  const { urlAdmin, nama } = dbUntukDihapus;
  dbUntukDihapus = null;
  const c = new pg.Client({ connectionString: urlAdmin });
  try {
    await c.connect();
    // WITH (FORCE): koneksi API/worker yang masih menutup diputus (PostgreSQL ≥ 13).
    await c.query(`DROP DATABASE IF EXISTS ${nama} WITH (FORCE)`);
    log(`database uji ${nama} dihapus`);
  } catch (e) {
    log(`database uji ${nama} gagal dihapus: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await c.end().catch(() => undefined);
  }
}

function hentikanSemua() {
  sedangBerhenti = true;
  for (const { p } of anak.reverse()) {
    if (p.exitCode === null) p.kill("SIGTERM");
  }
  for (const f of pembersih.reverse()) {
    try {
      f();
    } catch {
      // pembersihan best effort
    }
  }
}

async function nyalakanTumpukan() {
  for (const berkas of [
    "apps/api/dist/server.js",
    "apps/worker/dist/main.js",
    "packages/db/dist/cli.js",
    "apps/web/dist/index.html",
  ]) {
    if (!existsSync(join(ROOT, berkas))) {
      throw new Error(
        `${berkas} belum ada. Jalankan \`pnpm build\` dulu, atau \`pnpm e2e --build\`.`,
      );
    }
  }
  const urlAdminLuar = process.env["E2E_PG_ADMIN_URL"];
  const urlAdmin = urlAdminLuar || (await nyalakanPgLokal());
  const databaseUrl = await siapkanDb(urlAdmin);
  if (urlAdminLuar && !process.env["CI"] && !process.env["E2E_SIMPAN_DB"]) {
    dbUntukDihapus = { urlAdmin, nama: new URL(databaseUrl).pathname.slice(1) };
  }
  const portApi = await portBebas();
  const portWeb = await portBebas();
  const baseUrl = `http://localhost:${String(portWeb)}`;
  const tokenDev = acak(32);

  // Env setara .env.codespace (scripts/codespace-env.sh), kunci acak per run.
  const envApp = {
    PATH: process.env["PATH"] ?? "",
    HOME: process.env["HOME"] ?? "",
    NODE_ENV: "development",
    TZ: "UTC",
    LOG_LEVEL: "info",
    DATABASE_URL: databaseUrl,
    LOKASI_CONFIG: join(DIR_E2E, "fixtures/lokasi.e2e.json"),
    // T-078a (K7): fixture E2E memuat banyak gudang CABANG → pagar multi-gudang dinyalakan.
    MULTI_GUDANG_AKTIF: "true",
    LEGAL_DIR: "docs/legal",
    INVENTORY_SOURCE: "local",
    WA_MODE: "log",
    PEMBAYARAN_GATEWAY: "palsu",
    PEMBAYARAN_NAMA_MERCHANT: "NEKAT Uji E2E",
    ADMIN_TOTP_KUNCI: acak(32),
    ADMIN_TOTP_KUNCI_VERSI: "1",
    ADMIN_HMAC_KUNCI: acak(32),
    HP_HMAC_KUNCI: acak(32),
    HP_HMAC_KUNCI_VERSI: "1",
    OTP_KODE_KUNCI: acak(32),
    OTP_KODE_KUNCI_VERSI: "1",
    SESI_PEMBELI_KUNCI: acak(32),
    VERSI_HARGA_KUNCI: acak(48),
    KODE_AMBIL_KUNCI: acak(32),
  };
  // Suite opsional @sandbox: gateway Xendit mode test, kunci HANYA dari env runner (tidak ditulis/dicetak).
  const xendit =
    process.env["E2E_XENDIT_SANDBOX"] &&
    process.env["XENDIT_SECRET_KEY"] &&
    process.env["XENDIT_CALLBACK_TOKEN"];
  if (process.env["E2E_XENDIT_SANDBOX"] && !xendit) {
    throw new Error(
      "E2E_XENDIT_SANDBOX=1 butuh XENDIT_SECRET_KEY & XENDIT_CALLBACK_TOKEN (mode test)",
    );
  }
  if (xendit) {
    envApp.PEMBAYARAN_GATEWAY = "xendit";
    envApp.XENDIT_SECRET_KEY = process.env["XENDIT_SECRET_KEY"];
    log("gateway pembayaran: xendit (mode test) untuk suite @sandbox");
  }
  const envApi = {
    ...envApp,
    ...(xendit ? { XENDIT_CALLBACK_TOKEN: process.env["XENDIT_CALLBACK_TOKEN"] } : {}),
    HOST: "127.0.0.1",
    PORT: String(portApi),
    APP_BASE_URL: baseUrl,
    DEV_OTP_TOKEN: tokenDev,
    // Katalog tanpa cache: produk milik tes langsung terlihat (tanpa menunggu umur cache).
    KATALOG_CACHE_DETIK: "0",
    // Batas laju TEKNIS dilonggarkan: semua akun uji datang dari satu IP (127.0.0.1).
    OTP_MAKS_KIRIM_PER_IP_PER_JAM: "10000",
    OTP_MAKS_VERIFIKASI_PER_IP_PER_MENIT: "10000",
    GRUP_BATAS_ENUMERASI_IP_PER_MENIT: "100000",
    GRUP_BATAS_PERMINTAAN_IP_PER_MENIT: "1000000",
    GRUP_BATAS_PERMINTAAN_AKUN_PER_MENIT: "100000",
    GRUP_BATAS_BUAT_AKUN_PER_JAM: "10000",
    // Server web E2E = reverse proxy lokal (meneruskan header apa adanya). Batas laju masuk admin per IP tidak
    // bisa dilonggarkan lewat env (tetap 10/menit), jadi tiap laptop admin uji membawa X-Forwarded-For alamat
    // TEST-NET sendiri (fixtures/admin.ts `contextAdmin`); permintaan pembeli tanpa header tetap 127.0.0.1.
    TRUST_PROXY: "127.0.0.1",
    // T-076 Lingkaran Belanja (F2-33): batas teknis env HANYA UNTUK UJI E2E (angka fiktif, bukan LB-02). Production
    // tidak punya nilai bawaan: diisi manusia saat deploy (kosong = gagal tertutup 503).
    LINGKARAN_MAKS_ANGGOTA: "20",
    LINGKARAN_MAKS_PER_AKUN: "20",
    LINGKARAN_MAKS_ULANG_PER_SLOT: "3",
  };

  log("migrasi, seed, sinkron lokasi (uji), muat legal (draf)");
  const cli = (args) =>
    jalankanSinkron("node", ["packages/db/dist/cli.js", ...args], { env: envApp });
  cli(["migrasi"]);
  cli(["seed"]);
  cli(["sinkron-lokasi", "--config", envApp.LOKASI_CONFIG, "--izinkan-uji"]);
  cli(["muat-legal", "--folder", envApp.LEGAL_DIR, "--izinkan-draf"]);

  jalankanLatar("api", "node", ["apps/api/dist/server.js"], envApi);
  // Worker tidak membaca token dev (least privilege, sama dengan codespace-mulai.sh).
  jalankanLatar("worker", "node", ["apps/worker/dist/main.js"], envApp);
  jalankanLatar("web", "node", [join(DIR_E2E, "scripts/server-web.js")], {
    PATH: envApp.PATH,
    E2E_WEB_PORT: String(portWeb),
    E2E_API_PORT: String(portApi),
    E2E_WEB_DIST: join(ROOT, "apps/web/dist"),
  });
  await tungguHttp("api", `http://127.0.0.1:${String(portApi)}/health`);
  await tungguHttp("web", `${baseUrl}/`);
  await tungguHttp("proxy /api", `${baseUrl}/api/zona`);
  return {
    baseUrl,
    databaseUrl,
    tokenDev,
    adminTotpKunci: envApp.ADMIN_TOTP_KUNCI,
    adminHmacKunci: envApp.ADMIN_HMAC_KUNCI,
  };
}

async function utama() {
  for (const s of ["SIGINT", "SIGTERM"]) {
    process.on(s, () => {
      hentikanSemua();
      void hapusDbUji().finally(() => process.exit(130));
    });
  }
  if (perluBuild) {
    log("pnpm build");
    jalankanSinkron("pnpm", ["build"]);
  }
  let target;
  if (process.env["E2E_BASE_URL"] && process.env["E2E_DATABASE_URL"]) {
    log(`memakai tumpukan yang sudah jalan: ${process.env["E2E_BASE_URL"]}`);
    target = {
      baseUrl: process.env["E2E_BASE_URL"],
      databaseUrl: process.env["E2E_DATABASE_URL"],
      tokenDev: process.env["E2E_DEV_OTP_TOKEN"] ?? "",
      adminTotpKunci: process.env["E2E_ADMIN_TOTP_KUNCI"] ?? "",
      adminHmacKunci: process.env["E2E_ADMIN_HMAC_KUNCI"] ?? "",
    };
  } else {
    target = await nyalakanTumpukan();
  }
  mkdirSync(DIR_LOG, { recursive: true });
  writeFileSync(join(DIR_LOG, "info.txt"), `baseUrl=${target.baseUrl}\n`);
  if (tumpukanSaja) {
    const berkasEnv = join(DIR_LOG, "env.sh");
    writeFileSync(
      berkasEnv,
      [
        `export E2E_BASE_URL='${target.baseUrl}'`,
        `export E2E_DATABASE_URL='${target.databaseUrl}'`,
        `export E2E_DEV_OTP_TOKEN='${target.tokenDev}'`,
        `export E2E_ADMIN_TOTP_KUNCI='${target.adminTotpKunci}'`,
        `export E2E_ADMIN_HMAC_KUNCI='${target.adminHmacKunci}'`,
        "",
      ].join("\n"),
      { mode: 0o600 },
    );
    // `mode` hanya berlaku saat berkas dibuat; berkas lama dari run sebelumnya dipaksa 600 juga.
    chmodSync(berkasEnv, 0o600);
    log(`tumpukan jalan di ${target.baseUrl}; env: ${berkasEnv}. Ctrl+C untuk berhenti.`);
    await new Promise(() => undefined);
  }

  const pw = spawn("pnpm", ["exec", "playwright", "test", ...argPlaywright], {
    cwd: DIR_E2E,
    stdio: "inherit",
    env: {
      ...process.env,
      E2E_BASE_URL: target.baseUrl,
      E2E_DATABASE_URL: target.databaseUrl,
      E2E_DEV_OTP_TOKEN: target.tokenDev,
      // Admin uji dibuat lewat CLI `apps/api/dist/cli-admin.js` (fixtures/admin.ts): kunci yang SAMA dengan
      // API agar rahasia TOTP terenkripsi bisa dibaca saat masuk. Acak per run, hanya untuk DB uji.
      E2E_ADMIN_TOTP_KUNCI: target.adminTotpKunci,
      E2E_ADMIN_HMAC_KUNCI: target.adminHmacKunci,
    },
  });
  const kode = await new Promise((ok) => pw.on("exit", (k) => ok(k ?? 1)));
  hentikanSemua();
  await hapusDbUji();
  process.exit(kode);
}

utama().catch((e) => {
  process.stderr.write(`[e2e] ✗ ${e instanceof Error ? e.message : String(e)}\n`);
  hentikanSemua();
  void hapusDbUji().finally(() => process.exit(1));
});
