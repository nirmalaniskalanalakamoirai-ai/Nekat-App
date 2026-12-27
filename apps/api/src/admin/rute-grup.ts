// Rute panel admin "Grup & Pesanan" (T-039), didaftarkan DI DALAM plugin `ruteAdmin` sehingga mewarisi
// semua lapis T-036: sesi penuh ber-TOTP (H9), CSRF untuk mutasi, origin/Sec-Fetch-Site, JSON, batas laju.
//   GET  /api/admin/grup-opsi                 zona untuk filter                         grup.lihat
//   GET  /api/admin/grup                      daftar grup (filter slot/zona/status/kode) grup.lihat
//   GET  /api/admin/grup/:id                  detail (peserta tersamar; pii.lihat → inisial & HP tersamar)
//   POST /api/admin/grup/:id/lepas-tahan      G7: minta evaluasi ulang (worker)        grup.lepas_tahan + TOTP
//   POST /api/admin/grup/:id/batalkan         G8: batal grup DITAHAN + refund          grup.batalkan + TOTP
//   POST /api/admin/grup/:id/peserta/:pesertaId/kontak  AG-06 (T-072) kontak penuh 1 peserta  pii.lihat + TOTP
//                                             (alasan wajib; setiap tampilan tercatat log_admin + log_audit)
//   GET  /api/admin/slot                      daftar slot kirim                         grup.lihat
//   POST /api/admin/slot/:id/batalkan         F-21: batal slot + pindah grup terkunci   slot.batalkan + TOTP
//   GET  /api/admin/tinjauan                  antrean tinjauan + tindakan yang diizinkan grup.lihat
//   POST /api/admin/tinjauan/:id/tutup        tutup catatan GRUP_DITAHAN yang sudah tidak DITAHAN
//                                                                                      tinjauan.tangani
//   GET  /api/admin/pesanan                   daftar tagihan (tanpa PII)                pesanan.lihat
//   POST /api/admin/pesanan/ekspor            CSV ringkas tanpa PII (tercatat)          pesanan.ekspor
//
// Tindakan uang (G7/G8/F-21): alasan WAJIB, kunci optimistik `versiSebelum`, TOTP ulang (`kodeTotp`,
// satu langkah sekali pakai), log_admin + log_audit di transaksi yang sama (repo). Aturan uang tidak
// ada di sini: semuanya di fungsi domain/ledger T-021/T-023.
import {
  type KonteksLog,
  type PesananAdmin,
  type RepoAdminGrup,
  type TinjauanAdmin,
} from "@nekat/db";
import {
  barisCsv,
  IZIN,
  KOLOM_EKSPOR_PESANAN,
  MAKS_BARIS_EKSPOR,
  punyaIzin,
  STATUS_GRUP_TIDAK_DISENTUH_SLOT,
  tindakanTinjauan,
} from "@nekat/domain";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";

type Router = Parameters<FastifyPluginCallbackZod>[0];

/** Tindakan uang (dibungkus agar rute bisa dites dengan palsu; implementasi: @nekat/db tahanan-grup). */
export interface AksiGrupAdmin {
  ajukanLepasTahan(
    grupId: string,
    versiSebelum: string,
    log: KonteksLog & { readonly alasan: string },
  ): Promise<{ readonly permintaanId: string }>;
  batalkanGrup(
    grupId: string,
    versiSebelum: string,
    log: KonteksLog & { readonly alasan: string },
  ): Promise<{ readonly refundRp: number; readonly danaDitahan: number }>;
}

export interface DepRuteGrupAdmin {
  readonly repo: RepoAdminGrup | null;
  readonly aksi: AksiGrupAdmin | null;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
  /** TOTP ulang per tindakan; false = kode salah / sudah dipakai / akun terkunci. */
  readonly verifikasiTotp: (req: FastifyRequest, kode: string) => Promise<boolean>;
  /** Izin sesi (sudah lolos preValidation). */
  readonly izinSesi: (req: FastifyRequest) => ReadonlySet<string>;
}

