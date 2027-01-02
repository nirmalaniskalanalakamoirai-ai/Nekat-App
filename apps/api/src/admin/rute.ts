// Rute API panel admin (T-036) di bawah /api/admin. RBAC per izin, CSRF untuk semua mutasi,
// cookie sesi HttpOnly+Secure+SameSite=Strict, batas laju, log_admin untuk setiap perubahan.
//
// KEAMANAN:
// - Respons tidak pernah memuat hash kata sandi, rahasia TOTP, kode pemulihan, ID sesi mentah di body.
// - Body tidak dicatat di log (Fastify bawaan); jangan tambahkan log body di sini.
// - Harga/modal/margin/MOQ/bebas_ppn tidak bisa diubah lewat rute katalog ini; hanya lewat rute
//   "Harga & Margin" (T-037, `rute-harga.ts`, izin harga.ubah + TOTP ulang).
import {
  GalatRepoAdmin,
  GalatStokDiBawahTerikat,
  type RepoAdminCod,
  type RepoPascaKirim,
  type RepoPenyelesaianCod,
  type RepoAdminGrup,
  type RepoAdminKatalog,
  type RepoAdminOngkir,
  type RepoAdminHarga,
  type RepoImporProduk,
  type RepoImporStok,
  type RepoAdminPengiriman,
  type RepoAdminLaporan,
  type RepoAdminPromo,
  type RepoOperasiPembayaran,
  type SesiAdminAktif,
} from "@nekat/db";
import {
  cekProduk,
  dalamCakupanGudang,
  IZIN,
  putusanCakupanRute,
  saringanGudang,
  JENIS_SATUAN_JUAL_ADMIN,
  KONFIGURASI_HARGA_BAWAAN,
  kategoriTerlarangAdmin,
  PESAN_GALAT_PRODUK,
  punyaIzin,
  tentukanIsiSatuan,
  type KelasCakupanRute,
  type KonfigurasiHarga,
  type TinjauanKategoriProduk,
} from "@nekat/domain";
import type { NamaSumberInventory } from "@nekat/shared";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  type FastifyPluginCallbackZod,
} from "fastify-type-provider-zod";
import { z } from "zod";
import {
  bacaCookie,
  BatasLaju,
  COOKIE_PRA,
  COOKIE_SESI,
  cookieSesi,
  hapusCookie,
  PRA_MENIT,
} from "./http-util.js";
import { samaConstantTime } from "./kripto.js";
import type { LayananAuthAdmin } from "./layanan-auth.js";
import { daftarRuteCodAdmin } from "./rute-cod.js";
import { daftarRuteCodPesananAdmin } from "./rute-cod-pesanan.js";
import { daftarRuteGrupAdmin, type AksiGrupAdmin } from "./rute-grup.js";
import { daftarRuteOngkirAdmin } from "./rute-ongkir.js";
import { daftarRuteOperasiPembayaranAdmin } from "./rute-operasi-pembayaran.js";
import { daftarRutePengirimanAdmin } from "./rute-pengiriman.js";
import { daftarRuteLaporanAdmin } from "./rute-laporan.js";
import { daftarRutePromoAdmin, type SatuanDampakBernama } from "./rute-promo.js";
import { daftarRuteHargaAdmin, type SumberPromoHarga } from "./rute-harga.js";
import { daftarRuteImporAdmin } from "./rute-impor.js";
import { daftarRuteImporStokAdmin } from "./rute-impor-stok.js";

declare module "fastify" {
  interface FastifyContextConfig {
    /** Izin wajib (`<domain>.<aksi>`). Tanpa nilai = cukup sesi admin penuh. */
    izinAdmin?: string;
    /** Rute masuk: tanpa sesi penuh. */
    publikAdmin?: boolean;
    /**
     * T-078b (ADR-0002 K4, spec T-077 §3.2): kelas cakupan gudang. `undefined` = `GLOBAL` → admin TERBATAS
     * (`operasional_gudang`) selalu 403 TANPA_IZIN di preValidation, apa pun izinnya. `GUDANG`: handler WAJIB
     * memakai `alatCakupan` (saring daftar / 404 identik untuk gudang di luar cakupan). `DIRI`: data sesi sendiri.
     * Kelas tiap rute dicocokkan dengan `INVENTARIS_RUTE` (khusus tes) lewat hook onRoute.
     */
    cakupanGudang?: KelasCakupanRute;
  }
  interface FastifyRequest {
    adminSesi: (SesiAdminAktif & { token: string }) | null;
  }
}

