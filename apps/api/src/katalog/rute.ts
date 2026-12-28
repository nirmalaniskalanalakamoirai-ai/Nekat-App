// Rute katalog pembeli (T-025). Publik (tanpa login), hanya baca.
//
// KEAMANAN: DTO dibentuk eksplisit dari `ProdukTampil` (domain sudah membuang modal, margin, isian
// sel, alasan admin) dan skema respons Zod membuang field lain. Error internal tidak diteruskan.
import {
  hargaBarisGrup,
  KODE_SATUAN,
  potongHalaman,
  saringProduk,
  type ProdukTampil,
  type PromoKartu,
  type SatuanTampil,
  type SnapshotKatalog,
} from "@nekat/domain";
import { STATUS_STOK_TAMPIL } from "@nekat/shared";
import type { FastifyBaseLogger, FastifyReply, FastifyRequest } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  type FastifyPluginCallbackZod,
} from "fastify-type-provider-zod";
import { z } from "zod";
import type { KonfigLokasi } from "../lokasi.js";
import type { LayananKatalog } from "./layanan.js";
import type { DataPromoKatalog, LayananPromoKatalog } from "./promo.js";

/** Batas paginasi. */
export const PER_HALAMAN_BAWAAN = 20;
export const PER_HALAMAN_MAKS = 50;
export const HALAMAN_MAKS = 1_000;
export const PANJANG_CARI_MIN = 2;
export const PANJANG_CARI_MAKS = 100;

const POLA_KODE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const POLA_UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
/** T-064 (DP-01): slug produk (CHECK `produk_slug_format`, maks. 100 = batas parameter rute Fastify). Huruf besar dinormalkan. */
const POLA_SLUG = /^[a-zA-Z0-9]+(-[a-zA-Z0-9]+)*$/;

const kode = z.string().max(64).regex(POLA_KODE);
/** Query string kosong (`?kategori=`) = tidak diisi. */
const kosongJadiUndefined = (v: unknown) => (v === "" ? undefined : v);
const opsional = <T extends z.ZodType>(s: T) => z.preprocess(kosongJadiUndefined, s.optional());

const skemaZonaQuery = { zona: opsional(kode) };

export const skemaQueryDaftar = z.object({
  ...skemaZonaQuery,
  kategori: opsional(kode),
  subkategori: opsional(kode),
  q: opsional(z.string().trim().min(PANJANG_CARI_MIN).max(PANJANG_CARI_MAKS)),
  halaman: opsional(z.coerce.number().int().min(1).max(HALAMAN_MAKS)).default(1),
  perHalaman: opsional(z.coerce.number().int().min(1).max(PER_HALAMAN_MAKS)).default(
    PER_HALAMAN_BAWAAN,
  ),
});

const skemaRingkasKategori = z.object({ kode: z.string(), nama: z.string() });

const skemaHarga = z.object({
  /** Harga Satuan (termasuk PPN). */
  hargaSatuan: z.number().int().nonnegative(),
  /** K-38: "Harga Belanja Bareng"; null = tidak berlaku untuk satuan ini. */
  hargaBelanjaBareng: z.number().int().nonnegative().nullable(),
  /**
   * T-064 (KP-01): harga yang berlaku untuk SESI ini (1 satuan). Konteks KATALOG (tamu / tanpa grup /
   * > 1 grup / syarat belum terpenuhi) = `hargaSatuan`. Konteks GRUP (tepat satu grup berjalan di gudang
   * zona ini dan syaratnya terpenuhi) = `hargaBarisGrup(…, 1, true)`, fungsi YANG SAMA dengan keranjang grup.
   * Kartu & detail memakai fungsi DTO yang sama → identik (PG-6).
   */
  hargaAktif: z.number().int().nonnegative(),
  /** P-17: harga satuan riil bila > hargaAktif (konteks GRUP); null di konteks KATALOG. */
  hargaCoret: z.number().int().nonnegative().nullable(),
  /** T-008 §1.3/§7: null = konteks KATALOG. */
  keteranganHarga: z.enum(["GRUP_BERLAKU", "GROSIR_TIDAK_TERSEDIA"]).nullable(),
});

const skemaSatuan = z.object({
  id: z.string(),
  kode: z.enum(KODE_SATUAN),
  label: z.string(),
  isi: z.number().int().positive(),
  harga: skemaHarga,
  /** K-20: false = tombol beli nonaktif, tidak bisa masuk keranjang/grup. */
  tersedia: z.boolean(),
  /** T-019: `HABIS` (stok 0) dibedakan dari `TIDAK_DIKETAHUI` (data stok basi / belum disinkron). */
  statusStok: z.enum(STATUS_STOK_TAMPIL),
  labelStok: z.string().nullable(),
});

