import Fastify, { type FastifyRequest, type FastifyServerOptions } from "fastify";
import {
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { tentukanZona } from "@nekat/domain";
import { ruteAdmin, type OpsiRuteAdmin } from "./admin/rute.js";
import { ruteAkun, type OpsiRuteAkun } from "./akun/rute.js";
import { ruteAlamat, type OpsiRuteAlamat } from "./alamat/rute.js";
import { ruteCheckout, type OpsiRuteCheckout } from "./checkout/rute.js";
import { ruteCod, type OpsiRuteCod } from "./cod/rute.js";
import { rutePesananIndividu, type OpsiRutePesananIndividu } from "./pesanan-individu/rute.js";
import { buatPembatasGrup, ruteGrup, type OpsiRuteGrup } from "./grup/rute.js";
import { ruteLingkaran, type OpsiRuteLingkaran } from "./lingkaran/rute.js";
import type { LayananKatalog } from "./katalog/layanan.js";
import type { LayananPromoKatalog } from "./katalog/promo.js";
import { ruteKatalog, type PenentuKonteksHarga } from "./katalog/rute.js";
import { ruteSaldo, type OpsiRuteSaldo } from "./saldo/rute.js";
import { ruteLegal, type OpsiRuteLegal } from "./legal/rute.js";
import { keZonaLayanan, type KonfigLokasi } from "./lokasi.js";
import { ruteMasuk, type OpsiRuteMasuk } from "./masuk/rute.js";
import { ruteOngkir, type OpsiRuteOngkir } from "./ongkir/rute.js";
import { rutePesanan, type OpsiRutePesanan } from "./pesanan/rute.js";
import { ruteKodeAmbil, type OpsiRuteKodeAmbil } from "./kode-ambil/rute.js";
import { ruteTagihan, type OpsiRuteTagihan } from "./tagihan/rute.js";
import { ruteWebhookXendit, type OpsiRuteWebhookXendit } from "./webhook/xendit.js";

/** Header yang tidak boleh pernah muncul di log (ADR-0001 §7). PII di body ditambah per rute. */
export const REDAKSI_LOG = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.headers['x-callback-token']",
  'res.headers["set-cookie"]',
  // Juga saat kode mencatat `{ headers: request.headers }` langsung (temuan QA 12 Nov).
  "headers.authorization",
  "headers.cookie",
  "headers['x-callback-token']",
  'headers["set-cookie"]',
  // T-016: nomor HP & kode OTP bila suatu saat body/query ikut tercatat.
  "req.body.nomorHp",
  "req.body.kode",
  "body.nomorHp",
  "body.kode",
  // T-052a: alamat rumah pembeli [PII].
  "req.body.label",
  "req.body.alamatTeks",
  "req.body.patokan",
  "req.body.catatanKurir",
  "req.body.lat",
  "req.body.lng",
  "body.label",
  "body.alamatTeks",
  "body.patokan",
  "body.catatanKurir",
  "body.lat",
  "body.lng",
];

/**
 * Kode grup = kapabilitas link undangan (T-024): disamarkan di log akses (`/api/grup/[kode]/…`).
 * Query string juga dibuang (bisa memuat parameter undangan `ref`).
 */
export function samarkanUrlLog(url: string): string {
  const tanpaQuery = url.split("?")[0] ?? "";
  // `/api/grup/saya` (T-027) bukan kode: dibiarkan agar log tetap bisa dibaca.
  // T-075a: id lingkaran juga disamarkan (`/api/lingkaran/[id]`; `tawaran` bukan id) agar baris log akses yang
  // memuat id lingkaran tidak pernah ada.
  return (
    tanpaQuery
      .replace(/^\/+api\/+grup\/+(?!saya(?:\/|$))[^/?]+/i, "/api/grup/[kode]")
      .replace(/^\/+api\/+lingkaran\/+(?!tawaran(?:\/|$))[^/?]+/i, "/api/lingkaran/[id]")
      // T-075b: id undangan juga disamarkan.
      .replace(/^\/+api\/+undangan\/+[^/?]+/i, "/api/undangan/[id]")
  );
}

/** Serializer `req` log akses: seperti bawaan Fastify, dengan URL disamarkan. */
function serialisasiReq(req: FastifyRequest) {
  return {
    method: req.method,
    url: samarkanUrlLog(req.url),
    hostname: req.hostname,
    remoteAddress: req.ip,
    remotePort: req.socket.remotePort ?? 0,
  };
}

const skemaHealth = z.object({ status: z.literal("ok") });

