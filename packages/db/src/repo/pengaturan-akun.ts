// Repositori pengaturan akun pembeli (T-071, H-13 Akun). Keputusan: keputusan.md §17 —
//   W-05 (DIPUTUSKAN 24 Des 2026 sementara): pencabutan opt-in WA hanya lewat Pengaturan (login ulang tanpa
//        centang tidak mencabut). Opt-in ulang dari Pengaturan memakai sumber `PENGATURAN` (T-035 0015).
//   N-10: pengingat "ajak teman" (`akun_notifikasi.pengingat_ajak`, WA-05/05b) boleh dimatikan pengguna.
//   SK-08 (d): angka ringkasan H-08 (minimal akun grup, batas bayar tagihan) dibaca dari konfigurasi; kosong /
//        tidak sah → null (web menampilkan teks netral tanpa angka). Tanpa angka bawaan di sini.
//
// - Semua operasi dibatasi `akun_id` dari sesi (pemanggil); tidak ada parameter akun lain (anti-IDOR).
// - Perubahan dicatat di log_audit (peristiwa persetujuan / penarikan, tanpa nomor HP / PII).
// - Status opt-in efektif = rumus yang sama dengan pengirim WA (`outbox-wa.ts`): opt-in ada dan tidak dicabut
//   sesudahnya.
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { KUNCI_KONFIG_GRUP } from "./grup.js";

export interface PengaturanAkun {
  /** Notifikasi WhatsApp aktif (opt-in N-13 tidak dicabut). */
  readonly waOptin: boolean;
  /** Pengingat "ajak teman" (N-10). Bawaan nyala. */
  readonly pengingatAjak: boolean;
}

export interface UbahPengaturanAkun {
  readonly waOptin?: boolean;
  readonly pengingatAjak?: boolean;
}

export interface RingkasanAturanGrup {
  /** `grup.min_akun`; null = kosong / tidak sah (teks netral). */
  readonly minAkun: number | null;
  /** `invoice.ttl_menit`; null = kosong / tidak sah (teks netral). */
  readonly batasBayarMenit: number | null;
}

export interface RepoPengaturanAkun {
  baca(akunId: string): Promise<PengaturanAkun>;
  /** Idempoten: nilai sama → tanpa perubahan & tanpa log. */
  ubah(akunId: string, u: UbahPengaturanAkun, sekarang?: Date): Promise<PengaturanAkun>;
  ringkasanAturan(): Promise<RingkasanAturanGrup>;
}

/** Batas teknis tampilan (sama dengan batas validasi konfigurasi grup di domain). */
const MAKS_MIN_AKUN = 32_767;
const MAKS_MENIT = 7 * 24 * 60;

/** Bilangan bulat positif aman ≤ maks dari nilai jsonb (angka / teks angka); selain itu null. */
export function angkaKonfigPositif(v: unknown, maks: number): number | null {
  const n =
    typeof v === "number" ? v : typeof v === "string" && /^[0-9]{1,9}$/.test(v) ? Number(v) : NaN;
  return Number.isSafeInteger(n) && n > 0 && n <= maks ? n : null;
}

interface BarisNotif extends Record<string, unknown> {
  optin: boolean | null;
  pengingat_ajak: boolean | null;
}

const PILIH_STATUS = sql`
  (n.wa_optin_pada IS NOT NULL
    AND (n.wa_optin_dicabut_pada IS NULL OR n.wa_optin_dicabut_pada < n.wa_optin_pada)) AS optin,
  n.pengingat_ajak`;

const keStatus = (b: BarisNotif | undefined): PengaturanAkun => ({
  waOptin: b?.optin === true,
  // Tanpa baris akun_notifikasi = bawaan kolom (nyala).
  pengingatAjak: b?.pengingat_ajak !== false,
});

export function buatRepoPengaturanAkun(db: Db): RepoPengaturanAkun {
  return {
    async baca(akunId) {
      const r = await db.execute<BarisNotif>(sql`
        SELECT ${PILIH_STATUS} FROM akun_notifikasi n WHERE n.akun_id = ${akunId}`);
      return keStatus(r.rows[0]);
    },

    async ubah(akunId, u, sekarang = new Date()) {
      return db.transaction(async (tx) => {
        // Baris dibuat bila belum ada (bawaan kolom: belum opt-in, pengingat nyala), lalu dikunci.
        await tx.execute(sql`
          INSERT INTO akun_notifikasi (akun_id) VALUES (${akunId}) ON CONFLICT (akun_id) DO NOTHING`);
        const r = await tx.execute<BarisNotif>(sql`
          SELECT ${PILIH_STATUS} FROM akun_notifikasi n WHERE n.akun_id = ${akunId} FOR UPDATE`);
        const lama = keStatus(r.rows[0]);
        const log = async (jenis: string, data: Record<string, unknown>) => {
          await tx.execute(sql`
            INSERT INTO log_audit (jenis, aktor, ref_jenis, ref_id, data)
            VALUES (${jenis}, 'PENGGUNA', 'akun', ${akunId}, ${JSON.stringify(data)}::jsonb)`);
        };
        if (u.waOptin === false && lama.waOptin) {
          await tx.execute(sql`
            UPDATE akun_notifikasi
               -- Pencabutan selalu SESUDAH opt-in terakhir (rumus status: dicabut < optin = masih opt-in),
               -- walau jam opt-in (login lain / HP) lebih maju dari jam server ini.
               SET wa_optin_dicabut_pada = GREATEST(${sekarang}::timestamptz,
                                                    wa_optin_pada + interval '1 microsecond'),
                   diubah_pada = ${sekarang}
             WHERE akun_id = ${akunId}`);
          await log("WA_OPTIN_DICABUT", { sumber: "PENGATURAN", waktu: sekarang.toISOString() });
        } else if (u.waOptin === true && !lama.waOptin) {
          await tx.execute(sql`
            UPDATE akun_notifikasi
               SET wa_optin_pada = ${sekarang}, wa_optin_sumber = 'PENGATURAN', wa_optin_dicabut_pada = NULL,
                   diubah_pada = ${sekarang}
             WHERE akun_id = ${akunId}`);
          await log("WA_OPTIN", { sumber: "PENGATURAN", waktu: sekarang.toISOString() });
        }
        if (u.pengingatAjak !== undefined && u.pengingatAjak !== lama.pengingatAjak) {
          await tx.execute(sql`
            UPDATE akun_notifikasi SET pengingat_ajak = ${u.pengingatAjak}, diubah_pada = ${sekarang}
             WHERE akun_id = ${akunId}`);
          await log("PENGINGAT_AJAK_DIUBAH", { nyala: u.pengingatAjak });
        }
        const b = await tx.execute<BarisNotif>(sql`
          SELECT ${PILIH_STATUS} FROM akun_notifikasi n WHERE n.akun_id = ${akunId}`);
        return keStatus(b.rows[0]);
      });
    },

    async ringkasanAturan() {
      const r = await db.execute<{ kunci: string; nilai: unknown }>(sql`
        SELECT kunci, nilai FROM konfigurasi
         WHERE kunci IN (${KUNCI_KONFIG_GRUP.minAkun}, ${KUNCI_KONFIG_GRUP.ttlMenit})`);
      const peta = new Map(r.rows.map((x) => [x.kunci, x.nilai]));
      return {
        minAkun: angkaKonfigPositif(peta.get(KUNCI_KONFIG_GRUP.minAkun), MAKS_MIN_AKUN),
        batasBayarMenit: angkaKonfigPositif(peta.get(KUNCI_KONFIG_GRUP.ttlMenit), MAKS_MENIT),
      };
    },
  };
}
