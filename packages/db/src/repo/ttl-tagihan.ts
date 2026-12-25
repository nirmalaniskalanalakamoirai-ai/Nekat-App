// Repositori job TTL tagihan J-01 (T-033a, port `RepoTtl`). Spesifikasi: docs/spec/T-033a-ttl-tagihan.md,
// docs/flow/pembayaran.md §4.1 I4, §7, §8.2; docs/spec/T-010-notifikasi-job.md J-01.
//
// URUTAN KUNCI `kedaluwarsakan` (pembayaran.md §3.5 butir 5, sama arah dengan J-05 & webhook T-030):
//   grup FOR UPDATE → reservasi_stok grup (posisi "stok SKU", urut id) → peserta_grup FOR UPDATE (urut id)
//   → semua invoice grup FOR UPDATE (urut id) → pembayaran invoice FOR UPDATE (urut id)
//   → UPDATE status pembayaran & invoice → KEDALUWARSA (R2: SEBELUM akun/akun_saldo; keputusan lintas
//     branch: aturan/kuota promo yang dipicu perubahan status invoice — trigger 0013 T-032 — dikunci
//     setelah invoice/pembayaran dan sebelum akun FOR SHARE / akun_saldo)
//   → kunciLedgerBatch: akun FOR SHARE → akun_saldo FOR UPDATE (urut id; invoice dikunci ulang = no-op).
// `slot_kirim` tidak dikunci (transaksi ini tidak mengubah slot; dibaca tanpa kunci untuk masa basi WA).
// Webhook PAID (T-030 `terapkan`) juga mulai dari kunci grup → keduanya berserial per grup: yang datang
// belakangan melihat status terbaru (invoice LUNAS → J-01 DILEWATI; pembayaran KEDALUWARSA → LUNAS_TERLAMBAT).
//
// T-051 (K-57): invoice INDIVIDU (grup_id NULL): reservasi_stok invoice (posisi "stok SKU", urut id) →
//   invoice FOR UPDATE → pembayaran FOR UPDATE → UPDATE status → kunciLedgerBatch (akun → akun_saldo).
//   Tanpa peserta & evaluasi grup. Invoice COD TIDAK PERNAH disentuh (sapuan, ringkasan, dan transaksi ini
//   memfilter `metode_bayar = 'COD'`; §7 langkah 1). T-053a: WA `individu_tagihan_kedaluwarsa(_poin)` ke pembayar
//   (kunci per tagihan, payload tanpa grupId).
// Idempotensi: update bersyarat (invoice/pembayaran `WHERE status = asal`, peserta MENUNGGU_BAYAR), ledger
// `saldo-balik:{invoice_id}` (T-021), outbox `wa:tagihan_kedaluwarsa:…` & `batal-xendit:…` (UK), tinjauan
// (unik terbuka). Evaluasi grup memakai fungsi T-023 (`batalkanGrupKurangLunasDalamTx`) di savepoint: galat
// di sana tidak membatalkan kedaluwarsa (J-05 tetap mengevaluasi grup saat cut-off).
import {
  BASI_WA_INDIVIDU_JAM,
  KUNCI_KONFIG_TTL,
  kunciWaIndividuKedaluwarsa,
  kunciWaKedaluwarsa,
  payloadWaIndividu,
  templateWaKedaluwarsaIndividu,
  type GrupTertahan,
  type HasilGrupSetelahTtl,
  type HasilKedaluwarsakan,
  type PencatatAlert,
  type RepoTtl,
  type StatusPembayaran,
  type StatusTagihan,
} from "@nekat/domain";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { antreanTinjauan, logAudit, outbox } from "../skema/index.js";
import { ambilLeaseJob, batalkanGrupKurangLunasDalamTx } from "./cutoff-grup.js";
import { kunciBatalXendit } from "./konfirmasi-pembayaran.js";
import { kembalikanSaldoInvoice, kunciLedgerBatch, type Tx } from "./ledger-saldo.js";

const JAM_MS = 3_600_000;
/** Basi WA-03/03s: cut-off + 24 jam (T-010 §2.1). */
const BASI_WA_KEDALUWARSA_JAM = 24;

const daftar = (xs: readonly string[]) =>
  sql.join(
    xs.map((x) => sql`${x}`),
    sql`, `,
  );

const waktu = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;

/**
 * Teks bigint PG → number; rusak / di luar batas aman → NaN (tidak pernah dipotong diam-diam). Domain
 * menolak NaN: tagihan tidak disentuh + alert `TTL_DATA_TIDAK_KONSISTEN` sekali per tagihan (R2).
 */
