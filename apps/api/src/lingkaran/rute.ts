// Rute Lingkaran Belanja pembeli (T-075a; docs/spec/T-074-lingkaran-belanja.md v0.3 §7):
//   GET   /api/lingkaran                     { dimiliki[], anggota[], ditolak[] } milik akun sesi
//   GET   /api/lingkaran/tawaran             { tawaran[] } (dihitung dari grup tertaut yang berhasil, §5.2)
//   GET   /api/lingkaran/:id                 pemilik/anggota: tampilan penuh; calon (tawaran/DITOLAK): tampilan calon
//   POST  /api/grup/:kode/lingkaran          { nama? } simpan grup berhasil sebagai lingkaran (host, WF-1)
//   PATCH /api/lingkaran/:id                 { nama: string | null } ganti nama (pemilik)
//   POST  /api/lingkaran/:id/persetujuan     { setuju, sumber } "Ya" / "Tidak" (WF-2)
//   POST  /api/lingkaran/:id/keluar          {} anggota keluar / pemilik keluar (WF-4)
//   POST  /api/lingkaran/:id/belanja-lagi    { tujuan, slotKirimId? } "Belanja Bareng lagi" (WF-3, T-075b) →
//                                            201 BARU / 200 SUDAH_ADA { hasil, grup: KonteksBelanja, pathLink, undangan }
//   GET   /api/undangan                      { undangan[] } milik akun sesi (WF-5, T-075b)
//   POST  /api/undangan/:id/tolak            {} tolak undangan (idempoten; WF-5, T-075b)
//
// KEAMANAN: hook autentikasi pembeli T-016 (sesi + CSRF pada mutasi; dihapus 403). Akun DIBEKUKAN: GET & `keluar`
// saja (H-B03, hak penarikan persetujuan). Mutasi wajib JSON + Origin/Sec-Fetch-Site sah (`asal-mutasi.ts`).
// `akunId` HANYA dari sesi; body ketat (field lain → 400). IDOR (M10, CWE-639): satu predikat akses di repo;
// gagal → 404 dengan objek galat yang SAMA dengan id yang tidak ada/format salah. Flag `fitur.lingkaran` mati →
// 404 `FITUR_NONAKTIF` di semua rute. Batas laju = ember GR-03 rute grup (dipakai bersama, §7.3).
// LOG (LB-I-41): baris log memuat `lingkaranId` ATAU `akunId`, tidak pernah keduanya; tanpa nama lingkaran.
import {
  GalatGrup,
  GalatLingkaran,
  normalisasiKodeGrup,
  SUMBER_PERSETUJUAN_LINGKARAN,
  type BatasLingkaran,
  type KodeGalatLingkaran,
  type RepoLingkaran,
  type RingkasanLingkaran,
} from "@nekat/domain";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  type FastifyPluginCallbackZod,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { GalatKatalogGrup, type LayananGrup } from "../grup/layanan.js";
import {
  buatPembatasGrup,
  keKonteks,
  keSlot,
  keTujuan,
  pathLink,
  skemaKonteks,
  skemaSlot,
  skemaTujuan,
  STATUS_GALAT_GRUP,
  type PembatasGrup,
} from "../grup/rute.js";
import { periksaAsalMutasi } from "../pembeli/asal-mutasi.js";
import {
  hookAutentikasi,
  tolakSemuaSampaiT016,
  type AutentikasiPembeli,
} from "../pembeli/autentikasi.js";

