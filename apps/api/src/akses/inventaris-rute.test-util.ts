// T-044 / API-G12 (M10): inventaris SEMUA rute HTTP API beserta kelas aksesnya. Dipakai oleh:
//   - `inventaris-rute.test.ts`  (tanpa DB): daftar ini HARUS sama persis dengan rute yang terdaftar di
//     `buatApp`. Rute baru yang belum masuk inventaris → tes gagal (wajib diberi kelas + tes lintas akun).
//   - `akses-lintas-akun.int.test.ts` (PostgreSQL nyata): setiap kelas diuji sesuai aturannya.
// Kunci = "METHOD /path" persis seperti didaftarkan Fastify (HEAD otomatis untuk GET tidak ditulis).
// T-078b (ADR-0002 K4, spec T-077 §3.2): setiap rute admin bersesi diberi kelas `cakupan` (GLOBAL | GUDANG |
// DIRI). Sumber kebenaran saat runtime = `config.cakupanGudang` rute Fastify (`undefined` = GLOBAL); daftar ini
// HANYA tes: `inventaris-rute.test.ts` membandingkannya dengan config runtime setiap rute terdaftar.
import type { KelasCakupanRute } from "@nekat/domain";

/** Kelas akses satu rute. */
export type KelasRute =
  /** Tanpa sesi by design. `alasan` wajib supaya rute publik baru tidak lolos tanpa dipikirkan. */
  | { readonly jenis: "PUBLIK"; readonly alasan: string }
  /** Webhook gateway: token callback, bukan sesi (API-E01). */
  | { readonly jenis: "WEBHOOK" }
  /**
   * T-057: rute khusus development/test (didaftarkan hanya dengan opsi tertentu, lihat RUTE_OPSIONAL),
   * dibuka header token rahasia; tanpa token → 404 IDENTIK dengan rute tak dikenal. Sesi tidak berpengaruh.
   */
  | { readonly jenis: "DEV_TOKEN"; readonly alasan: string }
  /** Sesi pembeli, tanpa id di path: data selalu milik akun sesi (daftar tidak memuat milik akun lain). */
  | { readonly jenis: "PEMBELI" }
  /** Sesi pembeli + id/kode milik akun tertentu: akun lain → 404 IDENTIK dengan id yang tidak ada. */
  | {
      readonly jenis: "PEMBELI_ID";
      readonly sumber: "TAGIHAN" | "PESANAN" | "GRUP" | "ALAMAT" | "LINGKARAN" | "UNDANGAN";
    }
  /** Kode grup = kapabilitas link undangan (T-024): non-anggota boleh melihat ringkasan / bergabung. */
  | { readonly jenis: "PEMBELI_KAPABILITAS"; readonly alasan: string }
  /** Langkah masuk admin (kata sandi, TOTP). */
  | { readonly jenis: "ADMIN_PUBLIK" }
  /** Sesi admin penuh tanpa izin khusus. */
  | { readonly jenis: "ADMIN_SESI"; readonly alasan: string; readonly cakupan: KelasCakupanRute }
  /**
   * Sesi admin penuh + izin (`config.izinAdmin`). `izinHandler` = izin tambahan yang diperiksa di dalam
   * handler untuk sebagian isi (mis. nominal laporan butuh `laporan.keuangan`); diuji tersendiri.
   */
  | {
      readonly jenis: "ADMIN_IZIN";
      readonly izin: string;
      readonly izinHandler?: string;
      readonly cakupan: KelasCakupanRute;
    };

const publik = (alasan: string): KelasRute => ({ jenis: "PUBLIK", alasan });
/** Rute admin ber-izin kelas GLOBAL (admin TERBATAS → 403 apa pun izinnya). */
const izin = (i: string, izinHandler?: string): KelasRute =>
  izinHandler === undefined
    ? { jenis: "ADMIN_IZIN", izin: i, cakupan: "GLOBAL" }
    : { jenis: "ADMIN_IZIN", izin: i, izinHandler, cakupan: "GLOBAL" };
/** Rute admin ber-izin kelas GUDANG: WAJIB punya skenario lintas gudang (`akses-lintas-akun.int.test.ts`). */
const izinGudang = (i: string): KelasRute => ({ jenis: "ADMIN_IZIN", izin: i, cakupan: "GUDANG" });

