// Repositori penyelesaian pesanan COD oleh admin (T-051; docs/flow/pembayaran.md §10.3, §12.4; K-55, K-60).
//
// URUTAN KUNCI (pembayaran.md §3.5; tabel baru T-051 ditempatkan setelah invoice, sebelum akun):
//   reservasi_stok invoice (posisi "stok SKU", urut id; hanya jalur batal) → invoice FOR UPDATE
//   → pesanan_individu FOR UPDATE → konfirmasi_tunai_cod FOR UPDATE
//   → [batal: kunciLedgerBatch (akun FOR SHARE → akun_saldo) → SALDO_BALIK]
// Kunci optimistik: `pesanan_individu.versi` (naik 1 di setiap tindakan admin). Semua tindakan menulis
// log_admin + log_audit di transaksi yang sama. Tidak ada tagihan tambahan (P-19) dan ongkir COD gagal/ditolak
// tidak ditagih (K-55): pembatalan hanya mengembalikan saldo yang dipakai.
// K-60: konfirmasi tunai di atas ambang `cod.ambang_four_eyes_rp` (KOSONG = semua) menunggu persetujuan admin
// LAIN (CHECK DB `konfirmasi_tunai_four_eyes`). Jumlah tunai wajib = sisa bayar (selisih tunai belum dibangun).
import {
  bacaAmbangFourEyesCod,
  bacaMaksJadwalUlangCod,
  cekJumlahTunai,
  GalatPenyelesaianCod,
  KUNCI_KONFIG_PENYELESAIAN_COD,
  perluPersetujuanKeduaCod,
  putuskanGagalAntar,
  validasiAlasanCod,
  validasiNomorBuktiCod,
} from "@nekat/domain";
import { sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { antreanTinjauan, logAdmin, logAudit } from "../skema/index.js";
import { GalatRepoAdmin, type Halaman, type KonteksLog } from "./admin-katalog.js";
import { kembalikanSaldoInvoice, kunciLedgerBatch, type Tx } from "./ledger-saldo.js";

const tgl = (v: unknown): Date | null =>
  v instanceof Date ? v : typeof v === "string" ? new Date(v) : null;

export interface KonfirmasiTunaiAdmin {
  readonly id: string;
  readonly jumlahRp: number;
  readonly nomorBukti: string;
  readonly status: string;
  readonly perluPersetujuan: boolean;
  readonly dicatatOlehId: string;
  readonly dicatatOlehNama: string | null;
  readonly dicatatPada: Date;
  readonly diputusOlehNama: string | null;
  readonly diputusPada: Date | null;
}

export interface KejadianAntarAdmin {
  readonly percobaanKe: number;
  readonly jenis: string;
  readonly alasan: string;
  readonly membatalkan: boolean;
  readonly adminNama: string | null;
  readonly dibuatPada: Date;
}

/** Ringkasan pesanan COD untuk panel (tanpa PII: tanpa alamat/HP/nama pembeli). */
export interface PesananCodAdmin {
  readonly invoiceId: string;
  readonly nomor: string;
  readonly status: string;
  readonly totalRp: number;
  readonly saldoDipakaiRp: number;
  readonly sisaBayarRp: number;
  readonly diterbitkanPada: Date;
  readonly slot: { readonly tanggal: string; readonly mulai: string; readonly selesai: string };
  readonly jumlahGagalAntar: number;
  readonly versi: string;
  readonly konfirmasiMenunggu: KonfirmasiTunaiAdmin | null;
}

export interface DetailPesananCodAdmin extends PesananCodAdmin {
  readonly konfirmasi: readonly KonfirmasiTunaiAdmin[];
  readonly kejadian: readonly KejadianAntarAdmin[];
  /** Ambang four-eyes dari konfigurasi (null = kosong → semua konfirmasi butuh admin kedua). */
  readonly ambangFourEyesRp: number | null;
  /** `cod.maks_jadwal_ulang` (null = kosong → gagal antar tidak membatalkan otomatis). */
  readonly maksJadwalUlang: number | null;
}

export interface HasilTindakanCod {
  readonly statusInvoice: string;
  readonly versi: string;
  /** Catat tunai: MENUNGGU_PERSETUJUAN (four-eyes) atau DISETUJUI (di bawah ambang). */
  readonly statusKonfirmasi?: string;
  /** Batal: saldo yang dikembalikan (0 bila tidak memakai saldo). */
  readonly saldoBalikRp?: number;
}

export interface RepoPenyelesaianCod {
  daftarTerbuka(halaman: number, perHalaman: number): Promise<Halaman<PesananCodAdmin>>;
  detail(invoiceId: string): Promise<DetailPesananCodAdmin | null>;
  /** §10.3 "Tunai diterima" (admin pencatat). */
  catatTunai(m: {
    readonly invoiceId: string;
    readonly versiSebelum: string;
    readonly jumlahRp: number;
    readonly nomorBukti: string;
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<HasilTindakanCod>;
  /** K-60: admin LAIN menyetujui / menolak konfirmasi tunai yang menunggu. */
  putuskanTunai(m: {
    readonly invoiceId: string;
    readonly konfirmasiId: string;
    readonly versiSebelum: string;
    readonly setuju: boolean;
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<HasilTindakanCod>;
  /** §10.3 gagal antar (jadwal ulang / batal) atau ditolak saat diantar (batal). */
  catatAntar(m: {
    readonly invoiceId: string;
    readonly versiSebelum: string;
    readonly jenis: "GAGAL_ANTAR" | "DITOLAK";
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<HasilTindakanCod>;
  /**
   * K-54 (T-072): admin membatalkan pesanan COD terbuka secara manual (alasan wajib). Efek sama dengan pembatalan
   * gagal antar: saldo kembali, reservasi dilepas, tanpa ongkir (K-55). Tidak dihitung KPI COD (batal karena NEKAT,
   * K-52). Hanya bila paket belum ada / DIKEMAS (aturan sementara); catatan tunai atau selisih hidup → KONFLIK.
   */
  batalkanManual(m: {
    readonly invoiceId: string;
    readonly versiSebelum: string;
    readonly log: KonteksLog & { readonly alasan: string };
  }): Promise<HasilTindakanCod>;
}

function galat(e: unknown): never {
  if (e instanceof GalatPenyelesaianCod) {
    const kode =
      e.kode === "KONFLIK" || e.kode === "TIDAK_TERBUKA" || e.kode === "SUDAH_ADA_KONFIRMASI"
        ? "KONFLIK"
        : "DITOLAK";
    throw new GalatRepoAdmin(kode, e.message);
  }
  throw e;
}

async function bacaKonfigCod(q: Db | Tx): Promise<{ ambang: number | null; maks: number | null }> {
  const r = await q.execute<{ kunci: string; teks: string | null }>(sql`
    SELECT kunci, nilai::text AS teks FROM konfigurasi
     WHERE kunci IN (${KUNCI_KONFIG_PENYELESAIAN_COD.ambangFourEyesRp},
                     ${KUNCI_KONFIG_PENYELESAIAN_COD.maksJadwalUlang})`);
  const peta = new Map(
    r.rows.map((b) => [b.kunci, b.teks === null ? null : (JSON.parse(b.teks) as unknown)]),
  );
  return {
    ambang: bacaAmbangFourEyesCod(peta.get(KUNCI_KONFIG_PENYELESAIAN_COD.ambangFourEyesRp)),
    maks: bacaMaksJadwalUlangCod(peta.get(KUNCI_KONFIG_PENYELESAIAN_COD.maksJadwalUlang)),
  };
}

const KOLOM_PESANAN = sql`
  i.id, i.nomor, i.status, i.total_rp::text AS total_rp, i.saldo_dipakai_rp::text AS saldo_dipakai_rp,
  i.sisa_bayar_rp::text AS sisa_bayar_rp, i.diterbitkan_pada, s.tanggal::text AS tanggal,
  s.mulai::text AS mulai, s.selesai::text AS selesai, p.jumlah_gagal_antar, p.versi::text AS versi`;

const SELECT_KONFIRMASI = sql`
  SELECT k.id, k.invoice_id, k.jumlah_rp::text AS jumlah_rp, k.nomor_bukti, k.status, k.perlu_persetujuan,
         k.dicatat_oleh, a1.nama AS dicatat_nama, k.dicatat_pada, a2.nama AS diputus_nama, k.diputus_pada
    FROM konfirmasi_tunai_cod k
    LEFT JOIN admin a1 ON a1.id = k.dicatat_oleh
    LEFT JOIN admin a2 ON a2.id = k.diputus_oleh`;

function keKonfirmasi(r: Record<string, unknown>): KonfirmasiTunaiAdmin {
  return {
    id: String(r["id"]),
    jumlahRp: Number(r["jumlah_rp"]),
    nomorBukti: String(r["nomor_bukti"]),
    status: String(r["status"]),
    perluPersetujuan: r["perlu_persetujuan"] === true,
    dicatatOlehId: String(r["dicatat_oleh"]),
    dicatatOlehNama: (r["dicatat_nama"] as string | null) ?? null,
    dicatatPada: tgl(r["dicatat_pada"]) ?? new Date(0),
    diputusOlehNama: (r["diputus_nama"] as string | null) ?? null,
    diputusPada: tgl(r["diputus_pada"]),
  };
}

function kePesanan(
  r: Record<string, unknown>,
  menunggu: KonfirmasiTunaiAdmin | null,
): PesananCodAdmin {
  return {
    invoiceId: String(r["id"]),
    nomor: String(r["nomor"]),
    status: String(r["status"]),
    totalRp: Number(r["total_rp"]),
    saldoDipakaiRp: Number(r["saldo_dipakai_rp"]),
    sisaBayarRp: Number(r["sisa_bayar_rp"]),
    diterbitkanPada: tgl(r["diterbitkan_pada"]) ?? new Date(0),
    slot: {
      tanggal: String(r["tanggal"]),
      mulai: String(r["mulai"]).slice(0, 5),
      selesai: String(r["selesai"]).slice(0, 5),
    },
    jumlahGagalAntar: Number(r["jumlah_gagal_antar"]),
    versi: String(r["versi"]),
    konfirmasiMenunggu: menunggu,
  };
}

interface Terkunci {
  readonly status: string;
  readonly sisaBayarRp: number;
  readonly saldoDipakaiRp: number;
  readonly pembayarAkunId: string;
  readonly versi: string;
  readonly jumlahGagalAntar: number;
}

/** invoice FOR UPDATE → pesanan_individu FOR UPDATE. Bukan COD → BUKAN_COD; versi beda → KONFLIK. */
async function kunciPesananCod(tx: Tx, invoiceId: string, versiSebelum: string): Promise<Terkunci> {
  const ir = await tx.execute<{
    status: string;
    metode_bayar: string;
    sisa_bayar_rp: string;
    saldo_dipakai_rp: string;
    pembayar_akun_id: string;
  }>(sql`
    SELECT status, metode_bayar, sisa_bayar_rp::text AS sisa_bayar_rp,
           saldo_dipakai_rp::text AS saldo_dipakai_rp, pembayar_akun_id
      FROM invoice WHERE id = ${invoiceId} FOR UPDATE`);
  const i = ir.rows[0];
  if (!i) throw new GalatRepoAdmin("TIDAK_ADA", "Pesanan tidak ditemukan.");
  if (i.metode_bayar !== "COD") {
    throw new GalatPenyelesaianCod("BUKAN_COD", "Pesanan ini bukan pesanan bayar di tempat.");
  }
  const pr = await tx.execute<{ versi: string; jumlah_gagal_antar: number }>(sql`
    SELECT versi::text AS versi, jumlah_gagal_antar FROM pesanan_individu
     WHERE invoice_id = ${invoiceId} FOR UPDATE`);
  const p = pr.rows[0];
  if (!p) throw new GalatRepoAdmin("TIDAK_ADA", "Pesanan tidak ditemukan.");
  if (p.versi !== versiSebelum) {
    throw new GalatPenyelesaianCod(
      "KONFLIK",
      "Pesanan ini sudah berubah. Muat ulang lalu periksa lagi.",
    );
  }
  if (i.status !== "DITERBITKAN") {
    throw new GalatPenyelesaianCod(
      "TIDAK_TERBUKA",
      "Pesanan ini sudah selesai atau dibatalkan. Muat ulang lalu periksa lagi.",
    );
  }
  return {
    status: i.status,
    sisaBayarRp: Number(i.sisa_bayar_rp),
    saldoDipakaiRp: Number(i.saldo_dipakai_rp),
    pembayarAkunId: i.pembayar_akun_id,
    versi: p.versi,
    jumlahGagalAntar: p.jumlah_gagal_antar,
  };
}

async function naikVersi(tx: Tx, invoiceId: string, tambahGagal: boolean): Promise<string> {
  const r = await tx.execute<{ versi: string }>(sql`
    UPDATE pesanan_individu
       SET versi = versi + 1, diubah_pada = now(),
           jumlah_gagal_antar = jumlah_gagal_antar + ${tambahGagal ? 1 : 0}
     WHERE invoice_id = ${invoiceId}
    RETURNING versi::text AS versi`);
  const v = r.rows[0]?.versi;
  if (v === undefined) throw new Error("pesanan_individu hilang di dalam kunci");
  return v;
}

async function lunaskan(tx: Tx, invoiceId: string): Promise<void> {
  const r = await tx.execute(sql`
    UPDATE invoice SET status = 'LUNAS', lunas_pada = clock_timestamp()
     WHERE id = ${invoiceId} AND status = 'DITERBITKAN' AND metode_bayar = 'COD'`);
  if (r.rowCount !== 1) throw new Error("invoice COD tidak DITERBITKAN di dalam kunci");
}

async function konfirmasiMenunggu(tx: Db | Tx, invoiceId: string, kunci: boolean) {
  const r = await tx.execute(sql`
    ${SELECT_KONFIRMASI}
     WHERE k.invoice_id = ${invoiceId} AND k.status = 'MENUNGGU_PERSETUJUAN'
     ${kunci ? sql`FOR UPDATE OF k` : sql``}`);
  return r.rows[0] ? keKonfirmasi(r.rows[0]) : null;
}

/** T-063 AC-02: catatan selisih tunai yang hidup (menunggu owner / disetujui) menutup jalur tunai & antar. */
async function selisihHidup(tx: Tx, invoiceId: string): Promise<boolean> {
  const r = await tx.execute<{ ada: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM selisih_tunai_cod WHERE invoice_id = ${invoiceId}
                     AND status IN ('MENUNGGU_PERSETUJUAN', 'DISETUJUI')) AS ada`);
  return r.rows[0]?.ada === true;
}

/** K-54 (sementara): batal manual hanya bila paket belum ada atau masih DIKEMAS (barang belum berangkat). */
export function bolehBatalManualCod(statusPaket: string | null): boolean {
  return statusPaket === null || statusPaket === "DIKEMAS";
}

export const PESAN_BATAL_MANUAL_SUDAH_KIRIM =
  "Barang pesanan ini sudah berangkat atau diterima. Catat gagal antar / penolakan, atau tunai, bukan pembatalan manual.";

/**
 * Efek pembatalan pesanan COD (dipakai gagal antar/ditolak §10.3 dan pembatalan manual admin K-54). Pemanggil WAJIB
 * sudah memegang reservasi_stok invoice → invoice → pesanan_individu (urutan kunci header). Invoice DITERBITKAN →
 * DIBATALKAN; K-55: tanpa tagihan ongkir, hanya saldo yang dipakai kembali (SALDO_BALIK, T-021; akun tidak aktif →
 * tinjauan DANA_DITAHAN); reservasi stok AKTIF dilepas. Hasil: saldo yang benar-benar dikembalikan transaksi ini.
 */
async function batalkanInvoiceCodTx(
  tx: Tx,
  invoiceId: string,
  pembayarAkunId: string,
  sumber: "COD_BATAL" | "COD_BATAL_ADMIN",
): Promise<number> {
  const u = await tx.execute(sql`
    UPDATE invoice SET status = 'DIBATALKAN'
     WHERE id = ${invoiceId} AND status = 'DITERBITKAN' AND metode_bayar = 'COD'`);
  if (u.rowCount !== 1) throw new Error("invoice COD tidak DITERBITKAN di dalam kunci");
  let saldoBalikRp = 0;
  await kunciLedgerBatch(tx, { invoiceIds: [invoiceId], akunIds: [pembayarAkunId] });
  const sb = await kembalikanSaldoInvoice(tx, { invoiceId });
  if (sb.ok) {
    if (!sb.duplikat) saldoBalikRp = sb.jumlahRp;
  } else {
    await tx
      .insert(antreanTinjauan)
      .values({
        jenis: "DANA_DITAHAN",
        entitasJenis: "invoice",
        entitasId: invoiceId,
        data: { jenis: "SALDO_BALIK", kode: sb.kode, sumber },
      })
      .onConflictDoNothing();
  }
  await tx.execute(sql`
    UPDATE reservasi_stok SET status = 'DILEPAS', selesai_pada = clock_timestamp()
     WHERE status = 'AKTIF'
       AND baris_invoice_id IN (SELECT id FROM baris_invoice WHERE invoice_id = ${invoiceId})`);
  return saldoBalikRp;
}

export function buatRepoPenyelesaianCod(db: Db): RepoPenyelesaianCod {
  return {
    async daftarTerbuka(halaman, perHalaman) {
      const dari = sql`
        invoice i JOIN pesanan_individu p ON p.invoice_id = i.id JOIN slot_kirim s ON s.id = p.slot_kirim_id
         WHERE i.metode_bayar = 'COD' AND i.status = 'DITERBITKAN'`;
      const [isi, total] = await Promise.all([
        db.execute(sql`
          SELECT ${KOLOM_PESANAN} FROM ${dari}
           ORDER BY s.tanggal, s.mulai, i.diterbitkan_pada, i.id
           LIMIT ${perHalaman} OFFSET ${(halaman - 1) * perHalaman}`),
        db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${dari}`),
      ]);
      const ids = isi.rows.map((r) => sql`${String(r["id"])}::uuid`);
      const menunggu = new Map<string, KonfirmasiTunaiAdmin>();
      if (ids.length > 0) {
        const k = await db.execute(sql`
          ${SELECT_KONFIRMASI}
           WHERE k.status = 'MENUNGGU_PERSETUJUAN' AND k.invoice_id IN (${sql.join(ids, sql`, `)})`);
        for (const r of k.rows) menunggu.set(String(r["invoice_id"]), keKonfirmasi(r));
      }
      return {
        isi: isi.rows.map((r) => kePesanan(r, menunggu.get(String(r["id"])) ?? null)),
        total: total.rows[0]?.n ?? 0,
      };
    },

    async detail(invoiceId) {
      const r = await db.execute(sql`
        SELECT ${KOLOM_PESANAN}
          FROM invoice i JOIN pesanan_individu p ON p.invoice_id = i.id
          JOIN slot_kirim s ON s.id = p.slot_kirim_id
         WHERE i.id = ${invoiceId} AND i.metode_bayar = 'COD'`);
      const b = r.rows[0];
      if (!b) return null;
      const [k, e, konfig] = await Promise.all([
        db.execute(
          sql`${SELECT_KONFIRMASI} WHERE k.invoice_id = ${invoiceId} ORDER BY k.dicatat_pada DESC`,
        ),
        db.execute(sql`
          SELECT e.percobaan_ke, e.jenis, e.alasan, e.membatalkan, e.dibuat_pada, a.nama AS admin_nama
            FROM kejadian_antar_cod e LEFT JOIN admin a ON a.id = e.admin_id
           WHERE e.invoice_id = ${invoiceId} ORDER BY e.percobaan_ke`),
        bacaKonfigCod(db),
      ]);
      const konfirmasi = k.rows.map(keKonfirmasi);
      return {
        ...kePesanan(b, konfirmasi.find((x) => x.status === "MENUNGGU_PERSETUJUAN") ?? null),
        konfirmasi,
        kejadian: e.rows.map((x) => ({
          percobaanKe: Number(x["percobaan_ke"]),
          jenis: String(x["jenis"]),
          alasan: String(x["alasan"]),
          membatalkan: x["membatalkan"] === true,
          adminNama: (x["admin_nama"] as string | null) ?? null,
          dibuatPada: tgl(x["dibuat_pada"]) ?? new Date(0),
        })),
        ambangFourEyesRp: konfig.ambang,
        maksJadwalUlang: konfig.maks,
      };
    },

    catatTunai: (m) =>
      db
        .transaction(async (tx): Promise<HasilTindakanCod> => {
          const alasan = validasiAlasanCod(m.log.alasan);
          const bukti = validasiNomorBuktiCod(m.nomorBukti);
          const t = await kunciPesananCod(tx, m.invoiceId, m.versiSebelum);
          if (await konfirmasiMenunggu(tx, m.invoiceId, true)) {
            throw new GalatPenyelesaianCod(
              "SUDAH_ADA_KONFIRMASI",
              "Tunai pesanan ini sudah dicatat dan menunggu persetujuan admin lain.",
            );
          }
          if (await selisihHidup(tx, m.invoiceId)) {
            throw new GalatPenyelesaianCod(
              "SUDAH_ADA_KONFIRMASI",
              "Selisih tunai pesanan ini sudah dicatat dan menunggu persetujuan owner.",
            );
          }
          cekJumlahTunai(m.jumlahRp, t.sisaBayarRp);
          const { ambang } = await bacaKonfigCod(tx);
          const perlu = perluPersetujuanKeduaCod(m.jumlahRp, ambang);
          const k = await tx.execute<{ id: string }>(sql`
            INSERT INTO konfirmasi_tunai_cod (invoice_id, jumlah_rp, nomor_bukti, perlu_persetujuan, status,
                                              dicatat_oleh, alasan_catat, diputus_pada)
            VALUES (${m.invoiceId}, ${m.jumlahRp}, ${bukti}, ${perlu},
                    ${perlu ? "MENUNGGU_PERSETUJUAN" : "DISETUJUI"}, ${m.log.adminId}, ${alasan},
                    ${perlu ? null : sql`clock_timestamp()`})
            RETURNING id`);
          const konfirmasiId = String(k.rows[0]?.id);
          if (!perlu) await lunaskan(tx, m.invoiceId);
          const versi = await naikVersi(tx, m.invoiceId, false);
          const status = perlu ? "MENUNGGU_PERSETUJUAN" : "DISETUJUI";
          await tx.insert(logAdmin).values({
            adminId: m.log.adminId,
            izinKode: m.log.izinKode,
            entitasJenis: "konfirmasi_tunai_cod",
            entitasId: konfirmasiId,
            sebelum: { statusInvoice: "DITERBITKAN", versi: t.versi },
            sesudah: { status, jumlahRp: m.jumlahRp, nomorBukti: bukti, invoiceId: m.invoiceId },
            alasan,
            ipHmac: m.log.ipHmac,
          });
          await tx.insert(logAudit).values({
            jenis: "COD_TUNAI_DICATAT",
            aktor: "ADMIN",
            refJenis: "invoice",
            refId: m.invoiceId,
            data: { adminId: m.log.adminId, konfirmasiId, status, perluPersetujuan: perlu },
          });
          return {
            statusInvoice: perlu ? "DITERBITKAN" : "LUNAS",
            versi,
            statusKonfirmasi: status,
          };
        })
        .catch(galat),

    putuskanTunai: (m) =>
      db
        .transaction(async (tx): Promise<HasilTindakanCod> => {
          const alasan = validasiAlasanCod(m.log.alasan);
          const t = await kunciPesananCod(tx, m.invoiceId, m.versiSebelum);
          const k = await konfirmasiMenunggu(tx, m.invoiceId, true);
          if (k?.id !== m.konfirmasiId) {
            throw new GalatPenyelesaianCod(
              "TIDAK_ADA_KONFIRMASI",
              "Tidak ada konfirmasi tunai yang menunggu untuk pesanan ini.",
            );
          }
          // K-60 four-eyes (CHECK DB juga menolak): pencatat tidak boleh menyetujui/menolak sendiri.
          if (k.dicatatOlehId === m.log.adminId) {
            throw new GalatPenyelesaianCod(
              "ADMIN_SAMA",
              "Konfirmasi tunai harus diputus admin lain, bukan admin yang mencatatnya.",
            );
          }
          if (m.setuju) cekJumlahTunai(k.jumlahRp, t.sisaBayarRp);
          const status = m.setuju ? "DISETUJUI" : "DITOLAK";
          const u = await tx.execute(sql`
            UPDATE konfirmasi_tunai_cod
               SET status = ${status}, diputus_oleh = ${m.log.adminId}, diputus_pada = clock_timestamp(),
                   alasan_putus = ${alasan}, diubah_pada = now()
             WHERE id = ${k.id} AND status = 'MENUNGGU_PERSETUJUAN'`);
          if (u.rowCount !== 1) throw new Error("konfirmasi tunai berubah di dalam kunci");
          if (m.setuju) await lunaskan(tx, m.invoiceId);
          const versi = await naikVersi(tx, m.invoiceId, false);
          await tx.insert(logAdmin).values({
            adminId: m.log.adminId,
            izinKode: m.log.izinKode,
            entitasJenis: "konfirmasi_tunai_cod",
            entitasId: k.id,
            sebelum: { status: "MENUNGGU_PERSETUJUAN", versi: t.versi },
            sesudah: { status, invoiceId: m.invoiceId },
            alasan,
            ipHmac: m.log.ipHmac,
          });
          await tx.insert(logAudit).values({
            jenis: m.setuju ? "COD_TUNAI_DISETUJUI" : "COD_TUNAI_DITOLAK",
            aktor: "ADMIN",
            refJenis: "invoice",
            refId: m.invoiceId,
            data: { adminId: m.log.adminId, konfirmasiId: k.id, pencatatId: k.dicatatOlehId },
          });
          return {
            statusInvoice: m.setuju ? "LUNAS" : "DITERBITKAN",
            versi,
            statusKonfirmasi: status,
          };
        })
        .catch(galat),

    catatAntar: (m) =>
      db
        .transaction(async (tx): Promise<HasilTindakanCod> => {
          const alasan = validasiAlasanCod(m.log.alasan);
          // Posisi "stok SKU" lebih dulu (jalur batal melepas reservasi), lalu invoice → pesanan_individu.
          await tx.execute(sql`
            SELECT r.id FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
             WHERE b.invoice_id = ${m.invoiceId} ORDER BY r.id FOR UPDATE OF r`);
          const t = await kunciPesananCod(tx, m.invoiceId, m.versiSebelum);
          if (await konfirmasiMenunggu(tx, m.invoiceId, true)) {
            throw new GalatPenyelesaianCod(
              "SUDAH_ADA_KONFIRMASI",
              "Tunai pesanan ini sudah dicatat dan menunggu persetujuan. Putuskan konfirmasi itu dulu.",
            );
          }
          if (await selisihHidup(tx, m.invoiceId)) {
            throw new GalatPenyelesaianCod(
              "SUDAH_ADA_KONFIRMASI",
              "Selisih tunai pesanan ini sudah dicatat dan menunggu persetujuan owner. Putuskan dulu.",
            );
          }
          const n = await tx.execute<{ n: number }>(sql`
            SELECT count(*)::int AS n FROM kejadian_antar_cod WHERE invoice_id = ${m.invoiceId}`);
          const percobaanKe = (n.rows[0]?.n ?? 0) + 1;
          let batalkan: boolean;
          if (m.jenis === "DITOLAK") {
            batalkan = true;
          } else {
            const { maks } = await bacaKonfigCod(tx);
            batalkan = putuskanGagalAntar(t.jumlahGagalAntar, maks).batalkan;
          }
          await tx.execute(sql`
            INSERT INTO kejadian_antar_cod (invoice_id, jenis, alasan, admin_id, percobaan_ke, membatalkan)
            VALUES (${m.invoiceId}, ${m.jenis}, ${alasan}, ${m.log.adminId}, ${percobaanKe}, ${batalkan})`);
          const saldoBalikRp = batalkan
            ? await batalkanInvoiceCodTx(tx, m.invoiceId, t.pembayarAkunId, "COD_BATAL")
            : 0;
          const versi = await naikVersi(tx, m.invoiceId, m.jenis === "GAGAL_ANTAR");
          const statusInvoice = batalkan ? "DIBATALKAN" : "DITERBITKAN";
          await tx.insert(logAdmin).values({
            adminId: m.log.adminId,
            izinKode: m.log.izinKode,
            entitasJenis: "invoice",
            entitasId: m.invoiceId,
            sebelum: { statusInvoice: "DITERBITKAN", versi: t.versi },
            sesudah: { statusInvoice, kejadian: m.jenis, percobaanKe },
            alasan,
            ipHmac: m.log.ipHmac,
          });
          await tx.insert(logAudit).values({
            jenis: m.jenis === "DITOLAK" ? "COD_DITOLAK" : "COD_GAGAL_ANTAR",
            aktor: "ADMIN",
            refJenis: "invoice",
            refId: m.invoiceId,
            data: {
              adminId: m.log.adminId,
              percobaanKe,
              dibatalkan: batalkan,
              saldoBalikRp,
            },
          });
          return { statusInvoice, versi, saldoBalikRp };
        })
        .catch(galat),

    batalkanManual: (m) =>
      db
        .transaction(async (tx): Promise<HasilTindakanCod> => {
          const alasan = validasiAlasanCod(m.log.alasan);
          // Urutan kunci sama dengan catatAntar: reservasi_stok → invoice → pesanan_individu → konfirmasi.
          await tx.execute(sql`
            SELECT r.id FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
             WHERE b.invoice_id = ${m.invoiceId} ORDER BY r.id FOR UPDATE OF r`);
          const t = await kunciPesananCod(tx, m.invoiceId, m.versiSebelum);
          if (await konfirmasiMenunggu(tx, m.invoiceId, true)) {
            throw new GalatPenyelesaianCod(
              "SUDAH_ADA_KONFIRMASI",
              "Tunai pesanan ini sudah dicatat dan menunggu persetujuan. Putuskan konfirmasi itu dulu.",
            );
          }
          if (await selisihHidup(tx, m.invoiceId)) {
            throw new GalatPenyelesaianCod(
              "SUDAH_ADA_KONFIRMASI",
              "Selisih tunai pesanan ini sudah dicatat dan menunggu persetujuan owner. Putuskan dulu.",
            );
          }
          // ATURAN SEMENTARA K-54 (review T-072): hanya sebelum barang berangkat (paket belum ada / DIKEMAS).
          // Sesudah dikirim, gagal antar / ditolak dicatat lewat catatAntar agar KPI COD menghitungnya (K-52);
          // barang diterima → catat tunai / selisih.
          const pk = await tx.execute<{ status: string }>(sql`
            SELECT status FROM paket WHERE invoice_id = ${m.invoiceId} FOR UPDATE`);
          const statusPaket = pk.rows[0]?.status ?? null;
          if (!bolehBatalManualCod(statusPaket)) {
            throw new GalatPenyelesaianCod("TIDAK_TERBUKA", PESAN_BATAL_MANUAL_SUDAH_KIRIM);
          }
          const saldoBalikRp = await batalkanInvoiceCodTx(
            tx,
            m.invoiceId,
            t.pembayarAkunId,
            "COD_BATAL_ADMIN",
          );
          // Penanda batal (pembeli melihat "dibatalkan NEKAT"); trigger pesanan_individu mewajibkan versi + 1.
          const u = await tx.execute<{ versi: string }>(sql`
            UPDATE pesanan_individu
               SET dibatalkan_pada = clock_timestamp(), alasan_batal = 'ADMIN_COD', versi = versi + 1,
                   diubah_pada = now()
             WHERE invoice_id = ${m.invoiceId} AND dibatalkan_pada IS NULL
            RETURNING versi::text AS versi`);
          const versi = u.rows[0]?.versi;
          if (versi === undefined)
            throw new Error("pesanan_individu sudah ditandai batal di dalam kunci");
          await tx.insert(logAdmin).values({
            adminId: m.log.adminId,
            izinKode: m.log.izinKode,
            entitasJenis: "invoice",
            entitasId: m.invoiceId,
            sebelum: { statusInvoice: "DITERBITKAN", versi: t.versi, statusPaket },
            sesudah: { statusInvoice: "DIBATALKAN", alasanBatal: "ADMIN_COD", saldoBalikRp },
            alasan,
            ipHmac: m.log.ipHmac,
          });
          await tx.insert(logAudit).values({
            jenis: "COD_DIBATALKAN_ADMIN",
            aktor: "ADMIN",
            refJenis: "invoice",
            refId: m.invoiceId,
            data: { adminId: m.log.adminId, saldoBalikRp, statusPaket },
          });
          // WA ke pembeli: belum ada template "pesanan dibatalkan NEKAT" yang disetujui Meta (N-01) → tanpa WA.
          return { statusInvoice: "DIBATALKAN", versi, saldoBalikRp };
        })
        .catch(galat),
  };
}