const skemaPromo = z.object({
  label: z.string(),
  /** ISO 8601. */
  berlakuSampai: z.string(),
});

const skemaKartu = z.object({
  id: z.string(),
  /** T-064 (DP-01): slug URL `/p/:slug`; null = belum punya slug (pakai id). */
  slug: z.string().nullable(),
  nama: z.string(),
  gambarUrl: z.string().nullable(),
  kategori: skemaRingkasKategori,
  subkategori: skemaRingkasKategori.nullable(),
  /** Satuan yang hargaya tampil di kartu; harga identik dengan entri yang sama di detail (PG-6). */
  satuan: skemaSatuan,
  jumlahPilihanSatuan: z.number().int().positive(),
  tersedia: z.boolean(),
  statusStok: z.enum(STATUS_STOK_TAMPIL),
  labelStok: z.string().nullable(),
  /**
   * Promo terpisah dari harga (T-032, U-09 DEFAULT SEMENTARA): label saja + "s.d. tanggal", tanpa
   * nominal & tanpa harga setelah promo. null = tidak ada promo yang berlaku.
   */
  promo: skemaPromo.nullable(),
});

const skemaDetail = z.object({
  id: z.string(),
  slug: z.string().nullable(),
  nama: z.string(),
  deskripsi: z.string().nullable(),
  gambarUrl: z.string().nullable(),
  kategori: skemaRingkasKategori,
  subkategori: skemaRingkasKategori.nullable(),
  satuanUtamaId: z.string(),
  tersedia: z.boolean(),
  statusStok: z.enum(STATUS_STOK_TAMPIL),
  labelStok: z.string().nullable(),
  varian: z.array(
    z.object({
      skuId: z.string(),
      nama: z.string().nullable(),
      satuanDasar: z.string(),
      satuan: z.array(skemaSatuan),
    }),
  ),
  promo: skemaPromo.nullable(),
});

const skemaDaftar = z.object({
  produk: z.array(skemaKartu),
  halaman: z.number().int(),
  perHalaman: z.number().int(),
  total: z.number().int(),
  totalHalaman: z.number().int(),
});

const skemaKategori = z.object({
  kategori: z.array(
    z.object({
      kode: z.string(),
      nama: z.string(),
      jumlahProduk: z.number().int(),
      subkategori: z.array(
        z.object({ kode: z.string(), nama: z.string(), jumlahProduk: z.number().int() }),
      ),
    }),
  ),
});

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });

const GALAT = {
  BELUM_SIAP: { kode: "KATALOG_BELUM_SIAP", pesan: "Katalog belum siap. Coba lagi nanti." },
  TIDAK_TERSEDIA: {
    kode: "KATALOG_TIDAK_TERSEDIA",
    pesan: "Katalog sedang tidak bisa dimuat. Coba lagi sebentar lagi.",
  },
  ZONA_TIDAK_DIKENAL: { kode: "ZONA_TIDAK_DIKENAL", pesan: "Zona tidak dikenal." },
  PRODUK_TIDAK_ADA: { kode: "PRODUK_TIDAK_ADA", pesan: "Produk tidak ditemukan." },
  INPUT_TIDAK_VALID: {
    kode: "INPUT_TIDAK_VALID",
    pesan: "Permintaan tidak valid. Periksa kata kunci, kategori, atau halaman.",
  },
  INTERNAL: { kode: "GALAT_INTERNAL", pesan: "Terjadi kesalahan. Coba lagi." },
} as const;

/**
 * Konteks harga per sesi (T-064, KP-01). `grupBerlaku` = tepat satu grup berjalan milik sesi, di gudang
 * snapshot ini, syaratnya terpenuhi. Selain itu konteks KATALOG.
 */
export interface KonteksHargaKatalog {
  readonly grupBerlaku: boolean;
  /**
   * T-078a (K3, S-04): gudang PEMENUHAN grup tunggal sesi di zona yang diminta, bila berbeda dari gudang penerima
   * zona (zona sudah dipindah gudang setelah grup dibuat). Snapshot kartu & detail memakai gudang ini agar stok
   * dan harga sama dengan checkout grup. undefined = gudang penerima zona.
   */
  readonly gudangId?: string;
}

export const KONTEKS_KATALOG: KonteksHargaKatalog = { grupBerlaku: false };

/** Lokasi permintaan katalog: gudang penerima zona (DB) + kode zona (null = tanpa zona → PUSAT). */
export interface LokasiKatalog {
  readonly gudangId: string;
  readonly zonaKode: string | null;
}

