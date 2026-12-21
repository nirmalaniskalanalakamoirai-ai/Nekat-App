// Rute panel admin "Laporan harian" (T-041), didaftarkan DI DALAM plugin `ruteAdmin` sehingga mewarisi lapis
// T-036: sesi penuh ber-TOTP (H9), CSRF untuk mutasi, origin/Sec-Fetch-Site, JSON, batas laju, no-store.
//   GET  /api/admin/laporan                     riwayat per tanggal (hitungan saja)     laporan.lihat
//   GET  /api/admin/laporan/:tanggal            detail satu tanggal (hitungan saja)     laporan.lihat
//   POST /api/admin/laporan/:tanggal/nominal    angka Rupiah satu tanggal                laporan.lihat
//                                               + laporan.keuangan + TOTP ulang (N-11)
//   POST /api/admin/laporan/unduh               CSV rentang ≤ 366 hari                   laporan.lihat
//                                               nominal=true → + laporan.keuangan + TOTP ulang
//
// N-11: angka uang hanya di panel ber-TOTP. Setiap tampilan nominal & setiap unduhan tercatat di `log_admin`
// (repo). TOTP ulang = satu langkah authenticator sekali pakai (pola T-039/T-040), jatah percobaan sama dengan
// login. Nominal & CSV memakai POST (CSRF + body), bukan GET yang bisa tersimpan di riwayat/cache.
import type { RepoAdminLaporan, KonteksLog } from "@nekat/db";
import { csvLaporanHarian, geserTanggalWib, IZIN, punyaIzin, tanggalWibSah } from "@nekat/domain";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";

type Router = Parameters<FastifyPluginCallbackZod>[0];

export interface DepRuteLaporanAdmin {
  readonly repo: RepoAdminLaporan | null;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
  readonly izinSesi: (req: FastifyRequest) => ReadonlySet<string>;
  /** TOTP ulang per tindakan; false = kode salah / sudah dipakai / akun terkunci. */
  readonly verifikasiTotp: (req: FastifyRequest, kode: string) => Promise<boolean>;
}

/** Batas rentang unduhan (hari, inklusif). Bukan angka bisnis: pengaman ukuran respons. */
export const MAKS_HARI_UNDUH_LAPORAN = 366;

const GALAT = {
  BELUM_SIAP: {
    kode: "LAPORAN_BELUM_SIAP",
    pesan: "Panel laporan harian belum tersedia di server ini.",
  },
  TIDAK_ADA: { kode: "TIDAK_ADA", pesan: "Laporan untuk tanggal itu belum ada." },
  TANPA_IZIN_NOMINAL: {
    kode: "TANPA_IZIN",
    pesan: "Peranmu tidak punya akses ke angka keuangan laporan. Unduh tanpa nominal.",
  },
  RENTANG: {
    kode: "RENTANG_TIDAK_SAH",
    pesan: `Rentang tanggal tidak sah (tanggal awal ≤ akhir, maksimal ${String(MAKS_HARI_UNDUH_LAPORAN)} hari).`,
  },
  TOTP: {
    kode: "TOTP_TIDAK_VALID",
    pesan:
      "Kode authenticator salah atau sudah dipakai. Tunggu kode berikutnya (30 detik) lalu coba lagi.",
  },
  TOTP_WAJIB: {
    kode: "TOTP_WAJIB",
    pesan: "Angka keuangan butuh kode authenticator (6 angka).",
  },
} as const;

const kodeTotp = z.string().regex(/^\d{6}$/);
const tanggal = z.string().refine((v) => tanggalWibSah(v), "Tanggal harus YYYY-MM-DD yang sah");

/** Jumlah hari inklusif dari..sampai; null bila sampai < dari. */
export function jumlahHariRentang(dari: string, sampai: string): number | null {
  if (sampai < dari) return null;
  let n = 1;
  let t = dari;
  while (t < sampai && n <= MAKS_HARI_UNDUH_LAPORAN + 1) {
    t = geserTanggalWib(t, 1);
    n++;
  }
  return n;
}

