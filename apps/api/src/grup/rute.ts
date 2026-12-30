// Rute grup & keranjang grup pembeli (T-022a, docs/flow/group-order.md §8):
//   POST   /api/grup                                   buat grup (host = akun sesi)
//   POST   /api/grup/:kode/gabung                      gabung lewat kode link
//   GET    /api/grup/saya                              grup tahap pengumpulan akun sesi (T-027; tanpa PII)
//   GET    /api/grup/slot-kirim?zona=KODE              slot untuk layar Buat Grup (T-033c; tanpa PII)
//   GET    /api/grup/:kode                             ringkasan (K-32: tanpa isi barang anggota lain)
//   PUT    /api/grup/:kode/keranjang/:satuanJualId     { qty } absolut, idempoten → KonteksBelanja
//   DELETE /api/grup/:kode/keranjang/:satuanJualId     hapus baris → KonteksBelanja
//   POST   /api/grup/:kode/keluar                      keluar grup (host → K-33)
//   POST   /api/grup/:kode/pindah-slot                 { slotKirimId } host pindah jadwal sebelum tagihan
//                                                       terbit (O-09, T-068) → KonteksBelanja
//
// Semua di belakang hook autentikasi pembeli: server.ts menyuntikkan `buatAutentikasiPembeli` T-016
// (sesi cookie + CSRF pada mutasi; gagal → 401); tanpa login terkonfigurasi bawaan menolak 401.
// `akunId` hanya dari sesi; body ketat (field lain → 400, CWE-639).
// Harga/nominal hanya dari server. Respons `Cache-Control: no-store`. Tidak ada log body.
import {
  GalatGrup,
  KODE_SATUAN,
  normalisasiKodeGrup,
  type KodeGalatGrup,
  type TujuanKirim,
} from "@nekat/domain";
import { STATUS_STOK_TAMPIL } from "@nekat/shared";
import type { FastifyReply } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  type FastifyPluginCallbackZod,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { BatasLaju } from "../admin/http-util.js";
import { PenghitungJendela } from "./batas.js";
import type { AutentikasiPembeli } from "../masuk/autentikasi.js";
import { hookAutentikasi, tolakSemuaSampaiT016 } from "../pembeli/autentikasi.js";
import { GalatKatalogGrup, rincianSaya, type KonteksGrup, type LayananGrup } from "./layanan.js";

export interface OpsiRuteGrup {
  /** null = DB/katalog belum dikonfigurasi (503 setelah lolos autentikasi). */
  readonly layanan: LayananGrup | null;
  readonly autentikasi?: AutentikasiPembeli;
  /** Batas laju teknis (bukan aturan bisnis); bawaan = `BATAS_GRUP_BAWAAN`. Dari env di server.ts. */
  readonly batas?: Partial<BatasGrup>;
  /**
   * T-075a: ember batas laju yang DIPAKAI BERSAMA rute lingkaran (GR-03, §7.3 spec T-074: enumerasi `:id`
   * lingkaran = ember yang sama dengan `:kode`). Diisi `buatApp`; kosong → dibuat dari `batas`.
   */
  readonly pembatas?: PembatasGrup;
}

/** Ember batas laju GR-03 (memori per proses). Satu instance per app, dipakai rute grup & lingkaran. */
export interface PembatasGrup {
  readonly enumAkun: PenghitungJendela;
  readonly enumIp: PenghitungJendela;
  readonly umum: BatasLaju;
  readonly umumIp: BatasLaju;
  readonly buat: BatasLaju;
  readonly pindah: BatasLaju;
}

export function buatPembatasGrup(batas: Partial<BatasGrup> = {}): PembatasGrup {
  const b: BatasGrup = { ...BATAS_GRUP_BAWAAN, ...batas };
  const MENIT = 60_000;
  return {
    enumAkun: new PenghitungJendela({ maks: b.enumerasiPerAkunPerMenit, jendelaMs: MENIT }),
    enumIp: new PenghitungJendela({ maks: b.enumerasiPerIpPerMenit, jendelaMs: MENIT }),
    umum: new BatasLaju({ maks: b.permintaanPerAkunPerMenit, jendelaMs: MENIT }),
    umumIp: new BatasLaju({ maks: b.permintaanPerIpPerMenit, jendelaMs: MENIT }),
    buat: new BatasLaju({ maks: b.buatPerAkunPerJam, jendelaMs: 60 * MENIT }),
    pindah: new BatasLaju({ maks: b.pindahSlotPerAkunPerJam, jendelaMs: 60 * MENIT }),
  };
}

