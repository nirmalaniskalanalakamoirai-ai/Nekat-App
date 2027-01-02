// T-079 panel stok per gudang (spec T-077 §6.1 butir 1–3): logika murni halaman stok & impor stok (dites tanpa
// DOM) + panggilan API impor stok. Server tetap penentu (cakupan, terikat, 409 di bawah terikat).
import { GalatAdmin, minta, type Saya } from "./api";
import { keBase64 } from "./impor";

export interface GudangPilihan {
  id: string;
  kode: string;
  nama: string;
  aktif: boolean;
}

/**
 * Pemilih gudang (B-2): satu gudang → terpilih otomatis (pemilih tidak perlu ditampilkan); lebih dari satu →
 * pemilih WAJIB dan tidak ada pilihan bawaan diam-diam (admin memilih sendiri).
 */
export function gudangTerpilih(
  daftar: readonly GudangPilihan[],
  pilihan: string | null,
): { id: string | null; tampilkanPemilih: boolean } {
  const [satu, ...lain] = daftar;
  if (satu === undefined) return { id: null, tampilkanPemilih: false };
  if (lain.length === 0) return { id: satu.id, tampilkanPemilih: false };
  const sah = pilihan !== null && daftar.some((g) => g.id === pilihan);
  return { id: sah ? pilihan : null, tampilkanPemilih: true };
}

/** Label gudang di pemilih & judul: gudang nonaktif ditandai "Nonaktif" (ubah stok tetap boleh, tercatat). */
export function labelGudang(g: { nama: string; kode: string; aktif: boolean }): string {
  return `${g.nama} (${g.kode})${g.aktif ? "" : " — Nonaktif"}`;
}

/** `bebas = tersedia − terikat`; baris tanpa stok → "—". Negatif ditampilkan apa adanya (setelah koreksi MG-10). */
export function teksAngka(n: number | null, satuan: string): string {
  return n === null ? "—" : `${n.toLocaleString("id-ID")} ${satuan}`;
}

/** true bila nilai baru di bawah terikat (peringatan sebelum kirim; server tetap memeriksa di bawah kunci). */
export function diBawahTerikat(baru: number, terikat: number): boolean {
  return baru < terikat;
}

/** Galat 409 STOK_DI_BAWAH_TERIKAT → angka terikat dari server (untuk dialog konfirmasi); selain itu null. */
export function terikatDariGalat(e: unknown): number | null {
  if (!(e instanceof GalatAdmin) || e.kode !== "STOK_DI_BAWAH_TERIKAT") return null;
  const r = e.rincian as { terikat?: unknown } | null;
  return typeof r?.terikat === "number" ? r.terikat : null;
}

/**
 * Menu panel untuk admin TERBATAS (`operasional_gudang`): hanya menu yang rutenya berkelas GUDANG/DIRI (stok &
 * impor stok di gudang cakupannya). Menu lain akan dijawab 403 oleh server, jadi tidak ditampilkan.
 */
// T-080a: panel picking & antar juga berkelas GUDANG (disaring ke gudang cakupan di server).
export const MENU_CAKUPAN_GUDANG: ReadonlySet<string> = new Set([
  "/admin/stok",
  "/admin/pengiriman",
]);

export function menuTerlihat(
  cakupan: Saya["admin"]["cakupan"],
  menu: { ke: string; izin: string | null },
  izin: ReadonlySet<string>,
): boolean {
  if (menu.izin !== null && !izin.has(menu.izin)) return false;
  if (cakupan.jenis === "SEMUA") return true;
  return cakupan.gudang.length > 0 && MENU_CAKUPAN_GUDANG.has(menu.ke);
}

// ---------- Impor stok ----------

export type AksiImporStok = "BARU" | "UBAH" | "TETAP" | "GALAT";

export interface BarisPratinjauStok {
  nomor: number;
  skuSumber: string | null;
  kodeGudang: string | null;
  aksi: AksiImporStok;
  tersediaLama: number | null;
  tersediaBaru: number | null;
  terikat: number | null;
  peringatan: string[];
  galat: { kolom: string | null; kode: string; pesan: string }[];
}

export interface PratinjauImporStok {
  hashBerkas: string;
  ringkas: {
    total: number;
    baru: number;
    ubah: number;
    tetap: number;
    galat: number;
    diBawahTerikat: number;
  };
  perGudang: { kode: string; baru: number; ubah: number; tetap: number; diBawahTerikat: number }[];
  baris: BarisPratinjauStok[];
  bisaDiterapkan: boolean;
  perluKonfirmasi: boolean;
  tandaPratinjau: string;
  kunci: string;
  pernahDiterapkan: { id: string; pada: string } | null;
}

/** Tombol terapkan aktif hanya bila berkas bisa diterapkan dan peringatan terikat sudah dicentang. */
export function bolehTerapkanStok(p: PratinjauImporStok, konfirmasi: boolean): boolean {
  return p.bisaDiterapkan && (!p.perluKonfirmasi || konfirmasi);
}

export const apiImporStok = {
  async template(pemisah: "koma" | "titik-koma" = "koma"): Promise<string> {
    const r = await fetch(`/api/admin/impor-stok/template?pemisah=${pemisah}`, {
      headers: { accept: "text/csv" },
      credentials: "same-origin",
    });
    if (!r.ok)
      throw new GalatAdmin(r.status, `HTTP_${String(r.status)}`, "Gagal mengunduh template.");
    return r.text();
  },
  pratinjau: (bytes: Uint8Array, namaBerkas: string) =>
    minta<PratinjauImporStok>("POST", "/impor-stok/pratinjau", {
      berkasBase64: keBase64(bytes),
      namaBerkas,
    }),
  terapkan: (b: {
    bytes: Uint8Array;
    namaBerkas: string;
    hashBerkas: string;
    tandaPratinjau: string;
    kunci: string;
    alasan: string;
    kodeTotp: string;
    konfirmasiDiBawahTerikat: boolean;
  }) =>
    minta<{ id: string; diulang: boolean }>("POST", "/impor-stok/terapkan", {
      berkasBase64: keBase64(b.bytes),
      namaBerkas: b.namaBerkas,
      hashBerkas: b.hashBerkas,
      tandaPratinjau: b.tandaPratinjau,
      kunci: b.kunci,
      alasan: b.alasan,
      kodeTotp: b.kodeTotp,
      konfirmasiDiBawahTerikat: b.konfirmasiDiBawahTerikat,
    }),
};
