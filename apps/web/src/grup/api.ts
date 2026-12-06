// Klien API grup (T-022a, docs/spec/T-022a-engine-grup.md §4). Same-origin `/api`, cookie sesi.
// Mutasi membawa token CSRF pembeli (memori, T-016); bila belum ada (halaman baru dibuka), diambil
// lewat GET /api/saya dulu. `kode` selalu lewat encodeURIComponent (kode.ts).
import { ambilCsrfPembeli, apiMasuk, aturCsrfPembeli } from "../masuk/api";
import { pathApiGrup } from "./kode";

export class GalatGrup extends Error {
  constructor(
    readonly status: number,
    readonly kode: string,
    pesan: string,
    /** Dari header Retry-After (429 / 503 GRUP_SIBUK); null bila tidak ada. */
    readonly cobaLagiDetik: number | null = null,
  ) {
    super(pesan);
    this.name = "GalatGrup";
  }
}

export const PESAN_JARINGAN_GRUP = "Gagal terhubung. Periksa sinyal lalu coba lagi.";

export interface SlotGrup {
  id: string;
  tanggal: string;
  mulai: string;
  selesai: string;
  cutOffPada: string;
}

export interface SyaratGrup {
  akunBerbarang: number;
  minAkun: number;
  kurangAkun: number;
  totalGrup: number;
  totalJenuh: boolean;
  minTotal: number | null;
  kurangRupiah: number | null;
  terpenuhi: boolean;
}

export interface BarisKeranjangGrup {
  satuanJualId: string;
  qty: number;
  tayang: boolean;
  namaProduk: string | null;
  namaVarian: string | null;
  labelSatuan: string | null;
  bisaDitambah: boolean;
  labelStok: string | null;
  harga: { hargaAktif: number; subtotal: number } | null;
}

export interface AnggotaSamaran {
  samaran: string;
  peran: "HOST" | "ANGGOTA";
  saya: boolean;
}

export interface GrupAnggota {
  jenis: "ANGGOTA";
  grup: {
    kode: string;
    pathLink: string;
    status: string;
    tagihanTerbit: boolean;
    peranSaya: "HOST" | "ANGGOTA";
    slot: SlotGrup;
    syarat: SyaratGrup;
  };
  keranjang: {
    baris: BarisKeranjangGrup[];
    total: number;
    perbandingan: { totalSendiri: number; totalGrup: number; hemat: number };
  };
  anggota: AnggotaSamaran[];
}

export interface GrupBukanAnggota {
  jenis: "BUKAN_ANGGOTA";
  grup: {
    kode: string;
    pathLink: string;
    status: string;
    tagihanTerbit: boolean;
    bisaGabung: boolean;
    slot: SlotGrup;
    akunBerbarang: number;
    minAkun: number;
  };
}

export type BacaGrup = GrupAnggota | GrupBukanAnggota;

/**
 * `tujuan` gabung (T-022a §4). Web memakai bentuk kode drop point (T-024b, LG-01): kode dari
 * GET /api/zona, dipetakan server ke id di zona grup. Bentuk id tetap diterima server.
 */
export type TujuanKirim =
  | { jenis: "DROP_POINT"; dropPointKode: string }
  | { jenis: "DROP_POINT"; dropPointId: string }
  | { jenis: "ALAMAT"; alamatId: string };

export interface HasilKeluar {
  keluar: true;
  hostDipindah: boolean;
  grupBatal: boolean;
}

/** Retry-After (detik) → angka 1–600; selain itu null. */
export function bacaRetryAfter(nilai: string | null): number | null {
  if (nilai === null || !/^\d{1,4}$/.test(nilai.trim())) return null;
  const n = Number(nilai.trim());
  return n >= 1 ? Math.min(n, 600) : null;
}

/** Token CSRF: dari memori, atau (kosong / `segarkan`) diambil ulang lewat GET /api/saya. */
async function pastikanCsrf(segarkan: boolean): Promise<string | null> {
  if (segarkan) aturCsrfPembeli(null);
  const ada = ambilCsrfPembeli();
  if (ada) return ada;
  try {
    await apiMasuk.saya();
  } catch {
    // Biarkan server yang menjawab (401/403) dengan pesan grup.
  }
  return ambilCsrfPembeli();
}

async function kirim<T>(
  method: "GET" | "POST",
  path: string,
  body: unknown,
  segarkanCsrf: boolean,
): Promise<T> {
  const headers = new Headers({ accept: "application/json" });
  if (method !== "GET") {
    headers.set("content-type", "application/json");
    const csrf = await pastikanCsrf(segarkanCsrf);
    if (csrf) headers.set("x-csrf-token", csrf);
  }
  let r: Response;
  try {
    r = await fetch(path, {
      method,
      headers,
      credentials: "same-origin",
      cache: "no-store",
      ...(method !== "GET" ? { body: JSON.stringify(body ?? {}) } : {}),
    });
  } catch {
    throw new GalatGrup(0, "JARINGAN", PESAN_JARINGAN_GRUP);
  }
  const isi = (await r.json().catch(() => null)) as unknown;
  if (!r.ok) {
    const g = isi as { kode?: unknown; pesan?: unknown } | null;
    throw new GalatGrup(
      r.status,
      typeof g?.kode === "string" ? g.kode : `HTTP_${String(r.status)}`,
      typeof g?.pesan === "string" ? g.pesan : "Terjadi gangguan. Coba lagi.",
      bacaRetryAfter(r.headers.get("retry-after")),
    );
  }
  if (isi === null || typeof isi !== "object") {
    throw new GalatGrup(502, "RESPONS_TIDAK_VALID", "Terjadi gangguan. Coba lagi.");
  }
  return isi as T;
}

/**
 * Mutasi: 403 CSRF_TIDAK_VALID (token kedaluwarsa/berganti, T-016c) → token dikosongkan, diambil ulang
 * dari /api/saya, lalu dicoba SEKALI lagi (pola tagihan/api.ts). CSRF dicek server sebelum aksi, jadi
 * percobaan pertama yang ditolak tidak pernah dijalankan.
 */
async function minta<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  if (method === "GET") return kirim<T>(method, path, body, false);
  try {
    return await kirim<T>(method, path, body, false);
  } catch (e) {
    if (e instanceof GalatGrup && e.status === 403 && e.kode === "CSRF_TIDAK_VALID") {
      return kirim<T>(method, path, body, true);
    }
    throw e;
  }
}

export const apiGrup = {
  baca: (kode: string) => minta<BacaGrup>("GET", pathApiGrup(kode)),
  gabung: (kode: string, tujuan: TujuanKirim) =>
    minta<Omit<GrupAnggota, "jenis">>("POST", pathApiGrup(kode, "/gabung"), { tujuan }),
  keluar: (kode: string) => minta<HasilKeluar>("POST", pathApiGrup(kode, "/keluar"), {}),
};
