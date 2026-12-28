// Repositori "anggota minta batal" setelah slot dibatalkan operasional (T-067, AG-09; F-21 langkah 4).
// Aturan murni: @nekat/domain `minta-batal.ts`. Migrasi 0031 (`pindah_slot_grup`, `batal_peserta_slot`).
//
// URUTAN KUNCI (pembayaran.md §3.5; sama dengan transaksi grup lain sehingga tidak ada siklus dengan cut-off /
// tutup slot / batal slot F-21 / picking diterima, yang semuanya mengunci grup LEBIH DULU):
//   grup FOR UPDATE → slot_kirim (slot grup sekarang) FOR SHARE → reservasi_stok baris peserta FOR UPDATE (posisi
//   "stok SKU", urut id) → peserta_grup FOR UPDATE → kunciLedgerBatch: invoice FOR UPDATE → akun pembayar FOR SHARE
//   → akun_saldo FOR UPDATE → outbox PICKING terakhir grup FOR UPDATE. Data uang (baris & kredit) dibaca SETELAH kunci invoice: semua penulis kredit
//   mengunci invoice lebih dulu, jadi nominal yang dihitung final untuk transaksi ini.
// Idempotensi berlapis: (1) baris `batal_peserta_slot` UNIK per peserta (permintaan ulang / ketuk dua kali →
// hasil yang sama tanpa efek); (2) kunci ledger `refund:{peserta}:SLOT_BATAL:{slot}`; (3) pagar ledger per
// peserta di `kredit()` (satu SLOT_BATAL per peserta, Σ kredit ≤ Σ nilai baris); (4) trigger 0031.
// Efek: REFUND dana peserta tersisa ke saldo PEMBAYAR (mode HOST → host, G-06b), peserta TERKUNCI → DIREFUND
// (tidak dibuatkan paket / daftar antar), reservasi baris peserta → DILEPAS (mode lokal: tidak ikut dikurangi
// saat picking), daftar picking admin tidak memuat barisnya, payload picking yang belum pernah dikirim dibuang
// barisnya (yang sudah dicoba kirim → log `pickingPerluPeriksa`). Tidak ada peserta TERKUNCI tersisa → grup BATAL +
// permintaan picking yang belum terkirim KEDALUWARSA. Sisa grup tetap jalan walau < 3 (ongkir-slot §5.4 langkah 4).
import {
  danaPesertaTagihan,
  evaluasiMintaBatal,
  halanganMintaBatal,
  type DataMintaBatal,
  type HalanganMintaBatal,
} from "@nekat/domain";
import { permintaanPickingSchema } from "@nekat/shared";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { logAudit } from "../skema/index.js";
import { kredit, kunciLedgerBatch, type Tx } from "./ledger-saldo.js";

type Pembaca = Db | Tx;

export type KodeTolakMintaBatal = HalanganMintaBatal | "TIDAK_DITEMUKAN" | "PEMBAYAR_TIDAK_AKTIF";

export type HasilMintaBatal =
  | {
      readonly ok: true;
      /** true = sudah dibatalkan sebelumnya (permintaan ulang); tidak ada efek baru. */
      readonly duplikat: boolean;
      readonly jumlahRp: number;
      /** Dana ke saldo akun lain (pembayar = host, mode HOST). */
      readonly keSaldoPembayarLain: boolean;
      readonly grupBatal: boolean;
      readonly dibatalkanPada: Date;
    }
  | {
      readonly ok: false;
      readonly kode: KodeTolakMintaBatal;
      /** Hanya PEMBAYAR_TIDAK_AKTIF: pemohon = pembayar (selain itu pesan umum "hubungi CS", K-32). */
      readonly sayaPembayar?: boolean;
    };

