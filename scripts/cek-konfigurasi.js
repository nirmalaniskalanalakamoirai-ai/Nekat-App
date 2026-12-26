// Cek konfigurasi lingkungan uji Codespaces NEKAT (T-050). Jalankan lewat `bash scripts/cek-konfigurasi.sh`
// (yang menyusun env sama persis dengan proses app), bukan langsung.
//
// - Memakai validator ASLI API/worker dari hasil build (dist), jadi aturannya tidak bisa menyimpang.
// - TIDAK PERNAH mencetak nilai rahasia: hanya ✓/✗, nama variabel, prefiks mode kunci Xendit (bukan
//   rahasia: xnd_development_) dan panjang karakter.
// - Opsi `--hanya-pembayaran --diam`: tanpa keluaran, exit 0 bila konfigurasi pembayaran sah (dipakai
//   codespace-mulai.sh untuk memilih xendit vs palsu).
import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const akar = fileURLToPath(new URL("..", import.meta.url));
const argumen = new Set(process.argv.slice(2));
const diam = argumen.has("--diam");
const hanyaPembayaran = argumen.has("--hanya-pembayaran");
const env = process.env;

let gagal = 0;
const cetak = (teks) => {
  if (!diam) console.log(teks);
};
const ok = (teks) => cetak(`  ✓ ${teks}`);
const salah = (teks) => {
  gagal += 1;
  cetak(`  ✗ ${teks}`);
};
const info = (teks) => cetak(`  • ${teks}`);
const judul = (teks) => cetak(`\n${teks}`);

/** Pesan galat validator NEKAT hanya berisi nama variabel (ADR-0001 §6); tetap dipotong untuk jaga-jaga. */
const pesanGalat = (e) => (e instanceof Error ? e.message : "galat tidak dikenal").slice(0, 300);

async function muat(relatif) {
  const path = `${akar}${relatif}`;
  if (!existsSync(path)) return null;
  return import(pathToFileURL(path).href);
}

const adapters = await muat("packages/adapters/dist/index.js");
if (!adapters) {
  salah("Paket belum di-build. Jalankan: bash scripts/codespace-mulai.sh");
  process.exit(1);
}

// ---- Pembayaran (Xendit) ---------------------------------------------------
judul("Pembayaran (Xendit mode test)");
try {
  const k = adapters.bacaKonfigPembayaran(env);
  if (k.mode !== "test") salah("NODE_ENV production tidak boleh di Codespaces (mode live)");
  else if (k.gateway === "xendit") {
    const kunci = env["XENDIT_SECRET_KEY"] ?? "";
    ok(`XENDIT_SECRET_KEY sah: xnd_development_… (${String(kunci.length)} karakter)`);
    const token = env["XENDIT_CALLBACK_TOKEN"] ?? "";
    ok(`XENDIT_CALLBACK_TOKEN sah (${String(token.length)} karakter, nilai tidak ditampilkan)`);
    ok(`Nama merchant: ${k.namaMerchant}`);
    ok(`Kanal VA: ${k.kanalVa.join(", ")}`);
  } else {
    info(`Gateway: ${k.gateway} (bukan Xendit; webhook Xendit akan menjawab 503)`);
    if (env["NEKAT_ALASAN_GATEWAY"]) info(`Alasan: ${env["NEKAT_ALASAN_GATEWAY"]}`);
  }
} catch (e) {
  salah(`Konfigurasi pembayaran tidak sah: ${pesanGalat(e)}`);
  const kunci = env["XENDIT_SECRET_KEY"];
  if (kunci !== undefined && kunci !== "") {
    if (kunci.startsWith("xnd_production_"))
      info(
        "XENDIT_SECRET_KEY adalah kunci LIVE (xnd_production_…). DILARANG di sini: pakai kunci TEST.",
      );
    else if (!kunci.startsWith("xnd_development_"))
      info("XENDIT_SECRET_KEY harus berawalan xnd_development_ (kunci mode Test).");
    else info(`XENDIT_SECRET_KEY berawalan xnd_development_… (${String(kunci.length)} karakter)`);
  }
  const token = env["XENDIT_CALLBACK_TOKEN"];
  if (token !== undefined && token !== "") {
    if (/^xnd_/i.test(token))
      info("XENDIT_CALLBACK_TOKEN berisi kunci API, bukan Webhook verification token.");
    else
      info(
        `XENDIT_CALLBACK_TOKEN ${String(token.length)} karakter (aturan: 20–200 karakter A-Z a-z 0-9 _ + / = . -, beda dari secret key)`,
      );
  }
}

if (hanyaPembayaran) process.exit(gagal === 0 ? 0 : 1);