export interface OpsiRuteLingkaran {
  /** null = DB belum dikonfigurasi (503 setelah lolos autentikasi). */
  readonly repo: RepoLingkaran | null;
  /** Batas env `LINGKARAN_MAKS_*` (F2-33). null = tidak dibaca → semua bagian yang butuh batas 503. */
  readonly batas: BatasLingkaran | null;
  readonly autentikasi?: AutentikasiPembeli;
  /** Daftar Origin sah untuk mutasi (sama dengan login pembeli); kosong = Origin harus sama dengan Host. */
  readonly originDiizinkan: readonly string[];
  /** Ember GR-03 bersama rute grup (diisi `buatApp`). */
  readonly pembatas?: PembatasGrup;
  /** Jam (satu nilai per permintaan). Bawaan `new Date()`. */
  readonly sekarang?: () => Date;
  /**
   * T-075b: layanan grup (dengan repo lingkaran terpasang) untuk "Belanja Bareng lagi"; jalur buat grup yang SAMA
   * dengan `POST /api/grup`. Kosong → rute belanja-lagi 503.
   */
  readonly layananGrup?: LayananGrup | null;
}

const BATAS_KOSONG: BatasLingkaran = {
  maksAnggota: null,
  maksPerAkun: null,
  maksUlangPerSlot: null,
};

export const GALAT_BELUM_MASUK_LINGKARAN = {
  kode: "BELUM_MASUK",
  pesan: "Silakan masuk dulu untuk membuka Lingkaran Belanja.",
} as const;

export const GALAT_LINGKARAN = {
  INPUT_TIDAK_VALID: { kode: "INPUT_TIDAK_VALID", pesan: "Permintaan tidak valid." },
  BELUM_SIAP: {
    kode: "LINGKARAN_BELUM_SIAP",
    pesan: "Lingkaran Belanja belum tersedia. Coba lagi nanti.",
  },
  FITUR_NONAKTIF: { kode: "FITUR_NONAKTIF", pesan: "Fitur ini belum tersedia." },
  TIDAK_DITEMUKAN: { kode: "LINGKARAN_TIDAK_DITEMUKAN", pesan: "Lingkaran tidak ditemukan." },
  GRUP_TIDAK_DITEMUKAN: { kode: "GRUP_TIDAK_DITEMUKAN", pesan: "Link grup tidak ditemukan." },
  SIBUK: { kode: "LINGKARAN_SIBUK", pesan: "Sedang ramai, coba lagi." },
  TERLALU_SERING: {
    kode: "TERLALU_SERING",
    pesan: "Terlalu banyak permintaan. Coba lagi sebentar lagi.",
  },
  JENIS_KONTEN: { kode: "JENIS_KONTEN", pesan: "Kirim data sebagai JSON." },
  ORIGIN: { kode: "ORIGIN_DITOLAK", pesan: "Permintaan dari situs lain ditolak." },
  UNDANGAN_TIDAK_DITEMUKAN: {
    kode: "UNDANGAN_TIDAK_DITEMUKAN",
    pesan: "Undangan tidak ditemukan.",
  },
  KATALOG: {
    kode: "KATALOG_TIDAK_TERSEDIA",
    pesan: "Harga & stok sedang dicek. Coba lagi sebentar lagi.",
  },
  INTERNAL: { kode: "INTERNAL", pesan: "Terjadi kesalahan. Coba lagi nanti." },
} as const;

/** Pemetaan galat domain → HTTP (§7.1; LB-U-11). */
export const STATUS_GALAT_LINGKARAN: Record<KodeGalatLingkaran, 403 | 404 | 409 | 422 | 503> = {
  FITUR_NONAKTIF: 404,
  LINGKARAN_TIDAK_DITEMUKAN: 404,
  GRUP_TIDAK_DITEMUKAN: 404,
  LINGKARAN_BELUM_SIAP: 503,
  LINGKARAN_SIBUK: 503,
  BUKAN_HOST: 403,
  BUKAN_PEMILIK: 403,
  AKUN_DIBEKUKAN: 403,
  BELUM_SETUJU_SK: 403,
  GRUP_BELUM_BERHASIL: 409,
  GRUP_SUDAH_TERTAUT: 409,
  BATAS_LINGKARAN_AKUN: 409,
  PERLU_SETUJU_KEBIJAKAN_BARU: 409,
  LINGKARAN_PENUH: 409,
  PEMILIK_TIDAK_BISA_GABUNG: 409,
  NAMA_TIDAK_VALID: 422,
  LINGKARAN_KOSONG: 409,
  LINGKARAN_BEDA_ZONA: 409,
  TIDAK_ADA_SLOT: 409,
  BATAS_ULANG_SLOT: 409,
  UNDANGAN_TIDAK_DITEMUKAN: 404,
  UNDANGAN_SUDAH_DITERIMA: 409,
};

