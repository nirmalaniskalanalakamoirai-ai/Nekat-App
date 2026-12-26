// Autentikasi pembeli dari sesi login OTP (T-016) untuk rute pembeli lain (saldo T-021, tagihan
// T-029, grup T-022a). Kontrak (`AutentikasiPembeli`, `hookAutentikasi`, `akunSesi`) ada di SATU
// tempat: `../pembeli/autentikasi.ts` (T-016c); tipe di-re-export dari sini untuk pemakai lama.
//
// Cara pasang (server.ts): `autentikasi: masuk ? buatAutentikasiPembeli(masuk.layanan) : undefined`.
// Login nonaktif → bawaan `tolakSemuaSampaiT016` (401, gagal tertutup).
//
// Urutan pemeriksaan: tanpa cookie / sesi tidak berlaku → null (401). Mutasi (POST/PUT/PATCH/DELETE)
// tanpa header `x-csrf-token` yang cocok → `{ tolak: "CSRF" }` (403). Akun DIBEKUKAN / DIHAPUS →
// `{ tolak: "AKUN_DIBEKUKAN" | "AKUN_DIHAPUS" }` (403) di SEMUA rute pembeli (T-016c). C16-01 (DIPUTUSKAN
// 2026-12-24 sementara): rute saldo & status tagihan memasang `bekuBolehBaca` → akun DIBEKUKAN boleh GET. Rute `/api/saya` & `/api/keluar` (masuk/rute.ts) tidak
// memakai hook ini: keluar harus tetap bisa, dan /api/saya menampilkan status akun.
// `akunId` TIDAK PERNAH dibaca dari query/body/header buatan klien.
import type { StatusAkunPembeli } from "@nekat/db";
import type { FastifyReply, FastifyRequest } from "fastify";
import { bacaCookie } from "../admin/http-util.js";
import {
  GALAT_TOLAK_SESI,
  type AutentikasiPembeli,
  type HasilAutentikasiPembeli,
} from "../pembeli/autentikasi.js";
import { samaConstantTime } from "./kripto.js";
import type { LayananMasuk } from "./layanan.js";

export type {
  AutentikasiPembeli,
  HasilAutentikasiPembeli,
  PenolakanSesi,
} from "../pembeli/autentikasi.js";

/** Cookie sesi pembeli. `__Host-` = wajib Secure, Path=/, tanpa Domain (tidak bisa ditimpa subdomain). */
export const COOKIE_SESI_PEMBELI = "__Host-nekat_sesi";

const MUTASI = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export type HasilSesiPembeli =
  | {
      readonly status: "OK";
      readonly akunId: string;
      readonly token: string;
      readonly statusAkun: StatusAkunPembeli;
    }
  | { readonly status: "BELUM_MASUK" }
  | { readonly status: "CSRF" };

/** Baca & periksa sesi + CSRF (untuk mutasi). Tidak menulis respons. */
export async function periksaSesiPembeli(
  layanan: LayananMasuk,
  req: FastifyRequest,
): Promise<HasilSesiPembeli> {
  const token = bacaCookie(req.headers.cookie, COOKIE_SESI_PEMBELI);
  if (!token) return { status: "BELUM_MASUK" };
  const s = await layanan.sesi(token);
  if (!s) return { status: "BELUM_MASUK" };
  if (MUTASI.has(req.method)) {
    const kiriman = req.headers["x-csrf-token"];
    if (typeof kiriman !== "string" || !samaConstantTime(kiriman, layanan.csrf(token))) {
      return { status: "CSRF" };
    }
  }
  return { status: "OK", akunId: s.akunId, token, statusAkun: s.statusAkun };
}

/** Akun yang tidak boleh memakai rute pembeli (selain /api/saya & /api/keluar). */
function penolakanAkun(statusAkun: StatusAkunPembeli, akunId: string): HasilAutentikasiPembeli {
  if (statusAkun === "AKTIF") return null;
  // C16-01: akunId ikut pada AKUN_DIBEKUKAN (rute baca saldo/status tagihan memakai `bekuBolehBaca`).
  return statusAkun === "DIBEKUKAN"
    ? { tolak: "AKUN_DIBEKUKAN", akunId }
    : { tolak: "AKUN_DIHAPUS" };
}

/**
 * Untuk rute pembeli (`opsi.autentikasi`, dipasang lewat `hookAutentikasi`): belum masuk → null (401);
 * CSRF gagal pada mutasi → `{ tolak: "CSRF" }` (403); akun DIBEKUKAN/DIHAPUS → `{ tolak }` (403).
 */
export function buatAutentikasiPembeli(layanan: LayananMasuk): AutentikasiPembeli {
  return async (req) => {
    const h = await periksaSesiPembeli(layanan, req);
    if (h.status === "BELUM_MASUK") return null;
    if (h.status === "CSRF") return { tolak: "CSRF" };
    return penolakanAkun(h.statusAkun, h.akunId) ?? { akunId: h.akunId };
  };
}

export const GALAT_SESI = {
  BELUM_MASUK: { kode: "BELUM_MASUK", pesan: "Sesi kamu habis. Masuk lagi untuk lanjut." },
  CSRF: GALAT_TOLAK_SESI.CSRF,
  BELUM_SIAP: { kode: "MASUK_BELUM_SIAP", pesan: "Login belum tersedia di server ini." },
} as const;

/**
 * Hook onRequest untuk rute pembeli BARU: 401 belum masuk / 403 CSRF / 403 akun dibekukan-dihapus /
 * 503 login nonaktif; sukses
 * → `req.akunSesi = { akunId }`. Dipasang sebelum validasi body agar tanpa sesi tidak ada detail
 * validasi yang bocor.
 */
export function hookWajibMasuk(layanan: LayananMasuk | null) {
  return async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    void reply.header("cache-control", "no-store");
    if (!layanan) {
      await reply.code(503).send(GALAT_SESI.BELUM_SIAP);
      return;
    }
    const h = await periksaSesiPembeli(layanan, req);
    if (h.status === "BELUM_MASUK") {
      await reply.code(401).send(GALAT_SESI.BELUM_MASUK);
      return;
    }
    if (h.status === "CSRF") {
      await reply.code(403).send(GALAT_SESI.CSRF);
      return;
    }
    const tolak = penolakanAkun(h.statusAkun, h.akunId);
    if (tolak !== null && "tolak" in tolak) {
      await reply.code(403).send(GALAT_TOLAK_SESI[tolak.tolak]);
      return;
    }
    req.akunSesi = { akunId: h.akunId };
  };
}
