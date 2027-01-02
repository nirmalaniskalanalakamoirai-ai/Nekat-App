// Seed data referensi Fase 1 (T-013): kategori/subkategori contoh, peran & izin admin.
// Kategori, peran & izin, jenis armada. TANPA harga, modal, margin, tarif, kapasitas, dan TANPA kategori rokok/bir (keputusan §7).
// Idempoten: aman dijalankan berulang.
import { sql } from "drizzle-orm";
import type { Db } from "./koneksi.js";
import { armada, izin, kategori, peran, peranIzin } from "./skema/index.js";

interface SeedKategori {
  kode: string;
  nama: string;
  sub: readonly (readonly [kode: string, nama: string])[];
}

export const SEED_KATEGORI: readonly SeedKategori[] = [
  {
    kode: "sembako",
    nama: "Sembako",
    sub: [
      ["beras", "Beras"],
      ["minyak-goreng", "Minyak Goreng"],
      ["gula", "Gula"],
      ["telur", "Telur"],
      ["tepung", "Tepung"],
    ],
  },
  {
    kode: "dapur",
    nama: "Dapur & Bahan Masakan",
    sub: [
      ["bumbu", "Bumbu"],
      ["kecap-saus", "Kecap & Saus"],
      ["mi-instan", "Mi Instan"],
    ],
  },
  {
    kode: "minuman",
    nama: "Minuman",
    sub: [
      ["air-mineral", "Air Mineral"],
      ["teh-kopi", "Teh & Kopi"],
      ["susu", "Susu"],
      ["minuman-ringan", "Minuman Ringan"],
    ],
  },
  {
    kode: "makanan-ringan",
    nama: "Makanan Ringan",
    sub: [
      ["biskuit", "Biskuit"],
      ["keripik", "Keripik"],
      ["permen-cokelat", "Permen & Cokelat"],
    ],
  },
  {
    kode: "kebersihan-rumah",
    nama: "Kebersihan Rumah",
    sub: [
      ["sabun-cuci", "Sabun Cuci"],
      ["pembersih-lantai", "Pembersih Lantai"],
      ["tisu", "Tisu"],
    ],
  },
  {
    kode: "perawatan-diri",
    nama: "Perawatan Diri",
    sub: [
      ["sabun-mandi", "Sabun Mandi"],
      ["sampo", "Sampo"],
      ["pasta-gigi", "Pasta Gigi"],
    ],
  },
  {
    kode: "ibu-anak",
    nama: "Ibu & Anak",
    sub: [
      ["popok", "Popok"],
      ["susu-bayi", "Susu Bayi"],
    ],
  },
];

/** Jenis armada (keputusan §4). Kapasitas & tarif KOSONG: diisi admin / adapter ongkir; nonaktif sampai diisi. */
export const SEED_ARMADA: readonly (readonly [kode: string, nama: string])[] = [
  ["MOTOR", "Motor"],
  ["TOSSA", "Tossa"],
  ["PICKUP", "Pickup"],
];

/** Kata kunci kategori terlarang Fase 1 (keputusan §7, P-24). Dipakai tes & validasi import. */
export const KATA_TERLARANG = [
  "rokok",
  "tembakau",
  "vape",
  "bir",
  "alkohol",
  "miras",
  "anggur",
] as const;