export interface BatasGrup {
  /** Anti enumerasi (B-02.2): hasil 404 (kode tidak ada / format salah / bukan anggota) per akun/menit. */
  readonly enumerasiPerAkunPerMenit: number;
  readonly enumerasiPerIpPerMenit: number;
  /** Semua permintaan grup (baca + mutasi keranjang) per akun/menit; lebih longgar. */
  readonly permintaanPerAkunPerMenit: number;
  /** Semua permintaan grup per IP/menit (NAT/warnet: dibuat longgar). */
  readonly permintaanPerIpPerMenit: number;
  /** POST /api/grup per akun per jam. */
  readonly buatPerAkunPerJam: number;
  /** O-09 (T-068): POST /api/grup/:kode/pindah-slot per akun per jam (teknis). */
  readonly pindahSlotPerAkunPerJam: number;
}

export const BATAS_GRUP_BAWAAN: BatasGrup = {
  enumerasiPerAkunPerMenit: 20,
  enumerasiPerIpPerMenit: 60,
  permintaanPerAkunPerMenit: 120,
  permintaanPerIpPerMenit: 600,
  buatPerAkunPerJam: 20,
  pindahSlotPerAkunPerJam: 10,
};

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });

/** 401 khusus grup (bukan pesan tagihan). */
export const GALAT_BELUM_MASUK_GRUP = {
  kode: "BELUM_MASUK",
  pesan: "Silakan masuk dulu untuk ikut Belanja Bareng.",
} as const;

const GALAT = {
  INPUT_TIDAK_VALID: { kode: "INPUT_TIDAK_VALID", pesan: "Permintaan tidak valid." },
  BELUM_SIAP: { kode: "GRUP_BELUM_SIAP", pesan: "Belanja Bareng belum tersedia. Coba lagi nanti." },
  KATALOG: {
    kode: "KATALOG_TIDAK_TERSEDIA",
    pesan: "Harga & stok sedang dicek. Coba lagi sebentar lagi.",
  },
  TIDAK_DITEMUKAN: { kode: "GRUP_TIDAK_DITEMUKAN", pesan: "Link grup tidak ditemukan." },
  ZONA_TIDAK_DITEMUKAN: { kode: "ZONA_TIDAK_DITEMUKAN", pesan: "Zona tidak ditemukan." },
  SIBUK: { kode: "GRUP_SIBUK", pesan: "Grup sedang ramai. Coba lagi beberapa detik lagi." },
  TERLALU_SERING: {
    kode: "TERLALU_SERING",
    pesan: "Terlalu banyak permintaan. Coba lagi sebentar lagi.",
  },
  INTERNAL: { kode: "INTERNAL", pesan: "Terjadi kesalahan. Coba lagi nanti." },
} as const;

export const STATUS_GALAT_GRUP: Record<KodeGalatGrup, 403 | 404 | 409 | 422 | 429 | 503> = {
  GRUP_TIDAK_DITEMUKAN: 404,
  SLOT_TIDAK_DITEMUKAN: 404,
  SLOT_DITUTUP: 409,
  SLOT_TERLALU_DEKAT_CUTOFF: 409,
  TUJUAN_TIDAK_VALID: 422,
  LUAR_ZONA: 403,
  ZONA_BERBEDA: 403,
  BELUM_SETUJU_SK: 403,
  AKUN_DIBEKUKAN: 403,
  SUDAH_ANGGOTA: 409,
  SUDAH_PUNYA_GRUP_DI_SLOT: 409,
  GRUP_TUTUP: 409,
  PRODUK_TIDAK_TAYANG: 422,
  STOK_TIDAK_TERSEDIA: 422,
  QTY_TIDAK_VALID: 422,
  KERANJANG_PENUH: 422,
  KONFIGURASI_TIDAK_VALID: 503,
  KODE_GAGAL_DIBUAT: 503,
  ANTAR_RUMAH_TIDAK_TERSEDIA: 422,
  BUKAN_HOST: 403,
  SLOT_SAMA: 409,
  SLOT_TUJUAN_TIDAK_VALID: 422,
  BATAS_PINDAH_SLOT: 429,
  SLOT_PENUH: 409,
  ANGGOTA_PUNYA_GRUP_DI_SLOT: 409,
  BERAT_BELUM_DIISI: 422,
  MELEWATI_BATAS_CHECKOUT: 409,
  PILIHAN_GAGAL_TIDAK_TERSEDIA: 409,
  GUDANG_NONAKTIF: 409,
};