const GALAT = {
  BELUM_SIAP: {
    kode: "GRUP_ADMIN_BELUM_SIAP",
    pesan: "Panel grup & pesanan belum tersedia di server ini.",
  },
  TOTP: {
    kode: "TOTP_TIDAK_VALID",
    pesan:
      "Kode authenticator salah atau sudah dipakai. Tunggu kode berikutnya (30 detik) lalu coba lagi.",
  },
  TIDAK_ADA: { kode: "TIDAK_ADA", pesan: "Grup tidak ditemukan." },
} as const;

/** Karakter kontrol (selain spasi biasa) ditolak 400 — PG menolak NUL di text dan log tidak boleh tercemar. */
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
const versi = z.string().regex(/^\d{1,20}$/);
const kodeTotp = z.string().regex(/^\d{6}$/);
const paramId = z.object({ id: z.uuid() });
const STATUS_GRUP = [
  "DIBUKA",
  "AKTIF",
  "TAGIHAN_TERBIT",
  "CUT_OFF",
  "DITAHAN",
  "HARGA_TERKUNCI",
  "LANJUT_SATUAN",
  "GAGAL",
  "BATAL",
  "DIPROSES",
  "SELESAI",
] as const;
const STATUS_INVOICE = ["DITERBITKAN", "LUNAS", "KEDALUWARSA", "DIBATALKAN", "DIGANTI"] as const;
const STATUS_SLOT = ["DIBUKA", "DITUTUP", "DIBATALKAN"] as const;
const STATUS_TINJAUAN = ["TERBUKA", "SELESAI", "DIABAIKAN"] as const;
const JENIS_TINJAUAN = [
  "MODAL_PECAHAN",
  "HARGA_PECAHAN",
  "INVOICE_FINAL_BELUM_LUNAS",
  "KATEGORI",
  "SKU_BELUM_DIPETAKAN",
  "TIMPAAN_KEDALUWARSA",
  "GRUP_DITAHAN",
  "DANA_DITAHAN",
  "PEMBAYARAN_YATIM",
  "NOMINAL_TIDAK_COCOK",
  "PICKING_GAGAL",
  "KONFLIK_IDEMPOTENSI",
  "RETUR_STOK",
  "KODE_AMBIL_TERKUNCI",
] as const;
const tanggal = z.iso.date();
const halaman = {
  halaman: z.coerce.number().int().min(1).max(10_000).default(1),
  perHalaman: z.coerce.number().int().min(1).max(100).default(25),
};
const kodeGrup = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-HJ-NP-Z2-9]{6}$/);
/** Query kosong (`?status=`) diperlakukan sebagai tidak diisi. */
const opsional = <T extends z.ZodType>(s: T) =>
  z.preprocess((v) => (v === "" ? undefined : v), s.optional());

const skemaFilterPesanan = z.strictObject({
  status: opsional(z.enum(STATUS_INVOICE)),
  kodeGrup: opsional(kodeGrup),
  nomor: opsional(z.string().trim().min(1).max(40)),
  zonaId: opsional(z.uuid()),
  slotId: opsional(z.uuid()),
  dariTanggal: opsional(tanggal),
  sampaiTanggal: opsional(tanggal),
});

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

/** Hanya field yang diisi (tanpa undefined) agar cocok dengan exactOptionalPropertyTypes. */
function bersih<T extends Record<string, unknown>>(
  o: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
}

function dtoTinjauan(t: TinjauanAdmin) {
  const { tindakan, menunggu } = tindakanTinjauan(t.jenis, t.status, t.grup?.status ?? null);
  return {
    id: t.id,
    jenis: t.jenis,
    entitasJenis: t.entitasJenis,
    entitasId: t.entitasId,
    status: t.status,
    alasan: t.alasan,
    catatan: t.catatan,
    dibuatPada: iso(t.dibuatPada),
    selesaiPada: iso(t.selesaiPada),
    grup: t.grup,
    tindakan,
    menungguKeputusan: menunggu,
  };
}