function angkaAman(v: unknown): number {
  const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
  if (!/^-?\d+$/.test(s)) return Number.NaN;
  const b = BigInt(s);
  if (b > BigInt(Number.MAX_SAFE_INTEGER) || b < BigInt(Number.MIN_SAFE_INTEGER)) return Number.NaN;
  return Number(b);
}

export interface OpsiRepoTtl {
  /**
   * `SET LOCAL lock_timeout` transaksi kedaluwarsa (ms, R3). Habis → `KUNCI_SIBUK` (diulang run berikutnya),
   * bukan galat data. Kosong = bawaan server.
   */
  readonly lockTimeoutMs?: number;
}

// Kuota promo TIDAK lewat port: kuota promo dilepas trigger 0013 (T-032) di transaksi yang sama saat
// status invoice → KEDALUWARSA. Port `lepasKuotaDiskon` (`OpsiRepoTtl`) putaran awal dihapus (R2).

interface PenerimaWa {
  readonly akunId: string;
  readonly template: "tagihan_kedaluwarsa" | "tagihan_kedaluwarsa_poin";
  readonly nominalRp: number;
}

/**
 * WA-03s ke pembayar bila poin kembali, selain itu WA-03; anggota lain tagihan gabungan (mode HOST) selalu
 * WA-03. Hanya akun AKTIF (akun beku/dihapus tidak menerima WA, T-010 §2.1).
 */
export function penerimaWaKedaluwarsa(m: {
  readonly pembayarAkunId: string;
  readonly akunDikeluarkan: readonly string[];
  readonly akunAktif: ReadonlySet<string>;
  readonly saldoBalikRp: number;
}): PenerimaWa[] {
  const hasil: PenerimaWa[] = [];
  if (m.akunAktif.has(m.pembayarAkunId)) {
    hasil.push({
      akunId: m.pembayarAkunId,
      template: m.saldoBalikRp > 0 ? "tagihan_kedaluwarsa_poin" : "tagihan_kedaluwarsa",
      nominalRp: m.saldoBalikRp,
    });
  }
  for (const akunId of [...new Set(m.akunDikeluarkan)].sort()) {
    if (akunId === m.pembayarAkunId || !m.akunAktif.has(akunId)) continue;
    hasil.push({ akunId, template: "tagihan_kedaluwarsa", nominalRp: 0 });
  }
  return hasil;
}

async function tulisWaKedaluwarsa(
  tx: Tx,
  m: {
    readonly invoiceId: string;
    readonly grupId: string;
    readonly penerima: readonly PenerimaWa[];
    readonly basi: Date;
    readonly sekarang: Date;
  },
): Promise<void> {
  for (const p of m.penerima) {
    // Payload tanpa nomor HP/nama (T-010 §1.1); pengirim mengambil nomor saat kirim.
    await tx
      .insert(outbox)
      .values({
        grupId: m.grupId,
        jenis: "WA",
        kunciIdempotensi: kunciWaKedaluwarsa(m.invoiceId, p.akunId),
        payload: {
          template: p.template,
          versi: 1,
          peristiwa: "TAGIHAN_KEDALUWARSA",
          // T-035: WA-03/03s kritis (T-010 §1.4 kolom Krit.) — prioritas klaim pengirim.
          kritis: true,
          akunId: p.akunId,
          ref: { jenis: "invoice", id: m.invoiceId },
          parameter: { grupId: m.grupId, invoiceId: m.invoiceId, nominalRp: p.nominalRp },
        },
        kirimSetelah: m.sekarang,
        kedaluwarsaPesan: m.basi,
      })
      .onConflictDoNothing({ target: outbox.kunciIdempotensi });
  }
}

/** SQLSTATE 55P03 (lock_not_available) di rantai `cause` (Drizzle membungkus galat pg). */
function kunciHabisWaktu(e: unknown): boolean {
  let x: unknown = e;
  for (let i = 0; i < 5 && x instanceof Error; i++) {
    if ((x as Error & { code?: unknown }).code === "55P03") return true;
    x = x.cause;
  }
  return false;
}

async function kedaluwarsakanTx(
  db: Db,
  m: Parameters<RepoTtl["kedaluwarsakan"]>[0],
  opsi: OpsiRepoTtl,
): Promise<HasilKedaluwarsakan> {
  try {
    return await kedaluwarsakanDalamTx(db, m, opsi);
  } catch (e) {
    if (kunciHabisWaktu(e)) return { jenis: "KUNCI_SIBUK" };
    throw e;
  }
}

