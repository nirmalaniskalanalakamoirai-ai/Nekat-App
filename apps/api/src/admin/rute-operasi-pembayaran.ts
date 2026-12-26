// Rute panel admin operasi pembayaran (T-065; docs/spec/T-065-operasi-pembayaran.md), didaftarkan DI DALAM plugin
// `ruteAdmin` sehingga mewarisi semua lapis T-036: sesi penuh ber-TOTP, CSRF untuk mutasi, Origin /
// Sec-Fetch-Site, JSON, batas laju, izin per rute.
//   GET  /api/admin/tinjauan/:id/operasi                         detail + rencana + pengajuan     grup.lihat
//   POST /api/admin/tinjauan/:id/tutup-tagihan                   ajukan (admin A)                  tagihan.tutup_ajukan + TOTP
//   POST /api/admin/tinjauan/:id/tutup-tagihan/putuskan          setujui/tolak (admin B ≠ A)       tagihan.tutup_setujui + TOTP
//   POST /api/admin/tinjauan/:id/lepas-dana                      ajukan (admin A)                  dana.lepas_ajukan + TOTP
//   POST /api/admin/tinjauan/:id/lepas-dana/putuskan             setujui/tolak (admin B ≠ A)       dana.lepas_setujui + TOTP
//
// Keputusan §17 (DIPUTUSKAN 2026-12-24, sementara): TT-04/AG-02 tutup tagihan four-eyes; AG-03 dana ditahan dilepas
// hanya setelah akun AKTIF, four-eyes. Tindakan: alasan WAJIB, kunci optimistik `versiSebelum`
// (antrean_tinjauan.versi), TOTP ulang sekali pakai (prasyarat — tinjauan ada, TERBUKA, versi cocok, pengajuan
// cocok, pemutus ≠ pengaju — dicek SEBELUM kode TOTP dipakai; repo mengulang di kunci), log_admin + log_audit
// di transaksi yang sama (repo). Nominal ke saldo selalu dihitung server; `jumlahDiterimaRp` hanya konfirmasi
// (wajib sama dengan nominal hasil GET Xendit yang tersimpan di tinjauan).
import type { DetailOperasiTinjauan, KonteksLog, RepoOperasiPembayaran } from "@nekat/db";
import { IZIN, punyaIzin } from "@nekat/domain";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";

type Router = Parameters<FastifyPluginCallbackZod>[0];

export interface DepRuteOperasiPembayaran {
  readonly repo: RepoOperasiPembayaran | null;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
  readonly verifikasiTotp: (req: FastifyRequest, kode: string) => Promise<boolean>;
  readonly izinSesi: (req: FastifyRequest) => ReadonlySet<string>;
  readonly adminSesi: (req: FastifyRequest) => string;
}

const GALAT = {
  BELUM_SIAP: {
    kode: "OPERASI_PEMBAYARAN_BELUM_SIAP",
    pesan: "Panel operasi pembayaran belum tersedia di server ini.",
  },
  TOTP: {
    kode: "TOTP_TIDAK_VALID",
    pesan:
      "Kode authenticator salah atau sudah dipakai. Tunggu kode berikutnya (30 detik) lalu coba lagi.",
  },
  TIDAK_ADA: { kode: "TIDAK_ADA", pesan: "Tinjauan tidak ditemukan." },
  VERSI: { kode: "KONFLIK", pesan: "Tinjauan ini sudah berubah. Muat ulang lalu periksa lagi." },
  TIDAK_TERBUKA: { kode: "KONFLIK", pesan: "Tinjauan ini sudah selesai. Muat ulang." },
  JENIS: {
    kode: "DITOLAK",
    pesan: "Tindakan ini tidak tersedia untuk jenis tinjauan tersebut.",
  },
  ADA_PENGAJUAN: {
    kode: "KONFLIK",
    pesan: "Sudah ada pengajuan yang menunggu persetujuan untuk tinjauan ini.",
  },
  TANPA_PENGAJUAN: {
    kode: "DITOLAK",
    pesan: "Tidak ada pengajuan yang menunggu untuk tinjauan ini. Muat ulang.",
  },
  ADMIN_SAMA: {
    kode: "DITOLAK",
    pesan: "Pengajuan harus diputus admin lain, bukan admin yang mengajukannya.",
  },
} as const;

function adaKontrol(v: string): boolean {
  for (let i = 0; i < v.length; i++) {
    const k = v.charCodeAt(i);
    if ((k < 32 && k !== 9 && k !== 10 && k !== 13) || k === 127) return true;
  }
  return false;
}
const alasanWajib = z
  .string()
  .trim()
  .min(3)
  .max(500)
  .refine((v) => !adaKontrol(v), "Alasan memuat karakter kontrol");
