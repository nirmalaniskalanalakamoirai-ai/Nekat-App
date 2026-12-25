// T-062 (PK-11): kode ambil drop point untuk pembeli (H-11).
//   GET /api/pesanan/:id/kode-ambil              id = peserta_grup.id milik akun sesi (pesanan grup)
//   GET /api/pesanan-individu/:id/kode-ambil     id = invoice pesanan individu milik akun sesi
// AUTENTIKASI: sesi login OTP (hook bersama). `akunId` HANYA dari sesi; pesanan akun lain / id tidak ada / id
// bukan UUID → 404 yang SAMA (tanpa IDOR). Kode hanya untuk paket pemilik, hanya saat SIAP_DIAMBIL di drop
// point. Batas laju per akun. `Cache-Control: no-store`. Kode tidak pernah ditulis ke log.
// KODE_AMBIL_KUNCI kosong → 503 KODE_AMBIL_NONAKTIF (gagal tertutup; panel tetap bisa serah tanpa kode + TOTP).
import {
  GalatKodeAmbilTidakTerbaca,
  type KodeAmbilPembeli,
  type RepoKodeAmbil,
  type RefPaketPembeli,
} from "@nekat/db";
import { kodeAmbilPesananSchema, type KodeAmbilPesanan } from "@nekat/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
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

export interface OpsiRuteKodeAmbil {
  /** null = KODE_AMBIL_KUNCI / DB belum dikonfigurasi (503 setelah lolos autentikasi). */
  readonly repo: RepoKodeAmbil | null;
  readonly autentikasi?: AutentikasiPembeli;
  /** Bawaan 30 permintaan per akun per menit. */
  readonly batasPerAkunPerMenit?: number;
  readonly jam?: () => Date;
}

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });
const GALAT = {
  INPUT_TIDAK_VALID: { kode: "INPUT_TIDAK_VALID", pesan: "Permintaan tidak valid." },
  TIDAK_DITEMUKAN: { kode: "PESANAN_TIDAK_DITEMUKAN", pesan: "Pesanan tidak ditemukan." },
  NONAKTIF: {
    kode: "KODE_AMBIL_NONAKTIF",
    pesan: "Kode ambil belum tersedia. Sebutkan nomor pesananmu ke petugas drop point.",
  },
  TIDAK_TERBACA: {
    kode: "KODE_AMBIL_GANGGUAN",
    pesan:
      "Kode ambil belum bisa ditampilkan. Sebutkan nomor pesananmu ke petugas drop point; petugas akan mencocokkan identitasmu.",
  },
  TERLALU_SERING: { kode: "TERLALU_SERING", pesan: "Terlalu sering. Coba lagi sebentar lagi." },
  INTERNAL: { kode: "INTERNAL", pesan: "Terjadi kesalahan. Coba lagi nanti." },
} as const;

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const respons = {
  200: kodeAmbilPesananSchema,
  400: skemaGalat,
  401: skemaGalat,
  403: skemaGalat,
  404: skemaGalat,
  429: skemaGalat,
  503: skemaGalat,
};

export const ruteKodeAmbil: FastifyPluginCallbackZod<OpsiRuteKodeAmbil> = (r, opsi, selesai) => {
  const jam = opsi.jam ?? (() => new Date());
  const batas = new BatasLaju({ maks: opsi.batasPerAkunPerMenit ?? 30, jendelaMs: 60_000 });

  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    req.log.error({ galat: err instanceof Error ? err.name : "unknown" }, "kode-ambil: galat");
    return reply.code(500).send(GALAT.INTERNAL);
  });
  r.addHook("onRequest", hookAutentikasi(opsi.autentikasi ?? tolakSemuaSampaiT016));
  r.addHook("onSend", async (_req, reply: FastifyReply) => {
    void reply.header("cache-control", "no-store");
  });

  async function jawab(
    req: FastifyRequest,
    reply: FastifyReply,
    idMentah: string,
    ref: (id: string) => RefPaketPembeli,
  ) {
    const sesi = req.akunSesi;
    if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
    if (!batas.ambil(sesi.akunId)) {
      void reply.header("retry-after", String(batas.sisaDetik(sesi.akunId)));
      return reply.code(429).send(GALAT.TERLALU_SERING);
    }
    if (!opsi.repo) return reply.code(503).send(GALAT.NONAKTIF);
    const id = idMentah.toLowerCase();
    if (!POLA_UUID.test(id)) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
    const sekarang = jam();
    let h: KodeAmbilPembeli | null;
    try {
      h = await opsi.repo.untukPembeli(sesi.akunId, ref(id), sekarang);
    } catch (err) {
      if (!(err instanceof GalatKodeAmbilTidakTerbaca)) throw err;
      // Alert: kunci diganti tanpa versi lama / data rusak. Hanya id paket, tanpa kode/sandi.
      req.log.error({ paketId: err.paketId, alert: "KODE_AMBIL_TIDAK_TERBACA" }, "kode-ambil");
      return reply.code(503).send(GALAT.TIDAK_TERBACA);
    }
    if (!h) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
    const isi: KodeAmbilPesanan = {
      statusPaket: h.statusPaket as KodeAmbilPesanan["statusPaket"],
      kode: h.kode,
      namaDropPoint: h.namaDropPoint,
      terkunciSampai: h.terkunciSampai?.toISOString() ?? null,
    };
    return reply.send(isi);
  }

  const params = z.object({ id: z.string().max(64) });

  r.get("/api/pesanan/:id/kode-ambil", { schema: { params, response: respons } }, (req, reply) =>
    jawab(req, reply, req.params.id, (id) => ({ jenis: "GRUP", pesertaId: id })),
  );
  r.get(
    "/api/pesanan-individu/:id/kode-ambil",
    { schema: { params, response: respons } },
    (req, reply) =>
      jawab(req, reply, req.params.id, (id) => ({ jenis: "INDIVIDU", invoiceId: id })),
  );
  selesai();
};
