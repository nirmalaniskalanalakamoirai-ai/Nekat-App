// Rute tagihan & pembayaran pembeli (T-029, docs/flow/pembayaran.md §5.1, H-10):
//   POST /api/tagihan/:id/bayar        { metode: QRIS|VA, kanal? } → instruksi bayar (idempoten, §4.2)
//                                      { metode: COD } → 422 COD_TIDAK_UNTUK_GRUP (T-034, K-31; milik akun dulu)
//                                      / 422 COD_DIPILIH_SAAT_CHECKOUT (pesanan individu XENDIT, T-051)
//   POST /api/tagihan/:id/bayar-saldo  { jumlahDisetujuiRp } → lunasi penuh dengan saldo (T-065; hanya tagihan
//                                      yang QR lamanya terbayar terlambat — WH-05 jalur SALDO, rekomendasi agen)
//   GET  /api/tagihan/:id/pembayaran   → status tagihan + pembayaran terbaru (dipolling FE). C16-01: akun
//                                      DIBEKUKAN boleh membaca (mutasi tetap 403 AKUN_DIBEKUKAN)
// Nominal selalu dari server; klien tidak pernah mengirim nominal/akun (§3.1). Tagihan akun lain → 404.
// Respons memuat QR string / nomor VA → `Cache-Control: no-store`; tidak ada log body (Fastify tidak
// mencatat body; jangan tambahkan). GET tidak memanggil Xendit (status lunas datang dari T-030).
//
// AUTENTIKASI (T-016c): `hookAutentikasi` bersama; server.ts menyuntikkan sesi login OTP T-016. Login
// nonaktif → 401 (gagal tertutup). POST wajib CSRF (403 CSRF_TIDAK_VALID); akun dibekukan/dihapus → 403.
// X-06: POST bayar dibatasi per akun (jendela 1 menit, memori per proses; H3: 1 VPS) → 429 + Retry-After.
import type { RepoBayarSaldo } from "@nekat/db";
import type {
  JenisHasilBayar,
  LayananBayar,
  PembayaranTersimpan,
  RepoPembayaran,
  TagihanUntukBayar,
} from "@nekat/domain";
import { GalatBayar, PESAN_TOLAK_COD } from "@nekat/domain";
import {
  permintaanBayarSchema,
  tagihanBayarSchema,
  type PembayaranTampil,
  type TagihanBayar,
} from "@nekat/shared";
import type { FastifyReply } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  type FastifyPluginCallbackZod,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { BatasLaju } from "../admin/http-util.js";
import {
  GALAT_BELUM_MASUK,
  hookAutentikasi,
  tolakSemuaSampaiT016,
  type AutentikasiPembeli,
} from "../pembeli/autentikasi.js";

export interface OpsiRuteTagihan {
  /** null = DB/gateway belum dikonfigurasi (503 setelah lolos autentikasi). */
  readonly layanan: LayananBayar | null;
  readonly repoBaca: Pick<RepoPembayaran, "baca"> | null;
  /** T-065 bayar dengan saldo; null/undefined = 503 setelah lolos autentikasi. */
  readonly repoBayarSaldo?: RepoBayarSaldo | null;
  readonly autentikasi?: AutentikasiPembeli;
  readonly jam?: () => Date;
  /** X-06: maks POST bayar per akun per menit. Bawaan `BATAS_BAYAR_PER_AKUN_PER_MENIT_BAWAAN`. */
  readonly batasBayarPerAkunPerMenit?: number;
  /** Jam untuk batas laju (ms epoch); tes saja. */
  readonly jamBatasMs?: () => number;
}

/**
 * X-06 bawaan: 10 POST bayar per akun per menit. Pembeli normal paling banyak beberapa kali (ganti
 * metode/bank); bayar idempoten, jadi batas ini hanya meredam panggilan berlebih ke gateway.
 */
export const BATAS_BAYAR_PER_AKUN_PER_MENIT_BAWAAN = 10;

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });
const skemaParam = z.object({ id: z.uuid() });
/**
 * T-034: `metode: "COD"` dikenali (bukan 400) agar API menjawab dengan kode yang jelas. COD tidak pernah
 * dibayar lewat rute ini: COD dipilih saat penerbitan pesanan INDIVIDU (pembayaran.md §10.2.5, T-051
 * `POST /api/pesanan-individu`). Tagihan grup → 422 COD_TIDAK_UNTUK_GRUP (K-31); pesanan individu XENDIT →
 * 422 COD_DIPILIH_SAAT_CHECKOUT; invoice COD tidak terlihat di rute ini (404) — semuanya setelah cek milik.
 */
const skemaBodyBayar = z.union([
  permintaanBayarSchema,
  z.strictObject({ metode: z.literal("COD") }),
]);