export function daftarRuteLaporanAdmin(r: Router, dep: DepRuteLaporanAdmin): void {
  const L = IZIN.LAPORAN_LIHAT;

  function repo(reply: FastifyReply): RepoAdminLaporan | null {
    if (!dep.repo) {
      void reply.code(503).send(GALAT.BELUM_SIAP);
      return null;
    }
    return dep.repo;
  }
  /**
   * Izin keuangan + TOTP ulang; false = balasan 403 (atau 404) sudah dikirim. Urutan: izin → `sebelumTotp`
   * (mis. laporan ada?) → TOTP, sehingga penolakan yang bisa dipastikan tanpa TOTP tidak memakai langkah
   * authenticator sekali pakai maupun jatah percobaan.
   */
  async function bolehNominal(
    req: FastifyRequest,
    reply: FastifyReply,
    kode: string | undefined,
    sebelumTotp?: () => Promise<boolean>,
  ) {
    if (!punyaIzin(dep.izinSesi(req), IZIN.LAPORAN_KEUANGAN)) {
      void reply.code(403).send(GALAT.TANPA_IZIN_NOMINAL);
      return false;
    }
    if (sebelumTotp && !(await sebelumTotp())) return false;
    if (kode === undefined) {
      void reply.code(403).send(GALAT.TOTP_WAJIB);
      return false;
    }
    if (await dep.verifikasiTotp(req, kode)) return true;
    void reply.code(403).send(GALAT.TOTP);
    return false;
  }

  r.get(
    "/laporan",
    {
      config: { izinAdmin: L },
      schema: {
        querystring: z.object({
          halaman: z.coerce.number().int().min(1).max(10_000).default(1),
          perHalaman: z.coerce.number().int().min(1).max(100).default(30),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const h = await o.daftar(req.query.halaman, req.query.perHalaman);
      return {
        total: h.total,
        laporan: h.isi.map((x) => ({ ...x, dibuatPada: x.dibuatPada.toISOString() })),
        bolehNominal: punyaIzin(dep.izinSesi(req), IZIN.LAPORAN_KEUANGAN),
      };
    },
  );

  r.get(
    "/laporan/:tanggal",
    { config: { izinAdmin: L }, schema: { params: z.object({ tanggal }) } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const d = await o.detail(req.params.tanggal);
      if (!d) return reply.code(404).send(GALAT.TIDAK_ADA);
      return {
        laporan: { ...d, dibuatPada: d.dibuatPada.toISOString() },
        bolehNominal: punyaIzin(dep.izinSesi(req), IZIN.LAPORAN_KEUANGAN),
      };
    },
  );

  r.post(
    "/laporan/:tanggal/nominal",
    {
      config: { izinAdmin: L },
      schema: {
        params: z.object({ tanggal }),
        body: z.strictObject({ kodeTotp: kodeTotp.optional() }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const tanggal = req.params.tanggal;
      const ada = async () => {
        if ((await o.detail(tanggal)) !== null) return true;
        void reply.code(404).send(GALAT.TIDAK_ADA);
        return false;
      };
      if (!(await bolehNominal(req, reply, req.body.kodeTotp, ada))) return reply;
      const n = await o.nominal(req.params.tanggal, dep.konteks(req, IZIN.LAPORAN_KEUANGAN, ""));
      if (!n) return reply.code(404).send(GALAT.TIDAK_ADA);
      return { tanggal: req.params.tanggal, nominal: n };
    },
  );

  r.post(
    "/laporan/unduh",
    {
      config: { izinAdmin: L },
      schema: {
        body: z.strictObject({
          dari: tanggal,
          sampai: tanggal,
          nominal: z.boolean().default(false),
          kodeTotp: kodeTotp.optional(),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const { dari, sampai, nominal } = req.body;
      const hari = jumlahHariRentang(dari, sampai);
      if (hari === null || hari > MAKS_HARI_UNDUH_LAPORAN) {
        return reply.code(422).send(GALAT.RENTANG);
      }
      if (nominal && !(await bolehNominal(req, reply, req.body.kodeTotp))) return reply;
      const isi = await o.unduh(
        { dari, sampai, denganNominal: nominal },
        dep.konteks(req, nominal ? IZIN.LAPORAN_KEUANGAN : L, ""),
      );
      void reply.header("content-type", "text/csv; charset=utf-8");
      void reply.header(
        "content-disposition",
        `attachment; filename="laporan-harian-${dari}-${sampai}${nominal ? "-nominal" : ""}.csv"`,
      );
      return reply.send(csvLaporanHarian(isi, nominal));
    },
  );
}
