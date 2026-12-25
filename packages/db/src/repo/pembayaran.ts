// Repositori pembayaran (T-029, port RepoPembayaran — docs/flow/pembayaran.md §4.2, §5.1).
// Urutan kunci §3.5: invoice (FOR UPDATE) → pembayaran. Tidak ada panggilan gateway di sini.
// WH-05 + K-47 (T-061): di dalam kunci invoice, pembayaran ditolak bila tagihan punya tinjauan nominal terbuka,
// pembayaran LUNAS_TERLAMBAT, atau peserta yang tidak lagi MENUNGGU_BAYAR (`cekBolehBayarUlang`). Peserta &
// tinjauan dibaca TANPA kunci (peserta berada SEBELUM invoice di urutan §3.5; mengunci di sini = siklus).
// Aman: transaksi yang mengubah peserta/tinjauan (J-01, webhook T-030) juga mengunci invoice ini, sehingga
// yang dibaca di sini adalah keadaan sesudah commit mereka atau sebelum mereka mulai menulis invoice.
// Kepemilikan: invoice hanya terlihat bila `pembayar_akun_id` = akun sesi (lainnya → 404, CWE-639).
// T-051 (K-57): invoice INDIVIDU ber-metode XENDIT dibayar lewat port yang sama. Invoice COD TIDAK pernah
// lewat gateway: `siapkan` menolak (METODE_TIDAK_DIIZINKAN) dan `baca` tidak mengembalikannya (rute pesanan
// individu yang menampilkan status COD).
import {
  cekBolehBayar,
  cekBolehBayarUlang,
  GalatBayar,
  kunciBayar,
  type AlasanGagal,
  type HasilSiapkan,
  type PembayaranTersimpan,
  type RepoPembayaran,
  type StatusPembayaran,
  type StatusTagihan,
  type TagihanUntukBayar,
} from "@nekat/domain";
import { instruksiSchema, keRupiah, type Instruksi } from "@nekat/shared";
import { and, count, desc, eq, isNull, or, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { invoice, pembayaran } from "../skema/index.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Pembaca = Db | Tx;

const kolomTagihan = {
  id: invoice.id,
  nomor: invoice.nomor,
  status: invoice.status,
  totalRp: invoice.totalRp,
  saldoDipakaiRp: invoice.saldoDipakaiRp,
  sisaBayarRp: invoice.sisaBayarRp,
  kedaluwarsaPada: invoice.kedaluwarsaPada,
  gabungan: invoice.gabungan,
  jenisPesanan: invoice.jenisPesanan,
  metodeBayar: invoice.metodeBayar,
};

interface BarisTagihan {
  id: string;
  nomor: string;
  status: string;
  totalRp: number;
  saldoDipakaiRp: number;
  sisaBayarRp: number;
  kedaluwarsaPada: Date | null;
  gabungan: boolean;
  jenisPesanan: string;
  metodeBayar: string;
}

/** Invoice COD tidak dibayar lewat gateway (§10.2.5). */
const tolakCod = () =>
  new GalatBayar(
    "METODE_TIDAK_DIIZINKAN",
    "Pesanan ini dibayar tunai saat barang diterima, bukan lewat QRIS/VA.",
  );

function keTagihan(b: BarisTagihan): TagihanUntukBayar {
  // CHECK `invoice_ttl_sesuai_metode`: invoice non-COD selalu punya kedaluwarsa.
  if (b.metodeBayar === "COD" || b.kedaluwarsaPada === null) throw tolakCod();
  return {
    id: b.id,
    nomor: b.nomor,
    status: b.status as StatusTagihan,
    totalRp: keRupiah(b.totalRp),
    saldoDipakaiRp: keRupiah(b.saldoDipakaiRp),
    sisaBayarRp: keRupiah(b.sisaBayarRp),
    kedaluwarsaPada: b.kedaluwarsaPada,
    gabungan: b.gabungan,
    jenis: b.jenisPesanan === "INDIVIDU" ? "INDIVIDU" : "GRUP",
  };
}

type BarisPembayaran = typeof pembayaran.$inferSelect;

function keInstruksi(v: unknown): Instruksi | null {
  if (v === null || v === undefined) return null;
  const h = instruksiSchema.safeParse(v);
  return h.success ? h.data : null;
}

/**
 * `cadanganKedaluwarsa` = invoice.kedaluwarsa_pada, dipakai bila baris lama tidak punya kedaluwarsa_pada
 * (kolom nullable sejak T-013b; baris T-029 selalu mengisinya = TTL invoice).
 */
function kePembayaran(b: BarisPembayaran, cadanganKedaluwarsa: Date): PembayaranTersimpan {
  return {
    id: b.id,
    invoiceId: b.invoiceId,
    metode: b.metode as "QRIS" | "VA",
    kanal: b.kanal,
    jumlahRp: keRupiah(b.jumlahRp),
    status: b.status as StatusPembayaran,
    xenditRef: b.xenditRef,
    instruksi: keInstruksi(b.instruksi),
    kedaluwarsaPada: b.kedaluwarsaPada ?? cadanganKedaluwarsa,
    kunciIdempotensi: b.kunciIdempotensi,
    alasanGagal: (b.alasanGagal as AlasanGagal | null) ?? null,
  };
}

function kodePg(err: unknown): { kode?: string; constraint?: string } {
  let e: unknown = err;
  for (let i = 0; i < 3 && e && typeof e === "object"; i++) {
    const kode = (e as { code?: unknown }).code;
    if (typeof kode === "string") {
      const c = (e as { constraint?: unknown }).constraint;
      return { kode, ...(typeof c === "string" ? { constraint: c } : {}) };
    }
    e = (e as { cause?: unknown }).cause;
  }
  return {};
}

const tidakDitemukan = () => new GalatBayar("TAGIHAN_TIDAK_DITEMUKAN", "Tagihan tidak ditemukan.");

async function bacaHidup(tx: Pembaca, invoiceId: string): Promise<BarisPembayaran | undefined> {
  const [b] = await tx
    .select()
    .from(pembayaran)
    .where(
      and(
        eq(pembayaran.invoiceId, invoiceId),
        or(eq(pembayaran.status, "MENUNGGU"), eq(pembayaran.status, "LUNAS")),
      ),
    )
    .limit(1);
  return b;
}

/** WH-05 / K-47: kondisi yang menolak pembayaran baru (dibaca di dalam kunci invoice, lihat kepala berkas). */
async function kondisiBayarUlang(
  tx: Tx,
  invoiceId: string,
): Promise<Parameters<typeof cekBolehBayarUlang>[0]> {
  const hasil = await tx.execute<{ tinjauan: boolean; terlambat: boolean; keluar: boolean }>(sql`
    SELECT
      (EXISTS (SELECT 1 FROM pembayaran p
                WHERE p.invoice_id = ${invoiceId} AND p.status = 'NOMINAL_TIDAK_COCOK')
       OR EXISTS (SELECT 1 FROM antrean_tinjauan t JOIN pembayaran p ON p.id = t.entitas_id
                   WHERE p.invoice_id = ${invoiceId} AND t.entitas_jenis = 'pembayaran'
                     AND t.jenis = 'NOMINAL_TIDAK_COCOK' AND t.status = 'TERBUKA')) AS tinjauan,
      EXISTS (SELECT 1 FROM pembayaran p
               WHERE p.invoice_id = ${invoiceId} AND p.status = 'LUNAS_TERLAMBAT') AS terlambat,
      EXISTS (SELECT 1 FROM invoice_peserta ip JOIN peserta_grup pg ON pg.id = ip.peserta_id
               WHERE ip.invoice_id = ${invoiceId} AND ip.aktif
                 AND pg.status <> 'MENUNGGU_BAYAR') AS keluar`);
  const r = hasil.rows[0];
  return {
    tinjauanNominal: r?.tinjauan === true,
    bayarTerlambat: r?.terlambat === true,
    pesertaTidakMenunggu: r?.keluar === true,
  };
}

export function buatRepoPembayaran(db: Db): RepoPembayaran {
  const siapkanSekali = (i: Parameters<RepoPembayaran["siapkan"]>[0]) =>
    db.transaction(async (tx): Promise<HasilSiapkan> => {
      const [bt] = await tx
        .select(kolomTagihan)
        .from(invoice)
        .where(and(eq(invoice.id, i.invoiceId), eq(invoice.pembayarAkunId, i.akunId)))
        .for("update");
      if (!bt) throw tidakDitemukan();
      const tagihan = keTagihan(bt);

      const hidup = await bacaHidup(tx, tagihan.id);
      if (hidup?.status === "LUNAS")
        throw new GalatBayar("SUDAH_LUNAS", "Tagihan ini sudah lunas.");
      // Aturan dicek di dalam kunci (status & kedaluwarsa tidak bisa berubah sampai commit).
      cekBolehBayar(tagihan, i.metode, i.kanal, i.sekarang, i.kanalVaDiizinkan);
      cekBolehBayarUlang(await kondisiBayarUlang(tx, tagihan.id));
      if (hidup) {
        const p = kePembayaran(hidup, tagihan.kedaluwarsaPada);
        if (p.metode === i.metode && p.kanal === i.kanal)
          return { jenis: "ADA", tagihan, pembayaran: p };
        return { jenis: "GANTI", tagihan, lama: p };
      }

      const [c] = await tx
        .select({ n: count() })
        .from(pembayaran)
        .where(eq(pembayaran.invoiceId, tagihan.id));
      const n = (c?.n ?? 0) + 1;
      const [baru] = await tx
        .insert(pembayaran)
        .values({
          invoiceId: tagihan.id,
          metode: i.metode,
          kanal: i.kanal,
          jumlahRp: tagihan.sisaBayarRp,
          status: "MENUNGGU",
          kedaluwarsaPada: tagihan.kedaluwarsaPada, // absolut = TTL invoice (§5.1.3)
          kunciIdempotensi: kunciBayar(tagihan.id, n),
        })
        .returning();
      if (!baru) throw new Error("insert pembayaran tidak mengembalikan baris");
      return { jenis: "BARU", tagihan, pembayaran: kePembayaran(baru, tagihan.kedaluwarsaPada) };
    });

  return {
    async siapkan(i) {
      try {
        return await siapkanSekali(i);
      } catch (e) {
        // Pertahanan berlapis: kunci invoice seharusnya mencegah ini. Bila UK satu-hidup/kunci idempotensi
        // tetap bentrok (balapan di luar kunci), baca ulang → kembalikan pembayaran hidup yang ada (§4.2).
        const { kode, constraint } = kodePg(e);
        if (
          kode === "23505" &&
          (constraint === "pembayaran_satu_hidup_uk" ||
            constraint === "pembayaran_kunci_idempotensi_uk")
        ) {
          return siapkanSekali(i);
        }
        throw e;
      }
    },

    async simpanHasilBuat(pembayaranId, h) {
      // Pertahanan berlapis: hanya instruksi berbentuk sah yang masuk DB (melempar bila tidak).
      const instruksi = h.instruksi === null ? null : instruksiSchema.parse(h.instruksi);
      const [b] = await db
        .update(pembayaran)
        .set({ xenditRef: h.xenditRef, instruksi })
        .where(
          and(
            eq(pembayaran.id, pembayaranId),
            eq(pembayaran.status, "MENUNGGU"),
            or(isNull(pembayaran.xenditRef), eq(pembayaran.xenditRef, h.xenditRef)),
          ),
        )
        .returning();
      if (!b) return null;
      const [inv] = await db
        .select({ k: invoice.kedaluwarsaPada })
        .from(invoice)
        .where(eq(invoice.id, b.invoiceId));
      return kePembayaran(b, inv?.k ?? new Date(0));
    },

    async tandaiGagal(pembayaranId, alasan) {
      const r = await db
        .update(pembayaran)
        .set({ status: "GAGAL", alasanGagal: alasan })
        .where(and(eq(pembayaran.id, pembayaranId), eq(pembayaran.status, "MENUNGGU")))
        .returning({ id: pembayaran.id });
      return r.length > 0;
    },

    async tutupUntukGanti(pembayaranId) {
      // Kunci invoice dulu (urutan §3.5) agar tidak balapan dengan siapkan() untuk invoice yang sama.
      return db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT 1 FROM ${invoice} WHERE ${invoice.id} = (SELECT ${pembayaran.invoiceId} FROM ${pembayaran} WHERE ${pembayaran.id} = ${pembayaranId}) FOR UPDATE`,
        );
        const r = await tx
          .update(pembayaran)
          .set({ status: "KEDALUWARSA" })
          .where(and(eq(pembayaran.id, pembayaranId), eq(pembayaran.status, "MENUNGGU")))
          .returning({ id: pembayaran.id });
        return r.length > 0;
      });
    },

    async baca(invoiceId, akunId) {
      const [bt] = await db
        .select(kolomTagihan)
        .from(invoice)
        .where(
          and(
            eq(invoice.id, invoiceId),
            eq(invoice.pembayarAkunId, akunId),
            eq(invoice.metodeBayar, "XENDIT"),
          ),
        );
      if (!bt) return null;
      const hidup = await bacaHidup(db, invoiceId);
      let b = hidup;
      if (!b) {
        [b] = await db
          .select()
          .from(pembayaran)
          .where(eq(pembayaran.invoiceId, invoiceId))
          .orderBy(desc(pembayaran.dibuatPada), desc(pembayaran.id))
          .limit(1);
      }
      const tagihan = keTagihan(bt);
      return { tagihan, pembayaran: b ? kePembayaran(b, tagihan.kedaluwarsaPada) : null };
    },
  };
}
