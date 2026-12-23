// Rute alamat pembeli (T-052a; antar rumah & COD dari web):
//   GET    /api/alamat      alamat aktif milik akun sesi (tanpa koordinat; `adaTitik` saja)
//   POST   /api/alamat      { label?, alamatTeks, patokan?, catatanKurir?, lat, lng, zonaKode } → 201 alamat
//   DELETE /api/alamat/:id  hapus lunak (`dihapus_pada`); bukan milik / tidak ada → 404 identik
//
// Zona alamat ditentukan SERVER dari titik (config/lokasi.json, `tentukanZona`), bukan dari klien.
// `zonaKode` di body = zona yang sedang dipilih pembeli: titik di luar semua zona → 422 ALAMAT_LUAR_ZONA;
// titik di zona lain → 422 ALAMAT_ZONA_BERBEDA (alamat tidak disimpan). Titik wajib: ongkir antar rumah
// dihitung dari titik (ALAMAT_BUTUH_TITIK).
//
// Di belakang hook autentikasi pembeli T-016c (sesi + CSRF pada mutasi). `akunId` hanya dari sesi.
// Body ketat (field tak dikenal → 400). Respons `Cache-Control: no-store`. Tidak ada log body / PII:
// galat tak terduga hanya mencatat nama galat.
import type { KonfigLokasi } from "@nekat/shared";
import { tentukanZona } from "@nekat/domain";
import type { AlamatPembeli, RepoAlamat } from "@nekat/db";
import type { FastifyReply } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  type FastifyPluginCallbackZod,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { BatasLaju } from "../admin/http-util.js";
import { keZonaLayanan } from "../lokasi.js";
import {
  GALAT_BELUM_MASUK,
  hookAutentikasi,
  tolakSemuaSampaiT016,
  type AutentikasiPembeli,
} from "../pembeli/autentikasi.js";

/** Batas teknis jumlah alamat aktif per akun (anti-penyalahgunaan; bukan aturan bisnis). */
export const MAKS_ALAMAT_PER_AKUN = 10;

export interface BatasAlamat {
  readonly permintaanPerAkunPerMenit: number;
  readonly ubahPerAkunPerMenit: number;
}

export const BATAS_ALAMAT_BAWAAN: BatasAlamat = {
  permintaanPerAkunPerMenit: 60,
  ubahPerAkunPerMenit: 10,
};

export interface OpsiRuteAlamat {
  /** null = DB belum dikonfigurasi (503 setelah lolos autentikasi). */
  readonly repo: RepoAlamat | null;
  /** null = config/lokasi.json belum ada (tambah alamat 503). */
  readonly lokasi: KonfigLokasi | null;
  readonly autentikasi?: AutentikasiPembeli;
  readonly batas?: Partial<BatasAlamat>;
  readonly maksPerAkun?: number;
}

export const GALAT_ALAMAT = {
  INPUT_TIDAK_VALID: {
    kode: "INPUT_TIDAK_VALID",
    pesan: "Data alamat belum lengkap atau tidak valid.",
  },
  BELUM_SIAP: { kode: "ALAMAT_BELUM_SIAP", pesan: "Alamat belum bisa dipakai. Coba lagi nanti." },
  TIDAK_DITEMUKAN: { kode: "ALAMAT_TIDAK_DITEMUKAN", pesan: "Alamat tidak ditemukan." },
  LUAR_ZONA: {
    kode: "ALAMAT_LUAR_ZONA",
    pesan: "Titik alamat ini di luar area layanan NEKAT. Pilih ambil di drop point.",
  },
  ZONA_BERBEDA: {
    kode: "ALAMAT_ZONA_BERBEDA",
    pesan: "Titik alamat ini masuk zona lain. Ganti zona dulu atau pakai alamat di zona ini.",
  },
  ZONA_TIDAK_AKTIF: {
    kode: "ALAMAT_ZONA_TIDAK_AKTIF",
    pesan: "Zona alamat ini sedang tidak melayani pengantaran.",
  },
  PENUH: {
    kode: "ALAMAT_PENUH",
    pesan: `Maksimal ${String(MAKS_ALAMAT_PER_AKUN)} alamat. Hapus alamat lama dulu.`,
  },
  TERLALU_SERING: {
    kode: "TERLALU_SERING",
    pesan: "Terlalu banyak permintaan. Coba lagi sebentar lagi.",
  },
  DIPAKAI: {
    kode: "ALAMAT_DIPAKAI",
    pesan: "Alamat ini sedang dipakai di grupmu. Ganti tujuan grup dulu.",
  },
  INTERNAL: { kode: "INTERNAL", pesan: "Terjadi kesalahan. Coba lagi nanti." },
} as const;

