// Tujuan tombol tambah (T-064; U-03 & DP-04 DIPUTUSKAN 2026-12-24 sementara, rekomendasi T-008 §7 U-03):
//   - tanpa grup berjalan            → keranjang biasa (beli sendiri, keranjang sementara per zona);
//   - tepat 1 grup berjalan          → langsung ke keranjang grup itu (PUT) + snackbar "Masuk ke Grupmu";
//   - > 1 grup berjalan              → lembar "Masukkan ke mana?" (daftar grup + jadwal + "Keranjang biasa").
// Grup bertagihan bukan pilihan (`grupBerjalan` sudah membuangnya). Grup yang tagihannya terbit di antara
// muat dan tambah (409 GRUP_TUTUP/SLOT_DITUTUP) → barang masuk keranjang biasa + snackbar penjelas.
// Pilihan di lembar diingat selama sesi tab (sessionStorage) sebagai pilihan yang difokuskan lebih dulu.
//
// Harga/qty tidak dihitung klien: qty baru = qty grup terbaru dari server + 1 (PUT absolut, idempoten).
import { apiGrup, GalatGrup, mintaGrup, type GrupSaya } from "./api";
import { pathApiGrup } from "./kode";

export type TujuanTambah =
  | { readonly jenis: "KERANJANG" }
  | { readonly jenis: "GRUP"; readonly kode: string }
  | { readonly jenis: "PILIH"; readonly grup: readonly GrupSaya[] };

/**
 * Grup yang boleh menjadi tujuan tombol tambah: hanya grup di zona katalog aktif (harga & stok katalog
 * berasal dari gudang zona itu). Grup zona lain tidak ditawarkan (tetap tampil di pita). Tanpa zona aktif /
 * zona grup tidak diketahui → tidak ditawarkan.
 */
export function grupDiZona(grup: readonly GrupSaya[], zonaKode: string | undefined): GrupSaya[] {
  if (zonaKode === undefined) return [];
  return grup.filter((g) => g.zonaKode === zonaKode);
}

/** Keputusan tujuan dari hasil `grupDiZona(grupBerjalan(…))` (urutan server: cut-off terdekat dulu). */
export function tujuanTambah(grup: readonly GrupSaya[]): TujuanTambah {
  const satu = grup.length === 1 ? grup[0] : undefined;
  if (satu) return { jenis: "GRUP", kode: satu.kode };
  if (grup.length > 1) return { jenis: "PILIH", grup };
  return { jenis: "KERANJANG" };
}

/** Pilihan lembar: kode grup atau keranjang biasa. */
export type PilihanTambah =
  { readonly jenis: "GRUP"; readonly kode: string } | { readonly jenis: "KERANJANG" };

const KUNCI_SESI = "nekat.tujuanTambah";
const NILAI_KERANJANG = "KERANJANG";

/** Pilihan terakhir di lembar (sesi tab). Penyimpanan tidak tersedia → null. */
export function bacaPilihanSesi(): string | null {
  try {
    return window.sessionStorage.getItem(KUNCI_SESI);
  } catch {
    return null;
  }
}

export function simpanPilihanSesi(p: PilihanTambah): void {
  try {
    window.sessionStorage.setItem(KUNCI_SESI, p.jenis === "GRUP" ? p.kode : NILAI_KERANJANG);
  } catch {
    // Mode privat / penyimpanan diblokir: pilihan tidak diingat, alur tetap jalan.
  }
}

/** Opsi yang difokuskan saat lembar dibuka: pilihan sesi bila masih ada, selain itu grup pertama. */
export function opsiAwal(grup: readonly GrupSaya[], tersimpan: string | null): string {
  if (tersimpan === NILAI_KERANJANG) return NILAI_KERANJANG;
  if (tersimpan !== null && grup.some((g) => g.kode === tersimpan)) return tersimpan;
  return grup[0]?.kode ?? NILAI_KERANJANG;
}

export const OPSI_KERANJANG = NILAI_KERANJANG;

/** Galat yang berarti grup sudah tidak menerima barang → alihkan ke keranjang biasa (U-03). */
export function grupSudahTutup(e: unknown): boolean {
  return (
    e instanceof GalatGrup &&
    (e.kode === "GRUP_TUTUP" || e.kode === "SLOT_DITUTUP" || e.kode === "SLOT_TERLALU_DEKAT_CUTOFF")
  );
}

export interface HasilTambahGrup {
  /** Qty baru satuan ini di keranjang grup. */
  readonly qty: number;
  /**
   * `syarat.terpenuhi` grup berubah karena tambahan ini (atau tidak bisa dipastikan) → harga per sesi di
   * katalog (KP-01) perlu dimuat ulang. false = harga katalog tetap.
   */
  readonly syaratBerubah: boolean;
}

/**
 * Tambah 1 satuan ke keranjang grup: baca qty terbaru (GET /api/grup/:kode) lalu PUT qty + 1. Tagihan
 * sudah terbit → `GalatGrup` 409 GRUP_TUTUP (pemanggil mengalihkan).
 */
export async function tambahSatuKeGrup(
  kode: string,
  satuanJualId: string,
): Promise<HasilTambahGrup> {
  const b = await apiGrup.baca(kode);
  if (b.jenis !== "ANGGOTA") {
    throw new GalatGrup(404, "GRUP_TIDAK_DITEMUKAN", "Link grup tidak ditemukan.");
  }
  if (b.grup.tagihanTerbit) {
    throw new GalatGrup(409, "GRUP_TUTUP", "Tagihan grup sudah terbit.");
  }
  const lama = b.keranjang.baris.find((x) => x.satuanJualId === satuanJualId)?.qty ?? 0;
  const baru = lama + 1;
  const sebelum = b.grup.syarat.terpenuhi as unknown;
  const r = await mintaGrup<{ grup?: { syarat?: { terpenuhi?: unknown } } } | null>(
    "PUT",
    pathApiGrup(kode, `/keranjang/${encodeURIComponent(satuanJualId)}`),
    { qty: baru },
  );
  const sesudah = r?.grup?.syarat?.terpenuhi;
  return {
    qty: baru,
    syaratBerubah:
      typeof sesudah !== "boolean" || typeof sebelum !== "boolean" || sesudah !== sebelum,
  };
}
