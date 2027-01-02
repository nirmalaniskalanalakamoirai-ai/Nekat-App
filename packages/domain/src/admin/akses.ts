// T-036: aturan akses admin (fungsi murni): RBAC per izin, penguncian akun, redaksi isi log.
// ADR-0001 §7 & T-004 §3.3: peran (`owner`, `admin`; T-072 AG-01: + `operasional_senior`, `cs`), izin per aksi
// `<domain>.<aksi>`. Pemetaan peran → izin ada di seed DB (`packages/db/src/seed.ts`) + migrasi.

/**
 * Peran admin (T-072, AG-01 DIPUTUSKAN 24 Des 2026 sementara):
 *   owner               semua izin.
 *   admin               izin operasional harian; TANPA `grup.batalkan` & `slot.batalkan`.
 *   operasional_senior  izin admin + `grup.batalkan` & `slot.batalkan`.
 *   cs                  baca saja (grup, pesanan, COD, pengiriman) + `pii.lihat` (kontak penuh lewat tombol
 *                       tercatat, AG-06); tanpa `pesanan.ekspor`.
 *   operasional_gudang  T-078b (F2-09, MG-03/MG-04 bawaan): stok + pengiriman + kontak, HANYA di gudang cakupannya
 *                       (`admin_gudang`). Eksklusif (tidak bisa digabung peran lain); nol gudang = tanpa akses.
 */
export const PERAN_ADMIN = [
  "owner",
  "admin",
  "operasional_senior",
  "cs",
  "operasional_gudang",
] as const;
export type PeranAdmin = (typeof PERAN_ADMIN)[number];

/** T-078b: peran bercakupan gudang (ADR-0002 K4). */
export const PERAN_OPERASIONAL_GUDANG = "operasional_gudang" satisfies PeranAdmin;

/** Gudang dalam cakupan admin (tanpa PII). */
export interface GudangCakupan {
  readonly id: string;
  readonly kode: string;
  readonly nama: string;
}

/**
 * Cakupan gudang admin (spec T-077 §3.2). `SEMUA` = semua admin selain `operasional_gudang`. `TERBATAS` = hanya
 * gudang di `admin_gudang`; daftar kosong = tidak ada akses ke rute GUDANG (gagal tertutup).
 */
export type CakupanGudang =
  | { readonly jenis: "SEMUA" }
  | { readonly jenis: "TERBATAS"; readonly gudang: readonly GudangCakupan[] };

/**
 * Kelas cakupan rute admin (config rute Fastify `cakupanGudang`). `undefined` diperlakukan sebagai `GLOBAL`.
 *   DIRI    data sesi sendiri (keluar, profil).
 *   GLOBAL  data lintas gudang / tanpa dimensi gudang → admin TERBATAS selalu ditolak.
 *   GUDANG  gudang diturunkan dari sumber daya tidak berubah; di luar cakupan → 404 identik id tak ada.
 */
export const KELAS_CAKUPAN_RUTE = ["GLOBAL", "GUDANG", "DIRI"] as const;
export type KelasCakupanRute = (typeof KELAS_CAKUPAN_RUTE)[number];

export function tentukanCakupan(
  peran: readonly string[],
  gudang: readonly GudangCakupan[],
): CakupanGudang {
  if (!peran.includes(PERAN_OPERASIONAL_GUDANG)) return { jenis: "SEMUA" };
  return {
    jenis: "TERBATAS",
    gudang: [...gudang].sort((a, b) => (a.kode < b.kode ? -1 : a.kode > b.kode ? 1 : 0)),
  };
}

/**
 * Putusan lapis cakupan di hook preValidation admin (sesudah sesi & CSRF, SEBELUM cek izin):
 *   LOLOS               lanjut ke cek izin rute.
 *   TOLAK               403 TANPA_IZIN (body identik dengan tanpa izin).
 *   TOLAK_TANPA_CAKUPAN 403 TANPA_IZIN + alert `ADMIN_TANPA_CAKUPAN` (TERBATAS dengan nol gudang di rute GUDANG).
 */
export function putusanCakupanRute(
  cakupan: CakupanGudang,
  kelas: KelasCakupanRute | undefined,
): "LOLOS" | "TOLAK" | "TOLAK_TANPA_CAKUPAN" {
  if (cakupan.jenis === "SEMUA") return "LOLOS";
  const k = kelas ?? "GLOBAL";
  if (k === "DIRI") return "LOLOS";
  if (k === "GUDANG") return cakupan.gudang.length > 0 ? "LOLOS" : "TOLAK_TANPA_CAKUPAN";
  return "TOLAK";
}

