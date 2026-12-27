// Rute pratinjau ongkir pembeli (T-031; dipakai checkout T-033):
//   POST /api/ongkir/pratinjau   { tujuan, zonaKode, keranjang[] } → ongkir perkiraan atau ongkir 0 (drop point)
//
// - Hook autentikasi pembeli T-016c (sesi cookie + CSRF pada POST; dibekukan/dihapus 403); tanpa login
//   terkonfigurasi → 401 untuk semua permintaan. `akunId` hanya dari sesi.
// - Body ketat: field lain (mis. `ongkirRp`, `beratGram`, `akunId`) → 400 (TC-OS-31).
// - Gagal tertutup: tarif/armada belum diatur → 503 ONGKIR_TIDAK_TERSEDIA, tanpa angka bawaan.
// - Respons tanpa jarak, koordinat, tarif. `Cache-Control: no-store`. Tidak ada log body.
import { MAKS_BARIS_KERANJANG, PESAN_GALAT_ONGKIR, QTY_MAKS_TEKNIS } from "@nekat/domain";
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
import type { KodeGalatPratinjau, LayananOngkir } from "./layanan.js";

export interface OpsiRuteOngkir {
  /** null = DB / config lokasi belum siap (503 setelah lolos autentikasi). */
  readonly layanan: LayananOngkir | null;
  readonly autentikasi?: AutentikasiPembeli;
  /** Batas laju teknis per akun/menit (bawaan 60) dan per IP/menit (bawaan 300). */
  readonly batasPerAkunPerMenit?: number;
  readonly batasPerIpPerMenit?: number;
}

const GALAT = {
  BELUM_MASUK: { kode: "BELUM_MASUK", pesan: "Silakan masuk dulu untuk melihat ongkir." },
  INPUT_TIDAK_VALID: { kode: "INPUT_TIDAK_VALID", pesan: "Permintaan tidak valid." },
  BELUM_SIAP: {
    kode: "ONGKIR_BELUM_SIAP",
    pesan: "Ongkir belum bisa dihitung. Coba lagi nanti.",
  },
  TERLALU_SERING: {
    kode: "TERLALU_SERING",
    pesan: "Terlalu banyak permintaan. Coba lagi sebentar lagi.",
  },
  INTERNAL: { kode: "INTERNAL", pesan: "Terjadi kesalahan. Coba lagi nanti." },
} as const;

const PESAN: Record<KodeGalatPratinjau, string> = {
  ...PESAN_GALAT_ONGKIR,
  TUJUAN_TIDAK_VALID: "Alamat atau drop point tidak ditemukan.",
  LUAR_ZONA: "Alamat ini di luar zona layanan. Pilih drop point atau alamat lain.",
  ZONA_BERBEDA: "Alamat ini ada di zona lain dari zona yang kamu pilih.",
  ALAMAT_BUTUH_TITIK:
    'Titik lokasi rumah belum ada. Tambah ulang alamatnya dan tekan "Pakai lokasiku sekarang".',
  SATUAN_TIDAK_DIKENAL: "Ada barang di keranjang yang tidak dikenal. Muat ulang keranjang.",
  ZONA_BELUM_DIATUR: "Antar ke rumah belum tersedia. Ambil sendiri di drop point.",
  JARAK_TIDAK_TERSEDIA: "Ongkir sedang tidak bisa dihitung. Coba lagi atau ambil di drop point.",
};

/** Status HTTP per kode. 503 = konfigurasi/sumber belum siap (antar rumah nonaktif, CG-02/CG-03). */
const STATUS: Record<KodeGalatPratinjau, 403 | 422 | 503> = {
  ARMADA_KOSONG: 503,
  ONGKIR_TIDAK_TERSEDIA: 503,
  TARIF_TIDAK_VALID: 503,
  ZONA_BELUM_DIATUR: 503,
  JARAK_TIDAK_TERSEDIA: 503,
  // AL-02: ongkir minimum zona belum diisi pemilik → antar rumah zona ini nonaktif (sama dengan tarif kosong).
  ONGKIR_MINIMUM_KOSONG: 503,
  ARMADA_TIDAK_CUKUP: 422,
  BERAT_BELUM_DIISI: 422,
  INPUT_TIDAK_VALID: 422,
  ONGKIR_TERLALU_BESAR: 422,
  PENERIMA_SISA_TIDAK_VALID: 422,
  TUJUAN_TIDAK_VALID: 422,
  ALAMAT_BUTUH_TITIK: 422,
  SATUAN_TIDAK_DIKENAL: 422,
  LUAR_ZONA: 403,
  ZONA_BERBEDA: 403,
};

const kodeKonfig = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

const skemaTujuan = z.union([
  z.strictObject({ jenis: z.literal("ALAMAT"), alamatId: z.uuid() }),
  z.strictObject({ jenis: z.literal("DROP_POINT"), dropPointId: z.uuid() }),
  // LG-01: web hanya mengenal kode drop point dari GET /api/zona.
  z.strictObject({ jenis: z.literal("DROP_POINT"), dropPointKode: kodeKonfig }),
]);

