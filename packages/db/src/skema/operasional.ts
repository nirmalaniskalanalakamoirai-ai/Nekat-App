// T-004 §3.15 (bagian T-013b): outbox, job_run, dan penyimpan idempotensi tahan lama InventorySource (T-018).
// Ledger saldo TIDAK pernah lewat outbox.
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { dalam, idUuid, kolomAudit, kolomDibuat, ts } from "./_umum.js";
import { akun } from "./akun.js";
import { grup } from "./grup.js";
import { invoice } from "./invoice.js";

// CEK_PEMBAYARAN (T-030, migrasi 0009): permintaan durable job `cek:{pembayaran_id}` dari API (W5b, T-029
// SEDANG_DIPERIKSA). Worker menyapunya ke antrean pg-boss `pembayaran-cek-status` (J-13).
// BATAL_PEMBAYARAN_XENDIT: tagihan Xendit yang harus ditutup (I5, dan tagihan yatim yang gagal dibatalkan
// T-029); diproses best-effort oleh rekonsiliasi harian J-12.
// COD_DITERBITKAN (T-051, migrasi 0022): event `CodDiterbitkan` (pembayaran.md §10.2.5, §12.4).
export const JENIS_OUTBOX = [
  "WA",
  "PICKING",
  "BATAL_PEMBAYARAN_XENDIT",
  "CEK_PEMBAYARAN",
  "COD_DITERBITKAN",
  // T-082a1 (spec T-081 §3.6): hapus objek foto pengajuan Mitra dari penyimpanan setelah anonimisasi/retensi,
  // idempoten per `kunci_objek` (`hapus-berkas:{kunci_objek}`, payload hanya `{ kunciObjek }`).
  "HAPUS_BERKAS",
] as const;
export const STATUS_OUTBOX = ["MENUNGGU", "TERKIRIM", "GAGAL", "KEDALUWARSA"] as const;
/** Alasan baris WA tidak dikirim (T-010 §3.3 langkah 6; migrasi 0015 T-035). */
export const ALASAN_OUTBOX_WA = [
  "BASI",
  "JAM_TENANG_BASI",
  "BATAS_HARIAN",
  "TANPA_OPTIN",
  "OPT_OUT",
  "NOMOR_TIDAK_WA",
  "PENERIMA_TIDAK_AKTIF",
  "DIBLOKIR_SANDBOX",
  "ANGGARAN",
] as const;

export const outbox = pgTable(
  "outbox",
  {
    id: idUuid(),
    grupId: uuid("grup_id").references(() => grup.id, { onDelete: "restrict" }),
    // T-052c (0023): picking pesanan individu `picking:{invoice_id}:v1` (grup_id NULL; CHECK outbox_satu_induk).
    invoiceId: uuid("invoice_id").references(() => invoice.id, { onDelete: "restrict" }),
    jenis: text("jenis").notNull(),
    kunciIdempotensi: text("kunci_idempotensi").notNull(),
    // Hanya id; PICKING tanpa nama/HP/alamat (T-009 §2).
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("MENUNGGU"),
    percobaan: smallint("percobaan").notNull().default(0),
    kirimSetelah: ts("kirim_setelah").notNull().defaultNow(),
    kedaluwarsaPesan: ts("kedaluwarsa_pesan"),
    terkirimPada: ts("terkirim_pada"),
    galatTerakhir: text("galat_terakhir"), // tanpa PII
    // T-035 (0015): diisi trigger `outbox_wa_isi_kolom` dari payload WA bila penulis tidak mengisinya.
    akunId: uuid("akun_id").references(() => akun.id, { onDelete: "restrict" }),
    kritis: boolean("kritis").notNull().default(false),
    alasan: text("alasan"),
    leaseSampai: ts("lease_sampai"),
    pemegang: text("pemegang"),
    ...kolomAudit,
  },
  (t) => [
    uniqueIndex("outbox_kunci_idempotensi_uk").on(t.kunciIdempotensi),
    check("outbox_jenis", dalam("jenis", JENIS_OUTBOX)),
    check("outbox_status", dalam("status", STATUS_OUTBOX)),
    check("outbox_percobaan_nonneg", sql`percobaan >= 0`),
    check("outbox_terkirim_lengkap", sql`status <> 'TERKIRIM' OR terkirim_pada IS NOT NULL`),
    index("outbox_antrean_idx")
      .on(t.kirimSetelah)
      .where(sql`status = 'MENUNGGU'`),
    index("outbox_grup_idx").on(t.grupId),
    check("outbox_satu_induk", sql`grup_id IS NULL OR invoice_id IS NULL`),
    index("outbox_invoice_idx")
      .on(t.invoiceId)
      .where(sql`invoice_id IS NOT NULL`),
    check("outbox_alasan_wa", sql`jenis <> 'WA' OR status <> 'KEDALUWARSA' OR alasan IS NOT NULL`),
    check("outbox_alasan_daftar", sql`alasan IS NULL OR ${dalam("alasan", ALASAN_OUTBOX_WA)}`),
    index("outbox_wa_antrean_idx")
      .on(t.kritis.desc(), t.kirimSetelah)
      .where(sql`status = 'MENUNGGU' AND jenis = 'WA'`),
    index("outbox_wa_akun_terkirim_idx")
      .on(t.akunId, t.terkirimPada)
      .where(sql`jenis = 'WA' AND status = 'TERKIRIM'`),
  ],
);

