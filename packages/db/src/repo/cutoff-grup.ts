// Repositori job cut-off J-05 (T-023, port `RepoCutoff`). Spesifikasi: docs/spec/T-023-cutoff-grup.md,
// docs/flow/group-order.md §3/§6, docs/flow/pembayaran.md §3.5/§8, docs/spec/T-010-notifikasi-job.md J-05.
//
// URUTAN KUNCI satu transaksi grup (pembayaran.md §3.5 butir 5, posisi T-023 dicatat di sana):
//   grup FOR UPDATE → slot_kirim FOR SHARE → reservasi_stok grup (posisi "stok SKU", urut id)
//   → [kunci harga: satuan_jual (T-055) lalu modal_satuan_jual lalu modal_timpaan aktif FOR SHARE, urut
//      satuan_jual_id — T-054, posisi yang SAMA dengan checkout `cekModalTerkiniBaris`]
//   → peserta_grup FOR UPDATE (urut id) → kunciLedgerBatch: invoice FOR UPDATE (urut id)
//   → akun FOR SHARE (urut id) → akun_saldo FOR UPDATE (urut id).
// Tutup slot: grup-grup slot FOR UPDATE (urut id) → slot_kirim FOR UPDATE → job_run.
// Data luar (InventorySource, engine harga) diambil pemanggil DI LUAR transaksi; tidak ada HTTP di sini.
//
// Idempotensi: status grup sebagai checkpoint (update bersyarat WHERE status = asal di bawah kunci grup),
// kunci unik ledger (`selisih:`, `refund:`, `refund_ongkir:`), outbox (`wa:…`, `picking:…`), tinjauan
// (unik terbuka). `job_run` hanya mencegah putaran ganda yang boros, BUKAN satu-satunya pagar efek.
//
// Angka uang dibaca sebagai teks lalu diubah ke number; nilai di luar batas bilangan bulat aman menjadi
// NaN sehingga domain menolak (DITAHAN DATA_TIDAK_KONSISTEN) — tidak pernah dipotong diam-diam.
import {
  evaluasiCutoff,
  GalatSaldo,
  kunciJobCutoff,
  kunciPenanggunganOngkir,
  kunciPickingCutoff,
  kunciWaCutoff,
  STATUS_GRUP_BELUM_SELESAI_CUTOFF,
  STATUS_GRUP_CUTOFF,
  type BarisCutoff,
  type DataGrupCutoff,
  type HasilKunciHarga,
  type HasilTerapkanCutoff,
  type InvoiceCutoff,
  type AlasanDitahanCutoff,
  type MasukanTerapkanCutoff,
  type KeputusanCutoff,
  type PesanCutoff,
  type PesertaCutoff,
  type RefundGrupBatal,
  type RepoCutoff,
  type TemplateWaCutoff,
} from "@nekat/domain";
import { permintaanPickingSchema, RupiahTidakValidError } from "@nekat/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import {
  antreanTinjauan,
  grup,
  kreditTertahan,
  logAudit,
  outbox,
  penanggunganOngkir,
  pesertaGrup,
  type JenisKreditTertahan,
} from "../skema/index.js";
import { kredit, kunciLedgerBatch, type KodeTolakAkun, type Tx } from "./ledger-saldo.js";
import { bacaModalEfektifTerkunci } from "./modal-efektif.js";

type Pembaca = Db | Tx;

const JAM_MS = 3_600_000;
/** Basi pesan WA cut-off (T-010 §2.1: grup_dikunci/grup_batal + 72 jam). */
const BASI_WA_JAM = 72;
/** WA yang ditandai kritis (T-010 §1.5: WA-08/08b). */
const KRITIS: ReadonlySet<TemplateWaCutoff> = new Set(["grup_batal_dana", "grup_batal"]);

const daftar = (xs: readonly string[]) =>
  sql.join(
    xs.map((x) => sql`${x}`),
    sql`, `,
  );

/**
 * CO-06: klaim stok grup LAIN (satuan dasar, per SKU) — reservasi AKTIF (grup belum cut-off & pesanan individu
 * belum dipicking) + unit teralokasi grup HARGA_TERKUNCI yang belum dipicking. Kolom: sku_id, qty (text).
 */
function sqlKlaimGrupLain(grupId: string, gudangId: string, skuIds: readonly string[]) {
  return sql`
        SELECT r.sku_id,
               SUM(CASE WHEN r.status = 'AKTIF' THEN r.qty_satuan_dasar
                        ELSE COALESCE(b.qty_teralokasi, 0)::bigint * sj.isi_satuan_dasar END)::text AS qty
          FROM reservasi_stok r
          JOIN baris_invoice b ON b.id = r.baris_invoice_id
          JOIN invoice i ON i.id = b.invoice_id
          LEFT JOIN grup g ON g.id = i.grup_id
          JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
         WHERE r.gudang_id = ${gudangId} AND r.sku_id IN (${daftar(skuIds)})
           AND i.grup_id IS DISTINCT FROM ${grupId}
           AND (r.status = 'AKTIF' OR (r.status = 'TERPAKAI' AND g.status = 'HARGA_TERKUNCI'))
         GROUP BY r.sku_id`;
}

/** Teks bigint dari PG → number; di luar batas aman → NaN (domain menolak). */
function angka(v: unknown): number {
  const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : null;
  if (s === null || !/^-?\d+$/.test(s)) return Number.NaN;
  const b = BigInt(s);
  return b > BigInt(Number.MAX_SAFE_INTEGER) || b < BigInt(Number.MIN_SAFE_INTEGER)
    ? Number.NaN
    : Number(b);
}

const angkaNull = (v: unknown): number | null => (v === null || v === undefined ? null : angka(v));

const waktu = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;

export interface BarisGrupMentah extends Record<string, unknown> {
  id: string;
  status: string;
  alasan_status: string | null;
  min_akun: number;
  tagihan_diterbitkan_pada: Date | string | null;
  slot_kirim_id: string;
  gudang_id: string;
  lanjut_satuan: boolean;
}

export async function barisGrup(
  tx: Pembaca,
  grupId: string,
  kunci: boolean,
): Promise<BarisGrupMentah | undefined> {
  const r = await tx.execute<BarisGrupMentah>(sql`
    SELECT id, status, alasan_status, min_akun, tagihan_diterbitkan_pada, slot_kirim_id, gudang_id,
           lanjut_satuan
      FROM grup WHERE id = ${grupId} ${kunci ? sql`FOR UPDATE` : sql``}`);
  return r.rows[0];
}

