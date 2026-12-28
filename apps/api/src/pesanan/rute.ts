// Rute status pesanan pembeli (T-035, T-007 H-11):
//   GET /api/pesanan       → daftar pesanan milik akun sesi (terbaru dulu, maks 100)
//   GET /api/pesanan/:id   → detail satu pesanan (`peserta_grup.id`) milik akun sesi
//   POST /api/pesanan/:id/minta-batal → T-067 (AG-09): anggota minta batal setelah jadwal grup dipindah F-21.
//     CSRF lewat hook autentikasi (mutasi); idempoten (permintaan ulang → 200 hasil yang sama).
// AUTENTIKASI: `hookAutentikasi` bersama (sesi login OTP T-016). `akunId` HANYA dari sesi. Pesanan akun lain
// dan id yang tidak ada → 404 yang SAMA (tanpa IDOR, tanpa membedakan). Tanpa PII anggota lain (K-32):
// repo tidak membaca nama/HP/alamat; nominal tagihan hanya untuk pembayarnya. `Cache-Control: no-store`.
import type {
  BarisPesananMentah,
  DetailPesananMentah,
  KodeTolakMintaBatal,
  RepoMintaBatalAnggota,
  RepoStatusPesanan,
} from "@nekat/db";
import { statusPesanan, TEKS_HALANGAN_MINTA_BATAL } from "@nekat/domain";
import {
  keRupiah,
  daftarPesananSchema,
  detailPesananSchema,
  hasilMintaBatalSchema,
  type DetailPesanan,
  type RingkasanPesanan,
} from "@nekat/shared";
import type { FastifyReply } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  type FastifyPluginCallbackZod,
} from "fastify-type-provider-zod";
import { z } from "zod";
import {
  GALAT_BELUM_MASUK,
  hookAutentikasi,
  tolakSemuaSampaiT016,
  type AutentikasiPembeli,
} from "../pembeli/autentikasi.js";

export interface OpsiRutePesanan {
  /** null = DB belum dikonfigurasi (503 setelah lolos autentikasi). */
  readonly repo: RepoStatusPesanan | null;
  /** T-067: null/tidak ada = minta batal belum dikonfigurasi (503 setelah autentikasi). */
  readonly mintaBatal?: RepoMintaBatalAnggota | null;
  readonly autentikasi?: AutentikasiPembeli;
  readonly jam?: () => Date;
}

/** Batas jumlah pesanan di daftar (paginasi menyusul bila perlu). */
export const BATAS_DAFTAR_PESANAN = 100;

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });
const GALAT = {
  INPUT_TIDAK_VALID: { kode: "INPUT_TIDAK_VALID", pesan: "Permintaan tidak valid." },
  TIDAK_DITEMUKAN: { kode: "PESANAN_TIDAK_DITEMUKAN", pesan: "Pesanan tidak ditemukan." },
  BELUM_SIAP: { kode: "PESANAN_BELUM_SIAP", pesan: "Layanan sedang gangguan. Coba lagi nanti." },
  INTERNAL: { kode: "INTERNAL", pesan: "Terjadi kesalahan. Coba lagi nanti." },
  PERLU_CS: {
    kode: "BATAL_PERLU_CS",
    pesan: "Pembatalan belum bisa diproses otomatis. Hubungi CS NEKAT dan sebutkan pesanan ini.",
  },
  PEMBAYAR_TIDAK_AKTIF: {
    kode: "PEMBAYAR_TIDAK_AKTIF",
    pesan: "Akun pembayar tagihan ini sedang tidak aktif. Hubungi CS NEKAT untuk pembatalan.",
  },
} as const;

/** Galat minta batal (T-067): kode stabil + teks Indonesia. */
export function galatMintaBatal(kode: Exclude<KodeTolakMintaBatal, "TIDAK_DITEMUKAN">): {
  kode: string;
  pesan: string;
} {
  if (kode === "PEMBAYAR_TIDAK_AKTIF") return GALAT.PEMBAYAR_TIDAK_AKTIF;
  return { kode: `BATAL_${kode}`, pesan: TEKS_HALANGAN_MINTA_BATAL[kode] };
}