/**
 * T-057: header keamanan bawaan SEMUA respons API (termasuk 404/galat). Diisi hanya bila belum diisi
 * plugin/handler (admin, masuk, tagihan, ongkir, webhook tetap memakai nilainya sendiri; hook onSend plugin
 * berjalan SETELAH hook root ini sehingga nilai plugin selalu menang).
 */
export const HEADER_KEAMANAN_API: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'",
};

/**
 * Pola rute (bukan URL mentah) yang responsnya SAMA untuk semua orang (boleh di-cache browser/proxy): liveness,
 * zona, katalog, teks legal. T-059: dicocokkan dengan `req.routeOptions.url` (pola rute yang benar-benar
 * dipilih router), jadi segmen titik (`/api/katalog/../saldo`), garis miring ganda, atau sufiks apa pun tidak
 * bisa "meminjam" status publik dari awalan URL. Rute katalog baru TIDAK otomatis publik: tambahkan di sini.
 */
export const RUTE_PUBLIK_BOLEH_CACHE: ReadonlySet<string> = new Set([
  "/health",
  "/api/zona",
  "/api/katalog/kategori",
  "/api/katalog/produk",
  "/api/katalog/produk/:id",
  "/api/legal/:jenis",
]);

/**
 * Respons publik boleh di-cache: GET/HEAD, pola rute terdaftar di `RUTE_PUBLIK_BOLEH_CACHE`, dan bukan galat
 * (status < 400). Selain ini (data akun, mutasi, admin, 404/galat) → `Cache-Control: no-store` bila belum diisi.
 * `pola` = `req.routeOptions.url` (undefined untuk 404 / rute tidak dikenal).
 */
export function responsPublikBolehCache(
  method: string,
  pola: string | undefined,
  status = 200,
): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  if (status >= 400) return false;
  return pola !== undefined && RUTE_PUBLIK_BOLEH_CACHE.has(pola);
}