export const STATUS_JOB = ["BERJALAN", "SELESAI", "GAGAL"] as const;

/** Kunci eksekusi job (mis. `cutoff:{slot_id}`) dengan lease agar tidak jalan ganda. */
export const jobRun = pgTable(
  "job_run",
  {
    kunci: text("kunci").primaryKey(),
    status: text("status").notNull(),
    pemegang: text("pemegang"),
    leaseSampai: ts("lease_sampai"),
    mulaiPada: ts("mulai_pada").notNull().defaultNow(),
    selesaiPada: ts("selesai_pada"),
    // T-023 (T-010 §4.1 `cursor`): posisi lanjut putaran berikutnya (mis. id grup terakhir) agar grup
    // yang macet di depan tidak menghalangi grup lain. NULL = mulai dari awal.
    cursor: text("cursor"),
    ...kolomAudit,
  },
  () => [
    check("job_status", dalam("status", STATUS_JOB)),
    check("job_berjalan_butuh_lease", sql`status <> 'BERJALAN' OR lease_sampai IS NOT NULL`),
    check("job_selesai_lengkap", sql`status = 'BERJALAN' OR selesai_pada IS NOT NULL`),
  ],
);

export const RUANG_IDEMPOTENSI_INVENTORI = ["konfirmasi", "picking"] as const;

/**
 * Hasil operasi idempoten `InventorySource` (konfirmasiStok, kirimPermintaanPicking; T-009 §5).
 * Baris tidak pernah diubah (trigger migrasi 0004): kunci sama + hash beda → KONFLIK_IDEMPOTENSI di domain.
 */
export const idempotensiInventori = pgTable(
  "idempotensi_inventori",
  {
    ruang: text("ruang").notNull(),
    kunci: text("kunci").notNull(),
    hash: text("hash").notNull(), // SHA-256 hex payload kanonik
    hasil: jsonb("hasil").notNull(),
    ...kolomDibuat,
  },
  (t) => [
    primaryKey({ columns: [t.ruang, t.kunci] }),
    check("idempotensi_ruang", dalam("ruang", RUANG_IDEMPOTENSI_INVENTORI)),
    check("idempotensi_hash_sha256", sql`hash ~ '^[0-9a-f]{64}$'`),
    check("idempotensi_kunci_isi", sql`char_length(kunci) BETWEEN 1 AND 200`),
  ],
);

/**
 * Hasil rekonsiliasi pembayaran harian J-12 (T-030, T-010 §4.3) per tanggal WIB. Agregat saja, tanpa PII.
 * Ditulis ulang (upsert) bila run tanggal yang sama diulang.
 */
export const rekonsiliasiHarian = pgTable(
  "rekonsiliasi_harian",
  {
    tanggal: date("tanggal", { mode: "string" }).primaryKey(),
    jumlahDicek: integer("jumlah_dicek").notNull().default(0),
    jumlahBeda: integer("jumlah_beda").notNull().default(0),
    jumlahGalat: integer("jumlah_galat").notNull().default(0),
    jumlahBatalYatim: integer("jumlah_batal_yatim").notNull().default(0),
    ringkasan: jsonb("ringkasan"),
    selesaiPada: ts("selesai_pada"),
    ...kolomAudit,
  },
  () => [
    check(
      "rekonsiliasi_jumlah_nonneg",
      sql`jumlah_dicek >= 0 AND jumlah_beda >= 0 AND jumlah_galat >= 0 AND jumlah_batal_yatim >= 0`,
    ),
  ],
);

/**
 * Laporan harian owner J-16 (T-041, migrasi 0020) per tanggal WIB. `hitungan` tanpa uang (isi WA-30 & panel
 * tanpa TOTP), `nominal` Rupiah (hanya panel ber-TOTP + `laporan.keuangan`). Snapshot tidak bisa diubah/dihapus
 * (trigger); hanya `kirim_ulang_ke` boleh naik. Tanpa PII.
 */
export const laporanHarian = pgTable(
  "laporan_harian",
  {
    tanggal: date("tanggal", { mode: "string" }).primaryKey(),
    versi: smallint("versi").notNull(),
    hitungan: jsonb("hitungan").notNull(),
    nominal: jsonb("nominal").notNull(),
    penerimaWa: integer("penerima_wa").notNull().default(0),
    kirimUlangKe: integer("kirim_ulang_ke").notNull().default(0),
    ...kolomAudit,
  },
  (t) => [
    check("laporan_harian_versi", sql`versi >= 1`),
    check("laporan_harian_hitungan_nonneg", sql`penerima_wa >= 0 AND kirim_ulang_ke >= 0`),
    index("laporan_harian_dibuat_idx").on(t.dibuatPada.desc()),
  ],
);