const skemaBody = z
  .strictObject({
    tujuan: skemaTujuan,
    /** WAJIB: zona yang dipilih pembeli; alamat/drop point di zona lain → 403 ZONA_BERBEDA. */
    zonaKode: kodeKonfig,
    keranjang: z
      .array(
        z.strictObject({
          satuanJualId: z.uuid(),
          qty: z.number().int().min(1).max(QTY_MAKS_TEKNIS),
        }),
      )
      .min(1)
      .max(MAKS_BARIS_KERANJANG),
  })
  .refine(
    (b) =>
      new Set(b.keranjang.map((k) => k.satuanJualId.toLowerCase())).size === b.keranjang.length,
    { message: "satuanJualId ganda", path: ["keranjang"] },
  );

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });
const rp = z.number().int().nonnegative().refine(Number.isSafeInteger);

export const skemaHasilPratinjau = z.discriminatedUnion("caraKirim", [
  z.object({
    caraKirim: z.literal("DROP_POINT"),
    ongkirRp: z.literal(0),
    dropPoint: z.object({ nama: z.string(), jamAmbil: z.string().nullable() }),
    hargaMitraDropPoint: z.boolean(),
  }),
  z.object({
    caraKirim: z.literal("ANTAR_RUMAH"),
    ongkirRp: rp,
    /** Perkiraan: bisa berubah sampai tagihan terbit (flow §6.1, label "perkiraan" wajib). */
    perkiraan: z.literal(true),
    beratGram: z.number().int().nonnegative(),
    armada: z.array(z.object({ kode: z.string(), jumlahUnit: z.number().int().positive() })),
  }),
]);

export const ruteOngkir: FastifyPluginCallbackZod<OpsiRuteOngkir> = (r, opsi, selesai) => {
  const autentikasi = opsi.autentikasi ?? tolakSemuaSampaiT016;
  const batasAkun = new BatasLaju({ maks: opsi.batasPerAkunPerMenit ?? 60, jendelaMs: 60_000 });
  const batasIp = new BatasLaju({ maks: opsi.batasPerIpPerMenit ?? 300, jendelaMs: 60_000 });

  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    const e = err as { statusCode?: number };
    if (e.statusCode !== undefined && e.statusCode >= 400 && e.statusCode < 500) {
      return reply.code(e.statusCode).send(GALAT.INPUT_TIDAK_VALID);
    }
    req.log.error({ err }, "ongkir: galat tak terduga");
    return reply.code(500).send(GALAT.INTERNAL);
  });

  // Plugin terenkapsulasi: hook hanya berlaku untuk rute ongkir.
  r.addHook("onRequest", async (req, reply) => {
    if (!batasIp.ambil(req.ip)) {
      void reply.header("retry-after", String(batasIp.sisaDetik(req.ip)));
      return reply.code(429).send(GALAT.TERLALU_SERING);
    }
  });
  r.addHook("onRequest", hookAutentikasi(autentikasi, GALAT.BELUM_MASUK));
  r.addHook("onSend", async (_req, reply) => {
    void reply.header("cache-control", "no-store");
  });

  r.post(
    "/api/ongkir/pratinjau",
    {
      schema: {
        body: skemaBody,
        response: {
          200: skemaHasilPratinjau,
          400: skemaGalat,
          401: skemaGalat,
          403: skemaGalat,
          422: skemaGalat,
          429: skemaGalat,
          503: skemaGalat,
        },
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT.BELUM_MASUK);
      if (!batasAkun.ambil(sesi.akunId)) {
        void reply.header("retry-after", String(batasAkun.sisaDetik(sesi.akunId)));
        return reply.code(429).send(GALAT.TERLALU_SERING);
      }
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      const b = req.body;
      const h = await opsi.layanan.pratinjau(sesi.akunId, {
        tujuan: b.tujuan,
        zonaKode: b.zonaKode,
        keranjang: b.keranjang.map((k) => ({
          satuanJualId: k.satuanJualId.toLowerCase(),
          qty: k.qty,
        })),
      });
      if (!h.ok) return reply.code(STATUS[h.kode]).send({ kode: h.kode, pesan: PESAN[h.kode] });
      if (h.caraKirim === "DROP_POINT") {
        return {
          caraKirim: "DROP_POINT" as const,
          ongkirRp: 0 as const,
          dropPoint: h.dropPoint,
          hargaMitraDropPoint: h.hargaMitraDropPoint,
        };
      }
      return {
        caraKirim: "ANTAR_RUMAH" as const,
        ongkirRp: h.ongkirRp,
        perkiraan: true as const,
        beratGram: h.beratGram,
        armada: [...h.armada],
      };
    },
  );

  selesai();
};