export interface OpsiApp {
  /** `false` di tes agar output bersih; default logger JSON pino dengan redaksi. */
  readonly logger?: boolean;
  /** Tujuan log (hanya untuk tes redaksi). Default: stdout. */
  readonly logStream?: NodeJS.WritableStream;
  /** Isi config/lokasi.json; null/undefined = zona belum diatur (rute zona menjawab 503). */
  readonly lokasi?: KonfigLokasi | null;
  /** Katalog (T-025); null/undefined = DB belum dikonfigurasi (rute katalog menjawab 503). */
  readonly katalog?: LayananKatalog | null;
  /** T-032: chip promo kartu/detail (U-09); null/undefined = `promo: null`. */
  readonly promoKatalog?: LayananPromoKatalog | null;
  /** T-064 (KP-01): konteks harga katalog per sesi. null/undefined = selalu konteks KATALOG. */
  readonly konteksHargaKatalog?: PenentuKonteksHarga | null;
  /** Panel admin (T-036); null/undefined = belum dikonfigurasi (rute /api/admin menjawab 503). */
  readonly admin?: OpsiRuteAdmin | null;
  /**
   * Alamat/CIDR reverse proxy tepercaya (mis. ["127.0.0.1"]). X-Forwarded-For hanya dipakai bila
   * koneksi datang dari alamat ini. Kosong = XFF diabaikan (req.ip = alamat koneksi).
   */
  readonly trustProxy?: readonly string[];
  /** Login OTP WhatsApp pembeli (T-016); null/undefined = belum dikonfigurasi (rute masuk 503). */
  readonly masuk?: OpsiRuteMasuk | null;
  /**
   * Tagihan & pembayaran Xendit (T-029). Tanpa `autentikasi` (hook login pembeli T-016) rute selalu 401.
   * Tanpa layanan/repo: 503 setelah lolos autentikasi.
   */
  readonly tagihan?: OpsiRuteTagihan | null;
  /** T-035 status pesanan pembeli (H-11). Tanpa `autentikasi` → 401 (gagal tertutup). */
  readonly pesanan?: OpsiRutePesanan | null;
  /**
   * T-062 (PK-11) kode ambil drop point untuk pemilik paket. Tanpa `autentikasi` → 401; tanpa repo
   * (KODE_AMBIL_KUNCI / DB kosong) → 503 KODE_AMBIL_NONAKTIF.
   */
  readonly kodeAmbil?: OpsiRuteKodeAmbil | null;
  /**
   * Saldo pengguna (T-021). Tanpa `autentikasi` (hook login pembeli T-016) rute selalu menjawab 401.
   * Tanpa repo: 503 setelah lolos autentikasi.
   */
  readonly saldo?: OpsiRuteSaldo | null;
  /** T-034 status COD akun sesi (tampilan). Tanpa `autentikasi` → 401; tanpa repo → 503. */
  readonly cod?: OpsiRuteCod | null;
  /**
   * Dokumen & persetujuan legal (T-017). null/undefined = belum siap (503). Rute persetujuan memakai
   * sesi login pembeli dari `masuk` (tanpa itu 503).
   */
  readonly legal?: OpsiRuteLegal["legal"];
  /**
   * Webhook Xendit (T-030). Tanpa layanan/token: POST /api/webhook/xendit menjawab 503 (fail closed).
   */
  readonly webhookXendit?: OpsiRuteWebhookXendit | null;
  /**
   * Grup & keranjang grup (T-022a). Tanpa `autentikasi` (hook login pembeli T-016) rute selalu 401.
   * Tanpa layanan: 503 setelah lolos autentikasi.
   */
  readonly grup?: OpsiRuteGrup | null;
  /**
   * Pratinjau ongkir (T-031). Tanpa `autentikasi` (hook login pembeli T-016) rute selalu 401.
   * Tanpa layanan: 503 setelah lolos autentikasi.
   */
  readonly ongkir?: OpsiRuteOngkir | null;
  /**
   * Checkout grup / penerbitan tagihan (T-033b). Tanpa `autentikasi` (hook login pembeli T-016) rute
   * selalu 401. Tanpa layanan: 503 setelah lolos autentikasi.
   */
  readonly checkout?: OpsiRuteCheckout | null;
  /**
   * Pesanan individu "Beli sendiri" (F-27, T-051): Xendit atau COD. Tanpa `autentikasi` rute selalu 401.
   * Tanpa layanan: 503 setelah lolos autentikasi.
   */
  readonly pesananIndividu?: OpsiRutePesananIndividu | null;
  /**
   * Alamat pembeli (T-052a). Tanpa `autentikasi` rute selalu 401. Tanpa repo: 503 setelah lolos
   * autentikasi. Config lokasi diambil dari `lokasi` (zona alamat ditentukan server).
   */
  readonly alamat?: Omit<OpsiRuteAlamat, "lokasi"> | null;
  /**
   * T-071 pengaturan akun H-13 (W-05/N-10) + ringkasan aturan H-08 (SK-08 d). Tanpa `autentikasi` rute selalu
   * 401. Tanpa repo: 503 setelah lolos autentikasi.
   */
  readonly akun?: OpsiRuteAkun | null;
  /**
   * T-075a Lingkaran Belanja. Tanpa `autentikasi` rute selalu 401; tanpa repo 503; flag `fitur.lingkaran` mati →
   * 404. Batas laju memakai ember GR-03 yang SAMA dengan rute grup (`grup.batas`).
   */
  readonly lingkaran?: Omit<OpsiRuteLingkaran, "pembatas"> | null;
}

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });

const skemaDaftarZona = z.object({
  zona: z.array(
    z.object({
      kode: z.string(),
      namaKelurahan: z.string(),
      dropPoint: z.array(
        z.object({
          kode: z.string(),
          nama: z.string(),
          alamatPublik: z.string().nullable(),
          jamAmbil: z.string().nullable(),
        }),
      ),
    }),
  ),
});

const skemaCekZona = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

const skemaHasilZona = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("DALAM_ZONA"),
    zonaKode: z.string(),
    namaKelurahan: z.string(),
    dropPointKode: z.string(),
    dropPointNama: z.string(),
    jarakMeter: z.number(),
  }),
  z.object({ status: z.literal("DI_LUAR_ZONA") }),
]);

const GALAT_ZONA_BELUM_DIATUR = {
  kode: "ZONA_BELUM_DIATUR",
  pesan: "Zona layanan belum diatur. Hubungi admin NEKAT.",
} as const;

/**
 * Serializer galat untuk SEMUA log (T-016): hanya nama, kode (SQLSTATE / kode galat, termasuk dari
 * `cause`), statusCode, dan lokasi kode (frame stack pertama). `message`, `stack` utuh, dan properti lain
 * TIDAK dicatat: DrizzleQueryError memuat teks query + `params` (bisa berisi nomor HP / data pribadi).
 */
