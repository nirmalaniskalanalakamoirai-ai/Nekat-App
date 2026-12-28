// Rute checkout grup (T-033b, docs/spec/T-033b-checkout-tagihan.md §4):
//   GET  /api/grup/:kode/checkout   pratinjau tagihan akun sesi (+ ringkasan "bayar semua" untuk host)
//   PUT  /api/grup/:kode/tujuan     { tujuan } — drop point (id / kode, LG-01) atau alamat; zona = zona grup
//   PUT  /api/grup/:kode/siap       { siap, pakaiSaldo? } — K-22 tombol "Siap" (+ pilihan Poin NEKAT, CK-03)
//   POST /api/grup/:kode/tagihan    { caraBayar, pakaiSaldo, kunciIdempotensi? } — host menerbitkan tagihan
//   PUT  /api/grup/:kode/pilihan-gagal { pilihan } — T-069 K-11/CO-01: "lanjut harga satuan" / "batal" bila grup
//                                   tidak memenuhi syarat sampai batas terbit (setelah J-04 membuka pilihan)
//
// Di belakang hook autentikasi pembeli T-016c (sesi + CSRF pada mutasi; dibekukan/dihapus 403; tanpa login
// terkonfigurasi 401). `akunId` hanya dari sesi. Body ketat: harga, berat, ongkir, nominal, akunId dari klien
// → 400. Respons `Cache-Control: no-store`, tanpa modal/margin/versi harga/alamat/HP anggota lain (K-32,
// DS-11b: potongan hanya total). Tidak ada log body.
import {
  batasTerbit as hitungBatasTerbit,
  CARA_BAYAR,
  GalatCheckout,
  GalatGrup,
  normalisasiKodeGrup,
  PESAN_GALAT_ONGKIR,
  POLA_KUNCI_TERBIT,
} from "@nekat/domain";
import type { KodeGalatCheckout, RincianPeserta } from "@nekat/domain";
import type { FastifyReply } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  type FastifyPluginCallbackZod,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { BatasLaju } from "../admin/http-util.js";
import { GALAT_BELUM_MASUK_GRUP, keTujuan, skemaTujuan, STATUS_GALAT_GRUP } from "../grup/rute.js";
import type { AutentikasiPembeli } from "../masuk/autentikasi.js";
import { hookAutentikasi, tolakSemuaSampaiT016 } from "../pembeli/autentikasi.js";
import { GalatKatalogCheckout, type LayananCheckout } from "./layanan.js";

export interface BatasCheckout {
  /** Semua permintaan checkout per akun per menit. */
  readonly permintaanPerAkunPerMenit: number;
  /** POST tagihan per akun per menit (idempoten; meredam beban penyusunan). */
  readonly terbitPerAkunPerMenit: number;
}

export const BATAS_CHECKOUT_BAWAAN: BatasCheckout = {
  permintaanPerAkunPerMenit: 60,
  terbitPerAkunPerMenit: 10,
};

export interface OpsiRuteCheckout {
  /** null = DB/katalog/kunci versi harga belum dikonfigurasi (503 setelah lolos autentikasi). */
  readonly layanan: LayananCheckout | null;
  readonly autentikasi?: AutentikasiPembeli;
  readonly batas?: Partial<BatasCheckout>;
}

const GALAT = {
  INPUT_TIDAK_VALID: { kode: "INPUT_TIDAK_VALID", pesan: "Permintaan tidak valid." },
  BELUM_SIAP: { kode: "CHECKOUT_BELUM_SIAP", pesan: "Checkout belum tersedia. Coba lagi nanti." },
  KATALOG: {
    kode: "KATALOG_TIDAK_TERSEDIA",
    pesan: "Harga & stok sedang dicek. Coba lagi sebentar lagi.",
  },
  TIDAK_DITEMUKAN: { kode: "GRUP_TIDAK_DITEMUKAN", pesan: "Link grup tidak ditemukan." },
  SIBUK: { kode: "GRUP_SIBUK", pesan: "Grup sedang ramai. Coba lagi beberapa detik lagi." },
  TERLALU_SERING: {
    kode: "TERLALU_SERING",
    pesan: "Terlalu banyak permintaan. Coba lagi sebentar lagi.",
  },
  INTERNAL: { kode: "INTERNAL", pesan: "Terjadi kesalahan. Coba lagi nanti." },
} as const;