// ---- Skema masukan (ketat: field tak dikenal → 400) ----

/** Kode konfigurasi drop point (`config/lokasi.json`), sama dengan rute ongkir T-031. */
const kodeKonfig = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

export const skemaTujuan = z.union([
  z.strictObject({ jenis: z.literal("ALAMAT"), alamatId: z.uuid() }),
  z.strictObject({ jenis: z.literal("DROP_POINT"), dropPointId: z.uuid() }),
  // LG-01 (T-033b): web hanya mengenal kode drop point dari GET /api/zona.
  z.strictObject({ jenis: z.literal("DROP_POINT"), dropPointKode: kodeKonfig }),
]);
const skemaBodyBuat = z.strictObject({ slotKirimId: z.uuid(), tujuan: skemaTujuan });
const skemaBodyGabung = z.strictObject({ tujuan: skemaTujuan });
const skemaBodyPindahSlot = z.strictObject({ slotKirimId: z.uuid() });
const skemaBodyQty = z.strictObject({ qty: z.number().int().min(1).max(2_147_483_647) });
const skemaKode = z.string().min(6).max(6);
const skemaQuerySlot = z.strictObject({ zona: kodeKonfig });
const skemaParamKode = z.object({ kode: skemaKode });
const skemaParamItem = z.object({ kode: skemaKode, satuanJualId: z.uuid() });

// ---- Skema respons (field lain dibuang serializer) ----

const rp = z.number().int().nonnegative();

const skemaSyarat = z.object({
  akunBerbarang: z.number().int().nonnegative(),
  /** Konfigurasi `grup.min_akun` — klien JANGAN hardcode 3 (T-008). */
  minAkun: z.number().int().positive(),
  kurangAkun: z.number().int().nonnegative(),
  totalGrup: rp,
  /** true = total sebenarnya melewati batas aman; `totalGrup` ditampilkan jenuh. */
  totalJenuh: z.boolean(),
  /** `null` = minimum belanja grup belum dikonfigurasi (syarat total belum bisa terpenuhi). */
  minTotal: rp.nullable(),
  kurangRupiah: rp.nullable(),
  terpenuhi: z.boolean(),
});

export const skemaSlot = z.object({
  id: z.string(),
  tanggal: z.string(),
  mulai: z.string(),
  selesai: z.string(),
  cutOffPada: z.string(),
});

const skemaGrupRingkas = z.object({
  kode: z.string(),
  /** Path link undangan (domain dari konfigurasi #6, T-024). */
  pathLink: z.string(),
  status: z.string(),
  /** K-22: true = keranjang terkunci, tidak bisa tambah anggota/barang. */
  tagihanTerbit: z.boolean(),
  slot: skemaSlot,
  syarat: skemaSyarat,
  /** T-064: kode zona grup (web menyaring tujuan tombol tambah ke zona katalog aktif). */
  zonaKode: z.string().nullable(),
});

const skemaHargaBaris = z.object({
  hargaAktif: rp,
  jenisHarga: z.enum(["GRUP", "GROSIR_MOQ", "SATUAN"]),
  hargaSatuan: rp,
  /** Harga Belanja Bareng sebagai info saat syarat belum terpenuhi (engine-harga §5.1). */
  hargaGrup: rp.nullable(),
  hargaCoret: rp.nullable(),
  keteranganHarga: z.enum(["GRUP_BERLAKU", "GROSIR_TIDAK_TERSEDIA"]).nullable(),
  subtotal: rp,
});

const skemaBaris = z.object({
  satuanJualId: z.string(),
  qty: z.number().int().positive(),
  /** false = satuan tidak tayang lagi (tanpa harga); boleh dihapus/dikurangi. */
  tayang: z.boolean(),
  produkId: z.string().nullable(),
  namaProduk: z.string().nullable(),
  namaVarian: z.string().nullable(),
  kodeSatuan: z.enum(KODE_SATUAN).nullable(),
  labelSatuan: z.string().nullable(),
  /** K-20: false = tidak bisa ditambah (stok habis / sedang dicek). */
  bisaDitambah: z.boolean(),
  statusStok: z.enum(STATUS_STOK_TAMPIL).nullable(),
  labelStok: z.string().nullable(),
  harga: skemaHargaBaris.nullable(),
});

