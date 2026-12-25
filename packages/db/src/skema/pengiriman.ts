// T-040 (migrasi 0017): paket per peserta & versi daftar antar per slot. TANPA PII (ongkir-slot §8):
// nama/HP/alamat dirender saat unduh dari peserta_grup/akun, tidak disimpan di sini.
// Aturan lengkap (CHECK, trigger status maju, append-only) ada di migrasi SQL 0017.
import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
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
import { admin } from "./akun.js";
import { dalam, idUuid, kolomAudit, kolomDibuat, ts } from "./_umum.js";
import { grup, pesertaGrup } from "./grup.js";
import { invoice } from "./invoice.js";
import { dropPoint, slotKirim } from "./lokasi.js";
import { armada } from "./ongkir-promo-cod.js";

export const STATUS_PAKET_DB = [
  "DIKEMAS",
  "DIKIRIM",
  "SIAP_DIAMBIL",
  "DITERIMA",
  "TIDAK_DIAMBIL",
  // T-063 IND-05: barang pesanan individu yang batal kembali ke gudang (status akhir, lewat retur_paket).
  "KEMBALI",
] as const;

export const paket = pgTable(
  "paket",
  {
    id: idUuid(),
    // T-052c (0023): paket grup (grup + peserta) ATAU paket pesanan individu (invoice), CHECK `paket_sumber`.
    grupId: uuid("grup_id").references(() => grup.id, { onDelete: "restrict" }),
    pesertaId: uuid("peserta_id"),
    invoiceId: uuid("invoice_id").references(() => invoice.id, { onDelete: "restrict" }),
    slotKirimId: uuid("slot_kirim_id")
      .notNull()
      .references(() => slotKirim.id, { onDelete: "restrict" }),
    nomor: smallint("nomor").notNull(),
    caraKirim: text("cara_kirim").notNull(),
    dropPointId: uuid("drop_point_id").references(() => dropPoint.id, { onDelete: "restrict" }),
    status: text("status").notNull().default("DIKEMAS"),
    antarGagal: boolean("antar_gagal").notNull().default(false),
    beratGram: bigint("berat_gram", { mode: "number" }).notNull().default(0),
    beratTidakLengkap: boolean("berat_tidak_lengkap").notNull().default(false),
    jumlahUnit: integer("jumlah_unit").notNull().default(0),
    dikirimPada: ts("dikirim_pada"),
    siapDiambilPada: ts("siap_diambil_pada"),
    diterimaPada: ts("diterima_pada"),
    tidakDiambilPada: ts("tidak_diambil_pada"),
    kembaliPada: ts("kembali_pada"),
    jadwalUlangKe: smallint("jadwal_ulang_ke").notNull().default(0),
    ...kolomAudit,
  },
  (t) => [
    foreignKey({
      name: "paket_peserta_grup_fk",
      columns: [t.pesertaId, t.grupId],
      foreignColumns: [pesertaGrup.id, pesertaGrup.grupId],
    }).onDelete("restrict"),
    check("paket_status", dalam("status", STATUS_PAKET_DB)),
    check("paket_cara_kirim", dalam("cara_kirim", ["ANTAR_RUMAH", "DROP_POINT"])),
    check("paket_nomor", sql`nomor > 0`),
    uniqueIndex("paket_peserta_uk").on(t.pesertaId),
    uniqueIndex("paket_grup_nomor_uk").on(t.grupId, t.nomor),
    check(
      "paket_sumber",
      sql`(grup_id IS NOT NULL AND peserta_id IS NOT NULL AND invoice_id IS NULL) OR (grup_id IS NULL AND peserta_id IS NULL AND invoice_id IS NOT NULL AND nomor = 1)`,
    ),
    uniqueIndex("paket_invoice_uk")
      .on(t.invoiceId)
      .where(sql`invoice_id IS NOT NULL`),
    index("paket_slot_status_idx").on(t.slotKirimId, t.status),
  ],
);

export const daftarAntar = pgTable(
  "daftar_antar",
  {
    id: idUuid(),
    slotKirimId: uuid("slot_kirim_id")
      .notNull()
      .references(() => slotKirim.id, { onDelete: "restrict" }),
    versi: integer("versi").notNull(),
    sumber: text("sumber").notNull(),
    adminId: uuid("admin_id").references(() => admin.id, { onDelete: "restrict" }),
    ringkasan: jsonb("ringkasan").notNull(),
    ...kolomDibuat,
  },
  (t) => [
    check("daftar_antar_versi", sql`versi > 0`),
    uniqueIndex("daftar_antar_slot_versi_uk").on(t.slotKirimId, t.versi),
  ],
);

export const daftarAntarStop = pgTable(
  "daftar_antar_stop",
  {
    daftarAntarId: uuid("daftar_antar_id")
      .notNull()
      .references(() => daftarAntar.id, { onDelete: "restrict" }),
    paketId: uuid("paket_id")
      .notNull()
      .references(() => paket.id, { onDelete: "restrict" }),
    unitKe: smallint("unit_ke"),
    armadaKode: text("armada_kode").references(() => armada.kode, { onDelete: "restrict" }),
    urutan: integer("urutan").notNull(),
    alasanTanpaArmada: text("alasan_tanpa_armada"),
  },
  (t) => [
    primaryKey({ name: "daftar_antar_stop_pk", columns: [t.daftarAntarId, t.paketId] }),
    index("daftar_antar_stop_paket_idx").on(t.paketId),
  ],
);