/** SQLSTATE batas tunggu kunci / pernyataan / deadlock (jaring pengaman) → 503 + Retry-After. */
export const KODE_PG_SIBUK: ReadonlySet<string> = new Set(["55P03", "57014", "40P01"]);

/** SQLSTATE dari galat pg (bisa terbungkus `cause` oleh drizzle). */
export function kodePg(err: unknown): string | null {
  let e: unknown = err;
  for (let i = 0; i < 4 && typeof e === "object" && e !== null; i++) {
    const kode = (e as { code?: unknown }).code;
    if (typeof kode === "string" && /^[0-9A-Z]{5}$/.test(kode)) return kode;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/** Badan respons galat: 404 tidak-ada/tidak-berhak memakai OBJEK YANG SAMA (§7.2). */
export function badanGalatLingkaran(g: GalatLingkaran): { kode: string; pesan: string } {
  if (g.kode === "LINGKARAN_TIDAK_DITEMUKAN") return GALAT_LINGKARAN.TIDAK_DITEMUKAN;
  if (g.kode === "GRUP_TIDAK_DITEMUKAN") return GALAT_LINGKARAN.GRUP_TIDAK_DITEMUKAN;
  if (g.kode === "UNDANGAN_TIDAK_DITEMUKAN") return GALAT_LINGKARAN.UNDANGAN_TIDAK_DITEMUKAN;
  return { kode: g.kode, pesan: g.message };
}

// ---- Skema masukan (ketat) ----

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Id lingkaran: format diperiksa handler (format salah = 404 yang sama dengan id tak ada). */
const skemaParamId = z.object({ id: z.string().max(64) });
const skemaParamKode = z.object({ kode: z.string().max(16) });
/** Panjang teknis saja; aturan nama (1–40, URL, deret angka) di domain → 422 `NAMA_TIDAK_VALID`. */
const teksNama = z.string().max(400);
const skemaBodySimpan = z.strictObject({ nama: teksNama.nullable().optional() });
const skemaBodyUbah = z.strictObject({ nama: teksNama.nullable() });
const skemaBodyPersetujuan = z.strictObject({
  setuju: z.boolean(),
  sumber: z.enum(SUMBER_PERSETUJUAN_LINGKARAN),
});
const skemaBodyKosong = z.strictObject({});
/** T-075b: tujuan milik pemilik (skema SAMA dengan `POST /api/grup`); tanpa `slotKirimId` = slot terdekat. */
const skemaBodyBelanjaLagi = z.strictObject({
  tujuan: skemaTujuan,
  slotKirimId: z.uuid().optional(),
});
const skemaQueryKosong = z.strictObject({});

// ---- Skema respons (field lain dibuang serializer; tanpa id akun, HP, alamat, keranjang) ----

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });
const skemaRingkas = z.object({
  id: z.string(),
  nama: z.string(),
  samaranPemilik: z.string(),
  jumlahAnggota: z.number().int().nonnegative(),
  peranSaya: z.enum(["PEMILIK", "ANGGOTA", "CALON"]),
});
const skemaDaftar = z.object({
  dimiliki: z.array(skemaRingkas),
  anggota: z.array(skemaRingkas),
  ditolak: z.array(skemaRingkas),
});
const skemaTawaran = z.object({
  tawaran: z.array(
    z.object({
      lingkaranId: z.string(),
      nama: z.string(),
      samaranPemilik: z.string(),
      jumlahAnggota: z.number().int().nonnegative(),
    }),
  ),
});
const skemaDetailPenuh = z.object({
  id: z.string(),
  nama: z.string(),
  peranSaya: z.enum(["PEMILIK", "ANGGOTA"]),
  pemilik: z.object({ samaran: z.string() }),
  anggota: z.array(z.object({ samaran: z.string() })),
  jumlahAnggota: z.number().int().nonnegative(),
  bisaBelanjaLagi: z.boolean(),
  alasanTidakBisa: z.string().optional(),
});
const skemaDetailCalon = z.object({
  id: z.string(),
  nama: z.string(),
  peranSaya: z.literal("CALON"),
  pemilik: z.object({ samaran: z.string() }),
  jumlahAnggota: z.number().int().nonnegative(),
});
const skemaDetail = z.union([skemaDetailPenuh, skemaDetailCalon]);
const skemaSatuLingkaran = z.object({ lingkaran: skemaRingkas });
const skemaPersetujuan = z.object({
  statusSaya: z.enum(["SETUJU", "DITOLAK"]),
  jumlahAnggota: z.number().int().nonnegative(),
});
const skemaKeluar = z.object({
  keluar: z.literal(true),
  pemilikDipindah: z.boolean(),
  lingkaranDihapus: z.boolean(),
});

