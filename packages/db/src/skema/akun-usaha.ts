// Skema akun usaha Mitra Grosir & Franchise (T-082a1, migrasi 0040; docs/spec/T-081-akun-usaha.md §3.1–§3.4).
// Constraint trigger `akun_usaha_selaras`, `anonimkan_akun`, dan CHECK lintas kolom yang panjang ada di migrasi SQL
// (sumber kebenaran); definisi di sini untuk kueri bertipe. [PII] = alamat, patokan, titik, NPWP terenkripsi.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { admin, akun, dokumenLegal } from "./akun.js";
import { bytea, dalam, idUuid, kolomAudit, kolomDibuat, ts } from "./_umum.js";
import { zona } from "./lokasi.js";

export const JENIS_AKUN_USAHA = ["MITRA_GROSIR", "FRANCHISE"] as const;
export const STATUS_AKUN_USAHA = ["AKTIF", "DICABUT"] as const;
export const STATUS_PENGAJUAN_MITRA = [
  "AJUAN",
  "PERLU_PERBAIKAN",
  "DIVERIFIKASI",
  "DITOLAK",
  "DICABUT",
  "DITARIK",
] as const;
/** Pengajuan "hidup": maksimal satu per akun (UK parsial `pengajuan_mitra_hidup_uk`). */
export const STATUS_PENGAJUAN_MITRA_HIDUP = ["AJUAN", "PERLU_PERBAIKAN", "DIVERIFIKASI"] as const;
/** Alasan tolak/cabut terstruktur (laporan tanpa teks bebas, §3.2). */
export const ALASAN_KODE_MITRA = [
  "DATA_TIDAK_LENGKAP",
  "FOTO_TIDAK_JELAS",
  "LUAR_ZONA",
  "BUKAN_USAHA",
  "DUPLIKAT",
  "PERMINTAAN_PEMOHON",
  "BERALIH_FRANCHISE",
  "LAINNYA",
] as const;
export const MIME_FOTO_MITRA = ["image/jpeg", "image/webp"] as const;
export const STATUS_OUTLET_FRANCHISE = ["DRAF", "AKTIF", "DICABUT"] as const;
/** Alasan cabut sistem oleh `anonimkan_akun` (satu-satunya yang boleh tanpa `dicabut_oleh`). */
export const ALASAN_CABUT_AKUN_DIHAPUS = "AKUN_DIHAPUS";

