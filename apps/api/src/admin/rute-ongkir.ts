// Rute panel admin armada & tarif ongkir (T-031), didaftarkan DI DALAM plugin `ruteAdmin` sehingga
// mewarisi semua lapis T-036: sesi penuh ber-TOTP (H9), CSRF untuk mutasi, origin, batas laju, RBAC.
//   GET   /api/admin/ongkir                       daftar armada + versi tarif ADMIN yang berlaku
//   PATCH /api/admin/ongkir/armada/:kode          kapasitas / aktif (kunci optimistik `versiSebelum`) + TOTP
//   POST  /api/admin/ongkir/armada/:kode/tarif    versi tarif baru (append-only, kunci `tarifIdSebelum`) + TOTP
//   PATCH /api/admin/ongkir/zona/:kode            T-071 AL-02: ongkir minimum antar rumah zona (angka PEMILIK;
//                                                 null = kosong → antar rumah zona itu nonaktif) + TOTP
//
// Izin `ongkir.ubah` (seed T-013). Alasan WAJIB. Setiap perubahan → log_admin + log_audit (repo).
// T-057 (CWE-308): mutasi WAJIB TOTP ulang sekali pakai `kodeTotp`; prasyarat (armada ada, versi/tarif
// cocok, ada perubahan) dicek SEBELUM kode TOTP dipakai, repo mengulang di bawah kunci baris.
// Field boleh dikosongkan (null = belum diatur) selama armada nonaktif. TIDAK ada angka bawaan:
// isian kosong dikirim sebagai null, bukan diganti 0.
import { GalatRepoAdmin, type ArmadaAdmin, type KonteksLog, type RepoAdminOngkir } from "@nekat/db";
import { BATAS_TEKNIS_ONGKIR, cekKeadaanArmadaAdmin, IZIN, tarifLengkap } from "@nekat/domain";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";

type Router = Parameters<FastifyPluginCallbackZod>[0];

export interface DepRuteOngkirAdmin {
  readonly ongkir: RepoAdminOngkir | null;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
  /** TOTP ulang per mutasi (T-057); false = kode salah / sudah dipakai / akun terkunci. */
  readonly verifikasiTotp: (req: FastifyRequest, kode: string) => Promise<boolean>;
}

const GALAT_TOTP = {
  kode: "TOTP_TIDAK_VALID",
  pesan:
    "Kode authenticator salah atau sudah dipakai. Tunggu kode berikutnya (30 detik) lalu coba lagi.",
} as const;

const GALAT_BELUM_SIAP = {
  kode: "ONGKIR_ADMIN_BELUM_SIAP",
  pesan: "Pengaturan ongkir belum tersedia di server ini.",
} as const;

const kodeArmada = z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/);
const alasanWajib = z.string().trim().min(3).max(500);
const kodeTotp = z.string().regex(/^\d{6}$/);
const kapasitas = z.number().int().min(1).max(BATAS_TEKNIS_ONGKIR.kapasitasGramMaks);
const tarifRp = z.number().int().min(0).max(BATAS_TEKNIS_ONGKIR.tarifRpMaks).nullable();

const skemaUbahArmada = z
  .strictObject({
    kapasitasGram: kapasitas.nullable().optional(),
    aktif: z.boolean().optional(),
    /** `versi` armada yang sedang dilihat admin (kunci optimistik, tahan ABA). */
    versiSebelum: z.string().regex(/^\d{1,20}$/),
    alasan: alasanWajib,
    kodeTotp,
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
  kodeTotp,
});

const kodeZona = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

// AL-02: angka pemilik; null = kosongkan (antar rumah zona itu nonaktif). Wajib dikirim (tanpa bawaan).
const skemaUbahZona = z.strictObject({
  ongkirMinimumRp: z.number().int().min(0).max(BATAS_TEKNIS_ONGKIR.tarifRpMaks).nullable(),
  versiSebelum: z.string().regex(/^\d{1,20}$/),
  alasan: alasanWajib,
  kodeTotp,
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
  /** AL-02: ongkir minimum antar rumah per zona (null = belum diisi → antar rumah zona itu nonaktif). */
  zona: z.array(
    z.object({
      kode: z.string(),
      namaKelurahan: z.string(),
      aktif: z.boolean(),
      ongkirMinimumRp: z.number().int().nullable(),
      versi: z.string(),
    }),
  ),
  batas: z.object({ kapasitasGramMaks: z.number(), tarifRpMaks: z.number() }),
});