const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function ringkas(b: BarisPesananMentah, sekarang: Date) {
  const inv = b.invoice;
  const s = statusPesanan({
    statusGrup: b.statusGrup,
    statusPeserta: b.statusPeserta,
    caraKirim: b.caraKirim,
    statusTagihan: inv?.status ?? null,
    sayaPembayar: inv?.sayaPembayar ?? false,
    tidakKebagianStok: b.tidakKebagianStok,
    waktu: {
      grupDibuat: b.grupDibuat,
      tagihanTerbit: b.tagihanDiterbitkanPada,
      lunas: inv?.lunasPada ?? null,
      berhenti: b.berhentiPada,
    },
  });
  const ringkasan: RingkasanPesanan = {
    id: b.pesertaId,
    kelompok: s.kelompok,
    status: s.status,
    peran: b.peran,
    slot: {
      tanggal: b.slotTanggal,
      mulai: b.slotMulai,
      selesai: b.slotSelesai,
      cutOffPada: b.cutOffPada.toISOString(),
    },
    totalRp: inv?.sayaPembayar ? keRupiah(inv.totalRp) : null,
    kedaluwarsaPada:
      s.status === "MENUNGGU_BAYAR" && inv && inv.kedaluwarsaPada.getTime() > sekarang.getTime()
        ? inv.kedaluwarsaPada.toISOString()
        : null,
    bergabungPada: b.bergabungPada.toISOString(),
  };
  return { ringkasan, langkah: s.langkah, status: s.status };
}

function keSlotDipindah(d: DetailPesananMentah): DetailPesanan["slotDipindah"] {
  const s = d.slotDipindah;
  if (!s) return null;
  const batal = s.dibatalkan;
  const dana = batal ? batal.jumlahRp : s.danaRp;
  return {
    dipindahPada: s.dipindahPada.toISOString(),
    batasBatalPada: s.batasPada.toISOString(),
    bisaBatal: batal === null && s.halangan === null && s.danaRp !== null,
    alasanTidakBisa: batal === null && s.halangan ? TEKS_HALANGAN_MINTA_BATAL[s.halangan] : null,
    danaKembaliRp:
      s.sayaPembayar && dana !== null && Number.isSafeInteger(dana) ? keRupiah(dana) : null,
    keSaldoHost: s.pembayarAkunId !== null && !s.sayaPembayar,
    dibatalkanPada: batal ? batal.pada.toISOString() : null,
  };
}

export function keDetailPesanan(d: DetailPesananMentah, sekarang: Date): DetailPesanan {
  const { ringkasan, langkah, status } = ringkas(d, sekarang);
  const inv = d.invoice;
  const saya = inv?.sayaPembayar ?? false;
  return {
    ringkasan,
    caraBayar: d.caraBayar,
    caraKirim: d.caraKirim === "ANTAR_RUMAH" || d.caraKirim === "DROP_POINT" ? d.caraKirim : null,
    namaDropPoint: d.caraKirim === "DROP_POINT" ? d.namaDropPoint : null,
    kodeGrup: status === "MENGUMPULKAN" ? d.kodeGrup : null,
    tagihan: inv
      ? {
          id: saya ? inv.id : null,
          status: inv.status as NonNullable<DetailPesanan["tagihan"]>["status"],
          sayaPembayar: saya,
          totalRp: saya ? keRupiah(inv.totalRp) : null,
          saldoDipakaiRp: saya ? keRupiah(inv.saldoDipakaiRp) : null,
          sisaBayarRp: saya ? keRupiah(inv.sisaBayarRp) : null,
          kedaluwarsaPada: inv.kedaluwarsaPada.toISOString(),
          lunasPada: inv.lunasPada?.toISOString() ?? null,
          bisaDibayar:
            saya &&
            inv.status === "DITERBITKAN" &&
            sekarang.getTime() < inv.kedaluwarsaPada.getTime(),
          statusPembayaran: saya
            ? ((d.statusPembayaran as NonNullable<DetailPesanan["tagihan"]>["statusPembayaran"]) ??
              null)
            : null,
        }
      : null,
    barang: d.barang.filter((x) => x.qty > 0),
    kreditSaldoRp: keRupiah(d.kreditSaldoRp),
    slotDipindah: keSlotDipindah(d),
    langkah: [...langkah],
    waktuServer: sekarang.toISOString(),
  };
}