/** Semua data evaluasi grup (pemanggil sudah memegang kunci bila di dalam transaksi terapkan). */
export async function bacaData(tx: Pembaca, g: BarisGrupMentah): Promise<DataGrupCutoff> {
  const inv = await tx.execute<{
    id: string;
    status: string;
    pembayar_akun_id: string;
    total_rp: string;
    lunas_pada: Date | string | null;
    sudah_kembali_rp: string;
  }>(sql`
    SELECT i.id, i.status, i.pembayar_akun_id, i.total_rp::text AS total_rp, i.lunas_pada,
           COALESCE((SELECT SUM(l.jumlah_rp) FROM ledger_saldo l
                      WHERE l.invoice_id = i.id
                        AND l.jenis IN ('REFUND', 'REFUND_ONGKIR', 'SELISIH_HARGA')), 0)::text
             AS sudah_kembali_rp
      FROM invoice i WHERE i.grup_id = ${g.id} ORDER BY i.id`);
  const invoice: InvoiceCutoff[] = inv.rows.map((i) => ({
    id: i.id,
    status: i.status,
    pembayarAkunId: i.pembayar_akun_id,
    totalRp: angka(i.total_rp),
    lunasPada: waktu(i.lunas_pada),
    sudahKembaliRp: angka(i.sudah_kembali_rp),
  }));

  const ps = await tx.execute<{
    id: string;
    akun_id: string;
    status: string;
    invoice_id: string | null;
    cara_kirim: string | null;
    drop_point_id: string | null;
    berbarang: boolean;
  }>(sql`
    SELECT p.id, p.akun_id, p.status, ip.invoice_id, p.cara_kirim, p.drop_point_id,
           EXISTS (SELECT 1 FROM item_keranjang k WHERE k.keranjang_id = p.keranjang_id) AS berbarang
      FROM peserta_grup p
      LEFT JOIN invoice_peserta ip ON ip.peserta_id = p.id AND ip.aktif
     WHERE p.grup_id = ${g.id} ORDER BY p.id`);
  const peserta: PesertaCutoff[] = ps.rows.map((p) => ({
    id: p.id,
    akunId: p.akun_id,
    status: p.status,
    invoiceId: p.invoice_id,
    caraKirim: p.cara_kirim,
    dropPointId: p.drop_point_id,
    berbarang: p.berbarang,
  }));

  const br = await tx.execute<{
    id: string;
    invoice_id: string;
    peserta_id: string;
    jenis: string;
    satuan_jual_id: string | null;
    sku_id: string | null;
    isi_satuan_dasar: number | null;
    qty: number;
    level_harga: string | null;
    harga_dibayar_rp: string | null;
    potongan_baris_rp: string;
    subsidi_ongkir_baris_rp: string;
    bebas_ppn: boolean | null;
    nilai_rp: string;
    dibatalkan: boolean;
  }>(sql`
    SELECT b.id, b.invoice_id, b.peserta_id, b.jenis, b.satuan_jual_id, sj.sku_id,
           sj.isi_satuan_dasar, b.qty, b.level_harga, b.harga_dibayar_rp::text AS harga_dibayar_rp,
           b.potongan_baris_rp::text AS potongan_baris_rp,
           b.subsidi_ongkir_baris_rp::text AS subsidi_ongkir_baris_rp, b.bebas_ppn,
           b.nilai_rp::text AS nilai_rp, b.dibatalkan
      FROM baris_invoice b
      JOIN invoice i ON i.id = b.invoice_id
      LEFT JOIN satuan_jual sj ON sj.id = b.satuan_jual_id
     WHERE i.grup_id = ${g.id} ORDER BY b.id`);
  const baris: BarisCutoff[] = br.rows.map((b) => ({
    id: b.id,
    invoiceId: b.invoice_id,
    pesertaId: b.peserta_id,
    jenis: b.jenis,
    satuanJualId: b.satuan_jual_id,
    skuId: b.sku_id,
    isiSatuanDasar: b.isi_satuan_dasar,
    qty: b.qty,
    levelHarga: b.level_harga,
    hargaDibayarRp: angkaNull(b.harga_dibayar_rp),
    potonganBarisRp: angka(b.potongan_baris_rp),
    subsidiOngkirBarisRp: angka(b.subsidi_ongkir_baris_rp),
    bebasPpn: b.bebas_ppn,
    nilaiRp: angka(b.nilai_rp),
    dibatalkan: b.dibatalkan,
  }));

  const akunIds = [
    ...new Set([...peserta.map((p) => p.akunId), ...invoice.map((i) => i.pembayarAkunId)]),
  ];
  const aktif =
    akunIds.length === 0
      ? []
      : (
          await tx.execute<{ id: string }>(sql`
            SELECT id FROM akun WHERE id IN (${daftar(akunIds)}) AND status = 'AKTIF'`)
        ).rows.map((r) => r.id);

  return {
    grupId: g.id,
    status: g.status,
    minAkun: g.min_akun,
    lanjutSatuan: g.lanjut_satuan,
    tagihanDiterbitkan: g.tagihan_diterbitkan_pada !== null,
    invoice,
    peserta,
    baris,
    akunAktif: new Set(aktif),
  };
}

// ---- Efek bersama ----

export async function sisipkanWa(
  tx: Tx,
  grupId: string,
  pesan: readonly PesanCutoff[],
  peristiwa: string,
  sekarang: Date,
  tambahan: Record<string, unknown> = {},
): Promise<void> {
  for (const p of pesan) {
    // Payload tanpa nomor HP/nama/alamat (T-010 §1.1, §3.3): pengirim mengambil nomor saat kirim.
    await tx
      .insert(outbox)
      .values({
        grupId,
        jenis: "WA",
        kunciIdempotensi: kunciWaCutoff(p.template, grupId, p.akunId),
        payload: {
          template: p.template,
          versi: 1,
          peristiwa,
          kritis: KRITIS.has(p.template),
          akunId: p.akunId,
          ref: { jenis: "grup", id: grupId },
          parameter: { grupId, nominalRp: p.nominalRp, ...tambahan },
        },
        kirimSetelah: sekarang,
        kedaluwarsaPesan: new Date(sekarang.getTime() + BASI_WA_JAM * JAM_MS),
      })
      .onConflictDoNothing({ target: outbox.kunciIdempotensi });
  }
}

export async function audit(
  tx: Tx,
  jenis: string,
  grupId: string,
  data: Record<string, unknown>,
  aktor: "SISTEM" | "ADMIN" = "SISTEM",
) {
  // Tanpa PII: hanya id, status, hitungan, nominal agregat.
  await tx.insert(logAudit).values({ jenis, aktor, refJenis: "grup", refId: grupId, data });
}

async function lepasReservasi(tx: Tx, barisIds: readonly string[], sekarang: Date, ke: string) {
  if (barisIds.length === 0) return;
  await tx.execute(sql`
    UPDATE reservasi_stok SET status = ${ke}, selesai_pada = ${sekarang}
     WHERE baris_invoice_id IN (${daftar(barisIds)}) AND status = 'AKTIF'`);
}

async function ubahStatusGrup(
  tx: Tx,
  grupId: string,
  dari: readonly string[],
  set: Record<string, unknown>,
): Promise<void> {
  const r = await tx
    .update(grup)
    .set(set)
    .where(and(eq(grup.id, grupId), inArray(grup.status, [...dari])))
    .returning({ id: grup.id });
  // Di bawah kunci grup status sudah diperiksa; 0 baris = invarian rusak → rollback.
  if (r.length !== 1) throw new Error("transisi grup cut-off tidak berlaku di dalam kunci");
}

async function ubahStatusPeserta(
  tx: Tx,
  ids: readonly string[],
  dari: string,
  set: Record<string, unknown>,
): Promise<void> {
  if (ids.length === 0) return;
  const r = await tx
    .update(pesertaGrup)
    .set(set)
    .where(and(inArray(pesertaGrup.id, [...ids]), eq(pesertaGrup.status, dari)))
    .returning({ id: pesertaGrup.id });
  if (r.length !== ids.length) throw new Error("transisi peserta cut-off tidak berlaku");
}

/** `MAX_SAFE_INTEGER` bila jenuh (kolom cache saja, spes T-022a §1). */
const jenuh = (b: bigint) =>
  b > BigInt(Number.MAX_SAFE_INTEGER) ? Number.MAX_SAFE_INTEGER : Number(b);

// ---- Penerapan per keputusan ----

