// Rute pesanan individu "Beli sendiri" (F-27, T-051; docs/flow/pembayaran.md §9, §10.2):
//   POST /api/pesanan-individu/pratinjau  { baris, tujuan } → rincian, saldo, slot, ketersediaan COD/Xendit
//   POST /api/pesanan-individu            { baris, tujuan, slotId, metode: XENDIT|COD, pakaiSaldo,
//                                           totalDilihatRp, kunciIdempotensi } → tagihan (201 / 200 ulang)
//   GET  /api/pesanan-individu            pesanan individu akun sesi (20 terbaru)
//   GET  /api/pesanan-individu/:id        satu pesanan (bukan milik → 404)
// Bayar XENDIT lewat rute tagihan T-029 yang sudah ada (`POST /api/tagihan/:id/bayar`). COD: tanpa pembayaran
// gateway; kelayakan (§2, K-31, P-18, K-59) dicek ULANG di dalam transaksi penerbitan.
//
// Di belakang hook autentikasi pembeli T-016c (sesi + CSRF pada mutasi; dibekukan/dihapus 403; tanpa login
// terkonfigurasi 401). `akunId` hanya dari sesi. Body ketat: harga, berat, ongkir, nominal, akunId dari klien
// → 400. Respons `Cache-Control: no-store`, tanpa modal/margin/versi harga/teks alamat. Tidak ada log body.
import {
  GalatCheckout,
  MAKS_BARIS_PESANAN_INDIVIDU,
  MAKS_QTY_BARIS_INDIVIDU,
  POLA_KUNCI_TERBIT,
  type PermintaanPesananIndividu,
} from "@nekat/domain";
import { GalatCodTerbit, type PesananIndividuRingkas } from "@nekat/db";
import type { FastifyReply } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  type FastifyPluginCallbackZod,
} from "fastify-type-provider-zod";
import { z } from "zod";
import { BatasLaju } from "../admin/http-util.js";
import { pesanGalatCheckout, STATUS_GALAT_CHECKOUT } from "../checkout/rute.js";
import { skemaTujuan as skemaTujuanGrup } from "../grup/rute.js";
import { GalatKatalogCheckout } from "../checkout/layanan.js";
import {
  GALAT_BELUM_MASUK,
  hookAutentikasi,
  tolakSemuaSampaiT016,
  type AutentikasiPembeli,
} from "../pembeli/autentikasi.js";
import type { LayananPesananIndividu } from "./layanan.js";

export interface BatasPesananIndividu {
  readonly permintaanPerAkunPerMenit: number;
  readonly terbitPerAkunPerMenit: number;
}

export const BATAS_PESANAN_INDIVIDU_BAWAAN: BatasPesananIndividu = {
  permintaanPerAkunPerMenit: 60,
  terbitPerAkunPerMenit: 10,
};

export interface OpsiRutePesananIndividu {
  /** null = DB/katalog/kunci versi harga belum dikonfigurasi (503 setelah lolos autentikasi). */
  readonly layanan: LayananPesananIndividu | null;
  readonly autentikasi?: AutentikasiPembeli;
  readonly batas?: Partial<BatasPesananIndividu>;
}

const GALAT = {
  INPUT_TIDAK_VALID: { kode: "INPUT_TIDAK_VALID", pesan: "Permintaan tidak valid." },
  BELUM_SIAP: {
    kode: "PESANAN_BELUM_SIAP",
    pesan: "Beli sendiri belum tersedia. Coba lagi nanti.",
  },
  KATALOG: {
    kode: "KATALOG_TIDAK_TERSEDIA",
    pesan: "Harga & stok sedang dicek. Coba lagi sebentar lagi.",
  },
  TIDAK_DITEMUKAN: { kode: "PESANAN_TIDAK_DITEMUKAN", pesan: "Pesanan tidak ditemukan." },
  SIBUK: { kode: "SIBUK", pesan: "Sedang ramai. Coba lagi beberapa detik lagi." },
  TERLALU_SERING: {
    kode: "TERLALU_SERING",
    pesan: "Terlalu banyak permintaan. Coba lagi sebentar lagi.",
  },
  INTERNAL: { kode: "INTERNAL", pesan: "Terjadi kesalahan. Coba lagi nanti." },
} as const;

const STATUS_COD: Record<GalatCodTerbit["kode"], 403 | 409 | 422> = {
  COD_TIDAK_UNTUK_GRUP: 422,
  AKUN_DIBEKUKAN: 403,
  COD_TIDAK_LAYAK: 403,
  COD_HANYA_ANTAR_RUMAH: 422,
  COD_BELUM_DIKONFIGURASI: 422,
  COD_MELEBIHI_BATAS: 422,
  // CD-10: masih ada pesanan COD terbuka (konflik status, bukan isian salah).
  COD_MASIH_ADA_TERBUKA: 409,
  NOMINAL_TIDAK_VALID: 422,
};