const kodeTotp = z.string().regex(/^\d{6}$/);
const versi = z.string().regex(/^\d{1,20}$/);
const paramId = z.object({ id: z.uuid() });
const iso = (d: Date | null) => (d === null ? null : d.toISOString());

type Kelompok = "TUTUP_TAGIHAN" | "LEPAS_DANA";
const JENIS_KELOMPOK: Record<Kelompok, string> = {
  TUTUP_TAGIHAN: "NOMINAL_TIDAK_COCOK",
  LEPAS_DANA: "DANA_DITAHAN",
};
const TINDAKAN_KELOMPOK: Record<Kelompok, readonly string[]> = {
  TUTUP_TAGIHAN: ["TERIMA_NOMINAL", "KEMBALIKAN_KE_SALDO"],
  LEPAS_DANA: ["LEPAS_DANA"],
};

function dtoDetail(d: DetailOperasiTinjauan, saya: string, izin: ReadonlySet<string>) {
  const terbuka = d.tinjauan.status === "TERBUKA";
  const kelompok: Kelompok = d.tinjauan.jenis === "DANA_DITAHAN" ? "LEPAS_DANA" : "TUTUP_TAGIHAN";
  const izinAjukan = kelompok === "LEPAS_DANA" ? IZIN.DANA_LEPAS_AJUKAN : IZIN.TAGIHAN_TUTUP_AJUKAN;
  const izinSetujui =
    kelompok === "LEPAS_DANA" ? IZIN.DANA_LEPAS_SETUJUI : IZIN.TAGIHAN_TUTUP_SETUJUI;
  const dtoPengajuan = (p: DetailOperasiTinjauan["pengajuan"][number]) => ({
    id: p.id,
    tindakan: p.tindakan,
    jumlahRp: p.jumlahRp,
    status: p.status,
    diajukanOlehNama: p.diajukanOlehNama,
    diajukanOlehSaya: p.diajukanOlehId === saya,
    diajukanPada: p.diajukanPada.toISOString(),
    alasanAjukan: p.alasanAjukan,
    diputusOlehNama: p.diputusOlehNama,
    diputusPada: iso(p.diputusPada),
    alasanPutus: p.alasanPutus,
  });
  return {
    tinjauan: { ...d.tinjauan, dibuatPada: d.tinjauan.dibuatPada.toISOString() },
    kelompok,
    invoice: d.invoice ? { ...d.invoice, kedaluwarsaPada: iso(d.invoice.kedaluwarsaPada) } : null,
    pembayaran: d.pembayaran ? { ...d.pembayaran, paidAt: iso(d.pembayaran.paidAt) } : null,
    nominal: d.nominal,
    dana: d.dana,
    statusAkunPembayar: d.statusAkunPembayar,
    rencana: d.rencana,
    pengajuan: d.pengajuan.map(dtoPengajuan),
    menunggu: d.menunggu ? dtoPengajuan(d.menunggu) : null,
    // Tampilan saja; server tetap memeriksa izin, versi, four-eyes, dan aturan.
    bolehAjukan: terbuka && d.menunggu === null && punyaIzin(izin, izinAjukan),
    bolehPutuskan:
      terbuka &&
      d.menunggu !== null &&
      d.menunggu.diajukanOlehId !== saya &&
      punyaIzin(izin, izinSetujui),
  };
}