const skemaUndanganRingkas = z.object({
  /** Samaran HANYA untuk yang diundang; beda zona & belum bisa hanya jumlah (§5.3, bawaan sampai LB-13). */
  diundang: z.array(z.string()),
  bedaZona: z.number().int().nonnegative(),
  belumBisa: z.number().int().nonnegative(),
});
const skemaBelanjaLagi = z.object({
  hasil: z.enum(["BARU", "SUDAH_ADA"]),
  grup: skemaKonteks,
  pathLink: z.string(),
  undangan: skemaUndanganRingkas,
});
const skemaDaftarUndangan = z.object({
  undangan: z.array(
    z.object({
      id: z.string(),
      /** null = lingkaran sudah dihapus; undangan tetap bisa dipakai selama grup mengumpulkan. */
      lingkaran: z.object({ nama: z.string(), samaranPemilik: z.string() }).nullable(),
      grup: z.object({
        kode: z.string(),
        pathLink: z.string(),
        slot: skemaSlot,
        jamTutup: z.string(),
      }),
      keadaan: z.enum(["BARU", "DITERIMA", "KEDALUWARSA", "BENTROK_SLOT"]),
    }),
  ),
});
const skemaTolak = z.object({ ditolak: z.literal(true) });

const keRingkas = (r: RingkasanLingkaran) => ({
  id: r.id,
  nama: r.nama,
  samaranPemilik: r.samaranPemilik,
  jumlahAnggota: r.jumlahAnggota,
  peranSaya: r.peranSaya,
});

const RUTE_KELUAR = "/api/lingkaran/:id/keluar";
const RUTE_BELANJA_LAGI = "/api/lingkaran/:id/belanja-lagi";
const pakaiId = (url: string | undefined) =>
  url?.includes(":id") === true || url?.includes(":kode") === true;

