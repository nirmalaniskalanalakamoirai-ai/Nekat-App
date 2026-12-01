// Rute dokumen & persetujuan legal (T-017, H-08; keputusan §3, F-23):
//   GET  /api/legal/:jenis    (publik)            jenis = syarat | privasi → versi berlaku + teks
//                                                 ?versi=N → hanya bila N masih berlaku (lain 409)
//   GET  /api/persetujuan     (masuk)             status per jenis: perlu setuju atau tidak + versi
//   POST /api/persetujuan     (masuk + CSRF)      { dokumen: [{ jenis, versi, hashIsi }], kanal? } → catat
//
// KEAMANAN: akun hanya dari sesi (hookWajibMasuk), tidak pernah dari body. Mutasi wajib JSON + Origin
// sah + token CSRF. Persetujuan HANYA untuk versi yang berlaku sekarang (409 bila berubah) dan yang
// teksnya tersedia untuk dibaca. Data minimum: akun, dokumen, waktu, kanal (tanpa IP/UA).
import {
  JENIS_LEGAL,
  JUDUL_LEGAL,
  KANAL_PERSETUJUAN,
  SLUG_LEGAL,
  slugDariJenisLegal,
  type SlugLegal,
} from "@nekat/shared";
import type { StatusPersetujuanJenis } from "@nekat/domain";
import type { FastifyReply } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  type FastifyPluginCallbackZod,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { GALAT_SESI, hookWajibMasuk } from "../masuk/autentikasi.js";
import type { LayananMasuk } from "../masuk/layanan.js";
import { periksaAsalMutasi } from "../pembeli/asal-mutasi.js";
import type { LayananLegal } from "./layanan.js";

export interface OpsiRuteLegal {
  /** null = DB/berkas legal belum siap (503). */
  readonly legal: LayananLegal | null;
  /** Login pembeli (T-016); null = 503 untuk rute persetujuan. */
  readonly masuk: LayananMasuk | null;
  readonly originDiizinkan: readonly string[];
}

export const GALAT_LEGAL = {
  BELUM_SIAP: {
    kode: "LEGAL_BELUM_SIAP",
    pesan: "Dokumen belum bisa ditampilkan. Coba lagi nanti.",
  },
  TIDAK_DITEMUKAN: { kode: "DOKUMEN_TIDAK_DITEMUKAN", pesan: "Dokumen tidak ditemukan." },
  VERSI_BERUBAH: {
    kode: "VERSI_BERUBAH",
    pesan: "Ada pembaruan dokumen. Baca versi terbaru lalu setujui lagi.",
  },
  AKUN_TIDAK_AKTIF: {
    kode: "AKUN_TIDAK_AKTIF",
    pesan: "Akun ini tidak bisa dipakai. Hubungi CS NEKAT.",
  },
  INPUT: { kode: "INPUT_TIDAK_VALID", pesan: "Isian belum benar. Muat ulang lalu coba lagi." },
  JENIS_KONTEN: { kode: "JENIS_KONTEN", pesan: "Kirim data sebagai JSON." },
  ORIGIN: { kode: "ORIGIN_DITOLAK", pesan: "Permintaan dari situs lain ditolak." },
  INTERNAL: { kode: "GALAT_INTERNAL", pesan: "Persetujuan belum tersimpan. Coba lagi." },
} as const;

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });
const jenisLegal = z.enum(JENIS_LEGAL);
const slugLegal = z.enum(Object.keys(SLUG_LEGAL) as [SlugLegal, ...SlugLegal[]]);

const skemaDokumen = z.object({
  jenis: jenisLegal,
  slug: slugLegal,
  judul: z.string(),
  versi: z.string(),
  berlakuMulai: z.string(),
  /** SHA-256 hex isi (cocok dengan `dokumen_legal.hash_isi`). */
  hashIsi: z.string(),
  /** Markdown dari docs/legal/ (ditampilkan sebagai teks; klien tidak merender HTML mentah). */
  isi: z.string(),
});