function kedaluwarsakanDalamTx(
  db: Db,
  m: Parameters<RepoTtl["kedaluwarsakan"]>[0],
  opsi: OpsiRepoTtl,
): Promise<HasilKedaluwarsakan> {
  return db.transaction(async (tx): Promise<HasilKedaluwarsakan> => {
    const lt = opsi.lockTimeoutMs;
    if (lt !== undefined) {
      if (!Number.isSafeInteger(lt) || lt <= 0) throw new Error("lockTimeoutMs tidak valid");
      await tx.execute(sql.raw(`SET LOCAL lock_timeout = ${String(lt)}`));
    }
    // grup_id & metode_bayar invoice tidak pernah berubah (trigger 0022): aman dibaca sebelum mengunci.
    const ref = await tx.execute<{ grup_id: string | null; metode_bayar: string }>(
      sql`SELECT grup_id, metode_bayar FROM invoice WHERE id = ${m.invoiceId}`,
    );
    const baris = ref.rows[0];
    if (baris === undefined) return { jenis: "DILEWATI", status: "TIDAK_ADA" };
    if (baris.metode_bayar === "COD") return { jenis: "DILEWATI", status: "COD" };
    const grupId = baris.grup_id;
    if (grupId === null) return kedaluwarsakanIndividu(tx, m);

    // 1. grup
    const gr = await tx.execute<{ status: string; slot_kirim_id: string }>(
      sql`SELECT status, slot_kirim_id FROM grup WHERE id = ${grupId} FOR UPDATE`,
    );
    const g = gr.rows[0];
    if (!g) throw new Error("grup tidak ditemukan");
    // 2. reservasi stok grup (posisi "stok SKU")
    await tx.execute(sql`
      SELECT r.id FROM reservasi_stok r
        JOIN baris_invoice b ON b.id = r.baris_invoice_id
        JOIN invoice i ON i.id = b.invoice_id
       WHERE i.grup_id = ${grupId} ORDER BY r.id FOR UPDATE OF r`);
    // 3. peserta grup
    const ps = await tx.execute<{ id: string; akun_id: string }>(
      sql`SELECT id, akun_id FROM peserta_grup WHERE grup_id = ${grupId} ORDER BY id FOR UPDATE`,
    );
    // 4. semua invoice grup (evaluasi grup batal butuh semuanya), urut id
    const invs = await tx.execute<{
      id: string;
      status: string;
      pembayar_akun_id: string;
      kedaluwarsa_pada: Date | string;
    }>(sql`
      SELECT id, status, pembayar_akun_id, kedaluwarsa_pada FROM invoice
       WHERE grup_id = ${grupId} ORDER BY id FOR UPDATE`);
    // 5. pembayaran invoice ini
    const bayar = await tx.execute<{ id: string; status: string; xendit_ref: string | null }>(sql`
      SELECT id, status, xendit_ref FROM pembayaran
       WHERE invoice_id = ${m.invoiceId} ORDER BY id FOR UPDATE`);

    // Keputusan dari baris DI DALAM kunci.
    const inv = invs.rows.find((i) => i.id === m.invoiceId);
    if (!inv) throw new Error("invoice hilang di dalam kunci");
    if ((inv.status as StatusTagihan) !== "DITERBITKAN") {
      return { jenis: "DILEWATI", status: inv.status };
    }
    const kedaluwarsa = waktu(inv.kedaluwarsa_pada);
    if (
      kedaluwarsa === null ||
      m.sekarang.getTime() < kedaluwarsa.getTime() + m.tenggangDetik * 1_000
    ) {
      return { jenis: "BELUM_WAKTUNYA" };
    }
    const statusBayar = bayar.rows.map((b) => b.status as StatusPembayaran);
    if (statusBayar.includes("NOMINAL_TIDAK_COCOK")) return { jenis: "TINJAUAN_NOMINAL" };
    if (statusBayar.includes("LUNAS")) {
      // Invarian: pembayaran LUNAS ⇒ invoice LUNAS (transaksi I3 yang sama). Gagal tertutup.
      throw new Error("pembayaran LUNAS pada invoice DITERBITKAN");
    }
    const diperiksa = new Set(m.diperiksa);
    const menunggu = bayar.rows.filter((b) => b.status === "MENUNGGU");
    if (menunggu.some((b) => !diperiksa.has(b.id))) return { jenis: "PERLU_ULANG" };

    // Efek (I4, §7 langkah 5).
    if (menunggu.length > 0) {
      const r = await tx.execute(sql`
        UPDATE pembayaran SET status = 'KEDALUWARSA'
         WHERE id IN (${daftar(menunggu.map((b) => b.id))}) AND status = 'MENUNGGU'`);
      if (r.rowCount !== menunggu.length) throw new Error("transisi pembayaran tidak berlaku");
    }
    const ri = await tx.execute(sql`
      UPDATE invoice SET status = 'KEDALUWARSA'
       WHERE id = ${m.invoiceId} AND status = 'DITERBITKAN'`);
    if (ri.rowCount !== 1) throw new Error("invoice tidak DITERBITKAN di dalam kunci");
    // Kuota promo tagihan ini dilepas trigger 0013 (T-032) oleh UPDATE di atas, transaksi yang sama.

    // 6. akun FOR SHARE → akun_saldo (sekaligus, urut id; invoice dikunci ulang = no-op). Sesudah
    // perubahan status invoice/pembayaran (urutan R2), sebelum ledger.
    await kunciLedgerBatch(tx, {
      invoiceIds: invs.rows.map((i) => i.id),
      akunIds: [...ps.rows.map((p) => p.akun_id), ...invs.rows.map((i) => i.pembayar_akun_id)],
    });

    // SALDO_BALIK (T-021): nominal & akun dari entri debit:{invoice_id}, kunci saldo-balik:{invoice_id}.
    const sb = await kembalikanSaldoInvoice(tx, { invoiceId: m.invoiceId });
    let saldoBalikRp = 0;
    let saldoBalikDitahan = false;
    if (sb.ok) {
      if (!sb.duplikat) saldoBalikRp = sb.jumlahRp;
    } else {
      // Akun pembayar dihapus (K-35): dana tidak hilang, admin memutuskan (kunci sama saat dilepas).
      saldoBalikDitahan = true;
      await tx
        .insert(antreanTinjauan)
        .values({
          jenis: "DANA_DITAHAN",
          entitasJenis: "invoice",
          entitasId: m.invoiceId,
          data: { jenis: "SALDO_BALIK", kode: sb.kode, sumber: "TTL" },
        })
        .onConflictDoNothing();
    }

    // Reservasi stok baris invoice ini → DILEPAS (trigger 0010 mengizinkan AKTIF → DILEPAS pada invoice final).
    await tx.execute(sql`
      UPDATE reservasi_stok SET status = 'DILEPAS', selesai_pada = ${m.sekarang}
       WHERE status = 'AKTIF'
         AND baris_invoice_id IN (SELECT id FROM baris_invoice WHERE invoice_id = ${m.invoiceId})`);

    // Peserta tagihan ini (invoice_peserta aktif) MENUNGGU_BAYAR → DIKELUARKAN (K-12).
    const keluar = await tx.execute<{ id: string; akun_id: string }>(sql`
      UPDATE peserta_grup p SET status = 'DIKELUARKAN', dikeluarkan_pada = ${m.sekarang},
             diubah_pada = ${m.sekarang}
        FROM invoice_peserta ip
       WHERE ip.peserta_id = p.id AND ip.invoice_id = ${m.invoiceId} AND ip.aktif
         AND p.status = 'MENUNGGU_BAYAR'
      RETURNING p.id, p.akun_id`);

    // Tagihan gateway yang gagal ditutup → outbox (rekonsiliasi J-12 mencoba lagi, X-05).
    for (const t of m.gagalDitutup) {
      await tx
        .insert(outbox)
        .values({
          jenis: "BATAL_PEMBAYARAN_XENDIT",
          // xenditRef null (R1): gateway menjawab "tidak ada" secara pasti; rekonsiliasi mencari ulang
          // berdasarkan reference_id (= pembayaran.id) dan menutup bila tagihan muncul belakangan.
          kunciIdempotensi: kunciBatalXendit(t.pembayaranId, t.xenditRef ?? "tanpa-ref"),
          payload: {
            pembayaranId: t.pembayaranId,
            xenditRef: t.xenditRef,
            alasan: t.xenditRef === null ? "TTL_TANPA_REF" : "TTL",
          },
          kirimSetelah: m.sekarang,
        })
        .onConflictDoNothing({ target: outbox.kunciIdempotensi });
    }

    // WA-03/03s (T-010 §2.1), basi = cut-off + 24 jam.
    const akunWa = [inv.pembayar_akun_id, ...keluar.rows.map((p) => p.akun_id)];
    const aktif = new Set(
      (
        await tx.execute<{ id: string }>(sql`
          SELECT id FROM akun WHERE id IN (${daftar(akunWa)}) AND status = 'AKTIF'`)
      ).rows.map((a) => a.id),
    );
    const slot = await tx.execute<{ cut_off_pada: Date | string }>(
      sql`SELECT cut_off_pada FROM slot_kirim WHERE id = ${g.slot_kirim_id}`,
    );
    const cutOff = waktu(slot.rows[0]?.cut_off_pada) ?? m.sekarang;
    const basiDasar = cutOff.getTime() > m.sekarang.getTime() ? cutOff : m.sekarang;
    await tulisWaKedaluwarsa(tx, {
      invoiceId: m.invoiceId,
      grupId,
      penerima: penerimaWaKedaluwarsa({
        pembayarAkunId: inv.pembayar_akun_id,
        akunDikeluarkan: keluar.rows.map((p) => p.akun_id),
        akunAktif: aktif,
        saldoBalikRp,
      }),
      basi: new Date(basiDasar.getTime() + BASI_WA_KEDALUWARSA_JAM * JAM_MS),
      sekarang: m.sekarang,
    });

    await tx.insert(logAudit).values({
      jenis: "TTL_TAGIHAN_KEDALUWARSA",
      aktor: "SISTEM",
      refJenis: "invoice",
      refId: m.invoiceId,
      data: {
        grupId,
        pembayaranKedaluwarsa: menunggu.length,
        pesertaDikeluarkan: keluar.rows.length,
        saldoBalikRp,
        saldoBalikDitahan,
        gagalDitutup: m.gagalDitutup.length,
      },
    });

    // Evaluasi grup (K-12) dengan fungsi T-023, di savepoint: galat di sini tidak membatalkan kedaluwarsa.
    let grup: HasilGrupSetelahTtl;
    if (g.status !== "TAGIHAN_TERBIT") {
      grup = { jenis: "DILEWATI" };
    } else if (invs.rows.some((i) => i.id !== m.invoiceId && i.status === "DITERBITKAN")) {
      grup = { jenis: "MENUNGGU_CUTOFF" };
    } else {
      try {
        grup = await tx.transaction((sp) => batalkanGrupKurangLunasDalamTx(sp, grupId, m.sekarang));
      } catch (e) {
        const kelas = e instanceof Error ? e.name : "GalatLain";
        grup = { jenis: "GAGAL", kelas };
        await tx.insert(logAudit).values({
          jenis: "TTL_EVALUASI_GRUP_GAGAL",
          aktor: "SISTEM",
          refJenis: "grup",
          refId: grupId,
          data: { invoiceId: m.invoiceId, kelas },
        });
      }
    }
    if (grup.jenis === "BATAL") {
      await tx.insert(logAudit).values({
        jenis: "TTL_GRUP_BATAL",
        aktor: "SISTEM",
        refJenis: "grup",
        refId: grupId,
        data: { invoiceId: m.invoiceId, refundRp: grup.refundRp, danaDitahan: grup.danaDitahan },
      });
    }

    return {
      jenis: "KEDALUWARSA",
      grupId,
      saldoBalikRp,
      saldoBalikDitahan,
      pesertaDikeluarkan: keluar.rows.length,
      grup,
    };
  });
}

