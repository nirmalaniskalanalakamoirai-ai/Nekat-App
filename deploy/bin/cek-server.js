// Cek konfigurasi NEKAT di SERVER (T-045b). Versi server dari scripts/cek-konfigurasi.js (yang khusus
// Codespaces/development). Dijalankan DI DALAM container api yang sedang hidup:
//   ./nekat.sh cek        (= docker compose exec api node bin/cek-server.js)
//
// - Memakai validator ASLI api dari dist, jadi aturannya tidak bisa menyimpang dari yang dipakai saat start.
// - TIDAK PERNAH mencetak nilai rahasia: hanya ✓/✗, nama variabel, prefiks mode kunci Xendit, panjang.
import { createRequire } from "node:module";
import { bacaKonfigInventory, bacaKonfigPembayaran, bacaKonfigWhatsApp } from "@nekat/adapters";
import { alamatAtauCidr, bacaKonfigAdmin } from "../dist/admin/konfig.js";
import { bacaKonfigKodeAmbil } from "../dist/kode-ambil/konfig.js";
import { bacaKonfigMasuk } from "../dist/masuk/konfig.js";

const env = process.env;
let gagal = 0;
const ok = (t) => console.log(`  ✓ ${t}`);
const salah = (t) => {
  gagal += 1;
  console.log(`  ✗ ${t}`);
};
const info = (t) => console.log(`  • ${t}`);
const judul = (t) => console.log(`\n${t}`);
const pesanGalat = (e) => (e instanceof Error ? e.message : "galat tidak dikenal").slice(0, 300);
const isi = (n) => (env[n] ?? "") !== "";

console.log("== Cek konfigurasi NEKAT (server)");

judul("Runtime");
const nodeEnv = env["NODE_ENV"] ?? "";
if (nodeEnv === "production" || nodeEnv === "staging") ok(`NODE_ENV=${nodeEnv}`);
else salah("NODE_ENV harus staging atau production di server");
const produksi = nodeEnv === "production";

const urlApp = env["APP_BASE_URL"] ?? "";
let originApp = "";
try {
  const u = new URL(urlApp);
  originApp = u.origin;
  if (u.protocol === "https:") ok(`APP_BASE_URL = ${originApp}`);
  else salah("APP_BASE_URL harus https://");
} catch {
  salah("APP_BASE_URL kosong / tidak sah (diisi otomatis dari NEKAT_DOMAIN)");
}

const host = env["HOST"] ?? "";
const trust = (env["TRUST_PROXY"] ?? "")
  .split(",")
  .map((x) => x.trim())
  .filter((x) => x !== "");
if (trust.length === 0)
  salah("TRUST_PROXY kosong: batas laju per IP tidak bekerja di belakang Caddy");
else if (trust.some((x) => !alamatAtauCidr(x))) salah("TRUST_PROXY berisi entri tidak sah");
else ok(`TRUST_PROXY=${trust.join(",")} (hanya Caddy)`);
if (host === "0.0.0.0" || host === "::" || host === "")
  salah("HOST mendengar di semua alamat: container lain bisa memalsukan X-Forwarded-For");
else ok(`HOST=${host} (hanya jaringan tepi)`);

for (const n of ["DATABASE_URL_MIGRASI", "DATABASE_URL_ADMIN", "POSTGRES_PASSWORD"]) {
  if (isi(n)) salah(`${n} tidak boleh sampai ke proses api (hanya untuk migrasi/operator)`);
}
if (isi("DEV_OTP_TOKEN")) info("DEV_OTP_TOKEN terisi tetapi tidak dipakai di staging/production");