const GALAT = {
  INPUT_TIDAK_VALID: { kode: "INPUT_TIDAK_VALID", pesan: "Permintaan tidak valid." },
  BELUM_SIAP: {
    kode: "PEMBAYARAN_GANGGUAN",
    pesan: "Pembayaran sedang gangguan. Coba lagi beberapa menit.",
  },
  TIDAK_DITEMUKAN: { kode: "TAGIHAN_TIDAK_DITEMUKAN", pesan: "Tagihan tidak ditemukan." },
  TERLALU_SERING: {
    kode: "TERLALU_SERING",
    pesan: "Terlalu sering mencoba bayar. Tunggu sebentar lalu coba lagi.",
  },
  COD_TIDAK_UNTUK_GRUP: {
    kode: "COD_TIDAK_UNTUK_GRUP",
    pesan: PESAN_TOLAK_COD.COD_TIDAK_UNTUK_GRUP,
  },
  COD_DIPILIH_SAAT_CHECKOUT: {
    kode: "COD_DIPILIH_SAAT_CHECKOUT",
    pesan: "Bayar di tempat hanya bisa dipilih saat membuat pesanan, bukan untuk tagihan ini.",
  },
  INTERNAL: { kode: "INTERNAL", pesan: "Terjadi kesalahan. Coba lagi nanti." },
} as const;

const STATUS_GALAT: Record<GalatBayar["kode"], 403 | 404 | 409 | 422 | 503> = {
  TAGIHAN_TIDAK_DITEMUKAN: 404,
  TAGIHAN_TIDAK_AKTIF: 409,
  TAGIHAN_KEDALUWARSA: 409,
  SUDAH_LUNAS: 409,
  PEMBAYARAN_DITINJAU: 409,
  PEMBAYARAN_TERLAMBAT_ADA: 409,
  BAYAR_SALDO_TIDAK_TERSEDIA: 409,
  SALDO_KURANG: 409,
  TOTAL_BERUBAH: 409,
  AKUN_DIBEKUKAN: 403,
  METODE_TIDAK_DIIZINKAN: 422,
  KANAL_TIDAK_VALID: 422,
  GATEWAY_TIDAK_AKTIF: 503,
};

function kePembayaranTampil(p: PembayaranTersimpan, masihBisaDibayar: boolean): PembayaranTampil {
  // Instruksi hanya untuk pembayaran yang masih bisa dibayar: baris MENUNGGU, invoice DITERBITKAN, dan
  // jam server < kedaluwarsa (kurangi paparan QR/VA lama & cegah bayar setelah TTL lewat antarmuka kita).
  const instruksi = p.status === "MENUNGGU" && masihBisaDibayar ? p.instruksi : null;
  return {
    id: p.id,
    metode: p.metode,
    kanal: p.kanal,
    jumlahRp: p.jumlahRp,
    status: p.status,
    tahap:
      p.status === "MENUNGGU" && (p.instruksi === null || p.xenditRef === null)
        ? "MENYIAPKAN"
        : "SIAP",
    instruksi,
    kedaluwarsaPada: p.kedaluwarsaPada.toISOString(),
    alasanGagal: p.alasanGagal,
  };
}

