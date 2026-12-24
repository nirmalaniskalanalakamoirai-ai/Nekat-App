// Klien API alamat pembeli (T-052a; kontrak apps/api/src/alamat/rute.ts).
// Transport, CSRF (403 CSRF_TIDAK_VALID → segarkan + ulang SEKALI), dan galat memakai `mintaGrup`.
// Zona alamat ditentukan SERVER dari titik; klien hanya mengirim zona yang sedang dipilih untuk dicocokkan.
// Koordinat hanya dikirim saat menambah alamat; tidak disimpan di HP dan tidak pernah dikembalikan server.
import { mintaGrup } from "../grup/api";

export interface AlamatPembeli {
  readonly id: string;
  readonly label: string | null;
  readonly alamatTeks: string;
  readonly patokan: string | null;
  readonly catatanKurir: string | null;
  /** null = di luar zona / zona tidak aktif lagi. */
  readonly zonaKode: string | null;
  /** Titik rumah sudah dipin (wajib untuk ongkir antar rumah). */
  readonly adaTitik: boolean;
}

export interface DataAlamatBaru {
  readonly label: string | null;
  readonly alamatTeks: string;
  readonly patokan: string | null;
  readonly catatanKurir: string | null;
  readonly lat: number;
  readonly lng: number;
  readonly zonaKode: string;
}

export const apiAlamat = {
  daftar: () => mintaGrup<{ alamat: AlamatPembeli[] }>("GET", "/api/alamat"),
  tambah: (d: DataAlamatBaru) => mintaGrup<AlamatPembeli>("POST", "/api/alamat", d),
  hapus: (id: string) =>
    mintaGrup<null>("DELETE", `/api/alamat/${encodeURIComponent(id)}`, undefined),
};