/**
 * I4 untuk invoice INDIVIDU ber-metode XENDIT (T-051). Urutan kunci: reservasi_stok invoice → invoice →
 * pembayaran → [UPDATE status] → kunciLedgerBatch (akun FOR SHARE → akun_saldo). Keputusan dari baris di
 * dalam kunci, sama dengan jalur grup (`PERLU_ULANG` bila ada pembayaran MENUNGGU yang belum diperiksa).
 */
async function kedaluwarsakanIndividu(
  tx: Tx,
  m: Parameters<RepoTtl["kedaluwarsakan"]>[0],
): Promise<HasilKedaluwarsakan> {
  await tx.execute(sql`
    SELECT r.id FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
     WHERE b.invoice_id = ${m.invoiceId} ORDER BY r.id FOR UPDATE OF r`);
  const ir = await tx.execute<{
    status: string;
    metode_bayar: string;
    pembayar_akun_id: string;
    kedaluwarsa_pada: Date | string | null;
  }>(sql`
    SELECT status, metode_bayar, pembayar_akun_id, kedaluwarsa_pada FROM invoice
     WHERE id = ${m.invoiceId} FOR UPDATE`);
  const inv = ir.rows[0];
  if (!inv) throw new Error("invoice hilang di dalam kunci");
  if (inv.metode_bayar === "COD") return { jenis: "DILEWATI", status: "COD" };
  const bayar = await tx.execute<{ id: string; status: string }>(sql`
    SELECT id, status FROM pembayaran WHERE invoice_id = ${m.invoiceId} ORDER BY id FOR UPDATE`);
  if ((inv.status as StatusTagihan) !== "DITERBITKAN") {
    return { jenis: "DILEWATI", status: inv.status };
  }
  const kedaluwarsa = waktu(inv.kedaluwarsa_pada);
  if (
    kedaluwarsa === null ||
    m.sekarang.getTime() < kedaluwarsa.getTime() + m.tenggangDetik * 1_000
  ) {
    return { jenis: "BELUM_WAKTUNYA" };
  }
  const statusBayar = bayar.rows.map((b) => b.status as StatusPembayaran);
  if (statusBayar.includes("NOMINAL_TIDAK_COCOK")) return { jenis: "TINJAUAN_NOMINAL" };
  if (statusBayar.includes("LUNAS")) throw new Error("pembayaran LUNAS pada invoice DITERBITKAN");
  const diperiksa = new Set(m.diperiksa);
  const menunggu = bayar.rows.filter((b) => b.status === "MENUNGGU");
  if (menunggu.some((b) => !diperiksa.has(b.id))) return { jenis: "PERLU_ULANG" };

  if (menunggu.length > 0) {
    const r = await tx.execute(sql`
      UPDATE pembayaran SET status = 'KEDALUWARSA'
       WHERE id IN (${daftar(menunggu.map((b) => b.id))}) AND status = 'MENUNGGU'`);
    if (r.rowCount !== menunggu.length) throw new Error("transisi pembayaran tidak berlaku");
  }
  const ri = await tx.execute(sql`
    UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = ${m.invoiceId} AND status = 'DITERBITKAN'`);
  if (ri.rowCount !== 1) throw new Error("invoice tidak DITERBITKAN di dalam kunci");

  await kunciLedgerBatch(tx, { invoiceIds: [m.invoiceId], akunIds: [inv.pembayar_akun_id] });
  const sb = await kembalikanSaldoInvoice(tx, { invoiceId: m.invoiceId });
  let saldoBalikRp = 0;
  let saldoBalikDitahan = false;
  if (sb.ok) {
    if (!sb.duplikat) saldoBalikRp = sb.jumlahRp;
  } else {
    saldoBalikDitahan = true;
    await tx
      .insert(antreanTinjauan)
      .values({
        jenis: "DANA_DITAHAN",
        entitasJenis: "invoice",
        entitasId: m.invoiceId,
        data: { jenis: "SALDO_BALIK", kode: sb.kode, sumber: "TTL" },
      })
      .onConflictDoNothing();
  }
  await tx.execute(sql`
    UPDATE reservasi_stok SET status = 'DILEPAS', selesai_pada = ${m.sekarang}
     WHERE status = 'AKTIF'
       AND baris_invoice_id IN (SELECT id FROM baris_invoice WHERE invoice_id = ${m.invoiceId})`);
  for (const t of m.gagalDitutup) {
    await tx
      .insert(outbox)
      .values({
        jenis: "BATAL_PEMBAYARAN_XENDIT",
        kunciIdempotensi: kunciBatalXendit(t.pembayaranId, t.xenditRef ?? "tanpa-ref"),
        payload: {
          pembayaranId: t.pembayaranId,
          xenditRef: t.xenditRef,
          alasan: t.xenditRef === null ? "TTL_TANPA_REF" : "TTL",
        },
        kirimSetelah: m.sekarang,
      })
      .onConflictDoNothing({ target: outbox.kunciIdempotensi });
  }
  // T-053a (IND-06): WA ke pembayar; poin kembali > 0 → varian `_poin` (satu kunci untuk keduanya). Akun tidak
  // AKTIF disaring pengirim (PENERIMA_TIDAK_AKTIF), sama dengan jalur lain.
  await tx
    .insert(outbox)
    .values({
      jenis: "WA",
      kunciIdempotensi: kunciWaIndividuKedaluwarsa(m.invoiceId, inv.pembayar_akun_id),
      payload: payloadWaIndividu({
        template: templateWaKedaluwarsaIndividu(saldoBalikRp),
        peristiwa: "PESANAN_INDIVIDU_KEDALUWARSA",
        akunId: inv.pembayar_akun_id,
        ref: { jenis: "invoice", id: m.invoiceId },
        invoiceId: m.invoiceId,
        nominalRp: saldoBalikRp,
      }),
      kirimSetelah: m.sekarang,
      kedaluwarsaPesan: new Date(m.sekarang.getTime() + BASI_WA_INDIVIDU_JAM * JAM_MS),
    })
    .onConflictDoNothing({ target: outbox.kunciIdempotensi });
  await tx.insert(logAudit).values({
    jenis: "TTL_TAGIHAN_KEDALUWARSA",
    aktor: "SISTEM",
    refJenis: "invoice",
    refId: m.invoiceId,
    data: {
      grupId: null,
      jenisPesanan: "INDIVIDU",
      pembayaranKedaluwarsa: menunggu.length,
      pesertaDikeluarkan: 0,
      saldoBalikRp,
      saldoBalikDitahan,
      gagalDitutup: m.gagalDitutup.length,
    },
  });
  return {
    jenis: "KEDALUWARSA",
    grupId: null,
    saldoBalikRp,
    saldoBalikDitahan,
    pesertaDikeluarkan: 0,
    grup: { jenis: "DILEWATI" },
  };
}