export const rutePesanan: FastifyPluginCallbackZod<OpsiRutePesanan> = (r, opsi, selesai) => {
  const jam = opsi.jam ?? (() => new Date());

  r.setErrorHandler((err, req, reply) => {
    if (hasZodFastifySchemaValidationErrors(err)) {
      return reply.code(400).send(GALAT.INPUT_TIDAK_VALID);
    }
    req.log.error({ galat: err instanceof Error ? err.name : "unknown" }, "pesanan: galat");
    return reply.code(500).send(GALAT.INTERNAL);
  });
  r.addHook("onRequest", hookAutentikasi(opsi.autentikasi ?? tolakSemuaSampaiT016));
  r.addHook("onSend", async (_req, reply: FastifyReply) => {
    void reply.header("cache-control", "no-store");
  });

  r.get(
    "/api/pesanan",
    {
      schema: {
        response: {
          200: daftarPesananSchema,
          401: skemaGalat,
          403: skemaGalat,
          503: skemaGalat,
        },
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.repo) return reply.code(503).send(GALAT.BELUM_SIAP);
      const sekarang = jam();
      const baris = await opsi.repo.daftar(sesi.akunId, BATAS_DAFTAR_PESANAN);
      return reply.send({
        pesanan: baris.map((b) => ringkas(b, sekarang).ringkasan),
        waktuServer: sekarang.toISOString(),
      });
    },
  );

  r.get(
    "/api/pesanan/:id",
    {
      schema: {
        // id bukan UUID → 404 yang sama (tidak membedakan format salah vs milik orang lain).
        params: z.object({ id: z.string().max(64) }),
        response: {
          200: detailPesananSchema,
          400: skemaGalat,
          401: skemaGalat,
          403: skemaGalat,
          404: skemaGalat,
          503: skemaGalat,
        },
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.repo) return reply.code(503).send(GALAT.BELUM_SIAP);
      const id = req.params.id.toLowerCase();
      if (!POLA_UUID.test(id)) {
        return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      }
      const sekarang = jam();
      const d = await opsi.repo.detail(sesi.akunId, id, sekarang);
      if (!d) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      return reply.send(keDetailPesanan(d, sekarang));
    },
  );

  r.post(
    "/api/pesanan/:id/minta-batal",
    {
      schema: {
        params: z.object({ id: z.string().max(64) }),
        // Tanpa isi: nominal & tujuan dana dihitung server di dalam kunci (tidak pernah dari klien).
        body: z.strictObject({}).optional(),
        response: {
          200: hasilMintaBatalSchema,
          400: skemaGalat,
          401: skemaGalat,
          403: skemaGalat,
          404: skemaGalat,
          409: skemaGalat,
          503: skemaGalat,
        },
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT_BELUM_MASUK);
      if (!opsi.mintaBatal) return reply.code(503).send(GALAT.BELUM_SIAP);
      const id = req.params.id.toLowerCase();
      if (!POLA_UUID.test(id)) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      const h = await opsi.mintaBatal.minta({
        akunId: sesi.akunId,
        pesertaId: id,
        sekarang: jam(),
      });
      if (!h.ok) {
        if (h.kode === "TIDAK_DITEMUKAN") return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
        // Pembayar tidak aktif: status akun pembayar lain tidak dibuka ke anggota (pesan umum CS).
        if (h.kode === "PEMBAYAR_TIDAK_AKTIF" && h.sayaPembayar !== true) {
          return reply.code(409).send(GALAT.PERLU_CS);
        }
        return reply.code(409).send(galatMintaBatal(h.kode));
      }
      // Log hanya kode & id (tanpa nominal/PII).
      req.log.info(
        { pesertaId: id, duplikat: h.duplikat, grupBatal: h.grupBatal },
        "minta batal anggota",
      );
      return reply.send({
        dibatalkan: true as const,
        sudahSebelumnya: h.duplikat,
        danaKembaliRp: h.keSaldoPembayarLain ? null : keRupiah(h.jumlahRp),
        keSaldoHost: h.keSaldoPembayarLain,
        dibatalkanPada: h.dibatalkanPada.toISOString(),
      });
    },
  );
  selesai();
};