/** Penentu konteks per permintaan (server.ts: sesi pembeli + grup saya). null = tamu (tanpa sesi). */
export type PenentuKonteksHarga = (
  req: FastifyRequest,
  lokasi: LokasiKatalog,
) => Promise<KonteksHargaKatalog | null>;

/**
 * Harga DTO satu satuan. SATU-SATUNYA pembentuk harga kartu & detail (PG-6). Konteks GRUP memakai
 * `hargaBarisGrup` (fungsi keranjang grup) untuk qty 1; gagal dihitung → konteks KATALOG (harga satuan,
 * tidak pernah di bawah modal).
 */
export function keHarga(
  s: SatuanTampil,
  snapshot: Pick<SnapshotKatalog, "satuanPerId"> | null,
  konteks: KonteksHargaKatalog,
): z.infer<typeof skemaHarga> {
  const dasar = {
    hargaSatuan: s.harga.hargaSatuan,
    hargaBelanjaBareng: s.harga.hargaBelanjaBareng,
  };
  if (konteks.grupBerlaku && snapshot) {
    const h = hargaBarisGrup(snapshot.satuanPerId.get(s.id), 1, true);
    if (h !== null) {
      return {
        ...dasar,
        hargaAktif: h.hargaAktif,
        hargaCoret: h.hargaCoret,
        keteranganHarga: h.keteranganHarga,
      };
    }
  }
  return { ...dasar, hargaAktif: s.harga.hargaSatuan, hargaCoret: null, keteranganHarga: null };
}

function keSatuan(
  s: SatuanTampil,
  snapshot: Pick<SnapshotKatalog, "satuanPerId"> | null,
  konteks: KonteksHargaKatalog,
) {
  return {
    id: s.id,
    kode: s.kode,
    label: s.label,
    isi: s.isi,
    harga: keHarga(s, snapshot, konteks),
    tersedia: s.stok.tersedia,
    statusStok: s.stok.status,
    labelStok: s.stok.label,
  };
}

/** DTO promo: HANYA label & tanggal akhir (tanpa id aturan, nilai, atau harga setelah promo). */
function kePromo(x: PromoKartu | null): z.infer<typeof skemaPromo> | null {
  return x === null ? null : { label: x.label, berlakuSampai: x.berlakuSampai.toISOString() };
}

/** Kartu produk (daftar & pencarian). */
export function keKartu(
  p: ProdukTampil,
  promo: PromoKartu | null = null,
  snapshot: Pick<SnapshotKatalog, "satuanPerId"> | null = null,
  konteks: KonteksHargaKatalog = KONTEKS_KATALOG,
): z.infer<typeof skemaKartu> {
  return {
    id: p.id,
    slug: p.slug,
    nama: p.nama,
    gambarUrl: p.gambarUrl,
    kategori: p.kategori,
    subkategori: p.subkategori,
    satuan: keSatuan(p.utama, snapshot, konteks),
    jumlahPilihanSatuan: p.varian.reduce((n, v) => n + v.satuan.length, 0),
    tersedia: p.stok.tersedia,
    statusStok: p.stok.status,
    labelStok: p.stok.label,
    promo: kePromo(promo),
  };
}

/** Halaman detail produk. */
export function keDetail(
  p: ProdukTampil,
  promo: PromoKartu | null = null,
  snapshot: Pick<SnapshotKatalog, "satuanPerId"> | null = null,
  konteks: KonteksHargaKatalog = KONTEKS_KATALOG,
): z.infer<typeof skemaDetail> {
  return {
    id: p.id,
    slug: p.slug,
    nama: p.nama,
    deskripsi: p.deskripsi,
    gambarUrl: p.gambarUrl,
    kategori: p.kategori,
    subkategori: p.subkategori,
    satuanUtamaId: p.utama.id,
    tersedia: p.stok.tersedia,
    statusStok: p.stok.status,
    labelStok: p.stok.label,
    varian: p.varian.map((v) => ({
      skuId: v.skuId,
      nama: v.nama,
      satuanDasar: v.satuanDasar,
      satuan: v.satuan.map((s) => keSatuan(s, snapshot, konteks)),
    })),
    promo: kePromo(promo),
  };
}

export interface OpsiRuteKatalog {
  readonly layanan: LayananKatalog | null;
  readonly lokasi: KonfigLokasi | null;
  /** T-032: promo kartu/detail. null/undefined = semua `promo: null`. */
  readonly promo?: LayananPromoKatalog | null;
  /** T-064 (KP-01): konteks harga per sesi. null/undefined = selalu konteks KATALOG (tanpa sesi). */
  readonly konteksHarga?: PenentuKonteksHarga | null;
}

