// Repositori login OTP WhatsApp pembeli (T-016): otp_permintaan, otp_gagal_harian, akun, sesi, log_audit.
// Kriptografi (HMAC nomor/kode, token sesi) dikerjakan di API; repo hanya menerima/menyimpan hasilnya.
//
// Jaminan konkurensi:
// - SEMUA transaksi yang menyentuh OTP/penghitung satu nomor (kirim, verifikasi, batal kirim) lebih dulu
//   mengambil advisory lock transaksi PER NOMOR (dari hp_hmac), dengan urutan kunci yang sama → tidak ada
//   deadlock kirim-ulang vs verifikasi; nomor berbeda tidak saling menunggu. `lock_timeout` 3 dtk →
//   antrean panjang dijawab "sibuk", bukan menggantung. Deadlock tak terduga (40P01) dicoba ulang sekali.
// - Kirim OTP: jeda kirim ulang, batas kirim & gagal harian per nomor, lalu anggaran global (anti
//   pumping) lewat baris penghitung atomik `… WHERE kirim < maks RETURNING` per jam & per hari WIB.
//   Penolakan apa pun → rollback (tidak ada penghitung yang terlanjur naik). UK `otp_satu_hidup_uk`
//   menjamin paling banyak satu OTP hidup per (nomor, tujuan).
// - Anggaran dihitung per PERCOBAAN kirim ke gateway (kirim ulang di dalam request memakai
//   `ambilAnggaranKirim`), bukan per baris OTP.
// - Verifikasi: jatah percobaan dipesan ATOMIK SEBELUM kode dibandingkan (UPDATE … percobaan + 1
//   … WHERE percobaan < maks RETURNING). Baris OTP terkunci sampai transaksi selesai, sehingga tebakan
//   paralel diserialkan: paling banyak `maksPercobaan` tebakan per kode, dan kode benar hanya bisa
//   dipakai sekali (sesi tidak ganda).
// - Penghitung gagal harian per (nomor, IP) (`otp_gagal_ip_harian.gagal`, T-072 W-06) dipesan di transaksi yang
//   sama dan TIDAK di-reset oleh kirim ulang. Kode benar mengembalikan jatahnya sendiri. Setelah beberapa gagal,
//   (nomor, IP) itu wajib menunggu jeda bertahap (`gagal_terakhir_pada` + jeda dari domain) sebelum mencoba lagi.
//   Penghitung per nomor `otp_gagal_harian.gagal` tetap naik untuk pemantauan tetapi TIDAK memblokir nomor:
//   penyerang dari IP lain tidak bisa menghabiskan jatah korban. Tebakan total tetap terbatas oleh
//   `maksPercobaan` per kode × `maksKirimPerHari` per nomor.
import { createHash } from "node:crypto";
import { sisaJedaGagalOtpDetik } from "@nekat/domain";
import { and, eq, gt, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import {
  akun,
  akunNotifikasi,
  logAudit,
  otpPermintaan,
  sesi,
  STATUS_AKUN,
} from "../skema/index.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** Kode SQLSTATE dari galat pg (langsung atau dibungkus DrizzleQueryError sebagai `cause`). */
export function kodeGalatPg(err: unknown): string | undefined {
  let e: unknown = err;
  for (let i = 0; i < 4 && typeof e === "object" && e !== null; i++) {
    const c = (e as { code?: unknown }).code;
    if (typeof c === "string" && /^[0-9A-Z]{5}$/.test(c)) return c;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

async function denganUlangDeadlock<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (kodeGalatPg(err) === "40P01") return fn();
    throw err;
  }
}

/** Lock per nomor + batas tunggu kunci. WAJIB jadi langkah pertama setiap transaksi OTP per nomor. */
async function kunciNomor(tx: Tx, hpHmac: Buffer): Promise<void> {
  await tx.execute(sql`SET LOCAL lock_timeout = '3s'`);
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${hpHmac.toString("hex")}, 7016))`,
  );
}

/**
 * Baris penghitung anggaran global disimpan di `otp_gagal_harian` dengan `hp_hmac` = SHA-256 label tetap
 * (tidak bisa bertabrakan dengan HMAC nomor ber-kunci rahasia). SEMENTARA tanpa migrasi; pindah ke tabel
 * khusus (mis. `wa_laju`, T-010 §3.5) di migrasi W-02.
 */
function kunciAnggaran(label: string): Buffer {
  return createHash("sha256").update(`nekat:anggaran-otp:${label}`, "utf8").digest();
}

async function pakaiAnggaran(
  tx: Tx,
  sekarang: Date,
  tanggalWib: string,
  b: { readonly anggaranPerJam: number; readonly anggaranPerHari: number },
): Promise<"ANGGARAN_JAM" | "ANGGARAN_HARI" | null> {
  const daftar = [
    [`jam:${sekarang.toISOString().slice(0, 13)}`, b.anggaranPerJam, "ANGGARAN_JAM"],
    ["hari", b.anggaranPerHari, "ANGGARAN_HARI"],
  ] as const;
  for (const [label, maks, alasan] of daftar) {
    if (maks <= 0) continue;
    const r = await tx.execute<{ kirim: number }>(sql`
      INSERT INTO otp_gagal_harian (hp_hmac, tanggal, gagal, kirim)
      VALUES (${kunciAnggaran(label)}, ${tanggalWib}::date, 0, 1)
      ON CONFLICT (hp_hmac, tanggal) DO UPDATE SET kirim = otp_gagal_harian.kirim + 1
       WHERE otp_gagal_harian.kirim < ${maks}
      RETURNING kirim`);
    if (r.rows.length === 0) return alasan;
  }
  return null;
}

const TUJUAN = "LOGIN_PEMBELI";

export interface BatasKirimOtp {
  readonly kedaluwarsaMenit: number;
  readonly maksPercobaan: number;
  readonly jedaKirimUlangDetik: number;
  readonly maksKirimPerHari: number;
  /** Gagal harian (nomor, IP peminta) sudah ≥ batas → kirim ditolak (tanpa WA). W-06. */
  readonly maksGagalPerHari: number;
  /** 0 = tanpa batas. */
  readonly anggaranPerJam: number;
  readonly anggaranPerHari: number;
}

export interface DataOtpBaru {
  readonly hpHmac: Buffer;
  readonly kodeHmac: Buffer;
  readonly kodeKunciVersi: number;
  readonly ipHmac: Buffer;
  readonly sekarang: Date;
  /** Tanggal WIB (YYYY-MM-DD) & awal hari WIB, dihitung domain. */
  readonly tanggalWib: string;
  readonly awalHariWib: Date;
  readonly batas: BatasKirimOtp;
}

export type HasilBuatOtp =
  | { readonly ok: true; readonly id: string; readonly kedaluwarsaPada: Date }
  | { readonly ok: false; readonly alasan: "TERLALU_CEPAT"; readonly tungguDetik: number }
  | {
      readonly ok: false;
      readonly alasan: "BATAS_HP" | "ANGGARAN_JAM" | "ANGGARAN_HARI" | "SIBUK";
    };

export interface DataVerifikasiOtp {
  readonly hpHmac: Buffer;
  readonly hpHmacKunciVersi: number;
  /** HMAC nomor dengan SEMUA versi kunci yang dikenal (akun lama sebelum rotasi kunci). */
  readonly hpHmacSemuaVersi: readonly Buffer[];
  readonly nomorHpE164: string;
  /** Pembanding constant-time (di API); dipanggil SETELAH jatah dipesan. */
  readonly cocok: (kodeHmac: Buffer, kodeKunciVersi: number) => boolean;
  readonly sekarang: Date;
  readonly tanggalWib: string;
  readonly maksPercobaan: number;
  /** Batas gagal per (nomor, IP) per hari WIB (W-06). */
  readonly maksGagalPerHari: number;
  /** HMAC IP peminta (kunci penghitung gagal per (nomor, IP), W-06). */
  readonly ipHmac: Buffer;
  /** Jeda bertahap W-06 (lihat `jedaGagalOtpDetik` di domain). */
  readonly jedaGagal: {
    readonly jedaGagalMulai: number;
    readonly jedaGagalDasarDetik: number;
    readonly jedaGagalMaksDetik: number;
  };
  readonly sesiBaru: { readonly idHash: Buffer; readonly kedaluwarsaPada: Date };
  /** Sesi pembeli lama di cookie yang sama → dicabut saat login (rotasi, CWE-384). */
  readonly sesiLamaHash: Buffer | null;
  /** N-13: centang opt-in WA di layar OTP. */
  readonly waOptin: boolean;
  /** Ringkasan ip_hmac (16 hex) untuk log_audit. */
  readonly ipRingkas: string;
}

export type HasilVerifikasiOtp =
  | { readonly ok: true; readonly akunId: string; readonly akunBaru: boolean }
  | {
      readonly ok: false;
      readonly alasan: "TIDAK_BERLAKU" | "BATAS_HARIAN" | "AKUN_TIDAK_AKTIF" | "SIBUK";
    }
  | { readonly ok: false; readonly alasan: "KODE_SALAH"; readonly sisaPercobaan: number }
  /** W-06: (nomor, IP) ini masih dalam jeda bertahap; jatah percobaan kode TIDAK dipakai. */
  | { readonly ok: false; readonly alasan: "TUNGGU"; readonly tungguDetik: number };

export interface SesiPembeliAktif {
  readonly akunId: string;
  readonly kedaluwarsaPada: Date;
  /**
   * Status akun saat sesi dibaca (T-016c). Sesi akun DIBEKUKAN/DIHAPUS tetap dikembalikan agar hook
   * rute pembeli bisa menjawab 403 dengan kode jelas (bukan 401 yang mengarahkan ke login ulang).
   * Akun yang sudah dianonimkan tidak pernah dikembalikan.
   */
  readonly statusAkun: StatusAkunPembeli;
}

export type StatusAkunPembeli = (typeof STATUS_AKUN)[number];

/** Status dari DB → tipe. Nilai tak dikenal diperlakukan DIHAPUS (gagal tertutup). */
function statusAkunAman(s: string): StatusAkunPembeli {
  return (STATUS_AKUN as readonly string[]).includes(s) ? (s as StatusAkunPembeli) : "DIHAPUS";
}

export interface RingkasanAkunSaya {
  readonly id: string;
  readonly nomorHpE164: string | null;
  readonly namaPanggilan: string | null;
  readonly jenisPelanggan: string;
  readonly status: string;
}

export interface RepoMasukPembeli {
  buatOtp(d: DataOtpBaru): Promise<HasilBuatOtp>;
  /**
   * WA gagal dikirim: OTP dinonaktifkan. Jatah kirim harian dikembalikan HANYA bila pasti tidak terkirim
   * (`kembalikanJatah`, mis. 4xx eksplisit dari Meta).
   */
  batalkanOtpGagalKirim(
    id: string,
    hpHmac: Buffer,
    tanggalWib: string,
    sekarang: Date,
    kembalikanJatah: boolean,
  ): Promise<void>;
  /** Satu unit anggaran global untuk percobaan kirim ulang di dalam request. false = habis/sibuk. */
  ambilAnggaranKirim(
    sekarang: Date,
    tanggalWib: string,
    b: { readonly anggaranPerJam: number; readonly anggaranPerHari: number },
  ): Promise<boolean>;
  verifikasiOtp(d: DataVerifikasiOtp): Promise<HasilVerifikasiOtp>;
  /** W-06: unit anggaran global yang sudah terpakai jam ini (UTC) & hari ini (WIB), untuk ambang captcha. */
  pemakaianAnggaran(
    sekarang: Date,
    tanggalWib: string,
  ): Promise<{ readonly jam: number; readonly hari: number }>;
  /**
   * Sesi pembeli hidup (belum dicabut/kedaluwarsa/idle) milik akun yang belum dianonimkan, beserta
   * status akun. Pemanggil WAJIB memeriksa `statusAkun` (AKTIF saja yang boleh beraksi).
   */
  cariSesi(idHash: Buffer, sekarang: Date, idleMs: number): Promise<SesiPembeliAktif | null>;
  /** Perbarui aktif terakhir (paling sering 1x/menit per sesi). */
  sentuhSesi(idHash: Buffer, sekarang: Date): Promise<void>;
  cabutSesi(idHash: Buffer, sekarang: Date): Promise<void>;
  ringkasanAkun(akunId: string): Promise<RingkasanAkunSaya | null>;
  /** log_audit aktor PENGGUNA, tanpa PII. */
  catatAudit(jenis: string, data: Record<string, unknown>, akunId: string | null): Promise<void>;
}

class Batal extends Error {
  constructor(readonly hasil: HasilVerifikasiOtp) {
    super("batal");
  }
}

/** Penolakan kirim: seluruh transaksi di-rollback (penghitung tidak terlanjur naik). */
class TolakOtp extends Error {
  constructor(readonly hasil: HasilBuatOtp) {
    super("tolak");
  }
}

async function buatOtpTx(tx: Tx, d: DataOtpBaru): Promise<HasilBuatOtp> {
  await kunciNomor(tx, d.hpHmac);
  const b = d.batas;

  // 1. Jeda kirim ulang: OTP hidup yang masih "muda" untuk nomor ini.
  const batasJeda = new Date(d.sekarang.getTime() - b.jedaKirimUlangDetik * 1000);
  const [muda] = await tx
    .select({ dibuatPada: otpPermintaan.dibuatPada })
    .from(otpPermintaan)
    .where(
      and(
        eq(otpPermintaan.hpHmac, d.hpHmac),
        eq(otpPermintaan.tujuan, TUJUAN),
        isNull(otpPermintaan.terpakaiPada),
        isNull(otpPermintaan.digantikanPada),
        lt(otpPermintaan.percobaan, b.maksPercobaan),
        gt(otpPermintaan.dibuatPada, batasJeda),
      ),
    )
    .orderBy(sql`${otpPermintaan.dibuatPada} DESC`)
    .limit(1);
  if (muda) {
    const sisaMs = muda.dibuatPada.getTime() + b.jedaKirimUlangDetik * 1000 - d.sekarang.getTime();
    throw new TolakOtp({
      ok: false,
      alasan: "TERLALU_CEPAT",
      tungguDetik: Math.max(1, Math.ceil(sisaMs / 1000)),
    });
  }

  // 2. Batas harian: gagal verifikasi (nomor, IP peminta) sudah ≥ batas → tidak ada gunanya mengirim kode
  //    (verifikasi dari IP ini pasti ditolak, W-06); kirim harian per nomor dipesan atomik.
  const gagalIp = await tx.execute<{ gagal: number }>(sql`
    SELECT gagal FROM otp_gagal_ip_harian
     WHERE hp_hmac = ${d.hpHmac} AND ip_hmac = ${d.ipHmac} AND tanggal = ${d.tanggalWib}::date`);
  if ((gagalIp.rows[0]?.gagal ?? 0) >= b.maksGagalPerHari) {
    throw new TolakOtp({ ok: false, alasan: "BATAS_HP" });
  }
  const harian = await tx.execute<{ kirim: number }>(sql`
    INSERT INTO otp_gagal_harian (hp_hmac, tanggal, gagal, kirim)
    VALUES (${d.hpHmac}, ${d.tanggalWib}::date, 0, 1)
    ON CONFLICT (hp_hmac, tanggal) DO UPDATE SET kirim = otp_gagal_harian.kirim + 1
     WHERE otp_gagal_harian.kirim < ${b.maksKirimPerHari}
    RETURNING kirim`);
  if (harian.rows.length === 0) throw new TolakOtp({ ok: false, alasan: "BATAS_HP" });

  // 3. Anggaran global (anti pumping) untuk percobaan kirim pertama. Baris global dikunci paling
  //    akhir & sesingkat mungkin.
  const habis = await pakaiAnggaran(tx, d.sekarang, d.tanggalWib, b);
  if (habis) throw new TolakOtp({ ok: false, alasan: habis });

  // 4. OTP lama untuk nomor ini langsung nonaktif.
  await tx
    .update(otpPermintaan)
    .set({ digantikanPada: d.sekarang })
    .where(
      and(
        eq(otpPermintaan.hpHmac, d.hpHmac),
        eq(otpPermintaan.tujuan, TUJUAN),
        isNull(otpPermintaan.terpakaiPada),
        isNull(otpPermintaan.digantikanPada),
      ),
    );

  const kedaluwarsaPada = new Date(d.sekarang.getTime() + b.kedaluwarsaMenit * 60_000);
  const [baru] = await tx
    .insert(otpPermintaan)
    .values({
      hpHmac: d.hpHmac,
      tujuan: TUJUAN,
      kodeHmac: d.kodeHmac,
      kodeKunciVersi: d.kodeKunciVersi,
      kedaluwarsaPada,
      ipHmac: d.ipHmac,
      dibuatPada: d.sekarang,
    })
    .returning({ id: otpPermintaan.id });
  if (!baru) throw new Error("insert otp_permintaan tanpa id");
  return { ok: true, id: baru.id, kedaluwarsaPada };
}

export function buatRepoMasukPembeli(db: Db): RepoMasukPembeli {
  return {
    async buatOtp(d) {
      try {
        return await denganUlangDeadlock(() => db.transaction((tx) => buatOtpTx(tx, d)));
      } catch (err) {
        if (err instanceof TolakOtp) return err.hasil;
        if (kodeGalatPg(err) === "55P03") return { ok: false, alasan: "SIBUK" };
        throw err;
      }
    },

    async ambilAnggaranKirim(sekarang, tanggalWib, b) {
      try {
        return await denganUlangDeadlock(() =>
          db.transaction(async (tx) => {
            await tx.execute(sql`SET LOCAL lock_timeout = '3s'`);
            const habis = await pakaiAnggaran(tx, sekarang, tanggalWib, b);
            if (habis) throw new TolakOtp({ ok: false, alasan: habis });
            return true;
          }),
        );
      } catch (err) {
        if (err instanceof TolakOtp || kodeGalatPg(err) === "55P03") return false;
        throw err;
      }
    },

    async batalkanOtpGagalKirim(id, hpHmac, tanggalWib, sekarang, kembalikanJatah) {
      await db.transaction(async (tx) => {
        await kunciNomor(tx, hpHmac);
        const r = await tx
          .update(otpPermintaan)
          .set({ digantikanPada: sekarang })
          .where(
            and(
              eq(otpPermintaan.id, id),
              isNull(otpPermintaan.terpakaiPada),
              isNull(otpPermintaan.digantikanPada),
            ),
          )
          .returning({ id: otpPermintaan.id });
        if (r.length === 0 || !kembalikanJatah) return;
        await tx.execute(sql`
          UPDATE otp_gagal_harian SET kirim = GREATEST(kirim - 1, 0)
           WHERE hp_hmac = ${hpHmac} AND tanggal = ${tanggalWib}::date`);
      });
    },

    async pemakaianAnggaran(sekarang, tanggalWib) {
      const r = await db.execute<{ hp_hmac: Buffer; kirim: number }>(sql`
        SELECT hp_hmac, kirim FROM otp_gagal_harian
         WHERE tanggal = ${tanggalWib}::date
           AND hp_hmac IN (${kunciAnggaran(`jam:${sekarang.toISOString().slice(0, 13)}`)},
                           ${kunciAnggaran("hari")})`);
      const jamKunci = kunciAnggaran(`jam:${sekarang.toISOString().slice(0, 13)}`);
      let jam = 0;
      let hari = 0;
      for (const b of r.rows) {
        if (Buffer.from(b.hp_hmac).equals(jamKunci)) jam = b.kirim;
        else hari = b.kirim;
      }
      return { jam, hari };
    },

    async verifikasiOtp(d) {
      try {
        return await denganUlangDeadlock(() =>
          db.transaction(async (tx) => {
            await kunciNomor(tx, d.hpHmac);
            // 0. W-06: (nomor, IP) yang sudah habis jatah gagal hari ini / masih dalam jeda bertahap → tolak
            //    SEBELUM jatah percobaan kode dipakai (kunci nomor menyerialkan pemeriksaan ini).
            const gi = await tx.execute<{ gagal: number; terakhir: Date | string | null }>(sql`
              SELECT gagal, gagal_terakhir_pada AS terakhir FROM otp_gagal_ip_harian
               WHERE hp_hmac = ${d.hpHmac} AND ip_hmac = ${d.ipHmac} AND tanggal = ${d.tanggalWib}::date`);
            const giBaris = gi.rows[0];
            if (giBaris) {
              if (giBaris.gagal >= d.maksGagalPerHari) {
                throw new Batal({ ok: false, alasan: "BATAS_HARIAN" });
              }
              const tunggu = sisaJedaGagalOtpDetik(
                giBaris.gagal,
                giBaris.terakhir === null ? null : new Date(giBaris.terakhir),
                d.sekarang,
                d.jedaGagal,
              );
              if (tunggu > 0) return { ok: false, alasan: "TUNGGU", tungguDetik: tunggu } as const;
            }
            // 1. Pesan jatah percobaan kode (atomik, mengunci baris sampai commit).
            const jatah = await tx.execute<{
              id: string;
              kode_hmac: Buffer;
              kode_kunci_versi: number;
              percobaan: number;
            }>(sql`
            UPDATE ${otpPermintaan} SET percobaan = percobaan + 1
             WHERE hp_hmac = ${d.hpHmac} AND tujuan = ${TUJUAN}
               AND terpakai_pada IS NULL AND digantikan_pada IS NULL
               AND kedaluwarsa_pada > ${d.sekarang} AND percobaan < ${d.maksPercobaan}
            RETURNING id, kode_hmac, kode_kunci_versi, percobaan`);
            const otp = jatah.rows[0];
            if (!otp) return { ok: false, alasan: "TIDAK_BERLAKU" } as const;

            // 2. Pesan jatah gagal harian per (nomor, IP) (W-06). Habis → seluruh transaksi dibatalkan (jatah
            //    kode tidak terpakai) dan kode TIDAK dibandingkan. Per nomor dicatat untuk pemantauan saja.
            const gagal = await tx.execute<{ gagal: number }>(sql`
            INSERT INTO otp_gagal_ip_harian (hp_hmac, ip_hmac, tanggal, gagal, gagal_terakhir_pada)
            VALUES (${d.hpHmac}, ${d.ipHmac}, ${d.tanggalWib}::date, 1, ${d.sekarang})
            ON CONFLICT (hp_hmac, ip_hmac, tanggal) DO UPDATE
               SET gagal = otp_gagal_ip_harian.gagal + 1, gagal_terakhir_pada = ${d.sekarang}
             WHERE otp_gagal_ip_harian.gagal < ${d.maksGagalPerHari}
            RETURNING gagal`);
            if (gagal.rows.length === 0) throw new Batal({ ok: false, alasan: "BATAS_HARIAN" });
            await tx.execute(sql`
            INSERT INTO otp_gagal_harian (hp_hmac, tanggal, gagal, kirim)
            VALUES (${d.hpHmac}, ${d.tanggalWib}::date, 1, 0)
            ON CONFLICT (hp_hmac, tanggal) DO UPDATE SET gagal = otp_gagal_harian.gagal + 1`);

            // 3. Bandingkan (constant-time, di API).
            if (!d.cocok(Buffer.from(otp.kode_hmac), otp.kode_kunci_versi)) {
              const sisa = Math.max(0, d.maksPercobaan - otp.percobaan);
              if (sisa === 0) {
                await tx.insert(logAudit).values({
                  jenis: "OTP_PEMBELI_HANGUS",
                  aktor: "PENGGUNA",
                  refJenis: "otp_permintaan",
                  refId: otp.id,
                  data: { ip: d.ipRingkas },
                });
              }
              return { ok: false, alasan: "KODE_SALAH", sisaPercobaan: sisa } as const;
            }

            // 4. Kode benar: sekali pakai + jatah gagal harian dikembalikan.
            await tx
              .update(otpPermintaan)
              .set({ terpakaiPada: d.sekarang })
              .where(eq(otpPermintaan.id, otp.id));
            await tx.execute(sql`
            UPDATE otp_gagal_harian SET gagal = GREATEST(gagal - 1, 0)
             WHERE hp_hmac = ${d.hpHmac} AND tanggal = ${d.tanggalWib}::date`);
            // Kode benar: jatah gagal (nomor, IP) dikembalikan & jeda dihapus (pemilik nomor sudah terbukti).
            await tx.execute(sql`
            UPDATE otp_gagal_ip_harian SET gagal = GREATEST(gagal - 1, 0), gagal_terakhir_pada = NULL
             WHERE hp_hmac = ${d.hpHmac} AND ip_hmac = ${d.ipHmac} AND tanggal = ${d.tanggalWib}::date`);

            // 5. Satu akun per nomor terverifikasi (hp_hmac UK). Akun lama dengan versi kunci HMAC lama
            //    dikenali lewat semua versi, lalu di-HMAC ulang dengan versi terbaru (M11).
            const semua = sql`ARRAY[${sql.join(
              d.hpHmacSemuaVersi.map((h) => sql`${h}::bytea`),
              sql`, `,
            )}]`;
            const cari = () =>
              tx.execute<{
                id: string;
                status: string;
                dianonimkan_pada: Date | null;
                hp_hmac_kunci_versi: number;
              }>(sql`
              SELECT id, status, dianonimkan_pada, hp_hmac_kunci_versi FROM ${akun}
               WHERE hp_hmac = ANY(${semua}) OR nomor_hp_e164 = ${d.nomorHpE164}
               ORDER BY (hp_hmac = ANY(${semua})) DESC
               LIMIT 1
               FOR UPDATE`);
            let a = (await cari()).rows[0];
            let akunBaru = false;
            if (!a) {
              const masuk = await tx.execute<{ id: string }>(sql`
              INSERT INTO ${akun} (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
              VALUES (${d.nomorHpE164}, ${d.hpHmac}, ${d.hpHmacKunciVersi}, ${d.sekarang})
              ON CONFLICT DO NOTHING
              RETURNING id`);
              const id = masuk.rows[0]?.id;
              if (id) {
                akunBaru = true;
                a = {
                  id,
                  status: "AKTIF",
                  dianonimkan_pada: null,
                  hp_hmac_kunci_versi: d.hpHmacKunciVersi,
                };
              } else {
                a = (await cari()).rows[0];
              }
            }
            if (!a) throw new Error("akun tidak ditemukan setelah insert ON CONFLICT");
            if (a.status === "DIHAPUS" || a.dianonimkan_pada !== null) {
              await tx.insert(logAudit).values({
                jenis: "LOGIN_PEMBELI_DITOLAK",
                aktor: "PENGGUNA",
                refJenis: "akun",
                refId: a.id,
                data: { alasan: "AKUN_DIHAPUS", ip: d.ipRingkas },
              });
              return { ok: false, alasan: "AKUN_TIDAK_AKTIF" } as const;
            }
            if (!akunBaru) {
              await tx
                .update(akun)
                .set({
                  hpTerverifikasiPada: d.sekarang,
                  ...(a.hp_hmac_kunci_versi !== d.hpHmacKunciVersi
                    ? { hpHmac: d.hpHmac, hpHmacKunciVersi: d.hpHmacKunciVersi }
                    : {}),
                  diubahPada: sql`now()`,
                })
                .where(eq(akun.id, a.id));
            }

            // 6. Rotasi sesi: sesi pembeli lama di perangkat ini dicabut; sesi baru dengan ID baru.
            if (d.sesiLamaHash) {
              await tx
                .update(sesi)
                .set({ dicabutPada: d.sekarang })
                .where(
                  and(
                    eq(sesi.idHash, d.sesiLamaHash),
                    isNotNull(sesi.akunId),
                    isNull(sesi.dicabutPada),
                  ),
                );
            }
            await tx.insert(sesi).values({
              idHash: d.sesiBaru.idHash,
              akunId: a.id,
              kedaluwarsaPada: d.sesiBaru.kedaluwarsaPada,
              reauthPada: d.sekarang,
              aktifTerakhirPada: d.sekarang,
              dibuatPada: d.sekarang,
            });

            await tx.insert(logAudit).values({
              jenis: "LOGIN_PEMBELI_BERHASIL",
              aktor: "PENGGUNA",
              refJenis: "akun",
              refId: a.id,
              data: { akunBaru, ip: d.ipRingkas },
            });
            // N-13: opt-in WA dicatat sebagai peristiwa + status `akun_notifikasi` (T-035, migrasi 0015).
            // Tidak dicentang = tidak mengubah apa pun (bukan pencabutan, W-05 DEFAULT).
            if (d.waOptin) {
              await tx.insert(logAudit).values({
                jenis: "WA_OPTIN",
                aktor: "PENGGUNA",
                refJenis: "akun",
                refId: a.id,
                data: { sumber: "LOGIN_OTP", waktu: d.sekarang.toISOString() },
              });
              await tx
                .insert(akunNotifikasi)
                .values({
                  akunId: a.id,
                  waOptinPada: d.sekarang,
                  waOptinSumber: "LOGIN_OTP",
                  waTidakTersedia: false,
                })
                .onConflictDoUpdate({
                  target: akunNotifikasi.akunId,
                  set: {
                    waOptinPada: d.sekarang,
                    waOptinSumber: "LOGIN_OTP",
                    waOptinDicabutPada: null,
                    waTidakTersedia: false,
                    diubahPada: d.sekarang,
                  },
                });
            } else {
              // T-010 NG-04: login OTP sukses membuktikan nomor menerima WA → hapus tanda PENERIMA.
              await tx
                .update(akunNotifikasi)
                .set({ waTidakTersedia: false, diubahPada: d.sekarang })
                .where(
                  and(eq(akunNotifikasi.akunId, a.id), eq(akunNotifikasi.waTidakTersedia, true)),
                );
            }
            return { ok: true, akunId: a.id, akunBaru } as const;
          }),
        );
      } catch (err) {
        if (kodeGalatPg(err) === "55P03") return { ok: false, alasan: "SIBUK" };
        if (err instanceof Batal) {
          await db.insert(logAudit).values({
            jenis: "OTP_PEMBELI_BATAS_HARIAN",
            aktor: "PENGGUNA",
            refJenis: null,
            refId: null,
            data: { ip: d.ipRingkas },
          });
          return err.hasil;
        }
        throw err;
      }
    },

    async cariSesi(idHash, sekarang, idleMs) {
      const [s] = await db
        .select({
          akunId: akun.id,
          kedaluwarsaPada: sesi.kedaluwarsaPada,
          statusAkun: akun.status,
        })
        .from(sesi)
        .innerJoin(akun, eq(akun.id, sesi.akunId))
        .where(
          and(
            eq(sesi.idHash, idHash),
            isNull(sesi.dicabutPada),
            gt(sesi.kedaluwarsaPada, sekarang),
            gt(sesi.aktifTerakhirPada, new Date(sekarang.getTime() - idleMs)),
            isNull(akun.dianonimkanPada),
          ),
        );
      return s ? { ...s, statusAkun: statusAkunAman(s.statusAkun) } : null;
    },

    async sentuhSesi(idHash, sekarang) {
      await db
        .update(sesi)
        .set({ aktifTerakhirPada: sekarang })
        .where(
          and(
            eq(sesi.idHash, idHash),
            isNotNull(sesi.akunId),
            lt(sesi.aktifTerakhirPada, new Date(sekarang.getTime() - 60_000)),
          ),
        );
    },

    async cabutSesi(idHash, sekarang) {
      await db
        .update(sesi)
        .set({ dicabutPada: sekarang })
        .where(and(eq(sesi.idHash, idHash), isNotNull(sesi.akunId), isNull(sesi.dicabutPada)));
    },

    async ringkasanAkun(akunId) {
      const [a] = await db
        .select({
          id: akun.id,
          nomorHpE164: akun.nomorHpE164,
          namaPanggilan: akun.namaPanggilan,
          jenisPelanggan: akun.jenisPelanggan,
          status: akun.status,
        })
        .from(akun)
        .where(eq(akun.id, akunId));
      return a ?? null;
    },

    async catatAudit(jenis, data, akunId) {
      await db.insert(logAudit).values({
        jenis,
        aktor: "PENGGUNA",
        refJenis: akunId ? "akun" : null,
        refId: akunId,
        data,
      });
    },
  };
}
