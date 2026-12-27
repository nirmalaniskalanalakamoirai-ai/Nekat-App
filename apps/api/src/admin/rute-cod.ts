// Rute panel admin COD (T-034), didaftarkan DI DALAM plugin `ruteAdmin` sehingga mewarisi semua lapis T-036:
// sesi penuh ber-TOTP (H9), CSRF untuk mutasi, origin/Sec-Fetch-Site, JSON, batas laju, izin per rute.
//   GET  /api/admin/cod                  daftar akun ber-status COD per kategori                  cod.lihat
//   POST /api/admin/cod/cari             cari HP persis (body JSON, bukan query: CWE-598)          cod.lihat
//                                        (+ pii.lihat di handler; HP tersamar hanya dengan pii.lihat)
//   GET  /api/admin/cod/akun/:id         status + riwayat (log_status_cod) satu akun             cod.lihat
//   POST /api/admin/cod/akun/:id/cabut   §10.5 cabut manual                                      cod.cabut + TOTP
//   POST /api/admin/cod/akun/:id/blokir  K-53 (T-072) tandai / lepas "blokir COD"                cod.blokir + TOTP
//   GET  /api/admin/cod/ambang           nilai KPI berlaku + riwayat + batas per pesanan          cod.lihat
//   POST /api/admin/cod/ambang           versi baru nilai KPI (keputusan §2: bisa diubah admin)   cod.ambang_ubah + TOTP
//
// Tindakan: alasan WAJIB, kunci optimistik (`versiSebelum` / `versiSebelumId`), TOTP ulang sekali pakai
// (prasyarat — akun ada, ada yang dicabut, versi cocok — dicek SEBELUM kode TOTP dipakai; repo mengulang di kunci),
// log_admin + log_audit (+ log_status_cod) di transaksi yang sama (repo). Tidak ada rute "beri/aktifkan COD":
// COD hanya aktif lewat evaluasi KPI 3 minggu (keputusan §2; K-53: admin tidak bisa memberi COD manual; akun
// ber-"blokir COD" tidak bisa lolos lagi sampai blokir dilepas). Batas Rp per pesanan hanya
// ditampilkan (keputusan bisnis, diubah lewat keputusan + migrasi, pembayaran.md §10.2.3).
import {
  KATEGORI_COD,
  type AmbangCodTersimpan,
  type BarisCodAdmin,
  type KonteksLog,
  type RepoAdminCod,
} from "@nekat/db";
import { IZIN, punyaIzin } from "@nekat/domain";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";

type Router = Parameters<FastifyPluginCallbackZod>[0];

export interface DepRuteCodAdmin {
  readonly repo: RepoAdminCod | null;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
  /** TOTP ulang per tindakan; false = kode salah / sudah dipakai / akun terkunci. */
  readonly verifikasiTotp: (req: FastifyRequest, kode: string) => Promise<boolean>;
  readonly izinSesi: (req: FastifyRequest) => ReadonlySet<string>;
}

