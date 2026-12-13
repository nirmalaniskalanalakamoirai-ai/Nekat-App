// Klien API status pesanan (apps/api T-035). Same-origin `/api`, sesi cookie T-016. Respons divalidasi skema
// bersama sebelum dipakai. 401 → halaman mengarahkan ke /masuk.
import {
  daftarPesananSchema,
  detailPesananSchema,
  type DaftarPesanan,
  type DetailPesanan,
} from "@nekat/shared";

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