// ---- Runtime & API -----------------------------------------------------------
judul("Runtime & API");
if (env["NODE_ENV"] === "development") ok("NODE_ENV=development");
else salah("NODE_ENV harus development di lingkungan uji ini");
const db = env["DATABASE_URL"] ?? "";
if (/^postgres(ql)?:\/\//.test(db)) {
  try {
    const u = new URL(db);
    ok(
      `DATABASE_URL → ${u.hostname}:${u.port || "5432"}${u.pathname} (password tidak ditampilkan)`,
    );
  } catch {
    salah("DATABASE_URL tidak bisa dibaca sebagai URL");
  }
} else salah("DATABASE_URL kosong / bukan postgres://");

const konfigAdmin = await muat("apps/api/dist/admin/konfig.js");
const konfigMasuk = await muat("apps/api/dist/masuk/konfig.js");
const konfigKodeAmbil = await muat("apps/api/dist/kode-ambil/konfig.js");
const jaringan = await muat("apps/api/dist/konfig-jaringan.js");
const host = env["HOST"] || (jaringan ? jaringan.hostBawaan(env["NODE_ENV"] ?? "") : "");
const loopback = jaringan
  ? jaringan.hostLoopback(host)
  : host === "127.0.0.1" || host === "::1" || host === "localhost";
const trust = (env["TRUST_PROXY"] ?? "")
  .split(",")
  .map((x) => x.trim())
  .filter((x) => x !== "");
const tanpaProxy = env["TRUST_PROXY_TIDAK_ADA"] === "1";
if (trust.length > 0) {
  const tidakSah = konfigAdmin ? trust.filter((x) => !konfigAdmin.alamatAtauCidr(x)) : [];
  if (tidakSah.length > 0) salah("TRUST_PROXY berisi entri tidak sah");
  else ok(`TRUST_PROXY=${trust.join(",")} (hanya proxy Vite lokal)`);
  if (tanpaProxy) salah("TRUST_PROXY_TIDAK_ADA=1 bertentangan dengan TRUST_PROXY yang terisi");
  if (loopback) ok(`HOST=${host} (API tidak bisa dihubungi langsung)`);
  else salah("TRUST_PROXY diisi tetapi HOST bukan loopback (127.0.0.1)");
} else if (tanpaProxy) {
  info(
    "TRUST_PROXY_TIDAK_ADA=1: API dianggap langsung di internet tanpa proxy (bukan setelan Codespaces)",
  );
} else {
  // T-057 (CWE-770/348): lingkungan uji ini SELALU di belakang proxy Vite → TRUST_PROXY wajib.
  salah(
    "TRUST_PROXY kosong: semua permintaan terlihat dari IP proxy (satu bucket batas laju). Jalankan ulang skrip mulai",
  );
}
if (jaringan) {
  // Validator yang SAMA dengan start API (server.ts): penolakan start terlihat lebih awal di sini.
  const cek = jaringan.cekKonfigJaringan({
    nodeEnv: env["NODE_ENV"] ?? "",
    host,
    trustProxy: trust,
    tanpaProxy,
    endpointDev: env["WA_MODE"] === "log",
    adaTokenDev: /^[A-Za-z0-9_+/=.-]{24,512}$/.test(env["DEV_OTP_TOKEN"] ?? ""),
  });
  for (const p of cek.pesan) salah(`API akan menolak start: ${p}`);
}

const urlWeb = env["APP_BASE_URL"] ?? "";
try {
  ok(`APP_BASE_URL (Origin yang diizinkan) = ${new URL(urlWeb).origin}`);
} catch {
  salah("APP_BASE_URL kosong / tidak sah");
}

