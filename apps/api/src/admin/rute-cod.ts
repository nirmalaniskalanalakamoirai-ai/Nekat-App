// Rute panel admin COD (T-034), didaftarkan DI DALAM plugin `ruteAdmin` sehingga mewarisi semua lapis T-036:
// sesi penuh ber-TOTP (H9), CSRF untuk mutasi, origin/Sec-Fetch-Site, JSON, batas laju, izin per rute.
//   GET  /api/admin/cod                  daftar akun ber-status COD (kategori) / cari HP persis   cod.lihat
//                                        (cari HP & HP tersamar hanya dengan izin pii.lihat)
//   GET  /api/admin/cod/akun/:id         status + riwayat (log_status_cod) satu akun             cod.lihat
//   POST /api/admin/cod/akun/:id/cabut   §10.5 cabut manual                                      cod.cabut + TOTP
//   GET  /api/admin/cod/ambang           nilai KPI berlaku + riwayat + batas per pesanan          cod.lihat
//   POST /api/admin/cod/ambang           versi baru nilai KPI (keputusan §2: bisa diubah admin)   cod.ambang_ubah + TOTP
//
// Tindakan: alasan WAJIB, kunci optimistik (`versiSebelum` / `versiSebelumId`), TOTP ulang sekali pakai,
// log_admin + log_audit (+ log_status_cod) di transaksi yang sama (repo). Tidak ada rute "beri/aktifkan COD":
// COD hanya aktif lewat evaluasi KPI 3 minggu (keputusan §2; K-53 DEFAULT). Batas Rp per pesanan hanya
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
        querystring: z.object({
          kategori: opsional(z.enum(KATEGORI_COD)),
          hp: opsional(z.string().regex(/^\+62[0-9]{8,13}$/)),
          halaman: z.coerce.number().int().min(1).max(10_000).default(1),
          perHalaman: z.coerce.number().int().min(1).max(100).default(25),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const pii = punyaIzin(dep.izinSesi(req), IZIN.PII_LIHAT);
      const { halaman, perHalaman, kategori, hp } = req.query;
      if (hp !== undefined && !pii) return reply.code(403).send(GALAT.CARI_HP_PII);
      const h = await o.daftar(
        hp !== undefined ? { hp } : kategori !== undefined ? { kategori } : {},
        halaman,
        perHalaman,
        { pii },
      );
      return { total: h.total, akun: h.isi.map(dtoBaris), bolehCariHp: pii };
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
          log: d.log.map((l) => ({ ...l, dibuatPada: l.dibuatPada.toISOString() })),
        },
        // Tampilan saja; server tetap memeriksa izin, versi, dan aturan (cabutCodManual).
        bolehCabut: punyaIzin(izin, IZIN.COD_CABUT) && (d.aktif || d.mingguLolosBerturut > 0),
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
      if (!(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      const log = {
        ...dep.konteks(req, IZIN.COD_CABUT, req.body.alasan),
        alasan: req.body.alasan,
      };
      return o.cabut({ akunId: req.params.id, versiSebelum: req.body.versiSebelum, log });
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