function dtoPesanan(p: PesananAdmin) {
  return {
    ...p,
    diterbitkanPada: iso(p.diterbitkanPada),
    lunasPada: iso(p.lunasPada),
  };
}

/** CSV ringkas pesanan (kolom KOLOM_EKSPOR_PESANAN, tanpa PII). */
export function csvPesanan(daftar: readonly PesananAdmin[]): string {
  let isi = barisCsv(KOLOM_EKSPOR_PESANAN);
  for (const p of daftar) {
    isi += barisCsv([
      p.nomor,
      p.grup.kode,
      p.status,
      p.grup.status,
      p.zona,
      p.slot.tanggal,
      `${p.slot.mulai}-${p.slot.selesai}`,
      p.jumlahPeserta,
      p.totalRp,
      p.saldoDipakaiRp,
      iso(p.diterbitkanPada),
      iso(p.lunasPada),
    ]);
  }
  return isi;
}

export function daftarRuteGrupAdmin(r: Router, dep: DepRuteGrupAdmin): void {
  const L = IZIN.GRUP_LIHAT;

  function repo(reply: FastifyReply): RepoAdminGrup | null {
    if (!dep.repo) {
      void reply.code(503).send(GALAT.BELUM_SIAP);
      return null;
    }
    return dep.repo;
  }
  function aksi(reply: FastifyReply): AksiGrupAdmin | null {
    if (!dep.aksi) {
      void reply.code(503).send(GALAT.BELUM_SIAP);
      return null;
    }
    return dep.aksi;
  }
  /** TOTP ulang; false = balasan 403 sudah dikirim. */
  async function totpLolos(req: FastifyRequest, reply: FastifyReply, kode: string) {
    if (await dep.verifikasiTotp(req, kode)) return true;
    void reply.code(403).send(GALAT.TOTP);
    return false;
  }

  r.get("/grup-opsi", { config: { izinAdmin: L } }, async (_req, reply) => {
    const o = repo(reply);
    if (!o) return reply;
    return { zona: await o.daftarZona(), statusGrup: STATUS_GRUP, statusSlot: STATUS_SLOT };
  });

  r.get(
    "/grup",
    {
      config: { izinAdmin: L },
      schema: {
        querystring: z.object({
          slotId: opsional(z.uuid()),
          zonaId: opsional(z.uuid()),
          status: opsional(z.enum(STATUS_GRUP)),
          kode: opsional(kodeGrup),
          ...halaman,
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const { halaman: h, perHalaman, ...f } = req.query;
      const hasil = await o.daftarGrup(bersih(f), h, perHalaman);
      return {
        total: hasil.total,
        grup: hasil.isi.map((g) => ({
          ...g,
          slot: { ...g.slot, cutOffPada: iso(g.slot.cutOffPada) },
          dibuatPada: iso(g.dibuatPada),
        })),
      };
    },
  );

  r.get(
    "/grup/:id",
    { config: { izinAdmin: L }, schema: { params: paramId } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const izin = dep.izinSesi(req);
      const d = await o.detailGrup(req.params.id, { pii: punyaIzin(izin, IZIN.PII_LIHAT) });
      if (!d) return reply.code(404).send(GALAT.TIDAK_ADA);
      return {
        grup: {
          ...d,
          slot: { ...d.slot, cutOffPada: iso(d.slot.cutOffPada) },
          dibuatPada: iso(d.dibuatPada),
          batasTahan: iso(d.batasTahan),
          peserta: d.peserta.map((p) => ({ ...p, bergabungPada: iso(p.bergabungPada) })),
          tagihan: d.tagihan.map((t) => ({
            ...t,
            diterbitkanPada: iso(t.diterbitkanPada),
            kedaluwarsaPada: iso(t.kedaluwarsaPada),
            lunasPada: iso(t.lunasPada),
          })),
          pembayaran: d.pembayaran.map((p) => ({
            ...p,
            paidAtGateway: iso(p.paidAtGateway),
            dibuatPada: iso(p.dibuatPada),
          })),
          ledger: d.ledger.map((l) => ({ ...l, dibuatPada: iso(l.dibuatPada) })),
          tinjauan: d.tinjauan.map(dtoTinjauan),
          permintaanLepasTahan: d.permintaanLepasTahan.map((p) => ({
            ...p,
            dibuatPada: iso(p.dibuatPada),
            selesaiPada: iso(p.selesaiPada),
          })),
          batalAnggota: d.batalAnggota.map((b) => ({ ...b, dibuatPada: iso(b.dibuatPada) })),
        },
        // Tindakan yang boleh ditampilkan (server tetap memeriksa izin & status).
        bolehLepasTahan: d.status === "DITAHAN" && punyaIzin(izin, IZIN.GRUP_LEPAS_TAHAN),
        bolehBatalkan: d.status === "DITAHAN" && punyaIzin(izin, IZIN.GRUP_BATALKAN),
        // AG-06: tombol "Tampilkan kontak penuh" per peserta (bawaan tersamar).
        bolehKontakPenuh: punyaIzin(izin, IZIN.PII_LIHAT),
      };
    },
  );

  const skemaTindakanGrup = z.strictObject({
    versiSebelum: versi,
    alasan: alasanWajib,
    kodeTotp,
  });

  // AG-06 (T-072): kontak penuh satu peserta. POST (CSRF + body tidak masuk log akses); respons no-store (plugin).
  r.post(
    "/grup/:id/peserta/:pesertaId/kontak",
    {
      config: { izinAdmin: IZIN.PII_LIHAT },
      schema: {
        params: z.object({ id: z.uuid(), pesertaId: z.uuid() }),
        body: z.strictObject({ alasan: alasanWajib, kodeTotp }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      // IDOR & prasyarat SEBELUM kode TOTP dipakai (repo mengulang di transaksi tampil).
      if (!(await o.pesertaMilikGrup(req.params.id, req.params.pesertaId))) {
        return reply.code(404).send({ kode: "TIDAK_ADA", pesan: "Peserta tidak ditemukan." });
      }
      if (!(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.PII_LIHAT, req.body.alasan), alasan: req.body.alasan };
      return { kontak: await o.kontakPeserta(req.params.id, req.params.pesertaId, log) };
    },
  );

  r.post(
    "/grup/:id/lepas-tahan",
    {
      config: { izinAdmin: IZIN.GRUP_LEPAS_TAHAN },
      schema: { params: paramId, body: skemaTindakanGrup },
    },
    async (req, reply) => {
      const a = aksi(reply);
      if (!a) return reply;
      if (!(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      const log = {
        ...dep.konteks(req, IZIN.GRUP_LEPAS_TAHAN, req.body.alasan),
        alasan: req.body.alasan,
      };
      const h = await a.ajukanLepasTahan(req.params.id, req.body.versiSebelum, log);
      return reply.code(202).send(h);
    },
  );

  r.post(
    "/grup/:id/batalkan",
    {
      config: { izinAdmin: IZIN.GRUP_BATALKAN },
      schema: { params: paramId, body: skemaTindakanGrup },
    },
    async (req, reply) => {
      const a = aksi(reply);
      if (!a) return reply;
      if (!(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      const log = {
        ...dep.konteks(req, IZIN.GRUP_BATALKAN, req.body.alasan),
        alasan: req.body.alasan,
      };
      return a.batalkanGrup(req.params.id, req.body.versiSebelum, log);
    },
  );

  r.get(
    "/slot",
    {
      config: { izinAdmin: L },
      schema: {
        querystring: z.object({
          zonaId: opsional(z.uuid()),
          status: opsional(z.enum(STATUS_SLOT)),
          dariTanggal: opsional(tanggal),
          ...halaman,
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const { halaman: h, perHalaman, ...f } = req.query;
      const hasil = await o.daftarSlot(bersih(f), h, perHalaman);
      return {
        total: hasil.total,
        statusTidakDisentuh: STATUS_GRUP_TIDAK_DISENTUH_SLOT,
        slot: hasil.isi.map((s) => ({ ...s, cutOffPada: iso(s.cutOffPada) })),
      };
    },
  );

  r.post(
    "/slot/:id/batalkan",
    {
      config: { izinAdmin: IZIN.SLOT_BATALKAN },
      schema: {
        params: paramId,
        body: z.strictObject({
          slotTujuanId: z.uuid(),
          versiSebelum: versi,
          alasan: alasanWajib,
          kodeTotp,
          /** Slot tujuan berkapasitas: pindahkan tetap (Σ muatan belum bisa dihitung, AG-04). */
          abaikanKapasitas: z.boolean().default(false),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      if (!(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      const log = {
        ...dep.konteks(req, IZIN.SLOT_BATALKAN, req.body.alasan),
        alasan: req.body.alasan,
      };
      return o.batalkanSlot({
        slotId: req.params.id,
        slotTujuanId: req.body.slotTujuanId,
        versiSebelum: req.body.versiSebelum,
        abaikanKapasitas: req.body.abaikanKapasitas,
        log,
      });
    },
  );

  r.get(
    "/tinjauan",
    {
      config: { izinAdmin: L },
      schema: {
        querystring: z.object({
          jenis: opsional(z.enum(JENIS_TINJAUAN)),
          status: opsional(z.enum(STATUS_TINJAUAN)),
          ...halaman,
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const { halaman: h, perHalaman, jenis, status } = req.query;
      const hasil = await o.daftarTinjauan(
        bersih({ jenis, status: status ?? "TERBUKA" }),
        h,
        perHalaman,
      );
      return { total: hasil.total, tinjauan: hasil.isi.map(dtoTinjauan) };
    },
  );

  r.post(
    "/tinjauan/:id/tutup",
    {
      config: { izinAdmin: IZIN.TINJAUAN_TANGANI },
      schema: { params: paramId, body: z.strictObject({ alasan: alasanWajib }) },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const log = {
        ...dep.konteks(req, IZIN.TINJAUAN_TANGANI, req.body.alasan),
        alasan: req.body.alasan,
      };
      await o.tutupTinjauanGrup(req.params.id, log);
      return reply.code(204).send(null);
    },
  );

  r.get(
    "/pesanan",
    {
      config: { izinAdmin: IZIN.PESANAN_LIHAT },
      schema: { querystring: skemaFilterPesanan.extend(halaman) },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const { halaman: h, perHalaman, ...f } = req.query;
      const hasil = await o.daftarPesanan(bersih(f), h, perHalaman);
      return { total: hasil.total, pesanan: hasil.isi.map(dtoPesanan) };
    },
  );

  // POST (bukan GET) agar ekspor dilindungi CSRF dan setiap unduhan tercatat di log_admin.
  r.post(
    "/pesanan/ekspor",
    { config: { izinAdmin: IZIN.PESANAN_EKSPOR }, schema: { body: skemaFilterPesanan } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const log = dep.konteks(req, IZIN.PESANAN_EKSPOR, "");
      const daftar = await o.eksporPesanan(bersih(req.body), log);
      void reply.header("content-type", "text/csv; charset=utf-8");
      void reply.header(
        "content-disposition",
        `attachment; filename="pesanan-nekat-${new Date().toISOString().slice(0, 10)}.csv"`,
      );
      void reply.header("x-baris-terpotong", daftar.length >= MAKS_BARIS_EKSPOR ? "1" : "0");
      return reply.send(csvPesanan(daftar));
    },
  );
}