judul("Login pembeli, admin, WhatsApp, inventori");
let kunciHp = [];
if (konfigMasuk) {
  try {
    const k = konfigMasuk.bacaKonfigMasuk(env);
    if (k) {
      kunciHp = [...k.kunciHp.keys()];
      ok("Login OTP pembeli aktif (kunci lokal acak)");
    } else
      salah("Login OTP pembeli nonaktif (HP_HMAC_KUNCI/OTP_KODE_KUNCI/SESI_PEMBELI_KUNCI kosong)");
  } catch (e) {
    salah(`Login pembeli: ${pesanGalat(e)}`);
  }
} else salah("apps/api belum di-build");
if (konfigAdmin) {
  try {
    if (konfigAdmin.bacaKonfigAdmin(env)) ok("Panel admin aktif (kunci lokal acak)");
    else salah("Panel admin nonaktif (ADMIN_TOTP_KUNCI/ADMIN_HMAC_KUNCI kosong)");
  } catch (e) {
    salah(`Panel admin: ${pesanGalat(e)}`);
  }
}
if (konfigKodeAmbil) {
  try {
    if (konfigKodeAmbil.bacaKonfigKodeAmbil(env))
      ok("Kode ambil drop point aktif (kunci lokal acak)");
    else salah("Kode ambil drop point nonaktif (KODE_AMBIL_KUNCI kosong)");
  } catch (e) {
    salah(`Kode ambil: ${pesanGalat(e)}`);
  }
}
try {
  const wa = adapters.bacaKonfigWhatsApp(env, { versiKunciHp: kunciHp });
  ok(
    `WhatsApp mode ${wa.mode} (pesan tidak dikirim keluar; kode OTP lewat terminal: bash scripts/codespace-mulai.sh otp 08…)`,
  );
} catch (e) {
  salah(`WhatsApp: ${pesanGalat(e)}`);
}
try {
  const inv = adapters.bacaKonfigInventory(env);
  ok(`Inventori: ${inv.sumber}`);
} catch (e) {
  salah(`Inventori: ${pesanGalat(e)}`);
}
const tokenDev = env["DEV_OTP_TOKEN"] ?? "";
if (/^[A-Za-z0-9_+/=.-]{24,512}$/.test(tokenDev))
  ok(
    `DEV_OTP_TOKEN terisi (${String(tokenDev.length)} karakter): endpoint kode OTP dev tertutup tanpa token`,
  );
else if (tokenDev === "")
  salah(
    "DEV_OTP_TOKEN kosong: siapa pun yang punya alamat bisa membaca kode OTP (jalankan ulang skrip mulai)",
  );
else salah("DEV_OTP_TOKEN tidak sah (24–512 karakter A-Z a-z 0-9 _ + / = . -)");
if ((env["VERSI_HARGA_KUNCI"] ?? "").length >= 32)
  ok("VERSI_HARGA_KUNCI terisi (checkout & terbit otomatis J-04 aktif)");
else
  salah("VERSI_HARGA_KUNCI kosong / < 32 karakter (checkout 503, J-04 terbit otomatis nonaktif)");

// ---- Proses berjalan (opsional) ---------------------------------------------
judul("Proses berjalan");
const portApi = env["PORT"] || "3000";
const portWeb = env["NEKAT_PORT_WEB"] || "5173";
async function coba(url, init) {
  try {
    const r = await fetch(url, { ...init, signal: AbortSignal.timeout(5_000) });
    return r.status;
  } catch {
    return null;
  }
}
const sApi = await coba(`http://127.0.0.1:${portApi}/health`);
if (sApi === 200) ok(`API hidup (port ${portApi}, /health 200)`);
else info(`API belum hidup di port ${portApi} (jalankan: bash scripts/codespace-mulai.sh)`);
const sWeb = await coba(`http://127.0.0.1:${portWeb}/`);
if (sWeb === 200) ok(`Web hidup (port ${portWeb})`);
else info(`Web belum hidup di port ${portWeb}`);
if (sWeb === 200) {
  // Lewat proxy Vite (jalur yang sama dengan Xendit), TANPA token: harus 401 (xendit) / 503 (palsu).
  const sHook = await coba(`http://127.0.0.1:${portWeb}/api/webhook/xendit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  // Endpoint kode OTP dev lewat alamat publik TANPA token: harus 404 (B1 review T-050).
  const sDev = await coba(`http://127.0.0.1:${portWeb}/api/dev/otp-terakhir`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nomorHp: "081200000000" }),
  });
  if (sDev === 404) ok(`Kode OTP dev tidak bisa dibaca lewat port ${portWeb} tanpa token (404)`);
  else
    salah(`Endpoint kode OTP dev lewat port ${portWeb} menjawab ${String(sDev)}, seharusnya 404`);
  const harap = env["PEMBAYARAN_GATEWAY"] === "xendit" ? 401 : 503;
  if (sHook === harap)
    ok(`Webhook lewat port ${portWeb} menolak permintaan tanpa token (${String(sHook)}) — sesuai`);
  else
    salah(`Webhook lewat port ${portWeb} menjawab ${String(sHook)}, seharusnya ${String(harap)}`);
}

judul("Alamat");
const urlHook = `${urlWeb.replace(/\/$/, "")}/api/webhook/xendit`;
cetak(`  Aplikasi (buka di HP):        ${urlWeb}/`);
cetak(`  Panel admin:                  ${urlWeb}/admin`);
cetak(`  Webhook URL untuk Xendit:     ${urlHook}`);
if (!env["CODESPACE_NAME"]) info("Bukan di Codespaces: alamat di atas hanya untuk komputer ini.");

cetak(gagal === 0 ? "\nHASIL: semua cek ✓" : `\nHASIL: ${String(gagal)} cek ✗ — lihat di atas`);
process.exit(gagal === 0 ? 0 : 1);
