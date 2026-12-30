// T-004 §3.15 (bagian T-013a): log admin, log audit, antrean tinjauan, konfigurasi.
// outbox, job_run, idempotensi_inventori: lihat operasional.ts (T-013b).
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  check,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { admin } from "./akun.js";
import { bytea, dalam, idUuid, kolomAudit, rupiah, ts } from "./_umum.js";
import { pengajuanKoreksiSaldo } from "./saldo.js";

/** Append-only (M5). sebelum/sesudah tanpa PII. */
export const logAdmin = pgTable(
  "log_admin",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => admin.id, { onDelete: "restrict" }),
    izinKode: text("izin_kode").notNull(),
    entitasJenis: text("entitas_jenis").notNull(),
    entitasId: text("entitas_id"),
    sebelum: jsonb("sebelum"),
    sesudah: jsonb("sesudah"),
    alasan: text("alasan"),
    ipHmac: bytea("ip_hmac"),
    waktu: ts("waktu").notNull().defaultNow(),
  },
  (t) => [
    index("log_admin_entitas_idx").on(t.entitasJenis, t.entitasId, t.waktu.desc()),
    index("log_admin_admin_idx").on(t.adminId, t.waktu.desc()),
  ],
);

export const AKTOR_AUDIT = ["SISTEM", "PENGGUNA", "ADMIN"] as const;

/** Append-only (M5). data tanpa PII. */
export const logAudit = pgTable(
  "log_audit",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    jenis: text("jenis").notNull(),
    aktor: text("aktor").notNull(),
    refJenis: text("ref_jenis"),
    refId: text("ref_id"),
    data: jsonb("data"),
    waktu: ts("waktu").notNull().defaultNow(),
  },
  (t) => [
    check("log_audit_aktor", dalam("aktor", AKTOR_AUDIT)),
    index("log_audit_ref_idx").on(t.refJenis, t.refId),
  ],
);

export const JENIS_TINJAUAN = [
  "MODAL_PECAHAN",
  "HARGA_PECAHAN",
  "INVOICE_FINAL_BELUM_LUNAS",
  "KATEGORI",
  "SKU_BELUM_DIPETAKAN",
  "TIMPAAN_KEDALUWARSA",
  "GRUP_DITAHAN",
  "DANA_DITAHAN",
  "PEMBAYARAN_YATIM",
  "NOMINAL_TIDAK_COCOK",
  "PICKING_GAGAL",
  "KONFLIK_IDEMPOTENSI",
  // T-063 IND-05: barang kembali ke gudang; admin menghitung ulang stok (panel stok / sistem Gudang).
  "RETUR_STOK",
  // T-062 (PK-11): kode ambil drop point salah berulang → paket dikunci sementara.
  "KODE_AMBIL_TERKUNCI",
] as const;
export const STATUS_TINJAUAN = ["TERBUKA", "SELESAI", "DIABAIKAN"] as const;

export const antreanTinjauan = pgTable(
  "antrean_tinjauan",
  {
    id: idUuid(),
    jenis: text("jenis").notNull(),
    entitasJenis: text("entitas_jenis").notNull(),
    entitasId: uuid("entitas_id").notNull(),
    data: jsonb("data"),
    status: text("status").notNull().default("TERBUKA"),
    ditanganiOleh: uuid("ditangani_oleh").references(() => admin.id, { onDelete: "restrict" }),
    catatan: text("catatan"),
    selesaiPada: ts("selesai_pada"),
    // T-065 (0026→0029): kunci optimistik tindakan admin (pengajuan/keputusan four-eyes) atas tinjauan ini.
    versi: bigint("versi", { mode: "number" }).notNull().default(1),
    ...kolomAudit,
  },
  (t) => [
    check("tinjauan_jenis", dalam("jenis", JENIS_TINJAUAN)),
    check("tinjauan_versi_positif", sql`versi >= 1`),
    check("tinjauan_status", dalam("status", STATUS_TINJAUAN)),
    check(
      "tinjauan_ditutup_lengkap",
      sql`status = 'TERBUKA' OR (selesai_pada IS NOT NULL AND ditangani_oleh IS NOT NULL AND catatan IS NOT NULL AND char_length(btrim(catatan)) > 0)`,
    ),
    uniqueIndex("tinjauan_terbuka_uk")
      .on(t.jenis, t.entitasJenis, t.entitasId)
      .where(sql`status = 'TERBUKA'`),
    index("tinjauan_status_idx").on(t.status, t.jenis, t.dibuatPada),
  ],
);

export const TINDAKAN_PENGAJUAN_TINJAUAN = [
  "TERIMA_NOMINAL",
  "KEMBALIKAN_KE_SALDO",
  "LEPAS_DANA",
] as const;
export const STATUS_PENGAJUAN_TINJAUAN = ["MENUNGGU_PERSETUJUAN", "DISETUJUI", "DITOLAK"] as const;

/**
 * T-065 (migrasi 0026→0029): pengajuan tindakan uang atas satu tinjauan (TT-04/AG-02 tutup tagihan, AG-03 lepas
 * dana) — admin A mengajukan, admin LAIN memutus (CHECK four-eyes). Satu pengajuan hidup per tinjauan; isi tetap,
 * status hanya maju, DELETE ditolak (trigger `pengajuan_tinjauan_jaga`). `jumlah_rp` = nominal ke saldo yang
 * dihitung server saat diajukan (diperiksa ulang saat diputus).
 */
