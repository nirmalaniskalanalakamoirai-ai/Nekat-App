// T-062 (PK-11): kode ambil drop point — bacaan pembeli (H-11) + pembuatan kode saat pertama dibuka.
// Pencocokan di panel ada di repo pengiriman (`serahDenganKode`, satu transaksi dengan ubah status paket).
//
// ANTI-IDOR: setiap bacaan difilter akun sesi (`peserta_grup.akun_id` / `pesanan_individu.akun_id`); pesanan
// akun lain = null (rute menjawab 404 yang sama dengan id tak dikenal). Kode hanya untuk paket pemilik sendiri.
// Kriptografi disuntikkan (`PenyandiKodeAmbil`, apps/api, node:crypto): repo tidak pernah melihat kunci.
import { paketDiambilDiDropPoint } from "@nekat/domain";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";

/** Implementasi di apps/api/src/kode-ambil/kripto.ts (AES-256-GCM + HMAC-SHA256 dari KODE_AMBIL_KUNCI). */
export interface PenyandiKodeAmbil {
  readonly versiKunci: number;
  /** Kode acak baru untuk paket ini + bentuk tersimpannya (sandi AAD paket_id, HMAC terikat paket_id). */
  buat(paketId: string): {
    readonly kode: string;
    readonly sandi: Buffer;
    readonly hmac: Buffer;
  };
  /** Buka sandi (melempar bila kunci salah / data diubah / paket lain). */
  buka(paketId: string, sandi: Buffer): string;
  /** Cocokkan masukan operator dengan HMAC tersimpan, constant-time. Masukan dinormalisasi. */
  cocok(paketId: string, kodeMasukan: string, hmacTersimpan: Buffer): boolean;
}

/** Sandi tersimpan tidak bisa dibuka dengan kunci sekarang (kunci diganti / data rusak). */
export class GalatKodeAmbilTidakTerbaca extends Error {
  constructor(readonly paketId: string) {
    super("kode ambil tidak bisa dibuka dengan kunci sekarang");
    this.name = "GalatKodeAmbilTidakTerbaca";
  }
}

export type RefPaketPembeli =
  | { readonly jenis: "GRUP"; readonly pesertaId: string }
  | { readonly jenis: "INDIVIDU"; readonly invoiceId: string };

export interface KodeAmbilPembeli {
  /** null = paket belum dibuat (belum dipicking). */
  readonly statusPaket: string | null;
  /** Hanya saat paket SIAP_DIAMBIL di drop point; selain itu null. */
  readonly kode: string | null;
  readonly namaDropPoint: string | null;
  /** Diisi bila serah dikunci sementara karena kode salah berulang. */
  readonly terkunciSampai: Date | null;
}

export interface RepoKodeAmbil {
  /** null = pesanan tidak ada / bukan milik akun. */
  untukPembeli(
    akunId: string,
    ref: RefPaketPembeli,
    sekarang?: Date,
  ): Promise<KodeAmbilPembeli | null>;
}

const tgl = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;

export function buatRepoKodeAmbil(db: Db, penyandi: PenyandiKodeAmbil): RepoKodeAmbil {
  return {
    async untukPembeli(akunId, ref, sekarang = new Date()) {
      const r = await db.execute<{
        paket_id: string | null;
        status: string | null;
        drop_point_id: string | null;
        nama_dp: string | null;
      }>(
        ref.jenis === "GRUP"
          ? sql`
            SELECT p.id AS paket_id, p.status, p.drop_point_id, dp.nama AS nama_dp
              FROM peserta_grup pg
              LEFT JOIN paket p ON p.peserta_id = pg.id
              LEFT JOIN drop_point dp ON dp.id = p.drop_point_id
             WHERE pg.id = ${ref.pesertaId} AND pg.akun_id = ${akunId}`
          : sql`
            SELECT p.id AS paket_id, p.status, p.drop_point_id, dp.nama AS nama_dp
              FROM pesanan_individu pi
              LEFT JOIN paket p ON p.invoice_id = pi.invoice_id
              LEFT JOIN drop_point dp ON dp.id = p.drop_point_id
             WHERE pi.invoice_id = ${ref.invoiceId} AND pi.akun_id = ${akunId}`,
      );
      const b = r.rows[0];
      if (!b) return null;
      const kosong: KodeAmbilPembeli = {
        statusPaket: b.status,
        kode: null,
        namaDropPoint: b.drop_point_id !== null ? b.nama_dp : null,
        terkunciSampai: null,
      };
      if (
        b.paket_id === null ||
        b.status === null ||
        !paketDiambilDiDropPoint({ status: b.status, dropPointId: b.drop_point_id })
      ) {
        return kosong;
      }
      const paketId = b.paket_id;
      const baca = () =>
        db.execute<{
          kode_sandi: Buffer;
          versi_kunci: number;
          terkunci_sampai: Date | string | null;
        }>(sql`
          SELECT kode_sandi, versi_kunci, terkunci_sampai FROM kode_ambil_paket
           WHERE paket_id = ${paketId} AND dipakai_pada IS NULL`);
      let k = (await baca()).rows[0];
      if (!k) {
        // Pertama dibuka: buat kode. Dua permintaan bersamaan → satu baris (PK); yang kalah membaca baris pemenang.
        const baru = penyandi.buat(paketId);
        try {
          await db.execute(sql`
            INSERT INTO kode_ambil_paket (paket_id, kode_sandi, kode_hmac, versi_kunci)
            VALUES (${paketId}, ${baru.sandi}, ${baru.hmac}, ${penyandi.versiKunci})
            ON CONFLICT (paket_id) DO NOTHING`);
        } catch (err) {
          // Trigger: paket baru saja berpindah status (diserahkan / tidak diambil) → tanpa kode.
          if ((err as { code?: string }).code === "23514") return kosong;
          throw err;
        }
        k = (await baca()).rows[0];
        if (!k) return kosong; // sudah dipakai di antara dua bacaan
      }
      // Rotasi kunci: kode versi lama tidak bisa dibuka → gangguan (serah tanpa kode + TOTP di drop point).
      if (k.versi_kunci !== penyandi.versiKunci) throw new GalatKodeAmbilTidakTerbaca(paketId);
      let kode: string;
      try {
        kode = penyandi.buka(paketId, k.kode_sandi);
      } catch {
        throw new GalatKodeAmbilTidakTerbaca(paketId);
      }
      const kunci = tgl(k.terkunci_sampai);
      return {
        ...kosong,
        kode,
        terkunciSampai: kunci !== null && kunci.getTime() > sekarang.getTime() ? kunci : null,
      };
    },
  };
}
