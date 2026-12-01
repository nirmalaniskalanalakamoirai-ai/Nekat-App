// Pemeriksaan asal permintaan mutasi pembeli (T-017). Aturan SAMA dengan hook di masuk/rute.ts (T-016):
// wajib `content-type: application/json` (form HTML lintas situs tidak bisa memakainya tanpa preflight),
// `Sec-Fetch-Site: cross-site` ditolak, dan `Origin` (bila ada) harus di daftar izin atau sama dengan Host.
// CATATAN: masuk/rute.ts masih memakai salinan inline; disatukan ke fungsi ini di task terpisah.
import type { FastifyRequest } from "fastify";

export type HasilAsalMutasi = "OK" | "JENIS_KONTEN" | "ORIGIN";

export function periksaAsalMutasi(
  req: FastifyRequest,
  originDiizinkan: readonly string[],
): HasilAsalMutasi {
  const jenis = req.headers["content-type"];
  if (jenis === undefined || !/^application\/json(\s*;|$)/i.test(jenis)) return "JENIS_KONTEN";
  if (req.headers["sec-fetch-site"] === "cross-site") return "ORIGIN";
  const origin = req.headers.origin;
  if (origin === undefined) return "OK";
  if (originDiizinkan.length > 0) return originDiizinkan.includes(origin) ? "OK" : "ORIGIN";
  try {
    return new URL(origin).host === req.headers.host ? "OK" : "ORIGIN";
  } catch {
    return "ORIGIN";
  }
}