const GALAT = {
  BELUM_SIAP: { kode: "COD_ADMIN_BELUM_SIAP", pesan: "Panel COD belum tersedia di server ini." },
  TOTP: {
    kode: "TOTP_TIDAK_VALID",
    pesan:
      "Kode authenticator salah atau sudah dipakai. Tunggu kode berikutnya (30 detik) lalu coba lagi.",
  },
  TIDAK_ADA: { kode: "TIDAK_ADA", pesan: "Akun tidak ditemukan." },
  VERSI_AKUN: {
    kode: "KONFLIK",
    pesan: "Status COD akun ini sudah berubah. Muat ulang lalu periksa lagi.",
  },
  VERSI_AMBANG: {
    kode: "KONFLIK",
    pesan: "Nilai KPI COD sudah diubah admin lain. Muat ulang lalu periksa lagi.",
  },
  BLOKIR_SAMA: {
    kode: "DITOLAK",
    pesan: "Status blokir COD akun ini sudah seperti itu. Muat ulang lalu periksa lagi.",
  },
  TIDAK_ADA_YANG_DICABUT: {
    kode: "DITOLAK",
    pesan:
      "COD akun ini tidak aktif dan belum punya hitungan minggu lolos. Tidak ada yang dicabut.",
  },
  CARI_HP_PII: {
    kode: "TANPA_IZIN",
    pesan: "Pencarian nomor HP butuh izin melihat data pribadi (pii.lihat).",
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
const paramId = z.object({ id: z.uuid() });
const opsional = <T extends z.ZodType>(s: T) =>
  z.preprocess((v) => (v === "" ? undefined : v), s.optional());
const hitungan = z.number().int().min(0).max(1_000);

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

function dtoBaris(b: BarisCodAdmin) {
  return { ...b, dicabutManualPada: iso(b.dicabutManualPada), diubahPada: iso(b.diubahPada) };
}
function dtoAmbang(a: AmbangCodTersimpan) {
  return { ...a, berlakuMulai: a.berlakuMulai.toISOString() };
}

export function daftarRuteCodAdmin(r: Router, dep: DepRuteCodAdmin): void {
  function repo(reply: FastifyReply): RepoAdminCod | null {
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

  r.get(
    "/cod",
    {
      config: { izinAdmin: IZIN.COD_LIHAT },
      schema: {
        // Ketat: `?hp=` ditolak 400 (cari HP hanya lewat POST /cod/cari).
        querystring: z.strictObject({
          kategori: opsional(z.enum(KATEGORI_COD)),
          halaman: z.coerce.number().int().min(1).max(10_000).default(1),
          perHalaman: z.coerce.number().int().min(1).max(100).default(25),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const pii = punyaIzin(dep.izinSesi(req), IZIN.PII_LIHAT);
      const { halaman, perHalaman, kategori } = req.query;
      const h = await o.daftar(kategori !== undefined ? { kategori } : {}, halaman, perHalaman, {
        pii,
      });
      return { total: h.total, akun: h.isi.map(dtoBaris), bolehCariHp: pii };
    },
  );

  // POST agar nomor HP tidak masuk URL / log akses / riwayat browser (CWE-598).
  r.post(
    "/cod/cari",
    {
      config: { izinAdmin: IZIN.COD_LIHAT },
      schema: {
        body: z.strictObject({
          hp: z.string().regex(/^\+62[0-9]{8,13}$/),
          halaman: z.number().int().min(1).max(10_000).default(1),
          perHalaman: z.number().int().min(1).max(100).default(25),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      if (!punyaIzin(dep.izinSesi(req), IZIN.PII_LIHAT)) {
        return reply.code(403).send(GALAT.CARI_HP_PII);
      }
      const { hp, halaman, perHalaman } = req.body;
      const h = await o.daftar({ hp }, halaman, perHalaman, { pii: true });
      return { total: h.total, akun: h.isi.map(dtoBaris), bolehCariHp: true };
    },
  );

  r.get(
    "/cod/akun/:id",
    { config: { izinAdmin: IZIN.COD_LIHAT }, schema: { params: paramId } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const izin = dep.izinSesi(req);
      const d = await o.detail(req.params.id, { pii: punyaIzin(izin, IZIN.PII_LIHAT) });
      if (!d) return reply.code(404).send(GALAT.TIDAK_ADA);
      return {
        akun: {
          ...dtoBaris(d),
          alasanCabut: d.alasanCabut,
          dicabutOlehNama: d.dicabutOlehNama,
          blokirDiubahPada: iso(d.blokirDiubahPada),
          blokirOlehNama: d.blokirOlehNama,
          alasanBlokir: d.alasanBlokir,
          log: d.log.map((l) => ({ ...l, dibuatPada: l.dibuatPada.toISOString() })),
        },
        // Tampilan saja; server tetap memeriksa izin, versi, dan aturan (cabutCodManual).
        bolehCabut: punyaIzin(izin, IZIN.COD_CABUT) && (d.aktif || d.mingguLolosBerturut > 0),
        bolehBlokir: punyaIzin(izin, IZIN.COD_BLOKIR),
      };
    },
  );

  r.post(
    "/cod/akun/:id/cabut",
    {
      config: { izinAdmin: IZIN.COD_CABUT },
      schema: {
        params: paramId,
        body: z.strictObject({
          versiSebelum: z.string().regex(/^\d{1,20}$/),
          alasan: alasanWajib,
          kodeTotp,
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      // Prasyarat sebelum TOTP dipakai (kode tidak terbuang untuk permintaan yang pasti ditolak).
      const d = await o.detail(req.params.id, { pii: false });
      if (!d) return reply.code(404).send(GALAT.TIDAK_ADA);
      if (d.versi !== req.body.versiSebelum) return reply.code(409).send(GALAT.VERSI_AKUN);
      if (!d.aktif && d.mingguLolosBerturut === 0) {
        return reply.code(422).send(GALAT.TIDAK_ADA_YANG_DICABUT);
      }
      if (!(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      const log = {
        ...dep.konteks(req, IZIN.COD_CABUT, req.body.alasan),
        alasan: req.body.alasan,
      };
      return o.cabut({ akunId: req.params.id, versiSebelum: req.body.versiSebelum, log });
    },
  );

  r.post(
    "/cod/akun/:id/blokir",
    {
      config: { izinAdmin: IZIN.COD_BLOKIR },
      schema: {
        params: paramId,
        body: z.strictObject({
          versiSebelum: z.string().regex(/^\d{1,20}$/),
          blokir: z.boolean(),
          alasan: alasanWajib,
          kodeTotp,
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      // Prasyarat sebelum TOTP dipakai (repo mengulang di kunci).
      const d = await o.detail(req.params.id, { pii: false });
      if (!d) return reply.code(404).send(GALAT.TIDAK_ADA);
      if (d.versi !== req.body.versiSebelum) return reply.code(409).send(GALAT.VERSI_AKUN);
      if (d.blokirCod === req.body.blokir) return reply.code(422).send(GALAT.BLOKIR_SAMA);
      if (!(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      const log = {
        ...dep.konteks(req, IZIN.COD_BLOKIR, req.body.alasan),
        alasan: req.body.alasan,
      };
      const h = await o.ubahBlokir({
        akunId: req.params.id,
        versiSebelum: req.body.versiSebelum,
        blokir: req.body.blokir,
        log,
      });
      return h;
    },
  );

  r.get("/cod/ambang", { config: { izinAdmin: IZIN.COD_LIHAT } }, async (req, reply) => {
    const o = repo(reply);
    if (!o) return reply;
    const p = await o.panelAmbang();
    return {
      berlaku: p.berlaku ? dtoAmbang(p.berlaku) : null,
      riwayat: p.riwayat.map(dtoAmbang),
      batasRp: p.batasRp,
      usulan: p.usulan,
      bolehUbah: punyaIzin(dep.izinSesi(req), IZIN.COD_AMBANG_UBAH),
    };
  });

  r.post(
    "/cod/ambang",
    {
      config: { izinAdmin: IZIN.COD_AMBANG_UBAH },
      schema: {
        body: z.strictObject({
          versiSebelumId: z.uuid().nullable(),
          minPesananSelesai: hitungan,
          minSuksesBp: z.number().int().min(0).max(10_000),
          maksPenolakan: hitungan,
          maksBatalSetelahKirim: hitungan,
          alasan: alasanWajib,
          kodeTotp,
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const kini = await o.panelAmbang();
      if ((kini.berlaku?.id ?? null) !== req.body.versiSebelumId) {
        return reply.code(409).send(GALAT.VERSI_AMBANG);
      }
      if (!(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      const b = req.body;
      const log = { ...dep.konteks(req, IZIN.COD_AMBANG_UBAH, b.alasan), alasan: b.alasan };
      const simpan = await o.simpanAmbang({
        nilai: {
          minPesananSelesai: b.minPesananSelesai,
          minSuksesBp: b.minSuksesBp,
          maksPenolakan: b.maksPenolakan,
          maksBatalSetelahKirim: b.maksBatalSetelahKirim,
        },
        versiSebelumId: b.versiSebelumId,
        log,
      });
      return dtoAmbang(simpan);
    },
  );
}