export interface OpsiRuteAdmin {
  readonly auth: LayananAuthAdmin | null;
  readonly katalog: RepoAdminKatalog | null;
  /** Armada & tarif ongkir (T-031); null/undefined = rute /ongkir menjawab 503. */
  readonly ongkir?: RepoAdminOngkir | null;
  /** Aturan diskon & gratis ongkir (T-032); null/undefined = rute /promo menjawab 503. */
  readonly promo?: RepoAdminPromo | null;
  /** Grup, slot, tinjauan, pesanan (T-039); null/undefined = rute menjawab 503. */
  readonly grup?: RepoAdminGrup | null;
  /** Tindakan uang grup DITAHAN G7/G8 (T-039); null/undefined = 503. */
  readonly aksiGrup?: AksiGrupAdmin | null;
  /** Picking & daftar antar per slot, status kirim paket (T-040); null/undefined = rute menjawab 503. */
  readonly pengiriman?: RepoAdminPengiriman | null;
  /**
   * T-062: KODE_AMBIL_KUNCI terpasang dan repo pengiriman dibuat dengan penyandi (`buatRepoAdminPengiriman(db,
   * { kodeAmbil })`). false/kosong → POST serah-kode 503 (serah tanpa kode tetap TOTP).
   */
  readonly kodeAmbilAktif?: boolean;
  readonly batasSerahKodePerMenit?: number;
  /** Laporan harian owner (T-041); null/undefined = rute /laporan menjawab 503. */
  readonly laporan?: RepoAdminLaporan | null;
  /** COD: status akun, cabut manual, nilai KPI (T-034); null/undefined = rute /cod menjawab 503. */
  readonly cod?: RepoAdminCod | null;
  /** Penyelesaian pesanan COD (T-051): tunai four-eyes, gagal antar/penolakan; null/undefined = 503. */
  readonly codPesanan?: RepoPenyelesaianCod | null;
  /** T-063: jadwal ulang COD, barang kembali, selisih tunai; null/undefined = rute tindakan itu 503. */
  readonly pascaKirim?: RepoPascaKirim | null;
  /** Operasi pembayaran four-eyes (T-065): tutup tagihan & lepas dana ditahan; null/undefined = 503. */
  readonly operasiPembayaran?: RepoOperasiPembayaran | null;
  /** Satuan tayang untuk pratinjau dampak promo (T-032); null = aktivasi diskon 503. */
  readonly dampakPromo?: (() => Promise<readonly SatuanDampakBernama[]>) | null;
  readonly sumberInventori: NamaSumberInventory;
  /** Harga & margin per level (T-037); null/undefined = rute /harga menjawab 503. */
  readonly harga?: RepoAdminHarga | null;
  /** Konfigurasi engine harga (SAMA dengan katalog). Bawaan KONFIGURASI_HARGA_BAWAAN. */
  readonly konfigurasiHarga?: KonfigurasiHarga;
  /** Aturan diskon aktif + β untuk peringatan dampak promo di panel harga (T-037). */
  readonly promoHarga?: SumberPromoHarga | null;
  /** Dipanggil setelah harga tersimpan / impor diterapkan (mis. kosongkan cache katalog). */
  readonly setelahSimpanHarga?: (() => void) | null;
  /** Impor CSV produk (T-038); null/undefined = rute /impor-produk menjawab 503. */
  readonly imporProduk?: RepoImporProduk | null;
  /** Batas pratinjau + konfirmasi impor per admin per menit (untuk tes). */
  readonly batasImporPerMenit?: number;
  /** T-079 impor CSV stok per gudang; null/undefined = rute /impor-stok menjawab 503 (mode lokal). */
  readonly imporStok?: RepoImporStok | null;
  readonly originDiizinkan: readonly string[];
  /** Batas laju (untuk tes). */
  readonly batasMasukPerMenit?: number;
  readonly batasUmumPerMenit?: number;
  /** Batas laju masuk GLOBAL per menit (semua IP), 0 = mati. Bawaan 600 (ADMIN_MASUK_GLOBAL_PER_MENIT). */
  readonly batasMasukGlobalPerMenit?: number;
  /**
   * HANYA TES (TC-MG-029): daftarkan rute tambahan di dalam lingkup plugin admin (hook sesi/CSRF/cakupan/izin
   * berlaku). Tidak pernah diisi server.ts; rute di sini tidak masuk inventaris produksi.
   */
  readonly ruteUji?: ((r: FastifyInstance, alat: AlatCakupanGudang) => void) | undefined;
}

/** T-078b: alat cakupan untuk handler rute kelas GUDANG (dipanggil setelah preValidation). */
export interface AlatCakupanGudang {
  /** Saringan id gudang untuk repo daftar; null = SEMUA. */
  saringan(req: FastifyRequest): readonly string[] | null;
  /** false → handler WAJIB menjawab 404 identik dengan id yang tidak ada. */
  boleh(req: FastifyRequest, gudangId: string): boolean;
}

const GALAT = {
  BELUM_SIAP: { kode: "ADMIN_BELUM_SIAP", pesan: "Panel admin belum dikonfigurasi di server ini." },
  MASUK_GAGAL: {
    kode: "MASUK_GAGAL",
    pesan:
      "Nomor HP, kata sandi, atau kode salah, atau akun sementara dikunci karena terlalu banyak percobaan.",
  },
  SESI_PRA_HABIS: {
    kode: "SESI_PRA_HABIS",
    pesan: "Waktu memasukkan kode habis. Masuk lagi dengan kata sandi.",
  },
  PERLU_MASUK: { kode: "PERLU_MASUK", pesan: "Sesi berakhir. Silakan masuk lagi." },
  CSRF: {
    kode: "CSRF_TIDAK_VALID",
    pesan: "Permintaan ditolak. Muat ulang halaman lalu coba lagi.",
  },
  ORIGIN: { kode: "ORIGIN_DITOLAK", pesan: "Permintaan dari situs lain ditolak." },
  TANPA_IZIN: { kode: "TANPA_IZIN", pesan: "Peranmu tidak punya akses ke menu ini." },
  TERLALU_SERING: {
    kode: "TERLALU_SERING",
    pesan: "Terlalu banyak percobaan. Tunggu sebentar lalu coba lagi.",
  },
  JENIS_KONTEN: { kode: "JENIS_KONTEN", pesan: "Kirim data sebagai JSON." },
  INPUT: { kode: "INPUT_TIDAK_VALID", pesan: "Isian tidak valid. Periksa kembali formulir." },
  STOK_HANYA_BACA: {
    kode: "STOK_HANYA_BACA",
    pesan: "Stok diambil dari Gudang (INVENTORY_SOURCE=gudang) dan hanya bisa dilihat di sini.",
  },
  SIBUK: {
    kode: "SERVER_SIBUK",
    pesan: "Server sedang sibuk memproses login. Coba lagi sebentar lagi.",
  },
  SKU_GUDANG: {
    kode: "SKU_DARI_GUDANG",
    pesan:
      "Sumber stok = Gudang: SKU baru harus berasal dari Gudang (pemetaan SKU belum tersedia di panel).",
  },
  HANYA_LOKAL: {
    kode: "HANYA_MODE_LOKAL",
    pesan: "Status aktif SKU diatur Gudang saat sumber stok = Gudang.",
  },
  INTERNAL: { kode: "GALAT_INTERNAL", pesan: "Terjadi kesalahan. Coba lagi." },
  TERLALU_BESAR: { kode: "BODY_TERLALU_BESAR", pesan: "Data yang dikirim terlalu besar." },
  TIDAK_ADA_RUTE: { kode: "RUTE_TIDAK_ADA", pesan: "Alamat API admin tidak dikenal." },
  // T-079: gudang tidak ada = gudang di luar cakupan (MG-I7, 404 identik).
  GUDANG_TIDAK_ADA: { kode: "TIDAK_ADA", pesan: "Gudang tidak ditemukan." },
  /** SAMA PERSIS dengan `GalatRepoAdmin("TIDAK_ADA", …)` dari `aturStok` (SKU/gudang tidak ada). */
  STOK_TIDAK_ADA: { kode: "TIDAK_ADA", pesan: "SKU atau gudang tidak ditemukan." },
  DI_BAWAH_TERIKAT: {
    kode: "STOK_DI_BAWAH_TERIKAT",
    pesan:
      "Stok baru di bawah jumlah yang sudah terikat pesanan. Pesanan yang kekurangan stok akan dialokasikan sebagian saat cut-off. Centang konfirmasi untuk tetap menyimpan.",
  },
} as const;