async function terapkanBatalTanpaTagihan(
  tx: Tx,
  g: BarisGrupMentah,
  k: Extract<KeputusanCutoff, { jenis: "BATAL_TANPA_TAGIHAN" }>,
  sekarang: Date,
): Promise<HasilTerapkanCutoff> {
  await ubahStatusPeserta(tx, k.pesertaDibatalkan, "AKTIF", {
    status: "BATAL",
    diubahPada: sekarang,
  });
  await ubahStatusGrup(tx, g.id, ["DIBUKA", "AKTIF"], {
    status: "BATAL",
    alasanStatus: "TAGIHAN_TIDAK_TERBIT",
    dibatalkanPada: sekarang,
    hargaGrupBerlaku: false,
    diubahPada: sekarang,
  });
  await sisipkanWa(tx, g.id, k.pesan, "GRUP_BATAL", sekarang, { alasan: "TAGIHAN_TIDAK_TERBIT" });
  await audit(tx, "CUTOFF_GRUP_BATAL", g.id, {
    alasan: "TAGIHAN_TIDAK_TERBIT",
    peserta: k.pesertaDibatalkan.length,
  });
  return { jenis: "BATAL_TANPA_TAGIHAN" };
}

/** Opsi grup batal berdana: G4 (cut-off/J-01) atau G8 (admin / batas tahan F-13, T-039). */
export interface OpsiBatalBerdana {
  /** Status asal grup (update bersyarat di bawah kunci). */
  readonly dari: readonly string[];
  /** `grup.alasan_status`: KURANG_AKUN_LUNAS / DIBATALKAN_ADMIN / DITAHAN_KEDALUWARSA. */
  readonly alasanStatus: string;
  readonly jenisAudit: string;
  readonly aktor?: "SISTEM" | "ADMIN";
  readonly dataAudit?: Record<string, unknown>;
}

const OPSI_G4: OpsiBatalBerdana = {
  dari: ["TAGIHAN_TERBIT"],
  alasanStatus: "KURANG_AKUN_LUNAS",
  jenisAudit: "CUTOFF_GRUP_BATAL",
};

/**
 * Terapkan grup batal berdana (A6): refund per peserta lunas ke PEMBAYAR (kunci
 * `refund:{peserta}:GRUP_BATAL:{grup}`, pagar T-021), pembayar beku → DANA_DITAHAN + tinjauan, peserta
 * AKTIF → BATAL, reservasi DILEPAS, WA-08/08b. Pemanggil SUDAH memegang kunci urutan §3.5.
 */
export async function terapkanBatalBerdana(
  tx: Tx,
  g: BarisGrupMentah,
  d: DataGrupCutoff,
  k: {
    readonly akunLunas: number;
    readonly refund: readonly RefundGrupBatal[];
    readonly pesertaDibatalkan: readonly string[];
    readonly pesanTanpaDana: readonly PesanCutoff[];
  },
  sekarang: Date,
  o: OpsiBatalBerdana = OPSI_G4,
): Promise<{ readonly refundRp: number; readonly danaDitahan: number }> {
  let refundRp = 0;
  let danaDitahan = 0;
  const danaPerPembayar = new Map<string, number>();
  for (const r of [...k.refund].sort((a, b) => (a.pesertaId < b.pesertaId ? -1 : 1))) {
    if (r.jumlahRp === 0) {
      await ubahStatusPeserta(tx, [r.pesertaId], "LUNAS", {
        status: "DIREFUND",
        diubahPada: sekarang,
      });
      continue;
    }
    const h = await kredit(tx, {
      akunId: r.pembayarAkunId,
      jumlahRp: r.jumlahRp,
      sumber: {
        jenis: "REFUND",
        alasan: "GRUP_BATAL",
        invoiceId: r.invoiceId,
        pesertaId: r.pesertaId,
        grupId: g.id,
      },
    });
    if (h.ok) {
      if (!h.duplikat) refundRp += h.jumlahRp;
      danaPerPembayar.set(
        r.pembayarAkunId,
        (danaPerPembayar.get(r.pembayarAkunId) ?? 0) + r.jumlahRp,
      );
      await ubahStatusPeserta(tx, [r.pesertaId], "LUNAS", {
        status: "DIREFUND",
        diubahPada: sekarang,
      });
    } else {
      // B-10.5 / F-10: akun pembayar beku → dana ditahan sampai admin memutuskan (kunci sama nanti).
      danaDitahan++;
      await ubahStatusPeserta(tx, [r.pesertaId], "LUNAS", {
        status: "DANA_DITAHAN",
        danaDitahan: true,
        kreditTertahanRp: r.jumlahRp,
        diubahPada: sekarang,
      });
      await tx
        .insert(antreanTinjauan)
        .values({
          jenis: "DANA_DITAHAN",
          entitasJenis: "peserta_grup",
          entitasId: r.pesertaId,
          data: { grupId: g.id, invoiceId: r.invoiceId, alasan: "GRUP_BATAL", kode: h.kode },
        })
        .onConflictDoNothing();
    }
  }
  await ubahStatusPeserta(tx, k.pesertaDibatalkan, "AKTIF", {
    status: "BATAL",
    diubahPada: sekarang,
  });
  await lepasReservasi(
    tx,
    d.baris.map((b) => b.id),
    sekarang,
    "DILEPAS",
  );
  await ubahStatusGrup(tx, g.id, o.dari, {
    status: "BATAL",
    alasanStatus: o.alasanStatus,
    dibatalkanPada: sekarang,
    akunLunas: k.akunLunas,
    hargaGrupBerlaku: false,
    diubahPada: sekarang,
  });
  const denganDana: PesanCutoff[] = [...danaPerPembayar.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([akunId, nominalRp]) => ({ akunId, template: "grup_batal_dana", nominalRp }));
  const sudah = new Set(denganDana.map((p) => p.akunId));
  // Akun beku tidak menerima WA (T-010 §2.1 catatan terakhir).
  const tanpaDana = k.pesanTanpaDana.filter(
    (p) => !sudah.has(p.akunId) && d.akunAktif.has(p.akunId),
  );
  await sisipkanWa(tx, g.id, [...denganDana, ...tanpaDana], "GRUP_BATAL", sekarang, {
    alasan: o.alasanStatus,
  });
  await audit(
    tx,
    o.jenisAudit,
    g.id,
    { alasan: o.alasanStatus, akunLunas: k.akunLunas, refundRp, danaDitahan, ...o.dataAudit },
    o.aktor ?? "SISTEM",
  );
  return { refundRp, danaDitahan };
}

async function terapkanBatalKurangLunas(
  tx: Tx,
  g: BarisGrupMentah,
  d: DataGrupCutoff,
  k: Extract<KeputusanCutoff, { jenis: "BATAL_KURANG_AKUN_LUNAS" }>,
  sekarang: Date,
): Promise<HasilTerapkanCutoff> {
  const h = await terapkanBatalBerdana(tx, g, d, k, sekarang, OPSI_G4);
  return { jenis: "BATAL_KURANG_AKUN_LUNAS", ...h };
}

async function terapkanDitahan(
  tx: Tx,
  g: BarisGrupMentah,
  k: Extract<KeputusanCutoff, { jenis: "DITAHAN" }>,
  sekarang: Date,
  rincian?: Readonly<Record<string, string | number>>,
): Promise<HasilTerapkanCutoff> {
  await ubahStatusGrup(tx, g.id, ["TAGIHAN_TERBIT"], {
    status: "DITAHAN",
    alasanStatus: k.alasan,
    ditahanPada: sekarang,
    diubahPada: sekarang,
  });
  await tx
    .insert(antreanTinjauan)
    .values({
      jenis: "GRUP_DITAHAN",
      entitasJenis: "grup",
      entitasId: g.id,
      data: { alasan: k.alasan, sumber: "CUTOFF", ...rincian },
    })
    .onConflictDoNothing();
  await sisipkanWa(tx, g.id, k.pesan, "GRUP_DITAHAN", sekarang);
  await audit(tx, "CUTOFF_GRUP_DITAHAN", g.id, { alasan: k.alasan, ...rincian });
  return { jenis: "DITAHAN", alasan: k.alasan };
}

