// T-040 pasca cut-off: G12 (picking diterima → grup DIPROSES + paket per peserta), J-08 daftar antar per slot
// (versi, tanpa PII), alert PICKING_BELUM_TERKIRIM, bacaan & tindakan panel admin "Picking & antar".
// Spesifikasi: docs/spec/T-040-picking-daftar-antar.md.
//
// Urutan kunci (ADR §3.2, T-023): `grup` FOR UPDATE lebih dulu, lalu baris milik grup (outbox, peserta,
// paket). Daftar antar memakai advisory lock per slot (tidak mengunci slot/grup) sehingga tidak antre dengan
// cut-off maupun batal slot.
//
// PII: tabel paket & daftar antar tanpa nama/HP/alamat. Kontak & alamat hanya dibaca di `unduhDaftarAntar`
// dengan `kontak: true` (rute mensyaratkan izin `pii.lihat`), dan setiap unduhan dicatat di log_admin +
// log_audit pada transaksi yang sama (O-12 DEFAULT).
import {
  grupSelesaiKirim,
  himpunanPaketSama,
  kedaluwarsaWaPaket,
  kodePaket,
  kunciWaPaket,
  namaSamaran,
  STATUS_PESERTA_PAKET,
  statusBerikutPaket,
  susunDaftarAntar,
  transisiPaket,
  waPaketKritis,
  type PaketMuatan,
  type StatusPaket,
  type UsulanDaftarAntar,
} from "@nekat/domain";
import { sql, type SQL } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { logAdmin, logAudit, outbox } from "../skema/index.js";
import { GalatRepoAdmin, type Halaman, type KonteksLog } from "./admin-katalog.js";
import type { Tx } from "./ledger-saldo.js";

const VERSI = (kolom: SQL) => sql`(extract(epoch from ${kolom}) * 1000000)::bigint::text`;
const tgl = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;
const angka = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isSafeInteger(n) ? n : 0;
};

async function audit(tx: Tx | Db, jenis: string, refJenis: string, refId: string, data: object) {
  await tx.insert(logAudit).values({ jenis, aktor: "SISTEM", refJenis, refId, data });
}

// ---------------------------------------------------------------------------------------------------
// G12: picking diterima → DIPROSES + paket (dipanggil di transaksi `tandaiTerkirim` outbox picking)
// ---------------------------------------------------------------------------------------------------

export interface HasilPickingDiterima {
  readonly grupDiproses: boolean;
  readonly paketBaru: number;
}

/**
 * Kunci grup lebih dulu (dipanggil SEBELUM baris outbox diubah, menjaga urutan kunci grup → anak).
 * Mengembalikan status grup saat dikunci (null = grup tidak ada).
 */
export async function kunciGrupPicking(tx: Tx, grupId: string): Promise<string | null> {
  const r = await tx.execute<{ status: string }>(
    sql`SELECT status FROM grup WHERE id = ${grupId} FOR UPDATE`,
  );
  return r.rows[0]?.status ?? null;
}

/**
 * G12 (group-order §3.1): grup HARGA_TERKUNCI + permintaan picking diterima InventorySource (DITERIMA atau
 * DUPLIKAT) → peserta TERKUNCI → DIPROSES, satu paket DIKEMAS per peserta itu, grup → DIPROSES. Grup sudah
 * dikunci pemanggil. Grup di status lain (mis. sudah DIPROSES karena kiriman ulang, atau picking versi baru)
 * → tidak ada perubahan selain catatan audit. Idempoten: update bersyarat + `paket_peserta_uk`.
 */
export async function terapkanPickingDiterima(
  tx: Tx,
  grupId: string,
  statusGrup: string | null,
  sekarang: Date,
): Promise<HasilPickingDiterima> {
  if (statusGrup !== "HARGA_TERKUNCI") {
    await audit(tx, "PICKING_DITERIMA_TANPA_PERUBAHAN", "grup", grupId, { statusGrup });
    return { grupDiproses: false, paketBaru: 0 };
  }
  // Berat & unit dari baris BARANG teralokasi (snapshot cut-off). Satuan berat 0 = belum diisi (CG-08).
  const peserta = await tx.execute<{
    id: string;
    cara_kirim: string | null;
    drop_point_id: string | null;
    berat: string;
    tidak_lengkap: boolean | null;
    unit: string;
  }>(sql`
    SELECT p.id, p.cara_kirim, p.drop_point_id,
           COALESCE(SUM(b.qty_teralokasi::bigint * sj.berat_gram), 0)::text AS berat,
           bool_or(sj.berat_gram = 0) AS tidak_lengkap,
           COALESCE(SUM(b.qty_teralokasi), 0)::text AS unit
      FROM peserta_grup p
      LEFT JOIN baris_invoice b ON b.peserta_id = p.id AND b.jenis = 'BARANG' AND NOT b.dibatalkan
                                AND b.qty_teralokasi > 0
      LEFT JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
     WHERE p.grup_id = ${grupId} AND p.status = 'TERKUNCI'
     GROUP BY p.id, p.cara_kirim, p.drop_point_id, p.bergabung_pada
     ORDER BY p.bergabung_pada, p.id`);
  let paketBaru = 0;
  for (const [i, p] of peserta.rows.entries()) {
    if (p.cara_kirim !== "ANTAR_RUMAH" && p.cara_kirim !== "DROP_POINT") {
      // Dijaga cut-off (DATA_TIDAK_KONSISTEN → DITAHAN); tidak mungkin sampai sini tanpa cara kirim.
      throw new Error("peserta TERKUNCI tanpa cara kirim");
    }
    const r = await tx.execute(sql`
      INSERT INTO paket (grup_id, peserta_id, slot_kirim_id, nomor, cara_kirim, drop_point_id, berat_gram,
                         berat_tidak_lengkap, jumlah_unit)
      SELECT ${grupId}, ${p.id}, g.slot_kirim_id, ${i + 1}, ${p.cara_kirim},
             ${p.cara_kirim === "DROP_POINT" ? p.drop_point_id : null}, ${p.berat}::bigint,
             ${p.tidak_lengkap === true}, ${p.unit}::int
        FROM grup g WHERE g.id = ${grupId}
      ON CONFLICT (peserta_id) DO NOTHING`);
    paketBaru += r.rowCount ?? 0;
  }
  await tx.execute(sql`
    UPDATE peserta_grup SET status = 'DIPROSES', diubah_pada = ${sekarang}
     WHERE grup_id = ${grupId} AND status = 'TERKUNCI'`);
  const g = await tx.execute(sql`
    UPDATE grup SET status = 'DIPROSES', diubah_pada = ${sekarang}
     WHERE id = ${grupId} AND status = 'HARGA_TERKUNCI'`);
  const grupDiproses = (g.rowCount ?? 0) === 1;
  await audit(tx, "GRUP_DIPROSES", "grup", grupId, {
    paket: paketBaru,
    sumber: "PICKING_DITERIMA",
  });
  return { grupDiproses, paketBaru };
}