const skemaGalat = z.object({
  kode: z.string(),
  pesan: z.string(),
  isian: z.array(z.string()).optional(),
});

const MUTASI = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// ---------- Skema input ----------

const uuid = z.uuid();
const teksOpsional = (maks: number) =>
  z
    .string()
    .trim()
    .max(maks)
    .transform((v) => (v === "" ? null : v))
    .nullable()
    .optional();
const alasan = z.string().trim().max(500).optional();
const urlGambar = z
  .string()
  .trim()
  .max(500)
  .refine((v) => v === "" || /^https:\/\/[^\s]+$/.test(v), "Gambar wajib URL https://")
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();

const skemaMasuk = z.object({
  nomorHp: z.string().regex(/^\+62[0-9]{8,13}$/),
  kataSandi: z.string().min(1).max(256),
});
const skemaFaktorKedua = z.union([
  z.object({ kode: z.string().regex(/^\d{6}$/) }).strict(),
  z.object({ kodePemulihan: z.string().trim().min(12).max(20) }).strict(),
]);

const skemaProdukBaru = z
  .object({
    kategoriId: uuid,
    nama: z.string().trim().min(1).max(200),
    deskripsi: teksOpsional(2000),
    gambarUrl: urlGambar,
    aktif: z.boolean().default(true),
    alasan,
  })
  .strict();
const skemaProdukUbah = z
  .object({
    kategoriId: uuid.optional(),
    nama: z.string().trim().min(1).max(200).optional(),
    deskripsi: teksOpsional(2000),
    gambarUrl: urlGambar,
    aktif: z.boolean().optional(),
    alasan,
  })
  .strict();

const kodeSku = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  .transform((v) => v.toUpperCase());
const barcode = z
  .string()
  .trim()
  .regex(/^(\d{8,14})?$/)
  .transform((v) => (v === "" ? null : v))
  .nullable()
  .optional();
const skemaSkuBaru = z
  .object({
    kodeSku,
    barcode,
    namaVarian: teksOpsional(100),
    satuanDasar: z.enum(["pcs", "gram", "ml"]),
    aktif: z.boolean().default(true),
    alasan,
  })
  .strict();
const skemaSkuUbah = z
  .object({
    kodeSku: kodeSku.optional(),
    barcode,
    namaVarian: teksOpsional(100),
    aktif: z.boolean().optional(),
    alasan,
  })
  .strict();

const berat = z.number().int().positive().max(1_000_000);
const skemaSatuanBaru = z
  .object({
    jenis: z.enum(JENIS_SATUAN_JUAL_ADMIN),
    isiSatuanDasar: z.number().int().positive().optional(),
    beratGram: berat,
    alasan,
  })
  .strict();
const skemaSatuanUbah = z
  .object({
    isiSatuanDasar: z.number().int().positive().optional(),
    beratGram: berat.optional(),
    alasan,
  })
  .strict();

const skemaStok = z
  .object({
    skuId: uuid,
    gudangId: uuid,
    tersedia: z.number().int().min(0).max(1_000_000_000_000),
    /** Nilai stok yang dilihat admin (null = belum ada); beda dengan DB → 409 (kunci optimistik). */
    tersediaSebelum: z.number().int().min(0).max(1_000_000_000_000).nullable(),
    alasan: z.string().trim().min(3).max(500),
    /** T-079 MG-10: wajib true bila `tersedia` < terikat; tanpa itu → 409 STOK_DI_BAWAH_TERIKAT. */
    konfirmasiDiBawahTerikat: z.boolean().optional(),
  })
  .strict();

const halamanQuery = {
  halaman: z.coerce.number().int().min(1).max(10_000).default(1),
  perHalaman: z.coerce.number().int().min(1).max(100).default(25),
};
const cariQuery = z
  .string()
  .trim()
  .max(100)
  .optional()
  .transform((v) => (v === "" ? undefined : v));

