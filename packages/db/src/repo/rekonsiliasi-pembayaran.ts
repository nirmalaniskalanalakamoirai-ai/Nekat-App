// Repositori job pembayaran worker (T-030): sapuan outbox CEK_PEMBAYARAN → pg-boss (J-13), rekonsiliasi
// harian J-12 (kandidat, lease `job_run`, hasil `rekonsiliasi_harian`), dan tagihan Xendit yang perlu
// ditutup (outbox BATAL_PEMBAYARAN_XENDIT, X-05). Tidak ada perubahan status uang di sini: semua transisi
// pembayaran tetap lewat `terapkan` (konfirmasi-pembayaran.ts).
import type { StatusPembayaran } from "@nekat/domain";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { tinjauanTagihanXenditDb } from "./konfirmasi-pembayaran.js";
import { jobRun, konfigurasi, outbox, rekonsiliasiHarian } from "../skema/index.js";

const POLA_KODE = /^[A-Z_]{1,40}$/;
const kodeAman = (k: string) => (POLA_KODE.test(k) ? k : "GALAT_LAIN");

export interface KlaimOutboxPembayaran {
  readonly id: string;
  readonly kunci: string;
  readonly payload: unknown;
  readonly percobaan: number;
}

export interface KandidatRekon {
  readonly id: string;
  readonly invoiceId: string;
  readonly metode: "QRIS" | "VA";
  readonly kanal: string | null;
  readonly jumlahRp: number;
  readonly status: StatusPembayaran;
  readonly xenditRef: string | null;
  readonly kedaluwarsaPada: Date | null;
}

export interface AngkaRekon {
  readonly jumlahDicek: number;
  readonly jumlahBeda: number;
  readonly jumlahGalat: number;
  readonly jumlahBatalYatim: number;
  readonly ringkasan: Record<string, number | boolean>;
}

export interface RepoJobPembayaran {
  klaimOutbox(
    jenis: "CEK_PEMBAYARAN" | "BATAL_PEMBAYARAN_XENDIT",
    batas: number,
    sekarang: Date,
    leaseMs: number,
  ): Promise<KlaimOutboxPembayaran[]>;
  selesaiOutbox(
    k: KlaimOutboxPembayaran,
    status: "TERKIRIM" | "GAGAL",
    sekarang: Date,
    kode?: string,
  ): Promise<boolean>;
  jadwalUlangOutbox(k: KlaimOutboxPembayaran, kirimSetelah: Date, kode: string): Promise<boolean>;
  /**
   * Kandidat J-12 (keyset per id): MENUNGGU yang sudah lewat kedaluwarsa_pada (tanggal berapa pun), dan
   * KEDALUWARSA/GAGAL/LUNAS/LUNAS_TERLAMBAT yang berubah status di jendela [mulai, akhir).
   */
  kandidatRekon(o: {
    readonly mulai: Date;
    readonly akhir: Date;
    readonly sekarang: Date;
    readonly setelahId: string | null;
    readonly batas: number;
  }): Promise<KandidatRekon[]>;
  /** Lease `job_run(kunci)`. false = sudah SELESAI atau sedang dipegang pemegang lain. */
  ambilLease(kunci: string, pemegang: string, leaseSampai: Date): Promise<boolean>;
  perpanjangLease(kunci: string, pemegang: string, leaseSampai: Date): Promise<boolean>;
  selesaiLease(
    kunci: string,
    pemegang: string,
    status: "SELESAI" | "GAGAL",
    sekarang: Date,
  ): Promise<void>;
  simpanRekon(tanggal: string, a: AngkaRekon, selesaiPada: Date | null): Promise<void>;
  /** Konfigurasi `xendit.rekon_per_detik` (DEFAULT 5, T-010 J-12). Nilai rusak → bawaan. */
  lajuRekonPerDetik(bawaan: number): Promise<number>;
  /** Tagihan Xendit yatim yang ternyata PAID & tidak tercatat di baris pembayaran → tinjauan (K-58). */
  tinjauanYatimTerbayar(
    pembayaranId: string,
    xenditRef: string,
    data: Record<string, unknown>,
  ): Promise<void>;
  bacaXenditRef(pembayaranId: string): Promise<string | null | undefined>;
}

