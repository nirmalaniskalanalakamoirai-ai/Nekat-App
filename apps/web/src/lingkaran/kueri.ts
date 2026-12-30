// Kunci query & hook bersama Lingkaran Belanja (T-076). Flag `fitur.lingkaran` mati → API 404 → SEMUA pintu
// masuk (kartu H-05, ajakan, Pengaturan, lencana) disembunyikan (H-B12, LB-E-09).
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { GalatGrup } from "../grup/api";
import type { GalatRingkas } from "../grup/tampilan";
import { apiLingkaran } from "./api";
import {
  bacaPetaPeran,
  catatPeran,
  KUNCI_PERAN_TERLIHAT,
  statusFiturDari,
  type PetaPeran,
  type StatusFitur,
} from "./logika";
import type { PeranLingkaran } from "./api";

export const KUNCI_LINGKARAN = ["lingkaran"] as const;
export const KUNCI_DAFTAR_LINGKARAN = ["lingkaran", "daftar"] as const;
export const KUNCI_TAWARAN = ["lingkaran", "tawaran"] as const;
export const KUNCI_UNDANGAN = ["lingkaran", "undangan"] as const;
export const kunciDetail = (id: string) => ["lingkaran", "detail", id] as const;

/** Galat apa pun → bentuk ringkas yang dipakai `pesanGalatLingkaran`. */
export function ringkasGalat(e: unknown): GalatRingkas {
  if (e instanceof GalatGrup) {
    return { status: e.status, kode: e.kode, pesan: e.message, cobaLagiDetik: e.cobaLagiDetik };
  }
  return {
    status: 500,
    kode: "INTERNAL",
    pesan: "Terjadi gangguan. Coba lagi.",
    cobaLagiDetik: null,
  };
}

const tanpaUlang404 = (n: number, e: unknown) =>
  !(e instanceof GalatGrup && [401, 403, 404, 429, 503].includes(e.status)) && n < 1;

/** Daftar lingkaran milik sesi; sekaligus penentu status fitur. */
export function useDaftarLingkaran(aktif = true) {
  return useQuery({
    queryKey: KUNCI_DAFTAR_LINGKARAN,
    queryFn: apiLingkaran.daftar,
    enabled: aktif,
    staleTime: 30_000,
    retry: tanpaUlang404,
    refetchOnWindowFocus: false,
  });
}

/** Status fitur untuk menyembunyikan pintu masuk. Memuat = belum tampil apa pun. */
export function useFiturLingkaran(aktif = true): StatusFitur | "MEMUAT" {
  const q = useDaftarLingkaran(aktif);
  if (!aktif) return "MATI";
  if (q.isPending) return "MEMUAT";
  if (q.isError) {
    const e = q.error;
    return statusFiturDari(
      e instanceof GalatGrup ? { status: e.status, kode: e.kode } : { status: 500, kode: "" },
    );
  }
  return "AKTIF";
}

/** Undangan milik sesi (kotak undangan + lencana navigasi). */
export function useUndangan(aktif = true) {
  return useQuery({
    queryKey: KUNCI_UNDANGAN,
    queryFn: apiLingkaran.undangan,
    enabled: aktif,
    staleTime: 30_000,
    retry: tanpaUlang404,
  });
}

/** Setelah aksi apa pun yang mengubah keanggotaan / nama / undangan. */
export async function segarkanLingkaran(qc: QueryClient): Promise<void> {
  await qc.invalidateQueries({ queryKey: KUNCI_LINGKARAN });
}

// ---------- Simpanan per-HP (kenyamanan saja; server tetap sumber kebenaran) ----------

const KUNCI_GRUP_TERSIMPAN = "nekat:lingkaran:grup";

function baca(kunci: string): string | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage.getItem(kunci);
  } catch {
    return null;
  }
}

function tulis(kunci: string, nilai: string): void {
  try {
    localStorage.setItem(kunci, nilai);
  } catch {
    // Penyimpanan tidak tersedia: tampilan tetap benar dari server, hanya tanpa ingatan HP.
  }
}

function bacaPeta(kunci: string): Record<string, string> {
  const m = baca(kunci);
  if (!m) return {};
  try {
    const x = JSON.parse(m) as unknown;
    if (typeof x !== "object" || x === null || Array.isArray(x)) return {};
    return Object.fromEntries(
      Object.entries(x as Record<string, unknown>).filter(
        (e): e is [string, string] => typeof e[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

/**
 * Grup (kode) → lingkaran (id) yang diketahui HP ini: dari "Simpan sebagai Lingkaran" atau "Belanja Bareng
 * lagi". API grup belum memuat tautan lingkaran, jadi H-05 memakai ingatan ini untuk keadaan "sudah tersimpan".
 */
export function lingkaranUntukGrup(kode: string): string | null {
  return bacaPeta(KUNCI_GRUP_TERSIMPAN)[kode] ?? null;
}

export function ingatLingkaranGrup(kode: string, lingkaranId: string | null): void {
  const lain = Object.entries(bacaPeta(KUNCI_GRUP_TERSIMPAN)).filter(([k]) => k !== kode);
  const entri = [...lain, ...(lingkaranId === null ? [] : [[kode, lingkaranId] as const])].slice(
    -50,
  );
  tulis(KUNCI_GRUP_TERSIMPAN, JSON.stringify(Object.fromEntries(entri)));
}

export function petaPeranTerlihat(): PetaPeran {
  return bacaPetaPeran(baca(KUNCI_PERAN_TERLIHAT));
}

export function ingatPeran(id: string, peran: PeranLingkaran): void {
  tulis(KUNCI_PERAN_TERLIHAT, JSON.stringify(catatPeran(petaPeranTerlihat(), id, peran)));
}