export const SEED_IZIN: readonly (readonly [
  kode: string,
  keterangan: string,
  hanyaOwner: boolean,
])[] = [
  ["harga.ubah", "Ubah modal, timpaan modal, margin/harga, aturan promo", false],
  ["produk.ubah", "Ubah produk, SKU, satuan jual", false],
  // T-038 (migrasi 0019): impor CSV; kolom modal/harga/MOQ/bebas PPN tetap butuh harga.ubah.
  [
    "produk.impor",
    "Impor produk/SKU/satuan jual dari CSV (TOTP + alasan; kolom harga butuh harga.ubah)",
    false,
  ],
  ["stok.ubah", "Ubah stok", false],
  ["grup.kelola", "Tahan, lepas, batalkan grup", false],
  ["pesanan.kelola", "Kelola pesanan", false],
  ["ongkir.ubah", "Ubah tarif ongkir & armada", false],
  ["promo.ubah", "Kelola aturan diskon & gratis ongkir", false],
  ["cod.kelola", "Kelola COD", false],
  ["tinjauan.tangani", "Tangani antrean tinjauan", false],
  ["saldo.koreksi", "Ajukan koreksi saldo (alasan wajib)", false],
  ["pencairan.proses", "Proses pencairan saldo (alasan wajib)", false],
  ["pii.lihat", "Lihat nomor HP & alamat penuh per pesanan (tercatat)", false],
  // T-039 (migrasi 0016): izin terpisah per tindakan admin grup & pesanan.
  ["grup.lihat", "Lihat grup, slot & antrean tinjauan grup (tersamar)", false],
  ["grup.lepas_tahan", "Minta evaluasi ulang grup DITAHAN (lepas tahanan, alasan wajib)", false],
  ["grup.batalkan", "Batalkan grup DITAHAN + refund ke saldo (alasan wajib)", false],
  ["slot.batalkan", "Batalkan slot kirim + pindahkan grup (F-21, alasan wajib)", false],
  ["pesanan.lihat", "Lihat daftar pesanan/tagihan (tanpa PII)", false],
  ["pesanan.ekspor", "Ekspor ringkas pesanan (tanpa PII, tercatat)", false],
  // T-040 (migrasi 0017): daftar picking & antar; unduh berisi kontak/alamat tetap butuh `pii.lihat`.
  [
    "pengiriman.lihat",
    "Lihat & unduh daftar picking dan daftar antar per slot (tanpa kontak/alamat)",
    false,
  ],
  ["pengiriman.ubah_status", "Ubah status kirim paket (alasan wajib, tercatat)", false],
  // T-072 (migrasi 0033): unduh massal daftar antar berkontak (+ pii.lihat + TOTP); bukan peran cs.
  [
    "pengiriman.unduh_kontak",
    "Unduh/cetak daftar antar berisi nama, HP & alamat penerima (+ pii.lihat, TOTP, tercatat)",
    false,
  ],
  // T-062 (migrasi kode ambil): serah di drop point dengan kode ambil pembeli (salah berulang dikunci).
  [
    "pengiriman.serah_kode",
    "Serah paket di drop point dengan mencocokkan kode ambil pembeli (salah berulang dikunci)",
    false,
  ],
  // T-041 (migrasi 0020): laporan harian (hitungan). Nominal uang tetap butuh `laporan.keuangan` + TOTP.
  ["laporan.lihat", "Lihat laporan harian (hitungan) & unduh CSV tanpa nominal uang", false],
  // T-034 (migrasi 0021): COD — izin terpisah per tindakan (cabut manual & ubah nilai KPI: TOTP ulang + alasan).
  ["cod.lihat", "Lihat status COD akun, riwayat, dan nilai KPI COD", false],
  ["cod.cabut", "Cabut COD akun secara manual (alasan wajib, TOTP, tercatat)", false],
  // CD-01 (DIPUTUSKAN 24 Des 2026 sementara; migrasi 0026): ubah nilai KPI COD hanya owner.
  ["cod.ambang_ubah", "Ubah nilai KPI COD (versi baru, alasan wajib, TOTP, tercatat)", true],
  // T-072 (migrasi 0033): K-53 blokir COD & K-54 pembatalan manual pesanan COD.
  ["cod.blokir", "Blokir / lepas blokir COD akun (K-53: alasan wajib, TOTP, tercatat)", false],
  [
    "cod.batal_pesanan",
    "Batalkan pesanan COD secara manual (K-54: alasan wajib, TOTP, tercatat)",
    false,
  ],
  // T-051 (migrasi 0022): penyelesaian pesanan COD (konfirmasi tunai four-eyes K-60, gagal antar/penolakan).
  ["cod.tunai_catat", "Catat tunai COD diterima (nomor bukti, alasan, TOTP, tercatat)", false],
  [
    "cod.tunai_setujui",
    "Setujui/tolak konfirmasi tunai COD admin lain (four-eyes K-60, TOTP)",
    false,
  ],
  ["cod.antar_catat", "Catat gagal antar / penolakan pesanan COD (alasan, TOTP, tercatat)", false],
  // T-063 (migrasi 0027→0030 saat merge): jadwal ulang COD (IND-04), retur barang (IND-05), selisih tunai (AC-02).
  [
    "cod.jadwal_ulang",
    "Jadwalkan ulang antar pesanan COD yang gagal antar ke slot lain (alasan, TOTP, tercatat)",
    false,
  ],
  [
    "pengiriman.retur",
    "Catat barang pesanan individu yang batal kembali ke gudang + retur stok (alasan, TOTP)",
    false,
  ],
  [
    "cod.selisih_catat",
    "Catat selisih tunai COD sebagai piutang/kerugian (alasan, TOTP, menunggu owner)",
    false,
  ],
  [
    "cod.selisih_setujui",
    "Setujui/tolak catatan selisih tunai COD admin lain (owner, four-eyes, TOTP)",
    true,
  ],
  // T-065 (migrasi 0026→0029, AG-01/AG-02/AG-03): operasi pembayaran four-eyes. Pemutus hanya owner (setara
  // saldo.setujui) dan wajib admin LAIN dari pengaju (CHECK DB).
  [
    "tagihan.tutup_ajukan",
    "Ajukan tutup tagihan untuk tinjauan nominal tidak cocok (alasan, TOTP, tercatat)",
    false,
  ],
  [
    "dana.lepas_ajukan",
    "Ajukan pelepasan dana ditahan setelah akun aktif (alasan, TOTP, tercatat)",
    false,
  ],
  [
    "tagihan.tutup_setujui",
    "Setujui/tolak pengajuan tutup tagihan admin lain (four-eyes, TOTP)",
    true,
  ],
  [
    "dana.lepas_setujui",
    "Setujui/tolak pengajuan pelepasan dana ditahan admin lain (four-eyes, TOTP)",
    true,
  ],
  // T-082a1 (migrasi 0040, spec T-081 §3.6): akun usaha Mitra. Foto & alamat lengkap pengajuan butuh
  // `mitra.verifikasi` + `pii.lihat` (O3). operasional_senior ⊇ admin (AG-01, T-072).
  [
    "mitra.lihat",
    "Lihat antrean & data pengajuan Mitra (tersamar; foto & alamat lengkap butuh mitra.verifikasi + pii.lihat)",
    false,
  ],
  [
    "mitra.verifikasi",
    "Setujui / tolak / minta perbaikan / cabut Mitra (alasan wajib, TOTP, tercatat)",
    false,
  ],
  ["admin.kelola", "Kelola admin", true],
  ["admin.reset_totp", "Reset TOTP admin lain", true],
  ["laporan.keuangan", "Lihat laporan keuangan", true],
  ["konfigurasi.ubah", "Ubah konfigurasi (PPN, TTL, biaya admin, ambang)", true],
  ["saldo.setujui", "Setujui koreksi saldo (four-eyes)", true],
];