export const skemaKonteks = z.object({
  grup: skemaGrupRingkas.extend({ peranSaya: z.enum(["HOST", "ANGGOTA"]) }),
  /** K-32: hanya keranjang akun sesi. */
  keranjang: z.object({
    baris: z.array(skemaBaris),
    total: rp,
    /** K-18: perbandingan harga sendiri vs harga grup. */
    perbandingan: z.object({ totalSendiri: rp, totalGrup: rp, hemat: rp }),
  }),
  qtyDiKeranjang: z.record(z.string(), z.number().int().positive()),
  /** Nama samaran saja (K-32): tanpa isi barang, nomor HP, alamat, atau id akun anggota lain. */
  anggota: z.array(
    z.object({
      samaran: z.string(),
      peran: z.enum(["HOST", "ANGGOTA"]),
      saya: z.boolean(),
    }),
  ),
});

/**
 * T-027 `GET /api/grup/saya`: ringkasan syarat grup berjalan milik akun sesi untuk pita/kartu katalog.
 * K-32: TANPA keranjang, daftar anggota/samaran, akunId, nomor HP, alamat. Syarat = agregat grup (sama
 * dengan yang sudah dilihat anggota di `GET /api/grup/:kode`).
 */
const skemaGrupSaya = z.object({
  grup: z.array(skemaGrupRingkas.extend({ peranSaya: z.enum(["HOST", "ANGGOTA"]) })),
});

/** T-033c: slot yang masih boleh dipakai membuat grup di zona itu (tanpa data akun/grup lain). */
const skemaDaftarSlot = z.object({ slot: z.array(skemaSlot) });

const skemaBukanAnggota = z.object({
  grup: z.object({
    kode: z.string(),
    pathLink: z.string(),
    status: z.string(),
    tagihanTerbit: z.boolean(),
    /** Masih bisa digabung (status & waktu); zona dicek saat gabung (F-19). */
    bisaGabung: z.boolean(),
    slot: skemaSlot,
    akunBerbarang: z.number().int().nonnegative(),
    minAkun: z.number().int().positive(),
  }),
});

const skemaBaca = z.discriminatedUnion("jenis", [
  skemaKonteks.extend({ jenis: z.literal("ANGGOTA") }),
  skemaBukanAnggota.extend({ jenis: z.literal("BUKAN_ANGGOTA") }),
]);

const skemaKeluar = z.object({
  keluar: z.literal(true),
  hostDipindah: z.boolean(),
  grupBatal: z.boolean(),
});

export const pathLink = (kode: string) => `/g/${kode}`;

export const keSlot = (s: KonteksGrup["keadaan"]["slot"]) => ({
  id: s.id,
  tanggal: s.tanggal,
  mulai: s.mulai,
  selesai: s.selesai,
  cutOffPada: s.cutOffPada.toISOString(),
});

const keSyarat = (s: KonteksGrup["syarat"]) => ({
  akunBerbarang: s.akunBerbarang,
  minAkun: s.minAkun,
  kurangAkun: s.kurangAkun,
  totalGrup: s.totalGrup,
  totalJenuh: s.totalJenuh,
  minTotal: s.minTotal,
  kurangRupiah: s.kurangRupiah,
  terpenuhi: s.terpenuhi,
});

/** DTO ringkas grup saya (T-027): dibentuk eksplisit, hanya field publik-anggota. */
export function keGrupSaya(k: KonteksGrup): z.infer<typeof skemaGrupSaya>["grup"][number] {
  const g = k.keadaan.grup;
  return {
    kode: g.kode,
    pathLink: pathLink(g.kode),
    status: g.status,
    tagihanTerbit: g.tagihanDiterbitkanPada !== null,
    slot: keSlot(k.keadaan.slot),
    syarat: keSyarat(k.syarat),
    peranSaya: k.keadaan.saya.peran,
    zonaKode: g.zonaKode ?? null,
  };
}