export const INVENTARIS_RUTE: Readonly<Record<string, KelasRute>> = {
  // ---- Publik ----
  "GET /health": publik("liveness"),
  "GET /api/zona": publik("H-01 daftar zona & drop point publik"),
  "POST /api/zona/cek": publik("H-01 cek koordinat; koordinat tidak disimpan"),
  "GET /api/katalog/kategori": publik("katalog publik (T-025)"),
  "GET /api/katalog/produk": publik("katalog publik (T-025)"),
  "GET /api/katalog/produk/:id": publik("detail produk publik (T-025)"),
  "GET /api/legal/:jenis": publik("teks S&K / Kebijakan Privasi publik (T-017)"),
  "POST /api/masuk/otp": publik("langkah login OTP (T-016)"),
  "POST /api/masuk/verifikasi": publik("langkah login OTP (T-016)"),
  "POST /api/keluar": publik("logout idempoten: tanpa sesi = 204, tidak menyentuh data akun"),
  "POST /api/webhook/xendit": { jenis: "WEBHOOK" },
  // T-050/T-057: hanya WA_MODE=log + NODE_ENV development/test (server.ts), token wajib bila HOST non-loopback.
  "POST /api/dev/otp-terakhir": {
    jenis: "DEV_TOKEN",
    alasan: "kode OTP terakhir LogGateway untuk uji lokal/e2e; header x-nekat-dev-token",
  },

  // ---- Pembeli tanpa id (data milik sesi) ----
  "GET /api/saya": { jenis: "PEMBELI" },
  "GET /api/saldo": { jenis: "PEMBELI" },
  "GET /api/cod/saya": { jenis: "PEMBELI" },
  "GET /api/pesanan": { jenis: "PEMBELI" },
  "GET /api/persetujuan": { jenis: "PEMBELI" },
  "POST /api/persetujuan": { jenis: "PEMBELI" },
  "POST /api/grup": { jenis: "PEMBELI" },
  "GET /api/grup/saya": { jenis: "PEMBELI" },
  "GET /api/grup/slot-kirim": { jenis: "PEMBELI" },
  "POST /api/ongkir/pratinjau": { jenis: "PEMBELI" },
  // T-051 pesanan individu: id alamat/drop point/slot di body diselesaikan milik akun sesi (TC-G12-16b).
  "POST /api/pesanan-individu/pratinjau": { jenis: "PEMBELI" },
  "POST /api/pesanan-individu": { jenis: "PEMBELI" },
  "GET /api/pesanan-individu": { jenis: "PEMBELI" },
  // T-052a alamat pembeli: daftar & tambah selalu milik akun sesi.
  "GET /api/alamat": { jenis: "PEMBELI" },
  "POST /api/alamat": { jenis: "PEMBELI" },
  // T-071 pengaturan akun H-13 (W-05, N-10) & ringkasan aturan H-08: selalu milik akun sesi, tanpa id.
  "GET /api/akun/pengaturan": { jenis: "PEMBELI" },
  "PUT /api/akun/pengaturan": { jenis: "PEMBELI" },
  "GET /api/akun/ringkasan-aturan": { jenis: "PEMBELI" },
  // T-075a Lingkaran Belanja: daftar & tawaran selalu milik akun sesi (tanpa id akun lain).
  "GET /api/lingkaran": { jenis: "PEMBELI" },
  "GET /api/lingkaran/tawaran": { jenis: "PEMBELI" },
  // T-075b: kotak undangan selalu milik akun sesi.
  "GET /api/undangan": { jenis: "PEMBELI" },

  // ---- Pembeli ber-id (anti-IDOR) ----
  "POST /api/tagihan/:id/bayar": { jenis: "PEMBELI_ID", sumber: "TAGIHAN" },
  "GET /api/tagihan/:id/pembayaran": { jenis: "PEMBELI_ID", sumber: "TAGIHAN" },
  "POST /api/tagihan/:id/bayar-saldo": { jenis: "PEMBELI_ID", sumber: "TAGIHAN" },
  "GET /api/pesanan/:id": { jenis: "PEMBELI_ID", sumber: "PESANAN" },
  // T-067 (AG-09): anggota minta batal setelah jadwal grup dipindah F-21.
  "POST /api/pesanan/:id/minta-batal": { jenis: "PEMBELI_ID", sumber: "PESANAN" },
  "GET /api/pesanan-individu/:id": { jenis: "PEMBELI_ID", sumber: "PESANAN" },
  // T-062 kode ambil drop point: hanya pemilik paket; akun lain → 404 identik.
  "GET /api/pesanan/:id/kode-ambil": { jenis: "PEMBELI_ID", sumber: "PESANAN" },
  "GET /api/pesanan-individu/:id/kode-ambil": { jenis: "PEMBELI_ID", sumber: "PESANAN" },
  "DELETE /api/alamat/:id": { jenis: "PEMBELI_ID", sumber: "ALAMAT" },
  "PUT /api/grup/:kode/keranjang/:satuanJualId": { jenis: "PEMBELI_ID", sumber: "GRUP" },
  "DELETE /api/grup/:kode/keranjang/:satuanJualId": { jenis: "PEMBELI_ID", sumber: "GRUP" },
  "POST /api/grup/:kode/keluar": { jenis: "PEMBELI_ID", sumber: "GRUP" },
  "POST /api/grup/:kode/pindah-slot": { jenis: "PEMBELI_ID", sumber: "GRUP" },
  "GET /api/grup/:kode/checkout": { jenis: "PEMBELI_ID", sumber: "GRUP" },
  "PUT /api/grup/:kode/tujuan": { jenis: "PEMBELI_ID", sumber: "GRUP" },
  "PUT /api/grup/:kode/siap": { jenis: "PEMBELI_ID", sumber: "GRUP" },
  "POST /api/grup/:kode/tagihan": { jenis: "PEMBELI_ID", sumber: "GRUP" },
  // T-069 K-11/CO-01: pilihan lanjut harga satuan / batal — hanya peserta grup itu.
  "PUT /api/grup/:kode/pilihan-gagal": { jenis: "PEMBELI_ID", sumber: "GRUP" },
  // T-075a: simpan grup sebagai lingkaran — hanya host grup itu; bukan peserta → 404 identik.
  "POST /api/grup/:kode/lingkaran": { jenis: "PEMBELI_ID", sumber: "GRUP" },
  // T-075a: predikat akses pemilik ∨ anggota (SETUJU/DITOLAK) ∨ tawaran berlaku; lain → 404 identik (§7.2).
  "GET /api/lingkaran/:id": { jenis: "PEMBELI_ID", sumber: "LINGKARAN" },
  "PATCH /api/lingkaran/:id": { jenis: "PEMBELI_ID", sumber: "LINGKARAN" },
  "POST /api/lingkaran/:id/persetujuan": { jenis: "PEMBELI_ID", sumber: "LINGKARAN" },
  "POST /api/lingkaran/:id/keluar": { jenis: "PEMBELI_ID", sumber: "LINGKARAN" },
  // T-075b: "Belanja Bareng lagi" (pemilik) & tolak undangan (`WHERE id AND akun_id = sesi`).
  "POST /api/lingkaran/:id/belanja-lagi": { jenis: "PEMBELI_ID", sumber: "LINGKARAN" },
  "POST /api/undangan/:id/tolak": { jenis: "PEMBELI_ID", sumber: "UNDANGAN" },
  "GET /api/grup/:kode": {
    jenis: "PEMBELI_KAPABILITAS",
    alasan: "link undangan: non-anggota hanya melihat ringkasan tanpa data peserta (K-32, API-G03)",
  },
  "POST /api/grup/:kode/gabung": {
    jenis: "PEMBELI_KAPABILITAS",
    alasan:
      "link undangan: siapa pun yang memegang kode boleh bergabung (T-024); enumerasi = API-G06",
  },

  // ---- Admin ----
  "POST /api/admin/masuk": { jenis: "ADMIN_PUBLIK" },
  "POST /api/admin/masuk/totp": { jenis: "ADMIN_PUBLIK" },
  // T-078b: DIRI = data sesi sendiri (admin TERBATAS lolos).
  "POST /api/admin/keluar": {
    jenis: "ADMIN_SESI",
    alasan: "keluar dari sesi sendiri",
    cakupan: "DIRI",
  },
  "GET /api/admin/saya": { jenis: "ADMIN_SESI", alasan: "profil sesi sendiri", cakupan: "DIRI" },
  // MG-12 bawaan: log lintas gudang → GLOBAL (operasional_gudang 403).
  "GET /api/admin/log": {
    jenis: "ADMIN_SESI",
    alasan: "semua admin SEMUA boleh membaca log; log harga disaring untuk non-harga.ubah",
    cakupan: "GLOBAL",
  },
  "GET /api/admin/kategori": izin("produk.ubah"),
  "GET /api/admin/produk": izin("produk.ubah"),
  "GET /api/admin/produk/:id": izin("produk.ubah"),
  "POST /api/admin/produk": izin("produk.ubah"),
  "PATCH /api/admin/produk/:id": izin("produk.ubah"),
  "POST /api/admin/produk/:id/sku": izin("produk.ubah"),
  "PATCH /api/admin/sku/:id": izin("produk.ubah"),
  "POST /api/admin/sku/:id/satuan": izin("produk.ubah"),
  "PATCH /api/admin/satuan/:id": izin("produk.ubah"),
  // T-078b: daftar gudang disaring cakupan. T-079 (spec §6.3): stok & impor stok kelas GUDANG.
  "GET /api/admin/gudang": izinGudang("stok.ubah"),
  "GET /api/admin/stok": izinGudang("stok.ubah"),
  "PUT /api/admin/stok": izinGudang("stok.ubah"),
  "GET /api/admin/impor-stok/template": izinGudang("stok.impor"),
  "POST /api/admin/impor-stok/pratinjau": izinGudang("stok.impor"),
  "POST /api/admin/impor-stok/terapkan": izinGudang("stok.impor"),
  "GET /api/admin/harga": izin("harga.ubah"),
  "GET /api/admin/harga/produk/:id": izin("harga.ubah"),
  "POST /api/admin/harga/produk/:id/pratinjau": izin("harga.ubah"),
  "PUT /api/admin/harga/produk/:id": izin("harga.ubah"),
  "GET /api/admin/ongkir": izin("ongkir.ubah"),
  "PATCH /api/admin/ongkir/armada/:kode": izin("ongkir.ubah"),
  "POST /api/admin/ongkir/armada/:kode/tarif": izin("ongkir.ubah"),
  // T-071 AL-02: ongkir minimum antar rumah per zona (angka pemilik).
  "PATCH /api/admin/ongkir/zona/:kode": izin("ongkir.ubah"),
  "GET /api/admin/promo": izin("promo.ubah"),
  "PUT /api/admin/promo/konfigurasi": izin("konfigurasi.ubah"),
  "POST /api/admin/promo/diskon/pratinjau": izin("promo.ubah"),
  "POST /api/admin/promo/diskon": izin("promo.ubah"),
  "PUT /api/admin/promo/diskon/:id": izin("promo.ubah"),
  "PATCH /api/admin/promo/diskon/:id/status": izin("promo.ubah"),
  "POST /api/admin/promo/gratis-ongkir": izin("promo.ubah"),
  "PUT /api/admin/promo/gratis-ongkir/:id": izin("promo.ubah"),
  "PATCH /api/admin/promo/gratis-ongkir/:id/status": izin("promo.ubah"),
  "GET /api/admin/grup-opsi": izin("grup.lihat"),
  "GET /api/admin/grup": izin("grup.lihat"),
  "GET /api/admin/grup/:id": izin("grup.lihat"),
  "POST /api/admin/grup/:id/lepas-tahan": izin("grup.lepas_tahan"),
  "POST /api/admin/grup/:id/batalkan": izin("grup.batalkan"),
  // T-072 AG-06: kontak penuh per peserta (TOTP + alasan, tercatat).
  "POST /api/admin/grup/:id/peserta/:pesertaId/kontak": izin("pii.lihat"),
  "GET /api/admin/slot": izin("grup.lihat"),
  "POST /api/admin/slot/:id/batalkan": izin("slot.batalkan"),
  "GET /api/admin/tinjauan": izin("grup.lihat"),
  "POST /api/admin/tinjauan/:id/tutup": izin("tinjauan.tangani"),
  // T-065 operasi pembayaran four-eyes.
  "GET /api/admin/tinjauan/:id/operasi": izin("grup.lihat"),
  "POST /api/admin/tinjauan/:id/tutup-tagihan": izin("tagihan.tutup_ajukan"),
  "POST /api/admin/tinjauan/:id/tutup-tagihan/putuskan": izin("tagihan.tutup_setujui"),
  "POST /api/admin/tinjauan/:id/lepas-dana": izin("dana.lepas_ajukan"),
  "POST /api/admin/tinjauan/:id/lepas-dana/putuskan": izin("dana.lepas_setujui"),
  "GET /api/admin/pesanan": izin("pesanan.lihat"),
  "POST /api/admin/pesanan/ekspor": izin("pesanan.ekspor"),
  // T-080a (spec T-077 §7.3): semua rute picking & antar berkelas GUDANG (404 identik di luar cakupan).
  "GET /api/admin/pengiriman/slot": izinGudang("pengiriman.lihat"),
  "GET /api/admin/pengiriman/slot/:id": izinGudang("pengiriman.lihat"),
  "POST /api/admin/pengiriman/slot/:id/picking/unduh": izinGudang("pengiriman.lihat"),
  "POST /api/admin/pengiriman/slot/:id/antar/unduh": izinGudang("pengiriman.lihat"),
  "POST /api/admin/pengiriman/slot/:slotId/paket/:paketId/status":
    izinGudang("pengiriman.ubah_status"),
  // T-071 AL-02: verifikasi titik antar oleh kurir (kotak centang, tercatat).
  "POST /api/admin/pengiriman/slot/:slotId/paket/:paketId/verifikasi-titik":
    izinGudang("pengiriman.ubah_status"),
  "POST /api/admin/pengiriman/slot/:slotId/paket/:paketId/kontak": izinGudang("pii.lihat"),
  "POST /api/admin/pengiriman/slot/:slotId/paket/:paketId/serah-kode":
    izinGudang("pengiriman.serah_kode"),
  // T-038 impor CSV produk (kolom harga/produk juga diperiksa per baris: harga.ubah / produk.ubah, IC-08).
  "GET /api/admin/impor-produk/template": izin("produk.impor"),
  "POST /api/admin/impor-produk/pratinjau": izin("produk.impor"),
  "POST /api/admin/impor-produk/terapkan": izin("produk.impor"),
  // T-041 laporan harian: nominal hanya untuk laporan.keuangan (+ TOTP), diperiksa di handler.
  "GET /api/admin/laporan": izin("laporan.lihat"),
  "GET /api/admin/laporan/:tanggal": izin("laporan.lihat"),
  "POST /api/admin/laporan/:tanggal/nominal": izin("laporan.lihat", "laporan.keuangan"),
  "POST /api/admin/laporan/unduh": izin("laporan.lihat", "laporan.keuangan"),
  // T-034 COD: HP tersamar hanya dengan pii.lihat (tanpa itu disembunyikan; cari HP → 403, dites di cod.int).
  "GET /api/admin/cod": izin("cod.lihat"),
  "POST /api/admin/cod/cari": izin("cod.lihat"),
  "GET /api/admin/cod/akun/:id": izin("cod.lihat"),
  "POST /api/admin/cod/akun/:id/cabut": izin("cod.cabut"),
  "POST /api/admin/cod/akun/:id/blokir": izin("cod.blokir"),
  "GET /api/admin/cod/ambang": izin("cod.lihat"),
  "POST /api/admin/cod/ambang": izin("cod.ambang_ubah"),
  // T-051 penyelesaian pesanan COD (TOTP ulang per tindakan; four-eyes K-60 di repo & CHECK DB).
  "GET /api/admin/cod/pesanan": izin("cod.lihat"),
  "GET /api/admin/cod/pesanan/:id": izin("cod.lihat"),
  "POST /api/admin/cod/pesanan/:id/tunai": izin("cod.tunai_catat"),
  "POST /api/admin/cod/pesanan/:id/tunai/putuskan": izin("cod.tunai_setujui"),
  "POST /api/admin/cod/pesanan/:id/antar": izin("cod.antar_catat"),
  "POST /api/admin/cod/pesanan/:id/batalkan": izin("cod.batal_pesanan"),
  // T-063 (keputusan.md §17 sementara): jadwal ulang, barang kembali, selisih tunai (owner four-eyes).
  "GET /api/admin/cod/retur": izin("cod.lihat"),
  "POST /api/admin/cod/pesanan/:id/jadwal-ulang": izin("cod.jadwal_ulang"),
  "POST /api/admin/cod/pesanan/:id/retur": izin("pengiriman.retur"),
  "POST /api/admin/cod/pesanan/:id/selisih": izin("cod.selisih_catat"),
  "POST /api/admin/cod/pesanan/:id/selisih/putuskan": izin("cod.selisih_setujui"),
};

