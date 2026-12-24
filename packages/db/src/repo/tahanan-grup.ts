// Jalan keluar grup DITAHAN (T-039; group-order §3 G7/G8, F-13, T-010 J-10). Spesifikasi:
// docs/spec/T-039-admin-grup-pesanan.md §3.
//
// SEMUA efek uang memakai fungsi T-023 yang sama (aturan uang tidak diduplikasi):
//   - G8 batal (admin / batas tahan J-10): `evaluasiBatalDitahan` (domain, sama dengan G4) →
//     `terapkanBatalBerdana` → ledger T-021 `refund:{peserta}:GRUP_BATAL:{grup}` (idempoten, pagar dana).
//   - G7 lepas tahanan: `evaluasiLepasTahan` (= evaluasiCutoff) → `terapkanKunciHarga` (dari DITAHAN).
//     Data luar (InventorySource, engine harga) diambil worker DI LUAR transaksi, seperti J-05.
//
// URUTAN KUNCI (pembayaran.md §3.5, posisi T-023). Setiap transaksi mulai dari `grup` FOR UPDATE, lalu
// `kunciTransaksiGrup`: slot_kirim FOR SHARE → reservasi_stok (urut id) → [G7: satuan_jual → modal FOR SHARE, T-054/T-055] →
// peserta_grup (urut id) → invoice →
// akun FOR SHARE → akun_saldo. Baris milik SATU grup di tabel anak tanpa urutan global (permintaan_lepas_tahan,
// antrean_tinjauan, outbox, log) dikunci/ditulis kapan pun SETELAH `grup` FOR UPDATE: worker G7 mengunci
// permintaan tepat sesudah grup, G8 menulis permintaan & tinjauan sesudah ledger. Tidak bisa deadlock karena
// semua penulis baris itu sudah memegang kunci grup yang sama (diserialkan di sana); `tunda` hanya
// mengunci satu baris permintaan dan tidak menunggu kunci lain. Status grup = checkpoint (update bersyarat).
import {
  awalSlotWib,
  batasTahanGrup,
  evaluasiBatalDitahan,
  evaluasiLepasTahan,
  GalatSaldo,
  type EksternalCutoff,
  type KeputusanCutoff,
} from "@nekat/domain";
import { RupiahTidakValidError } from "@nekat/shared";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { logAdmin } from "../skema/index.js";
import { GalatRepoAdmin, type KonteksLog } from "./admin-katalog.js";
import {
  audit,
  bacaData,
  barisGrup,
  kunciTransaksiGrup,
  modalCutoffBasi,
  terapkanBatalBerdana,
  terapkanKunciHarga,
  type BarisGrupMentah,
  type SlotGrupTerkunci,
} from "./cutoff-grup.js";
import type { Tx } from "./ledger-saldo.js";

/** Versi optimistik grup = `diubah_pada` dalam mikrodetik (teks). */
const VERSI_GRUP = sql`(extract(epoch from diubah_pada) * 1000000)::bigint::text`;

async function versiGrup(tx: Tx, grupId: string): Promise<string | null> {
  const r = await tx.execute<{ versi: string }>(
    sql`SELECT ${VERSI_GRUP} AS versi FROM grup WHERE id = ${grupId}`,
  );
  return r.rows[0]?.versi ?? null;
}

/** Batas tahan F-13 slot grup (dibaca di bawah kunci slot pemanggil). null = data slot rusak. */
async function batasTahan(tx: Tx, slot: SlotGrupTerkunci): Promise<Date | null> {
  const r = await tx.execute<{ menit: number | null }>(
    sql`SELECT menit_siap_picking AS menit FROM slot_kirim WHERE id = ${slot.id}`,
  );
  const mulai = awalSlotWib(slot.tanggal, slot.mulai);
  return mulai === null ? null : batasTahanGrup(mulai, r.rows[0]?.menit ?? null);
}

