// T-051 (migrasi 0022): pesanan individu "Beli sendiri" (F-27) + penyelesaian COD (pembayaran.md §10.3, K-60).
// Trigger jaga (identitas tetap, COD hanya antar rumah, append-only, four-eyes) ada di migrasi 0022 dan tidak
// dimodelkan di Drizzle (sama seperti trigger lain).
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  jsonb,
  pgTable,
  smallint,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { admin, akun, alamat } from "./akun.js";
import { dalam, idUuid, kolomAudit, rupiah, ts } from "./_umum.js";
import { invoice } from "./invoice.js";
import { dropPoint, gudang, slotKirim, zona } from "./lokasi.js";

export const CARA_KIRIM_INDIVIDU = ["ANTAR_RUMAH", "DROP_POINT"] as const;

/** Satu baris per invoice INDIVIDU: tujuan, slot, gudang, kunci idempotensi klien, hitungan gagal antar. */
export const pesananIndividu = pgTable(
  "pesanan_individu",
  {
    invoiceId: uuid("invoice_id")
      .primaryKey()
      .references(() => invoice.id, { onDelete: "restrict" }),
    akunId: uuid("akun_id")
      .notNull()
      .references(() => akun.id, { onDelete: "restrict" }),
    kunciIdempotensi: text("kunci_idempotensi").notNull(),
    zonaId: uuid("zona_id")
      .notNull()
      .references(() => zona.id, { onDelete: "restrict" }),
    gudangId: uuid("gudang_id")
      .notNull()
      .references(() => gudang.id, { onDelete: "restrict" }),
    slotKirimId: uuid("slot_kirim_id")
      .notNull()
      .references(() => slotKirim.id, { onDelete: "restrict" }),
    caraKirim: text("cara_kirim").notNull(),
    alamatId: uuid("alamat_id").references(() => alamat.id, { onDelete: "restrict" }),
    dropPointId: uuid("drop_point_id").references(() => dropPoint.id, { onDelete: "restrict" }),
    /** Salinan alamat saat terbit (F-25). PII: hanya untuk daftar antar ber-izin. */
    alamatSnapshot: jsonb("alamat_snapshot"),
    jumlahGagalAntar: smallint("jumlah_gagal_antar").notNull().default(0),
    /** T-063 IND-04: jadwal ulang tercatat (≤ gagal antar); slot hanya pindah lewat `jadwal_ulang_antar`. */
    jumlahJadwalUlang: smallint("jumlah_jadwal_ulang").notNull().default(0),
    /** T-063 IND-08: pesanan dibatalkan karena slot batal (Xendit LUNAS tetap LUNAS, K-45). */
    dibatalkanPada: ts("dibatalkan_pada"),
    alasanBatal: text("alasan_batal"),
    versi: bigint("versi", { mode: "number" }).notNull().default(1),
    ...kolomAudit,
  },
  (t) => [
    check("pesanan_individu_cara_kirim", dalam("cara_kirim", CARA_KIRIM_INDIVIDU)),
    check(
      "pesanan_individu_tujuan",
      sql`(cara_kirim = 'ANTAR_RUMAH' AND alamat_id IS NOT NULL AND drop_point_id IS NULL AND jsonb_typeof(alamat_snapshot) = 'object') OR (cara_kirim = 'DROP_POINT' AND drop_point_id IS NOT NULL AND alamat_id IS NULL AND alamat_snapshot IS NULL)`,
    ),
    check("pesanan_individu_kunci", sql`kunci_idempotensi ~ '^[A-Za-z0-9_:-]{8,100}$'`),
    check("pesanan_individu_gagal_nonneg", sql`jumlah_gagal_antar >= 0`),
    check("pesanan_individu_versi_positif", sql`versi >= 1`),
    uniqueIndex("pesanan_individu_kunci_uk").on(t.akunId, t.kunciIdempotensi),
    index("pesanan_individu_slot_idx").on(t.slotKirimId),
    index("pesanan_individu_akun_idx").on(t.akunId, t.dibuatPada.desc()),
  ],
);

export const JENIS_KEJADIAN_ANTAR_COD = ["GAGAL_ANTAR", "DITOLAK"] as const;