/** Peran admin (T-072 AG-01). Nama tampilan; kode = `PERAN_ADMIN` di @nekat/domain. */
export const SEED_PERAN: readonly (readonly [kode: string, nama: string])[] = [
  ["owner", "Owner"],
  ["admin", "Admin"],
  ["operasional_senior", "Operasional senior"],
  ["cs", "Customer service"],
  // T-078b (F2-09): cakupan gudang di `admin_gudang`; eksklusif (trigger migrasi 0039).
  ["operasional_gudang", "Operasional gudang"],
];

/**
 * T-072 AG-01 (DIPUTUSKAN 24 Des 2026 sementara): izin yang TIDAK mengikuti aturan bawaan (owner + admin +
 * operasional_senior, atau owner saja bila `hanyaOwner`). `grup.batalkan` & `slot.batalkan` hanya owner +
 * operasional senior (migrasi 0033 mencabut hak peran admin di DB lama).
 */
export const SEED_IZIN_PERAN_KHUSUS: Readonly<Record<string, readonly string[]>> = {
  "grup.batalkan": ["owner", "operasional_senior"],
  "slot.batalkan": ["owner", "operasional_senior"],
};

/** T-072 AG-01: peran `cs` baca saja + `pii.lihat` (kontak penuh lewat tombol tercatat AG-06); tanpa ekspor. */
export const SEED_IZIN_CS: readonly string[] = [
  "grup.lihat",
  "pesanan.lihat",
  "cod.lihat",
  "pengiriman.lihat",
  "pii.lihat",
  // T-082a1: antrean Mitra tersamar (tanpa aksi, tanpa foto/alamat lengkap).
  "mitra.lihat",
];