/** true bila gudang boleh disentuh admin (SEMUA → selalu). */
export function dalamCakupanGudang(cakupan: CakupanGudang, gudangId: string): boolean {
  return cakupan.jenis === "SEMUA" || cakupan.gudang.some((g) => g.id === gudangId);
}

/** Id gudang penyaring daftar di repo; null = tanpa saringan (SEMUA). */
export function saringanGudang(cakupan: CakupanGudang): readonly string[] | null {
  return cakupan.jenis === "SEMUA" ? null : cakupan.gudang.map((g) => g.id);
}

export function peranAdminSah(v: string): v is PeranAdmin {
  return (PERAN_ADMIN as readonly string[]).includes(v);
}

/** Izin yang dipakai panel admin T-036. Daftar lengkap & pemetaan peran ada di seed DB (T-004 §3.3). */
export const IZIN = {
  PRODUK_UBAH: "produk.ubah",
  STOK_UBAH: "stok.ubah",
  /**
   * T-038 (migrasi 0019): impor CSV produk/SKU/satuan jual (TOTP ulang + alasan). Kolom modal/harga/MOQ/bebas PPN
   * di CSV tetap butuh `harga.ubah` (diperiksa per baris).
   */
  PRODUK_IMPOR: "produk.impor",
  /** T-037: modal, timpaan modal, margin/harga per level, MOQ, tier grup, bebas PPN (seed T-013). */
  HARGA_UBAH: "harga.ubah",
  /** T-031: armada & tarif ongkir fallback panel admin. */
  ONGKIR_UBAH: "ongkir.ubah",
  /** T-032: aturan diskon & gratis ongkir. */
  PROMO_UBAH: "promo.ubah",
  /** T-032: konfigurasi β batas bawah margin promo (K-16); seed: hanya owner. */
  KONFIGURASI_UBAH: "konfigurasi.ubah",
  ADMIN_KELOLA: "admin.kelola",
  // T-039 admin grup & pesanan: izin TERPISAH per tindakan (seed + migrasi 0016).
  /** Baca daftar/detail grup, slot, antrean tinjauan grup (data tersamar). */
  GRUP_LIHAT: "grup.lihat",
  /** G7: minta evaluasi ulang grup DITAHAN (lepas tahanan → kunci harga bila pagar lolos). */
  GRUP_LEPAS_TAHAN: "grup.lepas_tahan",
  /** G8: batalkan grup DITAHAN + refund ke saldo pembayar. */
  GRUP_BATALKAN: "grup.batalkan",
  /** F-21: batalkan slot operasional + pindahkan grup berharga terkunci ke slot pengganti. */
  SLOT_BATALKAN: "slot.batalkan",
  /** Tutup catatan tinjauan grup yang sudah tidak DITAHAN (tanpa uang). */
  TINJAUAN_TANGANI: "tinjauan.tangani",
  /** Daftar pesanan/tagihan (tanpa PII). */
  PESANAN_LIHAT: "pesanan.lihat",
  /** Ekspor ringkas pesanan (CSV tanpa PII, tercatat). */
  PESANAN_EKSPOR: "pesanan.ekspor",
  /**
   * Lihat nama & nomor HP tersamar peserta (T-039). T-040: juga syarat unduh/cetak daftar antar BERISI
   * nama, HP & alamat penerima (O-12 DEFAULT: hanya panel ber-TOTP, setiap unduhan tercatat).
   */
  PII_LIHAT: "pii.lihat",
  // T-040 (migrasi 0017): picking & daftar antar.
  /** Daftar picking & daftar antar per slot (tanpa kontak/alamat), termasuk unduh/cetak tanpa kontak. */
  PENGIRIMAN_LIHAT: "pengiriman.lihat",
  /**
   * T-072 (migrasi 0033): unduh/cetak daftar antar BERKONTAK (nama, HP, alamat semua penerima satu slot) — wajib
   * bersama `pii.lihat` + TOTP ulang. owner, admin, operasional_senior; BUKAN cs (cs hanya tombol per paket AG-06).
   */
  PENGIRIMAN_UNDUH_KONTAK: "pengiriman.unduh_kontak",
  /** Ubah status kirim paket (alasan wajib, log_admin + log_audit). */
  PENGIRIMAN_UBAH_STATUS: "pengiriman.ubah_status",
  /**
   * T-062 (migrasi kode ambil, PK-11): serah paket di drop point dengan mencocokkan kode ambil pembeli
   * (batas laju + kunci salah berulang). Serah TANPA kode tetap lewat `pengiriman.ubah_status` + TOTP ulang.
   */
  PENGIRIMAN_SERAH_KODE: "pengiriman.serah_kode",
  // T-041 (migrasi 0020): laporan harian owner.
  /** Riwayat laporan harian per tanggal + unduh CSV TANPA nominal uang (hitungan saja). */
  LAPORAN_LIHAT: "laporan.lihat",
  /**
   * Nominal uang laporan (seed T-013, hanya owner). Di panel laporan harian juga wajib TOTP ulang per
   * tampilan/unduhan (N-11: angka uang hanya di panel ber-TOTP; LH-02).
   */
  LAPORAN_KEUANGAN: "laporan.keuangan",
  // T-034 (migrasi 0021): COD, izin terpisah per tindakan.
  /** Lihat status COD akun (tersamar; HP tersamar hanya dengan pii.lihat), riwayat, nilai KPI & batas. */
  COD_LIHAT: "cod.lihat",
  /** Cabut COD akun secara manual (§10.5): alasan wajib, TOTP ulang, log_admin + log_audit + log_status_cod. */
  COD_CABUT: "cod.cabut",
  /** Simpan versi baru nilai KPI COD (keputusan §2: bisa diubah admin): alasan wajib, TOTP ulang. */
  COD_AMBANG_UBAH: "cod.ambang_ubah",
  // T-072 (migrasi 0033): K-53 blokir COD & K-54 pembatalan manual pesanan COD (TOTP ulang + alasan).
  /** K-53: tandai / lepas "blokir COD" akun (blokir → COD tidak pernah aktif lagi lewat KPI sampai dilepas). */
  COD_BLOKIR: "cod.blokir",
  /** K-54: batalkan pesanan COD terbuka secara manual (saldo kembali, reservasi dilepas, tanpa ongkir K-55). */
  COD_BATAL_PESANAN: "cod.batal_pesanan",
  // T-051 (migrasi 0022): penyelesaian pesanan COD, izin terpisah per tindakan (TOTP ulang + alasan).
  /** Catat tunai COD diterima (nomor bukti; four-eyes K-60 → menunggu persetujuan admin lain). */
  COD_TUNAI_CATAT: "cod.tunai_catat",
  /** Setujui/tolak konfirmasi tunai yang dicatat admin LAIN (four-eyes K-60). */
  COD_TUNAI_SETUJUI: "cod.tunai_setujui",
  /** Catat gagal antar / penolakan pesanan COD (§10.3). */
  COD_ANTAR_CATAT: "cod.antar_catat",
  // T-063 (keputusan.md §17 sementara): izin terpisah per tindakan (TOTP ulang + alasan).
  /** IND-04: jadwalkan ulang paket COD yang gagal antar ke slot lain (CD-09: tanpa jadwal ulang otomatis). */
  COD_JADWAL_ULANG: "cod.jadwal_ulang",
  /** IND-05/PK-04: catat barang pesanan individu yang batal kembali ke gudang (paket KEMBALI + retur stok). */
  PENGIRIMAN_RETUR: "pengiriman.retur",
  /** AC-02: catat selisih tunai COD (piutang/kerugian) — menunggu persetujuan owner lain. */
  COD_SELISIH_CATAT: "cod.selisih_catat",
  /** AC-02: setujui/tolak catatan selisih tunai admin LAIN (seed: hanya owner). */
  COD_SELISIH_SETUJUI: "cod.selisih_setujui",
  // T-065 (migrasi 0026→0029 saat merge): operasi pembayaran four-eyes (TT-04/AG-02/AG-03, DIPUTUSKAN 2026-12-24
  // sementara). Pengaju: owner & admin. Pemutus: hanya owner (setara `saldo.setujui`, karena memindah uang ke
  // saldo); pemutus wajib admin LAIN dari pengaju (CHECK DB).
  /** Ajukan "tutup tagihan" untuk tinjauan NOMINAL_TIDAK_COCOK (terima nominal / kembalikan ke saldo). */
  TAGIHAN_TUTUP_AJUKAN: "tagihan.tutup_ajukan",
  /** Setujui/tolak pengajuan tutup tagihan admin LAIN. */
  TAGIHAN_TUTUP_SETUJUI: "tagihan.tutup_setujui",
  /** Ajukan pelepasan DANA_DITAHAN (akun sudah AKTIF kembali). */
  DANA_LEPAS_AJUKAN: "dana.lepas_ajukan",
  /** Setujui/tolak pengajuan pelepasan dana admin LAIN. */
  DANA_LEPAS_SETUJUI: "dana.lepas_setujui",
  // T-082a1 (migrasi 0040, spec T-081 §3.6): akun usaha Mitra. Rute memakainya mulai T-082b.
  /** Antrean & data pengajuan Mitra tersamar (owner, admin, operasional_senior, cs). */
  MITRA_LIHAT: "mitra.lihat",
  /**
   * Setujui / tolak / minta perbaikan / cabut / izinkan ajukan ulang (TOTP ulang + alasan). Foto & alamat lengkap
   * pengajuan wajib `mitra.verifikasi` DAN `pii.lihat` (O3), jadi `cs` tidak bisa membukanya.
   */
  MITRA_VERIFIKASI: "mitra.verifikasi",
} as const;