judul("Database");
const urlDb = env["DATABASE_URL"] ?? "";
if (!/^postgres(ql)?:\/\//.test(urlDb)) salah("DATABASE_URL kosong / bukan postgres://");
else {
  try {
    const u = new URL(urlDb);
    ok(
      `DATABASE_URL → ${u.username}@${u.hostname}:${u.port || "5432"}${u.pathname} (password tidak ditampilkan)`,
    );
    // pg diambil dari @nekat/db (bukan dependensi langsung api).
    const require = createRequire(import.meta.url);
    const pg = createRequire(require.resolve("@nekat/db"))("pg");
    const klien = new pg.Client({ connectionString: urlDb, connectionTimeoutMillis: 5_000 });
    await klien.connect();
    const r = await klien.query(
      "SELECT current_user AS peran, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) AS super",
    );
    const b = r.rows[0];
    ok(`Terhubung sebagai ${String(b.peran)}`);
    if (b.super)
      info(
        "Role aplikasi adalah SUPERUSER. Setelah T-056: pakai role nekat_app (./nekat.sh siapkan-peran).",
      );
    try {
      const m = await klien.query("SELECT count(*)::int AS n FROM public.__drizzle_migrations");
      ok(`${String(m.rows[0].n)} migrasi terpasang`);
    } catch {
      // T-056: role nekat_app sengaja tidak bisa membaca tabel migrasi.
      info("Jumlah migrasi tidak bisa dibaca role ini (wajar untuk nekat_app, T-056)");
    }
    await klien.end();
  } catch (e) {
    salah(`Tidak bisa query database: ${pesanGalat(e).replace(/postgres(ql)?:\/\/\S+/g, "[url]")}`);
  }
}

judul("Pembayaran (Xendit)");
try {
  const k = bacaKonfigPembayaran(env);
  if (k.gateway === "xendit") {
    const kunci = env["XENDIT_SECRET_KEY"] ?? "";
    ok(
      `Gateway xendit, mode ${k.mode} (${kunci.slice(0, kunci.indexOf("_", 4) + 1)}…, ${String(kunci.length)} karakter)`,
    );
    ok(
      `XENDIT_CALLBACK_TOKEN sah (${String((env["XENDIT_CALLBACK_TOKEN"] ?? "").length)} karakter)`,
    );
    ok(`Nama merchant: ${k.namaMerchant}; kanal VA: ${k.kanalVa.join(", ")}`);
  } else if (k.gateway === "palsu") salah("PEMBAYARAN_GATEWAY=palsu tidak untuk server");
  else info(`Gateway ${k.gateway}: tombol bayar & webhook Xendit menjawab 503`);
} catch (e) {
  salah(`Konfigurasi pembayaran tidak sah: ${pesanGalat(e)}`);
  const kunci = env["XENDIT_SECRET_KEY"] ?? "";
  if (produksi && kunci.startsWith("xnd_development_"))
    info("production WAJIB kunci LIVE (xnd_production_…); kunci test hanya untuk staging");
  if (!produksi && kunci.startsWith("xnd_production_"))
    info("staging WAJIB kunci TEST (xnd_development_…); kunci live hanya untuk production");
}

judul("Login pembeli, admin, WhatsApp, inventori, checkout");
let kunciHp = [];
try {
  const k = bacaKonfigMasuk(env);
  if (k) {
    kunciHp = [...k.kunciHp.keys()];
    ok("Login OTP pembeli aktif");
  } else
    salah("Login OTP pembeli nonaktif (HP_HMAC_KUNCI/OTP_KODE_KUNCI/SESI_PEMBELI_KUNCI kosong)");
} catch (e) {
  salah(`Login pembeli: ${pesanGalat(e)}`);
}
try {
  if (bacaKonfigAdmin(env)) ok("Panel admin aktif");
  else salah("Panel admin nonaktif (ADMIN_TOTP_KUNCI/ADMIN_HMAC_KUNCI kosong)");
} catch (e) {
  salah(`Panel admin: ${pesanGalat(e)}`);
}
// T-062: kode ambil drop point. Kosong = fitur nonaktif (gagal tertutup, serah hanya tanpa kode + TOTP).
try {
  if (bacaKonfigKodeAmbil(env)) ok("Kode ambil drop point aktif");
  else
    info(
      "Kode ambil drop point nonaktif (KODE_AMBIL_KUNCI kosong): ./nekat.sh siapkan-env mengisinya",
    );
} catch (e) {
  salah(`Kode ambil: ${pesanGalat(e)}`);
}
try {
  const wa = bacaKonfigWhatsApp(env, { versiKunciHp: kunciHp });
  if (wa.mode === "log")
    salah("WA_MODE=log: kode OTP TIDAK terkirim ke WhatsApp, pembeli tidak bisa login");
  else ok(`WhatsApp mode ${wa.mode}`);
} catch (e) {
  salah(`WhatsApp: ${pesanGalat(e)}`);
}
try {
  ok(`Inventori: ${bacaKonfigInventory(env).sumber}`);
} catch (e) {
  salah(`Inventori: ${pesanGalat(e)}`);
}
if ((env["VERSI_HARGA_KUNCI"] ?? "").length >= 32)
  ok("VERSI_HARGA_KUNCI terisi (checkout & terbit otomatis J-04 aktif)");
else
  salah("VERSI_HARGA_KUNCI kosong / < 32 karakter (checkout 503, J-04 terbit otomatis nonaktif)");

async function status(url, init) {
  try {
    const r = await fetch(url, { redirect: "manual", ...init, signal: AbortSignal.timeout(8_000) });
    return r;
  } catch {
    return null;
  }
}

judul("Proses berjalan");
const alamatApi = host.includes(":") ? `[${host}]` : host || "127.0.0.1";
const sehat = await status(`http://${alamatApi}:${env["PORT"] || "3000"}/health`);
if (sehat?.status === 200) ok("API hidup (/health 200)");
else salah("API tidak menjawab /health");

if (originApp) {
  // Lewat alamat PUBLIK (DNS → Caddy → api), jalur yang sama dengan pembeli & Xendit.
  const halaman = await status(`${originApp}/`);
  if (!halaman) {
    info(
      `${originApp} tidak bisa dihubungi dari dalam server (DNS belum mengarah / sertifikat belum terbit /`,
    );
    info(
      "cloud tidak mengizinkan server memanggil IP publiknya sendiri). Buka alamat itu dari HP untuk memastikan.",
    );
  } else {
    if (halaman.status === 200) ok(`Halaman ${originApp}/ 200 (HTTPS sah)`);
    else salah(`Halaman ${originApp}/ menjawab ${String(halaman.status)}`);
    const h = (n) => halaman.headers.get(n) ?? "";
    if (h("content-security-policy").includes("frame-ancestors 'none'")) ok("Header CSP terpasang");
    else salah("Header Content-Security-Policy tidak ada");
    if (h("strict-transport-security").includes("max-age=")) ok("Header HSTS terpasang");
    else salah("Header Strict-Transport-Security tidak ada");
    if (h("x-frame-options") === "DENY") ok("X-Frame-Options DENY");
    else salah("X-Frame-Options bukan DENY");

    const hook = await status(`${originApp}/api/webhook/xendit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const harap = env["PEMBAYARAN_GATEWAY"] === "xendit" ? 401 : 503;
    if (hook?.status === harap) ok(`Webhook tanpa token ditolak (${String(harap)}) — sesuai`);
    else salah(`Webhook tanpa token menjawab ${String(hook?.status)}, seharusnya ${String(harap)}`);
    const dev = await status(`${originApp}/api/dev/otp-terakhir`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nomorHp: "081200000000" }),
    });
    if (dev?.status === 404) ok("Endpoint kode OTP dev tidak ada (404)");
    else salah(`Endpoint kode OTP dev menjawab ${String(dev?.status)}, seharusnya 404`);
  }
}

judul("Alamat");
console.log(`  Aplikasi:                 ${originApp}/`);
console.log(`  Panel admin:              ${originApp}/admin`);
console.log(`  Webhook URL untuk Xendit: ${originApp}/api/webhook/xendit`);

console.log(
  gagal === 0 ? "\nHASIL: semua cek ✓" : `\nHASIL: ${String(gagal)} cek ✗ — lihat di atas`,
);
process.exit(gagal === 0 ? 0 : 1);