export const pengajuanMitra = pgTable(
  "pengajuan_mitra",
  {
    id: idUuid(),
    akunId: uuid("akun_id")
      .notNull()
      .references(() => akun.id, { onDelete: "restrict" }),
    status: text("status").notNull(),
    namaUsaha: text("nama_usaha").notNull(),
    // Kode `JENIS_USAHA` (daftar diputuskan AU-08, T-082a3); `LAINNYA` + isian pendek.
    jenisUsaha: text("jenis_usaha").notNull(),
    jenisUsahaLain: text("jenis_usaha_lain"),
    alamatUsahaTeks: text("alamat_usaha_teks"), // [PII] NULL hanya setelah anonimisasi
    patokan: text("patokan"), // [PII]
    lat: numeric("lat", { precision: 9, scale: 6 }), // [PII]
    lng: numeric("lng", { precision: 9, scale: 6 }), // [PII]
    zonaId: uuid("zona_id")
      .notNull()
      .references(() => zona.id, { onDelete: "restrict" }),
    nib: text("nib"),
    // [PII] AES-256-GCM aplikasi, AAD = id pengajuan (pola totp_rahasia_enc); kunci env MITRA_KUNCI_ENKRIPSI.
    npwpEnc: bytea("npwp_enc"),
    npwpKunciVersi: smallint("npwp_kunci_versi"),
    skMitraDokumenId: uuid("sk_mitra_dokumen_id")
      .notNull()
      .references(() => dokumenLegal.id, { onDelete: "restrict" }),
    kpDokumenId: uuid("kp_dokumen_id")
      .notNull()
      .references(() => dokumenLegal.id, { onDelete: "restrict" }),
    catatanAdmin: text("catatan_admin"),
    alasanKode: text("alasan_kode"),
    diajukanPada: ts("diajukan_pada").notNull(),
    diputusOleh: uuid("diputus_oleh").references(() => admin.id, { onDelete: "restrict" }),
    diputusPada: ts("diputus_pada"),
    bolehAjukanUlangSejak: ts("boleh_ajukan_ulang_sejak"),
    dianonimkanPada: ts("dianonimkan_pada"),
    versi: bigint("versi", { mode: "number" }).notNull().default(1),
    ...kolomAudit,
  },
  (t) => [
    uniqueIndex("pengajuan_mitra_hidup_uk")
      .on(t.akunId)
      .where(sql`status IN ('AJUAN', 'PERLU_PERBAIKAN', 'DIVERIFIKASI')`),
    uniqueIndex("pengajuan_mitra_id_akun_uk").on(t.id, t.akunId),
    index("pengajuan_mitra_antrean_idx").on(t.status, t.diajukanPada),
    index("pengajuan_mitra_akun_idx").on(t.akunId, t.diajukanPada.desc()),
    index("pengajuan_mitra_nib_idx")
      .on(t.nib)
      .where(sql`nib IS NOT NULL AND status IN ('AJUAN', 'PERLU_PERBAIKAN', 'DIVERIFIKASI')`),
    check("pengajuan_mitra_status", dalam("status", STATUS_PENGAJUAN_MITRA)),
    check("pengajuan_mitra_nama_usaha", sql`char_length(nama_usaha) BETWEEN 1 AND 80`),
    check(
      "pengajuan_mitra_lokasi_wajib",
      sql`dianonimkan_pada IS NOT NULL OR (lat IS NOT NULL AND lng IS NOT NULL AND alamat_usaha_teks IS NOT NULL)`,
    ),
    check("pengajuan_mitra_nib", sql`nib IS NULL OR nib ~ '^[0-9]{13}$'`),
    check(
      "pengajuan_mitra_alasan_kode",
      sql`alasan_kode IS NULL OR ${dalam("alasan_kode", ALASAN_KODE_MITRA)}`,
    ),
    check("pengajuan_mitra_versi_positif", sql`versi >= 1`),
  ],
);

export const fotoPengajuanMitra = pgTable(
  "foto_pengajuan_mitra",
  {
    id: idUuid(),
    akunId: uuid("akun_id")
      .notNull()
      .references(() => akun.id, { onDelete: "restrict" }),
    // NULL = unggahan sementara yang belum dilampirkan.
    pengajuanId: uuid("pengajuan_id"),
    urutan: smallint("urutan"),
    kunciObjek: text("kunci_objek").notNull(),
    sha256: bytea("sha256").notNull(),
    mime: text("mime").notNull(),
    ukuranByte: integer("ukuran_byte").notNull(),
    lebar: integer("lebar").notNull(),
    tinggi: integer("tinggi").notNull(),
    kedaluwarsaPada: ts("kedaluwarsa_pada"),
    dihapusPada: ts("dihapus_pada"),
    ...kolomDibuat,
  },
  (t) => [
    // FK komposit: foto hanya bisa dilampirkan ke pengajuan milik pengunggahnya.
    foreignKey({
      name: "foto_pengajuan_mitra_pengajuan_akun_fk",
      columns: [t.pengajuanId, t.akunId],
      foreignColumns: [pengajuanMitra.id, pengajuanMitra.akunId],
    }).onDelete("restrict"),
    uniqueIndex("foto_pengajuan_mitra_kunci_objek_uk").on(t.kunciObjek),
    uniqueIndex("foto_pengajuan_mitra_urutan_uk")
      .on(t.pengajuanId, t.urutan)
      .where(sql`pengajuan_id IS NOT NULL AND dihapus_pada IS NULL`),
    index("foto_pengajuan_mitra_akun_idx").on(t.akunId, t.dibuatPada),
    index("foto_pengajuan_mitra_sementara_idx")
      .on(t.kedaluwarsaPada)
      .where(sql`pengajuan_id IS NULL AND dihapus_pada IS NULL`),
    check("foto_pengajuan_mitra_mime", dalam("mime", MIME_FOTO_MITRA)),
  ],
);