/** Info untuk halaman pesanan (dibaca tanpa kunci; keputusan selalu diulang di dalam kunci). */
export interface InfoSlotDipindah {
  readonly dipindahPada: Date;
  /** Cut-off slot pengganti (batas minta batal). */
  readonly batasPada: Date;
  readonly halangan: HalanganMintaBatal | null;
  /** Dana tersisa yang akan kembali (null bila tidak bisa dihitung / tidak boleh). */
  readonly danaRp: number | null;
  readonly pembayarAkunId: string | null;
  /** Akun sesi = pembayar tagihan (nominal boleh ditampilkan, K-32). */
  readonly sayaPembayar: boolean;
  readonly dibatalkan: {
    readonly pada: Date;
    readonly jumlahRp: number;
    readonly pembayarAkunId: string;
  } | null;
}

class GalatMintaBatal extends Error {
  constructor(
    readonly kode: KodeTolakMintaBatal,
    readonly sayaPembayar?: boolean,
  ) {
    super(kode);
    this.name = "GalatMintaBatal";
  }
}

const tgl = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));

/** Teks bigint → number aman; di luar batas → NaN (domain menolak sebagai data tidak konsisten). */
function angka(v: unknown): number {
  const s = typeof v === "string" ? v : typeof v === "number" ? String(v) : null;
  if (s === null || !/^-?\d+$/.test(s)) return Number.NaN;
  const b = BigInt(s);
  return b > BigInt(Number.MAX_SAFE_INTEGER) || b < BigInt(Number.MIN_SAFE_INTEGER)
    ? Number.NaN
    : Number(b);
}

async function pindahTerakhir(
  tx: Pembaca,
  grupId: string,
): Promise<{ slotAsalId: string; slotTujuanId: string; dipindahPada: Date } | null> {
  const r = await tx.execute<{ slot_asal_id: string; slot_tujuan_id: string; dipindah_pada: Date }>(
    sql`SELECT slot_asal_id, slot_tujuan_id, dipindah_pada FROM pindah_slot_grup
         WHERE grup_id = ${grupId} ORDER BY dipindah_pada DESC, id DESC LIMIT 1`,
  );
  const p = r.rows[0];
  return p
    ? {
        slotAsalId: p.slot_asal_id,
        slotTujuanId: p.slot_tujuan_id,
        dipindahPada: tgl(p.dipindah_pada),
      }
    : null;
}

async function batalAda(tx: Pembaca, pesertaId: string) {
  const r = await tx.execute<{
    jumlah_rp: string;
    pembayar_akun_id: string;
    dibuat_pada: Date;
  }>(sql`SELECT jumlah_rp::text, pembayar_akun_id, dibuat_pada FROM batal_peserta_slot
          WHERE peserta_id = ${pesertaId}`);
  const b = r.rows[0];
  return b
    ? { jumlahRp: angka(b.jumlah_rp), pembayarAkunId: b.pembayar_akun_id, pada: tgl(b.dibuat_pada) }
    : null;
}

