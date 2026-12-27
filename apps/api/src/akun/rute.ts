// Rute pengaturan akun pembeli (T-071, H-13 Akun; keputusan.md §17):
//   GET /api/akun/pengaturan          { waOptin, pengingatAjak } milik akun sesi
//   PUT /api/akun/pengaturan          { waOptin?, pengingatAjak? } — W-05: pencabutan opt-in WA HANYA lewat sini;
//                                     N-10: pengingat "ajak teman" boleh dimatikan. Idempoten.
//   GET /api/akun/ringkasan-aturan    { minAkun, batasBayarMenit } untuk H-08 (SK-08 d) dari konfigurasi;
//                                     kosong → null (web menampilkan teks netral tanpa angka).
//
// Di belakang hook autentikasi pembeli T-016c (sesi + CSRF pada mutasi; dihapus 403; DIBEKUKAN boleh GET saja,
// C16-01). `akunId` hanya dari sesi — tidak ada parameter akun di path/query/body (body ketat: field lain → 400).
// Batas laju per akun (umum + ubah). Respons `Cache-Control: no-store`. Tanpa log body.
import type { RepoPengaturanAkun } from "@nekat/db";
import type { FastifyReply } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  type FastifyPluginCallbackZod,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { BatasLaju } from "../admin/http-util.js";
import {
  hookAutentikasi,
  tolakSemuaSampaiT016,
  type AutentikasiPembeli,
} from "../pembeli/autentikasi.js";

export interface BatasAkun {
  readonly permintaanPerAkunPerMenit: number;
  readonly ubahPerAkunPerMenit: number;
}

export const BATAS_AKUN_BAWAAN: BatasAkun = {
  permintaanPerAkunPerMenit: 60,
  ubahPerAkunPerMenit: 10,
};

export interface OpsiRuteAkun {
  /** null = DB belum dikonfigurasi (503 setelah lolos autentikasi). */
  readonly repo: RepoPengaturanAkun | null;
  readonly autentikasi?: AutentikasiPembeli;
  readonly batas?: Partial<BatasAkun>;
}

const GALAT_BELUM_MASUK = { kode: "BELUM_MASUK", pesan: "Silakan masuk dulu untuk membuka akun." };

const GALAT = {
  INPUT_TIDAK_VALID: { kode: "INPUT_TIDAK_VALID", pesan: "Permintaan tidak valid." },
  BELUM_SIAP: { kode: "AKUN_BELUM_SIAP", pesan: "Pengaturan belum bisa dibuka. Coba lagi nanti." },
  TERLALU_SERING: {
    kode: "TERLALU_SERING",
    pesan: "Terlalu banyak permintaan. Coba lagi sebentar lagi.",
  },
  INTERNAL: { kode: "INTERNAL", pesan: "Terjadi kesalahan. Coba lagi nanti." },
} as const;

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });
const skemaPengaturan = z.object({ waOptin: z.boolean(), pengingatAjak: z.boolean() });
const skemaBodyUbah = z
  .strictObject({ waOptin: z.boolean().optional(), pengingatAjak: z.boolean().optional() })
  .refine((b) => b.waOptin !== undefined || b.pengingatAjak !== undefined, {
    message: "minimal satu pengaturan",
  });
const skemaRingkasan = z.object({
  minAkun: z.number().int().positive().nullable(),
  batasBayarMenit: z.number().int().positive().nullable(),
});
const skemaQueryKosong = z.strictObject({});

export const ruteAkun: FastifyPluginCallbackZod<OpsiRuteAkun> = (r, opsi, selesai) => {
  const b: BatasAkun = { ...BATAS_AKUN_BAWAAN, ...opsi.batas };
  const MENIT = 60_000;
  const batasUmum = new BatasLaju({ maks: b.permintaanPerAkunPerMenit, jendelaMs: MENIT });
  const batasUbah = new BatasLaju({ maks: b.ubahPerAkunPerMenit, jendelaMs: MENIT });

  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    const kodeStatus = (err as { statusCode?: unknown }).statusCode;
    if (typeof kodeStatus === "number" && kodeStatus >= 400 && kodeStatus < 500) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    req.log.error(
      { galat: err instanceof Error ? err.name : "unknown" },
      "akun: galat tak terduga",
    );
    return reply.code(500).send(GALAT.INTERNAL);
  });

  // C16-01: akun DIBEKUKAN boleh membaca (GET); PUT tetap 403.
  r.addHook(
    "onRequest",
    hookAutentikasi(opsi.autentikasi ?? tolakSemuaSampaiT016, GALAT_BELUM_MASUK, {
      bekuBolehBaca: true,
    }),
  );
  r.addHook("onSend", async (_req, reply: FastifyReply) => {
    void reply.header("cache-control", "no-store");
  });
  const tolak = (reply: FastifyReply, batas: BatasLaju, kunci: string) =>
    reply
      .code(429)
      .header("retry-after", String(batas.sisaDetik(kunci)))
      .send(GALAT.TERLALU_SERING);
  // preValidation (setelah sesi, sebelum validasi body): body tidak valid tetap terhitung.
  r.addHook("preValidation", async (req, reply) => {
    const akunId = req.akunSesi?.akunId;
    if (!akunId) return;
    const k = `a:${akunId}`;
    if (!batasUmum.ambil(k)) return tolak(reply, batasUmum, k);
    if (req.method !== "GET" && req.method !== "HEAD" && !batasUbah.ambil(k)) {
      return tolak(reply, batasUbah, k);
    }
  });

  const respons = {
    400: skemaGalat,
    401: skemaGalat,
    403: skemaGalat,
    429: skemaGalat,
    503: skemaGalat,
  };

  r.get(
    "/api/akun/pengaturan",
    { schema: { querystring: skemaQueryKosong, response: { 200: skemaPengaturan, ...respons } } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.repo) return reply.code(503).send(GALAT.BELUM_SIAP);
      return opsi.repo.baca(sesi.akunId);
    },
  );

  r.put(
    "/api/akun/pengaturan",
    { schema: { body: skemaBodyUbah, response: { 200: skemaPengaturan, ...respons } } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.repo) return reply.code(503).send(GALAT.BELUM_SIAP);
      return opsi.repo.ubah(sesi.akunId, {
        ...(req.body.waOptin !== undefined ? { waOptin: req.body.waOptin } : {}),
        ...(req.body.pengingatAjak !== undefined ? { pengingatAjak: req.body.pengingatAjak } : {}),
      });
    },
  );

  r.get(
    "/api/akun/ringkasan-aturan",
    { schema: { querystring: skemaQueryKosong, response: { 200: skemaRingkasan, ...respons } } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.repo) return reply.code(503).send(GALAT.BELUM_SIAP);
      return opsi.repo.ringkasanAturan();
    },
  );

  selesai();
};