// ---- Skema masukan (ketat) ----

const skemaBaris = z
  .array(
    z.strictObject({
      satuanJualId: z.uuid(),
      qty: z.number().int().min(1).max(MAKS_QTY_BARIS_INDIVIDU),
    }),
  )
  .min(1)
  .max(MAKS_BARIS_PESANAN_INDIVIDU);
// Sama dengan rute grup (LG-01): alamat milik sesi, drop point per id, atau kode drop point dari GET /api/zona.
const skemaTujuan = skemaTujuanGrup;
const skemaBodyPratinjau = z.strictObject({ baris: skemaBaris, tujuan: skemaTujuan });
const skemaBodyTerbit = z.strictObject({
  baris: skemaBaris,
  tujuan: skemaTujuan,
  slotId: z.uuid(),
  metode: z.enum(["XENDIT", "COD"]),
  pakaiSaldo: z.boolean(),
  /** Probe R4: total (sebelum saldo) yang dilihat di pratinjau — batas persetujuan, bukan dasar nominal. */
  totalDilihatRp: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  kunciIdempotensi: z.string().regex(POLA_KUNCI_TERBIT),
});
const skemaParamId = z.object({ id: z.uuid() });

// ---- Skema respons ----

const rp = z.number().int().nonnegative();
const skemaGalat = z.object({
  kode: z.string(),
  pesan: z.string(),
  rincian: z
    .object({
      satuanJualIds: z.array(z.string()).optional(),
      jumlah: z.number().int().optional(),
      kodeOngkir: z.string().optional(),
      totalTerbaruRp: z.number().int().optional(),
      batasRp: z.number().int().optional(),
    })
    .optional(),
});
const skemaSlot = z.object({
  id: z.string(),
  tanggal: z.string(),
  mulai: z.string(),
  selesai: z.string(),
  cutOffPada: z.string(),
});
const skemaPratinjau = z.object({
  tujuan: z.object({
    caraKirim: z.enum(["ANTAR_RUMAH", "DROP_POINT"]),
    label: z.string().nullable(),
    /** AL-02: zona tujuan punya ongkir minimum → antar rumah boleh dipilih (false = hanya drop point). */
    antarRumahTersedia: z.boolean(),
  }),
  rincian: z
    .object({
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
      subtotalBarangRp: rp,
      ongkirRp: rp,
      biayaAdminRp: rp,
      /** CD-07: diskon (total) & subsidi gratis ongkir tampil terpisah dari harga barang (DS-11b). */
      potonganRp: rp,
      subsidiOngkirRp: rp,
      totalRp: rp,
      ppn: z.object({ status: z.enum(["BEBAS_PPN", "MENUNGGU_KONSULTAN"]) }),
      gratisOngkir: z.object({
        status: z.enum(["BERLAKU", "TIDAK_BERLAKU", "TIDAK_MEMENUHI_SYARAT"]),
        alasan: z.array(z.object({ kode: z.string(), pesan: z.string() })),
        jalanKeluar: z.array(z.enum(["AMBIL_DI_DROP_POINT", "BAYAR_ONGKIR_NORMAL"])),
      }),
    })
    .nullable(),
  masalah: skemaGalat.nullable(),
  saldo: z.object({ tersediaRp: rp }),
  slot: z.array(skemaSlot),
  metode: z.object({
    xendit: z.object({ tersedia: z.boolean() }),
    cod: z.object({
      tersedia: z.boolean(),
      kode: z.string().nullable(),
      pesan: z.string().nullable(),
      batasRp: rp.nullable(),
    }),
  }),
});
const skemaPesanan = z.object({
  invoiceId: z.string(),
  nomor: z.string(),
  status: z.string(),
  metodeBayar: z.enum(["XENDIT", "COD"]),
  caraKirim: z.enum(["ANTAR_RUMAH", "DROP_POINT"]),
  totalRp: rp,
  ongkirRp: rp,
  potonganRp: rp,
  subsidiOngkirRp: rp,
  saldoDipakaiRp: rp,
  sisaBayarRp: rp,
  diterbitkanPada: z.string(),
  kedaluwarsaPada: z.string().nullable(),
  lunasPada: z.string().nullable(),
  slot: skemaSlot,
  // T-053a: status paket individu (T-052c); null = belum dikemas.
  paket: z
    .object({
      status: z.enum([
        "DIKEMAS",
        "DIKIRIM",
        "SIAP_DIAMBIL",
        "DITERIMA",
        "TIDAK_DIAMBIL",
        "KEMBALI",
      ]),
      dikemasPada: z.string(),
      dikirimPada: z.string().nullable(),
      siapDiambilPada: z.string().nullable(),
      diterimaPada: z.string().nullable(),
      tidakDiambilPada: z.string().nullable(),
      // T-063 IND-05: barang kembali ke gudang.
      kembaliPada: z.string().nullable(),
    })
    .nullable(),
  // T-063: jadwal ulang antar (IND-04) & batal karena slot dibatalkan NEKAT (IND-08).
  jumlahJadwalUlang: z.number().int().nonnegative(),
  // T-063 IND-08 SLOT_BATAL; T-072 K-54 ADMIN_COD (batal manual NEKAT; alasan internal tidak dikirim).
  alasanBatal: z.enum(["SLOT_BATAL", "ADMIN_COD"]).nullable(),
  baris: z.array(
    z.object({
      nama: z.string(),
      qty: z.number().int().positive(),
      hargaRp: rp,
      subtotalRp: rp,
      dibatalkan: z.boolean(),
    }),
  ),
});
const skemaHasilTerbit = z.object({ ulang: z.boolean(), pesanan: skemaPesanan });

