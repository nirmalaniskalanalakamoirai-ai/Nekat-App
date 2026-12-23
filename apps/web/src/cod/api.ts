// Klien status COD pembeli (T-034, GET /api/cod/saya). Respons divalidasi skema bersama. Gagal apa pun
// (belum masuk, jaringan, server) diperlakukan sebagai "COD tidak tersedia" — opsi tidak pernah tampil
// karena galat (gagal tertutup); server tetap memutuskan saat penerbitan pesanan.
import { statusCodSayaSchema, type StatusCodSaya } from "@nekat/shared";

export const COD_TIDAK_TERSEDIA: StatusCodSaya = { tersedia: false, batasRp: null };

export async function ambilStatusCod(): Promise<StatusCodSaya> {
  try {
    const r = await fetch("/api/cod/saya", {
      headers: { accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!r.ok) return COD_TIDAK_TERSEDIA;
    const h = statusCodSayaSchema.safeParse(await r.json());
    return h.success ? h.data : COD_TIDAK_TERSEDIA;
  } catch {
    return COD_TIDAK_TERSEDIA;
  }
}
