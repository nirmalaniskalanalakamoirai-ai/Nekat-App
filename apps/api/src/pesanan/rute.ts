// Rute status pesanan pembeli (T-035, T-007 H-11):
//   GET /api/pesanan       → daftar pesanan milik akun sesi (terbaru dulu, maks 100)
//   GET /api/pesanan/:id   → detail satu pesanan (`peserta_grup.id`) milik akun sesi
// AUTENTIKASI: `hookAutentikasi` bersama (sesi login OTP T-016). `akunId` HANYA dari sesi. Pesanan akun lain
// dan id yang tidak ada → 404 yang SAMA (tanpa IDOR, tanpa membedakan). Tanpa PII anggota lain (K-32):
// repo tidak membaca nama/HP/alamat; nominal tagihan hanya untuk pembayarnya. `Cache-Control: no-store`.
import type { BarisPesananMentah, DetailPesananMentah, RepoStatusPesanan } from "@nekat/db";
import { statusPesanan } from "@nekat/domain";
import {
  keRupiah,
  daftarPesananSchema,
  detailPesananSchema,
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
} as const;

function ringkas(b: BarisPesananMentah, sekarang: Date) {
  const inv = b.invoice;
  const s = statusPesanan({
    statusGrup: b.statusGrup,
    statusPeserta: b.statusPeserta,
    caraKirim: b.caraKirim,
    statusTagihan: inv?.status ?? null,
    sayaPembayar: inv?.sayaPembayar ?? false,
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

export function keDetailPesanan(d: DetailPesananMentah, sekarang: Date): DetailPesanan {
  const { ringkasan, langkah, status } = ringkas(d, sekarang);
  const inv = d.invoice;
  const saya = inv?.sayaPembayar ?? false;
  return {
    ringkasan,
    caraBayar: d.caraBayar,
    caraKirim: d.caraKirim === "ANTAR_RUMAH" || d.caraKirim === "DROP_POINT" ? d.caraKirim : null,
    namaDropPoint: d.caraKirim === "DROP_POINT" ? d.namaDropPoint : null,
    kirimDialihkan: d.kirimDialihkan,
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
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) {
        return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      }
      const d = await opsi.repo.detail(sesi.akunId, id);
      if (!d) return reply.code(404).send(GALAT.TIDAK_DITEMUKAN);
      return reply.send(keDetailPesanan(d, jam()));
    },
  );
  selesai();
};