export function buatRepoTtl(db: Db, opsi: OpsiRepoTtl = {}): RepoTtl {
  return {
    async konfigurasi() {
      // Dibaca sebagai teks lalu JSON.parse sekali: kolom jsonb Drizzle mem-parse ulang string, sehingga
      // nilai jsonb "30" (teks) akan lolos sebagai angka. Di sini teks tetap teks → ditolak (gagal tertutup).
      const r = await db.execute<{ kunci: string; nilai: string | null }>(sql`
        SELECT kunci, nilai::text AS nilai FROM konfigurasi
         WHERE kunci IN (${daftar(Object.values(KUNCI_KONFIG_TTL))})`);
      const peta = new Map(
        r.rows.map((b) => [b.kunci, b.nilai === null ? null : (JSON.parse(b.nilai) as unknown)]),
      );
      return {
        ttlMenit: peta.get(KUNCI_KONFIG_TTL.ttlMenit),
        tenggangDetik: peta.get(KUNCI_KONFIG_TTL.tenggangDetik),
      };
    },

    async sapuJatuhTempo(sekarang, tenggangDetik, batas) {
      // Indeks invoice_kedaluwarsa_non_cod_idx (status, kedaluwarsa_pada) WHERE DITERBITKAN AND bukan COD
      // (M-01, migrasi 0022). Invoice COD tidak pernah disapu (§7).
      const batasWaktu = new Date(sekarang.getTime() - tenggangDetik * 1_000);
      const r = await db.execute<{ id: string; kedaluwarsa_pada: Date | string }>(sql`
        SELECT i.id, i.kedaluwarsa_pada FROM invoice i
          LEFT JOIN job_run j ON j.kunci = 'ttl:' || i.id::text
         WHERE i.status = 'DITERBITKAN' AND i.metode_bayar <> 'COD'
           AND i.kedaluwarsa_pada <= ${batasWaktu}
           AND NOT EXISTS (SELECT 1 FROM pembayaran p
                            WHERE p.invoice_id = i.id AND p.status = 'NOMINAL_TIDAK_COCOK')
         -- R1: belum pernah dicoba lebih dulu, lalu percobaan terakhir paling lama (pola kursor T-023):
         -- tagihan yang GET-nya terus gagal tidak memenuhi batas sapuan dan memblokir yang lain.
         ORDER BY j.diubah_pada ASC NULLS FIRST, i.kedaluwarsa_pada, i.id LIMIT ${batas}`);
      return r.rows.map((x) => ({
        invoiceId: x.id,
        kedaluwarsaPada: waktu(x.kedaluwarsa_pada) ?? sekarang,
      }));
    },

    async ringkasan(invoiceId) {
      const r = await db.execute<{
        id: string;
        grup_id: string | null;
        metode_bayar: string;
        status: string;
        kedaluwarsa_pada: Date | string | null;
      }>(sql`
        SELECT id, grup_id, metode_bayar, status, kedaluwarsa_pada FROM invoice WHERE id = ${invoiceId}`);
      const i = r.rows[0];
      if (!i) return null;
      const p = await db.execute<{
        id: string;
        metode: string;
        kanal: string | null;
        jumlah_rp: string;
        status: string;
        xendit_ref: string | null;
      }>(sql`
        SELECT id, metode, kanal, jumlah_rp::text AS jumlah_rp, status, xendit_ref
          FROM pembayaran WHERE invoice_id = ${invoiceId} ORDER BY id`);
      return {
        invoiceId: i.id,
        grupId: i.grup_id,
        cod: i.metode_bayar === "COD",
        status: i.status as StatusTagihan,
        kedaluwarsaPada: waktu(i.kedaluwarsa_pada) ?? new Date(0),
        pembayaran: p.rows.map((b) => ({
          id: b.id,
          metode: b.metode as "QRIS" | "VA",
          kanal: b.kanal,
          jumlahRp: angkaAman(b.jumlah_rp),
          status: b.status as StatusPembayaran,
          xenditRef: b.xendit_ref,
        })),
      };
    },

    ambilLease: (kunci, pemegang, sekarang, leaseMs) =>
      ambilLeaseJob(db, kunci, pemegang, sekarang, leaseMs),

    async akhiriLease(kunci, pemegang, sekarang, hasil) {
      if (hasil === "SELESAI") {
        await db.execute(sql`
          UPDATE job_run SET status = 'SELESAI', selesai_pada = ${sekarang}, lease_sampai = NULL
           WHERE kunci = ${kunci} AND pemegang = ${pemegang} AND status = 'BERJALAN'`);
      } else {
        // Lease dibuka: lease_sampai sedikit sebelum `sekarang` (ambil alih memakai `lease_sampai < sekarang`).
        await db.execute(sql`
          UPDATE job_run SET lease_sampai = ${new Date(sekarang.getTime() - 1)}
           WHERE kunci = ${kunci} AND pemegang = ${pemegang} AND status = 'BERJALAN'`);
      }
    },

    kedaluwarsakan: (m) => kedaluwarsakanTx(db, m, opsi),

    async grupTertahan(sekarang, tenggangDetik, batasMenit, batas) {
      const ambang = new Date(sekarang.getTime() - tenggangDetik * 1_000 - batasMenit * 60_000);
      const r = await db.execute<{
        id: string;
        status: string;
        alasan_status: string | null;
        cut_off_pada: Date | string;
        menunggu_tagihan: boolean;
      }>(sql`
        SELECT g.id, g.status, g.alasan_status, s.cut_off_pada,
               (EXISTS (SELECT 1 FROM invoice i WHERE i.grup_id = g.id AND i.status = 'DITERBITKAN')
                OR EXISTS (SELECT 1 FROM peserta_grup p
                            WHERE p.grup_id = g.id AND p.status = 'MENUNGGU_BAYAR')) AS menunggu_tagihan
          FROM grup g JOIN slot_kirim s ON s.id = g.slot_kirim_id
         WHERE g.status IN ('DIBUKA', 'AKTIF', 'TAGIHAN_TERBIT', 'CUT_OFF', 'DITAHAN')
           AND s.cut_off_pada <= ${ambang}
         ORDER BY s.cut_off_pada, g.id LIMIT ${batas}`);
      return r.rows.map((x): GrupTertahan => ({
        grupId: x.id,
        status: x.status,
        alasan:
          x.status === "DITAHAN"
            ? "DITAHAN"
            : x.status === "TAGIHAN_TERBIT" && x.menunggu_tagihan
              ? "MENUNGGU_TAGIHAN"
              : "BELUM_FINAL",
        // Kode alasan tahan (teks bebas dibatasi agar log alert tetap ringkas; tanpa PII — kode sistem).
        alasanTahan: x.status === "DITAHAN" ? (x.alasan_status?.slice(0, 100) ?? null) : null,
        cutOffPada: waktu(x.cut_off_pada) ?? sekarang,
      }));
    },
  };
}

