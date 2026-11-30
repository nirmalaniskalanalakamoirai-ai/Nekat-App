// POST /api/webhook/xendit (T-030, docs/flow/pembayaran.md §6.1 W1–W7, §12.3).
// - Plugin terenkapsulasi: parser body sendiri (Buffer mentah, batas ukuran → 413), tanpa sesi/CSRF
//   pembeli/admin (hook rute lain tidak berlaku di sini), error handler sendiri.
// - W1 di onRequest (sebelum body dibaca & sebelum DB): token `x-callback-token` dibandingkan constant-time
//   (SHA-256 dulu) → salah/kosong 401 tanpa efek. Belum dikonfigurasi → 503 (fail closed, FP-02).
// - Tidak ada log body/header di rute ini: hanya kode & id. Redaksi header token juga di REDAKSI_LOG.
// - Respons 200 hanya setelah transaksi commit (LayananKonfirmasi menunggu repo).
import {
  BATAS_BODY_WEBHOOK_BYTE,
  HEADER_ID_WEBHOOK,
  HEADER_TOKEN_CALLBACK,
  parseWebhookXendit,
} from "@nekat/adapters";
import type { LayananKonfirmasi } from "@nekat/domain";
import type { FastifyPluginCallback } from "fastify";
import { BatasLaju } from "../admin/http-util.js";

export interface OpsiRuteWebhookXendit {
  /** null = DB/gateway belum dikonfigurasi → 503. */
  readonly layanan: LayananKonfirmasi | null;
  /** Pembanding token (adapter). null = XENDIT_CALLBACK_TOKEN belum diatur → 503. */
  readonly periksaToken: ((header: unknown) => boolean) | null;
  readonly jam?: () => Date;
  /**
   * Batas percobaan TOKEN SALAH per IP per menit (bawaan 30). Lewat batas → 429 (tetap tanpa efek).
   * Hanya percobaan gagal yang dihitung, jadi banjir token salah tidak memakan kuota Xendit.
   * IP klien = req.ip: di belakang reverse proxy WAJIB isi TRUST_PROXY, kalau tidak semua permintaan
   * terlihat dari IP proxy dan berbagi satu bucket.
   */
  readonly batasTokenSalahPerMenitPerIp?: number;
  /**
   * Bucket TERPISAH & longgar untuk permintaan bertoken benar, per IP per menit (bawaan 3000). Pengaman
   * bila token bocor; Xendit mengulang bila sesekali kena 429.
   */
  readonly batasTokenBenarPerMenitPerIp?: number;
}

export const PATH_WEBHOOK_XENDIT = "/api/webhook/xendit";

const BALAS = {
  BELUM_SIAP: { kode: "WEBHOOK_BELUM_SIAP" },
  TOKEN: { kode: "TOKEN_TIDAK_VALID" },
  BESAR: { kode: "BODY_TERLALU_BESAR" },
  TAK_TERBACA: { kode: "PAYLOAD_TIDAK_TERBACA" },
  LAJU: { kode: "TERLALU_BANYAK" },
  INTERNAL: { kode: "INTERNAL" },
} as const;

export const ruteWebhookXendit: FastifyPluginCallback<OpsiRuteWebhookXendit> = (
  r,
  opsi,
  selesai,
) => {
  const jam = opsi.jam ?? (() => new Date());
  const lajuSalah = new BatasLaju({
    maks: opsi.batasTokenSalahPerMenitPerIp ?? 30,
    jendelaMs: 60_000,
  });
  const lajuBenar = new BatasLaju({
    maks: opsi.batasTokenBenarPerMenitPerIp ?? 3_000,
    jendelaMs: 60_000,
  });

  // Body mentah apa pun content-type-nya (Xendit mengirim JSON); parse dilakukan adapter (W2).
  r.removeAllContentTypeParsers();
  r.addContentTypeParser(
    "*",
    { parseAs: "buffer", bodyLimit: BATAS_BODY_WEBHOOK_BYTE },
    (_req, body, done) => {
      done(null, body);
    },
  );

  r.setErrorHandler((err, req, reply) => {
    const status = (err as { statusCode?: unknown }).statusCode;
    if (status === 413) return reply.code(413).send(BALAS.BESAR);
    if (typeof status === "number" && status >= 400 && status < 500) {
      return reply.code(400).send(BALAS.TAK_TERBACA);
    }
    // Hanya nama galat: objek galat bisa memuat isi query/payload.
    req.log.error({ galat: err instanceof Error ? err.name : "unknown" }, "webhook xendit: galat");
    return reply.code(500).send(BALAS.INTERNAL);
  });

  r.addHook("onRequest", async (req, reply) => {
    void reply.header("cache-control", "no-store");
    if (!opsi.layanan || !opsi.periksaToken) {
      await reply.code(503).send(BALAS.BELUM_SIAP);
      return;
    }
    // W1 / FP-03: token DULU (constant-time), sebelum apa pun dihitung. Tanpa isi payload di log.
    if (!opsi.periksaToken(req.headers[HEADER_TOKEN_CALLBACK])) {
      if (!lajuSalah.ambil(req.ip)) {
        await reply
          .code(429)
          .header("retry-after", String(lajuSalah.sisaDetik(req.ip)))
          .send(BALAS.LAJU);
        return;
      }
      req.log.warn({ kode: "WEBHOOK_TOKEN_SALAH" }, "webhook xendit: token tidak valid");
      await reply.code(401).send(BALAS.TOKEN);
      return;
    }
    if (!lajuBenar.ambil(req.ip)) {
      await reply
        .code(429)
        .header("retry-after", String(lajuBenar.sisaDetik(req.ip)))
        .send(BALAS.LAJU);
      return;
    }
  });

  r.post(PATH_WEBHOOK_XENDIT, { bodyLimit: BATAS_BODY_WEBHOOK_BYTE }, async (req, reply) => {
    const diterimaPada = jam();
    const layanan = opsi.layanan;
    if (!layanan) return reply.code(503).send(BALAS.BELUM_SIAP);
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      return reply.code(400).send(BALAS.TAK_TERBACA);
    }
    const p = parseWebhookXendit(body, req.headers[HEADER_ID_WEBHOOK]);
    if (!p.ok) {
      req.log.warn({ kode: p.kode }, "webhook xendit: payload tidak terbaca");
      return reply.code(400).send(BALAS.TAK_TERBACA);
    }
    const j = await layanan.prosesWebhook(p.event, diterimaPada);
    return reply.code(j.http).send({ hasil: j.hasil });
  });

  selesai();
};