/** Tagihan aktif peserta + semua baris & kredit tagihan itu (bagian uang DataMintaBatal). */
async function bacaDana(
  tx: Pembaca,
  pesertaId: string,
): Promise<Pick<DataMintaBatal, "invoice" | "baris" | "kredit" | "pesertaTagihan">> {
  const i = await tx.execute<{
    id: string;
    status: string;
    total_rp: string;
    pembayar_akun_id: string;
  }>(sql`
    SELECT i.id, i.status, i.total_rp::text AS total_rp, i.pembayar_akun_id
      FROM invoice_peserta ip JOIN invoice i ON i.id = ip.invoice_id
     WHERE ip.peserta_id = ${pesertaId} AND ip.aktif`);
  const inv = i.rows[0];
  if (!inv) return { invoice: null, baris: [], kredit: [], pesertaTagihan: [] };
  // Berurutan (satu koneksi transaksi; tanpa Promise.all).
  const baris = await tx.execute<{ id: string; peserta_id: string | null; nilai_rp: string }>(sql`
    SELECT id, peserta_id, nilai_rp::text AS nilai_rp FROM baris_invoice
     WHERE invoice_id = ${inv.id} ORDER BY id`);
  const kr = await tx.execute<{
    jenis: string;
    referensi_jenis: string;
    referensi_id: string;
    jumlah_rp: string;
  }>(sql`
    SELECT jenis,
           -- T-070: REFUND_ONGKIR ber-referensi INVOICE; pesertanya = bagian ke-3 kunci refund_ongkir:{inv}:{peserta}.
           CASE WHEN jenis = 'REFUND_ONGKIR' AND referensi_jenis = 'INVOICE'
                     AND kunci_idempotensi LIKE 'refund_ongkir:%' THEN 'PESERTA_GRUP'
                ELSE referensi_jenis END AS referensi_jenis,
           CASE WHEN jenis = 'REFUND_ONGKIR' AND referensi_jenis = 'INVOICE'
                     AND kunci_idempotensi LIKE 'refund_ongkir:%' THEN split_part(kunci_idempotensi, ':', 3)
                ELSE referensi_id::text END AS referensi_id,
           jumlah_rp::text AS jumlah_rp
      FROM ledger_saldo
     WHERE invoice_id = ${inv.id} AND jenis IN ('REFUND', 'REFUND_ONGKIR', 'SELISIH_HARGA')
     ORDER BY id`);
  // T-070 (review 1): kredit cut-off yang DITAHAN dan belum dilepas = dana yang SUDAH menjadi hak peserta (akan
  // ditulis dengan kunci asli saat dilepas). Dipetakan ke jenis & referensi ledger aslinya sehingga dihitung sebagai
  // kredit; tanpa ini refund SLOT_BATAL membayar bagian yang sama dua kali.
  const kt = await tx.execute<{
    jenis: string;
    referensi_jenis: string;
    referensi_id: string;
    jumlah_rp: string;
  }>(sql`
    SELECT CASE k.jenis WHEN 'SELISIH_HARGA' THEN 'SELISIH_HARGA' WHEN 'REFUND_ONGKIR' THEN 'REFUND_ONGKIR'
                        ELSE 'REFUND' END AS jenis,
           CASE WHEN k.jenis = 'REFUND_ALOKASI' THEN 'BARIS_INVOICE' ELSE 'PESERTA_GRUP' END AS referensi_jenis,
           (CASE WHEN k.jenis = 'REFUND_ALOKASI' THEN k.baris_invoice_id ELSE k.peserta_id END)::text
             AS referensi_id,
           k.jumlah_rp::text AS jumlah_rp
      FROM kredit_tertahan k
     WHERE k.invoice_id = ${inv.id} AND k.dilepas_pada IS NULL
     ORDER BY k.id`);
  const ps = await tx.execute<{ peserta_id: string }>(sql`
    SELECT peserta_id FROM invoice_peserta WHERE invoice_id = ${inv.id} AND aktif ORDER BY peserta_id`);
  return {
    invoice: {
      id: inv.id,
      status: inv.status,
      totalRp: angka(inv.total_rp),
      pembayarAkunId: inv.pembayar_akun_id,
    },
    baris: baris.rows.map((b) => ({
      id: b.id,
      pesertaId: b.peserta_id,
      nilaiRp: angka(b.nilai_rp),
    })),
    kredit: [...kr.rows, ...kt.rows].map((k) => ({
      jenis: k.jenis,
      referensiJenis: k.referensi_jenis,
      referensiId: k.referensi_id,
      jumlahRp: angka(k.jumlah_rp),
    })),
    pesertaTagihan: ps.rows.map((p) => p.peserta_id),
  };
}

/**
 * Info "jadwal dipindah" untuk halaman pesanan pembeli (H-11). null = grup tidak dipindah slot F-21 ke slotnya
 * sekarang, atau peserta tidak terdampak (bukan TERKUNCI dan belum pernah minta batal).
 */