export const outletFranchise = pgTable(
  "outlet_franchise",
  {
    id: idUuid(),
    namaOutlet: text("nama_outlet").notNull(),
    // Alamat usaha outlet (bukan alamat pribadi); tetap tidak dikirim ke log.
    alamatUsahaTeks: text("alamat_usaha_teks").notNull(),
    lat: numeric("lat", { precision: 9, scale: 6 }).notNull(),
    lng: numeric("lng", { precision: 9, scale: 6 }).notNull(),
    zonaId: uuid("zona_id")
      .notNull()
      .references(() => zona.id, { onDelete: "restrict" }),
    nomorRujukanPerjanjian: text("nomor_rujukan_perjanjian").notNull(),
    status: text("status").notNull().default("DRAF"),
    akunId: uuid("akun_id").references(() => akun.id, { onDelete: "restrict" }),
    dibuatOleh: uuid("dibuat_oleh")
      .notNull()
      .references(() => admin.id, { onDelete: "restrict" }),
    ditautkanOleh: uuid("ditautkan_oleh").references(() => admin.id, { onDelete: "restrict" }),
    dicabutOleh: uuid("dicabut_oleh").references(() => admin.id, { onDelete: "restrict" }),
    dicabutPada: ts("dicabut_pada"),
    alasanCabut: text("alasan_cabut"),
    versi: bigint("versi", { mode: "number" }).notNull().default(1),
    ...kolomAudit,
  },
  (t) => [
    uniqueIndex("outlet_franchise_akun_aktif_uk")
      .on(t.akunId)
      .where(sql`status = 'AKTIF'`),
    uniqueIndex("outlet_franchise_id_akun_uk").on(t.id, t.akunId),
    index("outlet_franchise_akun_idx")
      .on(t.akunId, t.id)
      .where(sql`akun_id IS NOT NULL`),
    check("outlet_franchise_status", dalam("status", STATUS_OUTLET_FRANCHISE)),
    check("outlet_franchise_versi_positif", sql`versi >= 1`),
  ],
);

export const akunUsaha = pgTable(
  "akun_usaha",
  {
    akunId: uuid("akun_id")
      .primaryKey()
      .references(() => akun.id, { onDelete: "restrict" }),
    jenis: text("jenis").notNull(),
    status: text("status").notNull(),
    pengajuanMitraId: uuid("pengajuan_mitra_id"),
    outletFranchiseId: uuid("outlet_franchise_id"),
    aktifSejak: ts("aktif_sejak").notNull(),
    dicabutPada: ts("dicabut_pada"),
    dicabutOleh: uuid("dicabut_oleh").references(() => admin.id, { onDelete: "restrict" }),
    alasanCabut: text("alasan_cabut"),
    izinkanAjukanUlang: boolean("izinkan_ajukan_ulang").notNull().default(false),
    versi: bigint("versi", { mode: "number" }).notNull().default(1),
    ...kolomAudit,
  },
  (t) => [
    foreignKey({
      name: "akun_usaha_pengajuan_akun_fk",
      columns: [t.pengajuanMitraId, t.akunId],
      foreignColumns: [pengajuanMitra.id, pengajuanMitra.akunId],
    }).onDelete("restrict"),
    foreignKey({
      name: "akun_usaha_outlet_akun_fk",
      columns: [t.outletFranchiseId, t.akunId],
      foreignColumns: [outletFranchise.id, outletFranchise.akunId],
    }).onDelete("restrict"),
    index("akun_usaha_status_idx").on(t.jenis, t.status),
    check("akun_usaha_jenis", dalam("jenis", JENIS_AKUN_USAHA)),
    check("akun_usaha_status", dalam("status", STATUS_AKUN_USAHA)),
    check(
      "akun_usaha_satu_rujukan",
      sql`num_nonnulls(pengajuan_mitra_id, outlet_franchise_id) = 1`,
    ),
    check(
      "akun_usaha_dicabut",
      sql`status <> 'DICABUT' OR (dicabut_pada IS NOT NULL AND alasan_cabut IS NOT NULL
            AND (dicabut_oleh IS NOT NULL OR alasan_cabut = 'AKUN_DIHAPUS'))`,
    ),
    check("akun_usaha_versi_positif", sql`versi >= 1`),
  ],
);