export const ruteLingkaran: FastifyPluginCallbackZod<OpsiRuteLingkaran> = (r, opsi, selesai) => {
  const p = opsi.pembatas ?? buatPembatasGrup();
  const batas = opsi.batas ?? BATAS_KOSONG;
  const sekarang = opsi.sekarang ?? (() => new Date());

  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send(GALAT_LINGKARAN.INPUT_TIDAK_VALID);
    }
    if (err instanceof GalatLingkaran) {
      const status = STATUS_GALAT_LINGKARAN[err.kode];
      if (status === 503) void reply.header("retry-after", "5");
      return reply.code(status).send(badanGalatLingkaran(err));
    }
    // T-075b: galat T-022a dari inti `buatGrup(tx)` / tujuan / slot diteruskan apa adanya (kode & status sama
    // dengan `POST /api/grup`).
    if (err instanceof GalatGrup) {
      return reply.code(STATUS_GALAT_GRUP[err.kode]).send({ kode: err.kode, pesan: err.message });
    }
    if (err instanceof GalatKatalogGrup) {
      req.log.error({ galat: "GalatKatalogGrup" }, "lingkaran: snapshot katalog gagal");
      return reply.code(503).header("retry-after", "5").send(GALAT_LINGKARAN.KATALOG);
    }
    const pg = kodePg(err);
    if (pg !== null && KODE_PG_SIBUK.has(pg)) {
      req.log.warn({ kodePg: pg }, "lingkaran: batas waktu / deadlock database");
      return reply.code(503).header("retry-after", "2").send(GALAT_LINGKARAN.SIBUK);
    }
    const kodeStatus = (err as { statusCode?: unknown }).statusCode;
    if (typeof kodeStatus === "number" && kodeStatus >= 400 && kodeStatus < 500) {
      return reply.code(400).send(GALAT_LINGKARAN.INPUT_TIDAK_VALID);
    }
    // Pesan galat DB bisa memuat parameter query; catat nama saja.
    req.log.error(
      { galat: err instanceof Error ? err.name : "unknown" },
      "lingkaran: galat tak terduga",
    );
    return reply.code(500).send(GALAT_LINGKARAN.INTERNAL);
  });

  // H-B03 / C16-01: akun DIBEKUKAN boleh membaca dan keluar; mutasi lain 403 AKUN_DIBEKUKAN.
  r.addHook(
    "onRequest",
    hookAutentikasi(opsi.autentikasi ?? tolakSemuaSampaiT016, GALAT_BELUM_MASUK_LINGKARAN, {
      bekuBolehBaca: true,
      bekuBolehMutasi: (req) => req.method === "POST" && req.routeOptions.url === RUTE_KELUAR,
    }),
  );
  // Mutasi: JSON + Origin/Sec-Fetch-Site (setelah sesi: tanpa sesi tetap 401).
  r.addHook("onRequest", async (req, reply) => {
    if (reply.sent || req.method === "GET" || req.method === "HEAD") return;
    const asal = periksaAsalMutasi(req, opsi.originDiizinkan);
    if (asal === "JENIS_KONTEN") {
      await reply.code(415).header("cache-control", "no-store").send(GALAT_LINGKARAN.JENIS_KONTEN);
    } else if (asal === "ORIGIN") {
      await reply.code(403).header("cache-control", "no-store").send(GALAT_LINGKARAN.ORIGIN);
    }
  });
  r.addHook("onSend", async (_req, reply: FastifyReply) => {
    void reply.header("cache-control", "no-store");
  });

  const tolak = (reply: FastifyReply, detik: number) =>
    reply.code(429).header("retry-after", String(detik)).send(GALAT_LINGKARAN.TERLALU_SERING);

  // Batas laju umum lalu flag (sebelum validasi body: body tidak valid tetap terhitung). Enumerasi `:id`/`:kode`:
  // jatah direservasi di sini dan dikembalikan di onResponse bila hasilnya bukan 404 (ember grup yang sama).
  const reservasi = new WeakMap<object, { ka: string; ki: string; ta: number; ti: number }>();
  r.addHook("preValidation", async (req, reply) => {
    const akunId = req.akunSesi?.akunId;
    if (!akunId) return;
    if (!opsi.repo) return reply.code(503).send(GALAT_LINGKARAN.BELUM_SIAP);
    const ka = `a:${akunId}`;
    const ki = `i:${req.ip}`;
    if (!p.umum.ambil(ka)) return tolak(reply, p.umum.sisaDetik(ka));
    if (!p.umumIp.ambil(ki)) return tolak(reply, p.umumIp.sisaDetik(ki));
    // O5 (putaran 1): flag dibaca SETELAH batas laju umum (permintaan berlebih tidak menyentuh DB) dan SEBELUM
    // reservasi enumerasi (404 FITUR_NONAKTIF tidak menghabiskan jatah enumerasi).
    if (!(await opsi.repo.fiturAktif()))
      return reply.code(404).send(GALAT_LINGKARAN.FITUR_NONAKTIF);
    if (pakaiId(req.routeOptions.url)) {
      const ta = p.enumAkun.ambilJatah(ka);
      if (ta === null) return tolak(reply, p.enumAkun.sisaDetik(ka));
      const ti = p.enumIp.ambilJatah(ki);
      if (ti === null) {
        p.enumAkun.kembalikan(ka, ta);
        return tolak(reply, p.enumIp.sisaDetik(ki));
      }
      reservasi.set(req, { ka, ki, ta, ti });
    }
    // T-075b (§7.3): ember buat grup GR-03 DIPAKAI BERSAMA `POST /api/grup`.
    if (req.method === "POST" && req.routeOptions.url === RUTE_BELANJA_LAGI && !p.buat.ambil(ka)) {
      return tolak(reply, p.buat.sisaDetik(ka));
    }
  });
  r.addHook("onResponse", async (req, reply) => {
    const rv = reservasi.get(req);
    if (rv && reply.statusCode !== 404) {
      p.enumAkun.kembalikan(rv.ka, rv.ta);
      p.enumIp.kembalikan(rv.ki, rv.ti);
    }
  });

  const respons = <T extends z.ZodType>(ok: T, kodeOk: 200 | 201 = 200) => ({
    [kodeOk]: ok,
    ...(kodeOk === 201 ? { 200: ok } : {}),
    400: skemaGalat,
    401: skemaGalat,
    403: skemaGalat,
    404: skemaGalat,
    409: skemaGalat,
    415: skemaGalat,
    422: skemaGalat,
    429: skemaGalat,
    503: skemaGalat,
  });

  /** Id dari path; format salah = tidak ada (404 identik). */
  function idDari(
    mentah: string,
    kode: "LINGKARAN_TIDAK_DITEMUKAN" | "UNDANGAN_TIDAK_DITEMUKAN" = "LINGKARAN_TIDAK_DITEMUKAN",
  ): string {
    const id = mentah.toLowerCase();
    if (!POLA_UUID.test(id)) throw new GalatLingkaran(kode, "");
    return id;
  }

  const sesiDari = (req: FastifyRequest) => {
    const s = req.akunSesi;
    if (!s || !opsi.repo) throw new Error("hook autentikasi/flag tidak terpasang");
    return { akunId: s.akunId, repo: opsi.repo };
  };

  r.get(
    "/api/lingkaran",
    { schema: { querystring: skemaQueryKosong, response: respons(skemaDaftar) } },
    async (req) => {
      const { akunId, repo } = sesiDari(req);
      const d = await repo.daftar(akunId);
      return {
        dimiliki: d.dimiliki.map(keRingkas),
        anggota: d.anggota.map(keRingkas),
        ditolak: d.ditolak.map(keRingkas),
      };
    },
  );

  r.get(
    "/api/lingkaran/tawaran",
    { schema: { querystring: skemaQueryKosong, response: respons(skemaTawaran) } },
    async (req) => {
      const { akunId, repo } = sesiDari(req);
      const t = await repo.tawaran(akunId);
      return {
        tawaran: t.map((x) => ({
          lingkaranId: x.id,
          nama: x.nama,
          samaranPemilik: x.samaranPemilik,
          jumlahAnggota: x.jumlahAnggota,
        })),
      };
    },
  );

  r.get(
    "/api/lingkaran/:id",
    {
      schema: {
        params: skemaParamId,
        querystring: skemaQueryKosong,
        response: respons(skemaDetail),
      },
    },
    async (req, reply) => {
      const { akunId, repo } = sesiDari(req);
      const d = await repo.detail(akunId, idDari(req.params.id), batas);
      if (!d) return reply.code(404).send(GALAT_LINGKARAN.TIDAK_DITEMUKAN);
      if (d.jenis === "CALON") {
        return {
          id: d.id,
          nama: d.nama,
          peranSaya: "CALON" as const,
          pemilik: { samaran: d.samaranPemilik },
          jumlahAnggota: d.jumlahAnggota,
        };
      }
      return {
        id: d.id,
        nama: d.nama,
        peranSaya: d.peranSaya,
        pemilik: { samaran: d.samaranPemilik },
        anggota: d.anggota.map((samaran) => ({ samaran })),
        jumlahAnggota: d.jumlahAnggota,
        bisaBelanjaLagi: d.bisaBelanjaLagi,
        ...(d.alasanTidakBisa !== null ? { alasanTidakBisa: d.alasanTidakBisa } : {}),
      };
    },
  );

  r.post(
    "/api/grup/:kode/lingkaran",
    {
      schema: {
        params: skemaParamKode,
        body: skemaBodySimpan,
        response: respons(skemaSatuLingkaran, 201),
      },
    },
    async (req, reply) => {
      const { akunId, repo } = sesiDari(req);
      const kode = normalisasiKodeGrup(req.params.kode);
      if (kode === null) return reply.code(404).send(GALAT_LINGKARAN.GRUP_TIDAK_DITEMUKAN);
      const h = await repo.simpan({
        akunId,
        kodeGrup: kode,
        nama: req.body.nama ?? null,
        batas,
        sekarang: sekarang(),
      });
      req.log.info(
        { lingkaran: { hasil: h.hasil, lingkaranId: h.lingkaran.id } },
        "lingkaran: simpan",
      );
      return reply
        .code(h.hasil === "DIBUAT" ? 201 : 200)
        .send({ lingkaran: keRingkas(h.lingkaran) });
    },
  );

  r.patch(
    "/api/lingkaran/:id",
    {
      schema: { params: skemaParamId, body: skemaBodyUbah, response: respons(skemaSatuLingkaran) },
    },
    async (req) => {
      const { akunId, repo } = sesiDari(req);
      const l = await repo.ubahNama({
        akunId,
        lingkaranId: idDari(req.params.id),
        nama: req.body.nama,
      });
      req.log.info(
        { lingkaran: { hasil: "NAMA_DIUBAH", lingkaranId: l.id } },
        "lingkaran: ubah nama",
      );
      return { lingkaran: keRingkas(l) };
    },
  );

  r.post(
    "/api/lingkaran/:id/persetujuan",
    {
      schema: {
        params: skemaParamId,
        body: skemaBodyPersetujuan,
        response: respons(skemaPersetujuan),
      },
    },
    async (req) => {
      const { akunId, repo } = sesiDari(req);
      const lingkaranId = idDari(req.params.id);
      const h = await repo.persetujuan({
        akunId,
        lingkaranId,
        setuju: req.body.setuju,
        sumber: req.body.sumber,
        batas,
        sekarang: sekarang(),
      });
      req.log.info({ lingkaran: { hasil: h.hasil, lingkaranId } }, "lingkaran: persetujuan");
      return { statusSaya: h.statusSaya, jumlahAnggota: h.jumlahAnggota };
    },
  );

  r.post(
    "/api/lingkaran/:id/keluar",
    { schema: { params: skemaParamId, body: skemaBodyKosong, response: respons(skemaKeluar) } },
    async (req) => {
      const { akunId, repo } = sesiDari(req);
      const lingkaranId = idDari(req.params.id);
      const h = await repo.keluar({ akunId, lingkaranId, sekarang: sekarang() });
      const hasil = h.lingkaranDihapus
        ? "DIHAPUS"
        : h.pemilikDipindah
          ? "PEMILIK_PINDAH"
          : "KELUAR";
      req.log.info({ lingkaran: { hasil, lingkaranId } }, "lingkaran: keluar");
      return {
        keluar: true as const,
        pemilikDipindah: h.pemilikDipindah,
        lingkaranDihapus: h.lingkaranDihapus,
      };
    },
  );

  r.post(
    RUTE_BELANJA_LAGI,
    {
      schema: {
        params: skemaParamId,
        body: skemaBodyBelanjaLagi,
        response: respons(skemaBelanjaLagi, 201),
      },
    },
    async (req, reply) => {
      const { akunId } = sesiDari(req);
      const lingkaranId = idDari(req.params.id);
      const layanan = opsi.layananGrup;
      if (!layanan?.bisaBelanjaLagi) return reply.code(503).send(GALAT_LINGKARAN.BELUM_SIAP);
      const h = await layanan.belanjaLagi({
        akunId,
        lingkaranId,
        tujuan: keTujuan(req.body.tujuan),
        slotKirimId: req.body.slotKirimId?.toLowerCase() ?? null,
        batas,
      });
      const grupId = h.konteks.keadaan.grup.id;
      // LB-I-41: `lingkaranId` tanpa `akunId`; hitungan saja (tanpa samaran / nama lingkaran).
      req.log.info(
        {
          lingkaran: {
            hasil: h.hasil === "BARU" ? "BELANJA_LAGI" : "BELANJA_LAGI_SUDAH_ADA",
            lingkaranId,
            diundang: h.undangan.diundang.length,
            bedaZona: h.undangan.bedaZona,
            belumBisa: h.undangan.belumBisa,
          },
        },
        "lingkaran: belanja lagi",
      );
      // G1 (§8): di T-075 WA undangan SELALU "log saja" — tanpa outbox; log terstruktur tanpa id akun / HP.
      if (h.wa && !h.wa.keputusan.kirim && h.wa.jumlah > 0) {
        req.log.info(
          {
            lingkaran_wa_dilewati: {
              alasan: h.wa.keputusan.alasan,
              grupId,
              jumlah: h.wa.jumlah,
            },
          },
          "lingkaran_wa_dilewati",
        );
      }
      const konteks = keKonteks(h.konteks);
      return reply.code(h.hasil === "BARU" ? 201 : 200).send({
        hasil: h.hasil,
        grup: konteks,
        pathLink: konteks.grup.pathLink,
        undangan: {
          diundang: [...h.undangan.diundang],
          bedaZona: h.undangan.bedaZona,
          belumBisa: h.undangan.belumBisa,
        },
      });
    },
  );

  r.get(
    "/api/undangan",
    { schema: { querystring: skemaQueryKosong, response: respons(skemaDaftarUndangan) } },
    async (req) => {
      const { akunId, repo } = sesiDari(req);
      const daftar = await repo.daftarUndangan({ akunId, sekarang: sekarang() });
      return {
        undangan: daftar.map((u) => ({
          id: u.id,
          lingkaran: u.lingkaran
            ? { nama: u.lingkaran.nama, samaranPemilik: u.lingkaran.samaranPemilik }
            : null,
          grup: {
            kode: u.grup.kode,
            pathLink: pathLink(u.grup.kode),
            slot: keSlot(u.grup.slot),
            jamTutup: u.grup.jamTutup.toISOString(),
          },
          keadaan: u.keadaan,
        })),
      };
    },
  );

  r.post(
    "/api/undangan/:id/tolak",
    { schema: { params: skemaParamId, body: skemaBodyKosong, response: respons(skemaTolak) } },
    async (req) => {
      const { akunId, repo } = sesiDari(req);
      const h = await repo.tolakUndangan({
        akunId,
        undanganId: idDari(req.params.id, "UNDANGAN_TIDAK_DITEMUKAN"),
        sekarang: sekarang(),
      });
      req.log.info(
        { undangan: { hasil: h.berubah ? "DITOLAK" : "TANPA_PERUBAHAN" } },
        "undangan: tolak",
      );
      return { ditolak: true as const };
    },
  );

  selesai();
};
