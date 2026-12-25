// Akun pembeli uji: masuk lewat API OTP yang SAMA dengan halaman /masuk (T-016), kode dibaca dari
// endpoint dev `/api/dev/otp-terakhir` (lajur A: WA_MODE=log). Sesi masuk ke cookie jar BrowserContext,
// jadi halaman di context itu langsung berlogin. Login lewat UI diuji sekali di E2E-04.
import { randomInt } from "node:crypto";
import { expect, type APIRequestContext, type BrowserContext } from "@playwright/test";
import { q, satu } from "./db.js";
import type { ZonaUji } from "./data.js";

export interface AkunUji {
  readonly id: string;
  /** Nomor lokal (0812…), sama seperti yang diketik pembeli. */
  readonly nomorHp: string;
  readonly context: BrowserContext;
  /** Permintaan API ber-sesi akun ini (cookie context + header CSRF). */
  readonly api: ApiAkun;
}

export interface ApiAkun {
  get(path: string): Promise<unknown>;
  kirim(metode: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<unknown>;
  /** Seperti `kirim`, tetapi tidak melempar pada status gagal (untuk menguji penolakan). */
  mentah(
    metode: "POST" | "PUT" | "DELETE",
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: Record<string, unknown> }>;
}

/** Nomor HP acak unik (format lokal Indonesia). Tidak mungkin milik orang: hanya ada di DB uji. */
export function nomorHpAcak(): string {
  return `0812${String(randomInt(10_000_000, 99_999_999))}`;
}

const baseUrl = (): string => {
  const u = process.env["E2E_BASE_URL"];
  if (!u) throw new Error("E2E_BASE_URL wajib diisi");
  return u;
};

const headerMutasi = (): Record<string, string> => ({
  "content-type": "application/json",
  origin: baseUrl(),
});

export async function kodeOtpTerakhir(req: APIRequestContext, nomorHp: string): Promise<string> {
  const r = await req.post("/api/dev/otp-terakhir", {
    headers: {
      ...headerMutasi(),
      "x-nekat-dev-token": process.env["E2E_DEV_OTP_TOKEN"] ?? "",
    },
    data: { nomorHp },
  });
  expect(r.status(), "endpoint OTP dev harus aktif (WA_MODE=log, token dev benar)").toBe(200);
  const j = (await r.json()) as { kode?: string | null };
  if (!j.kode) throw new Error("kode OTP belum ada untuk nomor ini");
  return j.kode;
}

async function csrf(req: APIRequestContext): Promise<string> {
  const r = await req.get("/api/saya");
  expect(r.status()).toBe(200);
  const j = (await r.json()) as Record<string, unknown>;
  const token = j["csrfToken"];
  if (typeof token !== "string") throw new Error("token CSRF tidak ada di /api/saya");
  return token;
}

function buatApi(req: APIRequestContext): ApiAkun {
  return {
    async get(path) {
      const r = await req.get(path);
      if (!r.ok()) throw new Error(`GET ${path} → ${String(r.status())}: ${await r.text()}`);
      return r.json() as Promise<unknown>;
    },
    async kirim(metode, path, body) {
      const r = await req.fetch(path, {
        method: metode,
        headers: { ...headerMutasi(), "x-csrf-token": await csrf(req) },
        ...(body !== undefined ? { data: body } : {}),
      });
      if (!r.ok()) throw new Error(`${metode} ${path} → ${String(r.status())}: ${await r.text()}`);
      const teks = await r.text();
      return teks === "" ? null : (JSON.parse(teks) as unknown);
    },
    async mentah(metode, path, body) {
      const r = await req.fetch(path, {
        method: metode,
        headers: { ...headerMutasi(), "x-csrf-token": await csrf(req) },
        ...(body !== undefined ? { data: body } : {}),
      });
      const teks = await r.text();
      return {
        status: r.status(),
        json: teks === "" ? {} : (JSON.parse(teks) as Record<string, unknown>),
      };
    },
  };
}

/** Masuk lewat API OTP di context ini. `setujuLegal` (bawaan true): persetujuan S&K versi berlaku dicatat. */
export async function masukAkun(
  context: BrowserContext,
  o: { nomorHp?: string; setujuLegal?: boolean; nama?: string; waOptin?: boolean } = {},
): Promise<AkunUji> {
  const nomorHp = o.nomorHp ?? nomorHpAcak();
  const req = context.request;
  const minta = await req.post("/api/masuk/otp", { headers: headerMutasi(), data: { nomorHp } });
  expect(minta.status(), await minta.text()).toBe(200);
  const kode = await kodeOtpTerakhir(req, nomorHp);
  const v = await req.post("/api/masuk/verifikasi", {
    headers: headerMutasi(),
    // Opt-in WA (N-13) dicentang di form masuk; tanpa opt-in pengirim outbox tidak mengirim (TANPA_OPTIN).
    data: { nomorHp, kode, ...(o.waOptin ? { waOptin: true } : {}) },
  });
  expect(v.status(), await v.text()).toBe(200);
  const e164 = `+62${nomorHp.slice(1)}`;
  const id = await satu(`SELECT id FROM akun WHERE nomor_hp_e164 = $1`, [e164]);
  if (o.nama) await q(`UPDATE akun SET nama_panggilan = $2 WHERE id = $1`, [id, o.nama]);
  if (o.setujuLegal !== false) await setujuiLegal(id);
  return { id, nomorHp, context, api: buatApi(req) };
}

/** Persetujuan S&K + Kebijakan Privasi versi yang sedang berlaku (setup; alur UI-nya diuji di E2E-05). */
export async function setujuiLegal(akunId: string): Promise<void> {
  await q(
    `INSERT INTO persetujuan_legal (akun_id, dokumen_legal_id, disetujui_pada, kanal)
     SELECT $1, id, now(), 'PWA' FROM dokumen_legal WHERE berlaku_mulai <= now()`,
    [akunId],
  );
}

/** Zona tersimpan di HP (localStorage `nekat:zona`, apps/web/src/zona/simpanan.ts) sebelum halaman dimuat. */
export async function pilihZonaDiPerangkat(context: BrowserContext, zona: ZonaUji): Promise<void> {
  await context.addInitScript(
    (z) => {
      if (!localStorage.getItem("nekat:zona"))
        localStorage.setItem("nekat:zona", JSON.stringify(z));
    },
    {
      zonaKode: zona.kode,
      namaKelurahan: zona.namaKelurahan,
      dropPointKode: zona.dropPointKode,
      dropPointNama: zona.dropPointNama,
    },
  );
}