/** Append-only: gagal antar / ditolak saat diantar (§10.3). Sumber KPI penolakan (T-042). */
export const kejadianAntarCod = pgTable(
  "kejadian_antar_cod",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoice.id, { onDelete: "restrict" }),
    jenis: text("jenis").notNull(),
    alasan: text("alasan").notNull(),
    adminId: uuid("admin_id")
      .notNull()
      .references(() => admin.id, { onDelete: "restrict" }),
    percobaanKe: smallint("percobaan_ke").notNull(),
    membatalkan: boolean("membatalkan").notNull(),
    dibuatPada: ts("dibuat_pada").notNull().defaultNow(),
  },
  (t) => [
    check("kejadian_antar_cod_jenis", dalam("jenis", JENIS_KEJADIAN_ANTAR_COD)),
    check("kejadian_antar_cod_alasan", sql`char_length(btrim(alasan)) BETWEEN 3 AND 500`),
    check("kejadian_antar_cod_percobaan", sql`percobaan_ke >= 1`),
    check("kejadian_antar_cod_tolak_batal", sql`jenis <> 'DITOLAK' OR membatalkan`),
    uniqueIndex("kejadian_antar_cod_percobaan_uk").on(t.invoiceId, t.percobaanKe),
    // T-056: paling banyak satu kejadian yang membatalkan pesanan per invoice.
    uniqueIndex("kejadian_antar_cod_batal_uk")
      .on(t.invoiceId)
      .where(sql`membatalkan`),
    index("kejadian_antar_cod_waktu_idx").on(t.jenis, t.dibuatPada),
  ],
);

export const STATUS_KONFIRMASI_TUNAI = ["MENUNGGU_PERSETUJUAN", "DISETUJUI", "DITOLAK"] as const;

/** Konfirmasi tunai COD (§10.3) dengan four-eyes K-60 (ambang kosong → selalu admin kedua). */
export const konfirmasiTunaiCod = pgTable(
  "konfirmasi_tunai_cod",
  {
    id: idUuid(),
    invoiceId: uuid("invoice_id")
      .notNull()
      .references(() => invoice.id, { onDelete: "restrict" }),
    jumlahRp: rupiah("jumlah_rp").notNull(),
    nomorBukti: text("nomor_bukti").notNull(),
    perluPersetujuan: boolean("perlu_persetujuan").notNull(),
    status: text("status").notNull(),
    dicatatOleh: uuid("dicatat_oleh")
      .notNull()
      .references(() => admin.id, { onDelete: "restrict" }),
    dicatatPada: ts("dicatat_pada").notNull().defaultNow(),
    alasanCatat: text("alasan_catat").notNull(),
    diputusOleh: uuid("diputus_oleh").references(() => admin.id, { onDelete: "restrict" }),
    diputusPada: ts("diputus_pada"),
    alasanPutus: text("alasan_putus"),
    ...kolomAudit,
  },
  (t) => [
    check("konfirmasi_tunai_status", dalam("status", STATUS_KONFIRMASI_TUNAI)),
    check("konfirmasi_tunai_jumlah_positif", sql`jumlah_rp > 0`),
    check("konfirmasi_tunai_bukti", sql`nomor_bukti ~ '^[A-Za-z0-9/._-]{3,64}$'`),
    check("konfirmasi_tunai_alasan", sql`char_length(btrim(alasan_catat)) BETWEEN 3 AND 500`),
    check("konfirmasi_tunai_four_eyes", sql`diputus_oleh IS NULL OR diputus_oleh <> dicatat_oleh`),
    check(
      "konfirmasi_tunai_diputus",
      sql`(status = 'MENUNGGU_PERSETUJUAN' AND diputus_oleh IS NULL AND diputus_pada IS NULL AND perlu_persetujuan) OR (status = 'DISETUJUI' AND diputus_pada IS NOT NULL AND (NOT perlu_persetujuan OR diputus_oleh IS NOT NULL)) OR (status = 'DITOLAK' AND diputus_oleh IS NOT NULL AND diputus_pada IS NOT NULL AND char_length(btrim(COALESCE(alasan_putus, ''))) BETWEEN 3 AND 500)`,
    ),
    uniqueIndex("konfirmasi_tunai_satu_hidup_uk")
      .on(t.invoiceId)
      .where(sql`status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI')`),
    index("konfirmasi_tunai_menunggu_idx")
      .on(t.dicatatPada)
      .where(sql`status = 'MENUNGGU_PERSETUJUAN'`),
  ],
);
