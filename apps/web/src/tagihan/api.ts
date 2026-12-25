// Klien API tagihan (apps/api T-029). Same-origin `/api`. Respons divalidasi skema bersama sebelum dipakai.
// T-016c: rute ini memakai sesi login T-016. Mutasi mengirim header `x-csrf-token` (token hanya di memori;
// bila kosong, misalnya setelah muat ulang, diambil dari GET /api/saya). 403 CSRF_TIDAK_VALID → token
// disegarkan lalu dicoba SEKALI lagi (bayar idempoten di server). 401 → halaman mengarahkan ke /masuk.
import {
  tagihanBayarSchema,
  type MetodeBayarApi,
  type PermintaanBayar,
  type TagihanBayar,
} from "@nekat/shared";
import { ambilCsrfPembeli, apiMasuk, GalatMasuk } from "../masuk/api";

export class GalatTagihan extends Error {
  constructor(
    readonly status: number,
    readonly kode: string,
    pesan: string,
  ) {
    super(pesan);
  }
}

export interface DataTagihan {
  readonly data: TagihanBayar;
  /** Jam HP saat respons diterima (untuk selisih jam server). */
  readonly diterimaMs: number;
}

async function minta(url: string, init?: RequestInit): Promise<DataTagihan> {
  const headers = new Headers(init?.headers);
  headers.set("accept", "application/json");
  if (init?.body !== undefined) headers.set("content-type", "application/json");
  const r = await fetch(url, { ...init, headers, credentials: "same-origin", cache: "no-store" });
  const isi = (await r.json().catch(() => null)) as unknown;
  if (!r.ok) {
    const g = isi as { kode?: unknown; pesan?: unknown } | null;
    throw new GalatTagihan(
      r.status,
      typeof g?.kode === "string" ? g.kode : `HTTP_${String(r.status)}`,
      typeof g?.pesan === "string" ? g.pesan : "Terjadi gangguan. Coba lagi.",
    );
  }
  const h = tagihanBayarSchema.safeParse(isi);
  if (!h.success)
    throw new GalatTagihan(502, "RESPONS_TIDAK_VALID", "Terjadi gangguan. Coba lagi.");
  return { data: h.data, diterimaMs: Date.now() };
}

export function ambilStatus(id: string): Promise<DataTagihan> {
  return minta(`/api/tagihan/${encodeURIComponent(id)}/pembayaran`);
}

const PESAN_GANGGUAN = "Terjadi gangguan. Coba lagi.";

const GALAT_BELUM_MASUK = () =>
  new GalatTagihan(401, "BELUM_MASUK", "Sesi kamu habis. Masuk lagi untuk lanjut.");

/** Token CSRF sesi: dari memori, atau dimuat ulang dari /api/saya. null = belum masuk. */
async function csrf(segarkan: boolean): Promise<string> {
  const ada = segarkan ? null : ambilCsrfPembeli();
  if (ada) return ada;
  const saya = await apiMasuk.saya().catch((e: unknown) => {
    // Hanya galat jaringan sungguhan (status 0) yang jadi "Gagal terhubung"; galat server lain
    // (mis. 503 MASUK_BELUM_SIAP) diteruskan status & kodenya dengan pesan gangguan umum.
    if (e instanceof GalatMasuk && e.status !== 0) {
      throw new GalatTagihan(e.status, e.kode, PESAN_GANGGUAN);
    }
    throw new GalatTagihan(0, "JARINGAN", "Gagal terhubung. Periksa sinyal lalu coba lagi.");
  });
  if (!saya) throw GALAT_BELUM_MASUK();
  return saya.csrfToken;
}

export async function mulaiBayar(
  id: string,
  metode: MetodeBayarApi,
  kanal?: string,
): Promise<DataTagihan> {
  const body: PermintaanBayar = kanal === undefined ? { metode } : { metode, kanal };
  const kirim = async (segarkan: boolean) =>
    minta(`/api/tagihan/${encodeURIComponent(id)}/bayar`, {
      method: "POST",
      headers: { "x-csrf-token": await csrf(segarkan) },
      body: JSON.stringify(body),
    });
  try {
    return await kirim(false);
  } catch (e) {
    if (e instanceof GalatTagihan && e.status === 403 && e.kode === "CSRF_TIDAK_VALID") {
      return kirim(true);
    }
    throw e;
  }
}

/**
 * T-065: lunasi tagihan dengan Poin NEKAT (hanya setelah QR lama terbayar terlambat). `jumlahDisetujuiRp` = sisa
 * bayar yang dilihat pembeli; server menolak (409 TOTAL_BERUBAH) bila berubah. CSRF dicoba ulang SEKALI.
 */
export async function bayarSaldo(id: string, jumlahDisetujuiRp: number): Promise<DataTagihan> {
  const kirim = async (segarkan: boolean) =>
    minta(`/api/tagihan/${encodeURIComponent(id)}/bayar-saldo`, {
      method: "POST",
      headers: { "x-csrf-token": await csrf(segarkan) },
      body: JSON.stringify({ jumlahDisetujuiRp }),
    });
  try {
    return await kirim(false);
  } catch (e) {
    if (e instanceof GalatTagihan && e.status === 403 && e.kode === "CSRF_TIDAK_VALID") {
      return kirim(true);
    }
    throw e;
  }
}
