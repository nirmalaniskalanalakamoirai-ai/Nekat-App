// Admin uji (PL-11, T-058): dibuat lewat CLI operator yang SAMA dengan production (`apps/api/dist/cli-admin.js
// buat`, stdin non-TTY: kata sandi lalu kode authenticator), bukan INSERT langsung, sehingga kata sandi (scrypt),
// rahasia TOTP terenkripsi, dan kode pemulihan melewati jalur aslinya. Rahasia TOTP dibaca dari baris
// "Kunci manual" yang dicetak CLI (seperti operator mengetik ke aplikasi authenticator) dan hanya disimpan di
// memori tes. Kunci ADMIN_TOTP_KUNCI/ADMIN_HMAC_KUNCI acak per run, diteruskan scripts/jalankan.js.
//
// TOTP sekali pakai per langkah (server: `totp_langkah_terakhir` harus NAIK ketat, jendela ±1 langkah 30 dtk).
// `kodeTotp()` memilih langkah berikut yang masih diterima server; bila jatah jendela kini habis, tes MENUNGGU
// KONDISI jam (langkah TOTP maju) lewat expect.poll, bukan tidur tetap.
import { spawn } from "node:child_process";
import { createHmac, randomBytes, randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  expect,
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { angka, satu } from "./db.js";

const CLI_ADMIN = fileURLToPath(new URL("../../api/dist/cli-admin.js", import.meta.url));
const PERIODE_MS = 30_000;

export interface AdminUji {
  readonly id: string;
  readonly nama: string;
  /** Nomor lokal 08… (seperti yang diketik admin di form masuk). */
  readonly nomorHp: string;
  readonly kataSandi: string;
  readonly peran: "owner" | "admin";
  /** Rahasia TOTP (hasil decode "Kunci manual" CLI). */
  readonly rahasia: Buffer;
}

function wajibEnv(nama: string): string {
  const v = process.env[nama];
  if (!v)
    throw new Error(`${nama} wajib diisi (jalankan lewat \`pnpm e2e\`, lihat apps/e2e/README.md).`);
  return v;
}

function base32Decode(teks: string): Buffer {
  const abjad = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bit = 0;
  let nilai = 0;
  const keluar: number[] = [];
  for (const ch of teks.replace(/[\s=]/g, "").toUpperCase()) {
    const i = abjad.indexOf(ch);
    if (i < 0) throw new Error("kunci manual TOTP bukan base32");
    nilai = (nilai << 5) | i;
    bit += 5;
    if (bit >= 8) {
      keluar.push((nilai >>> (bit - 8)) & 255);
      bit -= 8;
    }
  }
  return Buffer.from(keluar);
}

/** HOTP RFC 4226 (6 digit, SHA-1) untuk satu langkah RFC 6238 — implementasi independen dari kode API. */
export function hitungTotp(rahasia: Buffer, langkah: number): string {
  const pesan = Buffer.alloc(8);
  pesan.writeBigUInt64BE(BigInt(langkah));
  const h = createHmac("sha1", rahasia).update(pesan).digest();
  const offset = (h[h.length - 1] ?? 0) & 0x0f;
  const bin = h.readUInt32BE(offset) & 0x7fffffff;
  return String(bin % 1_000_000).padStart(6, "0");
}

const langkahKini = (): number => Math.floor(Date.now() / PERIODE_MS);

/**
 * Langkah TOTP berikut yang PASTI diterima server: > langkah terakhir yang dipakai (server menolak ulang/mundur)
 * dan di dalam jendela ±1. Langkah kini−1 hanya dipakai bila jendela kini masih ≥ 5 dtk (tidak bergeser
 * sebelum permintaan tiba). Bila semua sudah terpakai, tunggu langkah maju (kondisi jam, bukan sleep).
 */
async function langkahBerikut(terakhir: number | null): Promise<number> {
  const pilih = (): number | null => {
    const kini = langkahKini();
    const sisaMs = PERIODE_MS - (Date.now() % PERIODE_MS);
    const calon = [...(sisaMs >= 5_000 ? [kini - 1] : []), kini, kini + 1];
    return calon.find((l) => terakhir === null || l > terakhir) ?? null;
  };
  const langsung = pilih();
  if (langsung !== null) return langsung;
  await expect
    .poll(pilih, {
      message: "menunggu langkah TOTP berikut (jendela 30 dtk)",
      timeout: 2 * PERIODE_MS,
      intervals: [250],
    })
    .not.toBeNull();
  return pilih() ?? Number.NaN;
}

/** Kode TOTP baru untuk satu tindakan admin (langkah naik ketat; dibaca dari DB, sumber kebenaran server). */
export async function kodeTotp(a: AdminUji): Promise<string> {
  const mentah = await satu(`SELECT totp_langkah_terakhir FROM admin WHERE id = $1`, [a.id]);
  const terakhir = mentah === "null" ? null : Number(mentah);
  return hitungTotp(a.rahasia, await langkahBerikut(terakhir));
}

/**
 * Buat admin lewat CLI (nama & HP lewat argumen; kata sandi & kode authenticator lewat stdin). Admin pertama
 * di DB wajib `owner` (aturan CLI); tes yang butuh peran `admin` membuat owner lebih dulu.
 */
export async function buatAdmin(
  o: { peran?: "owner" | "admin"; nama?: string } = {},
): Promise<AdminUji> {
  const peran = o.peran ?? "owner";
  const kode = randomBytes(2).toString("hex").toUpperCase();
  const nama = o.nama ?? `Admin Uji ${kode}`;
  // Nomor fiktif 0899… (hanya di DB uji); kata sandi acak per admin, tidak pernah dicetak.
  const nomorHp = `0899${String(randomInt(10_000_000, 99_999_999))}`;
  const kataSandi = `uji-${randomBytes(12).toString("base64url")}`;
  const env = {
    PATH: process.env["PATH"] ?? "",
    DATABASE_URL: wajibEnv("E2E_DATABASE_URL"),
    ADMIN_TOTP_KUNCI: wajibEnv("E2E_ADMIN_TOTP_KUNCI"),
    ADMIN_TOTP_KUNCI_VERSI: "1",
    ADMIN_HMAC_KUNCI: wajibEnv("E2E_ADMIN_HMAC_KUNCI"),
  };
  const p = spawn(
    process.execPath,
    [CLI_ADMIN, "buat", "--nama", nama, "--hp", `+62${nomorHp.slice(1)}`, "--peran", peran],
    { env, stdio: ["pipe", "pipe", "pipe"] },
  );
  let keluaran = "";
  let galat = "";
  // Diisi di callback stdout (objek, bukan let, agar narrowing TS tidak menganggapnya tetap null).
  const dibaca: { rahasia: Buffer | null } = { rahasia: null };
  p.stderr.on("data", (d: Buffer) => {
    galat += d.toString();
  });
  p.stdin.write(`${kataSandi}\n`);
  const selesai = new Promise<number>((ok) => {
    p.on("exit", (k) => {
      ok(k ?? 1);
    });
  });
  p.stdout.on("data", (d: Buffer) => {
    keluaran += d.toString();
    const m = /Kunci manual\s*:\s*([A-Z2-7 ]+)\n/.exec(keluaran);
    if (m?.[1] && dibaca.rahasia === null) {
      const r = base32Decode(m[1]);
      dibaca.rahasia = r;
      // Admin baru: belum ada langkah terpakai.
      void langkahBerikut(null).then((l) => {
        p.stdin.write(`${hitungTotp(r, l)}\n`);
      });
    }
  });
  const kodeKeluar = await selesai;
  const idCocok = /Admin dibuat \(id ([0-9a-f-]{36}),/.exec(keluaran);
  if (kodeKeluar !== 0 || !idCocok?.[1] || dibaca.rahasia === null) {
    throw new Error(`cli-admin buat gagal (${String(kodeKeluar)}): ${galat.trim()}`);
  }
  return { id: idCocok[1], nama, nomorHp, kataSandi, peran, rahasia: dibaca.rahasia };
}

/**
 * Masuk panel lewat API (setup; alur form diuji sekali di E2E-14): kata sandi → TOTP. Cookie sesi admin
 * (`__Host-`, Secure; localhost = konteks aman) masuk ke cookie jar context ini.
 */
export async function masukAdminApi(context: BrowserContext, a: AdminUji): Promise<void> {
  const req = context.request;
  const base = wajibEnv("E2E_BASE_URL");
  const h = { "content-type": "application/json", origin: base };
  const r1 = await req.post("/api/admin/masuk", {
    headers: h,
    data: { nomorHp: `+62${a.nomorHp.slice(1)}`, kataSandi: a.kataSandi },
  });
  expect(r1.status(), await r1.text()).toBe(200);
  const { csrfToken } = (await r1.json()) as { csrfToken: string };
  const r2 = await req.post("/api/admin/masuk/totp", {
    headers: { ...h, "x-csrf-token": csrfToken },
    data: { kode: await kodeTotp(a) },
  });
  expect(r2.status(), await r2.text()).toBe(200);
}

/** Klien API admin ber-sesi (CSRF dari /api/admin/saya) untuk setup/verifikasi, tidak menggantikan aksi UI. */
export function apiAdmin(req: APIRequestContext) {
  const base = wajibEnv("E2E_BASE_URL");
  const csrf = async (): Promise<string> => {
    const r = await req.get("/api/admin/saya");
    expect(r.status()).toBe(200);
    return ((await r.json()) as { csrfToken: string }).csrfToken;
  };
  return {
    async get(path: string): Promise<{ status: number; json: Record<string, unknown> }> {
      const r = await req.get(path);
      return {
        status: r.status(),
        json: (await r.json().catch(() => ({}))) as Record<string, unknown>,
      };
    },
    async kirim(
      metode: "POST" | "PUT" | "DELETE",
      path: string,
      body?: unknown,
    ): Promise<{ status: number; json: Record<string, unknown> }> {
      const r = await req.fetch(path, {
        method: metode,
        headers: { "content-type": "application/json", origin: base, "x-csrf-token": await csrf() },
        ...(body !== undefined ? { data: body } : {}),
      });
      return {
        status: r.status(),
        json: (await r.json().catch(() => ({}))) as Record<string, unknown>,
      };
    },
  };
}

/**
 * Context browser "laptop admin": layar lebar dan alamat klien sendiri (X-Forwarded-For TEST-NET RFC 5737, API uji
 * mempercayai proxy web 127.0.0.1). Batas laju masuk admin dihitung per IP (10/menit); tanpa ini semua tes
 * paralel berbagi satu bucket 127.0.0.1.
 */
export async function contextAdmin(browser: Browser): Promise<BrowserContext> {
  const ip = `${randomInt(0, 2) === 0 ? "198.51.100" : "203.0.113"}.${String(randomInt(1, 255))}`;
  return browser.newContext({
    viewport: { width: 1280, height: 900 },
    extraHTTPHeaders: { "x-forwarded-for": ip },
  });
}

/** Admin baru, sudah masuk lewat API di context (laptop admin) ini. */
export async function adminMasuk(
  context: BrowserContext,
  o: { peran?: "owner" | "admin"; nama?: string } = {},
): Promise<{ admin: AdminUji; page: Page }> {
  const admin = await buatAdmin(o);
  await masukAdminApi(context, admin);
  return { admin, page: await context.newPage() };
}

/** Jumlah baris log_admin milik admin ini untuk izin tertentu (bukti tindakan tercatat). */
export async function jumlahLogAdmin(adminId: string, izinKode: string): Promise<number> {
  return angka(`SELECT count(*) FROM log_admin WHERE admin_id = $1 AND izin_kode = $2`, [
    adminId,
    izinKode,
  ]);
}