// ---------------------------------------------------------------------------------------------------
// Worker: J-08 daftar antar & alert picking
// ---------------------------------------------------------------------------------------------------

export interface SlotCalonDaftarAntar {
  readonly slotId: string;
  readonly statusSlot: string;
  readonly mulaiSlot: Date;
  readonly menitSiapPicking: number | null;
  readonly pickingMenunggu: number;
}

export interface PickingBelumTerkirim {
  readonly grupId: string;
  readonly outboxId: string;
  readonly statusOutbox: string;
  readonly galatTerakhir: string | null;
  readonly mulaiSlot: Date;
  readonly menitSiapPicking: number | null;
}

export interface RepoPengirimanWorker {
  /** Slot DITUTUP dengan paket yang belum masuk versi daftar antar terakhir. */
  slotCalonDaftarAntar(batas: number): Promise<SlotCalonDaftarAntar[]>;
  /** Susun & simpan versi baru bila himpunan paket berubah; null = tidak ada perubahan. */
  bangunDaftarAntar(
    slotId: string,
    sekarang: Date,
  ): Promise<{ readonly versi: number; readonly paket: number } | null>;
  /** Permintaan picking grup HARGA_TERKUNCI yang belum TERKIRIM (MENUNGGU / GAGAL). */
  pickingBelumTerkirim(batas: number): Promise<PickingBelumTerkirim[]>;
}

const MULAI_SLOT = sql`((s.tanggal + s.mulai) AT TIME ZONE 'Asia/Jakarta')`;

/** Versi terakhir daftar antar slot + id paketnya. */
async function versiTerakhir(tx: Tx | Db, slotId: string) {
  const v = await tx.execute<{ id: string; versi: number }>(sql`
    SELECT id, versi FROM daftar_antar WHERE slot_kirim_id = ${slotId} ORDER BY versi DESC LIMIT 1`);
  const d = v.rows[0];
  if (!d) return null;
  const s = await tx.execute<{ paket_id: string }>(
    sql`SELECT paket_id FROM daftar_antar_stop WHERE daftar_antar_id = ${d.id}`,
  );
  return { id: d.id, versi: d.versi, paket: s.rows.map((r) => r.paket_id) };
}