export const ruteTagihan: FastifyPluginCallbackZod<OpsiRuteTagihan> = (r, opsi, selesai) => {
  const jam = opsi.jam ?? (() => new Date());
  const batasBayar = new BatasLaju({
    maks: opsi.batasBayarPerAkunPerMenit ?? BATAS_BAYAR_PER_AKUN_PER_MENIT_BAWAAN,
    jendelaMs: 60_000,
    ...(opsi.jamBatasMs ? { sekarang: opsi.jamBatasMs } : {}),
  });

  const keDto = (
    tagihan: TagihanUntukBayar,
    p: PembayaranTersimpan | null,
    hasil: JenisHasilBayar | null,
    hanyaBaca = false,
  ): TagihanBayar => {
    const gw = opsi.layanan?.gateway ?? null;
    const sekarang = jam();
    // Audit O-3 (C16-01): akun DIBEKUKAN hanya membaca status — tanpa instruksi QR/VA yang bisa dibayar.
    const masihBisaDibayar =
      !hanyaBaca &&
      tagihan.status === "DITERBITKAN" &&
      sekarang.getTime() < tagihan.kedaluwarsaPada.getTime() &&
      (p === null || sekarang.getTime() < p.kedaluwarsaPada.getTime());
    const terbuka = masihBisaDibayar && gw !== null;
    return {
      tagihan: {
        id: tagihan.id,
        nomor: tagihan.nomor,
        status: tagihan.status,
        totalRp: tagihan.totalRp,
        saldoDipakaiRp: tagihan.saldoDipakaiRp,
        sisaBayarRp: tagihan.sisaBayarRp,
        kedaluwarsaPada: tagihan.kedaluwarsaPada.toISOString(),
        gabungan: tagihan.gabungan,
      },
      pembayaran: p ? kePembayaranTampil(p, masihBisaDibayar) : null,
      metodeTersedia: terbuka
        ? [
            { metode: "QRIS" as const, kanal: [] },
            { metode: "VA" as const, kanal: [...gw.kanalVa] },
          ]
        : [],
      waktuServer: sekarang.toISOString(),
      hasil,
      ...(hanyaBaca ? { hanyaBaca: true } : {}),
    };
  };

  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    if (err instanceof GalatBayar) {
      return reply.code(STATUS_GALAT[err.kode]).send({ kode: err.kode, pesan: err.message });
    }
    // Objek galat bisa memuat isi query (instruksi); catat nama & pesan saja.
    req.log.error(
      { galat: err instanceof Error ? err.name : "unknown" },
      "tagihan: galat tak terduga",
    );
    return reply.code(500).send(GALAT.INTERNAL);
  });

  // C16-01 (DIPUTUSKAN 2026-12-24 sementara): akun DIBEKUKAN boleh GET status tagihan; POST tetap 403.
  r.addHook(
    "onRequest",
    hookAutentikasi(opsi.autentikasi ?? tolakSemuaSampaiT016, undefined, { bekuBolehBaca: true }),
  );
  r.addHook("onSend", async (_req, reply: FastifyReply) => {
    void reply.header("cache-control", "no-store");
  });

  const respons = {
    200: tagihanBayarSchema,
    400: skemaGalat,
    401: skemaGalat,
    403: skemaGalat,
    404: skemaGalat,
    409: skemaGalat,
    422: skemaGalat,
    429: skemaGalat,
    503: skemaGalat,
  };

  r.post(
    "/api/tagihan/:id/bayar",
    {
      schema: { params: skemaParam, body: skemaBodyBayar, response: respons },
      // X-06: setelah autentikasi (onRequest) & validasi; dihitung per akun sesi, bukan per IP.
      preHandler: async (req, reply) => {
        const akunId = req.akunSesi?.akunId;
        if (!akunId) return;
        if (!batasBayar.ambil(akunId)) {
          await reply
            .code(429)
            .header("retry-after", String(batasBayar.sisaDetik(akunId)))
            .send(GALAT.TERLALU_SERING);
        }
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      const body = req.body;
      if (body.metode === "COD") {
        // Kepemilikan dulu (tagihan akun lain / tidak ada → 404, CWE-639), lalu K-31.
        if (!opsi.repoBaca) return reply.code(503).send(GALAT.BELUM_SIAP);
        const d = await opsi.repoBaca.baca(req.params.id, sesi.akunId);
        if (!d) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
        return reply
          .code(422)
          .send(
            d.tagihan.jenis === "INDIVIDU"
              ? GALAT.COD_DIPILIH_SAAT_CHECKOUT
              : GALAT.COD_TIDAK_UNTUK_GRUP,
          );
      }
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      const h = await opsi.layanan.mulaiBayar({
        invoiceId: req.params.id,
        akunId: sesi.akunId,
        metode: body.metode,
        kanal: body.kanal ?? null,
      });
      return keDto(h.tagihan, h.pembayaran, h.hasil);
    },
  );

  r.post(
    "/api/tagihan/:id/bayar-saldo",
    {
      schema: {
        params: skemaParam,
        body: z.strictObject({
          jumlahDisetujuiRp: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
        }),
        response: respons,
      },
      // X-06: batas laju yang sama dengan POST bayar (per akun sesi).
      preHandler: async (req, reply) => {
        const akunId = req.akunSesi?.akunId;
        if (!akunId) return;
        if (!batasBayar.ambil(akunId)) {
          await reply
            .code(429)
            .header("retry-after", String(batasBayar.sisaDetik(akunId)))
            .send(GALAT.TERLALU_SERING);
        }
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.repoBayarSaldo) return reply.code(503).send(GALAT.BELUM_SIAP);
      const h = await opsi.repoBayarSaldo.bayar({
        invoiceId: req.params.id,
        akunId: sesi.akunId,
        jumlahDisetujuiRp: req.body.jumlahDisetujuiRp,
        sekarang: jam(),
      });
      const d = opsi.repoBaca ? await opsi.repoBaca.baca(req.params.id, sesi.akunId) : null;
      return keDto(h.tagihan, d?.pembayaran ?? null, "OK");
    },
  );

  r.get(
    "/api/tagihan/:id/pembayaran",
    { schema: { params: skemaParam, response: respons } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.repoBaca) return reply.code(503).send(GALAT.BELUM_SIAP);
      const d = await opsi.repoBaca.baca(req.params.id, sesi.akunId);
      if (!d) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      return keDto(d.tagihan, d.pembayaran, null, sesi.hanyaBaca === true);
    },
  );

  selesai();
};