/**
 * Pencatat alert (T-010 §4.3) tanpa tabel baru: satu baris `log_audit` `ALERT_{kode}` per (ref, jendela),
 * diserialkan `pg_advisory_xact_lock` atas kunci alert sehingga dua worker tidak mencatat ganda.
 * TODO(T-041): pindah ke `alert_operasional` (UK kode, ref, jam_WIB) saat tabel itu dibuat (TT-05).
 */
export function buatPencatatAlert(db: Db): PencatatAlert {
  return (a) =>
    db.transaction(async (tx) => {
      const jenis = `ALERT_${a.kode}`;
      const agregat = a.jendelaAgregat;
      // Mode agregat (R3): satu kunci per kode, sehingga rincian & alert global berserial.
      const kunci = agregat === undefined ? `${jenis}:${a.refJenis}:${a.ref}` : `${jenis}:agregat`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${kunci}, 0))`);
      const ada = await tx.execute(sql`
        SELECT 1 FROM log_audit
         WHERE ref_jenis = ${a.refJenis} AND ref_id = ${a.ref} AND jenis = ${jenis}
           AND data->>'jendela' = ${a.jendela}
         LIMIT 1`);
      if (ada.rows.length === 0) {
        await tx.insert(logAudit).values({
          jenis,
          aktor: "SISTEM",
          refJenis: a.refJenis,
          refId: a.ref,
          data: {
            kode: a.kode,
            jendela: a.jendela,
            ...(agregat === undefined ? {} : { jendelaAgregat: agregat }),
            ...(a.data ?? {}),
          },
        });
      }
      if (agregat === undefined) return ada.rows.length === 0;
      // Alert global: sekali per (kode, jendelaAgregat), membawa jumlah ref saat itu. Rincian per ref hanya
      // menjadi baris log_audit di atas (log warn di pemanggil), bukan alert error tersendiri.
      const global = await tx.execute(sql`
        SELECT 1 FROM log_audit
         WHERE ref_jenis = 'global' AND ref_id = ${a.kode} AND jenis = ${jenis}
           AND data->>'jendela' = ${agregat}
         LIMIT 1`);
      if (global.rows.length > 0) return false;
      const n = await tx.execute<{ n: number }>(sql`
        SELECT count(DISTINCT ref_id)::int AS n FROM log_audit
         WHERE jenis = ${jenis} AND ref_jenis <> 'global' AND data->>'jendelaAgregat' = ${agregat}`);
      await tx.insert(logAudit).values({
        jenis,
        aktor: "SISTEM",
        refJenis: "global",
        refId: a.kode,
        data: { kode: a.kode, jendela: agregat, jumlahRef: n.rows[0]?.n ?? 1 },
      });
      return true;
    });
}