export const STATUS_GALAT_CHECKOUT: Record<KodeGalatCheckout, 403 | 409 | 422 | 503> = {
  BUKAN_HOST: 403,
  GRUP_TUTUP: 409,
  SLOT_DITUTUP: 409,
  MELEWATI_BATAS_TERBIT: 409,
  KONFIGURASI_BELUM_SIAP: 503,
  KURANG_AKUN: 409,
  ANGGOTA_BELUM_SIAP: 409,
  TUJUAN_BELUM_DIPILIH: 409,
  PRODUK_TIDAK_TAYANG: 422,
  STOK_KURANG: 422,
  STOK_SEDANG_DICEK: 503,
  ONGKIR_TIDAK_TERSEDIA: 503,
  NOMINAL_TIDAK_VALID: 422,
  DI_BAWAH_MODAL: 422,
  CHECKOUT_BERUBAH: 409,
  TAGIHAN_SUDAH_TERBIT: 409,
  SALDO_TIDAK_BISA_DIPAKAI: 403,
  PESANAN_TIDAK_VALID: 422,
  SLOT_TIDAK_TERSEDIA: 409,
  KUNCI_DIPAKAI: 409,
  COD_LUNAS_DENGAN_SALDO: 422,
  SLOT_PENUH: 409,
  BERAT_BELUM_DIISI: 422,
  GUDANG_NONAKTIF: 409,
};

/**
 * AL-02: ongkir minimum zona belum diisi pemilik → pesan jelas "antar rumah belum tersedia di zona ini" (bukan
 * "ongkir belum bisa dihitung"). Kode tetap ONGKIR_TIDAK_TERSEDIA (+ rincian.kodeOngkir) untuk klien lama.
 */
export function pesanGalatCheckout(g: GalatCheckout): string {
  if (g.kode === "ONGKIR_TIDAK_TERSEDIA" && g.rincian.kodeOngkir === "ONGKIR_MINIMUM_KOSONG") {
    return PESAN_GALAT_ONGKIR.ONGKIR_MINIMUM_KOSONG;
  }
  return g.message;
}

// ---- Skema masukan (ketat) ----

const skemaKode = z.string().min(6).max(6);
const skemaParamKode = z.object({ kode: skemaKode });
/** R-1 (K-32): rincian per anggota "bayar semua" hanya atas permintaan eksplisit host. */
/**
 * CU-05 (DIPUTUSKAN 24 Des 2026 sementara, keputusan.md §17): `pakaiSaldo=1` meminta perkiraan saldo dipakai /
 * sisa bayar dihitung dengan saldo SEBELUM menekan Siap. Hanya literal "1" (nilai lain → 400). Tidak mengubah
 * pilihan tersimpan (PUT /siap tetap satu-satunya penulis); perkiraan, angka final dihitung di kunci saldo.
 */
const skemaQueryPratinjau = z.strictObject({
  mode: z.enum(["HOST"]).optional(),
  pakaiSaldo: z.literal("1").optional(),
});
const skemaBodyTujuan = z.strictObject({ tujuan: skemaTujuan });
const PILIHAN_GAGAL = ["LANJUT_SATUAN", "BATAL_KE_SALDO"] as const;
const skemaBodyPilihanGagal = z.strictObject({ pilihan: z.enum(PILIHAN_GAGAL) });
const rpMasukan = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
/**
 * Probe R4: `totalDilihatRp` / `totalDisetujuiRp` = total yang dilihat pembeli di pratinjau. HANYA batas atas
 * persetujuan (dibandingkan dengan hitungan server di dalam kunci); tidak pernah dasar nominal tagihan.
 */
const skemaBodySiap = z
  .strictObject({
    siap: z.boolean(),
    pakaiSaldo: z.boolean().optional(),
    totalDilihatRp: rpMasukan.optional(),
  })
  .refine((b) => !b.siap || b.totalDilihatRp !== undefined, {
    message: "totalDilihatRp wajib saat siap",
  });