export function daftarRuteOngkirAdmin(r: Router, dep: DepRuteOngkirAdmin): void {
  const O = IZIN.ONGKIR_UBAH;
  const repo = (): RepoAdminOngkir | null => dep.ongkir;

  async function armadaAda(o: RepoAdminOngkir, kode: string): Promise<ArmadaAdmin> {
    const a = (await o.daftarArmada()).find((x) => x.kode === kode);
    if (!a) throw new GalatRepoAdmin("TIDAK_ADA", "Armada tidak ditemukan.");
    return a;
  }
  /** TOTP ulang; false = balasan 403 sudah dikirim. Dipanggil SETELAH semua prasyarat lolos. */
  async function totpLolos(req: FastifyRequest, reply: FastifyReply, kode: string) {
    if (await dep.verifikasiTotp(req, kode)) return true;
    void reply.code(403).send(GALAT_TOTP);
    return false;
  }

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
        zona: await o.daftarZonaOngkir(),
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
      // Prasyarat sebelum TOTP dipakai (repo mengulang di bawah kunci baris).
      const a = await armadaAda(o, req.params.kode);
      if (a.versi !== b.versiSebelum) {
        throw new GalatRepoAdmin(
          "KONFLIK",
          "Armada sudah diubah orang lain. Muat ulang lalu coba lagi.",
        );
      }
      if (
        (b.kapasitasGram === undefined || b.kapasitasGram === a.kapasitasGram) &&
        (b.aktif === undefined || b.aktif === a.aktif)
      ) {
        throw new GalatRepoAdmin("DITOLAK", "Tidak ada perubahan.");
      }
      const keadaan = cekKeadaanArmadaAdmin({
        kapasitasGram: b.kapasitasGram !== undefined ? b.kapasitasGram : a.kapasitasGram,
        aktif: b.aktif ?? a.aktif,
        tarif: a.tarif,
      });
      if (!keadaan.ok) throw new GalatRepoAdmin("DITOLAK", keadaan.alasan);
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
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

  r.patch(
    "/ongkir/zona/:kode",
    {
      config: { izinAdmin: O },
      schema: { params: z.object({ kode: kodeZona }), body: skemaUbahZona },
    },
    async (req, reply) => {
      const o = repo();
      if (!o) return reply.code(503).send(GALAT_BELUM_SIAP);
      const b = req.body;
      // Prasyarat sebelum TOTP dipakai (repo mengulang di bawah kunci baris).
      const z0 = (await o.daftarZonaOngkir()).find((x) => x.kode === req.params.kode);
      if (!z0) throw new GalatRepoAdmin("TIDAK_ADA", "Zona tidak ditemukan.");
      if (z0.versi !== b.versiSebelum) {
        throw new GalatRepoAdmin(
          "KONFLIK",
          "Zona sudah diubah orang lain. Muat ulang lalu coba lagi.",
        );
      }
      if (z0.ongkirMinimumRp === b.ongkirMinimumRp) {
        throw new GalatRepoAdmin("DITOLAK", "Tidak ada perubahan.");
      }
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      await o.ubahOngkirMinimumZona(
        req.params.kode,
        b.ongkirMinimumRp,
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
      const a = await armadaAda(o, req.params.kode);
      if ((a.tarif?.id ?? null) !== b.tarifIdSebelum) {
        throw new GalatRepoAdmin(
          "KONFLIK",
          "Tarif sudah diubah orang lain. Muat ulang lalu coba lagi.",
        );
      }
      if (
        a.tarif?.dasarRp === b.tarifDasarRp &&
        a.tarif.perKgRp === b.tarifPerKgRp &&
        a.tarif.perKmRp === b.tarifPerKmRp
      ) {
        throw new GalatRepoAdmin("DITOLAK", "Tarif sama dengan yang sedang berlaku.");
      }
      if (
        !a.tarif &&
        b.tarifDasarRp === null &&
        b.tarifPerKgRp === null &&
        b.tarifPerKmRp === null
      ) {
        throw new GalatRepoAdmin("DITOLAK", "Tidak ada perubahan: semua tarif masih kosong.");
      }
      const keadaan = cekKeadaanArmadaAdmin({
        aktif: a.aktif,
        kapasitasGram: a.kapasitasGram,
        tarif: { dasarRp: b.tarifDasarRp, perKgRp: b.tarifPerKgRp, perKmRp: b.tarifPerKmRp },
      });
      if (!keadaan.ok) throw new GalatRepoAdmin("DITOLAK", keadaan.alasan);
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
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