/**
 * T-057: rute yang HANYA didaftarkan bila opsi `buatApp` tertentu diisi (feature flag). Inventaris dicek
 * dua kali (`inventaris-rute.test.ts`): `buatApp` bawaan = inventaris tanpa rute ini; `buatApp` dengan
 * SEMUA opsi = inventaris penuh. Nilai = opsi yang mendaftarkannya.
 */
export const RUTE_OPSIONAL: Readonly<Record<string, string>> = {
  "POST /api/dev/otp-terakhir": "masuk.kodeDev (WA_MODE=log + NODE_ENV development/test)",
};

/** Rute yang terdaftar langsung di root `buatApp` (sebelum hook `onRoute` sempat dipasang). */
export const RUTE_ROOT = ["GET /health", "GET /api/zona", "POST /api/zona/cek"] as const;

export interface RuteTerdaftar {
  readonly kunci: string;
  readonly method: string;
  readonly url: string;
  readonly izinAdmin: string | undefined;
  readonly publikAdmin: boolean;
  /** T-078b: `config.cakupanGudang` mentah (undefined = GLOBAL saat runtime). */
  readonly cakupanGudang: string | undefined;
}

/**
 * TC-MG-020 (T-078b): bandingkan kelas cakupan inventaris dengan config runtime setiap rute terdaftar. Hasil =
 * daftar selisih (kosong = cocok). Aturan:
 *   - rute admin bersesi (ADMIN_SESI / ADMIN_IZIN): `config.cakupanGudang ?? "GLOBAL"` wajib = `kelas.cakupan`,
 *     dan nilai config (bila ada) wajib salah satu GLOBAL | GUDANG | DIRI;
 *   - rute admin tanpa entri inventaris → selisih (tidak pernah dianggap GLOBAL diam-diam di tes);
 *   - rute lain (publik/pembeli/ADMIN_PUBLIK) tidak boleh memasang `cakupanGudang`.
 */