/** true bila admin memegang izin yang diminta (tidak ada wildcard; owner pun lewat tabel izin). */
export function punyaIzin(izinAdmin: ReadonlySet<string>, izin: string): boolean {
  return izinAdmin.has(izin);
}

/** Kebijakan penguncian (CWE-307). Bukan angka bisnis: nilai keamanan, dites. */
export interface KebijakanKunci {
  /** Gagal beruntun (kata sandi ATAU TOTP) sebelum dikunci. */
  readonly batasGagal: number;
  readonly lamaKunciMenit: number;
}

export const KEBIJAKAN_KUNCI_BAWAAN: KebijakanKunci = { batasGagal: 5, lamaKunciMenit: 15 };

export interface StatusKunci {
  readonly gagalBeruntun: number;
  readonly dikunciSampai: Date | null;
}

export function sedangDikunci(s: StatusKunci, sekarang: Date): boolean {
  return s.dikunciSampai !== null && s.dikunciSampai.getTime() > sekarang.getTime();
}

/**
 * Status setelah satu kegagalan. Kunci yang sudah lewat → penghitung mulai dari 1 lagi.
 * Mencapai batas → dikunci `lamaKunciMenit` sejak sekarang.
 */
export function setelahGagal(s: StatusKunci, sekarang: Date, k: KebijakanKunci): StatusKunci {
  const kunciLewat = s.dikunciSampai !== null && s.dikunciSampai.getTime() <= sekarang.getTime();
  const gagal = (kunciLewat ? 0 : s.gagalBeruntun) + 1;
  if (gagal >= k.batasGagal) {
    return {
      gagalBeruntun: gagal,
      dikunciSampai: new Date(sekarang.getTime() + k.lamaKunciMenit * 60_000),
    };
  }
  return { gagalBeruntun: gagal, dikunciSampai: kunciLewat ? null : s.dikunciSampai };
}