/** DTO KonteksBelanja (T-008 §1.3/§7): dibentuk eksplisit; tidak memuat modal/margin/akun lain. */
export function keKonteks(k: KonteksGrup): z.infer<typeof skemaKonteks> {
  const g = k.keadaan.grup;
  const r = rincianSaya(k);
  const qty: Record<string, number> = {};
  for (const b of r.baris) qty[b.satuanJualId] = b.qty;
  return {
    grup: {
      kode: g.kode,
      pathLink: pathLink(g.kode),
      status: g.status,
      tagihanTerbit: g.tagihanDiterbitkanPada !== null,
      slot: keSlot(k.keadaan.slot),
      syarat: keSyarat(k.syarat),
      peranSaya: k.keadaan.saya.peran,
      zonaKode: g.zonaKode ?? null,
    },
    keranjang: {
      baris: r.baris.map((b) => ({
        satuanJualId: b.satuanJualId,
        qty: b.qty,
        tayang: b.info !== null && b.harga !== null,
        produkId: b.info?.produkId ?? null,
        namaProduk: b.info?.namaProduk ?? null,
        namaVarian: b.info?.namaVarian ?? null,
        kodeSatuan: b.info?.satuan.kode ?? null,
        labelSatuan: b.info?.satuan.label ?? null,
        bisaDitambah: b.info?.satuan.stok.tersedia ?? false,
        statusStok: b.info?.satuan.stok.status ?? null,
        labelStok: b.info?.satuan.stok.label ?? null,
        harga: b.harga
          ? {
              hargaAktif: b.harga.hargaAktif,
              jenisHarga: b.harga.jenisHarga,
              hargaSatuan: b.harga.hargaSatuan,
              hargaGrup: b.harga.hargaGrup,
              hargaCoret: b.harga.hargaCoret,
              keteranganHarga: b.harga.keteranganHarga,
              subtotal: b.harga.subtotal,
            }
          : null,
      })),
      total: r.total,
      perbandingan: { totalSendiri: r.totalSendiri, totalGrup: r.totalGrup, hemat: r.hemat },
    },
    qtyDiKeranjang: qty,
    anggota: k.keadaan.anggota.map((a) => ({
      samaran: a.samaran,
      peran: a.peran,
      saya: a.saya,
    })),
  };
}

type Tujuan = z.infer<typeof skemaTujuan>;
export const keTujuan = (t: Tujuan): TujuanKirim =>
  t.jenis === "ALAMAT"
    ? { jenis: "ALAMAT", alamatId: t.alamatId.toLowerCase() }
    : "dropPointId" in t
      ? { jenis: "DROP_POINT", dropPointId: t.dropPointId.toLowerCase() }
      : { jenis: "DROP_POINT", dropPointKode: t.dropPointKode };

