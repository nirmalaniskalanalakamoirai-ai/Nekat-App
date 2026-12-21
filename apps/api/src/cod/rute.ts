// Rute status COD pembeli (T-034; docs/flow/pembayaran.md §10, §13 "COD layak"):
//   GET /api/cod/saya → { tersedia, batasRp }
// Hanya untuk TAMPILAN: opsi "Bayar di tempat" ditampilkan bila `tersedia`. Penerbitan pesanan COD selalu
// mengulang cek di dalam transaksi (`cekKelayakanCodDalamTx`, @nekat/db) — respons ini tidak pernah cukup.
// Akun yang belum layak hanya menerima `tersedia: false` (tanpa hitungan minggu, alasan, atau batas).
//
// AUTENTIKASI (T-016c): `hookAutentikasi` bersama; tanpa login terkonfigurasi → 401 (gagal tertutup); akun
// dibekukan/dihapus → 403. `akunId` hanya dari sesi (tidak ada parameter akun).
import type { RepoCodPembeli } from "@nekat/db";
import { statusCodSayaSchema } from "@nekat/shared";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";
import {
  hookAutentikasi,
  tolakSemuaSampaiT016,
  type AutentikasiPembeli,
} from "../pembeli/autentikasi.js";

export interface OpsiRuteCod {
  /** null = DB belum dikonfigurasi (503 setelah lolos autentikasi). */
  readonly repo: RepoCodPembeli | null;
  readonly autentikasi?: AutentikasiPembeli;
}

const GALAT = {
  BELUM_MASUK: { kode: "BELUM_MASUK", pesan: "Silakan masuk dulu." },
  BELUM_SIAP: {
    kode: "COD_BELUM_SIAP",
    pesan: "Status bayar di tempat belum bisa dicek. Coba lagi nanti.",
  },
  INTERNAL: { kode: "INTERNAL", pesan: "Terjadi kesalahan. Coba lagi nanti." },
} as const;

const skemaGalat = z.object({ kode: z.string(), pesan: z.string() });

export const ruteCod: FastifyPluginCallbackZod<OpsiRuteCod> = (r, opsi, selesai) => {
  r.setErrorHandler((err, req, reply) => {
    req.log.error({ galat: err instanceof Error ? err.name : "unknown" }, "cod: galat tak terduga");
    return reply.code(500).send(GALAT.INTERNAL);
  });
  r.addHook(
    "onRequest",
    hookAutentikasi(opsi.autentikasi ?? tolakSemuaSampaiT016, GALAT.BELUM_MASUK),
  );
  r.addHook("onSend", async (_req, reply) => {
    void reply.header("cache-control", "no-store");
  });

  r.get(
    "/api/cod/saya",
    {
      schema: {
        response: { 200: statusCodSayaSchema, 401: skemaGalat, 403: skemaGalat, 503: skemaGalat },
      },
    },
    async (req, reply) => {
      const sesi = req.akunSesi;
      if (!sesi) return reply.code(401).send(GALAT.BELUM_MASUK);
      if (!opsi.repo) return reply.code(503).send(GALAT.BELUM_SIAP);
      return opsi.repo.statusSaya(sesi.akunId);
    },
  );

  selesai();
};