/** Satu kredit cut-off peserta: sumber ledger asli + jenis rincian `kredit_tertahan`. */
interface KreditCutoff {
  readonly jenis: JenisKreditTertahan;
  readonly jumlahRp: number;
  readonly sumber: Parameters<typeof kredit>[1]["sumber"];
  readonly barisInvoiceId: string | null;
  readonly jobCutoffId: string | null;
}

/**
 * Rencana kredit cut-off satu peserta (urutan tetap: selisih, refund ongkir A8, biaya admin A8, refund alokasi per
 * baris urut id). Sumber = identitas ledger asli (pembayaran.md §8.2) sehingga pelepasan DANA_DITAHAN menulis kunci
 * yang sama.
 */
export function rencanaKreditPeserta(
  grupId: string,
  jobCutoffId: string,
  p: HasilKunciHarga["peserta"][number],
  baris: HasilKunciHarga["baris"],
): KreditCutoff[] {
  const r: KreditCutoff[] = [];
  if (p.selisihRp > 0) {
    r.push({
      jenis: "SELISIH_HARGA",
      jumlahRp: p.selisihRp,
      sumber: { jenis: "SELISIH_HARGA", invoiceId: p.invoiceId, grupId, pesertaId: p.id },
      barisInvoiceId: null,
      jobCutoffId: null,
    });
  }
  if (p.refundOngkirRp > 0) {
    r.push({
      jenis: "REFUND_ONGKIR",
      jumlahRp: p.refundOngkirRp,
      sumber: { jenis: "REFUND_ONGKIR", invoiceId: p.invoiceId, pesertaId: p.id },
      barisInvoiceId: null,
      jobCutoffId: null,
    });
  }
  // CO-04 (DIPUTUSKAN 2026-12-24 sementara): A8 → biaya admin peserta ikut kembali.
  if (p.refundBiayaAdminRp > 0) {
    r.push({
      jenis: "REFUND_BIAYA_ADMIN_A8",
      jumlahRp: p.refundBiayaAdminRp,
      sumber: {
        jenis: "REFUND",
        alasan: "BIAYA_ADMIN_A8",
        invoiceId: p.invoiceId,
        pesertaId: p.id,
        grupId,
      },
      barisInvoiceId: null,
      jobCutoffId: null,
    });
  }
  const milik = baris
    .filter((b) => b.pesertaId === p.id && b.refundAlokasiRp > 0)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const b of milik) {
    r.push({
      jenis: "REFUND_ALOKASI",
      jumlahRp: b.refundAlokasiRp,
      sumber: { jenis: "REFUND", alasan: "ALOKASI", barisInvoiceId: b.id, jobCutoffId },
      barisInvoiceId: b.id,
      jobCutoffId,
    });
  }
  return r;
}

/** Kode tolak akun (sama dengan ledger T-021) untuk peserta yang akun peserta/pembayarnya tidak AKTIF. */
async function kodeTolakAkun(
  tx: Tx,
  pembayarAkunId: string,
  akunPesertaId: string,
): Promise<KodeTolakAkun> {
  // Akun sudah dikunci FOR SHARE oleh kunciLedgerBatch (urutan §3.5); ini hanya membaca statusnya.
  const r = await tx.execute<{ id: string; status: string }>(sql`
    SELECT id, status FROM akun WHERE id IN (${pembayarAkunId}, ${akunPesertaId})`);
  const st = (id: string) => r.rows.find((x) => x.id === id)?.status ?? "DIHAPUS";
  for (const s of [st(pembayarAkunId), st(akunPesertaId)]) {
    if (s === "DIBEKUKAN") return "AKUN_DIBEKUKAN";
    if (s !== "AKTIF") return "AKUN_TIDAK_AKTIF";
  }
  // Domain membaca akun tidak AKTIF, tetapi di bawah kunci keduanya AKTIF: data berubah di luar urutan kunci →
  // galat (transaksi diulang / tinjauan), bukan menahan dana dengan kode tebakan.
  throw new Error("status akun peserta berubah: domain menahan dana tetapi kedua akun AKTIF");
}

/**
 * CO-05 / L-02 / F-10: tanpa entri ledger. Rincian per sumber → `kredit_tertahan` (sekali; kunci unik per sumber),
 * peserta `dana_ditahan` + `kredit_tertahan_rp` (A8 → status DANA_DITAHAN; lainnya TERKUNCI, barang tetap dikirim),
 * tinjauan DANA_DITAHAN (unik terbuka). Pelepasan: T-065 four-eyes setelah akun AKTIF, dengan kunci ledger ASLI.
 */
async function tahanKreditPeserta(
  tx: Tx,
  grupId: string,
  p: HasilKunciHarga["peserta"][number],
  rencana: readonly KreditCutoff[],
  kode: KodeTolakAkun,
  sekarang: Date,
): Promise<void> {
  let total = 0;
  for (const r of rencana) {
    total += r.jumlahRp;
    // Satu baris per sumber (UK peserta+jenis+baris). Cut-off peserta hanya sekali, jadi baris yang sudah ada =
    // data tidak konsisten (bukan duplikat aman): galat, agar `kredit_tertahan_rp` tidak pernah ≠ Σ rincian.
    const ins = await tx
      .insert(kreditTertahan)
      .values({
        pesertaId: p.id,
        grupId,
        invoiceId: p.invoiceId,
        jenis: r.jenis,
        barisInvoiceId: r.barisInvoiceId,
        jobCutoffId: r.jobCutoffId,
        jumlahRp: r.jumlahRp,
        kodeTolak: kode,
      })
      .onConflictDoNothing()
      .returning({ id: kreditTertahan.id });
    if (ins.length !== 1) {
      throw new Error(`kredit_tertahan sudah ada untuk peserta ${p.id} (${r.jenis})`);
    }
  }
  if (!Number.isSafeInteger(total)) throw new Error("kredit tertahan di luar batas aman");
  await ubahStatusPeserta(tx, [p.id], "LUNAS", {
    status: p.statusBaru === "TERKUNCI" ? "TERKUNCI" : "DANA_DITAHAN",
    danaDitahan: true,
    kreditTertahanRp: total,
    diubahPada: sekarang,
  });
  await tx
    .insert(antreanTinjauan)
    .values({
      jenis: "DANA_DITAHAN",
      entitasJenis: "peserta_grup",
      entitasId: p.id,
      data: { grupId, invoiceId: p.invoiceId, alasan: "CUTOFF", kode, jumlahRp: total },
    })
    .onConflictDoNothing();
}

/**
 * G5/G7: kunci harga final. `dari` = status asal grup (TAGIHAN_TERBIT untuk cut-off, DITAHAN untuk lepas
 * tahanan admin T-039). Pemanggil SUDAH memegang kunci urutan §3.5.
 */