// ---- Skema masukan (ketat) ----

/**
 * Teks satu baris: NFC, spasi dirapikan. Ditolak: karakter kontrol (Cc), format tak terlihat (Cf: bidi
 * override, zero-width — bisa menyamarkan isi alamat di daftar kurir), surrogate tunggal (Cs), pemakaian
 * privat (Co).
 */
export const POLA_KARAKTER_TERLARANG = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}]/u;
const teks = (min: number, maks: number) =>
  z
    .string()
    .max(maks * 2)
    // Dicek SEBELUM spasi dirapikan: \s juga mencocokkan U+FEFF (Cf).
    .refine((s) => !POLA_KARAKTER_TERLARANG.test(s))
    .transform((s) => s.normalize("NFC").replace(/\s+/g, " ").trim())
    .pipe(z.string().min(min).max(maks));
const teksOpsional = (maks: number) =>
  z
    .union([teks(0, maks), z.null()])
    .optional()
    .transform((s) => (s === undefined || s === null || s === "" ? null : s));

const kodeKonfig = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

export const skemaBodyAlamat = z.strictObject({
  label: teksOpsional(30),
  alamatTeks: teks(10, 300),
  patokan: teksOpsional(120),
  catatanKurir: teksOpsional(200),
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  zonaKode: kodeKonfig,
});
const skemaParamId = z.object({ id: z.uuid() });

// ---- Skema respons ----

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });
export const skemaAlamat = z.object({
  id: z.string(),
  label: z.string().nullable(),
  alamatTeks: z.string(),
  patokan: z.string().nullable(),
  catatanKurir: z.string().nullable(),
  zonaKode: z.string().nullable(),
  adaTitik: z.boolean(),
});

const keDto = (a: AlamatPembeli): z.infer<typeof skemaAlamat> => ({
  id: a.id,
  label: a.label,
  alamatTeks: a.alamatTeks,
  patokan: a.patokan,
  catatanKurir: a.catatanKurir,
  zonaKode: a.zonaKode,
  adaTitik: a.adaTitik,
});