export function selisihCakupan(
  daftar: readonly RuteTerdaftar[],
  inventaris: Readonly<Record<string, KelasRute>>,
): string[] {
  const salah: string[] = [];
  for (const r of daftar) {
    if (r.method === "HEAD") continue;
    const kelas = inventaris[r.kunci];
    const admin = r.url.startsWith("/api/admin/");
    if (r.cakupanGudang !== undefined && !["GLOBAL", "GUDANG", "DIRI"].includes(r.cakupanGudang)) {
      salah.push(`${r.kunci}: cakupanGudang tidak sah "${r.cakupanGudang}"`);
      continue;
    }
    if (!kelas) {
      if (admin) salah.push(`${r.kunci}: rute admin tanpa entri inventaris (kelas cakupan wajib)`);
      continue;
    }
    if (kelas.jenis === "ADMIN_SESI" || kelas.jenis === "ADMIN_IZIN") {
      const runtime = r.cakupanGudang ?? "GLOBAL";
      if (runtime !== kelas.cakupan) {
        salah.push(`${r.kunci}: cakupan config=${runtime} inventaris=${kelas.cakupan}`);
      }
    } else if (r.cakupanGudang !== undefined) {
      salah.push(`${r.kunci}: rute ${kelas.jenis} memasang cakupanGudang=${r.cakupanGudang}`);
    }
  }
  return salah;
}

