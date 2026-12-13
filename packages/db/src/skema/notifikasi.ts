// T-035 (migrasi 0015; T-010 §3.5, W-02): opt-in & status notifikasi WhatsApp. Tanpa nomor HP, kode OTP,
// atau parameter pesan di tabel mana pun.
import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { akun } from "./akun.js";
import { dalam, idUuid, kolomAudit, ts } from "./_umum.js";
import { outbox } from "./operasional.js";

export const SUMBER_OPTIN_WA = ["LOGIN_OTP", "PENGATURAN"] as const;

/** Opt-in WA per akun (N-13). Tidak ada baris = belum opt-in. */
export const akunNotifikasi = pgTable(
  "akun_notifikasi",
  {
    akunId: uuid("akun_id")
      .primaryKey()
      .references(() => akun.id, { onDelete: "restrict" }),
    waOptinPada: ts("wa_optin_pada"),
    waOptinSumber: text("wa_optin_sumber"),
    waOptinDicabutPada: ts("wa_optin_dicabut_pada"),
    // N-10 DEFAULT: pengingat "ajak teman" (WA-05/05b) bawaan nyala.
    pengingatAjak: boolean("pengingat_ajak").notNull().default(true),
    // T-010 NG-04: galat PENERIMA; dihapus saat login OTP berikutnya sukses.
    waTidakTersedia: boolean("wa_tidak_tersedia").notNull().default(false),
    ...kolomAudit,
  },
  () => [
    check(
      "akun_notifikasi_sumber",
      sql`wa_optin_sumber IS NULL OR ${dalam("wa_optin_sumber", SUMBER_OPTIN_WA)}`,
    ),
    check(
      "akun_notifikasi_optin_lengkap",
      sql`(wa_optin_pada IS NULL) = (wa_optin_sumber IS NULL)`,
    ),
  ],
);

export const KATEGORI_PESAN_WA = ["AUTHENTICATION", "UTILITY", "MARKETING"] as const;
export const STATUS_PESAN_WA = [
  "ANTRE",
  "LOG",
  "DIKIRIM_KE_PENYEDIA",
  "SENT",
  "DELIVERED",
  "READ",
  "GAGAL",
] as const;

/**
 * Satu baris per kunci pesan (= `outbox.kunci_idempotensi`). Ditulis status ANTRE SEBELUM gateway dipanggil:
 * baris ANTRE yang ditemukan pengirim lain = hasil kirim tidak diketahui → tidak dikirim ulang (SP-03).
 */
export const pesanWa = pgTable(
  "pesan_wa",
  {
    id: idUuid(),
    kunci: text("kunci").notNull(),
    outboxId: uuid("outbox_id").references(() => outbox.id, { onDelete: "set null" }),
    akunId: uuid("akun_id").references(() => akun.id, { onDelete: "restrict" }),
    template: text("template").notNull(),
    kategori: text("kategori").notNull(),
    wamid: text("wamid"),
    status: text("status").notNull().default("ANTRE"),
    kodeGalat: text("kode_galat"),
    waktuKirim: ts("waktu_kirim"),
    waktuGagal: ts("waktu_gagal"),
    ...kolomAudit,
  },
  (t) => [
    uniqueIndex("pesan_wa_kunci_uk").on(t.kunci),
    uniqueIndex("pesan_wa_wamid_uk")
      .on(t.wamid)
      .where(sql`wamid IS NOT NULL`),
    index("pesan_wa_akun_idx").on(t.akunId, t.dibuatPada),
    check("pesan_wa_kategori", dalam("kategori", KATEGORI_PESAN_WA)),
    check("pesan_wa_status", dalam("status", STATUS_PESAN_WA)),
    check("pesan_wa_terkirim_butuh_wamid", sql`status IN ('ANTRE', 'GAGAL') OR wamid IS NOT NULL`),
    check("pesan_wa_kode_galat", sql`kode_galat IS NULL OR kode_galat ~ '^[A-Z0-9_]{1,40}$'`),
  ],
);

/** Jeda kirim: `SEMUA` (OTENTIKASI/KEBIJAKAN) atau `template:{nama}` (TEMPLATE). Dibuka manual. */
export const waJeda = pgTable(
  "wa_jeda",
  {
    cakupan: text("cakupan").primaryKey(),
    alasan: text("alasan").notNull(),
    sejak: ts("sejak").notNull().defaultNow(),
  },
  () => [
    check("wa_jeda_cakupan", sql`cakupan = 'SEMUA' OR cakupan ~ '^template:[a-z0-9_]{1,512}$'`),
    check("wa_jeda_alasan", sql`alasan IN ('OTENTIKASI', 'KEBIJAKAN', 'TEMPLATE')`),
  ],
);