/** SQLSTATE dari galat pg (bisa terbungkus `cause` oleh drizzle). */
function kodePg(err: unknown): string | null {
  let e: unknown = err;
  for (let i = 0; i < 4 && typeof e === "object" && e !== null; i++) {
    const kode = (e as { code?: unknown }).code;
    if (typeof kode === "string" && /^[0-9A-Z]{5}$/.test(kode)) return kode;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

export const ruteGrup: FastifyPluginCallbackZod<OpsiRuteGrup> = (r, opsi, selesai) => {
  const p = opsi.pembatas ?? buatPembatasGrup(opsi.batas);
  const { enumAkun, enumIp } = p;
  const batasUmum = p.umum;
  const batasUmumIp = p.umumIp;
  const batasBuat = p.buat;
  const batasPindah = p.pindah;
  const pakaiKode = (url: string | undefined) => url?.includes(":kode") === true;

  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    if (err instanceof GalatGrup) {
      return reply.code(STATUS_GALAT_GRUP[err.kode]).send({ kode: err.kode, pesan: err.message });
    }
    if (err instanceof GalatKatalogGrup) {
      req.log.error({ galat: "GalatKatalogGrup" }, "grup: snapshot katalog gagal");
      return reply.code(503).send(GALAT.KATALOG);
    }
    // Batas tunggu kunci (55P03 lock_not_available) / pernyataan (57014 query_canceled) = beban sesaat,
    // bukan galat program: 503 + Retry-After, dicatat sebagai peringatan.
    const pg = kodePg(err);
    if (pg === "55P03" || pg === "57014") {
      req.log.warn({ kodePg: pg }, "grup: batas waktu database");
      return reply.code(503).header("retry-after", "2").send(GALAT.SIBUK);
    }
    // Galat klien dari Fastify (JSON rusak, content-type, body terlalu besar, …) → 400 seragam.
    const kodeStatus = (err as { statusCode?: unknown }).statusCode;
    if (typeof kodeStatus === "number" && kodeStatus >= 400 && kodeStatus < 500) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    // Pesan galat DB bisa memuat parameter query; catat nama saja.
    req.log.error(
      { galat: err instanceof Error ? err.name : "unknown" },
      "grup: galat tak terduga",
    );
    return reply.code(500).send(GALAT.INTERNAL);
  });

  r.addHook(
    "onRequest",
    hookAutentikasi(opsi.autentikasi ?? tolakSemuaSampaiT016, GALAT_BELUM_MASUK_GRUP),
  );
  r.addHook("onSend", async (_req, reply: FastifyReply) => {
    void reply.header("cache-control", "no-store");
  });

  const tolak = (reply: FastifyReply, detik: number) =>
    reply.code(429).header("retry-after", String(detik)).send(GALAT.TERLALU_SERING);

  // Batas laju (setelah autentikasi & validasi). Enumerasi: jatah DIRESERVASI di sini (atomik, tanpa
  // celah TOCTOU untuk permintaan paralel) lalu DIKEMBALIKAN di onResponse bila hasilnya bukan 404,
  // sehingga membuka grup yang ada tidak menghabiskan jatah.
  const reservasi = new WeakMap<object, { ka: string; ki: string; ta: number; ti: number }>();
  r.addHook("preHandler", async (req, reply) => {
    const akunId = req.akunSesi?.akunId;
    if (!akunId) return;
    const ka = `a:${akunId}`;
    const ki = `i:${req.ip}`;
    if (!batasUmum.ambil(ka)) return tolak(reply, batasUmum.sisaDetik(ka));
    if (!batasUmumIp.ambil(ki)) return tolak(reply, batasUmumIp.sisaDetik(ki));
    if (pakaiKode(req.routeOptions.url)) {
      const ta = enumAkun.ambilJatah(ka);
      if (ta === null) return tolak(reply, enumAkun.sisaDetik(ka));
      const ti = enumIp.ambilJatah(ki);
      if (ti === null) {
        enumAkun.kembalikan(ka, ta);
        return tolak(reply, enumIp.sisaDetik(ki));
      }
      reservasi.set(req, { ka, ki, ta, ti });
    }
    if (req.method === "POST" && req.routeOptions.url === "/api/grup" && !batasBuat.ambil(ka)) {
      return tolak(reply, batasBuat.sisaDetik(ka));
    }
    if (
      req.method === "POST" &&
      req.routeOptions.url === "/api/grup/:kode/pindah-slot" &&
      !batasPindah.ambil(ka)
    ) {
      return tolak(reply, batasPindah.sisaDetik(ka));
    }
  });
  r.addHook("onResponse", async (req, reply) => {
    const rv = reservasi.get(req);
    if (rv && reply.statusCode !== 404) {
      enumAkun.kembalikan(rv.ka, rv.ta);
      enumIp.kembalikan(rv.ki, rv.ti);
    }
  });

  const respons = <T extends z.ZodType>(ok: T, kodeOk: 200 | 201 = 200) => ({
    [kodeOk]: ok,
    400: skemaGalat,
    401: skemaGalat,
    403: skemaGalat,
    404: skemaGalat,
    409: skemaGalat,
    422: skemaGalat,
    429: skemaGalat,
    503: skemaGalat,
  });

  /** Normalisasi kode; format salah = tidak ada (404 tanpa info lain, B-02.2). */
  async function kodeDari(mentah: string, reply: FastifyReply): Promise<string | null> {
    const kode = normalisasiKodeGrup(mentah);
    if (kode === null) {
      await reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      return null;
    }
    return kode;
  }

  r.post(
    "/api/grup",
    { schema: { body: skemaBodyBuat, response: respons(skemaKonteks, 201) } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      const k = await opsi.layanan.buat(
        sesi.akunId,
        req.body.slotKirimId.toLowerCase(),
        keTujuan(req.body.tujuan),
      );
      return reply.code(201).send(keKonteks(k));
    },
  );

  r.post(
    "/api/grup/:kode/gabung",
    { schema: { params: skemaParamKode, body: skemaBodyGabung, response: respons(skemaKonteks) } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      const kode = await kodeDari(req.params.kode, reply);
      if (kode === null) return reply;
      const k = await opsi.layanan.gabung(sesi.akunId, kode, keTujuan(req.body.tujuan));
      if (!k) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      return keKonteks(k);
    },
  );

  // Rute statis: didaftarkan sebelum `/:kode` agar jelas (find-my-way tetap mengutamakan statis).
  // "saya" bukan kode valid (6 karakter), jadi tidak bentrok dengan link grup.
  r.get("/api/grup/saya", { schema: { response: respons(skemaGrupSaya) } }, async (req, reply) => {
    const sesi = req.akunSesi;
    if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
    if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
    const daftar = await opsi.layanan.grupSaya(sesi.akunId);
    return { grup: daftar.map(keGrupSaya) };
  });

  // T-033c: layar Buat Grup memilih slot. Kode zona = kode konfigurasi dari GET /api/zona (publik), jadi
  // tidak ada enumerasi sensitif; tetap di belakang sesi (membuat grup wajib masuk) + batas laju umum.
  r.get(
    "/api/grup/slot-kirim",
    { schema: { querystring: skemaQuerySlot, response: respons(skemaDaftarSlot) } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      const daftar = await opsi.layanan.slotBuatGrup(req.query.zona);
      if (daftar === null) return reply.code(404).send(GALAT.ZONA_TIDAK_DITEMUKAN);
      return { slot: daftar.map(keSlot) };
    },
  );

  r.get(
    "/api/grup/:kode",
    { schema: { params: skemaParamKode, response: respons(skemaBaca) } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      const kode = await kodeDari(req.params.kode, reply);
      if (kode === null) return reply;
      const h = await opsi.layanan.baca(sesi.akunId, kode);
      if (!h) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      if (h.jenis === "ANGGOTA") return { jenis: "ANGGOTA" as const, ...keKonteks(h.konteks) };
      const g = h.keadaan.grup;
      const terbit = g.tagihanDiterbitkanPada !== null;
      return {
        jenis: "BUKAN_ANGGOTA" as const,
        grup: {
          kode: g.kode,
          pathLink: pathLink(g.kode),
          status: g.status,
          tagihanTerbit: terbit,
          bisaGabung: h.bisaGabung,
          slot: keSlot(h.keadaan.slot),
          akunBerbarang: h.syarat.akunBerbarang,
          minAkun: h.syarat.minAkun,
        },
      };
    },
  );

  const ubah = async (
    akunId: string,
    p: { kode: string; satuanJualId: string },
    qty: number,
    reply: FastifyReply,
  ) => {
    if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
    const kode = await kodeDari(p.kode, reply);
    if (kode === null) return reply;
    const k = await opsi.layanan.ubahItem(akunId, kode, p.satuanJualId.toLowerCase(), qty);
    if (!k) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
    return reply.send(keKonteks(k));
  };

  r.put(
    "/api/grup/:kode/keranjang/:satuanJualId",
    { schema: { params: skemaParamItem, body: skemaBodyQty, response: respons(skemaKonteks) } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      return ubah(sesi.akunId, req.params, req.body.qty, reply);
    },
  );

  r.delete(
    "/api/grup/:kode/keranjang/:satuanJualId",
    { schema: { params: skemaParamItem, response: respons(skemaKonteks) } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      return ubah(sesi.akunId, req.params, 0, reply);
    },
  );

  r.post(
    "/api/grup/:kode/pindah-slot",
    {
      schema: {
        params: skemaParamKode,
        body: skemaBodyPindahSlot,
        response: respons(skemaKonteks),
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      const kode = await kodeDari(req.params.kode, reply);
      if (kode === null) return reply;
      const k = await opsi.layanan.pindahSlot(
        sesi.akunId,
        kode,
        req.body.slotKirimId.toLowerCase(),
      );
      if (!k) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      return keKonteks(k);
    },
  );

  r.post(
    "/api/grup/:kode/keluar",
    { schema: { params: skemaParamKode, response: respons(skemaKeluar) } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      const kode = await kodeDari(req.params.kode, reply);
      if (kode === null) return reply;
      const h = await opsi.layanan.keluar(sesi.akunId, kode);
      if (!h) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      return { keluar: true as const, ...h };
    },
  );

  selesai();
};
