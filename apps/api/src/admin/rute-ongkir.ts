// Rute panel admin armada & tarif ongkir (T-031), didaftarkan DI DALAM plugin `ruteAdmin` sehingga
// mewarisi semua lapis T-036: sesi penuh ber-TOTP (H9), CSRF untuk mutasi, origin, batas laju, RBAC.
//   GET   /api/admin/ongkir                       daftar armada + versi tarif ADMIN yang berlaku
//   PATCH /api/admin/ongkir/armada/:kode          kapasitas / aktif (kunci optimistik `versiSebelum`)
//   POST  /api/admin/ongkir/armada/:kode/tarif    versi tarif baru (append-only, kunci `tarifIdSebelum`)
//
// Izin `ongkir.ubah` (seed T-013). Alasan WAJIB. Setiap perubahan → log_admin + log_audit (repo).
// Field boleh dikosongkan (null = belum diatur) selama armada nonaktif. TIDAK ada angka bawaan:
// isian kosong dikirim sebagai null, bukan diganti 0.
import type { KonteksLog, RepoAdminOngkir } from "@nekat/db";
import { BATAS_TEKNIS_ONGKIR, IZIN, tarifLengkap } from "@nekat/domain";
import type { FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";

type Router = Parameters<FastifyPluginCallbackZod>[0];

export interface DepRuteOngkirAdmin {
  readonly ongkir: RepoAdminOngkir | null;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
}

const GALAT_BELUM_SIAP = {
  kode: "ONGKIR_ADMIN_BELUM_SIAP",
  pesan: "Pengaturan ongkir belum tersedia di server ini.",
} as const;

const kodeArmada = z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/);
const alasanWajib = z.string().trim().min(3).max(500);
const kapasitas = z.number().int().min(1).max(BATAS_TEKNIS_ONGKIR.kapasitasGramMaks);
const tarifRp = z.number().int().min(0).max(BATAS_TEKNIS_ONGKIR.tarifRpMaks).nullable();

const skemaUbahArmada = z
  .strictObject({
    kapasitasGram: kapasitas.nullable().optional(),
    aktif: z.boolean().optional(),
    /** `versi` armada yang sedang dilihat admin (kunci optimistik, tahan ABA). */
    versiSebelum: z.string().regex(/^\d{1,20}$/),
    alasan: alasanWajib,
  })
  .refine((b) => b.kapasitasGram !== undefined || b.aktif !== undefined, {
    message: "Tidak ada isian yang diubah",
    path: ["kapasitasGram"],
  });

// Ketiga tarif WAJIB dikirim (null = kosong / belum diatur) agar "lupa kirim" tidak menjadi "kosong".
const skemaTarif = z.strictObject({
  tarifDasarRp: tarifRp,
  tarifPerKgRp: tarifRp,
  tarifPerKmRp: tarifRp,
  tarifIdSebelum: z.uuid().nullable(),
  alasan: alasanWajib,
});

const skemaDaftar = z.object({
  armada: z.array(
    z.object({
      kode: z.string(),
      nama: z.string(),
      kapasitasGram: z.number().int().nullable(),
      aktif: z.boolean(),
      diubahPada: z.string(),
      versi: z.string(),
      tarif: z
        .object({
          id: z.string(),
          tarifDasarRp: z.number().int().nullable(),
          tarifPerKgRp: z.number().int().nullable(),
          tarifPerKmRp: z.number().int().nullable(),
          berlakuMulai: z.string(),
          sumber: z.string(),
        })
        .nullable(),
      /** Aktif + kapasitas + tarif lengkap → dipakai kalkulator. */
      siapDipakai: z.boolean(),
    }),
  ),
  batas: z.object({ kapasitasGramMaks: z.number(), tarifRpMaks: z.number() }),
});

export function daftarRuteOngkirAdmin(r: Router, dep: DepRuteOngkirAdmin): void {
  const O = IZIN.ONGKIR_UBAH;
  const repo = (): RepoAdminOngkir | null => dep.ongkir;

  r.get(
    "/ongkir",
    {
      config: { izinAdmin: O },
      schema: {
        response: { 200: skemaDaftar, 503: z.object({ kode: z.string(), pesan: z.string() }) },
      },
    },
    async (_req, reply) => {
      const o = repo();
      if (!o) return reply.code(503).send(GALAT_BELUM_SIAP);
      const daftar = await o.daftarArmada();
      return {
        armada: daftar.map((a) => ({
          kode: a.kode,
          nama: a.nama,
          kapasitasGram: a.kapasitasGram,
          aktif: a.aktif,
          diubahPada: a.diubahPada.toISOString(),
          versi: a.versi,
          tarif: a.tarif && {
            id: a.tarif.id,
            tarifDasarRp: a.tarif.dasarRp,
            tarifPerKgRp: a.tarif.perKgRp,
            tarifPerKmRp: a.tarif.perKmRp,
            berlakuMulai: a.tarif.berlakuMulai.toISOString(),
            sumber: a.tarif.sumber,
          },
          siapDipakai: a.aktif && a.kapasitasGram !== null && tarifLengkap(a.tarif),
        })),
        batas: { ...BATAS_TEKNIS_ONGKIR },
      };
    },
  );

  r.patch(
    "/ongkir/armada/:kode",
    {
      config: { izinAdmin: O },
      schema: { params: z.object({ kode: kodeArmada }), body: skemaUbahArmada },
    },
    async (req, reply) => {
      const o = repo();
      if (!o) return reply.code(503).send(GALAT_BELUM_SIAP);
      const b = req.body;
      await o.ubahArmada(
        req.params.kode,
        {
          ...(b.kapasitasGram !== undefined ? { kapasitasGram: b.kapasitasGram } : {}),
          ...(b.aktif !== undefined ? { aktif: b.aktif } : {}),
        },
        b.versiSebelum,
        dep.konteks(req, O, b.alasan),
      );
      return reply.code(204).send();
    },
  );

  r.post(
    "/ongkir/armada/:kode/tarif",
    {
      config: { izinAdmin: O },
      schema: { params: z.object({ kode: kodeArmada }), body: skemaTarif },
    },
    async (req, reply) => {
      const o = repo();
      if (!o) return reply.code(503).send(GALAT_BELUM_SIAP);
      const b = req.body;
      const id = await o.simpanTarif(
        req.params.kode,
        { dasarRp: b.tarifDasarRp, perKgRp: b.tarifPerKgRp, perKmRp: b.tarifPerKmRp },
        b.tarifIdSebelum,
        dep.konteks(req, O, b.alasan),
      );
      return reply.code(201).send({ id });
    },
  );
}