export function serialisasiGalatAman(err: unknown): {
  [k: string]: unknown;
  type: string;
  message: string;
  stack: string;
} {
  if (typeof err !== "object" || err === null) {
    return { type: typeof err, message: "[disensor]", stack: "" };
  }
  const e = err as { name?: unknown; code?: unknown; statusCode?: unknown; stack?: unknown };
  const kode = (x: unknown) =>
    typeof x === "string" && /^[A-Za-z0-9_]{1,40}$/.test(x) ? x : undefined;
  const sebab = (err as { cause?: { code?: unknown; name?: unknown } }).cause;
  const frame =
    typeof e.stack === "string"
      ? e.stack
          .split("\n")
          .find((b) => b.trimStart().startsWith("at "))
          ?.trim()
          .replace(/[^\s(]*[\\/]([^\\/\s]+:\d+:\d+)/, "$1")
          .slice(0, 200)
      : undefined;
  return {
    type: typeof e.name === "string" ? e.name.slice(0, 60) : "Error",
    // Pesan & stack utuh sengaja tidak dicatat (bisa memuat params query / data pribadi).
    message: "[disensor]",
    stack: frame ?? "",
    ...(kode(e.code) ? { code: kode(e.code) } : {}),
    ...(typeof e.statusCode === "number" ? { statusCode: e.statusCode } : {}),
    ...(sebab && kode(sebab.code) ? { causeCode: kode(sebab.code) } : {}),
    ...(sebab && typeof sebab.name === "string" ? { causeType: sebab.name.slice(0, 60) } : {}),
  };
}

export function buatApp(opsi: OpsiApp = {}) {
  const logger: FastifyServerOptions["logger"] =
    opsi.logger === false
      ? false
      : {
          redact: { paths: REDAKSI_LOG, censor: "[disensor]" },
          serializers: {
            req: serialisasiReq,
            err: serialisasiGalatAman,
            error: serialisasiGalatAman,
          },
          ...(opsi.logStream ? { stream: opsi.logStream } : {}),
        };

  const app = Fastify({
    logger,
    ...(opsi.trustProxy && opsi.trustProxy.length > 0 ? { trustProxy: [...opsi.trustProxy] } : {}),
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  // T-057: header keamanan global (nosniff, no-referrer, anti-framing; no-store untuk respons pribadi).
  app.addHook("onSend", async (req, reply) => {
    for (const [nama, nilai] of Object.entries(HEADER_KEAMANAN_API)) {
      if (!reply.hasHeader(nama)) void reply.header(nama, nilai);
    }
    if (
      !reply.hasHeader("cache-control") &&
      !responsPublikBolehCache(req.method, req.routeOptions.url, reply.statusCode)
    ) {
      void reply.header("cache-control", "no-store");
    }
  });

  // Liveness saja. `/ready` (cek DB) menyusul setelah T-013.
  // 404 rute tidak dikenal tanpa mencatat URL mentah (bawaan Fastify mencatat "Route … not found"
  // berisi URL, yang bisa memuat kode grup = kapabilitas link T-024). Log akses tetap lewat serializer.
  app.setNotFoundHandler((_req, reply) => {
    void reply.code(404).send({ kode: "TIDAK_DITEMUKAN", pesan: "Halaman tidak ditemukan." });
  });

  app.get("/health", { schema: { response: { 200: skemaHealth } } }, () => ({
    status: "ok" as const,
  }));

  // H-01 Pilih zona (T-015). Koordinat pembeli tidak disimpan dan tidak dicatat di log
  // (Fastify tidak mencatat body; jangan tambahkan log body di rute ini).
  const lokasi = opsi.lokasi ?? null;
  const daftarZona = lokasi ? keZonaLayanan(lokasi) : [];

  app.get(
    "/api/zona",
    { schema: { response: { 200: skemaDaftarZona, 503: skemaGalat } } },
    (_req, reply) => {
      if (!lokasi) {
        void reply.code(503).send(GALAT_ZONA_BELUM_DIATUR);
        return;
      }
      return {
        zona: lokasi.zona.map((z) => ({
          kode: z.kode,
          namaKelurahan: z.namaKelurahan,
          dropPoint: z.dropPoint.map((d) => ({
            kode: d.kode,
            nama: d.nama,
            alamatPublik: d.alamatPublik ?? null,
            jamAmbil: d.jamAmbil ?? null,
          })),
        })),
      };
    },
  );

  app.post(
    "/api/zona/cek",
    { schema: { body: skemaCekZona, response: { 200: skemaHasilZona, 503: skemaGalat } } },
    (req, reply) => {
      if (!lokasi) {
        void reply.code(503).send(GALAT_ZONA_BELUM_DIATUR);
        return;
      }
      return tentukanZona(req.body, daftarZona);
    },
  );

  // T-025 katalog pembeli: kategori + jumlah, daftar/pencarian, detail.
  void app.register(ruteKatalog, {
    layanan: opsi.katalog ?? null,
    lokasi,
    promo: opsi.promoKatalog ?? null,
    konteksHarga: opsi.konteksHargaKatalog ?? null,
  });

  // T-036 panel admin: login + TOTP, RBAC, CSRF, CRUD katalog, stok, log.
  void app.register(ruteAdmin, {
    prefix: "/api/admin",
    ...(opsi.admin ?? {
      auth: null,
      katalog: null,
      sumberInventori: "local",
      originDiizinkan: [],
    }),
  });

  // T-016 login OTP WhatsApp pembeli: /api/masuk/otp, /api/masuk/verifikasi, /api/keluar, /api/saya.
  void app.register(ruteMasuk, opsi.masuk ?? { layanan: null, originDiizinkan: [] });
  // T-029 bayar tagihan (QRIS/VA) + status pembayaran. Ditolak 401 sampai login pembeli (T-016).
  void app.register(ruteTagihan, opsi.tagihan ?? { layanan: null, repoBaca: null });
  // T-035 status pesanan: GET /api/pesanan, GET /api/pesanan/:id. Ditolak 401 sampai login pembeli.
  void app.register(rutePesanan, opsi.pesanan ?? { repo: null });
  // T-062 kode ambil drop point: GET /api/pesanan/:id/kode-ambil, GET /api/pesanan-individu/:id/kode-ambil.
  void app.register(ruteKodeAmbil, opsi.kodeAmbil ?? { repo: null });
  // T-021 saldo pengguna: GET /api/saldo (saldo + riwayat). Ditolak 401 sampai login pembeli (T-016).
  void app.register(ruteSaldo, opsi.saldo ?? { repo: null });
  // T-034 status COD akun sesi: GET /api/cod/saya. Ditolak 401 sampai login pembeli (T-016).
  void app.register(ruteCod, opsi.cod ?? { repo: null });
  // T-017 S&K & Kebijakan Privasi: GET /api/legal/:jenis (publik), GET/POST /api/persetujuan (masuk).
  void app.register(ruteLegal, {
    legal: opsi.legal ?? null,
    masuk: opsi.masuk?.layanan ?? null,
    originDiizinkan: opsi.masuk?.originDiizinkan ?? [],
  });
  // T-030 webhook Xendit: plugin terpisah (parser body mentah + batas ukuran, tanpa sesi/CSRF).
  void app.register(ruteWebhookXendit, opsi.webhookXendit ?? { layanan: null, periksaToken: null });

  // T-022a grup & keranjang grup. Ditolak 401 sampai login pembeli (T-016).
  // T-075a: ember batas laju GR-03 satu instance untuk rute grup & lingkaran (enumerasi `:kode`/`:id` bersama).
  const pembatasGrup = opsi.grup?.pembatas ?? buatPembatasGrup(opsi.grup?.batas);
  void app.register(ruteGrup, { ...(opsi.grup ?? { layanan: null }), pembatas: pembatasGrup });
  void app.register(ruteLingkaran, {
    ...(opsi.lingkaran ?? { repo: null, batas: null, originDiizinkan: [] }),
    pembatas: pembatasGrup,
  });

  // T-031 pratinjau ongkir (antar rumah / drop point). Ditolak 401 sampai login pembeli (T-016).
  void app.register(ruteOngkir, opsi.ongkir ?? { layanan: null });

  // T-033b checkout grup (pratinjau, tujuan, Siap, terbit tagihan). Ditolak 401 sampai login pembeli.
  void app.register(ruteCheckout, opsi.checkout ?? { layanan: null });

  // T-051 pesanan individu (Beli sendiri; Xendit/COD). Ditolak 401 sampai login pembeli.
  void app.register(rutePesananIndividu, opsi.pesananIndividu ?? { layanan: null });

  // T-052a alamat pembeli (antar rumah / COD dari web). Ditolak 401 sampai login pembeli.
  void app.register(ruteAlamat, { ...(opsi.alamat ?? { repo: null }), lokasi });

  // T-071 pengaturan akun (H-13) & ringkasan aturan H-08. Ditolak 401 sampai login pembeli.
  void app.register(ruteAkun, opsi.akun ?? { repo: null });

  return app;
}