type Hasil<T> =
  | { ok: true; nilai: T }
  | { ok: false; status: 400 | 503; galat: (typeof GALAT)[keyof typeof GALAT] };

export const ruteKatalog: FastifyPluginCallbackZod<OpsiRuteKatalog> = (r, opsi, selesai) => {
  const { layanan, lokasi } = opsi;
  const promo = opsi.promo ?? null;
  const penentuKonteks = opsi.konteksHarga ?? null;

  /**
   * Konteks harga sesi (KP-01). Respons yang bergantung pada sesi TIDAK boleh di-cache bersama
   * (`private, no-store`); respons tamu `private, no-cache` (tidak dipakai ulang tanpa validasi, mis.
   * setelah masuk); semua respons katalog `Vary: Cookie`. Gagal → konteks KATALOG + log (harga satuan,
   * tidak pernah lebih murah dari yang berhak).
   */
  async function konteksDari(
    req: FastifyRequest,
    reply: FastifyReply,
    lok: LokasiKatalog,
  ): Promise<KonteksHargaKatalog> {
    if (!penentuKonteks) return KONTEKS_KATALOG;
    void reply.header("vary", "cookie");
    try {
      const k = await penentuKonteks(req, lok);
      if (k === null) {
        void reply.header("cache-control", "private, no-cache");
        return KONTEKS_KATALOG;
      }
      void reply.header("cache-control", "private, no-store");
      return k;
    } catch (err) {
      req.log.error({ err }, "katalog: gagal menentukan konteks harga sesi (konteks KATALOG)");
      void reply.header("cache-control", "private, no-store");
      return KONTEKS_KATALOG;
    }
  }

  /**
   * Fungsi promo per produk untuk permintaan ini. Gagal memuat promo → semua null + log (katalog
   * tetap jalan; harga tidak bergantung pada promo).
   */
  async function penentuPromo(
    zona: string | undefined,
    s: SnapshotKatalog,
    log: FastifyBaseLogger,
  ): Promise<(p: ProdukTampil) => PromoKartu | null> {
    if (!promo) return () => null;
    let d: DataPromoKatalog;
    let zonaId: string | null = null;
    try {
      d = await promo.data();
      if (zona !== undefined) zonaId = await promo.idZona(zona);
    } catch (err) {
      log.error({ err }, "katalog: gagal memuat promo (promo disembunyikan)");
      return () => null;
    }
    if (d.aturan.length === 0) return () => null;
    return (p) => promo.promo(p, s, d, zonaId);
  }

  // Input tidak valid → 400 dengan bentuk galat seragam. Galat lain → 500 tanpa detail internal.
  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    req.log.error({ err }, "katalog: galat tak terduga");
    return reply.code(500).send(GALAT.INTERNAL);
  });
  const pusat = lokasi?.gudang.find((g) => g.jenis === "PUSAT")?.kode ?? null;

  /**
   * Zona → gudang penerima (F-20). T-078a (K3, S-03): pemetaan dari DB (`zona.gudang_id`, cache bertanda stempel
   * versi sinkron), bukan dari berkas config. Berkas config tetap sumber daftar zona yang dikenal (M7); zona di
   * config yang belum ada/aktif di DB → 503 BELUM_SIAP. Tanpa zona: gudang PUSAT (MG-06, perilaku lama).
   */
  async function gudangDari(
    zona: string | undefined,
    log: FastifyBaseLogger,
  ): Promise<Hasil<string>> {
    if (!layanan || !lokasi || !pusat) return { ok: false, status: 503, galat: GALAT.BELUM_SIAP };
    try {
      let id: string | null;
      if (zona !== undefined) {
        const z = lokasi.zona.find((x) => x.kode === zona);
        if (!z) return { ok: false, status: 400, galat: GALAT.ZONA_TIDAK_DIKENAL };
        id = await layanan.idGudangZona(zona, z.gudang);
        if (id === null) {
          log.error(
            { zona },
            "katalog: zona dari config/lokasi.json belum ada/aktif di DB (sinkron?)",
          );
        }
      } else {
        id = await layanan.idGudang(pusat);
        if (id === null) {
          log.error(
            { kodeGudang: pusat },
            "katalog: gudang dari config/lokasi.json tidak ada di DB",
          );
        }
      }
      if (id === null) return { ok: false, status: 503, galat: GALAT.BELUM_SIAP };
      return { ok: true, nilai: id };
    } catch (err) {
      log.error({ err }, "katalog: gagal memuat pemetaan zona → gudang");
      return { ok: false, status: 503, galat: GALAT.TIDAK_TERSEDIA };
    }
  }

  async function snapshotDari(
    gudangId: string,
    log: FastifyBaseLogger,
  ): Promise<Hasil<SnapshotKatalog>> {
    if (!layanan) return { ok: false, status: 503, galat: GALAT.BELUM_SIAP };
    try {
      return { ok: true, nilai: await layanan.snapshot(gudangId) };
    } catch (err) {
      // H14: sumber stok/DB tak terjangkau. Detail hanya di log (tanpa data pribadi).
      log.error({ err }, "katalog: gagal memuat snapshot");
      return { ok: false, status: 503, galat: GALAT.TIDAK_TERSEDIA };
    }
  }

  /**
   * Gudang → konteks sesi → snapshot. T-078a (S-04): grup tunggal sesi di zona ini yang gudang pemenuhannya
   * berbeda dari gudang penerima zona → snapshot gudang grup (kartu = detail = checkout).
   */
  async function ambilSnapshotSesi(
    req: FastifyRequest,
    reply: FastifyReply,
    zona: string | undefined,
  ): Promise<Hasil<{ snapshot: SnapshotKatalog; konteks: KonteksHargaKatalog }>> {
    const g = await gudangDari(zona, req.log);
    if (!g.ok) return g;
    const konteks = await konteksDari(req, reply, { gudangId: g.nilai, zonaKode: zona ?? null });
    const s = await snapshotDari(konteks.gudangId ?? g.nilai, req.log);
    if (!s.ok) return s;
    return { ok: true, nilai: { snapshot: s.nilai, konteks } };
  }

  r.get(
    "/api/katalog/kategori",
    {
      schema: {
        querystring: z.object(skemaZonaQuery),
        response: { 200: skemaKategori, 400: skemaGalat, 503: skemaGalat },
      },
    },
    async (req, reply) => {
      const g = await gudangDari(req.query.zona, req.log);
      if (!g.ok) return reply.code(g.status).send(g.galat);
      const s = await snapshotDari(g.nilai, req.log);
      if (!s.ok) return reply.code(s.status).send(s.galat);
      return {
        kategori: s.nilai.kategori.map((k) => ({ ...k, subkategori: [...k.subkategori] })),
      };
    },
  );

  r.get(
    "/api/katalog/produk",
    {
      schema: {
        querystring: skemaQueryDaftar,
        response: { 200: skemaDaftar, 400: skemaGalat, 503: skemaGalat },
      },
    },
    async (req, reply) => {
      const q = req.query;
      const s = await ambilSnapshotSesi(req, reply, q.zona);
      if (!s.ok) return reply.code(s.status).send(s.galat);
      const snap = s.nilai.snapshot;
      const konteks = s.nilai.konteks;
      const hasil = potongHalaman(
        saringProduk(snap.produk, {
          kategori: q.kategori,
          subkategori: q.subkategori,
          cari: q.q,
        }),
        q.halaman,
        q.perHalaman,
      );
      const promoDari = await penentuPromo(q.zona, snap, req.log);
      return {
        produk: hasil.isi.map((p) => keKartu(p, promoDari(p), snap, konteks)),
        halaman: hasil.halaman,
        perHalaman: hasil.perHalaman,
        total: hasil.total,
        totalHalaman: hasil.totalHalaman,
      };
    },
  );

  r.get(
    "/api/katalog/produk/:id",
    {
      schema: {
        // T-064 (DP-01): id (UUID, link lama) ATAU slug.
        params: z.object({
          id: z
            .string()
            .max(100)
            .refine((x) => POLA_UUID.test(x) || POLA_SLUG.test(x)),
        }),
        querystring: z.object(skemaZonaQuery),
        response: { 200: skemaDetail, 400: skemaGalat, 404: skemaGalat, 503: skemaGalat },
      },
    },
    async (req, reply) => {
      const s = await ambilSnapshotSesi(req, reply, req.query.zona);
      if (!s.ok) return reply.code(s.status).send(s.galat);
      // Produk tidak tayang (tanpa harga, harga ditahan, nonaktif, terlarang) = tidak ada.
      const snap = s.nilai.snapshot;
      const kunci = req.params.id.toLowerCase();
      const p = POLA_UUID.test(kunci)
        ? snap.produkPerId.get(kunci)
        : (snap.produkPerSlug?.get(kunci) ?? snap.produk.find((x) => x.slug === kunci));
      if (!p) return reply.code(404).send(GALAT.PRODUK_TIDAK_ADA);
      const promoDari = await penentuPromo(req.query.zona, snap, req.log);
      return keDetail(p, promoDari(p), snap, s.nilai.konteks);
    },
  );
  selesai();
};
