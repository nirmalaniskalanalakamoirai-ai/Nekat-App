// Port kuota promo untuk penerbitan tagihan (T-033 checkout) dan job kedaluwarsa (J-01).
// Implementasi PostgreSQL: `buatKuotaPromo` di @nekat/db (reservasi aman race, idempoten).
//
// Kontrak:
// - `reservasi` dipanggil DI DALAM transaksi penerbitan tagihan (engine-harga §6.1.6), setelah baris
//   invoice dibuat dan SEBELUM commit. Gagal (`ok: false`) → pemanggil menghitung ulang tagihan tanpa
//   promo itu (mis. kuota habis di detik terakhir) — jangan pernah menerbitkan potongan tanpa reservasi.
// - Idempoten per (aturan, tagihan): panggilan ulang untuk pasangan yang sama tidak menambah `terpakai`.
// - Sekali pakai per tagihan: paling banyak satu diskon dan satu gratis ongkir hidup per tagihan (P-15).
// - Pelepasan OTOMATIS di DB saat status tagihan → KEDALUWARSA / DIBATALKAN (trigger 0013); LUNAS →
//   TERPAKAI. Tagihan gabungan (K-37) membawa reservasi tagihan yang digantikannya (transitif):
//   reservasi hidup di tagihan lama dianggap milik tagihan gabungan (tidak memakan kuota dua kali).
// - URUTAN WAJIB (K-37): ubah status tagihan lama ke DIGANTI dan terbitkan gabungan (dengan
//   `menggantikan_invoice_ids`) DULU, baru panggil `reservasi` untuk tagihan gabungan.
// - `lepas` manual hanya untuk tagihan yang tidak lewat status itu (mis. kompensasi T-033).

export type JenisAturanPromo = "DISKON" | "GRATIS_ONGKIR";

export interface PerintahReservasiPromo {
  readonly jenis: JenisAturanPromo;
  readonly aturanId: string;
  readonly invoiceId: string;
  readonly akunId: string;
}

export type AlasanReservasiGagal =
  | "ATURAN_TIDAK_ADA"
  | "ATURAN_TIDAK_BERLAKU"
  | "KUOTA_HABIS"
  | "BATAS_PER_AKUN_TERCAPAI"
  | "TAGIHAN_TIDAK_AKTIF"
  /** akunId bukan pembayar tagihan dan bukan peserta aktif `invoice_peserta`. */
  | "AKUN_BUKAN_PESERTA"
  | "SUDAH_ADA_PROMO_LAIN"
  | "SUDAH_DILEPAS";

export type HasilReservasiPromo =
  | { readonly ok: true; readonly pemakaianId: string; readonly baru: boolean }
  | { readonly ok: false; readonly alasan: AlasanReservasiGagal };

/** `E` = eksekutor transaksi milik implementasi (mis. transaksi Drizzle). */
export interface PortKuotaPromo<E> {
  reservasi(ex: E, p: PerintahReservasiPromo): Promise<HasilReservasiPromo>;
  /** Lepas semua reservasi DIRESERVASI milik tagihan; mengembalikan jumlah yang dilepas. */
  lepas(ex: E, invoiceId: string): Promise<number>;
  /** Reservasi hidup akun per aturan (untuk `KonteksPromo.pemakaianAkun`). */
  pemakaianAkun(ex: E, akunId: string, jenis: JenisAturanPromo): Promise<Map<string, number>>;
}