export function daftarRuteOperasiPembayaranAdmin(r: Router, dep: DepRuteOperasiPembayaran): void {
  function repo(reply: FastifyReply): RepoOperasiPembayaran | null {
    if (!dep.repo) {
      void reply.code(503).send(GALAT.BELUM_SIAP);
      return null;
    }
    return dep.repo;
  }
  async function totpLolos(req: FastifyRequest, reply: FastifyReply, kode: string) {
    if (await dep.verifikasiTotp(req, kode)) return true;
    void reply.code(403).send(GALAT.TOTP);
    return false;
  }
  /** Prasyarat sebelum TOTP dipakai: ada, jenis cocok, TERBUKA, versi cocok. */
  async function prasyarat(
    o: RepoOperasiPembayaran,
    reply: FastifyReply,
    id: string,
    versiSebelum: string,
    kelompok: Kelompok,
  ): Promise<DetailOperasiTinjauan | null> {
    const d = await o.detail(id);
    if (!d) {
      void reply.code(404).send(GALAT.TIDAK_ADA);
      return null;
    }
    if (d.tinjauan.jenis !== JENIS_KELOMPOK[kelompok]) {
      void reply.code(422).send(GALAT.JENIS);
      return null;
    }
    if (d.tinjauan.versi !== versiSebelum) {
      void reply.code(409).send(GALAT.VERSI);
      return null;
    }
    if (d.tinjauan.status !== "TERBUKA") {
      void reply.code(409).send(GALAT.TIDAK_TERBUKA);
      return null;
    }
    return d;
  }

  r.get(
    "/tinjauan/:id/operasi",
    { config: { izinAdmin: IZIN.GRUP_LIHAT }, schema: { params: paramId } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const d = await o.detail(req.params.id);
      if (!d) return reply.code(404).send(GALAT.TIDAK_ADA);
      return dtoDetail(d, dep.adminSesi(req), dep.izinSesi(req));
    },
  );

  function rutePutuskan(kelompok: Kelompok, path: string, izin: string): void {
    r.post(
      path,
      {
        config: { izinAdmin: izin },
        schema: {
          params: paramId,
          body: z.strictObject({
            versiSebelum: versi,
            pengajuanId: z.uuid(),
            setuju: z.boolean(),
            alasan: alasanWajib,
            kodeTotp,
          }),
        },
      },
      async (req, reply) => {
        const o = repo(reply);
        if (!o) return reply;
        const b = req.body;
        const d = await prasyarat(o, reply, req.params.id, b.versiSebelum, kelompok);
        if (!d) return reply;
        if (
          d.menunggu?.id !== b.pengajuanId ||
          !TINDAKAN_KELOMPOK[kelompok].includes(d.menunggu.tindakan)
        ) {
          return reply.code(422).send(GALAT.TANPA_PENGAJUAN);
        }
        if (d.menunggu.diajukanOlehId === dep.adminSesi(req)) {
          return reply.code(422).send(GALAT.ADMIN_SAMA);
        }
        if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
        const log = { ...dep.konteks(req, izin, b.alasan), alasan: b.alasan };
        return o.putuskan({
          tinjauanId: req.params.id,
          kelompok,
          pengajuanId: b.pengajuanId,
          versiSebelum: b.versiSebelum,
          setuju: b.setuju,
          log,
        });
      },
    );
  }

  r.post(
    "/tinjauan/:id/tutup-tagihan",
    {
      config: { izinAdmin: IZIN.TAGIHAN_TUTUP_AJUKAN },
      schema: {
        params: paramId,
        body: z.strictObject({
          versiSebelum: versi,
          tindakan: z.enum(["TERIMA_NOMINAL", "KEMBALIKAN_KE_SALDO"]),
          jumlahDiterimaRp: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
          alasan: alasanWajib,
          kodeTotp,
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const b = req.body;
      const d = await prasyarat(o, reply, req.params.id, b.versiSebelum, "TUTUP_TAGIHAN");
      if (!d) return reply;
      if (d.menunggu !== null) return reply.code(409).send(GALAT.ADA_PENGAJUAN);
      const rencana = d.rencana[b.tindakan];
      if (rencana && !rencana.boleh) {
        return reply
          .code(422)
          .send({ kode: "DITOLAK", pesan: rencana.alasanTidakBoleh ?? GALAT.JENIS.pesan });
      }
      if (d.nominal !== null && b.jumlahDiterimaRp !== d.nominal.jumlahGatewayRp) {
        return reply.code(422).send({
          kode: "DITOLAK",
          pesan:
            "Nominal yang kamu ketik tidak sama dengan nominal yang diterima Xendit. Periksa lagi di dasbor Xendit.",
        });
      }
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.TAGIHAN_TUTUP_AJUKAN, b.alasan), alasan: b.alasan };
      return o.ajukan({
        tinjauanId: req.params.id,
        versiSebelum: b.versiSebelum,
        tindakan: b.tindakan,
        jumlahDiterimaRp: b.jumlahDiterimaRp,
        log,
      });
    },
  );
  rutePutuskan("TUTUP_TAGIHAN", "/tinjauan/:id/tutup-tagihan/putuskan", IZIN.TAGIHAN_TUTUP_SETUJUI);

  r.post(
    "/tinjauan/:id/lepas-dana",
    {
      config: { izinAdmin: IZIN.DANA_LEPAS_AJUKAN },
      schema: {
        params: paramId,
        body: z.strictObject({ versiSebelum: versi, alasan: alasanWajib, kodeTotp }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const b = req.body;
      const d = await prasyarat(o, reply, req.params.id, b.versiSebelum, "LEPAS_DANA");
      if (!d) return reply;
      if (d.menunggu !== null) return reply.code(409).send(GALAT.ADA_PENGAJUAN);
      const rencana = d.rencana.LEPAS_DANA;
      if (rencana && !rencana.boleh) {
        return reply
          .code(422)
          .send({ kode: "DITOLAK", pesan: rencana.alasanTidakBoleh ?? GALAT.JENIS.pesan });
      }
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.DANA_LEPAS_AJUKAN, b.alasan), alasan: b.alasan };
      return o.ajukan({
        tinjauanId: req.params.id,
        versiSebelum: b.versiSebelum,
        tindakan: "LEPAS_DANA",
        log,
      });
    },
  );
  rutePutuskan("LEPAS_DANA", "/tinjauan/:id/lepas-dana/putuskan", IZIN.DANA_LEPAS_SETUJUI);
}