const skemaStatusJenis = z.object({
  jenis: jenisLegal,
  slug: slugLegal,
  judul: z.string(),
  /** Versi yang harus disetujui sekarang (null: belum ada dokumen berlaku). */
  versiBerlaku: z.string().nullable(),
  berlakuMulai: z.string().nullable(),
  perluSetuju: z.boolean(),
  alasan: z.enum(["DOKUMEN_BELUM_ADA", "BELUM_PERNAH_SETUJU", "VERSI_BARU"]).nullable(),
  versiDisetujui: z.string().nullable(),
});

const skemaStatus = z.object({ perluSetuju: z.boolean(), dokumen: z.array(skemaStatusJenis) });

const versiLegal = z.string().regex(/^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/);

const skemaSetuju = z
  .object({
    dokumen: z
      .array(
        z
          .object({
            jenis: jenisLegal,
            versi: versiLegal,
            /** SHA-256 hex isi yang ditampilkan (dari GET /api/legal/:jenis) — bukti teks yang disetujui. */
            hashIsi: z.string().regex(/^[0-9a-f]{64}$/),
          })
          .strict(),
      )
      .min(1)
      .max(JENIS_LEGAL.length)
      .refine((d) => new Set(d.map((x) => x.jenis)).size === d.length, "jenis ganda"),
    kanal: z.enum(KANAL_PERSETUJUAN).default("PWA"),
  })
  .strict();

function keStatus(status: readonly StatusPersetujuanJenis[]): z.infer<typeof skemaStatus> {
  return {
    perluSetuju: status.some((s) => s.perluSetuju),
    dokumen: status.map((s) => ({
      jenis: s.jenis,
      slug: slugDariJenisLegal(s.jenis),
      judul: JUDUL_LEGAL[s.jenis],
      versiBerlaku: s.berlaku?.versi ?? null,
      berlakuMulai: s.berlaku?.berlakuMulai.toISOString() ?? null,
      perluSetuju: s.perluSetuju,
      alasan: s.alasan,
      versiDisetujui: s.disetujui?.versi ?? null,
    })),
  };
}

const BATAS_BODY = 2048;

function headerAman(reply: FastifyReply): void {
  void reply.header("x-content-type-options", "nosniff");
  void reply.header("referrer-policy", "no-referrer");
}