/** Isian kosong (`deskripsi: ""`) → null; undefined → field tidak diubah. */
function tanpaUndefined<T extends Record<string, unknown>>(
  o: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

export const ruteAdmin: FastifyPluginCallbackZod<OpsiRuteAdmin> = (r, opsi, selesai) => {
  const { auth, katalog } = opsi;
  // Audit O4: kait rute khusus tes tidak boleh hidup di production.
  if (opsi.ruteUji !== undefined && process.env["NODE_ENV"] === "production") {
    selesai(new Error("ruteUji hanya untuk tes; tidak boleh diisi saat NODE_ENV=production"));
    return;
  }
  const batasMasuk = new BatasLaju({ maks: opsi.batasMasukPerMenit ?? 10, jendelaMs: 60_000 });
  const batasUmum = new BatasLaju({ maks: opsi.batasUmumPerMenit ?? 300, jendelaMs: 60_000 });
  const batasMasukGlobal = new BatasLaju({
    maks: opsi.batasMasukGlobalPerMenit ?? 600,
    jendelaMs: 60_000,
  });

  r.decorateRequest("adminSesi", null);

  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      const isian = [
        ...new Set(err.validation.map((v) => v.instancePath.replace(/^\//, "") || "body")),
      ];
      // Sebut nama isian (path Zod) yang salah, tanpa nilainya.
      return reply
        .code(400)
        .send({ ...GALAT.INPUT, pesan: `${GALAT.INPUT.pesan} Isian: ${isian.join(", ")}.`, isian });
    }
    if (err instanceof GalatRepoAdmin) {
      const status =
        err.kode === "TIDAK_ADA"
          ? 404
          : err.kode === "DUPLIKAT" || err.kode === "KONFLIK"
            ? 409
            : 422;
      return reply.code(status).send({ kode: err.kode, pesan: err.alasan });
    }
    // Galat 4xx Fastify (413 body terlalu besar, 415, 400 JSON rusak, dst.) diteruskan dengan
    // status aslinya dan bentuk galat seragam, tanpa detail internal.
    const e = err as { statusCode?: number };
    if (e.statusCode === 415) return reply.code(415).send(GALAT.JENIS_KONTEN);
    if (e.statusCode === 413) return reply.code(413).send(GALAT.TERLALU_BESAR);
    if (e.statusCode === 400) return reply.code(400).send(GALAT.INPUT);
    if (e.statusCode !== undefined && e.statusCode >= 400 && e.statusCode < 500) {
      return reply
        .code(e.statusCode)
        .send({ kode: `HTTP_${String(e.statusCode)}`, pesan: GALAT.INPUT.pesan });
    }
    req.log.error({ err }, "admin: galat tak terduga");
    return reply.code(500).send(GALAT.INTERNAL);
  });

  function headerKeamanan(reply: FastifyReply): void {
    void reply.header("cache-control", "no-store");
    void reply.header("x-content-type-options", "nosniff");
    void reply.header("content-security-policy", "frame-ancestors 'none'");
    void reply.header("x-frame-options", "DENY");
    void reply.header("referrer-policy", "no-referrer");
  }

  // 404 di bawah /api/admin: header keamanan + JSON seragam (bukan halaman bawaan Fastify).
  r.setNotFoundHandler((_req, reply) => {
    headerKeamanan(reply);
    return reply.code(404).send(GALAT.TIDAK_ADA_RUTE);
  });

  // Lapis 1: header keamanan, batas laju umum, jenis konten, origin.
  r.addHook("onRequest", async (req, reply) => {
    // Anti clickjacking dll. (halaman /admin sendiri: header sama di reverse proxy, lihat .env.example).
    headerKeamanan(reply);
    if (!batasUmum.ambil(req.ip)) {
      void reply.header("retry-after", String(batasUmum.sisaDetik(req.ip)));
      return reply.code(429).send(GALAT.TERLALU_SERING);
    }
    if (!MUTASI.has(req.method)) return;
    const jenis = req.headers["content-type"];
    if (jenis !== undefined && !/^application\/json(\s*;|$)/i.test(jenis)) {
      return reply.code(415).send(GALAT.JENIS_KONTEN);
    }
    if (req.headers["sec-fetch-site"] === "cross-site") return reply.code(403).send(GALAT.ORIGIN);
    const origin = req.headers.origin;
    if (origin !== undefined) {
      const ok =
        opsi.originDiizinkan.length > 0
          ? opsi.originDiizinkan.includes(origin)
          : (() => {
              try {
                return new URL(origin).host === req.headers.host;
              } catch {
                return false;
              }
            })();
      if (!ok) return reply.code(403).send(GALAT.ORIGIN);
    }
  });

  // Lapis 2: sesi, CSRF, izin — di preValidation agar tanpa sesi selalu 401 (bukan 400 validasi).
  r.addHook("preValidation", async (req, reply) => {
    if (!auth || !katalog) return reply.code(503).send(GALAT.BELUM_SIAP);
    if (req.routeOptions.config.publikAdmin) return;
    const token = bacaCookie(req.headers.cookie, COOKIE_SESI);
    const s = token ? await auth.sesi(token) : null;
    if (!token || !s) {
      void reply.header("set-cookie", hapusCookie(COOKIE_SESI));
      return reply.code(401).send(GALAT.PERLU_MASUK);
    }
    if (MUTASI.has(req.method)) {
      const kiriman = req.headers["x-csrf-token"];
      if (typeof kiriman !== "string" || !samaConstantTime(kiriman, auth.csrf(token))) {
        return reply.code(403).send(GALAT.CSRF);
      }
    }
    // T-078b lapis cakupan (B3): sesudah sesi & CSRF, SEBELUM izin rute/validasi body/handler. Rute tanpa kelas =
    // GLOBAL → admin TERBATAS 403 dengan body IDENTIK tanpa izin (tidak membocorkan apakah izinnya ada).
    const putusan = putusanCakupanRute(s.cakupan, req.routeOptions.config.cakupanGudang);
    if (putusan !== "LOLOS") {
      if (putusan === "TOLAK_TANPA_CAKUPAN") {
        try {
          if (await auth.catatTanpaCakupan(s.adminId)) {
            req.log.error(
              { adminId: s.adminId, alert: "ADMIN_TANPA_CAKUPAN" },
              "admin operasional_gudang tanpa cakupan gudang",
            );
          }
        } catch (err) {
          req.log.error({ err, adminId: s.adminId }, "admin: gagal mencatat alert tanpa cakupan");
        }
      }
      return reply.code(403).send(GALAT.TANPA_IZIN);
    }
    const izin = req.routeOptions.config.izinAdmin;
    if (izin !== undefined && !punyaIzin(new Set(s.izin), izin)) {
      return reply.code(403).send(GALAT.TANPA_IZIN);
    }
    req.adminSesi = { ...s, token };
  });

  /** Dipanggil setelah preValidation: sesi pasti ada. */
  function sesiDari(req: FastifyRequest): SesiAdminAktif & { token: string } {
    if (!req.adminSesi) throw new Error("adminSesi kosong setelah preValidation");
    return req.adminSesi;
  }
  const alatCakupan: AlatCakupanGudang = {
    saringan: (req) => saringanGudang(sesiDari(req).cakupan),
    boleh: (req, gudangId) => dalamCakupanGudang(sesiDari(req).cakupan, gudangId),
  };
  function wajib<T>(v: T | null): T {
    if (v === null) throw new Error("dependensi admin kosong setelah preValidation");
    return v;
  }
  function konteks(req: FastifyRequest, izinKode: string, alasanTeks?: string) {
    const s = sesiDari(req);
    return {
      adminId: s.adminId,
      izinKode,
      ipHmac: wajib(auth).ipHmac(req.ip),
      alasan: alasanTeks && alasanTeks.length > 0 ? alasanTeks : null,
    };
  }
  /** `global=false` untuk langkah TOTP: hanya langkah kata sandi (scrypt) yang dihitung global. */
  function batasMasukLewat(req: FastifyRequest, reply: FastifyReply, global = true): boolean {
    if (!batasMasuk.ambil(req.ip)) {
      void reply.header("retry-after", String(batasMasuk.sisaDetik(req.ip)));
      void reply.code(429).send(GALAT.TERLALU_SERING);
      return true;
    }
    if (global && opsi.batasMasukGlobalPerMenit !== 0 && !batasMasukGlobal.ambil("global")) {
      void reply.header("retry-after", String(batasMasukGlobal.sisaDetik("global")));
      void reply.code(503).send(GALAT.SIBUK);
      return true;
    }
    return false;
  }

  // ---------- Masuk / keluar ----------

  r.post(
    "/masuk",
    {
      config: { publikAdmin: true },
      schema: {
        body: skemaMasuk,
        response: {
          200: z.object({ langkah: z.literal("TOTP"), csrfToken: z.string() }),
          401: skemaGalat,
          429: skemaGalat,
          503: skemaGalat,
        },
      },
    },
    async (req, reply) => {
      if (batasMasukLewat(req, reply)) return reply;
      const a = wajib(auth);
      const h = await a.masukKataSandi(req.body.nomorHp, req.body.kataSandi, a.ipHmac(req.ip));
      if (!h.ok && h.sibuk) return reply.code(503).send(GALAT.SIBUK);
      if (!h.ok) return reply.code(401).send(GALAT.MASUK_GAGAL);
      void reply.header("set-cookie", cookieSesi(COOKIE_PRA, h.token, PRA_MENIT * 60));
      return { langkah: "TOTP" as const, csrfToken: a.csrf(h.token) };
    },
  );

  r.post(
    "/masuk/totp",
    {
      config: { publikAdmin: true },
      schema: {
        body: skemaFaktorKedua,
        response: {
          200: z.object({ csrfToken: z.string(), sesiBerakhir: z.string() }),
          401: skemaGalat,
          403: skemaGalat,
          429: skemaGalat,
          503: skemaGalat,
        },
      },
    },
    async (req, reply) => {
      if (batasMasukLewat(req, reply, false)) return reply;
      const a = wajib(auth);
      const pra = bacaCookie(req.headers.cookie, COOKIE_PRA);
      if (!pra || !(await a.adaSesiPra(pra))) {
        void reply.header("set-cookie", hapusCookie(COOKIE_PRA));
        return reply.code(401).send(GALAT.SESI_PRA_HABIS);
      }
      const kiriman = req.headers["x-csrf-token"];
      if (typeof kiriman !== "string" || !samaConstantTime(kiriman, a.csrf(pra))) {
        return reply.code(403).send(GALAT.CSRF);
      }
      const h = await a.masukFaktorKedua(pra, req.body, a.ipHmac(req.ip));
      if (!h.ok) return reply.code(401).send(GALAT.MASUK_GAGAL);
      void reply.header("set-cookie", [
        hapusCookie(COOKIE_PRA),
        cookieSesi(COOKIE_SESI, h.token, a.sesiMenit * 60),
      ]);
      return { csrfToken: a.csrf(h.token), sesiBerakhir: h.kedaluwarsaPada.toISOString() };
    },
  );

  r.post(
    "/keluar",
    { config: { cakupanGudang: "DIRI" }, schema: { response: { 204: z.null() } } },
    async (req, reply) => {
      const s = sesiDari(req);
      await wajib(auth).keluar(s.token, s.adminId);
      void reply.header("set-cookie", hapusCookie(COOKIE_SESI));
      return reply.code(204).send(null);
    },
  );

  const skemaGudangCakupan = z.object({ id: z.string(), kode: z.string(), nama: z.string() });

  r.get(
    "/saya",
    {
      config: { cakupanGudang: "DIRI" },
      schema: {
        response: {
          200: z.object({
            admin: z.object({
              id: z.string(),
              nama: z.string(),
              peran: z.array(z.string()),
              izin: z.array(z.string()),
              // T-078b: cakupan gudang (SEMUA | TERBATAS + gudang cakupan, tanpa PII).
              cakupan: z.discriminatedUnion("jenis", [
                z.object({ jenis: z.literal("SEMUA") }),
                z.object({ jenis: z.literal("TERBATAS"), gudang: z.array(skemaGudangCakupan) }),
              ]),
            }),
            csrfToken: z.string(),
            sesiBerakhir: z.string(),
            sumberInventori: z.enum(["local", "gudang"]),
          }),
        },
      },
    },
    (req) => {
      const s = sesiDari(req);
      return {
        admin: {
          id: s.adminId,
          nama: s.nama,
          peran: [...s.peran],
          izin: [...s.izin],
          cakupan:
            s.cakupan.jenis === "SEMUA"
              ? { jenis: "SEMUA" as const }
              : { jenis: "TERBATAS" as const, gudang: s.cakupan.gudang.map((g) => ({ ...g })) },
        },
        csrfToken: wajib(auth).csrf(s.token),
        sesiBerakhir: s.kedaluwarsaPada.toISOString(),
        sumberInventori: opsi.sumberInventori,
      };
    },
  );

  // ---------- Katalog: kategori, produk, SKU, satuan jual ----------

  const P = IZIN.PRODUK_UBAH;

  r.get("/kategori", { config: { izinAdmin: P } }, async () => {
    const daftar = await wajib(katalog).daftarKategori();
    return {
      kategori: daftar.map((k) => ({
        id: k.id,
        kode: k.kode,
        nama: k.nama,
        aktif: k.aktif,
        indukId: k.indukId,
        indukNama: k.induk?.nama ?? null,
        terlarang:
          kategoriTerlarangAdmin(k.kode) ||
          (k.induk ? kategoriTerlarangAdmin(k.induk.kode) : false),
      })),
    };
  });

  r.get(
    "/produk",
    {
      config: { izinAdmin: P },
      schema: { querystring: z.object({ cari: cariQuery, ...halamanQuery }) },
    },
    async (req) => {
      const h = await wajib(katalog).daftarProduk(req.query);
      return { produk: h.isi, total: h.total, halaman: req.query.halaman };
    },
  );

  r.get(
    "/produk/:id",
    { config: { izinAdmin: P }, schema: { params: z.object({ id: uuid }) } },
    async (req, reply) => {
      const p = await wajib(katalog).ambilProduk(req.params.id);
      if (!p) return reply.code(404).send({ kode: "TIDAK_ADA", pesan: "Produk tidak ditemukan." });
      return p;
    },
  );

  function cekKeRepo(hasil: ReturnType<typeof cekProduk>) {
    if (!hasil.ok) return { ok: false as const, alasan: PESAN_GALAT_PRODUK[hasil.galat] };
    return {
      ok: true as const,
      tinjauanKategori: hasil.tinjauanKategori,
      kataMencurigakan: hasil.kataMencurigakan,
    };
  }

  r.post(
    "/produk",
    { config: { izinAdmin: P }, schema: { body: skemaProdukBaru } },
    async (req, reply) => {
      const { alasan: a, ...b } = req.body;
      const data = {
        kategoriId: b.kategoriId,
        nama: b.nama,
        deskripsi: b.deskripsi ?? null,
        gambarUrl: b.gambarUrl ?? null,
        aktif: b.aktif,
      };
      const id = await wajib(katalog).buatProduk(
        data,
        (k) =>
          cekKeRepo(
            cekProduk({
              nama: data.nama,
              kategori: k && {
                id: k.id,
                kode: k.kode,
                aktif: k.aktif,
                induk: k.induk && { kode: k.induk.kode, aktif: k.induk.aktif },
              },
            }),
          ),
        konteks(req, P, a),
      );
      return reply.code(201).send({ id });
    },
  );

  r.patch(
    "/produk/:id",
    { config: { izinAdmin: P }, schema: { params: z.object({ id: uuid }), body: skemaProdukUbah } },
    async (req, reply) => {
      const { alasan: a, ...b } = req.body;
      await wajib(katalog).ubahProduk(
        req.params.id,
        tanpaUndefined(b),
        (k, sebelum, baru) =>
          cekKeRepo(
            cekProduk({
              nama: baru.nama,
              // Aturan kategori hanya saat ganti kategori atau mengaktifkan: menonaktifkan/mengedit
              // produk yang kategorinya kemudian nonaktif/terlarang tetap boleh.
              periksaKategori:
                baru.kategoriId !== sebelum.kategoriId || (baru.aktif && !sebelum.aktif),
              kategori: k && {
                id: k.id,
                kode: k.kode,
                aktif: k.aktif,
                induk: k.induk && { kode: k.induk.kode, aktif: k.induk.aktif },
              },
              sebelum: {
                nama: sebelum.nama,
                tinjauanKategori: sebelum.tinjauanKategori as TinjauanKategoriProduk,
              },
            }),
          ),
        konteks(req, P, a),
      );
      return reply.code(204).send();
    },
  );

  r.post(
    "/produk/:id/sku",
    { config: { izinAdmin: P }, schema: { params: z.object({ id: uuid }), body: skemaSkuBaru } },
    async (req, reply) => {
      const { alasan: a, aktif, ...b } = req.body;
      // Mode Gudang: SKU wajib berasal dari Gudang + pemetaan_sku_sumber (UI pemetaan menyusul).
      if (opsi.sumberInventori !== "local") return reply.code(409).send(GALAT.SKU_GUDANG);
      const id = await wajib(katalog).buatSku(
        req.params.id,
        {
          kodeSku: b.kodeSku,
          barcode: b.barcode ?? null,
          namaVarian: b.namaVarian ?? null,
          satuanDasar: b.satuanDasar,
          aktifDiSumber: aktif,
        },
        konteks(req, P, a),
      );
      return reply.code(201).send({ id });
    },
  );

  r.patch(
    "/sku/:id",
    { config: { izinAdmin: P }, schema: { params: z.object({ id: uuid }), body: skemaSkuUbah } },
    async (req, reply) => {
      const { alasan: a, aktif, ...b } = req.body;
      if (aktif !== undefined && opsi.sumberInventori !== "local") {
        return reply.code(409).send(GALAT.HANYA_LOKAL);
      }
      await wajib(katalog).ubahSku(
        req.params.id,
        tanpaUndefined({ ...b, aktifDiSumber: aktif }),
        konteks(req, P, a),
      );
      return reply.code(204).send();
    },
  );

  r.post(
    "/sku/:id/satuan",
    {
      config: { izinAdmin: P },
      schema: { params: z.object({ id: uuid }), body: skemaSatuanBaru },
    },
    async (req, reply) => {
      const isi = tentukanIsiSatuan(req.body.jenis, req.body.isiSatuanDasar);
      if (!isi.ok) return reply.code(422).send({ kode: "DITOLAK", pesan: isi.pesan });
      const id = await wajib(katalog).buatSatuan(
        req.params.id,
        { jenis: req.body.jenis, isiSatuanDasar: isi.isi, beratGram: req.body.beratGram },
        konteks(req, P, req.body.alasan),
      );
      return reply.code(201).send({ id });
    },
  );

  r.patch(
    "/satuan/:id",
    {
      config: { izinAdmin: P },
      schema: { params: z.object({ id: uuid }), body: skemaSatuanUbah },
    },
    async (req, reply) => {
      const b = req.body;
      await wajib(katalog).ubahSatuan(
        req.params.id,
        (lama) => {
          const jenis = JENIS_SATUAN_JUAL_ADMIN.find((j) => j === lama.jenis);
          if (!jenis) return { ok: false, alasan: "Jenis satuan jual tidak dikenal." };
          const isi = tentukanIsiSatuan(jenis, b.isiSatuanDasar ?? lama.isiSatuanDasar);
          if (!isi.ok) return { ok: false, alasan: isi.pesan };
          return { ok: true, isiSatuanDasar: isi.isi, beratGram: b.beratGram ?? lama.beratGram };
        },
        konteks(req, P, b.alasan),
      );
      return reply.code(204).send();
    },
  );

  // ---------- Stok ----------

  const S = IZIN.STOK_UBAH;

  // T-078b kelas GUDANG: admin TERBATAS hanya melihat gudang cakupannya (+ aktif, jumlah zona aktif).
  r.get("/gudang", { config: { izinAdmin: S, cakupanGudang: "GUDANG" } }, async (req) => ({
    gudang: await wajib(katalog).daftarGudang(alatCakupan.saringan(req)),
  }));

  // T-079 kelas GUDANG (spec T-077 §6.3): gudang di luar cakupan → 404 IDENTIK dengan gudang yang tidak ada
  // (status + body), diputuskan SEBELUM repo dipanggil (tanpa efek, tanpa log).
  r.get(
    "/stok",
    {
      config: { izinAdmin: S, cakupanGudang: "GUDANG" },
      schema: { querystring: z.object({ gudangId: uuid, cari: cariQuery, ...halamanQuery }) },
    },
    async (req, reply) => {
      if (!alatCakupan.boleh(req, req.query.gudangId)) {
        return reply.code(404).send(GALAT.GUDANG_TIDAK_ADA);
      }
      const h = await wajib(katalog).daftarStok({ ...req.query, sumber: opsi.sumberInventori });
      if (!h) return reply.code(404).send(GALAT.GUDANG_TIDAK_ADA);
      return {
        sumber: opsi.sumberInventori,
        dapatDiubah: opsi.sumberInventori === "local",
        // Carry-over review T-079: UI impor stok hanya untuk pemegang `stok.impor` (rute impor tetap menegakkan).
        dapatImpor:
          opsi.sumberInventori === "local" &&
          punyaIzin(new Set(sesiDari(req).izin), IZIN.STOK_IMPOR),
        gudang: { kode: h.gudang.kode, nama: h.gudang.nama, aktif: h.gudang.aktif },
        stok: h.isi,
        total: h.total,
        halaman: req.query.halaman,
      };
    },
  );

  r.put(
    "/stok",
    { config: { izinAdmin: S, cakupanGudang: "GUDANG" }, schema: { body: skemaStok } },
    async (req, reply) => {
      if (opsi.sumberInventori !== "local") return reply.code(409).send(GALAT.STOK_HANYA_BACA);
      const b = req.body;
      // Body identik dengan galat repo untuk SKU/gudang yang tidak ada (GalatRepoAdmin TIDAK_ADA).
      if (!alatCakupan.boleh(req, b.gudangId)) return reply.code(404).send(GALAT.STOK_TIDAK_ADA);
      try {
        await wajib(katalog).aturStok(
          b.skuId,
          b.gudangId,
          b.tersedia,
          b.tersediaSebelum,
          konteks(req, S, b.alasan),
          { konfirmasiDiBawahTerikat: b.konfirmasiDiBawahTerikat === true },
        );
      } catch (err) {
        if (err instanceof GalatStokDiBawahTerikat) {
          return reply.code(409).send({ ...GALAT.DI_BAWAH_TERIKAT, terikat: err.terikat });
        }
        throw err;
      }
      return reply.code(204).send();
    },
  );

  // ---------- Impor CSV stok per gudang (T-079, S-16) ----------

  daftarRuteImporStokAdmin(r, {
    repo: opsi.imporStok ?? null,
    sumber: opsi.sumberInventori,
    konteks,
    adminId: (req) => sesiDari(req).adminId,
    saringanGudang: (req) => alatCakupan.saringan(req),
    verifikasiTotp: (req, kode) => {
      const a = wajib(auth);
      return a.verifikasiTotpTindakan(sesiDari(req).adminId, kode, a.ipHmac(req.ip));
    },
    setelahTerapkan: opsi.setelahSimpanHarga ?? undefined,
    batasPerMenit: opsi.batasImporPerMenit,
  });

  // ---------- Harga & margin (T-037) ----------

  daftarRuteHargaAdmin(r, {
    repo: opsi.harga ?? null,
    sumber: opsi.sumberInventori,
    konfigurasiHarga: opsi.konfigurasiHarga ?? KONFIGURASI_HARGA_BAWAAN,
    promo: opsi.promoHarga ?? null,
    konteks,
    verifikasiTotp: (req, kode) => {
      const a = wajib(auth);
      return a.verifikasiTotpTindakan(sesiDari(req).adminId, kode, a.ipHmac(req.ip));
    },
    setelahSimpan: opsi.setelahSimpanHarga ?? undefined,
  });

  // ---------- Impor CSV produk (T-038) ----------

  daftarRuteImporAdmin(r, {
    repo: opsi.imporProduk ?? null,
    sumber: opsi.sumberInventori,
    konfigurasiHarga: opsi.konfigurasiHarga ?? KONFIGURASI_HARGA_BAWAAN,
    promo: opsi.promoHarga ?? null,
    konteks,
    izinSesi: (req) => new Set(sesiDari(req).izin),
    adminId: (req) => sesiDari(req).adminId,
    verifikasiTotp: (req, kode) => {
      const a = wajib(auth);
      return a.verifikasiTotpTindakan(sesiDari(req).adminId, kode, a.ipHmac(req.ip));
    },
    setelahTerapkan: opsi.setelahSimpanHarga ?? undefined,
    batasPerMenit: opsi.batasImporPerMenit,
  });

  // ---------- Ongkir: armada & tarif (T-031) ----------

  daftarRuteOngkirAdmin(r, {
    ongkir: opsi.ongkir ?? null,
    konteks,
    verifikasiTotp: (req, kode) => {
      const a = wajib(auth);
      return a.verifikasiTotpTindakan(sesiDari(req).adminId, kode, a.ipHmac(req.ip));
    },
  });

  // ---------- Diskon & gratis ongkir (T-032) ----------

  daftarRutePromoAdmin(r, {
    promo: opsi.promo ?? null,
    dampak: opsi.dampakPromo ?? null,
    konteks,
    verifikasiTotp: (req, kode) => {
      const a = wajib(auth);
      return a.verifikasiTotpTindakan(sesiDari(req).adminId, kode, a.ipHmac(req.ip));
    },
  });

  // ---------- Grup & pesanan (T-039) ----------

  daftarRuteGrupAdmin(r, {
    repo: opsi.grup ?? null,
    aksi: opsi.aksiGrup ?? null,
    konteks,
    verifikasiTotp: (req, kode) => {
      const a = wajib(auth);
      return a.verifikasiTotpTindakan(sesiDari(req).adminId, kode, a.ipHmac(req.ip));
    },
    izinSesi: (req) => new Set(sesiDari(req).izin),
  });

  // ---------- Picking & daftar antar (T-040) ----------

  daftarRutePengirimanAdmin(r, {
    repo: opsi.pengiriman ?? null,
    konteks,
    izinSesi: (req) => new Set(sesiDari(req).izin),
    saringanGudang: (req) => alatCakupan.saringan(req),
    verifikasiTotp: (req, kode) => {
      const a = wajib(auth);
      return a.verifikasiTotpTindakan(sesiDari(req).adminId, kode, a.ipHmac(req.ip));
    },
    adminId: (req) => sesiDari(req).adminId,
    kodeAmbilAktif: opsi.kodeAmbilAktif ?? false,
    ...(opsi.batasSerahKodePerMenit !== undefined
      ? { batasSerahKodePerMenit: opsi.batasSerahKodePerMenit }
      : {}),
  });

  // ---------- Laporan harian (T-041) ----------

  daftarRuteLaporanAdmin(r, {
    repo: opsi.laporan ?? null,
    konteks,
    izinSesi: (req) => new Set(sesiDari(req).izin),
    verifikasiTotp: (req, kode) => {
      const a = wajib(auth);
      return a.verifikasiTotpTindakan(sesiDari(req).adminId, kode, a.ipHmac(req.ip));
    },
  });

  // ---------- COD (T-034) ----------

  daftarRuteCodAdmin(r, {
    repo: opsi.cod ?? null,
    konteks,
    izinSesi: (req) => new Set(sesiDari(req).izin),
    verifikasiTotp: (req, kode) => {
      const a = wajib(auth);
      return a.verifikasiTotpTindakan(sesiDari(req).adminId, kode, a.ipHmac(req.ip));
    },
  });

  // ---------- Pesanan COD (T-051) ----------

  daftarRuteCodPesananAdmin(r, {
    repo: opsi.codPesanan ?? null,
    pascaKirim: opsi.pascaKirim ?? null,
    konteks,
    izinSesi: (req) => new Set(sesiDari(req).izin),
    adminSesi: (req) => sesiDari(req).adminId,
    verifikasiTotp: (req, kode) => {
      const a = wajib(auth);
      return a.verifikasiTotpTindakan(sesiDari(req).adminId, kode, a.ipHmac(req.ip));
    },
  });

  // ---------- Operasi pembayaran (T-065) ----------

  daftarRuteOperasiPembayaranAdmin(r, {
    repo: opsi.operasiPembayaran ?? null,
    konteks,
    izinSesi: (req) => new Set(sesiDari(req).izin),
    adminSesi: (req) => sesiDari(req).adminId,
    verifikasiTotp: (req, kode) => {
      const a = wajib(auth);
      return a.verifikasiTotpTindakan(sesiDari(req).adminId, kode, a.ipHmac(req.ip));
    },
  });

  // ---------- Log perubahan ----------
  // Semua admin bersesi penuh boleh membaca (izin baca khusus menunggu keputusan, lihat laporan).

  r.get(
    "/log",
    {
      schema: {
        querystring: z.object({
          entitasJenis: z
            .enum([
              "produk",
              "sku",
              "satuan_jual",
              "stok_lokasi",
              "armada",
              "tarif_armada",
              "aturan_diskon",
              "aturan_gratis_ongkir",
              "konfigurasi",
              "harga_produk",
              "impor_produk",
              "status_cod",
              "ambang_kpi_cod",
              "konfirmasi_tunai_cod",
              "invoice",
              "pengajuan_tinjauan",
            ])
            .optional(),
          entitasId: z.string().max(80).optional(),
          sebelumId: z.coerce.number().int().positive().optional(),
          batas: z.coerce.number().int().min(1).max(100).default(50),
        }),
      },
    },
    async (req) => {
      // T-037: log harga memuat modal & margin → hanya untuk pemegang harga.ubah.
      const bolehHarga = punyaIzin(new Set(sesiDari(req).izin), IZIN.HARGA_UBAH);
      const log = await wajib(katalog).daftarLog({
        ...req.query,
        kecualiJenis: bolehHarga ? [] : ["harga_produk"],
      });
      const terakhir = log.at(-1);
      return {
        log,
        berikutnya: log.length === req.query.batas && terakhir ? terakhir.id : null,
      };
    },
  );

  opsi.ruteUji?.(r, alatCakupan);

  selesai();
};