export const pengajuanTinjauan = pgTable(
  "pengajuan_tinjauan",
  {
    id: idUuid(),
    tinjauanId: uuid("tinjauan_id")
      .notNull()
      .references(() => antreanTinjauan.id, { onDelete: "restrict" }),
    tindakan: text("tindakan").notNull(),
    jumlahRp: rupiah("jumlah_rp").notNull(),
    status: text("status").notNull(),
    diajukanOleh: uuid("diajukan_oleh")
      .notNull()
      .references(() => admin.id, { onDelete: "restrict" }),
    alasanAjukan: text("alasan_ajukan").notNull(),
    diajukanPada: ts("diajukan_pada").notNull().defaultNow(),
    diputusOleh: uuid("diputus_oleh").references(() => admin.id, { onDelete: "restrict" }),
    alasanPutus: text("alasan_putus"),
    diputusPada: ts("diputus_pada"),
    pengajuanKoreksiId: uuid("pengajuan_koreksi_id").references(() => pengajuanKoreksiSaldo.id, {
      onDelete: "restrict",
    }),
    ...kolomAudit,
  },
  (t) => [
    check("pengajuan_tinjauan_tindakan", dalam("tindakan", TINDAKAN_PENGAJUAN_TINJAUAN)),
    check("pengajuan_tinjauan_status", dalam("status", STATUS_PENGAJUAN_TINJAUAN)),
    check("pengajuan_tinjauan_jumlah_nonneg", sql`jumlah_rp >= 0`),
    check("pengajuan_tinjauan_alasan", sql`char_length(btrim(alasan_ajukan)) BETWEEN 3 AND 500`),
    check(
      "pengajuan_tinjauan_four_eyes",
      sql`diputus_oleh IS NULL OR diputus_oleh <> diajukan_oleh`,
    ),
    check(
      "pengajuan_tinjauan_koreksi_hanya_disetujui",
      sql`pengajuan_koreksi_id IS NULL OR status = 'DISETUJUI'`,
    ),
    uniqueIndex("pengajuan_tinjauan_satu_hidup_uk")
      .on(t.tinjauanId)
      .where(sql`status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI')`),
    uniqueIndex("pengajuan_tinjauan_koreksi_uk")
      .on(t.pengajuanKoreksiId)
      .where(sql`pengajuan_koreksi_id IS NOT NULL`),
    index("pengajuan_tinjauan_menunggu_idx")
      .on(t.diajukanPada)
      .where(sql`status = 'MENUNGGU_PERSETUJUAN'`),
  ],
);

/** Konfigurasi bisnis (tanpa rahasia). Riwayat perubahan di log_admin. */
export const konfigurasi = pgTable(
  "konfigurasi",
  {
    kunci: text("kunci").primaryKey(),
    nilai: jsonb("nilai"),
    diubahOleh: uuid("diubah_oleh").references(() => admin.id, { onDelete: "restrict" }),
    diubahPada: ts("diubah_pada").notNull().defaultNow(),
  },
  () => [check("konfigurasi_kunci_format", sql`kunci ~ '^[a-z_]+(\\.[a-z_]+)+$'`)],
);

/**
 * Jejak impor CSV produk yang DITERAPKAN (T-038, migrasi 0019). Append-only (trigger). `kunci` = kunci
 * idempotensi klien (unik); `ringkasan` tanpa PII & tanpa nominal harga/modal.
 */
export const imporProduk = pgTable(
  "impor_produk",
  {
    id: idUuid(),
    kunci: uuid("kunci").notNull(),
    hashBerkas: text("hash_berkas").notNull(),
    namaBerkas: text("nama_berkas"),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => admin.id, { onDelete: "restrict" }),
    alasan: text("alasan").notNull(),
    ringkasan: jsonb("ringkasan").notNull(),
    dibuatPada: ts("dibuat_pada").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("impor_produk_kunci_uk").on(t.kunci),
    index("impor_produk_hash_idx").on(t.hashBerkas, t.dibuatPada.desc()),
    check("impor_produk_hash_format", sql`hash_berkas ~ '^[0-9a-f]{64}$'`),
    check("impor_produk_alasan_wajib", sql`char_length(btrim(alasan)) BETWEEN 3 AND 500`),
    check("impor_produk_nama_berkas", sql`nama_berkas IS NULL OR char_length(nama_berkas) <= 200`),
  ],
);

/**
 * Jejak impor CSV stok per gudang yang DITERAPKAN (T-079, migrasi 0040; pola `impor_produk`). Append-only
 * (trigger). `ringkasan` = hitungan per aksi & per gudang, tanpa isi baris (rincian di `log_admin` stok_lokasi).
 */
export const imporStok = pgTable(
  "impor_stok",
  {
    id: idUuid(),
    kunci: uuid("kunci").notNull(),
    hashBerkas: text("hash_berkas").notNull(),
    namaBerkas: text("nama_berkas"),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => admin.id, { onDelete: "restrict" }),
    alasan: text("alasan").notNull(),
    ringkasan: jsonb("ringkasan").notNull(),
    dibuatPada: ts("dibuat_pada").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("impor_stok_kunci_uk").on(t.kunci),
    index("impor_stok_hash_idx").on(t.hashBerkas, t.dibuatPada.desc()),
    check("impor_stok_hash_format", sql`hash_berkas ~ '^[0-9a-f]{64}$'`),
    check("impor_stok_alasan_wajib", sql`char_length(btrim(alasan)) BETWEEN 3 AND 500`),
    check("impor_stok_nama_berkas", sql`nama_berkas IS NULL OR char_length(nama_berkas) <= 200`),
  ],
);
