// Skema Lingkaran Belanja (T-075a, migrasi 0037 → dinomori ulang 0038 saat merge; docs/spec/T-074 §3).
// Tidak ada kolom PII baru: nama tampilan anggota/pemilik selalu dihitung dari `akun.nama_panggilan` saat dibaca.
// Trigger hapus akun, `anonimkan_akun`, dan view `v_lingkaran_ringkas` ada di migrasi SQL.
import { sql } from "drizzle-orm";
import { check, index, pgTable, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { akun, dokumenLegal } from "./akun.js";
import { dalam, idUuid, kolomAudit, ts } from "./_umum.js";
import { grup } from "./grup.js";
import { zona } from "./lokasi.js";

export const STATUS_ANGGOTA_LINGKARAN = ["SETUJU", "DITOLAK"] as const;
export const SUMBER_ANGGOTA_LINGKARAN = ["HALAMAN_GRUP", "STATUS_PESANAN", "PENGATURAN"] as const;
export const ASAL_GRUP_LINGKARAN = ["SIMPAN", "ULANG"] as const;
export const STATUS_UNDANGAN_GRUP = ["TERKIRIM", "DITERIMA", "DITOLAK", "DIBATALKAN"] as const;

export const lingkaran = pgTable(
  "lingkaran",
  {
    id: idUuid(),
    pemilikAkunId: uuid("pemilik_akun_id")
      .notNull()
      .references(() => akun.id, { onDelete: "restrict" }),
    // NULL = nama bawaan "Lingkaran {samaran pemilik}" dihitung saat baca.
    nama: text("nama"),
    zonaId: uuid("zona_id")
      .notNull()
      .references(() => zona.id, { onDelete: "restrict" }),
    dibuatDariGrupId: uuid("dibuat_dari_grup_id")
      .notNull()
      .references(() => grup.id, { onDelete: "restrict" }),
    ...kolomAudit,
  },
  (t) => [
    uniqueIndex("lingkaran_dibuat_dari_grup_uk").on(t.dibuatDariGrupId),
    index("lingkaran_pemilik_idx").on(t.pemilikAkunId, t.id),
    check("lingkaran_nama_panjang", sql`nama IS NULL OR char_length(nama) BETWEEN 1 AND 40`),
  ],
);

export const anggotaLingkaran = pgTable(
  "anggota_lingkaran",
  {
    lingkaranId: uuid("lingkaran_id")
      .notNull()
      .references(() => lingkaran.id, { onDelete: "cascade" }),
    akunId: uuid("akun_id")
      .notNull()
      .references(() => akun.id, { onDelete: "restrict" }),
    status: text("status").notNull(),
    disetujuiPada: ts("disetujui_pada"),
    sumber: text("sumber"),
    // Versi Kebijakan Privasi sah milik akun saat menyetujui (§5.4).
    dokumenLegalId: uuid("dokumen_legal_id").references(() => dokumenLegal.id, {
      onDelete: "restrict",
    }),
    ditolakPada: ts("ditolak_pada"),
  },
  (t) => [
    primaryKey({ name: "anggota_lingkaran_pk", columns: [t.lingkaranId, t.akunId] }),
    index("anggota_lingkaran_akun_idx").on(t.akunId, t.status),
    index("anggota_lingkaran_pewaris_idx").on(t.lingkaranId, t.status, t.disetujuiPada, t.akunId),
    check("anggota_lingkaran_status", dalam("status", STATUS_ANGGOTA_LINGKARAN)),
    check(
      "anggota_lingkaran_sumber",
      sql`sumber IS NULL OR ${dalam("sumber", SUMBER_ANGGOTA_LINGKARAN)}`,
    ),
    check(
      "anggota_lingkaran_konsisten",
      sql`(status = 'SETUJU' AND disetujui_pada IS NOT NULL AND sumber IS NOT NULL AND dokumen_legal_id IS NOT NULL
             AND ditolak_pada IS NULL)
          OR (status = 'DITOLAK' AND ditolak_pada IS NOT NULL AND disetujui_pada IS NULL AND sumber IS NULL
             AND dokumen_legal_id IS NULL)`,
    ),
  ],
);

export const grupLingkaran = pgTable(
  "grup_lingkaran",
  {
    grupId: uuid("grup_id")
      .primaryKey()
      .references(() => grup.id, { onDelete: "restrict" }),
    // SET NULL: metrik "grup dari lingkaran" tetap ada setelah lingkaran dihapus.
    lingkaranId: uuid("lingkaran_id").references(() => lingkaran.id, { onDelete: "set null" }),
    asal: text("asal").notNull(),
    dibuatPada: ts("dibuat_pada").notNull().defaultNow(),
  },
  (t) => [
    index("grup_lingkaran_lingkaran_idx").on(t.lingkaranId, t.asal),
    check("grup_lingkaran_asal", dalam("asal", ASAL_GRUP_LINGKARAN)),
  ],
);

export const undanganGrup = pgTable(
  "undangan_grup",
  {
    id: idUuid(),
    grupId: uuid("grup_id")
      .notNull()
      .references(() => grup.id, { onDelete: "restrict" }),
    akunId: uuid("akun_id")
      .notNull()
      .references(() => akun.id, { onDelete: "restrict" }),
    lingkaranId: uuid("lingkaran_id").references(() => lingkaran.id, { onDelete: "set null" }),
    status: text("status").notNull().default("TERKIRIM"),
    diputusPada: ts("diputus_pada"),
    ...kolomAudit,
  },
  (t) => [
    uniqueIndex("undangan_grup_grup_akun_uk").on(t.grupId, t.akunId),
    index("undangan_grup_akun_idx").on(t.akunId, t.status, t.dibuatPada.desc()),
    index("undangan_grup_terkirim_idx")
      .on(t.lingkaranId, t.akunId)
      .where(sql`status = 'TERKIRIM'`),
    check("undangan_grup_status", dalam("status", STATUS_UNDANGAN_GRUP)),
    check(
      "undangan_grup_diputus",
      sql`(status = 'TERKIRIM' AND diputus_pada IS NULL) OR (status <> 'TERKIRIM' AND diputus_pada IS NOT NULL)`,
    ),
  ],
);