export async function terapkanKunciHarga(
  tx: Tx,
  g: BarisGrupMentah,
  d: DataGrupCutoff,
  h: HasilKunciHarga,
  slot: { tanggal: string; mulai: string; selesai: string; id: string },
  sekarang: Date,
  dari: readonly string[] = ["TAGIHAN_TERBIT"],
): Promise<Extract<HasilTerapkanCutoff, { jenis: "HARGA_TERKUNCI" }>> {
  const jobCutoffId = kunciJobCutoff(slot.id);
  // 1. Snapshot harga final per baris (sekali: kolom cut-off harus masih kosong).
  for (const b of h.baris) {
    const r = await tx.execute(sql`
      UPDATE baris_invoice
         SET modal_cutoff_rp = ${b.modalCutoffRp}, harga_final_rp = ${b.hargaFinalRp},
             nilai_bersih_final_rp = ${b.nilaiBersihFinalRp}, qty_teralokasi = ${b.qtyTeralokasi},
             diubah_pada = ${sekarang}
       WHERE id = ${b.id} AND jenis = 'BARANG' AND NOT dibatalkan
         AND qty_teralokasi IS NULL AND harga_final_rp IS NULL`);
    if (r.rowCount !== 1) throw new Error("baris invoice sudah dikunci / berubah");
  }

  // 2. Ledger (langsung di transaksi ini, pembayaran.md §3.3). Kunci diturunkan dari sumber (T-021). Per peserta,
  //    urut id: semua kredit peserta ke SATU pembayar. CO-05/L-02: akun peserta/pembayar tidak AKTIF (domain, dibaca
  //    di bawah `akun` FOR SHARE) ATAU ledger menolak akun pembayar (DIBEKUKAN/DIHAPUS) → SEMUA kredit peserta itu
  //    ditahan (`kredit_tertahan` + tinjauan DANA_DITAHAN), grup tetap HARGA_TERKUNCI.
  let selisihRp = 0;
  let refundRp = 0;
  const ditahanIds = new Set<string>();
  const pesertaUrut = [...h.peserta].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const p of pesertaUrut) {
    const rencana = rencanaKreditPeserta(g.id, jobCutoffId, p, h.baris);
    let tolak: KodeTolakAkun | null = null;
    if (p.danaDitahan) {
      tolak = await kodeTolakAkun(tx, p.pembayarAkunId, p.akunId);
    } else {
      for (const [i, r] of rencana.entries()) {
        const k = await kredit(tx, {
          akunId: p.pembayarAkunId,
          jumlahRp: r.jumlahRp,
          sumber: r.sumber,
        });
        if (!k.ok) {
          // Semua kredit peserta ke akun yang sama (terkunci FOR SHARE): hanya kredit pertama yang bisa ditolak.
          if (i !== 0) throw new Error(`kredit cut-off ditolak di tengah peserta: ${k.kode}`);
          tolak = k.kode;
          break;
        }
        if (k.duplikat) continue;
        if (r.sumber.jenis === "SELISIH_HARGA") selisihRp += k.jumlahRp;
        else refundRp += k.jumlahRp;
      }
    }
    if (tolak !== null && rencana.length > 0) {
      ditahanIds.add(p.id);
      await tahanKreditPeserta(tx, g.id, p, rencana, tolak, sekarang);
    }
  }

  // 3. Status peserta (A7 / A8; peserta yang kreditnya ditahan sudah diubah `tahanKreditPeserta`) dan reservasi.
  const terkunci = h.peserta
    .filter((p) => p.statusBaru === "TERKUNCI" && !ditahanIds.has(p.id))
    .map((p) => p.id);
  // A8 tanpa kredit sama sekali tetap DIREFUND (tidak ada dana yang perlu ditahan).
  const direfund = h.peserta
    .filter((p) => p.statusBaru !== "TERKUNCI" && !ditahanIds.has(p.id))
    .map((p) => p.id);
  await ubahStatusPeserta(tx, terkunci, "LUNAS", { status: "TERKUNCI", diubahPada: sekarang });
  await ubahStatusPeserta(tx, direfund, "LUNAS", { status: "DIREFUND", diubahPada: sekarang });
  const teralokasi = new Set(h.baris.filter((b) => b.qtyTeralokasi > 0).map((b) => b.id));
  await lepasReservasi(tx, [...teralokasi], sekarang, "TERPAKAI");
  await lepasReservasi(
    tx,
    d.baris.filter((b) => !teralokasi.has(b.id)).map((b) => b.id),
    sekarang,
    "DILEPAS",
  );

  // 4. Grup → HARGA_TERKUNCI (G5 / G7).
  await ubahStatusGrup(tx, g.id, dari, {
    status: "HARGA_TERKUNCI",
    alasanStatus: null,
    akunLunas: h.akunLunas,
    totalBelanjaRp: jenuh(h.totalLunasRp),
    diubahPada: sekarang,
  });

  // 4b. O-13/PK-14: penanggungan ongkir dicatat (tidak menahan grup); kunci idempoten per (grup, alasan, peserta).
  for (const t of h.penanggunganOngkir) {
    await tx
      .insert(penanggunganOngkir)
      .values({
        grupId: g.id,
        pesertaId: t.pesertaId,
        alasan: t.alasan,
        nilaiRp: t.nilaiRp,
        kunciIdempotensi: kunciPenanggunganOngkir(g.id, t.alasan, t.pesertaId),
      })
      .onConflictDoNothing({ target: penanggunganOngkir.kunciIdempotensi });
  }

  // 5. Outbox picking (bila ada unit teralokasi, G12) + WA tepat satu per akun.
  const picking = h.totalTeralokasi > 0;
  if (picking) {
    const payload = permintaanPickingSchema.parse({
      grupId: g.id,
      lokasiId: g.gudang_id,
      kunciIdempotensi: kunciPickingCutoff(g.id),
      slotKirim: { tanggal: slot.tanggal, mulai: slot.mulai, selesai: slot.selesai },
      baris: h.picking.map((p) => ({
        anggotaId: p.pesertaId,
        skuId: p.skuId,
        qty: p.qty,
        caraKirim: p.caraKirim,
        dropPointId: p.dropPointId,
      })),
    });
    await tx
      .insert(outbox)
      .values({
        grupId: g.id,
        jenis: "PICKING",
        kunciIdempotensi: payload.kunciIdempotensi,
        payload,
      })
      .onConflictDoNothing({ target: outbox.kunciIdempotensi });
  }
  await sisipkanWa(tx, g.id, h.pesan, "HARGA_TERKUNCI", sekarang);

  const adminA8 = h.peserta.filter((p) => p.refundBiayaAdminRp > 0);
  await audit(tx, "CUTOFF_HARGA_TERKUNCI", g.id, {
    akunLunas: h.akunLunas,
    baris: h.baris.length,
    teralokasi: h.totalTeralokasi,
    selisihRp,
    refundRp,
    ditahanPagarRp: h.baris.reduce((s, b) => s + b.ditahanPagarRp, 0),
    hargaCutoffTidakValid: h.baris.filter((b) => b.hargaCutoffTidakValid).map((b) => b.id),
    // CO-04: biaya admin peserta A8 ikut kembali (sudah termasuk `refundRp`); rincian untuk keuangan.
    biayaAdminA8: {
      peserta: adminA8.length,
      totalRp: adminA8.reduce((s, p) => s + p.refundBiayaAdminRp, 0),
    },
    // CO-05/L-02: peserta berakun tidak aktif (barang tetap dikirim) & yang kreditnya ditahan.
    akunTidakAktif: h.peserta.filter((p) => p.akunTidakAktif).length,
    danaDitahan: ditahanIds.size,
    penanggunganOngkirRp: h.penanggunganOngkir.reduce((s, t) => s + t.nilaiRp, 0),
  });
  return { jenis: "HARGA_TERKUNCI", selisihRp, refundRp, picking, danaDitahan: ditahanIds.size };
}

// ---- Galat permanen & percobaan gagal (audit T-023 butir 2, 6, 7) ----

/** Galat nominal deterministik: angka di luar batas aman / bukan rupiah sah. */
function galatNominal(e: unknown): boolean {
  let x: unknown = e;
  for (let i = 0; i < 5 && x instanceof Error; i++) {
    if (x instanceof RupiahTidakValidError) return true;
    if (x instanceof GalatSaldo && x.kode === "NOMINAL_TIDAK_VALID") return true;
    x = x.cause;
  }
  return false;
}