async function tutupTinjauanGrup(tx: Tx, grupId: string, adminId: string, catatan: string) {
  await tx.execute(sql`
    UPDATE antrean_tinjauan
       SET status = 'SELESAI', ditangani_oleh = ${adminId}, catatan = ${catatan}, selesai_pada = now()
     WHERE jenis = 'GRUP_DITAHAN' AND entitas_jenis = 'grup' AND entitas_id = ${grupId}
       AND status = 'TERBUKA'`);
}

async function catatAdmin(
  tx: Tx,
  log: KonteksLog,
  entitasJenis: string,
  entitasId: string,
  sebelum: Record<string, unknown> | null,
  sesudah: Record<string, unknown> | null,
) {
  await tx.insert(logAdmin).values({
    adminId: log.adminId,
    izinKode: log.izinKode,
    entitasJenis,
    entitasId,
    sebelum,
    sesudah,
    alasan: log.alasan,
    ipHmac: log.ipHmac,
  });
}

/** Galat nominal deterministik (angka di luar batas aman) — sama dengan cut-off T-023. */
function galatNominal(e: unknown): boolean {
  let x: unknown = e;
  for (let i = 0; i < 5 && x instanceof Error; i++) {
    if (x instanceof RupiahTidakValidError) return true;
    if (x instanceof GalatSaldo && x.kode === "NOMINAL_TIDAK_VALID") return true;
    x = x.cause;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------------
// G8: batal grup DITAHAN (admin, atau J-10 saat batas tahan F-13 tercapai)
// ---------------------------------------------------------------------------------------------------

export type AlasanBatalDitahan = "DIBATALKAN_ADMIN" | "DITAHAN_KEDALUWARSA";

export type HasilBatalDitahan =
  | { readonly jenis: "BATAL"; readonly refundRp: number; readonly danaDitahan: number }
  | { readonly jenis: "TIDAK_ADA" }
  | { readonly jenis: "BUKAN_DITAHAN"; readonly status: string }
  | { readonly jenis: "VERSI_BERUBAH" }
  | { readonly jenis: "BELUM_BATAS" }
  | { readonly jenis: "DATA_TIDAK_KONSISTEN" };

export interface OpsiBatalDitahan {
  readonly sekarang: Date;
  readonly alasanStatus: AlasanBatalDitahan;
  /** Admin (G8 manual): log_admin + tinjauan ditutup. undefined = sistem (J-10). */
  readonly admin?: KonteksLog & { readonly alasan: string };
  /** Kunci optimistik admin; undefined = tanpa cek (J-10). */
  readonly versiSebelum?: string;
  /** J-10: wajib batas tahan F-13 sudah tercapai (diperiksa ulang di bawah kunci slot). */
  readonly wajibLewatBatas?: boolean;
}

/**
 * G8 di dalam SATU transaksi milik pemanggil. Refund = Σ nilai baris aktif peserta lunas (barang, diskon,
 * biaya admin K-26, ongkir K-25, subsidi), wajib = dana invoice tersisa; selain itu TIDAK ada uang bergerak.
 */
export async function batalkanGrupDitahanDalamTx(
  tx: Tx,
  grupId: string,
  o: OpsiBatalDitahan,
): Promise<HasilBatalDitahan> {
  const g = await barisGrup(tx, grupId, true);
  if (!g) return { jenis: "TIDAK_ADA" };
  if (o.versiSebelum !== undefined && (await versiGrup(tx, grupId)) !== o.versiSebelum) {
    return { jenis: "VERSI_BERUBAH" };
  }
  if (g.status !== "DITAHAN") return { jenis: "BUKAN_DITAHAN", status: g.status };
  const slot = await kunciTransaksiGrup(tx, g);
  if (!slot) return { jenis: "DATA_TIDAK_KONSISTEN" };
  if (o.wajibLewatBatas) {
    const batas = await batasTahan(tx, slot);
    if (batas === null || o.sekarang.getTime() < batas.getTime()) return { jenis: "BELUM_BATAS" };
  }
  const d = await bacaData(tx, g);
  const k = evaluasiBatalDitahan(d);
  if (k.jenis === "DILEWATI") return { jenis: "BUKAN_DITAHAN", status: k.status };
  if (k.jenis === "DATA_TIDAK_KONSISTEN") return { jenis: "DATA_TIDAK_KONSISTEN" };

  const sumber = o.admin ? "ADMIN" : "BATAS_TAHAN";
  const h = await terapkanBatalBerdana(tx, g, d, k, o.sekarang, {
    dari: ["DITAHAN"],
    alasanStatus: o.alasanStatus,
    jenisAudit: "GRUP_DITAHAN_BATAL",
    aktor: o.admin ? "ADMIN" : "SISTEM",
    dataAudit: { sumber, alasanDitahan: g.alasan_status, adminId: o.admin?.adminId },
  });
  // Permintaan lepas tahanan yang masih menunggu tidak berlaku lagi (grup sudah BATAL).
  await tx.execute(sql`
    UPDATE permintaan_lepas_tahan SET status = 'TIDAK_LOLOS', hasil = 'GRUP_BATAL', selesai_pada = now()
     WHERE grup_id = ${grupId} AND status = 'MENUNGGU'`);
  if (o.admin) {
    await tutupTinjauanGrup(tx, grupId, o.admin.adminId, `Grup dibatalkan (G8): ${o.admin.alasan}`);
    await catatAdmin(
      tx,
      o.admin,
      "grup",
      grupId,
      { status: "DITAHAN", alasanStatus: g.alasan_status },
      {
        status: "BATAL",
        alasanStatus: o.alasanStatus,
        refundRp: h.refundRp,
        danaDitahan: h.danaDitahan,
      },
    );
  }
  return { jenis: "BATAL", ...h };
}

/** G8 oleh admin (satu transaksi). Hasil non-BATAL → GalatRepoAdmin (409/404/422). */
export async function batalkanGrupDitahanAdmin(
  db: Db,
  grupId: string,
  versiSebelum: string,
  log: KonteksLog & { readonly alasan: string },
  sekarang: Date = new Date(),
): Promise<{ readonly refundRp: number; readonly danaDitahan: number }> {
  const h = await db.transaction((tx) =>
    batalkanGrupDitahanDalamTx(tx, grupId, {
      sekarang,
      alasanStatus: "DIBATALKAN_ADMIN",
      admin: log,
      versiSebelum,
    }),
  );
  switch (h.jenis) {
    case "BATAL":
      return { refundRp: h.refundRp, danaDitahan: h.danaDitahan };
    case "TIDAK_ADA":
      throw new GalatRepoAdmin("TIDAK_ADA", "Grup tidak ditemukan.");
    case "VERSI_BERUBAH":
      throw new GalatRepoAdmin("KONFLIK", "Data grup sudah berubah. Muat ulang lalu periksa lagi.");
    case "BUKAN_DITAHAN":
      throw new GalatRepoAdmin("KONFLIK", `Grup tidak lagi DITAHAN (status ${h.status}).`);
    case "DATA_TIDAK_KONSISTEN":
    case "BELUM_BATAS":
      throw new GalatRepoAdmin(
        "DITOLAK",
        "Data tagihan grup tidak konsisten, jadi refund tidak bisa dihitung dengan aman. Tidak ada dana yang dipindahkan; laporkan ke tim teknis.",
      );
  }
}

// ---------------------------------------------------------------------------------------------------
// J-10: batas tahan F-13
// ---------------------------------------------------------------------------------------------------

export interface RepoBatasTahan {
  /** Grup DITAHAN yang batas tahannya (awal slot − menit_siap_picking) sudah tercapai, urut id. */
  grupLewatBatas(sekarang: Date, batas: number): Promise<string[]>;
  /** G8 sistem (alasan DITAHAN_KEDALUWARSA) dalam satu transaksi; batas diperiksa ulang di bawah kunci. */
  batalkan(grupId: string, sekarang: Date): Promise<HasilBatalDitahan>;
}

export function buatRepoBatasTahan(db: Db): RepoBatasTahan {
  return {
    async grupLewatBatas(sekarang, batas) {
      const r = await db.execute<{ id: string }>(sql`
        SELECT x.id FROM (
          SELECT g.id, ((s.tanggal + s.mulai) AT TIME ZONE 'Asia/Jakarta')
                         - make_interval(mins => COALESCE(s.menit_siap_picking, 0)) AS batas_tahan
            FROM grup g JOIN slot_kirim s ON s.id = g.slot_kirim_id
           WHERE g.status = 'DITAHAN'
             -- Sudah tercatat tidak konsisten: menunggu admin, tidak diulang tiap menit.
             AND NOT EXISTS (SELECT 1 FROM log_audit a
                              WHERE a.jenis = 'GRUP_DITAHAN_BATAS_TIDAK_KONSISTEN'
                                AND a.ref_jenis = 'grup' AND a.ref_id = g.id::text)) x
         WHERE x.batas_tahan <= ${sekarang}
         ORDER BY x.batas_tahan, x.id LIMIT ${batas}`);
      return r.rows.map((x) => x.id);
    },
    batalkan: async (grupId, sekarang) => {
      const h = await db.transaction((tx) =>
        batalkanGrupDitahanDalamTx(tx, grupId, {
          sekarang,
          alasanStatus: "DITAHAN_KEDALUWARSA",
          wajibLewatBatas: true,
        }),
      );
      if (h.jenis === "DATA_TIDAK_KONSISTEN") {
        // Dicatat SEKALI per grup (job tiap menit tidak membanjiri log); admin memeriksa lewat tinjauan.
        await db.execute(sql`
          INSERT INTO log_audit (jenis, aktor, ref_jenis, ref_id, data)
          SELECT 'GRUP_DITAHAN_BATAS_TIDAK_KONSISTEN', 'SISTEM', 'grup', ${grupId}, NULL
           WHERE NOT EXISTS (SELECT 1 FROM log_audit WHERE jenis = 'GRUP_DITAHAN_BATAS_TIDAK_KONSISTEN'
                              AND ref_jenis = 'grup' AND ref_id = ${grupId})`);
      }
      return h;
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// G7: lepas tahanan (permintaan admin → worker)
// ---------------------------------------------------------------------------------------------------

/** Admin meminta evaluasi ulang grup DITAHAN. Satu transaksi: kunci grup → insert permintaan → log. */
export async function ajukanLepasTahan(
  db: Db,
  grupId: string,
  versiSebelum: string,
  log: KonteksLog & { readonly alasan: string },
  sekarang: Date = new Date(),
): Promise<{ readonly permintaanId: string }> {
  return db.transaction(async (tx) => {
    const g = await barisGrup(tx, grupId, true);
    if (!g) throw new GalatRepoAdmin("TIDAK_ADA", "Grup tidak ditemukan.");
    if ((await versiGrup(tx, grupId)) !== versiSebelum) {
      throw new GalatRepoAdmin("KONFLIK", "Data grup sudah berubah. Muat ulang lalu periksa lagi.");
    }
    if (g.status !== "DITAHAN") {
      throw new GalatRepoAdmin("KONFLIK", `Grup tidak lagi DITAHAN (status ${g.status}).`);
    }
    const slot = await bacaSlotTanpaKunci(tx, g);
    const batas = slot ? await batasTahan(tx, slot) : null;
    if (batas === null || sekarang.getTime() >= batas.getTime()) {
      throw new GalatRepoAdmin(
        "DITOLAK",
        "Batas tahan (sebelum picking, F-13) sudah lewat. Grup akan dibatalkan otomatis dan dana kembali ke saldo.",
      );
    }
    const r = await tx.execute<{ id: string }>(sql`
      INSERT INTO permintaan_lepas_tahan (grup_id, admin_id, alasan)
      VALUES (${grupId}, ${log.adminId}, ${log.alasan})
      ON CONFLICT (grup_id) WHERE status = 'MENUNGGU' DO NOTHING
      RETURNING id`);
    const id = r.rows[0]?.id;
    if (!id) {
      throw new GalatRepoAdmin("KONFLIK", "Permintaan lepas tahanan grup ini sedang diproses.");
    }
    await catatAdmin(
      tx,
      log,
      "grup",
      grupId,
      { status: "DITAHAN", alasanStatus: g.alasan_status },
      { permintaanLepasTahanId: id },
    );
    await audit(
      tx,
      "GRUP_LEPAS_TAHAN_DIMINTA",
      grupId,
      { permintaanId: id, adminId: log.adminId },
      "ADMIN",
    );
    return { permintaanId: id };
  });
}

async function bacaSlotTanpaKunci(tx: Tx, g: BarisGrupMentah): Promise<SlotGrupTerkunci | null> {
  const r = await tx.execute<{
    id: string;
    tanggal: string;
    mulai: string;
    selesai: string;
    cut_off_pada: Date | string;
  }>(sql`
    SELECT id, tanggal::text AS tanggal, to_char(mulai, 'HH24:MI') AS mulai,
           to_char(selesai, 'HH24:MI') AS selesai, cut_off_pada
      FROM slot_kirim WHERE id = ${g.slot_kirim_id}`);
  const s = r.rows[0];
  if (!s) return null;
  return {
    id: s.id,
    tanggal: s.tanggal,
    mulai: s.mulai,
    selesai: s.selesai,
    cutOffPada: s.cut_off_pada instanceof Date ? s.cut_off_pada : new Date(s.cut_off_pada),
  };
}

export interface PermintaanLepasTahanSiap {
  readonly id: string;
  readonly grupId: string;
  readonly gudangId: string;
  readonly cutOffPada: Date;
  readonly percobaan: number;
}

export type HasilLepasTahan =
  | { readonly jenis: "DILEWATI" }
  | { readonly jenis: "BUTUH_EKSTERNAL" }
  | { readonly jenis: "HARGA_TERKUNCI"; readonly selisihRp: number; readonly refundRp: number }
  /** Grup tetap DITAHAN / tidak lagi ditangani; `hasil` = alasan (tanpa PII). */
  | { readonly jenis: "TIDAK_LOLOS"; readonly hasil: string };

export interface RepoLepasTahan {
  permintaanSiap(sekarang: Date, batas: number): Promise<PermintaanLepasTahanSiap[]>;
  /** Evaluasi tanpa kunci (snapshot baca) untuk menentukan data luar yang perlu diambil. */
  evaluasi(grupId: string): Promise<KeputusanCutoff>;
  /** SATU transaksi berkunci: baca ulang, evaluasi ulang dengan data luar, terapkan, tutup permintaan. */
  terapkan(m: {
    readonly permintaanId: string;
    readonly grupId: string;
    readonly eksternal?: EksternalCutoff;
    readonly sekarang: Date;
  }): Promise<HasilLepasTahan>;
  /** Data luar sementara tidak tersedia: tunda; setelah `batas` percobaan → GAGAL. */
  tunda(m: {
    readonly permintaanId: string;
    readonly hasil: string;
    readonly batas: number;
    readonly jedaMs: number;
    readonly sekarang: Date;
  }): Promise<{ readonly gagal: boolean }>;
}

async function selesaikanPermintaan(
  tx: Tx,
  id: string,
  status: "SELESAI" | "TIDAK_LOLOS" | "GAGAL",
  hasil: string,
) {
  await tx.execute(sql`
    UPDATE permintaan_lepas_tahan SET status = ${status}, hasil = ${hasil}, selesai_pada = now()
     WHERE id = ${id} AND status = 'MENUNGGU'`);
}

async function terapkanLepasTahanTx(
  tx: Tx,
  m: Parameters<RepoLepasTahan["terapkan"]>[0],
): Promise<HasilLepasTahan> {
  const g = await barisGrup(tx, m.grupId, true);
  if (!g) return { jenis: "DILEWATI" };
  const pr = await tx.execute<{ status: string; admin_id: string; alasan: string }>(sql`
    SELECT status, admin_id, alasan FROM permintaan_lepas_tahan
     WHERE id = ${m.permintaanId} AND grup_id = ${m.grupId} FOR UPDATE`);
  const p = pr.rows[0];
  if (p?.status !== "MENUNGGU") return { jenis: "DILEWATI" };
  const tidakLolos = async (hasil: string): Promise<HasilLepasTahan> => {
    await selesaikanPermintaan(tx, m.permintaanId, "TIDAK_LOLOS", hasil);
    await audit(
      tx,
      "GRUP_LEPAS_TAHAN_TIDAK_LOLOS",
      g.id,
      { permintaanId: m.permintaanId, adminId: p.admin_id, hasil },
      "ADMIN",
    );
    return { jenis: "TIDAK_LOLOS", hasil };
  };
  if (g.status !== "DITAHAN") return tidakLolos("GRUP_BUKAN_DITAHAN");
  const slot = await kunciTransaksiGrup(tx, g, { kunciModal: m.eksternal !== undefined });
  if (!slot) return tidakLolos("DATA_TIDAK_KONSISTEN");
  const batas = await batasTahan(tx, slot);
  // F-13: setelah batas tahan grup tidak boleh dikunci harganya (J-10 akan membatalkan + refund).
  if (batas === null || m.sekarang.getTime() >= batas.getTime()) {
    return tidakLolos("BATAS_TAHAN_LEWAT");
  }
  const d = await bacaData(tx, g);
  const k = evaluasiLepasTahan(d, m.eksternal);
  // T-054: modal berubah antara port harga dan kunci ini → ambil ulang data luar (bukan TIDAK_LOLOS).
  if (modalCutoffBasi(k, d, m.eksternal, slot.modalEfektif)) return { jenis: "BUTUH_EKSTERNAL" };
  switch (k.jenis) {
    case "BUTUH_EKSTERNAL":
      return { jenis: "BUTUH_EKSTERNAL" };
    case "KUNCI_HARGA": {
      const h = await terapkanKunciHarga(tx, g, d, k.hasil, slot, m.sekarang, ["DITAHAN"]);
      await selesaikanPermintaan(tx, m.permintaanId, "SELESAI", "HARGA_TERKUNCI");
      await tutupTinjauanGrup(tx, g.id, p.admin_id, `Lepas tahanan (G7): ${p.alasan}`);
      await audit(
        tx,
        "GRUP_LEPAS_TAHAN",
        g.id,
        { permintaanId: m.permintaanId, adminId: p.admin_id, alasanDitahan: g.alasan_status },
        "ADMIN",
      );
      return { jenis: "HARGA_TERKUNCI", selisihRp: h.selisihRp, refundRp: h.refundRp };
    }
    case "DITAHAN":
      // Pagar masih gagal (mis. modal belum dikoreksi): tetap DITAHAN dengan alasan TERKINI.
      await tx.execute(sql`
        UPDATE grup SET alasan_status = ${k.alasan} WHERE id = ${g.id} AND status = 'DITAHAN'`);
      return tidakLolos(k.alasan);
    default:
      // BATAL_KURANG_AKUN_LUNAS dsb.: G7 hanya mengunci harga; pembatalan = tindakan G8 terpisah.
      return tidakLolos(k.jenis);
  }
}

export function buatRepoLepasTahan(db: Db): RepoLepasTahan {
  return {
    async permintaanSiap(sekarang, batas) {
      const r = await db.execute<{
        id: string;
        grup_id: string;
        gudang_id: string;
        cut_off_pada: Date | string;
        percobaan: number;
      }>(sql`
        SELECT p.id, p.grup_id, g.gudang_id, s.cut_off_pada, p.percobaan
          FROM permintaan_lepas_tahan p
          JOIN grup g ON g.id = p.grup_id
          JOIN slot_kirim s ON s.id = g.slot_kirim_id
         WHERE p.status = 'MENUNGGU' AND p.proses_setelah <= ${sekarang}
         ORDER BY p.proses_setelah, p.id LIMIT ${batas}`);
      return r.rows.map((x) => ({
        id: x.id,
        grupId: x.grup_id,
        gudangId: x.gudang_id,
        cutOffPada: x.cut_off_pada instanceof Date ? x.cut_off_pada : new Date(x.cut_off_pada),
        percobaan: x.percobaan,
      }));
    },

    evaluasi: (grupId) =>
      db.transaction(
        async (tx) => {
          const g = await barisGrup(tx, grupId, false);
          if (!g) return { jenis: "DILEWATI", status: "TIDAK_ADA" } as const;
          return evaluasiLepasTahan(await bacaData(tx, g));
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),

    terapkan: async (m) => {
      try {
        return await db.transaction((tx) => terapkanLepasTahanTx(tx, m));
      } catch (e) {
        if (!galatNominal(e)) throw e;
        // Angka di luar batas aman = permanen: permintaan ditutup, grup tetap DITAHAN.
        await db.transaction(async (tx) => {
          const g = await barisGrup(tx, m.grupId, true);
          if (g)
            await selesaikanPermintaan(tx, m.permintaanId, "TIDAK_LOLOS", "DATA_TIDAK_KONSISTEN");
        });
        return { jenis: "TIDAK_LOLOS", hasil: "DATA_TIDAK_KONSISTEN" };
      }
    },

    tunda: (m) =>
      db.transaction(async (tx) => {
        const r = await tx.execute<{ percobaan: number }>(sql`
          UPDATE permintaan_lepas_tahan
             SET percobaan = percobaan + 1,
                 proses_setelah = ${new Date(m.sekarang.getTime() + m.jedaMs)}
           WHERE id = ${m.permintaanId} AND status = 'MENUNGGU'
           RETURNING percobaan`);
        const n = r.rows[0]?.percobaan;
        if (n === undefined || n < m.batas) return { gagal: false };
        await selesaikanPermintaan(tx, m.permintaanId, "GAGAL", m.hasil);
        return { gagal: true };
      }),
  };
}

/** Tindakan admin G7/G8 untuk rute API (bentuk `AksiGrupAdmin`). */
export function buatAksiGrupAdmin(db: Db) {
  return {
    ajukanLepasTahan: (
      grupId: string,
      versiSebelum: string,
      log: KonteksLog & { readonly alasan: string },
    ) => ajukanLepasTahan(db, grupId, versiSebelum, log),
    batalkanGrup: (
      grupId: string,
      versiSebelum: string,
      log: KonteksLog & { readonly alasan: string },
    ) => batalkanGrupDitahanAdmin(db, grupId, versiSebelum, log),
  };
}

// Dipakai tes & laporan: jenis log_audit yang ditulis modul ini.
export const JENIS_AUDIT_TAHANAN = [
  "GRUP_DITAHAN_BATAL",
  "GRUP_LEPAS_TAHAN_DIMINTA",
  "GRUP_LEPAS_TAHAN",
  "GRUP_LEPAS_TAHAN_TIDAK_LOLOS",
  "GRUP_DITAHAN_BATAS_TIDAK_KONSISTEN",
] as const;