/**
 * T-078b (MG-03 bawaan: `pii.lihat` + `pengiriman.unduh_kontak` dibatasi cakupan; tanpa retur & laporan): peran
 * `operasional_gudang`. Semua rute admin selain DIRI/GUDANG tetap 403 bagi peran ini (cakupan TERBATAS).
 * `stok.impor` menyusul di T-079.
 */
export const SEED_IZIN_OPERASIONAL_GUDANG: readonly string[] = [
  "stok.ubah",
  "pengiriman.lihat",
  "pengiriman.ubah_status",
  "pengiriman.serah_kode",
  "pengiriman.unduh_kontak",
  "pii.lihat",
];

/** Pasangan peran → izin hasil seed (dipakai seed & tes). */
export function pasanganPeranIzinSeed(): { peranKode: string; izinKode: string }[] {
  const hasil = SEED_IZIN.flatMap(([kode, , hanyaOwner]) => {
    const peranIzin =
      SEED_IZIN_PERAN_KHUSUS[kode] ??
      (hanyaOwner ? ["owner"] : ["owner", "admin", "operasional_senior"]);
    return peranIzin.map((p) => ({ peranKode: p, izinKode: kode }));
  });
  for (const kode of SEED_IZIN_CS) hasil.push({ peranKode: "cs", izinKode: kode });
  for (const kode of SEED_IZIN_OPERASIONAL_GUDANG) {
    hasil.push({ peranKode: "operasional_gudang", izinKode: kode });
  }
  return hasil;
}

export async function jalankanSeed(db: Db): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .insert(peran)
      .values(SEED_PERAN.map(([kode, nama]) => ({ kode, nama })))
      .onConflictDoNothing();

    await tx
      .insert(izin)
      .values(SEED_IZIN.map(([kode, keterangan]) => ({ kode, keterangan })))
      .onConflictDoNothing();

    await tx.insert(peranIzin).values(pasanganPeranIzinSeed()).onConflictDoNothing();

    await tx
      .insert(armada)
      .values(SEED_ARMADA.map(([kode, nama]) => ({ kode, nama })))
      .onConflictDoNothing();

    for (const [i, k] of SEED_KATEGORI.entries()) {
      const [induk] = await tx
        .insert(kategori)
        .values({ kode: k.kode, nama: k.nama, urutan: i + 1 })
        .onConflictDoUpdate({ target: kategori.kode, set: { nama: sql`excluded.nama` } })
        .returning({ id: kategori.id });
      if (!induk) throw new Error(`Gagal membuat kategori ${k.kode}`);
      await tx
        .insert(kategori)
        .values(k.sub.map(([kode, nama], j) => ({ kode, nama, indukId: induk.id, urutan: j + 1 })))
        .onConflictDoNothing();
    }
  });
}