/** Akun penerima WA-09: peserta LUNAS grup + pembayar invoicenya (tanpa membaca nominal). */
async function pesanDitahan(tx: Tx, grupId: string): Promise<PesanCutoff[]> {
  const r = await tx.execute<{ akun_id: string }>(sql`
    SELECT DISTINCT x.akun_id FROM (
      SELECT p.akun_id FROM peserta_grup p WHERE p.grup_id = ${grupId} AND p.status = 'LUNAS'
      UNION
      SELECT i.pembayar_akun_id FROM peserta_grup p
        JOIN invoice_peserta ip ON ip.peserta_id = p.id AND ip.aktif
        JOIN invoice i ON i.id = ip.invoice_id
       WHERE p.grup_id = ${grupId} AND p.status = 'LUNAS') x
     ORDER BY x.akun_id`);
  return r.rows.map((b) => ({ akunId: b.akun_id, template: "grup_ditahan", nominalRp: 0 }));
}

/**
 * DITAHAN di transaksi terpisah (setelah transaksi cut-off rollback). Hanya dari TAGIHAN_TERBIT; status lain
 * tidak menyentuh uang sehingga cukup DILEWATI.
 */
function tandaiDitahan(
  db: Db,
  grupId: string,
  alasan: AlasanDitahanCutoff,
  sekarang: Date,
  data: Record<string, unknown>,
): Promise<HasilTerapkanCutoff> {
  return db.transaction(async (tx) => {
    const g = await barisGrup(tx, grupId, true);
    if (g?.status !== "TAGIHAN_TERBIT") return { jenis: "DILEWATI" };
    await audit(tx, "CUTOFF_DITAHAN_GALAT", grupId, { alasan, ...data });
    return terapkanDitahan(
      tx,
      g,
      { jenis: "DITAHAN", alasan, pesan: await pesanDitahan(tx, grupId) },
      sekarang,
    );
  });
}

