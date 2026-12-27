// "Tampilkan kontak penuh" peserta / paket untuk admin (T-072; AG-06 DIPUTUSKAN 24 Des 2026 sementara: tampil-penuh
// HP/alamat per peserta lewat tombol tercatat di `log_admin`, bersama daftar antar O-12).
// Bawaan panel tetap tersamar (label / inisial + HP tersamar). Satu permintaan = satu orang; izin `pii.lihat` + TOTP
// ulang dicek lapisan rute. SETIAP tampilan dicatat log_admin + log_audit di transaksi yang sama dengan pembacaan
// (gagal mencatat → data tidak dikirim). Isi log TANPA nilai PII: hanya daftar kolom yang ditampilkan.
// IDOR: peserta wajib milik grup di URL, paket wajib milik slot di URL (selain itu TIDAK_ADA → 404).
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { logAdmin, logAudit } from "../skema/index.js";
import { GalatRepoAdmin, type KonteksLog } from "./admin-katalog.js";
import type { Tx } from "./ledger-saldo.js";

/** Kontak penuh satu penerima. null = tidak ada (akun dianonimkan, drop point tanpa alamat, dst.). */
export interface KontakPenuhAdmin {
  readonly nama: string | null;
  readonly hp: string | null;
  readonly caraKirim: string | null;
  readonly alamat: string | null;
  readonly patokan: string | null;
  readonly catatanKurir: string | null;
}

const teks = (o: unknown, k: string): string | null => {
  if (o === null || typeof o !== "object") return null;
  const v = (o as Record<string, unknown>)[k];
  return typeof v === "string" && v.trim() !== "" ? v : null;
};

interface BarisKontak extends Record<string, unknown> {
  nama_panggilan: string | null;
  nomor_hp_e164: string | null;
  cara_kirim: string | null;
  alamat: unknown;
}

function keKontak(b: BarisKontak): KontakPenuhAdmin {
  const keRumah = b.cara_kirim === "ANTAR_RUMAH";
  const alamat = keRumah ? b.alamat : null;
  return {
    nama: b.nama_panggilan,
    hp: b.nomor_hp_e164,
    caraKirim: b.cara_kirim,
    alamat: teks(alamat, "alamatTeks"),
    patokan: teks(alamat, "patokan"),
    catatanKurir: teks(alamat, "catatanKurir"),
  };
}

async function catat(
  tx: Tx,
  log: KonteksLog & { readonly alasan: string },
  entitasJenis: "peserta_grup" | "paket",
  entitasId: string,
  k: KontakPenuhAdmin,
): Promise<void> {
  // Hanya NAMA kolom yang benar-benar berisi (bukan nilainya) — log tidak boleh memuat PII.
  const kolom = (
    [
      ["nama", k.nama],
      ["hp", k.hp],
      ["alamat", k.alamat],
      ["patokan", k.patokan],
      ["catatanKurir", k.catatanKurir],
    ] as const
  )
    .filter(([, v]) => v !== null)
    .map(([n]) => n);
  await tx.insert(logAdmin).values({
    adminId: log.adminId,
    izinKode: log.izinKode,
    entitasJenis,
    entitasId,
    sebelum: null,
    sesudah: { tindakan: "KONTAK_PENUH_DITAMPILKAN", kolom },
    alasan: log.alasan,
    ipHmac: log.ipHmac,
  });
  await tx.insert(logAudit).values({
    jenis: "KONTAK_PENUH_DITAMPILKAN",
    aktor: "ADMIN",
    refJenis: entitasJenis,
    refId: entitasId,
    data: { adminId: log.adminId, kolom },
  });
}

/** AG-06: kontak penuh satu peserta grup (peserta wajib milik grup). Alamat: salinan F-25, atau alamat hidup. */
export function tampilkanKontakPeserta(
  db: Db,
  grupId: string,
  pesertaId: string,
  log: KonteksLog & { readonly alasan: string },
): Promise<KontakPenuhAdmin> {
  return db.transaction(async (tx) => {
    const r = await tx.execute<BarisKontak>(sql`
      SELECT a.nama_panggilan, a.nomor_hp_e164, p.cara_kirim,
             COALESCE(p.alamat_snapshot,
                      (SELECT jsonb_build_object('alamatTeks', al.alamat_teks, 'patokan', al.patokan,
                                                 'catatanKurir', al.catatan_kurir)
                         FROM alamat al WHERE al.id = p.alamat_id AND al.dihapus_pada IS NULL
                          AND al.dianonimkan_pada IS NULL)) AS alamat
        FROM peserta_grup p JOIN akun a ON a.id = p.akun_id
       WHERE p.id = ${pesertaId} AND p.grup_id = ${grupId}`);
    const b = r.rows[0];
    if (!b) throw new GalatRepoAdmin("TIDAK_ADA", "Peserta tidak ditemukan.");
    const k = keKontak(b);
    await catat(tx, log, "peserta_grup", pesertaId, k);
    return k;
  });
}

/** AG-06 / O-12: kontak penuh penerima satu paket (paket wajib milik slot; grup atau pesanan individu). */
export function tampilkanKontakPaket(
  db: Db,
  slotId: string,
  paketId: string,
  log: KonteksLog & { readonly alasan: string },
): Promise<KontakPenuhAdmin> {
  return db.transaction(async (tx) => {
    const r = await tx.execute<BarisKontak>(sql`
      SELECT a.nama_panggilan, a.nomor_hp_e164, p.cara_kirim,
             COALESCE(pg.alamat_snapshot, pi.alamat_snapshot) AS alamat
        FROM paket p
        LEFT JOIN peserta_grup pg ON pg.id = p.peserta_id
        LEFT JOIN pesanan_individu pi ON pi.invoice_id = p.invoice_id
        JOIN akun a ON a.id = COALESCE(pg.akun_id, pi.akun_id)
       WHERE p.id = ${paketId} AND p.slot_kirim_id = ${slotId}`);
    const b = r.rows[0];
    if (!b) throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
    const k = keKontak(b);
    await catat(tx, log, "paket", paketId, k);
    return k;
  });
}

/** AG-06: peserta milik grup? (dicek rute SEBELUM kode TOTP dipakai; diulang di transaksi tampil). */
export async function pesertaMilikGrup(
  db: Db,
  grupId: string,
  pesertaId: string,
): Promise<boolean> {
  const r = await db.execute(
    sql`SELECT 1 FROM peserta_grup WHERE id = ${pesertaId} AND grup_id = ${grupId}`,
  );
  return r.rows.length > 0;
}

/** AG-06: paket milik slot? (dicek rute SEBELUM kode TOTP dipakai; diulang di transaksi tampil). */
export async function paketMilikSlot(db: Db, slotId: string, paketId: string): Promise<boolean> {
  const r = await db.execute(
    sql`SELECT 1 FROM paket WHERE id = ${paketId} AND slot_kirim_id = ${slotId}`,
  );
  return r.rows.length > 0;
}