const skemaBodyTerbit = z
  .strictObject({
    caraBayar: z.enum(CARA_BAYAR),
    pakaiSaldo: z.boolean(),
    kunciIdempotensi: z.string().regex(POLA_KUNCI_TERBIT).optional(),
    totalDisetujuiRp: rpMasukan.optional(),
  })
  .refine((b) => (b.caraBayar !== "HOST" && !b.pakaiSaldo) || b.totalDisetujuiRp !== undefined, {
    message: "totalDisetujuiRp wajib untuk bayar semua / pakai saldo",
  });

// ---- Skema respons ----

const rp = z.number().int().nonnegative();
const skemaRincianGalat = z
  .object({
    satuanJualIds: z.array(z.string()).optional(),
    jumlah: z.number().int().optional(),
    kodeOngkir: z.string().optional(),
    totalTerbaruRp: z.number().int().optional(),
  })
  .optional();
const skemaGalat = z.object({ kode: z.string(), pesan: z.string(), rincian: skemaRincianGalat });

const skemaTagihanRingkas = z.object({
  id: z.string(),
  nomor: z.string(),
  status: z.string(),
  gabungan: z.boolean(),
  totalRp: rp,
  saldoDipakaiRp: rp,
  sisaBayarRp: rp,
  kedaluwarsaPada: z.string(),
});

const skemaUang = z.object({
  subtotalBarangRp: rp,
  /** DS-11(b)/K-21: hanya TOTAL potongan (rincian per baris tidak dikirim). */
  potonganRp: rp,
  /** K-26: hanya total biaya admin. */
  biayaAdminRp: rp,
  ongkirRp: rp,
  subsidiOngkirRp: rp,
  totalRp: rp,
});