export const ruteLegal: FastifyPluginCallbackZod<OpsiRuteLegal> = (r, opsi, selesai) => {
  const { legal } = opsi;
  const wajibMasuk = hookWajibMasuk(opsi.masuk);

  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) return reply.code(400).send(GALAT_LEGAL.INPUT);
    const e = err as { statusCode?: number };
    if (e.statusCode === 415) return reply.code(415).send(GALAT_LEGAL.JENIS_KONTEN);
    if (e.statusCode !== undefined && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(e.statusCode).send(GALAT_LEGAL.INPUT);
    }
    req.log.error({ err }, "legal: galat tak terduga");
    return reply.code(500).send(GALAT_LEGAL.INTERNAL);
  });

  r.addHook("onRequest", async (req, reply) => {
    headerAman(reply);
    await Promise.resolve();
  });

  r.get(
    "/api/legal/:jenis",
    {
      schema: {
        params: z.object({ jenis: z.string().max(40) }),
        querystring: z.object({ versi: versiLegal.optional() }).strict(),
        response: {
          200: skemaDokumen,
          400: skemaGalat,
          404: skemaGalat,
          409: skemaGalat.extend({ versiBerlaku: z.string() }),
          503: skemaGalat,
        },
      },
    },
    async (req, reply) => {
      const slug = req.params.jenis;
      // hasOwn: `constructor`, `__proto__`, dsb. tidak boleh lolos sebagai slug.
      if (!Object.hasOwn(SLUG_LEGAL, slug)) {
        return reply.code(404).send(GALAT_LEGAL.TIDAK_DITEMUKAN);
      }
      const jenis = SLUG_LEGAL[slug as SlugLegal];
      if (!legal) {
        void reply.header("cache-control", "no-store");
        return reply.code(503).send(GALAT_LEGAL.BELUM_SIAP);
      }
      const versi = req.query.versi;
      const d = await legal.dokumenBerlaku(jenis, versi);
      if (!d.ok) {
        void reply.header("cache-control", "no-store");
        if (d.alasan === "VERSI_BERUBAH") {
          return reply
            .code(409)
            .send({ ...GALAT_LEGAL.VERSI_BERUBAH, versiBerlaku: d.versiBerlaku });
        }
        return reply.code(503).send(GALAT_LEGAL.BELUM_SIAP);
      }
      // Publik & sama untuk semua orang. Tanpa versi: pendek agar pergantian versi cepat terlihat.
      // Dengan versi: isi per versi tidak berubah (hash dijaga), tetapi versi bisa berhenti berlaku,
      // jadi tetap singkat.
      void reply.header("cache-control", versi ? "public, max-age=300" : "public, max-age=60");
      return {
        jenis: d.jenis,
        slug: slugDariJenisLegal(d.jenis),
        judul: JUDUL_LEGAL[d.jenis],
        versi: d.versi,
        berlakuMulai: d.berlakuMulai.toISOString(),
        hashIsi: d.hashIsi.toString("hex"),
        isi: d.isi,
      };
    },
  );

  r.get(
    "/api/persetujuan",
    {
      onRequest: wajibMasuk,
      schema: { response: { 200: skemaStatus, 401: skemaGalat, 503: skemaGalat } },
    },
    async (req, reply) => {
      const akunId = req.akunSesi?.akunId;
      if (!akunId) return reply.code(401).send(GALAT_SESI.BELUM_MASUK);
      if (!legal) return reply.code(503).send(GALAT_LEGAL.BELUM_SIAP);
      return keStatus(await legal.status(akunId));
    },
  );

  r.post(
    "/api/persetujuan",
    {
      bodyLimit: BATAS_BODY,
      onRequest: [
        async (req, reply) => {
          void reply.header("cache-control", "no-store");
          const asal = periksaAsalMutasi(req, opsi.originDiizinkan);
          if (asal === "JENIS_KONTEN") await reply.code(415).send(GALAT_LEGAL.JENIS_KONTEN);
          else if (asal === "ORIGIN") await reply.code(403).send(GALAT_LEGAL.ORIGIN);
        },
        wajibMasuk,
      ],
      schema: {
        body: skemaSetuju,
        response: {
          200: skemaStatus.extend({ baru: z.number().int() }),
          400: skemaGalat,
          401: skemaGalat,
          403: skemaGalat,
          409: skemaGalat.extend({ status: skemaStatus }),
          415: skemaGalat,
          503: skemaGalat,
        },
      },
    },
    async (req, reply) => {
      const akunId = req.akunSesi?.akunId;
      if (!akunId) return reply.code(401).send(GALAT_SESI.BELUM_MASUK);
      if (!legal) return reply.code(503).send(GALAT_LEGAL.BELUM_SIAP);
      const h = await legal.setujui(
        akunId,
        req.body.dokumen.map((d) => ({ ...d, hashIsi: Buffer.from(d.hashIsi, "hex") })),
        req.body.kanal,
      );
      if (h.ok) {
        req.log.info({ legal: { baru: h.baru, kanal: req.body.kanal } }, "legal: persetujuan");
        return { ...keStatus(h.status), baru: h.baru };
      }
      switch (h.alasan) {
        case "AKUN_TIDAK_AKTIF":
          return reply.code(403).send(GALAT_LEGAL.AKUN_TIDAK_AKTIF);
        case "TEKS_TIDAK_TERSEDIA":
        case "DOKUMEN_BELUM_ADA":
          return reply.code(503).send(GALAT_LEGAL.BELUM_SIAP);
        case "VERSI_BUKAN_YANG_BERLAKU":
        case "HASH_TIDAK_COCOK":
          return reply.code(409).send({ ...GALAT_LEGAL.VERSI_BERUBAH, status: keStatus(h.status) });
      }
    },
  );

  selesai();
};