/** Kunci yang namanya menandakan rahasia/PII: nilainya tidak pernah masuk `log_admin`. */
const POLA_RAHASIA =
  /(sandi|password|totp|rahasia|secret|token|kode_?hash|pemulihan|otp|nomor_?hp|alamat|^ip$|^ip_|_ip$|ip_?hmac)/i;

export const TEKS_REDAKSI = "[REDAKSI]";

/** Salinan dalam objek untuk `log_admin.sebelum/sesudah` dengan nilai rahasia/PII diganti. */
export function redaksiUntukLog(nilai: unknown): unknown {
  if (Array.isArray(nilai)) return nilai.map(redaksiUntukLog);
  if (nilai instanceof Date) return nilai.toISOString();
  if (nilai !== null && typeof nilai === "object") {
    const hasil: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(nilai)) {
      hasil[k] = POLA_RAHASIA.test(k) ? TEKS_REDAKSI : redaksiUntukLog(v);
    }
    return hasil;
  }
  return nilai;
}

/** Hanya field yang berubah (untuk ringkasan log). Nilai dibandingkan sebagai JSON. */
export function bedaField(
  sebelum: Readonly<Record<string, unknown>>,
  sesudah: Readonly<Record<string, unknown>>,
): string[] {
  const kunci = new Set([...Object.keys(sebelum), ...Object.keys(sesudah)]);
  return [...kunci].filter((k) => JSON.stringify(sebelum[k]) !== JSON.stringify(sesudah[k])).sort();
}
