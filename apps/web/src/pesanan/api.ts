// Klien API status pesanan (apps/api T-035). Same-origin `/api`, sesi cookie T-016. Respons divalidasi skema
// bersama sebelum dipakai. 401 → halaman mengarahkan ke /masuk.
import {
  daftarPesananSchema,
  detailPesananSchema,
  hasilMintaBatalSchema,
  type DaftarPesanan,
  type DetailPesanan,
  type HasilMintaBatalPesanan,
} from "@nekat/shared";
import { ambilCsrfPembeli, apiMasuk, GalatMasuk } from "../masuk/api";

export class GalatPesanan extends Error {
  constructor(
    readonly status: number,
    readonly kode: string,
    pesan: string,
  ) {
    super(pesan);
  }
}

const GANGGUAN = "Terjadi gangguan. Coba lagi.";

interface Skema<T> {
  safeParse(x: unknown): { success: true; data: T } | { success: false };
}

async function minta<T>(url: string, skema: Skema<T>): Promise<T> {
  let r: Response;
  try {
    r = await fetch(url, {
      headers: { accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new GalatPesanan(0, "JARINGAN", "Gagal terhubung. Periksa sinyal lalu coba lagi.");
  }
  const isi = (await r.json().catch(() => null)) as unknown;
  if (!r.ok) {
    const g = isi as { kode?: unknown; pesan?: unknown } | null;
    throw new GalatPesanan(
      r.status,
      typeof g?.kode === "string" ? g.kode : `HTTP_${String(r.status)}`,
      typeof g?.pesan === "string" ? g.pesan : GANGGUAN,
    );
  }
  const h = skema.safeParse(isi);
  if (!h.success) throw new GalatPesanan(502, "RESPONS_TIDAK_VALID", GANGGUAN);
  return h.data;
}

export const ambilDaftarPesanan = (): Promise<DaftarPesanan> =>
  minta("/api/pesanan", daftarPesananSchema);

export const ambilDetailPesanan = (id: string): Promise<DetailPesanan> =>
  minta(`/api/pesanan/${encodeURIComponent(id)}`, detailPesananSchema);

/** Token CSRF sesi (memori, atau dimuat ulang dari /api/saya). null sesi = belum masuk → 401. */
async function csrf(segarkan: boolean): Promise<string> {
  const ada = segarkan ? null : ambilCsrfPembeli();
  if (ada) return ada;
  const saya = await apiMasuk.saya().catch((e: unknown) => {
    if (e instanceof GalatMasuk && e.status !== 0)
      throw new GalatPesanan(e.status, e.kode, GANGGUAN);
    throw new GalatPesanan(0, "JARINGAN", "Gagal terhubung. Periksa sinyal lalu coba lagi.");
  });
  if (!saya)
    throw new GalatPesanan(401, "BELUM_MASUK", "Sesi kamu habis. Masuk lagi untuk lanjut.");
  return saya.csrfToken;
}

/**
 * T-067 (AG-09): minta batal pesanan setelah jadwal grup dipindah. Tanpa isi (nominal dihitung server).
 * Idempoten di server: ketuk dua kali / coba ulang → hasil yang sama. 403 CSRF → token disegarkan, coba sekali lagi.
 */
export async function mintaBatalPesanan(id: string): Promise<HasilMintaBatalPesanan> {
  const kirim = async (segarkan: boolean) => {
    const token = await csrf(segarkan);
    let r: Response;
    try {
      r = await fetch(`/api/pesanan/${encodeURIComponent(id)}/minta-batal`, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
          "x-csrf-token": token,
        },
        body: "{}",
        credentials: "same-origin",
        cache: "no-store",
      });
    } catch {
      throw new GalatPesanan(0, "JARINGAN", "Gagal terhubung. Periksa sinyal lalu coba lagi.");
    }
    const isi = (await r.json().catch(() => null)) as unknown;
    if (!r.ok) {
      const g = isi as { kode?: unknown; pesan?: unknown } | null;
      throw new GalatPesanan(
        r.status,
        typeof g?.kode === "string" ? g.kode : `HTTP_${String(r.status)}`,
        typeof g?.pesan === "string" ? g.pesan : GANGGUAN,
      );
    }
    const h = hasilMintaBatalSchema.safeParse(isi);
    if (!h.success) throw new GalatPesanan(502, "RESPONS_TIDAK_VALID", GANGGUAN);
    return h.data;
  };
  try {
    return await kirim(false);
  } catch (e) {
    if (e instanceof GalatPesanan && e.status === 403 && e.kode === "CSRF_TIDAK_VALID") {
      return kirim(true);
    }
    throw e;
  }
}