/**
 * Pesan galat checkout yang bertema grup ("keranjang grup", "anggota") diganti untuk alur beli sendiri. Nama
 * barang diambil klien dari `rincian.satuanJualIds` (keranjangnya sendiri).
 */
const PESAN_INDIVIDU: Partial<Record<GalatCheckout["kode"], string>> = {
  SLOT_DITUTUP: "Jadwal kirim yang kamu pilih sudah ditutup. Pilih jadwal lain.",
  MELEWATI_BATAS_TERBIT:
    "Jadwal kirim ini sudah terlalu dekat untuk dibayar tepat waktu. Pilih jadwal berikutnya.",
  PRODUK_TIDAK_TAYANG:
    "Ada barang di keranjangmu yang tidak bisa dibeli sendiri saat ini. Hapus barang itu dari keranjang.",
  STOK_KURANG: "Stok beberapa barang tidak cukup. Kurangi jumlahnya di keranjang lalu coba lagi.",
  ONGKIR_TIDAK_TERSEDIA: "Ongkir antar ke rumah belum bisa dihitung. Pilih ambil di drop point.",
  CHECKOUT_BERUBAH: "Harga atau ongkir baru saja berubah. Periksa rincian terbaru lalu coba lagi.",
  SLOT_PENUH: "Jadwal kirim ini sudah penuh. Pilih jadwal lain atau kurangi jumlah barang.",
  BERAT_BELUM_DIISI:
    "Berat beberapa barang belum tercatat, jadi belum bisa dikirim di jadwal ini (muatannya dibatasi). Pilih jadwal lain atau hapus barang itu dari keranjang.",
};
const pesanIndividu = (g: GalatCheckout) =>
  g.kode === "ONGKIR_TIDAK_TERSEDIA" && g.rincian.kodeOngkir === "ONGKIR_MINIMUM_KOSONG"
    ? pesanGalatCheckout(g)
    : (PESAN_INDIVIDU[g.kode] ?? g.message);

const iso = (d: Date | null) => (d === null ? null : d.toISOString());
const keSlot = (s: PesananIndividuRingkas["slot"]) => ({
  ...s,
  cutOffPada: s.cutOffPada.toISOString(),
});
const kePesanan = (p: PesananIndividuRingkas) => ({
  ...p,
  diterbitkanPada: p.diterbitkanPada.toISOString(),
  kedaluwarsaPada: iso(p.kedaluwarsaPada),
  lunasPada: iso(p.lunasPada),
  slot: keSlot(p.slot),
  paket:
    p.paket === null
      ? null
      : {
          status: p.paket.status,
          dikemasPada: p.paket.dikemasPada.toISOString(),
          dikirimPada: iso(p.paket.dikirimPada),
          siapDiambilPada: iso(p.paket.siapDiambilPada),
          diterimaPada: iso(p.paket.diterimaPada),
          tidakDiambilPada: iso(p.paket.tidakDiambilPada),
          kembaliPada: iso(p.paket.kembaliPada),
        },
  alasanBatal:
    p.alasanBatal === "SLOT_BATAL" || p.alasanBatal === "ADMIN_COD" ? p.alasanBatal : null,
  baris: p.baris.map((b) => ({ ...b })),
});