export function buatRepoJobPembayaran(db: Db): RepoJobPembayaran {
  const milik = (k: KlaimOutboxPembayaran) =>
    and(eq(outbox.id, k.id), eq(outbox.status, "MENUNGGU"), eq(outbox.percobaan, k.percobaan));
  return {
    async klaimOutbox(jenis, batas, sekarang, leaseMs) {
      const r = await db.execute<{
        id: string;
        kunci_idempotensi: string;
        payload: unknown;
        percobaan: number;
      }>(sql`
        UPDATE ${outbox} SET
          percobaan = LEAST(${outbox.percobaan} + 1, 32767),
          kirim_setelah = ${new Date(sekarang.getTime() + leaseMs)}
        WHERE ${outbox.id} IN (
          SELECT id FROM ${outbox}
           WHERE jenis = ${jenis} AND status = 'MENUNGGU' AND kirim_setelah <= ${sekarang}
           ORDER BY kirim_setelah
           LIMIT ${batas}
           FOR UPDATE SKIP LOCKED
        )
        RETURNING id, kunci_idempotensi, payload, percobaan`);
      return r.rows.map((b) => ({
        id: b.id,
        kunci: b.kunci_idempotensi,
        payload: b.payload,
        percobaan: b.percobaan,
      }));
    },

    async selesaiOutbox(k, status, sekarang, kode) {
      const r = await db
        .update(outbox)
        .set(
          status === "TERKIRIM"
            ? { status, terkirimPada: sekarang, galatTerakhir: null }
            : { status, galatTerakhir: kodeAman(kode ?? "GAGAL") },
        )
        .where(milik(k))
        .returning({ id: outbox.id });
      return r.length > 0;
    },

    async jadwalUlangOutbox(k, kirimSetelah, kode) {
      const r = await db
        .update(outbox)
        .set({ kirimSetelah, galatTerakhir: kodeAman(kode) })
        .where(milik(k))
        .returning({ id: outbox.id });
      return r.length > 0;
    },

    async kandidatRekon(o) {
      const r = await db.execute<{
        id: string;
        invoice_id: string;
        metode: string;
        kanal: string | null;
        jumlah_rp: string | number;
        status: string;
        xendit_ref: string | null;
        kedaluwarsa_pada: Date | string | null;
      }>(sql`
        SELECT id, invoice_id, metode, kanal, jumlah_rp, status, xendit_ref, kedaluwarsa_pada
          FROM pembayaran
         WHERE ((status = 'MENUNGGU' AND kedaluwarsa_pada < ${o.sekarang})
             OR (status IN ('KEDALUWARSA', 'GAGAL', 'LUNAS', 'LUNAS_TERLAMBAT')
                 AND diubah_pada >= ${o.mulai} AND diubah_pada < ${o.akhir}))
           ${o.setelahId === null ? sql`` : sql`AND id > ${o.setelahId}`}
         ORDER BY id
         LIMIT ${o.batas}`);
      return r.rows.map((b) => ({
        id: b.id,
        invoiceId: b.invoice_id,
        metode: b.metode as "QRIS" | "VA",
        kanal: b.kanal,
        jumlahRp: Number(b.jumlah_rp),
        status: b.status as StatusPembayaran,
        xenditRef: b.xendit_ref,
        kedaluwarsaPada: b.kedaluwarsa_pada === null ? null : new Date(b.kedaluwarsa_pada),
      }));
    },

    async ambilLease(kunci, pemegang, leaseSampai) {
      const r = await db.execute<{ kunci: string }>(sql`
        INSERT INTO ${jobRun} (kunci, status, pemegang, lease_sampai)
        VALUES (${kunci}, 'BERJALAN', ${pemegang}, ${leaseSampai})
        ON CONFLICT (kunci) DO UPDATE SET
          status = 'BERJALAN', pemegang = EXCLUDED.pemegang, lease_sampai = EXCLUDED.lease_sampai,
          mulai_pada = now(), selesai_pada = NULL
        WHERE ${jobRun.status} = 'GAGAL'
           OR (${jobRun.status} = 'BERJALAN' AND ${jobRun.leaseSampai} < now())
        RETURNING kunci`);
      return r.rows.length > 0;
    },

    async perpanjangLease(kunci, pemegang, leaseSampai) {
      const r = await db
        .update(jobRun)
        .set({ leaseSampai })
        .where(
          and(
            eq(jobRun.kunci, kunci),
            eq(jobRun.pemegang, pemegang),
            eq(jobRun.status, "BERJALAN"),
          ),
        )
        .returning({ kunci: jobRun.kunci });
      return r.length > 0;
    },

    async selesaiLease(kunci, pemegang, status, sekarang) {
      await db
        .update(jobRun)
        .set({ status, selesaiPada: sekarang, leaseSampai: null })
        .where(
          and(
            eq(jobRun.kunci, kunci),
            eq(jobRun.pemegang, pemegang),
            eq(jobRun.status, "BERJALAN"),
          ),
        );
    },

    async simpanRekon(tanggal, a, selesaiPada) {
      const isi = {
        jumlahDicek: a.jumlahDicek,
        jumlahBeda: a.jumlahBeda,
        jumlahGalat: a.jumlahGalat,
        jumlahBatalYatim: a.jumlahBatalYatim,
        ringkasan: a.ringkasan,
        selesaiPada,
      };
      await db
        .insert(rekonsiliasiHarian)
        .values({ tanggal, ...isi })
        .onConflictDoUpdate({ target: rekonsiliasiHarian.tanggal, set: isi });
    },

    async lajuRekonPerDetik(bawaan) {
      const [k] = await db
        .select({ nilai: konfigurasi.nilai })
        .from(konfigurasi)
        .where(eq(konfigurasi.kunci, "xendit.rekon_per_detik"));
      const n = k?.nilai;
      return typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 100 ? n : bawaan;
    },

    async tinjauanYatimTerbayar(pembayaranId, xenditRef, data) {
      // Dedup per tagihan Xendit (bukan per pembayaran): tagihan yatim kedua tetap punya tinjauan sendiri.
      await tinjauanTagihanXenditDb(db, xenditRef, { pembayaranId, ...data });
    },

    async bacaXenditRef(pembayaranId) {
      const r = await db.execute<{ xendit_ref: string | null }>(
        sql`SELECT xendit_ref FROM pembayaran WHERE id = ${pembayaranId}`,
      );
      return r.rows[0] === undefined ? undefined : r.rows[0].xendit_ref;
    },
  };
}