export async function bacaInfoSlotDipindah(
  db: Pembaca,
  m: {
    readonly akunId: string;
    readonly pesertaId: string;
    readonly statusPeserta: string;
    readonly grupId: string;
    readonly sekarang: Date;
  },
): Promise<InfoSlotDipindah | null> {
  const pindah = await pindahTerakhir(db, m.grupId);
  if (!pindah) return null;
  const g = await db.execute<{
    status: string;
    slot_id: string;
    slot_status: string;
    cut_off_pada: Date;
  }>(sql`
    SELECT g.status, s.id AS slot_id, s.status AS slot_status, s.cut_off_pada
      FROM grup g JOIN slot_kirim s ON s.id = g.slot_kirim_id WHERE g.id = ${m.grupId}`);
  const gr = g.rows[0];
  if (gr?.slot_id !== pindah.slotTujuanId) return null;
  const batal = await batalAda(db, m.pesertaId);
  if (!batal && m.statusPeserta !== "TERKUNCI") return null;
  const dasar = {
    dipindahPada: pindah.dipindahPada,
    batasPada: tgl(gr.cut_off_pada),
  };
  if (batal) {
    return {
      ...dasar,
      halangan: null,
      danaRp: null,
      pembayarAkunId: batal.pembayarAkunId,
      sayaPembayar: batal.pembayarAkunId === m.akunId,
      dibatalkan: batal,
    };
  }
  const dt = await db.execute<{ dana_ditahan: boolean }>(
    sql`SELECT dana_ditahan FROM peserta_grup WHERE id = ${m.pesertaId}`,
  );
  const halangan = halanganMintaBatal(
    {
      statusPeserta: m.statusPeserta,
      danaDitahan: dt.rows[0]?.dana_ditahan === true,
      statusGrup: gr.status,
      slot: { id: gr.slot_id, status: gr.slot_status, cutOffPada: tgl(gr.cut_off_pada) },
      pindah,
    },
    m.sekarang,
  );
  const dana = await bacaDana(db, m.pesertaId);
  const inv = dana.invoice;
  let danaRp: number | null = null;
  let h: HalanganMintaBatal | null = halangan;
  if (!h) {
    if (inv?.status !== "LUNAS") h = "TAGIHAN_TIDAK_LUNAS";
    else {
      danaRp =
        danaPesertaTagihan(inv.totalRp, dana.baris, dana.kredit, dana.pesertaTagihan)?.get(
          m.pesertaId,
        ) ?? null;
      if (danaRp === null) h = "DATA_TIDAK_KONSISTEN";
    }
  }
  return {
    ...dasar,
    halangan: h,
    danaRp,
    pembayarAkunId: inv?.pembayarAkunId ?? null,
    sayaPembayar: inv !== null && inv.pembayarAkunId === m.akunId,
    dibatalkan: null,
  };
}

async function kunciDanBacaReservasi(tx: Tx, pesertaId: string): Promise<void> {
  await tx.execute(sql`
    SELECT r.id FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
     WHERE b.peserta_id = ${pesertaId} ORDER BY r.id FOR UPDATE OF r`);
}

/**
 * Anggota minta batal (AG-09). `akunId` HANYA dari sesi. Peserta milik akun lain / tidak ada → TIDAK_DITEMUKAN
 * (tanpa membedakan, CWE-639). Permintaan ulang setelah berhasil → `{ ok: true, duplikat: true }` dengan nominal
 * yang sama (ketuk dua kali / retry jaringan aman).
 */
