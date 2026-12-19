// Impor CSV produk (T-038): klien API + logika murni halaman (base64, ringkasan, laporan galat CSV aman).
// Selaras apps/api/src/admin/rute-impor.ts. Validasi sebenarnya di server; di sini hanya kenyamanan.
import { GalatAdmin, minta } from "./api";

/** Sama dengan BATAS_IMPOR.maksByte di domain (server tetap memeriksa). */
export const MAKS_BYTE_IMPOR = 2 * 1024 * 1024;

export type AksiImpor = "BARU" | "UBAH" | "TETAP" | "GALAT";

export interface GalatBarisWeb {
  kolom: string | null;
  kode: string;
  pesan: string;
}

export interface BarisPratinjau {
  nomor: number;
  skuSumber: string | null;
  kodeSatuan: string | null;
  nama: string | null;
  aksi: AksiImpor;
  produkBaru: boolean;
  tayang: boolean | null;
  alasanTidakTayang: string[];
  kolomBerubah: string[];
  galat: GalatBarisWeb[];
  peringatan: { kode: string; pesan: string }[];
}

export interface PratinjauImpor {
  hashBerkas: string;
  pemisah: string;
  adaBom: boolean;
  sumberInventori: "local" | "gudang";
  bolehUbahHarga: boolean;
  ringkas: { total: number; baru: number; ubah: number; tetap: number; galat: number };
  baris: BarisPratinjau[];
  bisaDiterapkan: boolean;
  tandaPratinjau: string;
  kunci: string;
  pernahDiterapkan: { id: string; pada: string } | null;
}

export interface GalatBerkasWeb {
  kode: string;
  pesan: string;
  baris: number | null;
}

export interface HasilTerapkan {
  id: string;
  diulang: boolean;
  ringkasan: {
    ringkas?: {
      total: number;
      baru: number;
      ubah: number;
      tetap: number;
      galat: number;
      ditolakDb: number;
      produkDiterapkan: number;
    };
    baris?: { nomor: number; aksi: string; kodeGalat: string[] }[];
  };
}

/** Byte berkas → base64 (dipotong per 32 KB agar tidak melewati batas argumen `String.fromCharCode`). */
export function keBase64(bytes: Uint8Array): string {
  let biner = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    biner += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(biner);
}

export const LABEL_AKSI: Readonly<Record<AksiImpor, string>> = {
  BARU: "Baru",
  UBAH: "Ubah",
  TETAP: "Tetap",
  GALAT: "Galat",
};

export const KELAS_AKSI: Readonly<Record<AksiImpor, string>> = {
  BARU: "chip chip--success",
  UBAH: "chip chip--group",
  TETAP: "chip",
  GALAT: "chip chip--danger",
};

export type FilterImpor = "semua" | AksiImpor;

export function saringBaris(baris: readonly BarisPratinjau[], f: FilterImpor): BarisPratinjau[] {
  return f === "semua" ? [...baris] : baris.filter((b) => b.aksi === f);
}

/** Jumlah baris yang akan diterapkan (BARU + UBAH). */
export function jumlahDiterapkan(r: PratinjauImpor["ringkas"]): number {
  return r.baru + r.ubah;
}

/**
 * Sel CSV aman untuk LAPORAN galat yang diunduh admin (CWE-1236): sel diawali = + - @ (termasuk spasi di depan
 * dan versi lebar penuh), tab, atau CR diberi awalan `'`; sel berisi pemisah/kutip/baris baru dikutip.
 */
export function selCsvAman(nilai: string | number | null): string {
  if (nilai === null) return "";
  let s = typeof nilai === "number" ? String(nilai) : nilai;
  if (typeof nilai === "string" && /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/.test(s.trimStart())) {
    s = `'${s}`;
  }
  return /[",;\t\r\n']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Laporan per baris (galat & peringatan) sebagai CSV aman, UTF-8 BOM, CRLF. */
export function laporanCsv(baris: readonly BarisPratinjau[]): string {
  const kepala = ["baris", "sku_sumber", "kode_satuan", "aksi", "jenis", "kolom", "kode", "pesan"];
  const isi: (string | number | null)[][] = [];
  for (const b of baris) {
    const dasar = [b.nomor, b.skuSumber, b.kodeSatuan, b.aksi];
    if (b.galat.length === 0 && b.peringatan.length === 0) isi.push([...dasar, "", "", "", ""]);
    for (const g of b.galat) isi.push([...dasar, "galat", g.kolom, g.kode, g.pesan]);
    for (const p of b.peringatan) isi.push([...dasar, "peringatan", null, p.kode, p.pesan]);
  }
  return `\uFEFF${[kepala, ...isi].map((r) => r.map(selCsvAman).join(",")).join("\r\n")}\r\n`;
}

/** Unduh teks sebagai berkas (tanpa menyimpan di server). */
export function unduhTeks(isi: string, nama: string): void {
  const url = URL.createObjectURL(new Blob([isi], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = nama;
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 1000);
}

export const apiImpor = {
  async template(): Promise<string> {
    const r = await fetch("/api/admin/impor-produk/template", {
      headers: { accept: "text/csv" },
      credentials: "same-origin",
    });
    if (!r.ok) {
      const isi = (await r.json().catch(() => null)) as { kode?: string; pesan?: string } | null;
      throw new GalatAdmin(
        r.status,
        isi?.kode ?? `HTTP_${String(r.status)}`,
        isi?.pesan ?? "Gagal mengunduh template.",
      );
    }
    return r.text();
  },
  pratinjau: (berkasBase64: string, namaBerkas: string) =>
    minta<PratinjauImpor>("POST", "/impor-produk/pratinjau", { berkasBase64, namaBerkas }),
  terapkan: (b: {
    berkasBase64: string;
    namaBerkas: string;
    hashBerkas: string;
    tandaPratinjau: string;
    kunci: string;
    alasan: string;
    kodeTotp: string;
  }) => minta<HasilTerapkan>("POST", "/impor-produk/terapkan", b),
};
