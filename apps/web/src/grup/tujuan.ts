// Pemilihan tempat ambil barang untuk "Ikut grup" (T-024b, LG-01). Fungsi murni.
// Sumber: GET /api/zona (kode drop point publik) + zona terpilih di HP. Server memetakan kode → id
// HANYA di zona grup; kode zona lain ditolak 422 TUJUAN_TIDAK_VALID.
// TIDAK ada aturan "drop point bawaan": pengguna memilih sendiri. Satu-satunya pengecualian, zona
// dengan tepat satu drop point boleh langsung terpilih (tetap ditampilkan).
import type { DropPointPublik, ZonaPublik } from "../zona/api";
import type { TujuanKirim } from "./api";

export type PilihanTempat =
  /** Zona belum dipilih di HP → arahkan ke H-01. */
  | { readonly jenis: "BELUM_ADA_ZONA" }
  /** Zona tersimpan tidak ada lagi di daftar (konfigurasi berubah) → pilih zona ulang. */
  | { readonly jenis: "ZONA_TIDAK_DIKENAL" }
  | {
      readonly jenis: "SIAP";
      readonly zonaKode: string;
      readonly namaKelurahan: string;
      readonly dropPoint: readonly DropPointPublik[];
      /** Kode yang langsung terpilih: hanya bila zona punya tepat satu drop point. */
      readonly terpilihAwal: string | null;
    };

export function siapkanPilihan(
  zonaKode: string | null,
  daftar: readonly ZonaPublik[],
): PilihanTempat {
  if (zonaKode === null) return { jenis: "BELUM_ADA_ZONA" };
  const z = daftar.find((x) => x.kode === zonaKode);
  if (!z || z.dropPoint.length === 0) return { jenis: "ZONA_TIDAK_DIKENAL" };
  const satu = z.dropPoint.length === 1 ? (z.dropPoint[0]?.kode ?? null) : null;
  return {
    jenis: "SIAP",
    zonaKode: z.kode,
    namaKelurahan: z.namaKelurahan,
    dropPoint: z.dropPoint,
    terpilihAwal: satu,
  };
}

/** Pilihan pengguna, atau pilihan awal (zona satu drop point). Kode di luar daftar diabaikan. */
export function kodeTerpilih(pilihan: PilihanTempat, dipilih: string | null): string | null {
  if (pilihan.jenis !== "SIAP") return null;
  const kode = dipilih ?? pilihan.terpilihAwal;
  return kode !== null && pilihan.dropPoint.some((d) => d.kode === kode) ? kode : null;
}

/** Body `tujuan` gabung (bentuk kode, LG-01); null = belum ada pilihan sah. */
export function tujuanDariPilihan(
  pilihan: PilihanTempat,
  dipilih: string | null,
): TujuanKirim | null {
  const kode = kodeTerpilih(pilihan, dipilih);
  return kode === null ? null : { jenis: "DROP_POINT", dropPointKode: kode };
}

/** Nama drop point terpilih (untuk kalimat setelah ikut). */
export function namaTerpilih(pilihan: PilihanTempat, dipilih: string | null): string | null {
  const kode = kodeTerpilih(pilihan, dipilih);
  if (pilihan.jenis !== "SIAP" || kode === null) return null;
  return pilihan.dropPoint.find((d) => d.kode === kode)?.nama ?? null;
}

/**
 * Alasan tombol "Ikut grup" nonaktif (tampil tepat di bawah tombol); null = tombol boleh ditekan.
 * Keadaan memuat/gagal dibedakan dari "belum memilih" supaya pengguna tidak diminta memilih dari
 * daftar yang belum tampil.
 */
export function keteranganTombolIkut(m: {
  readonly pilihan: PilihanTempat | null;
  readonly memuat: boolean;
  readonly gagal: boolean;
  readonly tujuan: TujuanKirim | null;
}): string | null {
  if (m.tujuan) return null;
  const p = m.pilihan;
  if (p?.jenis === "BELUM_ADA_ZONA") return "Pilih zonamu dulu untuk ikut grup.";
  if (p?.jenis === "ZONA_TIDAK_DIKENAL") return "Pilih ulang zonamu dulu untuk ikut grup.";
  if (!p) {
    if (m.gagal) return "Daftar tempat ambil belum termuat. Tekan “Coba lagi”.";
    return m.memuat ? "Daftar tempat ambil sedang dimuat…" : "Daftar tempat ambil belum termuat.";
  }
  return "Pilih tempat ambil barang dulu.";
}

/** Kalimat setelah berhasil ikut (tanpa harga; tagihan terbit nanti). */
export function teksSetelahIkut(namaTempat: string | null): string {
  const tempat = namaTempat ? ` Barang kamu diambil di ${namaTempat}.` : "";
  return `Kamu sudah ikut grup.${tempat} Belum bayar sekarang — tagihan terbit nanti.`;
}