export function buatRepoPengirimanWorker(db: Db): RepoPengirimanWorker {
  return {
    async slotCalonDaftarAntar(batas) {
      const r = await db.execute<{
        id: string;
        status: string;
        mulai: Date | string;
        menit: number | null;
        menunggu: number;
      }>(sql`
        SELECT s.id, s.status, ${MULAI_SLOT} AS mulai, s.menit_siap_picking AS menit,
               (SELECT count(*)::int FROM grup g
                  JOIN outbox o ON o.grup_id = g.id AND o.jenis = 'PICKING' AND o.status = 'MENUNGGU'
                 WHERE g.slot_kirim_id = s.id AND g.status = 'HARGA_TERKUNCI') AS menunggu
          FROM slot_kirim s
         WHERE s.status = 'DITUTUP'
           AND EXISTS (
             SELECT 1 FROM paket p
              WHERE p.slot_kirim_id = s.id
                AND NOT EXISTS (
                  SELECT 1 FROM daftar_antar_stop st
                    JOIN daftar_antar d ON d.id = st.daftar_antar_id
                   WHERE st.paket_id = p.id AND d.slot_kirim_id = s.id
                     AND d.versi = (SELECT max(versi) FROM daftar_antar d2 WHERE d2.slot_kirim_id = s.id)))
         ORDER BY ${MULAI_SLOT}, s.id
         LIMIT ${batas}`);
      return r.rows.map((b) => ({
        slotId: b.id,
        statusSlot: b.status,
        mulaiSlot: tgl(b.mulai) ?? new Date(0),
        menitSiapPicking: b.menit,
        pickingMenunggu: b.menunggu,
      }));
    },

    async bangunDaftarAntar(slotId, sekarang) {
      return db.transaction(async (tx) => {
        // Satu penyusun per slot (dua worker / putaran tumpang tindih → yang kedua melihat versi terbaru).
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`daftar-antar:${slotId}`}, 0))`,
        );
        const lama = await versiTerakhir(tx, slotId);
        const p = await tx.execute<{
          id: string;
          kode_link: string;
          nomor: number;
          cara_kirim: "ANTAR_RUMAH" | "DROP_POINT";
          drop_point_id: string | null;
          berat_gram: string;
          berat_tidak_lengkap: boolean;
        }>(sql`
          SELECT p.id, g.kode_link, p.nomor, p.cara_kirim, p.drop_point_id, p.berat_gram::text,
                 p.berat_tidak_lengkap
            FROM paket p JOIN grup g ON g.id = p.grup_id
           WHERE p.slot_kirim_id = ${slotId}
           ORDER BY g.kode_link, p.nomor`);
        const ids = p.rows.map((r) => r.id);
        if (ids.length === 0 || (lama && himpunanPaketSama(lama.paket, ids))) return null;
        const armada = await tx.execute<{ kode: string; kapasitas_gram: string }>(sql`
          SELECT kode, kapasitas_gram::text FROM armada
           WHERE aktif AND kapasitas_gram IS NOT NULL ORDER BY kode`);
        const muatan: PaketMuatan[] = p.rows.map((r) => ({
          paketId: r.id,
          kode: kodePaket(r.kode_link, r.nomor),
          caraKirim: r.cara_kirim,
          dropPointId: r.drop_point_id,
          beratGram: angka(r.berat_gram),
          beratTidakLengkap: r.berat_tidak_lengkap,
        }));
        const u = susunDaftarAntar(
          muatan,
          armada.rows.map((a) => ({ kode: a.kode, kapasitasGram: angka(a.kapasitas_gram) })),
        );
        const versi = (lama?.versi ?? 0) + 1;
        const [d] = (
          await tx.execute<{ id: string }>(sql`
          INSERT INTO daftar_antar (slot_kirim_id, versi, sumber, ringkasan, dibuat_pada)
          VALUES (${slotId}, ${versi}, 'SISTEM', ${JSON.stringify(ringkasan(u))}::jsonb, ${sekarang})
          RETURNING id`)
        ).rows;
        if (!d) throw new Error("daftar_antar tidak tersimpan");
        for (const un of u.unit) {
          for (const s of un.stop) {
            await tx.execute(sql`
              INSERT INTO daftar_antar_stop (daftar_antar_id, paket_id, unit_ke, armada_kode, urutan)
              VALUES (${d.id}, ${s.paketId}, ${un.unitKe}, ${un.armadaKode}, ${s.urutan})`);
          }
        }
        for (const [i, t] of u.tanpaArmada.entries()) {
          await tx.execute(sql`
            INSERT INTO daftar_antar_stop (daftar_antar_id, paket_id, urutan, alasan_tanpa_armada)
            VALUES (${d.id}, ${t.paketId}, ${i + 1}, ${t.alasan})`);
        }
        await audit(tx, "DAFTAR_ANTAR_DIBUAT", "slot", slotId, {
          versi,
          paket: ids.length,
          unit: u.unit.length,
          tanpaArmada: u.tanpaArmada.length,
        });
        return { versi, paket: ids.length };
      });
    },

    async pickingBelumTerkirim(batas) {
      const r = await db.execute<{
        grup_id: string;
        id: string;
        status: string;
        galat_terakhir: string | null;
        mulai: Date | string;
        menit: number | null;
      }>(sql`
        SELECT o.grup_id, o.id, o.status, o.galat_terakhir, ${MULAI_SLOT} AS mulai,
               s.menit_siap_picking AS menit
          FROM outbox o
          JOIN grup g ON g.id = o.grup_id
          JOIN slot_kirim s ON s.id = g.slot_kirim_id
         WHERE o.jenis = 'PICKING' AND o.status IN ('MENUNGGU', 'GAGAL') AND g.status = 'HARGA_TERKUNCI'
         ORDER BY ${MULAI_SLOT}, o.id
         LIMIT ${batas}`);
      return r.rows.map((b) => ({
        grupId: b.grup_id,
        outboxId: b.id,
        statusOutbox: b.status,
        galatTerakhir: b.galat_terakhir,
        mulaiSlot: tgl(b.mulai) ?? new Date(0),
        menitSiapPicking: b.menit,
      }));
    },
  };
}

/** Ringkasan versi (tanpa PII) untuk kolom `daftar_antar.ringkasan`. */
function ringkasan(u: UsulanDaftarAntar) {
  return {
    totalBeratGram: u.totalBeratGram,
    jumlahStopAntar: u.jumlahStopAntar,
    jumlahPaketDropPoint: u.jumlahPaketDropPoint,
    jumlahDropPoint: u.jumlahDropPoint,
    beratTidakLengkap: u.beratTidakLengkap,
    unit: u.unit.map((x) => ({
      unitKe: x.unitKe,
      armadaKode: x.armadaKode,
      kapasitasGram: x.kapasitasGram,
      muatanGram: x.muatanGram,
      stop: x.stop.length,
    })),
    tanpaArmada: u.tanpaArmada.length,
  };
}

// ---------------------------------------------------------------------------------------------------
// Panel admin
// ---------------------------------------------------------------------------------------------------

export interface FilterSlotPengiriman {
  readonly zonaId?: string;
  readonly dariTanggal?: string;
}

export interface SlotPengirimanAdmin {
  readonly id: string;
  readonly tanggal: string;
  readonly mulai: string;
  readonly selesai: string;
  readonly status: string;
  readonly zona: { readonly id: string; readonly nama: string };
  readonly menitSiapPicking: number | null;
  readonly grupPerStatus: Readonly<Record<string, number>>;
  readonly pickingPerStatus: Readonly<Record<string, number>>;
  readonly paketPerStatus: Readonly<Record<string, number>>;
  readonly versiDaftarAntar: number | null;
}

export interface PickingGrupAdmin {
  readonly grupId: string;
  readonly kodeGrup: string;
  readonly statusGrup: string;
  readonly kunci: string;
  readonly status: string;
  readonly percobaan: number;
  readonly galatTerakhir: string | null;
  readonly terkirimPada: Date | null;
  readonly kirimSetelah: Date;
  /** AG-05: grup dipindah slot (F-21) setelah permintaan dibuat → jadwal di permintaan berbeda. */
  readonly jadwalBeda: boolean;
}

export interface BarisPickingAdmin {
  readonly skuId: string;
  readonly kodeSku: string;
  readonly nama: string;
  readonly satuanDasar: string;
  readonly qty: number;
  /** Rincian per paket (kode paket bila paket sudah dibuat; selain itu kode grup + urutan anggota). */
  readonly rincian: readonly {
    readonly kode: string;
    readonly qty: number;
    readonly caraKirim: string;
    readonly dropPoint: string | null;
  }[];
}

export interface PaketAdmin {
  readonly id: string;
  readonly kode: string;
  readonly grupId: string;
  readonly kodeGrup: string;
  readonly caraKirim: string;
  readonly dropPoint: string | null;
  readonly status: string;
  readonly antarGagal: boolean;
  readonly beratGram: number;
  readonly beratTidakLengkap: boolean;
  readonly jumlahUnit: number;
  readonly versi: string;
  readonly statusBerikut: readonly StatusPaket[];
}

export interface StopAdmin {
  readonly paketId: string;
  readonly kode: string;
  readonly urutan: number;
  readonly caraKirim: string;
  readonly dropPoint: string | null;
  readonly beratGram: number;
  readonly status: string;
}

export interface DaftarAntarAdmin {
  readonly versi: number;
  readonly sumber: string;
  readonly dibuatPada: Date;
  readonly ringkasan: unknown;
  readonly unit: readonly {
    readonly unitKe: number;
    readonly armadaKode: string;
    readonly muatanGram: number;
    readonly stop: readonly StopAdmin[];
  }[];
  readonly tanpaArmada: readonly (StopAdmin & { readonly alasan: string })[];
}

export interface DetailPengirimanSlot {
  readonly slot: SlotPengirimanAdmin;
  readonly picking: readonly PickingGrupAdmin[];
  readonly daftarPicking: readonly BarisPickingAdmin[];
  readonly paket: readonly PaketAdmin[];
  readonly daftarAntar: DaftarAntarAdmin | null;
}

/** Baris unduhan daftar antar. Kolom kontak hanya terisi bila `kontak: true` dan paket antar rumah. */
export interface BarisUnduhAntar {
  readonly unitKe: number | null;
  readonly armadaKode: string | null;
  readonly urutan: number;
  readonly kodePaket: string;
  readonly caraKirim: string;
  readonly dropPoint: string | null;
  readonly status: string;
  readonly beratGram: number;
  readonly jumlahUnit: number;
  /** kontak=false → null; drop point / antar gagal → nama samaran; antar rumah → nama panggilan. */
  readonly penerima: string | null;
  readonly hp: string | null;
  readonly alamat: string | null;
  readonly patokan: string | null;
  readonly catatanKurir: string | null;
}

export interface HasilUbahStatusPaket {
  readonly status: StatusPaket;
  readonly grupSelesai: boolean;
}

export interface RepoAdminPengiriman {
  daftarSlot(
    f: FilterSlotPengiriman,
    halaman: number,
    perHalaman: number,
  ): Promise<Halaman<SlotPengirimanAdmin>>;
  detailSlot(slotId: string): Promise<DetailPengirimanSlot | null>;
  /** Daftar picking (tanpa PII) untuk unduh/cetak; dicatat log_admin. */
  unduhPicking(slotId: string, log: KonteksLog): Promise<BarisPickingAdmin[]>;
  /** Daftar antar versi terakhir untuk unduh/cetak; dicatat log_admin + log_audit. */
  unduhDaftarAntar(
    slotId: string,
    o: { readonly kontak: boolean; readonly format: string },
    log: KonteksLog,
  ): Promise<{ readonly versi: number; readonly baris: BarisUnduhAntar[] }>;
  ubahStatusPaket(m: {
    readonly slotId: string;
    readonly paketId: string;
    readonly ke: string;
    readonly versiSebelum: string;
    readonly log: KonteksLog & { readonly alasan: string };
    readonly sekarang?: Date;
    /**
     * Pemeriksa TOTP ulang untuk transisi `butuhTotp` (TIDAK_DIAMBIL). Dipanggil SETELAH transisi terbukti
     * sah (rute sudah memverifikasi lebih awal; repo menolak bila transisi butuh TOTP tetapi `totpLolos` tidak
     * true — lapis kedua agar pemanggil lain tidak bisa melewatinya).
     */
    readonly totpLolos?: boolean;
  }): Promise<HasilUbahStatusPaket>;
}

const STATUS_GRUP_PENGIRIMAN = sql`('HARGA_TERKUNCI', 'DIPROSES', 'SELESAI')`;

function hitungan(v: unknown): Record<string, number> {
  if (v === null || typeof v !== "object") return {};
  return Object.fromEntries(
    Object.entries(v as Record<string, unknown>).map(([k, n]) => [k, angka(n)]),
  );
}

const SLOT_SELECT = sql`
  s.id, s.tanggal::text AS tanggal, to_char(s.mulai, 'HH24:MI') AS mulai,
  to_char(s.selesai, 'HH24:MI') AS selesai, s.status, s.zona_id, z.nama_kelurahan AS zona_nama,
  s.menit_siap_picking,
  (SELECT jsonb_object_agg(x.status, x.n) FROM (
     SELECT g.status, count(*)::int AS n FROM grup g
      WHERE g.slot_kirim_id = s.id AND g.status IN ${STATUS_GRUP_PENGIRIMAN} GROUP BY g.status) x) AS grup,
  (SELECT jsonb_object_agg(x.status, x.n) FROM (
     SELECT o.status, count(*)::int AS n FROM outbox o JOIN grup g ON g.id = o.grup_id
      WHERE g.slot_kirim_id = s.id AND o.jenis = 'PICKING' GROUP BY o.status) x) AS picking,
  (SELECT jsonb_object_agg(x.status, x.n) FROM (
     SELECT p.status, count(*)::int AS n FROM paket p WHERE p.slot_kirim_id = s.id GROUP BY p.status) x) AS paket,
  (SELECT max(versi) FROM daftar_antar d WHERE d.slot_kirim_id = s.id) AS versi_antar`;

function slotDari(r: Record<string, unknown>): SlotPengirimanAdmin {
  return {
    id: String(r["id"]),
    tanggal: String(r["tanggal"]),
    mulai: String(r["mulai"]),
    selesai: String(r["selesai"]),
    status: String(r["status"]),
    zona: { id: String(r["zona_id"]), nama: String(r["zona_nama"]) },
    menitSiapPicking: (r["menit_siap_picking"] as number | null) ?? null,
    grupPerStatus: hitungan(r["grup"]),
    pickingPerStatus: hitungan(r["picking"]),
    paketPerStatus: hitungan(r["paket"]),
    versiDaftarAntar: r["versi_antar"] === null ? null : angka(r["versi_antar"]),
  };
}

async function bacaSlot(db: Db | Tx, slotId: string): Promise<SlotPengirimanAdmin | null> {
  const r = await db.execute(sql`
    SELECT ${SLOT_SELECT} FROM slot_kirim s JOIN zona z ON z.id = s.zona_id WHERE s.id = ${slotId}`);
  const b = r.rows[0];
  return b ? slotDari(b) : null;
}

/** Daftar picking per SKU dari payload outbox PICKING grup di slot ini (TANPA PII, T-009 §2). */
async function bacaDaftarPicking(db: Db | Tx, slotId: string): Promise<BarisPickingAdmin[]> {
  const r = await db.execute<{
    sku_id: string;
    kode_sku: string | null;
    nama: string | null;
    satuan_dasar: string | null;
    qty: string;
    kode: string;
    cara_kirim: string;
    drop_point: string | null;
  }>(sql`
    WITH baris AS (
      SELECT g.kode_link, (e->>'anggotaId')::uuid AS peserta_id, (e->>'skuId')::uuid AS sku_id,
             (e->>'qty')::bigint AS qty, e->>'caraKirim' AS cara_kirim, (e->>'dropPointId')::uuid AS dp_id
        FROM outbox o
        JOIN grup g ON g.id = o.grup_id
        CROSS JOIN LATERAL jsonb_array_elements(o.payload->'baris') e
       WHERE o.jenis = 'PICKING' AND o.status <> 'KEDALUWARSA' AND g.slot_kirim_id = ${slotId}
         AND g.status IN ${STATUS_GRUP_PENGIRIMAN}
    )
    SELECT b.sku_id, k.kode_sku, pr.nama, k.satuan_dasar, b.qty::text,
           -- Paket belum dibuat (picking belum diterima) → kode grup saja.
           COALESCE(b.kode_link || '-' || pk.nomor::text, b.kode_link) AS kode,
           b.cara_kirim, dp.nama AS drop_point
      FROM baris b
      LEFT JOIN sku k ON k.id = b.sku_id
      LEFT JOIN produk pr ON pr.id = k.produk_id
      LEFT JOIN paket pk ON pk.peserta_id = b.peserta_id
      LEFT JOIN drop_point dp ON dp.id = b.dp_id
     ORDER BY pr.nama NULLS LAST, k.kode_sku NULLS LAST, b.sku_id, kode`);
  const per = new Map<
    string,
    BarisPickingAdmin & { rincian: BarisPickingAdmin["rincian"][number][] }
  >();
  for (const b of r.rows) {
    const q = angka(b.qty);
    const ada = per.get(b.sku_id);
    const rinci = { kode: b.kode, qty: q, caraKirim: b.cara_kirim, dropPoint: b.drop_point };
    if (ada) {
      per.set(b.sku_id, { ...ada, qty: ada.qty + q, rincian: [...ada.rincian, rinci] });
    } else {
      per.set(b.sku_id, {
        skuId: b.sku_id,
        kodeSku: b.kode_sku ?? "?",
        nama: b.nama ?? "SKU tidak dikenal",
        satuanDasar: b.satuan_dasar ?? "?",
        qty: q,
        rincian: [rinci],
      });
    }
  }
  return [...per.values()];
}

async function bacaDaftarAntar(db: Db | Tx, slotId: string): Promise<DaftarAntarAdmin | null> {
  const v = await db.execute<{
    id: string;
    versi: number;
    sumber: string;
    dibuat_pada: Date | string;
    ringkasan: unknown;
  }>(sql`
    SELECT id, versi, sumber, dibuat_pada, ringkasan FROM daftar_antar
     WHERE slot_kirim_id = ${slotId} ORDER BY versi DESC LIMIT 1`);
  const d = v.rows[0];
  if (!d) return null;
  const s = await db.execute<{
    paket_id: string;
    unit_ke: number | null;
    armada_kode: string | null;
    urutan: number;
    alasan_tanpa_armada: string | null;
    kode_link: string;
    nomor: number;
    cara_kirim: string;
    drop_point: string | null;
    berat_gram: string;
    status: string;
  }>(sql`
    SELECT st.paket_id, st.unit_ke, st.armada_kode, st.urutan, st.alasan_tanpa_armada, g.kode_link, p.nomor,
           p.cara_kirim, dp.nama AS drop_point, p.berat_gram::text, p.status
      FROM daftar_antar_stop st
      JOIN paket p ON p.id = st.paket_id
      JOIN grup g ON g.id = p.grup_id
      LEFT JOIN drop_point dp ON dp.id = p.drop_point_id
     WHERE st.daftar_antar_id = ${d.id}
     ORDER BY st.unit_ke NULLS LAST, st.urutan`);
  const unit = new Map<number, DaftarAntarAdmin["unit"][number] & { stop: StopAdmin[] }>();
  const tanpaArmada: (StopAdmin & { alasan: string })[] = [];
  for (const b of s.rows) {
    const stop: StopAdmin = {
      paketId: b.paket_id,
      kode: kodePaket(b.kode_link, b.nomor),
      urutan: b.urutan,
      caraKirim: b.cara_kirim,
      dropPoint: b.drop_point,
      beratGram: angka(b.berat_gram),
      status: b.status,
    };
    if (b.unit_ke === null) {
      tanpaArmada.push({ ...stop, alasan: b.alasan_tanpa_armada ?? "" });
      continue;
    }
    const u = unit.get(b.unit_ke) ?? {
      unitKe: b.unit_ke,
      armadaKode: b.armada_kode ?? "",
      muatanGram: 0,
      stop: [],
    };
    unit.set(b.unit_ke, {
      ...u,
      muatanGram: u.muatanGram + stop.beratGram,
      stop: [...u.stop, stop],
    });
  }
  return {
    versi: d.versi,
    sumber: d.sumber,
    dibuatPada: tgl(d.dibuat_pada) ?? new Date(0),
    ringkasan: d.ringkasan,
    unit: [...unit.values()],
    tanpaArmada,
  };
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

/** Teks aman dari jsonb alamat_snapshot (string atau null). */
const teks = (o: unknown, k: string): string | null => {
  if (o === null || typeof o !== "object") return null;
  const v = (o as Record<string, unknown>)[k];
  return typeof v === "string" && v.trim() !== "" ? v : null;
};

const PESAN_TRANSISI: Record<string, string> = {
  STATUS_SAMA: "Status paket sudah seperti itu.",
  TRANSISI_TIDAK_DIIZINKAN:
    "Perubahan status ini tidak diizinkan. Status kirim hanya maju sesuai cara kirim paket.",
  STATUS_TIDAK_DIKENAL: "Status tidak dikenal.",
};

export function buatRepoAdminPengiriman(db: Db): RepoAdminPengiriman {
  return {
    async daftarSlot(f, halaman, perHalaman) {
      const syarat: SQL[] = [
        sql`EXISTS (SELECT 1 FROM grup g WHERE g.slot_kirim_id = s.id AND g.status IN ${STATUS_GRUP_PENGIRIMAN})`,
      ];
      if (f.zonaId) syarat.push(sql`s.zona_id = ${f.zonaId}`);
      if (f.dariTanggal) syarat.push(sql`s.tanggal >= ${f.dariTanggal}::date`);
      const where = sql.join(syarat, sql` AND `);
      const total = await db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM slot_kirim s WHERE ${where}`,
      );
      const r = await db.execute(sql`
        SELECT ${SLOT_SELECT} FROM slot_kirim s JOIN zona z ON z.id = s.zona_id
         WHERE ${where}
         ORDER BY s.tanggal DESC, s.mulai DESC, s.id
         LIMIT ${perHalaman} OFFSET ${(halaman - 1) * perHalaman}`);
      return { total: total.rows[0]?.n ?? 0, isi: r.rows.map(slotDari) };
    },

    async detailSlot(slotId) {
      const slot = await bacaSlot(db, slotId);
      if (!slot) return null;
      const pk = await db.execute<{
        grup_id: string;
        kode_link: string;
        status_grup: string;
        kunci: string;
        status: string;
        percobaan: number;
        galat_terakhir: string | null;
        terkirim_pada: Date | string | null;
        kirim_setelah: Date | string;
        jadwal_beda: boolean;
      }>(sql`
        SELECT g.id AS grup_id, g.kode_link, g.status AS status_grup, o.kunci_idempotensi AS kunci, o.status,
               o.percobaan, o.galat_terakhir, o.terkirim_pada, o.kirim_setelah,
               (o.payload->'slotKirim'->>'tanggal' IS DISTINCT FROM s.tanggal::text
                OR o.payload->'slotKirim'->>'mulai' IS DISTINCT FROM to_char(s.mulai, 'HH24:MI'))
                 AS jadwal_beda
          FROM outbox o
          JOIN grup g ON g.id = o.grup_id
          JOIN slot_kirim s ON s.id = g.slot_kirim_id
         WHERE o.jenis = 'PICKING' AND g.slot_kirim_id = ${slotId}
         ORDER BY g.kode_link, o.kunci_idempotensi`);
      const paket = await db.execute<{
        id: string;
        kode_link: string;
        grup_id: string;
        nomor: number;
        cara_kirim: string;
        drop_point: string | null;
        status: string;
        antar_gagal: boolean;
        berat_gram: string;
        berat_tidak_lengkap: boolean;
        jumlah_unit: number;
        versi: string;
      }>(sql`
        SELECT p.id, g.kode_link, p.grup_id, p.nomor, p.cara_kirim, dp.nama AS drop_point, p.status,
               p.antar_gagal, p.berat_gram::text, p.berat_tidak_lengkap, p.jumlah_unit,
               ${VERSI(sql`p.diubah_pada`)} AS versi
          FROM paket p JOIN grup g ON g.id = p.grup_id
          LEFT JOIN drop_point dp ON dp.id = p.drop_point_id
         WHERE p.slot_kirim_id = ${slotId}
         ORDER BY g.kode_link, p.nomor`);
      return {
        slot,
        picking: pk.rows.map((b) => ({
          grupId: b.grup_id,
          kodeGrup: b.kode_link,
          statusGrup: b.status_grup,
          kunci: b.kunci,
          status: b.status,
          percobaan: b.percobaan,
          galatTerakhir: b.galat_terakhir,
          terkirimPada: tgl(b.terkirim_pada),
          kirimSetelah: tgl(b.kirim_setelah) ?? new Date(0),
          jadwalBeda: b.jadwal_beda,
        })),
        daftarPicking: await bacaDaftarPicking(db, slotId),
        paket: paket.rows.map((b) => ({
          id: b.id,
          kode: kodePaket(b.kode_link, b.nomor),
          grupId: b.grup_id,
          kodeGrup: b.kode_link,
          caraKirim: b.cara_kirim,
          dropPoint: b.drop_point,
          status: b.status,
          antarGagal: b.antar_gagal,
          beratGram: angka(b.berat_gram),
          beratTidakLengkap: b.berat_tidak_lengkap,
          jumlahUnit: b.jumlah_unit,
          versi: b.versi,
          statusBerikut: statusBerikutPaket(b.cara_kirim, b.status),
        })),
        daftarAntar: await bacaDaftarAntar(db, slotId),
      };
    },

    async unduhPicking(slotId, log) {
      return db.transaction(async (tx) => {
        if (!(await bacaSlot(tx, slotId))) {
          throw new GalatRepoAdmin("TIDAK_ADA", "Slot tidak ditemukan.");
        }
        const daftar = await bacaDaftarPicking(tx, slotId);
        await catatAdmin(tx, log, "daftar_picking", slotId, null, {
          sku: daftar.length,
          baris: daftar.reduce((n, d) => n + d.rincian.length, 0),
        });
        return daftar;
      });
    },

    async unduhDaftarAntar(slotId, o, log) {
      return db.transaction(async (tx) => {
        if (!(await bacaSlot(tx, slotId))) {
          throw new GalatRepoAdmin("TIDAK_ADA", "Slot tidak ditemukan.");
        }
        const v = await tx.execute<{ id: string; versi: number }>(sql`
          SELECT id, versi FROM daftar_antar WHERE slot_kirim_id = ${slotId} ORDER BY versi DESC LIMIT 1`);
        const d = v.rows[0];
        if (!d) throw new GalatRepoAdmin("TIDAK_ADA", "Daftar antar slot ini belum dibuat.");
        // Kolom kontak hanya DIBACA bila kontak=true (bukan dibaca lalu dibuang).
        const kontak = o.kontak
          ? sql`a.nama_panggilan, a.nomor_hp_e164, pg.alamat_snapshot`
          : sql`NULL::text AS nama_panggilan, NULL::text AS nomor_hp_e164, NULL::jsonb AS alamat_snapshot`;
        const r = await tx.execute<{
          unit_ke: number | null;
          armada_kode: string | null;
          urutan: number;
          kode_link: string;
          nomor: number;
          cara_kirim: string;
          antar_gagal: boolean;
          drop_point: string | null;
          status: string;
          berat_gram: string;
          jumlah_unit: number;
          nama_panggilan: string | null;
          nomor_hp_e164: string | null;
          alamat_snapshot: unknown;
        }>(sql`
          SELECT st.unit_ke, st.armada_kode, st.urutan, g.kode_link, p.nomor, p.cara_kirim, p.antar_gagal,
                 dp.nama AS drop_point, p.status, p.berat_gram::text, p.jumlah_unit, ${kontak}
            FROM daftar_antar_stop st
            JOIN paket p ON p.id = st.paket_id
            JOIN grup g ON g.id = p.grup_id
            JOIN peserta_grup pg ON pg.id = p.peserta_id
            JOIN akun a ON a.id = pg.akun_id
            LEFT JOIN drop_point dp ON dp.id = p.drop_point_id
           WHERE st.daftar_antar_id = ${d.id}
           ORDER BY st.unit_ke NULLS LAST, st.urutan`);
        const baris: BarisUnduhAntar[] = r.rows.map((b) => {
          // Antar rumah (belum gagal) butuh kontak & alamat lengkap untuk kurir; serah di drop point cukup
          // nama samaran (ongkir-slot §8, "tanpa PII berlebih").
          const keRumah = b.cara_kirim === "ANTAR_RUMAH" && !b.antar_gagal;
          const alamat = keRumah ? b.alamat_snapshot : null;
          return {
            unitKe: b.unit_ke,
            armadaKode: b.armada_kode,
            urutan: b.urutan,
            kodePaket: kodePaket(b.kode_link, b.nomor),
            caraKirim: b.cara_kirim,
            dropPoint: b.drop_point,
            status: b.status,
            beratGram: angka(b.berat_gram),
            jumlahUnit: b.jumlah_unit,
            penerima: !o.kontak
              ? null
              : keRumah
                ? (b.nama_panggilan ?? null)
                : namaSamaran(b.nama_panggilan),
            hp: o.kontak && keRumah ? b.nomor_hp_e164 : null,
            alamat: teks(alamat, "alamatTeks"),
            patokan: teks(alamat, "patokan"),
            catatanKurir: teks(alamat, "catatanKurir"),
          };
        });
        // Setiap unduhan tercatat (O-12): siapa, kapan, versi, dengan/tanpa kontak, jumlah baris.
        const catatan = { versi: d.versi, kontak: o.kontak, format: o.format, baris: baris.length };
        await catatAdmin(tx, log, "daftar_antar", slotId, null, catatan);
        await tx.insert(logAudit).values({
          jenis: "DAFTAR_ANTAR_DIUNDUH",
          aktor: "ADMIN",
          refJenis: "slot",
          refId: slotId,
          data: { ...catatan, adminId: log.adminId },
        });
        return { versi: d.versi, baris };
      });
    },

    async ubahStatusPaket(m) {
      const sekarang = m.sekarang ?? new Date();
      return db.transaction(async (tx) => {
        // IDOR: paket wajib milik slot di URL; selain itu "tidak ditemukan" (tanpa membocorkan keberadaan).
        const awal = await tx.execute<{ grup_id: string; slot_kirim_id: string }>(
          sql`SELECT grup_id, slot_kirim_id FROM paket WHERE id = ${m.paketId}`,
        );
        const a = awal.rows[0];
        if (a?.slot_kirim_id !== m.slotId) {
          throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
        }
        // Urutan kunci: grup → paket → peserta.
        const g = await tx.execute<{
          status: string;
          zona_id: string;
          dp_zona: string | null;
          akhir_slot: Date | string;
        }>(sql`
          SELECT g.status, g.zona_id, z.drop_point_pusat_id AS dp_zona,
                 ((s.tanggal + s.selesai) AT TIME ZONE 'Asia/Jakarta') AS akhir_slot
            FROM grup g JOIN zona z ON z.id = g.zona_id JOIN slot_kirim s ON s.id = g.slot_kirim_id
           WHERE g.id = ${a.grup_id} FOR UPDATE OF g`);
        const grup = g.rows[0];
        if (!grup) throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
        const p = await tx.execute<{
          peserta_id: string;
          akun_id: string;
          cara_kirim: string;
          status: string;
          drop_point_id: string | null;
          versi: string;
        }>(sql`
          SELECT p.peserta_id, pg.akun_id, p.cara_kirim, p.status, p.drop_point_id,
                 ${VERSI(sql`p.diubah_pada`)} AS versi
            FROM paket p JOIN peserta_grup pg ON pg.id = p.peserta_id
           WHERE p.id = ${m.paketId} FOR UPDATE OF p`);
        const pk = p.rows[0];
        if (!pk) throw new GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.");
        if (pk.versi !== m.versiSebelum) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Status paket sudah berubah. Muat ulang lalu coba lagi.",
          );
        }
        if (grup.status !== "DIPROSES") {
          throw new GalatRepoAdmin("DITOLAK", "Grup paket ini tidak sedang diproses kirim.");
        }
        const t = transisiPaket(pk.cara_kirim, pk.status, m.ke);
        if (!t.ok) throw new GalatRepoAdmin("DITOLAK", PESAN_TRANSISI[t.kode] ?? t.kode);
        const tr = t.transisi;
        if (tr.butuhTotp && m.totpLolos !== true) {
          throw new GalatRepoAdmin("DITOLAK", "Tandai tidak diambil butuh kode authenticator.");
        }
        // O-11 DEFAULT: antar gagal → paket ke drop point pusat zona.
        const dpTujuan = tr.antarGagal ? grup.dp_zona : pk.drop_point_id;
        if (tr.antarGagal && dpTujuan === null) {
          throw new GalatRepoAdmin(
            "DITOLAK",
            "Zona grup belum punya drop point untuk antar gagal.",
          );
        }
        const kolomWaktu =
          tr.ke === "DIKIRIM"
            ? sql`dikirim_pada = ${sekarang}`
            : tr.ke === "SIAP_DIAMBIL"
              ? sql`siap_diambil_pada = ${sekarang}`
              : tr.ke === "TIDAK_DIAMBIL"
                ? sql`tidak_diambil_pada = ${sekarang}`
                : sql`diterima_pada = ${sekarang}`;
        await tx.execute(sql`
          UPDATE paket SET status = ${tr.ke}, ${kolomWaktu},
                 antar_gagal = ${tr.antarGagal ? sql`true` : sql`antar_gagal`},
                 drop_point_id = ${dpTujuan}
           WHERE id = ${m.paketId} AND status = ${tr.dari}`);
        const ps = await tx.execute(sql`
          UPDATE peserta_grup SET status = ${tr.pesertaKe}, diubah_pada = ${sekarang}
           WHERE id = ${pk.peserta_id} AND status = ${tr.pesertaDari}`);
        if ((ps.rowCount ?? 0) !== 1) {
          throw new GalatRepoAdmin(
            "KONFLIK",
            "Status peserta tidak sesuai paket. Muat ulang lalu coba lagi.",
          );
        }
        // WA-12/13/13c/14 lewat outbox (katalog T-035), satu per paket per status. TIDAK_DIAMBIL: tanpa WA
        // (belum ada template, PK-13).
        const akhirSlot = tgl(grup.akhir_slot) ?? sekarang;
        const template = tr.template;
        if (template !== null) {
          await tx
            .insert(outbox)
            .values({
              grupId: a.grup_id,
              jenis: "WA",
              kunciIdempotensi: kunciWaPaket(template, m.paketId, pk.akun_id),
              payload: {
                template,
                versi: 1,
                peristiwa: "STATUS_KIRIM",
                kritis: waPaketKritis(template),
                akunId: pk.akun_id,
                ref: { jenis: "paket", id: m.paketId },
                parameter: { grupId: a.grup_id, dropPointId: dpTujuan },
              },
              kirimSetelah: sekarang,
              kedaluwarsaPesan: kedaluwarsaWaPaket(template, akhirSlot, sekarang),
            })
            .onConflictDoNothing({ target: outbox.kunciIdempotensi });
        }
        // G13: semua paket berstatus akhir (DITERIMA / TIDAK_DIAMBIL F-28) → grup SELESAI. Tanpa uang.
        let grupSelesai = false;
        if (tr.ke === "DITERIMA" || tr.ke === "TIDAK_DIAMBIL") {
          const st = await tx.execute<{ paket: string[]; peserta: string[] }>(sql`
            SELECT (SELECT coalesce(array_agg(status), '{}') FROM paket WHERE grup_id = ${a.grup_id}) AS paket,
                   (SELECT coalesce(array_agg(status), '{}') FROM peserta_grup WHERE grup_id = ${a.grup_id})
                     AS peserta`);
          const s = st.rows[0];
          if (s && grupSelesaiKirim(s.paket, s.peserta)) {
            const u = await tx.execute(sql`
              UPDATE grup SET status = 'SELESAI', diubah_pada = ${sekarang}
               WHERE id = ${a.grup_id} AND status = 'DIPROSES'`);
            grupSelesai = (u.rowCount ?? 0) === 1;
            if (grupSelesai)
              await audit(tx, "GRUP_SELESAI", "grup", a.grup_id, {
                sumber: tr.ke === "DITERIMA" ? "PAKET_DITERIMA" : "PAKET_TIDAK_DIAMBIL",
              });
          }
        }
        await catatAdmin(
          tx,
          m.log,
          "paket",
          m.paketId,
          { status: tr.dari },
          {
            status: tr.ke,
            antarGagal: tr.antarGagal,
            statusPeserta: STATUS_PESERTA_PAKET[tr.ke],
            totp: tr.butuhTotp,
          },
        );
        await tx.insert(logAudit).values({
          jenis: "PAKET_STATUS",
          aktor: "ADMIN",
          refJenis: "paket",
          refId: m.paketId,
          data: {
            grupId: a.grup_id,
            dari: tr.dari,
            ke: tr.ke,
            antarGagal: tr.antarGagal,
            adminId: m.log.adminId,
            grupSelesai,
          },
        });
        return { status: tr.ke, grupSelesai };
      });
    },
  };
}