const skemaPratinjau = z.object({
  grup: z.object({
    kode: z.string(),
    status: z.string(),
    tagihanTerbit: z.boolean(),
    peranSaya: z.enum(["HOST", "ANGGOTA"]),
    cutOffPada: z.string(),
    /** CU-03: kode zona grup (publik, sama dengan GET /api/zona) — alamat antar wajib di zona ini. */
    zonaKode: z.string(),
    /** AL-02: false = ongkir minimum zona belum diisi → antar rumah tidak bisa dipilih (PUT tujuan 422). */
    antarRumahTersedia: z.boolean(),
  }),
  tujuanSaya: z.object({
    caraKirim: z.enum(["ANTAR_RUMAH", "DROP_POINT"]).nullable(),
    dropPoint: z
      .object({ kode: z.string(), nama: z.string(), jamAmbil: z.string().nullable() })
      .nullable(),
    alamat: z.object({ id: z.string(), label: z.string().nullable() }).nullable(),
  }),
  siap: z.object({
    saya: z.boolean(),
    pakaiSaldo: z.boolean(),
    /** Jumlah anggota berbarang (selain host) yang belum menekan Siap — tanpa nama (K-32). */
    belumSiap: z.number().int().nonnegative(),
    /** CK-11: total perkiraan yang disetujui akun sesi saat menekan Siap (null = belum / tidak terhitung). */
    totalDisetujuiRp: rp.nullable(),
  }),
  jenisHarga: z.enum(["GRUP", "SATUAN"]).nullable(),
  syarat: z
    .object({
      akunBerbarang: z.number().int().nonnegative(),
      minAkun: z.number().int().positive(),
      totalGrup: rp,
      minTotal: rp.nullable(),
      terpenuhi: z.boolean(),
    })
    .nullable(),
  /** Tagihan akun sesi bila tagihan terbit sekarang (mode SENDIRI). null = tanpa barang / masalah. */
  tagihanSaya: skemaUang
    .extend({
      baris: z.array(
        z.object({
          satuanJualId: z.string(),
          nama: z.string(),
          qty: z.number().int().positive(),
          hargaRp: rp,
          jenisHarga: z.enum(["GRUP", "GROSIR_MOQ", "SATUAN"]),
          subtotalRp: rp,
        }),
      ),
      caraKirim: z.enum(["ANTAR_RUMAH", "DROP_POINT"]),
      /** ONG-04/T-031 §6a: ongkir sebelum terbit = perkiraan (anggota antar rumah bisa berubah). */
      ongkirPerkiraan: z.literal(true),
      ppn: z.object({ status: z.enum(["BEBAS_PPN", "MENUNGGU_KONSULTAN"]) }),
      gratisOngkir: z.object({
        status: z.enum(["BERLAKU", "TIDAK_BERLAKU", "TIDAK_MEMENUHI_SYARAT"]),
        alasan: z.array(z.object({ kode: z.string(), pesan: z.string() })),
        jalanKeluar: z.array(z.enum(["AMBIL_DI_DROP_POINT", "BAYAR_ONGKIR_NORMAL"])),
      }),
      saldo: z.object({ tersediaRp: rp, dipakaiPerkiraanRp: rp, sisaBayarPerkiraanRp: rp }),
    })
    .nullable(),
  /** Hanya untuk host (K-32: rincian anggota dengan nama samaran, tanpa alamat/HP). */
  bayarSemua: skemaUang
    .extend({
      anggota: z.array(z.object({ samaran: z.string(), saya: z.boolean(), totalRp: rp })),
      saldo: z.object({ tersediaRp: rp, dipakaiPerkiraanRp: rp, sisaBayarPerkiraanRp: rp }),
    })
    .nullable(),
  /** Tagihan yang sudah terbit untuk akun sesi (setelah K-22). */
  tagihan: z.array(skemaTagihanRingkas),
  masalah: z.object({ kode: z.string(), pesan: z.string(), rincian: skemaRincianGalat }).nullable(),
  /**
   * T-071: perkiraan kapasitas slot (SLOT_PENUH / BERAT_BELUM_DIISI) — informasi dini, tidak menghalangi Siap;
   * penerbitan tetap memeriksa ulang.
   */
  peringatan: z
    .object({ kode: z.string(), pesan: z.string(), rincian: skemaRincianGalat })
    .nullable(),
  /**
   * T-069 (K-11 / CO-01): grup diperkirakan tidak memenuhi syarat akun sampai batas terbit → anggota berbarang
   * memilih lanjut dengan harga satuan atau batal (tanpa pilihan = batal). null = tidak berlaku.
   */
  pilihanGagal: z
    .object({
      batasPada: z.string(),
      pilihanSaya: z.enum(["BELUM_MEMILIH", ...PILIHAN_GAGAL]),
      /** Perkiraan total tagihan akun sesi bila lanjut dengan harga satuan (null = tidak terhitung). */
      perkiraanSatuanRp: rp.nullable(),
    })
    .nullable(),
});

const skemaHasilTerbit = z.object({
  caraBayar: z.enum(CARA_BAYAR),
  /** true = permintaan ulang (idempoten): tagihan sudah terbit sebelumnya. */
  ulang: z.boolean(),
  jumlahTagihan: z.number().int().nonnegative(),
  tagihanSaya: z.array(skemaTagihanRingkas),
});

const keyPilihan = (v: string): "BELUM_MEMILIH" | (typeof PILIHAN_GAGAL)[number] =>
  v === "LANJUT_SATUAN" || v === "BATAL_KE_SALDO" ? v : "BELUM_MEMILIH";