export async function mintaBatalAnggota(
  db: Db,
  m: { readonly akunId: string; readonly pesertaId: string; readonly sekarang: Date },
): Promise<HasilMintaBatal> {
  try {
    return await db.transaction(async (tx) => {
      // 0. Pemilik (grup_id & akun_id peserta tidak pernah berubah → aman dibaca tanpa kunci).
      const p0 = await tx.execute<{ grup_id: string; akun_id: string }>(
        sql`SELECT grup_id, akun_id FROM peserta_grup WHERE id = ${m.pesertaId}`,
      );
      const pemilik = p0.rows[0];
      if (pemilik?.akun_id !== m.akunId) throw new GalatMintaBatal("TIDAK_DITEMUKAN");
      const grupId = pemilik.grup_id;

      // 1. grup FOR UPDATE → 2. slot grup FOR SHARE.
      const g = await tx.execute<{ status: string; slot_kirim_id: string }>(
        sql`SELECT status, slot_kirim_id FROM grup WHERE id = ${grupId} FOR UPDATE`,
      );
      const grup = g.rows[0];
      if (!grup) throw new GalatMintaBatal("TIDAK_DITEMUKAN");
      const s = await tx.execute<{ id: string; status: string; cut_off_pada: Date }>(
        sql`SELECT id, status, cut_off_pada FROM slot_kirim WHERE id = ${grup.slot_kirim_id} FOR SHARE`,
      );
      const slot = s.rows[0];
      if (!slot) throw new GalatMintaBatal("TIDAK_DITEMUKAN");

      // Permintaan ulang: hasil pertama dikembalikan apa adanya (di bawah kunci grup → tidak balapan).
      const sudah = await batalAda(tx, m.pesertaId);
      if (sudah) {
        return {
          ok: true,
          duplikat: true,
          jumlahRp: sudah.jumlahRp,
          keSaldoPembayarLain: sudah.pembayarAkunId !== m.akunId,
          grupBatal: grup.status === "BATAL",
          dibatalkanPada: sudah.pada,
        };
      }
      const pindah = await pindahTerakhir(tx, grupId);

      // 3. reservasi baris peserta (posisi stok SKU) → 4. peserta FOR UPDATE.
      await kunciDanBacaReservasi(tx, m.pesertaId);
      const p = await tx.execute<{ status: string; dana_ditahan: boolean }>(
        sql`SELECT status, dana_ditahan FROM peserta_grup WHERE id = ${m.pesertaId} FOR UPDATE`,
      );
      const statusPeserta = p.rows[0]?.status ?? "";
      const dasar = {
        pesertaId: m.pesertaId,
        statusPeserta,
        danaDitahan: p.rows[0]?.dana_ditahan === true,
        statusGrup: grup.status,
        slot: { id: slot.id, status: slot.status, cutOffPada: tgl(slot.cut_off_pada) },
        pindah: pindah
          ? { slotAsalId: pindah.slotAsalId, slotTujuanId: pindah.slotTujuanId }
          : null,
      };
      const h = halanganMintaBatal(dasar, m.sekarang);
      if (h) throw new GalatMintaBatal(h);

      // 5. invoice aktif → akun pembayar → akun_saldo (kunciLedgerBatch), lalu data uang dibaca ulang.
      const awal = await tx.execute<{ invoice_id: string; pembayar_akun_id: string }>(sql`
        SELECT ip.invoice_id, i.pembayar_akun_id FROM invoice_peserta ip JOIN invoice i ON i.id = ip.invoice_id
         WHERE ip.peserta_id = ${m.pesertaId} AND ip.aktif`);
      const a = awal.rows[0];
      if (!a) throw new GalatMintaBatal("TAGIHAN_TIDAK_LUNAS");
      await kunciLedgerBatch(tx, { invoiceIds: [a.invoice_id], akunIds: [a.pembayar_akun_id] });
      const dana = await bacaDana(tx, m.pesertaId);
      if (dana.invoice?.id !== a.invoice_id) throw new GalatMintaBatal("DATA_TIDAK_KONSISTEN");
      const e = evaluasiMintaBatal({ ...dasar, ...dana }, m.sekarang);
      if (!e.ok) throw new GalatMintaBatal(e.halangan);

      // 6. Dana → saldo pembayar (pagar ledger per peserta di kredit()).
      let ledgerId: number | null = null;
      if (e.jumlahRp > 0) {
        const k = await kredit(tx, {
          akunId: e.pembayarAkunId,
          jumlahRp: e.jumlahRp,
          sumber: {
            jenis: "REFUND",
            alasan: "SLOT_BATAL",
            invoiceId: e.invoiceId,
            pesertaId: m.pesertaId,
            slotId: e.slotBatalId,
          },
        });
        // Pembayar beku/dihapus: tidak ada yang ditulis; pembeli diarahkan ke CS (tanpa DANA_DITAHAN baru).
        if (!k.ok) {
          throw new GalatMintaBatal("PEMBAYAR_TIDAK_AKTIF", e.pembayarAkunId === m.akunId);
        }
        ledgerId = k.idEntri;
      }

      // 7. Catatan batal (trigger 0031 memeriksa ulang) → peserta DIREFUND → reservasi DILEPAS.
      const ins = await tx.execute<{ dibuat_pada: Date }>(sql`
        INSERT INTO batal_peserta_slot (peserta_id, grup_id, akun_id, slot_batal_id, slot_tujuan_id, invoice_id,
                                        pembayar_akun_id, jumlah_rp, ledger_id)
        VALUES (${m.pesertaId}, ${grupId}, ${m.akunId}, ${e.slotBatalId}, ${slot.id}, ${e.invoiceId},
                ${e.pembayarAkunId}, ${e.jumlahRp}, ${ledgerId})
        RETURNING dibuat_pada`);
      const u = await tx.execute(sql`
        UPDATE peserta_grup SET status = 'DIREFUND', diubah_pada = now()
         WHERE id = ${m.pesertaId} AND status = 'TERKUNCI'`);
      if (u.rowCount !== 1)
        throw new Error("transisi peserta minta batal tidak berlaku di dalam kunci");
      const lepas = await tx.execute(sql`
        UPDATE reservasi_stok r SET status = 'DILEPAS', selesai_pada = ${m.sekarang}
          FROM baris_invoice b
         WHERE b.id = r.baris_invoice_id AND b.peserta_id = ${m.pesertaId}
           AND r.status IN ('AKTIF', 'TERPAKAI')`);

      // 8. Kelangsungan grup: tanpa peserta TERKUNCI tersisa → grup BATAL, picking yang belum terkirim berhenti.
      const sisa = await tx.execute<{ n: number }>(sql`
        SELECT count(*)::int AS n FROM peserta_grup WHERE grup_id = ${grupId} AND status = 'TERKUNCI'`);
      const grupBatal = (sisa.rows[0]?.n ?? 0) === 0;
      let pickingDihentikan = 0;
      if (grupBatal) {
        const ug = await tx.execute(sql`
          UPDATE grup SET status = 'BATAL', alasan_status = 'SEMUA_ANGGOTA_MINTA_BATAL',
                          dibatalkan_pada = ${m.sekarang}, diubah_pada = now()
           WHERE id = ${grupId} AND status = 'HARGA_TERKUNCI'`);
        if (ug.rowCount !== 1)
          throw new Error("transisi grup minta batal tidak berlaku di dalam kunci");
        const o = await tx.execute(sql`
          UPDATE outbox SET status = 'KEDALUWARSA', galat_terakhir = 'GRUP_BATAL'
           WHERE grup_id = ${grupId} AND jenis = 'PICKING' AND status = 'MENUNGGU'`);
        pickingDihentikan = o.rowCount ?? 0;
      }
      // 9. Picking (N1). Permintaan terakhir yang BELUM PERNAH diklaim (MENUNGGU, percobaan 0) → baris peserta
      //    dibuang dari payload di transaksi ini (outbox FOR UPDATE: klaim memakai SKIP LOCKED dan menaikkan
      //    percobaan, jadi percobaan 0 yang terbaca di bawah kunci = belum pernah dikirim ke Gudang). Selain itu
      //    (sudah dicoba / GAGAL) → `pickingPerluPeriksa`: Gudang mungkin sudah menerima baris peserta ini
      //    (picking v2 = AG-05/PK-12 belum ada).
      let pickingDisesuaikan = false;
      let pickingPerluPeriksa = false;
      if (!grupBatal) {
        const pr = await tx.execute<{
          id: string;
          status: string;
          percobaan: number;
          payload: unknown;
        }>(sql`
          SELECT id, status, percobaan, payload FROM outbox WHERE grup_id = ${grupId} AND jenis = 'PICKING'
           ORDER BY dibuat_pada DESC, id DESC LIMIT 1 FOR UPDATE`);
        const pk = pr.rows[0];
        if (pk?.status === "MENUNGGU" && pk.percobaan === 0) {
          const p = permintaanPickingSchema.parse(pk.payload);
          const baris = p.baris.filter((b) => b.anggotaId.toLowerCase() !== m.pesertaId);
          if (baris.length === 0) {
            await tx.execute(sql`
              UPDATE outbox SET status = 'KEDALUWARSA', galat_terakhir = 'TANPA_BARIS' WHERE id = ${pk.id}`);
            pickingDisesuaikan = true;
          } else if (baris.length !== p.baris.length) {
            const baru = permintaanPickingSchema.parse({ ...p, baris });
            await tx.execute(sql`
              UPDATE outbox SET payload = ${JSON.stringify(baru)}::jsonb WHERE id = ${pk.id}`);
            pickingDisesuaikan = true;
          }
        } else if (pk !== undefined && pk.status !== "KEDALUWARSA" && pk.status !== "TERKIRIM") {
          pickingPerluPeriksa = true;
        }
      }

      // 9. Log (tanpa PII) untuk panel admin.
      await tx.insert(logAudit).values({
        jenis: "ANGGOTA_MINTA_BATAL",
        aktor: "PENGGUNA",
        refJenis: "grup",
        refId: grupId,
        data: {
          pesertaId: m.pesertaId,
          slotBatalId: e.slotBatalId,
          slotTujuanId: slot.id,
          invoiceId: e.invoiceId,
          jumlahRp: e.jumlahRp,
          keSaldoPembayarLain: e.pembayarAkunId !== m.akunId,
          reservasiDilepas: lepas.rowCount ?? 0,
          grupBatal,
          pickingDihentikan,
          pickingDisesuaikan,
          pickingPerluPeriksa,
        },
      });
      return {
        ok: true,
        duplikat: false,
        jumlahRp: e.jumlahRp,
        keSaldoPembayarLain: e.pembayarAkunId !== m.akunId,
        grupBatal,
        dibatalkanPada: tgl(ins.rows[0]?.dibuat_pada ?? m.sekarang),
      };
    });
  } catch (err) {
    if (err instanceof GalatMintaBatal) {
      return err.sayaPembayar === undefined
        ? { ok: false, kode: err.kode }
        : { ok: false, kode: err.kode, sayaPembayar: err.sayaPembayar };
    }
    throw err;
  }
}