export const ruteAlamat: FastifyPluginCallbackZod<OpsiRuteAlamat> = (r, opsi, selesai) => {
  const b: BatasAlamat = { ...BATAS_ALAMAT_BAWAAN, ...opsi.batas };
  const maks = opsi.maksPerAkun ?? MAKS_ALAMAT_PER_AKUN;
  const daftarZona = opsi.lokasi ? keZonaLayanan(opsi.lokasi) : null;
  const MENIT = 60_000;
  const batasUmum = new BatasLaju({ maks: b.permintaanPerAkunPerMenit, jendelaMs: MENIT });
  const batasUbah = new BatasLaju({ maks: b.ubahPerAkunPerMenit, jendelaMs: MENIT });

  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send(GALAT_ALAMAT.INPUT_TIDAK_VALID);
    }
    const kodeStatus = (err as { statusCode?: unknown }).statusCode;
    if (typeof kodeStatus === "number" && kodeStatus >= 400 && kodeStatus < 500) {
      return reply.code(400).send(GALAT_ALAMAT.INPUT_TIDAK_VALID);
    }
    // Tanpa pesan/stack/body: pesan galat DB bisa memuat nilai kolom [PII].
    req.log.error(
      { galat: err instanceof Error ? err.name : "unknown" },
      "alamat: galat tak terduga",
    );
    return reply.code(500).send(GALAT_ALAMAT.INTERNAL);
  });

  r.addHook("onRequest", hookAutentikasi(opsi.autentikasi ?? tolakSemuaSampaiT016));
  r.addHook("onSend", async (_req, reply: FastifyReply) => {
    void reply.header("cache-control", "no-store");
  });
  const tolak = (reply: FastifyReply, batas: BatasLaju, kunci: string) =>
    reply
      .code(429)
      .header("retry-after", String(batas.sisaDetik(kunci)))
      .send(GALAT_ALAMAT.TERLALU_SERING);
  // preValidation (setelah sesi, sebelum validasi body): permintaan dengan body tidak valid tetap terhitung.
  r.addHook("preValidation", async (req, reply) => {
    const akunId = req.akunSesi?.akunId;
    if (!akunId) return;
    const k = `a:${akunId}`;
    if (!batasUmum.ambil(k)) return tolak(reply, batasUmum, k);
    if (req.method !== "GET" && !batasUbah.ambil(k)) return tolak(reply, batasUbah, k);
  });

  const respons = {
    400: skemaGalat,
    401: skemaGalat,
    403: skemaGalat,
    404: skemaGalat,
    409: skemaGalat,
    422: skemaGalat,
    429: skemaGalat,
    503: skemaGalat,
  };

  r.get(
    "/api/alamat",
    { schema: { response: { 200: z.object({ alamat: z.array(skemaAlamat) }), ...respons } } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.repo) return reply.code(503).send(GALAT_ALAMAT.BELUM_SIAP);
      return { alamat: (await opsi.repo.daftar(sesi.akunId)).map(keDto) };
    },
  );

  r.post(
    "/api/alamat",
    { schema: { body: skemaBodyAlamat, response: { 201: skemaAlamat, ...respons } } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.repo || !daftarZona) return reply.code(503).send(GALAT_ALAMAT.BELUM_SIAP);
      const x = req.body;
      const zona = tentukanZona({ lat: x.lat, lng: x.lng }, daftarZona);
      if (zona.status === "DI_LUAR_ZONA") return reply.code(422).send(GALAT_ALAMAT.LUAR_ZONA);
      if (zona.zonaKode !== x.zonaKode) return reply.code(422).send(GALAT_ALAMAT.ZONA_BERBEDA);
      const h = await opsi.repo.tambah(
        sesi.akunId,
        {
          label: x.label,
          alamatTeks: x.alamatTeks,
          patokan: x.patokan,
          catatanKurir: x.catatanKurir,
          lat: x.lat,
          lng: x.lng,
          zonaKode: zona.zonaKode,
        },
        maks,
      );
      if (h.jenis === "ZONA_TIDAK_AKTIF") {
        return reply.code(422).send(GALAT_ALAMAT.ZONA_TIDAK_AKTIF);
      }
      if (h.jenis === "PENUH") {
        return reply.code(422).send({
          kode: GALAT_ALAMAT.PENUH.kode,
          pesan: `Maksimal ${String(maks)} alamat. Hapus alamat lama dulu.`,
        });
      }
      return reply.code(201).send(keDto(h.alamat));
    },
  );

  r.delete(
    "/api/alamat/:id",
    { schema: { params: skemaParamId, response: { 204: z.null(), ...respons } } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.repo) return reply.code(503).send(GALAT_ALAMAT.BELUM_SIAP);
      const h = await opsi.repo.hapus(sesi.akunId, req.params.id.toLowerCase());
      if (h === "TIDAK_ADA") return reply.code(404).send(GALAT_ALAMAT.TIDAK_DITEMUKAN);
      if (h === "DIPAKAI") return reply.code(409).send(GALAT_ALAMAT.DIPAKAI);
      return reply.code(204).send(null);
    },
  );

  selesai();
};