function kodePg(err: unknown): string | null {
  let e: unknown = err;
  for (let i = 0; i < 4 && typeof e === "object" && e !== null; i++) {
    const kode = (e as { code?: unknown }).code;
    if (typeof kode === "string" && /^[0-9A-Z]{5}$/.test(kode)) return kode;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

const keTagihan = (t: {
  id: string;
  nomor: string;
  status: string;
  gabungan: boolean;
  totalRp: number;
  saldoDipakaiRp: number;
  sisaBayarRp: number;
  kedaluwarsaPada: Date;
}) => ({
  id: t.id,
  nomor: t.nomor,
  status: t.status,
  gabungan: t.gabungan,
  totalRp: t.totalRp,
  saldoDipakaiRp: t.saldoDipakaiRp,
  sisaBayarRp: t.sisaBayarRp,
  kedaluwarsaPada: t.kedaluwarsaPada.toISOString(),
});

const uang = (r: {
  subtotalBarangRp: number;
  potonganRp: number;
  biayaAdminRp: number;
  ongkirRp: number;
  subsidiOngkirRp: number;
  totalRp: number;
}) => ({
  subtotalBarangRp: r.subtotalBarangRp,
  potonganRp: r.potonganRp,
  biayaAdminRp: r.biayaAdminRp,
  ongkirRp: r.ongkirRp,
  subsidiOngkirRp: r.subsidiOngkirRp,
  totalRp: r.totalRp,
});

/** §9: saldo dipakai = min(saldo, total) — perkiraan; angka final dihitung di dalam kunci akun_saldo. */
const perkiraanSaldo = (tersedia: number, total: number, pakai: boolean) => {
  const dipakai = pakai ? Math.min(tersedia, total) : 0;
  return {
    tersediaRp: tersedia,
    dipakaiPerkiraanRp: dipakai,
    sisaBayarPerkiraanRp: total - dipakai,
  };
};

function keTagihanSaya(r: RincianPeserta, saldo: number, pakaiSaldo: boolean) {
  return {
    ...uang(r),
    baris: r.baris.map((b) => ({
      satuanJualId: b.satuanJualId,
      nama: b.namaSnapshot,
      qty: b.qty,
      hargaRp: b.hargaRp,
      jenisHarga: b.jenisHarga,
      subtotalRp: b.nilaiRp,
    })),
    caraKirim: r.caraKirim,
    ongkirPerkiraan: true as const,
    ppn: { status: r.statusPpn },
    gratisOngkir: {
      status: r.gratisOngkir.status,
      alasan: r.gratisOngkir.alasan.map((a) => ({ kode: a.kode, pesan: a.pesan })),
      jalanKeluar: [...r.gratisOngkir.jalanKeluar],
    },
    saldo: perkiraanSaldo(saldo, r.totalRp, pakaiSaldo),
  };
}

/**
 * K-32: anggota (bukan host) hanya melihat id satuan jual miliknya sendiri pada rincian masalah, agar isi
 * keranjang anggota lain tidak bocor lewat pratinjau.
 */
function rincianAman(
  r: GalatCheckout["rincian"],
  host: boolean,
  barisSaya: readonly { readonly satuanJualId: string }[],
): GalatCheckout["rincian"] {
  if (host || r.satuanJualIds === undefined) return r;
  const milik = new Set(barisSaya.map((b) => b.satuanJualId));
  return { ...r, satuanJualIds: r.satuanJualIds.filter((id) => milik.has(id)) };
}

export const ruteCheckout: FastifyPluginCallbackZod<OpsiRuteCheckout> = (r, opsi, selesai) => {
  const b: BatasCheckout = { ...BATAS_CHECKOUT_BAWAAN, ...opsi.batas };
  const MENIT = 60_000;
  const batasUmum = new BatasLaju({ maks: b.permintaanPerAkunPerMenit, jendelaMs: MENIT });
  const batasTerbit = new BatasLaju({ maks: b.terbitPerAkunPerMenit, jendelaMs: MENIT });

  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    if (err instanceof GalatCheckout) {
      return reply
        .code(STATUS_GALAT_CHECKOUT[err.kode])
        .send({ kode: err.kode, pesan: pesanGalatCheckout(err), rincian: err.rincian });
    }
    if (err instanceof GalatGrup) {
      return reply.code(STATUS_GALAT_GRUP[err.kode]).send({ kode: err.kode, pesan: err.message });
    }
    if (err instanceof GalatKatalogCheckout) {
      req.log.error({ galat: "GalatKatalogCheckout" }, "checkout: snapshot katalog gagal");
      return reply.code(503).send(GALAT.KATALOG);
    }
    const pg = kodePg(err);
    if (pg === "55P03" || pg === "57014" || pg === "40P01" || pg === "40001") {
      req.log.warn({ kodePg: pg }, "checkout: batas waktu / konflik database");
      return reply.code(503).header("retry-after", "2").send(GALAT.SIBUK);
    }
    const kodeStatus = (err as { statusCode?: unknown }).statusCode;
    if (typeof kodeStatus === "number" && kodeStatus >= 400 && kodeStatus < 500) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    // Pesan galat DB bisa memuat parameter query; catat nama saja.
    req.log.error(
      { galat: err instanceof Error ? err.name : "unknown", kodePg: pg },
      "checkout: galat tak terduga",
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
  const tolak = (reply: FastifyReply, batas: BatasLaju, kunci: string) =>
    reply
      .code(429)
      .header("retry-after", String(batas.sisaDetik(kunci)))
      .send(GALAT.TERLALU_SERING);
  r.addHook("preHandler", async (req, reply) => {
    const akunId = req.akunSesi?.akunId;
    if (!akunId) return;
    const k = `a:${akunId}`;
    if (!batasUmum.ambil(k)) return tolak(reply, batasUmum, k);
    if (req.method === "POST" && !batasTerbit.ambil(k)) return tolak(reply, batasTerbit, k);
  });

  const respons = <T extends z.ZodType>(ok: T, kodeOk: 200 | 201 | 204 = 200) => ({
    [kodeOk]: ok,
    ...(kodeOk === 201 ? { 200: ok } : {}),
    400: skemaGalat,
    401: skemaGalat,
    403: skemaGalat,
    404: skemaGalat,
    409: skemaGalat,
    422: skemaGalat,
    429: skemaGalat,
    503: skemaGalat,
  });

  const siapkan = (reply: FastifyReply, mentah: string) => {
    if (!opsi.layanan) {
      void reply.code(503).send(GALAT.BELUM_SIAP);
      return null;
    }
    const kode = normalisasiKodeGrup(mentah);
    if (kode === null) {
      void reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      return null;
    }
    return { layanan: opsi.layanan, kode };
  };

  r.get(
    "/api/grup/:kode/checkout",
    {
      schema: {
        params: skemaParamKode,
        querystring: skemaQueryPratinjau,
        response: respons(skemaPratinjau),
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      const s = siapkan(reply, req.params.kode);
      if (!s) return reply;
      const h = await s.layanan.pratinjau(sesi.akunId, s.kode);
      if (h?.data.tujuanSaya == null) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      const { data, susun, saldoRp } = h;
      const peringatan = h.peringatan ?? null;
      const saya = data.peserta.find((p) => p.akunId === sesi.akunId);
      const host = data.grup.hostAkunId === sesi.akunId;
      const rincianSaya = susun.ok
        ? susun.rencana.peserta.find((p) => p.akunId === sesi.akunId)
        : undefined;
      const terbit = data.grup.tagihanDiterbitkanPada !== null;
      return {
        grup: {
          kode: data.grup.kode,
          status: data.grup.status,
          tagihanTerbit: terbit,
          peranSaya: host ? ("HOST" as const) : ("ANGGOTA" as const),
          cutOffPada: data.grup.slot.cutOffPada.toISOString(),
          zonaKode: data.grup.zonaKode,
          antarRumahTersedia: data.grup.antarRumahTersedia,
        },
        tujuanSaya: data.tujuanSaya,
        siap: {
          saya: saya?.siap ?? false,
          pakaiSaldo: saya?.pakaiSaldo ?? false,
          totalDisetujuiRp: saya?.totalDisetujuiRp ?? null,
          belumSiap: data.peserta.filter(
            (p) => p.akunId !== data.grup.hostAkunId && p.baris.length > 0 && !p.siap,
          ).length,
        },
        jenisHarga: susun.ok ? susun.rencana.jenisHargaGrup : null,
        syarat: susun.ok
          ? {
              akunBerbarang: susun.rencana.syarat.akunBerbarang,
              minAkun: susun.rencana.syarat.minAkun,
              totalGrup: susun.rencana.syarat.totalGrup,
              minTotal: susun.rencana.syarat.minTotal,
              terpenuhi: susun.rencana.syarat.terpenuhi,
            }
          : null,
        tagihanSaya:
          rincianSaya && !terbit
            ? keTagihanSaya(
                rincianSaya,
                saldoRp,
                req.query.pakaiSaldo === "1" || (saya?.pakaiSaldo ?? false),
              )
            : null,
        bayarSemua:
          susun.ok && host && !terbit && req.query.mode === "HOST"
            ? {
                ...uang(susun.rencana.gabungan),
                anggota: susun.rencana.peserta.map((p) => ({
                  samaran: data.samaran.get(p.pesertaId) ?? "Anggota",
                  saya: p.akunId === sesi.akunId,
                  totalRp: p.totalRp,
                })),
                saldo: perkiraanSaldo(saldoRp, susun.rencana.gabungan.totalRp, true),
              }
            : null,
        tagihan: terbit
          ? (await s.layanan.tagihanSaya(data.grup.id, sesi.akunId)).map(keTagihan)
          : [],
        masalah:
          !susun.ok && !terbit
            ? {
                kode: susun.galat.kode,
                pesan: pesanGalatCheckout(susun.galat),
                rincian: rincianAman(susun.galat.rincian, host, saya?.baris ?? []),
              }
            : null,
        peringatan:
          peringatan && !terbit
            ? {
                kode: peringatan.kode,
                pesan: pesanGalatCheckout(peringatan),
                rincian: rincianAman(peringatan.rincian, host, saya?.baris ?? []),
              }
            : null,
        pilihanGagal:
          !terbit &&
          data.grup.pilihanGagalDibukaPada !== null &&
          data.konfig.ttlMenit !== null &&
          (saya?.baris.some((b) => b.qty > 0) ?? false)
            ? {
                batasPada: hitungBatasTerbit(
                  data.grup.slot.cutOffPada,
                  data.konfig.ttlMenit,
                ).toISOString(),
                pilihanSaya: keyPilihan(data.tujuanSaya?.pilihanSaatGagal ?? ""),
                perkiraanSatuanRp: h.perkiraanSatuanRp ?? null,
              }
            : null,
      };
    },
  );

  r.put(
    "/api/grup/:kode/pilihan-gagal",
    {
      schema: {
        params: skemaParamKode,
        body: skemaBodyPilihanGagal,
        response: respons(z.null(), 204),
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      const s = siapkan(reply, req.params.kode);
      if (!s) return reply;
      await s.layanan.ubahPilihanGagal(sesi.akunId, s.kode, req.body.pilihan);
      return reply.code(204).send(null);
    },
  );

  r.put(
    "/api/grup/:kode/tujuan",
    {
      schema: {
        params: skemaParamKode,
        body: skemaBodyTujuan,
        response: respons(z.null(), 204),
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      const s = siapkan(reply, req.params.kode);
      if (!s) return reply;
      await s.layanan.ubahTujuan(sesi.akunId, s.kode, keTujuan(req.body.tujuan));
      return reply.code(204).send(null);
    },
  );

  r.put(
    "/api/grup/:kode/siap",
    {
      schema: { params: skemaParamKode, body: skemaBodySiap, response: respons(z.null(), 204) },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      const s = siapkan(reply, req.params.kode);
      if (!s) return reply;
      await s.layanan.ubahSiap(
        sesi.akunId,
        s.kode,
        req.body.siap,
        req.body.pakaiSaldo ?? false,
        req.body.totalDilihatRp ?? null,
      );
      return reply.code(204).send(null);
    },
  );

  r.post(
    "/api/grup/:kode/tagihan",
    {
      schema: {
        params: skemaParamKode,
        body: skemaBodyTerbit,
        response: respons(skemaHasilTerbit, 201),
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK_GRUP);
      const s = siapkan(reply, req.params.kode);
      if (!s) return reply;
      const h = await s.layanan.terbitkan(sesi.akunId, s.kode, {
        caraBayar: req.body.caraBayar,
        pakaiSaldo: req.body.pakaiSaldo,
        kunci: req.body.kunciIdempotensi ?? null,
        totalDisetujuiRp: req.body.totalDisetujuiRp ?? null,
      });
      if (!h) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      return reply.code(h.jenis === "BARU" ? 201 : 200).send({
        caraBayar: h.caraBayar,
        ulang: h.jenis === "ULANG",
        jumlahTagihan: h.jumlahTagihan,
        tagihanSaya: h.tagihanSaya.map(keTagihan),
      });
    },
  );

  selesai();
};