export interface RepoMintaBatalAnggota {
  minta(m: {
    readonly akunId: string;
    readonly pesertaId: string;
    readonly sekarang: Date;
  }): Promise<HasilMintaBatal>;
}

export function buatRepoMintaBatalAnggota(db: Db): RepoMintaBatalAnggota {
  return { minta: (m) => mintaBatalAnggota(db, m) };
}

/** Daftar permintaan batal anggota satu grup untuk panel admin (tanpa PII; label diisi pemanggil). */
export async function daftarBatalAnggotaGrup(
  db: Pembaca,
  grupId: string,
): Promise<
  {
    readonly pesertaId: string;
    readonly pembayarAkunId: string;
    readonly slotBatalId: string;
    readonly jumlahRp: number;
    readonly ledgerId: number | null;
    readonly dibuatPada: Date;
  }[]
> {
  const r = await db.execute<{
    peserta_id: string;
    pembayar_akun_id: string;
    slot_batal_id: string;
    jumlah_rp: string;
    ledger_id: string | null;
    dibuat_pada: Date;
  }>(sql`
    SELECT peserta_id, pembayar_akun_id, slot_batal_id, jumlah_rp::text, ledger_id::text, dibuat_pada
      FROM batal_peserta_slot WHERE grup_id = ${grupId} ORDER BY dibuat_pada, id`);
  return r.rows.map((b) => ({
    pesertaId: b.peserta_id,
    pembayarAkunId: b.pembayar_akun_id,
    slotBatalId: b.slot_batal_id,
    jumlahRp: angka(b.jumlah_rp),
    ledgerId: b.ledger_id === null ? null : angka(b.ledger_id),
    dibuatPada: tgl(b.dibuat_pada),
  }));
}