function catatPercobaanGagal(
  db: Db,
  m: Parameters<RepoCutoff["catatPercobaanGagal"]>[0],
): ReturnType<RepoCutoff["catatPercobaanGagal"]> {
  return db.transaction(async (tx) => {
    // Kunci grup: hitungan percobaan berserial per grup (dua worker tidak saling menimpa).
    const g = await barisGrup(tx, m.grupId, true);
    if (!g) return { percobaan: 0, ditahan: null };
    // Hitungan BERTURUT-TURUT: hanya percobaan sesudah reset terakhir (sukses/kemajuan, putaran 2 N4).
    const hitung = async () => {
      const r = await tx.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM log_audit
         WHERE jenis = 'CUTOFF_PERCOBAAN_GAGAL' AND ref_jenis = 'grup' AND ref_id = ${m.grupId}
           AND data->>'jenis' = ${m.jenis}
           AND id > COALESCE((SELECT max(id) FROM log_audit
                               WHERE jenis = 'CUTOFF_PERCOBAAN_RESET' AND ref_jenis = 'grup'
                                 AND ref_id = ${m.grupId}), 0)`);
      return r.rows[0]?.n ?? 0;
    };
    const sebelum = await hitung();
    // Grup yang tidak bisa DITAHAN (DIBUKA/AKTIF): catatan dibatasi `batas` baris (log tidak tumbuh tanpa batas).
    if (g.status !== "TAGIHAN_TERBIT" && sebelum >= m.batas) {
      return { percobaan: sebelum, ditahan: null };
    }
    await audit(tx, "CUTOFF_PERCOBAAN_GAGAL", m.grupId, { jenis: m.jenis, kelas: m.kelas });
    const percobaan = sebelum + 1;
    if (percobaan < m.batas || g.status !== "TAGIHAN_TERBIT") return { percobaan, ditahan: null };
    const alasan: AlasanDitahanCutoff =
      m.jenis === "STOK_SEMENTARA"
        ? "STOK_TIDAK_TERKONFIRMASI"
        : m.jenis === "HARGA_SEMENTARA"
          ? "HARGA_TIDAK_TERSEDIA"
          : "DATA_TIDAK_KONSISTEN";
    await terapkanDitahan(
      tx,
      g,
      { jenis: "DITAHAN", alasan, pesan: await pesanDitahan(tx, m.grupId) },
      m.sekarang,
      // T-055: penyebab jelas di tinjauan & audit (harga tidak bisa dibaca karena galat DB berulang).
      m.jenis === "HARGA_SEMENTARA"
        ? { penyebab: "HARGA_SEMENTARA_BERULANG", kelas: m.kelas, percobaan }
        : undefined,
    );
    return { percobaan, ditahan: alasan };
  });
}

/** Reset hitungan berturut-turut; hanya menulis bila catatan terakhir grup adalah percobaan gagal. */
async function resetPercobaanGagal(db: Db, grupId: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO log_audit (jenis, aktor, ref_jenis, ref_id, data)
    SELECT 'CUTOFF_PERCOBAAN_RESET', 'SISTEM', 'grup', ${grupId}, NULL
     WHERE (SELECT jenis FROM log_audit
             WHERE ref_jenis = 'grup' AND ref_id = ${grupId}
               AND jenis IN ('CUTOFF_PERCOBAAN_GAGAL', 'CUTOFF_PERCOBAAN_RESET')
             ORDER BY id DESC LIMIT 1) = 'CUTOFF_PERCOBAAN_GAGAL'`);
}

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Ambil / ambil alih lease `job_run(kunci)` (ADR §3.3 butir 1): berhasil bila belum ada, lease habis, atau
 * milik `pemegang` sendiri, dan status bukan SELESAI. Dipakai J-05 (`cutoff:`) dan J-01 (`ttl:`, T-033a).
 */
export async function ambilLeaseJob(
  db: Db,
  kunci: string,
  pemegang: string,
  sekarang: Date,
  leaseMs: number,
): Promise<{ readonly cursor: string | null } | null> {
  const sampai = new Date(sekarang.getTime() + leaseMs);
  const r = await db.execute(sql`
    INSERT INTO job_run (kunci, status, pemegang, lease_sampai, mulai_pada)
    VALUES (${kunci}, 'BERJALAN', ${pemegang}, ${sampai}, ${sekarang})
    ON CONFLICT (kunci) DO UPDATE
       SET status = 'BERJALAN', pemegang = EXCLUDED.pemegang,
           lease_sampai = EXCLUDED.lease_sampai, selesai_pada = NULL
     WHERE job_run.status <> 'SELESAI'
       AND (job_run.pemegang = EXCLUDED.pemegang OR job_run.lease_sampai IS NULL
            OR job_run.lease_sampai < ${sekarang})
    RETURNING kunci, cursor`);
  const b = r.rows[0] as { cursor: string | null } | undefined;
  return b ? { cursor: b.cursor } : null;
}

/**
 * Evaluasi grup SETELAH tagihan kedaluwarsa (J-01, T-033a), di dalam transaksi pemanggil yang SUDAH
 * memegang kunci urutan §3.5 (grup → stok → peserta → semua invoice grup → akun → akun_saldo).
 * Memakai evaluasi & penerapan T-023 yang sama (aturan uang tidak diduplikasi): hanya hasil
 * `BATAL_KURANG_AKUN_LUNAS` (K-12) yang diterapkan sebelum cut-off; hasil lain (syarat terpenuhi, DITAHAN,
 * butuh data luar) diserahkan ke J-05 saat cut-off.
 */
export async function batalkanGrupKurangLunasDalamTx(
  tx: Tx,
  grupId: string,
  sekarang: Date,
): Promise<
  | { readonly jenis: "DILEWATI" | "MENUNGGU_CUTOFF" }
  | { readonly jenis: "BATAL"; readonly refundRp: number; readonly danaDitahan: number }
> {
  const g = await barisGrup(tx, grupId, true);
  if (g?.status !== "TAGIHAN_TERBIT") return { jenis: "DILEWATI" };
  const d = await bacaData(tx, g);
  const k = evaluasiCutoff(d);
  if (k.jenis !== "BATAL_KURANG_AKUN_LUNAS") return { jenis: "MENUNGGU_CUTOFF" };
  const h = await terapkanBatalKurangLunas(tx, g, d, k, sekarang);
  if (h.jenis !== "BATAL_KURANG_AKUN_LUNAS") throw new Error("hasil batal grup tidak terduga");
  return { jenis: "BATAL", refundRp: h.refundRp, danaDitahan: h.danaDitahan };
}

// ---- Repo ----

export interface SlotGrupTerkunci {
  readonly id: string;
  readonly tanggal: string;
  readonly mulai: string;
  readonly selesai: string;
  readonly cutOffPada: Date;
  /**
   * T-054: modal efektif TERKINI (timpaan aktif P-25 ?? modal satuan) per satuan jual baris BARANG grup,
   * dibaca FOR SHARE di dalam kunci. Hanya diisi bila diminta (`kunciModal`); satuan tanpa modal tidak ada.
   */
  readonly modalEfektif?: ReadonlyMap<string, number>;
}

/**
 * T-054: modal efektif satuan jual baris BARANG grup FOR SHARE (`bacaModalEfektifTerkunci`: `satuan_jual` lalu
 * modal_satuan_jual lalu modal_timpaan, urut satuan_jual_id — sama dengan checkout `cekModalTerkiniBaris`;
 * kunci `satuan_jual` ditambahkan T-055 untuk race ganti timpaan). Penulis modal (admin harga T-037, impor
 * T-038, sinkron Gudang) tidak memegang kunci grup/peserta/invoice/saldo, jadi tidak ada siklus kunci.
 */
async function kunciModalEfektifGrup(tx: Tx, grupId: string): Promise<Map<string, number>> {
  const sj = await tx.execute<{ id: string }>(sql`
      SELECT DISTINCT b.satuan_jual_id AS id FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
       WHERE i.grup_id = ${grupId} AND b.jenis = 'BARANG' AND b.satuan_jual_id IS NOT NULL`);
  return bacaModalEfektifTerkunci(
    tx,
    sj.rows.map((r) => r.id),
  );
}

/**
 * T-054: modal yang dipakai port harga (di luar transaksi) ≠ modal efektif terkini di dalam kunci untuk
 * satuan mana pun yang dipakai keputusan harga → keputusan berbasis modal basi (bisa mengunci di bawah
 * modal, atau DITAHAN padahal lolos). Pemanggil mengembalikan BUTUH_EKSTERNAL (diulang putaran berikutnya
 * dengan harga & modal segar). Hanya relevan untuk KUNCI_HARGA dan DITAHAN DI_BAWAH_MODAL.
 */
export function modalCutoffBasi(
  k: KeputusanCutoff,
  d: DataGrupCutoff,
  eksternal: MasukanTerapkanCutoff["eksternal"],
  efektif: ReadonlyMap<string, number> | undefined,
): boolean {
  const relevan =
    k.jenis === "KUNCI_HARGA" || (k.jenis === "DITAHAN" && k.alasan === "DI_BAWAH_MODAL");
  if (!relevan || !eksternal?.harga || !efektif) return false;
  for (const b of d.baris) {
    if (b.jenis !== "BARANG" || b.satuanJualId === null) continue;
    const mc = eksternal.harga.get(b.satuanJualId)?.modalRp;
    if (mc === null || mc === undefined) continue;
    if (efektif.get(b.satuanJualId) !== mc) return true;
  }
  return false;
}

/**
 * Langkah 2–5 urutan kunci transaksi grup (pembayaran.md §3.5, posisi T-023), dipanggil SETELAH `grup`
 * FOR UPDATE: slot_kirim FOR SHARE → reservasi_stok grup (urut id) → peserta_grup (urut id) →
 * kunciLedgerBatch (invoice → akun FOR SHARE → akun_saldo). Dipakai cut-off, lepas tahanan & batal
 * grup DITAHAN (T-039), dan J-10. Mengembalikan slot (null = slot tidak ada).
 */
export async function kunciTransaksiGrup(
  tx: Tx,
  g: BarisGrupMentah,
  o: { readonly kunciModal?: boolean } = {},
): Promise<SlotGrupTerkunci | null> {
  const sr = await tx.execute<{
    id: string;
    tanggal: string;
    mulai: string;
    selesai: string;
    cut_off_pada: Date | string;
  }>(sql`
      SELECT id, tanggal::text AS tanggal, to_char(mulai, 'HH24:MI') AS mulai,
             to_char(selesai, 'HH24:MI') AS selesai, cut_off_pada
        FROM slot_kirim WHERE id = ${g.slot_kirim_id} FOR SHARE`);
  const slot = sr.rows[0];
  const cutOff = waktu(slot?.cut_off_pada);
  if (!slot || cutOff === null) return null;
  await tx.execute(sql`
      SELECT r.id FROM reservasi_stok r
        JOIN baris_invoice b ON b.id = r.baris_invoice_id
        JOIN invoice i ON i.id = b.invoice_id
       WHERE i.grup_id = ${g.id} ORDER BY r.id FOR UPDATE OF r`);
  // T-054: modal efektif FOR SHARE di posisi "stok SKU" (sesudah reservasi, sebelum peserta).
  const modalEfektif = o.kunciModal ? await kunciModalEfektifGrup(tx, g.id) : undefined;
  await tx.execute(sql`SELECT id FROM peserta_grup WHERE grup_id = ${g.id} ORDER BY id FOR UPDATE`);
  const inv = await tx.execute<{ id: string; pembayar_akun_id: string }>(
    sql`SELECT id, pembayar_akun_id FROM invoice WHERE grup_id = ${g.id}`,
  );
  if (inv.rows.length > 0) {
    const akunPeserta = await tx.execute<{ akun_id: string }>(
      sql`SELECT akun_id FROM peserta_grup WHERE grup_id = ${g.id}`,
    );
    await kunciLedgerBatch(tx, {
      invoiceIds: inv.rows.map((i) => i.id),
      akunIds: [
        ...akunPeserta.rows.map((a) => a.akun_id),
        ...inv.rows.map((i) => i.pembayar_akun_id),
      ],
    });
  }
  return {
    id: slot.id,
    tanggal: slot.tanggal,
    mulai: slot.mulai,
    selesai: slot.selesai,
    cutOffPada: cutOff,
    ...(modalEfektif ? { modalEfektif } : {}),
  };
}

function terapkanTx(db: Db, m: MasukanTerapkanCutoff): Promise<HasilTerapkanCutoff> {
  return db.transaction(async (tx): Promise<HasilTerapkanCutoff> => {
    // 1. grup FOR UPDATE (checkpoint status).
    const g = await barisGrup(tx, m.grupId, true);
    if (!g || !STATUS_GRUP_CUTOFF.includes(g.status)) return { jenis: "DILEWATI" };
    // 2–5. slot FOR SHARE → reservasi → peserta → invoice/akun/akun_saldo (kunciTransaksiGrup).
    const slot = await kunciTransaksiGrup(tx, g, { kunciModal: m.eksternal !== undefined });
    // Cut-off wajib sudah lewat (pagar bila dipanggil terlalu awal).
    if (!slot || slot.cutOffPada.getTime() > m.sekarang.getTime()) return { jenis: "DILEWATI" };

    // Evaluasi ulang dari baris DI DALAM kunci (bukan cache, spes T-022a §1).
    const d = await bacaData(tx, g);
    const k = evaluasiCutoff(d, m.eksternal);
    // T-054: modal berubah antara port harga dan kunci ini → jangan putuskan atas modal basi.
    if (modalCutoffBasi(k, d, m.eksternal, slot.modalEfektif)) return { jenis: "BUTUH_EKSTERNAL" };
    switch (k.jenis) {
      case "DILEWATI":
        return { jenis: "DILEWATI" };
      case "MENUNGGU_TAGIHAN":
        return { jenis: "MENUNGGU_TAGIHAN" };
      case "BUTUH_EKSTERNAL":
        return { jenis: "BUTUH_EKSTERNAL" };
      case "BATAL_TANPA_TAGIHAN":
        return terapkanBatalTanpaTagihan(tx, g, k, m.sekarang);
      case "BATAL_KURANG_AKUN_LUNAS":
        return terapkanBatalKurangLunas(tx, g, d, k, m.sekarang);
      case "DITAHAN":
        return terapkanDitahan(tx, g, k, m.sekarang);
      case "KUNCI_HARGA":
        return terapkanKunciHarga(tx, g, d, k.hasil, slot, m.sekarang);
    }
  });
}

export function buatRepoCutoff(db: Db): RepoCutoff {
  return {
    async slotJatuhTempo(sekarang, batas) {
      const r = await db.execute<{ id: string; cut_off_pada: Date | string }>(sql`
        SELECT s.id, s.cut_off_pada FROM slot_kirim s
         WHERE s.status IN ('DIBUKA', 'DITUTUP') AND s.cut_off_pada <= ${sekarang}
           AND NOT EXISTS (SELECT 1 FROM job_run j
                            WHERE j.kunci = 'cutoff:' || s.id::text AND j.status = 'SELESAI')
         ORDER BY s.cut_off_pada, s.id LIMIT ${batas}`);
      return r.rows.map((s) => ({ id: s.id, cutOffPada: waktu(s.cut_off_pada) ?? sekarang }));
    },

    ambilLease: (kunci, pemegang, sekarang, leaseMs) =>
      ambilLeaseJob(db, kunci, pemegang, sekarang, leaseMs),

    async simpanCursor(kunci, pemegang, cursor) {
      await db.execute(sql`
        UPDATE job_run SET cursor = ${cursor}
         WHERE kunci = ${kunci} AND pemegang = ${pemegang} AND status = 'BERJALAN'`);
    },

    async daftarGrup(slotId, batas, setelahIdMentah = null) {
      // Kursor rusak (bukan UUID) → mulai dari awal, bukan galat.
      const setelahId =
        setelahIdMentah !== null && POLA_UUID.test(setelahIdMentah) ? setelahIdMentah : null;
      const r = await db.execute<{ id: string; gudang_id: string }>(sql`
        SELECT id, gudang_id FROM grup
         WHERE slot_kirim_id = ${slotId} AND status IN (${daftar(STATUS_GRUP_CUTOFF)})
           ${setelahId === null ? sql`` : sql`AND id > ${setelahId}`}
         ORDER BY id LIMIT ${batas}`);
      return r.rows.map((x) => ({ id: x.id, gudangId: x.gudang_id }));
    },

    evaluasi: (grupId) =>
      db.transaction(
        async (tx) => {
          const g = await barisGrup(tx, grupId, false);
          if (!g) return { jenis: "DILEWATI", status: "TIDAK_ADA" } as const;
          return evaluasiCutoff(await bacaData(tx, g));
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),

    terapkan: async (m) => {
      try {
        return await terapkanTx(db, m);
      } catch (e) {
        // Butir 2 audit: angka di luar batas aman (mis. total_rp invoice) bersifat permanen → DITAHAN,
        // bukan GALAT yang diulang tanpa akhir.
        if (!galatNominal(e)) throw e;
        return tandaiDitahan(db, m.grupId, "DATA_TIDAK_KONSISTEN", m.sekarang, {
          sumber: "GALAT_NOMINAL",
          kelas: e instanceof Error ? e.name : "GalatLain",
        });
      }
    },

    catatPercobaanGagal: (m) => catatPercobaanGagal(db, m),

    resetPercobaanGagal: (grupId) => resetPercobaanGagal(db, grupId),

    tutupSlot: (slotId, kunci, pemegang, sekarang) =>
      db.transaction(async (tx) => {
        // grup-grup slot (urut id) → slot → job_run (pembayaran.md §3.5: transaksi yang mengubah slot).
        await tx.execute(
          sql`SELECT id FROM grup WHERE slot_kirim_id = ${slotId} ORDER BY id FOR UPDATE`,
        );
        const s = await tx.execute<{ status: string }>(
          sql`SELECT status FROM slot_kirim WHERE id = ${slotId} FOR UPDATE`,
        );
        if (s.rows[0] === undefined || s.rows[0].status === "DIBATALKAN") return false;
        // Dibaca ulang SETELAH kunci slot: grup baru yang commit sebelum kunci slot ikut terlihat.
        const sisa = await tx.execute<{ n: number }>(sql`
          SELECT count(*)::int AS n FROM grup
           WHERE slot_kirim_id = ${slotId} AND status IN (${daftar(STATUS_GRUP_BELUM_SELESAI_CUTOFF)})`);
        if ((sisa.rows[0]?.n ?? 0) > 0) return false;
        const j = await tx.execute(sql`
          UPDATE job_run SET status = 'SELESAI', selesai_pada = ${sekarang}, lease_sampai = NULL
           WHERE kunci = ${kunci} AND status = 'BERJALAN' AND pemegang = ${pemegang}
           RETURNING kunci`);
        if (j.rows.length !== 1) return false;
        await tx.execute(sql`
          UPDATE slot_kirim SET status = 'DITUTUP', diubah_pada = ${sekarang}
           WHERE id = ${slotId} AND status IN ('DIBUKA', 'DITUTUP')`);
        return true;
      }),

    async klaimStokGrupLain(grupId, gudangId, skuIds) {
      if (skuIds.length === 0) return new Map();
      // CO-06: reservasi AKTIF grup lain (tagihan terbit, belum cut-off) + unit teralokasi grup
      // HARGA_TERKUNCI yang belum dipicking. Konservatif: lebih baik refund daripada menjual stok ganda.
      // T-052c: reservasi AKTIF pesanan individu (grup_id NULL; tagihan terbit / lunas / COD, belum dipicking)
      // ikut diklaim — sebelumnya terlewat oleh JOIN grup. Setelah picking individu diterima reservasinya
      // TERPAKAI dan tidak lagi dihitung (sama dengan grup yang sudah DIPROSES).
      const r = await db.execute<{ sku_id: string; qty: string }>(
        sqlKlaimGrupLain(grupId, gudangId, skuIds),
      );
      return new Map(r.rows.map((x) => [x.sku_id, angka(x.qty)]));
    },

    async stokLokalDanKlaim(grupId, gudangId, skuIds) {
      if (skuIds.length === 0) return new Map();
      // T-066: satu pernyataan = satu snapshot READ COMMITTED → `tersedia` dan klaim selalu konsisten
      // terhadap picking (yang mengubah keduanya dalam satu transaksi).
      const r = await db.execute<{ sku_id: string; tersedia: string; klaim: string }>(sql`
        WITH klaim AS (${sqlKlaimGrupLain(grupId, gudangId, skuIds)})
        SELECT s.sku_id, s.tersedia::text AS tersedia, COALESCE(k.qty, '0') AS klaim
          FROM stok_lokasi s LEFT JOIN klaim k ON k.sku_id = s.sku_id
         WHERE s.gudang_id = ${gudangId} AND s.sku_id IN (${daftar(skuIds)})`);
      return new Map(
        r.rows.map((x) => [x.sku_id, { tersedia: angka(x.tersedia), klaim: angka(x.klaim) }]),
      );
    },
  };
}