function kodePg(err: unknown): string | null {
  let e: unknown = err;
  for (let i = 0; i < 4 && typeof e === "object" && e !== null; i++) {
    const kode = (e as { code?: unknown }).code;
    if (typeof kode === "string" && /^[0-9A-Z]{5}$/.test(kode)) return kode;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

export const rutePesananIndividu: FastifyPluginCallbackZod<OpsiRutePesananIndividu> = (
  r,
  opsi,
  selesai,
) => {
  const b: BatasPesananIndividu = { ...BATAS_PESANAN_INDIVIDU_BAWAAN, ...opsi.batas };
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
        .send({ kode: err.kode, pesan: pesanIndividu(err), rincian: err.rincian });
    }
    if (err instanceof GalatCodTerbit) {
      return reply.code(STATUS_COD[err.kode]).send({
        kode: err.kode,
        pesan: err.message,
        rincian: err.batasRp === null ? {} : { batasRp: err.batasRp },
      });
    }
    if (err instanceof GalatKatalogCheckout) {
      req.log.error({ galat: "GalatKatalogCheckout" }, "pesanan individu: snapshot katalog gagal");
      return reply.code(503).send(GALAT.KATALOG);
    }
    const pg = kodePg(err);
    if (pg === "55P03" || pg === "57014" || pg === "40P01" || pg === "40001") {
      req.log.warn({ kodePg: pg }, "pesanan individu: batas waktu / konflik database");
      return reply.code(503).header("retry-after", "2").send(GALAT.SIBUK);
    }
    const kodeStatus = (err as { statusCode?: unknown }).statusCode;
    if (typeof kodeStatus === "number" && kodeStatus >= 400 && kodeStatus < 500) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    req.log.error(
      { galat: err instanceof Error ? err.name : "unknown", kodePg: pg },
      "pesanan individu: galat tak terduga",
    );
    return reply.code(500).send(GALAT.INTERNAL);
  });

  r.addHook("onRequest", hookAutentikasi(opsi.autentikasi ?? tolakSemuaSampaiT016));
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
    if (
      req.method === "POST" &&
      req.routeOptions.url === "/api/pesanan-individu" &&
      !batasTerbit.ambil(k)
    ) {
      return tolak(reply, batasTerbit, k);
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
    422: skemaGalat,
    429: skemaGalat,
    503: skemaGalat,
  });

  r.post(
    "/api/pesanan-individu/pratinjau",
    { schema: { body: skemaBodyPratinjau, response: respons(skemaPratinjau) } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      const h = await opsi.layanan.pratinjau(sesi.akunId, req.body);
      const s = h.susun;
      return {
        tujuan: h.tujuan,
        rincian: s.ok
          ? {
              baris: s.rencana.baris.map((x) => ({
                satuanJualId: x.satuanJualId,
                nama: x.namaSnapshot,
                qty: x.qty,
                hargaRp: x.hargaRp,
                jenisHarga: x.jenisHarga,
                subtotalRp: x.nilaiRp,
              })),
              subtotalBarangRp: s.rencana.subtotalBarangRp,
              ongkirRp: s.rencana.ongkirRp,
              biayaAdminRp: s.rencana.biayaAdminRp,
              potonganRp: s.rencana.potonganRp,
              subsidiOngkirRp: s.rencana.subsidiOngkirRp,
              totalRp: s.rencana.totalRp,
              ppn: { status: s.rencana.statusPpn },
              gratisOngkir: {
                status: s.rencana.gratisOngkir.status,
                alasan: s.rencana.gratisOngkir.alasan.map((a) => ({
                  kode: a.kode,
                  pesan: a.pesan,
                })),
                jalanKeluar: [...s.rencana.gratisOngkir.jalanKeluar],
              },
            }
          : null,
        masalah: s.ok
          ? null
          : { kode: s.galat.kode, pesan: pesanIndividu(s.galat), rincian: s.galat.rincian },
        saldo: { tersediaRp: h.saldoRp },
        slot: h.slot.map(keSlot),
        metode: { xendit: { tersedia: h.xenditTersedia }, cod: h.cod },
      };
    },
  );

  r.post(
    "/api/pesanan-individu",
    { schema: { body: skemaBodyTerbit, response: respons(skemaHasilTerbit, 201) } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      const x = req.body;
      const permintaan: PermintaanPesananIndividu = {
        baris: x.baris,
        tujuan: x.tujuan,
        slotId: x.slotId,
        metode: x.metode,
        pakaiSaldo: x.pakaiSaldo,
      };
      const h = await opsi.layanan.terbitkan(
        sesi.akunId,
        permintaan,
        x.kunciIdempotensi,
        x.totalDilihatRp,
      );
      return reply
        .code(h.jenis === "BARU" ? 201 : 200)
        .send({ ulang: h.jenis === "ULANG", pesanan: kePesanan(h.pesanan) });
    },
  );

  r.get(
    "/api/pesanan-individu",
    { schema: { response: respons(z.object({ pesanan: z.array(skemaPesanan) })) } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      return { pesanan: (await opsi.layanan.daftar(sesi.akunId)).map(kePesanan) };
    },
  );

  r.get(
    "/api/pesanan-individu/:id",
    { schema: { params: skemaParamId, response: respons(skemaPesanan) } },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.layanan) return reply.code(503).send(GALAT.BELUM_SIAP);
      const p = await opsi.layanan.detail(req.params.id, sesi.akunId);
      if (!p) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      return kePesanan(p);
    },
  );

  selesai();
};