/**
 * Normalisasi path untuk perbandingan dengan `printRoutes`: nama parameter diabaikan (`:id`, `:slotId`
 * → `:_`), karena pohon find-my-way menggabungkan parameter bersaudara (`/:id|:slotId`).
 */
export function normalPath(path: string): string {
  return path.replace(/:[A-Za-z0-9_]+(\|:[A-Za-z0-9_]+)*/g, ":_");
}

/**
 * Urai keluaran `app.printRoutes({ commonPrefix: false })` (pohon) menjadi himpunan "METHOD /path"
 * ternormalisasi. Ini menangkap SEMUA rute, termasuk yang didaftarkan di root sebelum hook `onRoute`.
 */
export function uraiPohonRute(teks: string): Set<string> {
  const hasil = new Set<string>();
  const tumpukan: string[] = [];
  for (const baris of teks.split("\n")) {
    const m = /^([│ ]*)(?:├── |└── )(.*)$/u.exec(baris);
    if (!m) continue;
    const kedalaman = Math.floor((m[1] ?? "").length / 4);
    const isi = (m[2] ?? "").trim();
    const mm = /^(.*?)(?: \(([A-Z, ]+)\))?$/.exec(isi);
    const segmen = mm?.[1] ?? isi;
    tumpukan.length = kedalaman;
    const path = (tumpukan[kedalaman - 1] ?? "") + segmen;
    tumpukan[kedalaman] = path;
    for (const method of (mm?.[2] ?? "").split(",").map((x) => x.trim())) {
      if (method !== "") hasil.add(`${method} ${normalPath(path)}`);
    }
  }
  return hasil;
}
