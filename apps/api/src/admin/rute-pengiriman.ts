// Rute panel admin "Picking & antar" (T-040), didaftarkan DI DALAM plugin `ruteAdmin` sehingga mewarisi semua
// lapis T-036: sesi penuh ber-TOTP (H9), CSRF untuk mutasi, origin/Sec-Fetch-Site, JSON, batas laju, no-store.
//   GET  /api/admin/pengiriman/slot                              slot berpaket/berpicking   pengiriman.lihat
//   GET  /api/admin/pengiriman/slot/:id                          picking, paket, daftar antar (tanpa PII)
//   POST /api/admin/pengiriman/slot/:id/picking/unduh            CSV / data cetak picking   pengiriman.lihat
//   POST /api/admin/pengiriman/slot/:id/antar/unduh              CSV / data cetak antar     pengiriman.lihat
//                                                                kontak=true → + pii.lihat + pengiriman.unduh_kontak
//                                                                (T-072: unduh massal kontak, bukan peran cs) + TOTP
//   POST /api/admin/pengiriman/slot/:slotId/paket/:paketId/status  ubah status kirim       pengiriman.ubah_status
//                                                                ke=TIDAK_DIAMBIL (F-28) → + TOTP ulang
//                                                                SIAP_DIAMBIL→DITERIMA tanpa kode → + TOTP
//   POST /api/admin/pengiriman/slot/:slotId/paket/:paketId/serah-kode  serah drop point     pengiriman.serah_kode
//   POST /api/admin/pengiriman/slot/:slotId/paket/:paketId/kontak  AG-06 (T-072) kontak penuh   pii.lihat + TOTP
//                                                                penerima 1 paket (alasan wajib, tercatat)
//                                                                dengan kode ambil pembeli (T-062, PK-11)
//
// TOTP ulang (pola T-039: `kodeTotp`, satu langkah sekali pakai, jatah percobaan sama dengan login) untuk
// dua hal berisiko: unduhan berisi nama/HP/alamat penerima, dan status akhir TIDAK_DIAMBIL (PK-07).
// Unduh/cetak memakai POST (CSRF + setiap unduhan tercatat log_admin; daftar antar juga log_audit, O-12).
// Status kirim: alasan WAJIB, kunci optimistik `versiSebelum`, paket wajib milik slot di URL (IDOR → 404).
// T-062: serah di drop point (SIAP_DIAMBIL → DITERIMA) butuh bukti — kode ambil pembeli lewat `serah-kode`
// (batas laju per admin + kunci salah berulang per paket di DB, pencocokan HMAC constant-time), atau TOTP ulang
// lewat rute status (serah tanpa kode). Kode yang diketik tidak pernah dicatat ke log.
// T-080a (spec T-077 §7.1 butir 4–6, MG-I7): SEMUA rute di sini berkelas `cakupanGudang: "GUDANG"`. Admin TERBATAS
// hanya melihat slot dengan pekerjaan gudang cakupannya; slot/paket/gudang di luar cakupan → 404 IDENTIK dengan id
// yang tidak ada (status + body), diputuskan dari kolom gudang yang tidak berubah SEBELUM kunci/TOTP/log. Daftar
// picking & daftar antar per gudang pemenuhan; unduhan slot > 1 gudang tanpa `gudangId` → 422 GUDANG_WAJIB.
import type {
  BarisPickingAdmin,
  BarisUnduhAntar,
  GudangPengiriman,
  RepoAdminPengiriman,
} from "@nekat/db";
import {
  barisCsv,
  IZIN,
  kodeAmbilSah,
  normalisasiKodeAmbil,
  punyaIzin,
  STATUS_PAKET,
} from "@nekat/domain";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { KonteksLog } from "@nekat/db";
import { BatasLaju } from "./http-util.js";

type Router = Parameters<FastifyPluginCallbackZod>[0];

export interface DepRutePengirimanAdmin {
  readonly repo: RepoAdminPengiriman | null;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
  readonly izinSesi: (req: FastifyRequest) => ReadonlySet<string>;
  /** T-080a: id gudang cakupan sesi (null = SEMUA), dipanggil setelah preValidation. */
  readonly saringanGudang: (req: FastifyRequest) => readonly string[] | null;
  /** TOTP ulang per tindakan; false = kode salah / sudah dipakai / akun terkunci. */
  readonly verifikasiTotp: (req: FastifyRequest, kode: string) => Promise<boolean>;
  readonly adminId: (req: FastifyRequest) => string;
  /** T-062: false = KODE_AMBIL_KUNCI kosong → serah dengan kode 503 (gagal tertutup). */
  readonly kodeAmbilAktif: boolean;
  /** Percobaan serah-kode per admin per menit (bawaan 20), di atas kunci per paket di DB. */
  readonly batasSerahKodePerMenit?: number;
}

const GALAT = {
  BELUM_SIAP: {
    kode: "PENGIRIMAN_BELUM_SIAP",
    pesan: "Panel picking & antar belum tersedia di server ini.",
  },
  TIDAK_ADA: { kode: "TIDAK_ADA", pesan: "Slot tidak ditemukan." },
  /** SAMA PERSIS dengan `GalatRepoAdmin("TIDAK_ADA", "Paket tidak ditemukan.")` dari repo (404 identik). */
  PAKET_TIDAK_ADA: { kode: "TIDAK_ADA", pesan: "Paket tidak ditemukan." },
  /** Filter gudang tak ada = di luar cakupan (MG-I7). */
  GUDANG_TIDAK_ADA: { kode: "TIDAK_ADA", pesan: "Gudang tidak ditemukan." },
  GUDANG_WAJIB: {
    kode: "GUDANG_WAJIB",
    pesan: "Slot ini dilayani lebih dari satu gudang. Pilih gudang dulu, lalu unduh per gudang.",
  },
  TANPA_IZIN_KONTAK: {
    kode: "TANPA_IZIN",
    pesan: "Peranmu tidak punya akses ke kontak & alamat penerima. Unduh tanpa kontak.",
  },
  TOTP: {
    kode: "TOTP_TIDAK_VALID",
    pesan:
      "Kode authenticator salah atau sudah dipakai. Tunggu kode berikutnya (30 detik) lalu coba lagi.",
  },
  TOTP_WAJIB: {
    kode: "TOTP_WAJIB",
    pesan: "Tindakan ini butuh kode authenticator (6 angka).",
  },
  KODE_AMBIL_NONAKTIF: {
    kode: "KODE_AMBIL_NONAKTIF",
    pesan:
      "Kode ambil belum aktif di server ini. Serahkan tanpa kode (kode authenticator + alasan).",
  },
  KODE_AMBIL_SALAH: { kode: "KODE_AMBIL_SALAH", pesan: "Kode ambil salah." },
  KODE_AMBIL_TERKUNCI: {
    kode: "KODE_AMBIL_TERKUNCI",
    pesan:
      "Kode ambil salah berulang: serah dengan kode dikunci sementara dan dicatat untuk ditinjau. Cocokkan identitas pembeli lalu serahkan tanpa kode (kode authenticator + alasan), atau coba lagi nanti.",
  },
  KODE_AMBIL_DIBLOKIR: {
    kode: "KODE_AMBIL_DIBLOKIR",
    pesan:
      "Kode ambil paket ini terlalu sering salah: serah dengan kode diblokir dan dicatat untuk ditinjau. Cocokkan identitas penerima lalu serahkan tanpa kode (kode authenticator + alasan).",
  },
  TERLALU_SERING: {
    kode: "TERLALU_SERING",
    pesan: "Terlalu banyak percobaan kode ambil. Tunggu sebentar lalu coba lagi.",
  },
} as const;

/** Masukan kode ambil (huruf kecil/spasi/tanda hubung boleh); bentuk salah → 400 tanpa memakai jatah. */
const kodeAmbil = z
  .string()
  .max(20)
  .transform(normalisasiKodeAmbil)
  .refine(kodeAmbilSah, "Kode ambil 6 huruf/angka");

const kodeTotp = z.string().regex(/^\d{6}$/);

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
const opsional = <T extends z.ZodType>(s: T) =>
  z.preprocess((v) => (v === "" ? undefined : v), s.optional());
const iso = (d: Date | null) => (d === null ? null : d.toISOString());

export const KOLOM_CSV_PICKING = [
  "kode_sku",
  "nama_barang",
  "satuan_dasar",
  "qty_total",
  "kode_paket",
  "qty_paket",
  "cara_kirim",
  "drop_point",
] as const;

export const KOLOM_CSV_ANTAR = [
  "unit",
  "armada",
  "urutan",
  "kode_paket",
  "cara_kirim",
  "drop_point",
  "status",
  "berat_gram",
  "jumlah_unit",
  // T-052c: COD pesanan individu yang tunainya belum dikonfirmasi → jumlah yang ditagih kurir (hanya jumlah).
  "bayar_tunai_rp",
  // T-071 AL-02: antar rumah → PERLU (kurir memverifikasi titik di lokasi) / SUDAH; drop point kosong.
  "verifikasi_titik",
] as const;
export const KOLOM_CSV_KONTAK = ["penerima", "hp", "alamat", "patokan", "catatan_kurir"] as const;

/** CSV picking: satu baris per (SKU, paket); TANPA PII. */
export function csvPicking(daftar: readonly BarisPickingAdmin[]): string {
  let isi = barisCsv(KOLOM_CSV_PICKING);
  for (const d of daftar) {
    for (const r of d.rincian) {
      isi += barisCsv([
        d.kodeSku,
        d.nama,
        d.satuanDasar,
        d.qty,
        r.kode,
        r.qty,
        r.caraKirim,
        r.dropPoint,
      ]);
    }
  }
  return isi;
}

/** CSV daftar antar; kolom kontak hanya ada bila `kontak` (sel kosong untuk serah drop point). */
export function csvAntar(baris: readonly BarisUnduhAntar[], kontak: boolean): string {
  let isi = barisCsv(kontak ? [...KOLOM_CSV_ANTAR, ...KOLOM_CSV_KONTAK] : KOLOM_CSV_ANTAR);
  for (const b of baris) {
    const dasar = [
      b.unitKe,
      b.armadaKode,
      b.urutan,
      b.kodePaket,
      b.caraKirim,
      b.dropPoint,
      b.status,
      b.beratGram,
      b.jumlahUnit,
      b.bayarTunaiRp,
      b.verifikasiTitik,
    ];
    isi += barisCsv(
      kontak ? [...dasar, b.penerima, b.hp, b.alamat, b.patokan, b.catatanKurir] : dasar,
    );
  }
  return isi;
}

const tanggalBerkas = () => new Date().toISOString().slice(0, 10);
/** Potongan nama berkas dari kode gudang (kode_konfig; karakter di luar [A-Za-z0-9_-] diganti). */
const kodeBerkas = (g: GudangPengiriman | null) =>
  g === null ? "" : `-${g.kode.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40)}`;

export function daftarRutePengirimanAdmin(r: Router, dep: DepRutePengirimanAdmin): void {
  const L = IZIN.PENGIRIMAN_LIHAT;
  const G = "GUDANG" as const;
  const batasSerah = new BatasLaju({ maks: dep.batasSerahKodePerMenit ?? 20, jendelaMs: 60_000 });

  function repo(reply: FastifyReply): RepoAdminPengiriman | null {
    if (!dep.repo) {
      void reply.code(503).send(GALAT.BELUM_SIAP);
      return null;
    }
    return dep.repo;
  }
  /** TOTP ulang; false = balasan 403 sudah dikirim (tanpa kode → TOTP_WAJIB tanpa memakai jatah). */
  async function totpLolos(req: FastifyRequest, reply: FastifyReply, kode: string | undefined) {
    if (kode === undefined) {
      void reply.code(403).send(GALAT.TOTP_WAJIB);
      return false;
    }
    if (await dep.verifikasiTotp(req, kode)) return true;
    void reply.code(403).send(GALAT.TOTP);
    return false;
  }
  /**
   * T-080a: gudang unduhan. undefined = balasan sudah dikirim (404 slot/gudang tak terlihat — identik untuk slot
   * tak ada, slot gudang lain, dan gudang di luar cakupan — atau 422 GUDANG_WAJIB). null = admin SEMUA, slot
   * tanpa pekerjaan (unduhan kosong, perilaku lama).
   */
  async function pilihGudang(
    o: RepoAdminPengiriman,
    req: FastifyRequest,
    reply: FastifyReply,
    slotId: string,
    gudangId: string | undefined,
  ): Promise<GudangPengiriman | null | undefined> {
    const daftar = await o.gudangSlot(slotId, dep.saringanGudang(req));
    if (!daftar) {
      void reply.code(404).send(GALAT.TIDAK_ADA);
      return undefined;
    }
    if (gudangId !== undefined) {
      const g = daftar.find((x) => x.id === gudangId);
      if (!g) void reply.code(404).send(GALAT.TIDAK_ADA);
      return g;
    }
    if (daftar.length > 1) {
      void reply.code(422).send(GALAT.GUDANG_WAJIB);
      return undefined;
    }
    return daftar[0] ?? null;
  }

  r.get(
    "/pengiriman/slot",
    {
      config: { izinAdmin: L, cakupanGudang: G },
      schema: {
        querystring: z.object({
          zonaId: opsional(z.uuid()),
          gudangId: opsional(z.uuid()),
          dariTanggal: opsional(z.iso.date()),
          halaman: z.coerce.number().int().min(1).max(10_000).default(1),
          perHalaman: z.coerce.number().int().min(1).max(100).default(25),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const { halaman, perHalaman, zonaId, dariTanggal, gudangId } = req.query;
      const saringan = dep.saringanGudang(req);
      // Filter gudang di luar cakupan = gudang tak ada → 404 identik (tanpa membocorkan keberadaan).
      if (
        gudangId &&
        ((saringan !== null && !saringan.includes(gudangId)) || !(await o.gudangAda(gudangId)))
      ) {
        return reply.code(404).send(GALAT.GUDANG_TIDAK_ADA);
      }
      const f = {
        ...(zonaId ? { zonaId } : {}),
        ...(dariTanggal ? { dariTanggal } : {}),
        ...(gudangId ? { gudangId } : {}),
      };
      const h = await o.daftarSlot(f, halaman, perHalaman, saringan);
      return { total: h.total, slot: h.isi };
    },
  );

  r.get(
    "/pengiriman/slot/:id",
    {
      config: { izinAdmin: L, cakupanGudang: G },
      schema: {
        params: z.object({ id: z.uuid() }),
        querystring: z.object({ gudangId: opsional(z.uuid()) }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const gudangId = req.query.gudangId;
      const d = await o.detailSlot(req.params.id, {
        ...(gudangId ? { gudangId } : {}),
        saringan: dep.saringanGudang(req),
      });
      if (!d) return reply.code(404).send(GALAT.TIDAK_ADA);
      const izin = dep.izinSesi(req);
      return {
        ...d,
        picking: d.picking.map((p) => ({
          ...p,
          terkirimPada: iso(p.terkirimPada),
          kirimSetelah: iso(p.kirimSetelah),
        })),
        daftarAntar: d.daftarAntar
          ? { ...d.daftarAntar, dibuatPada: iso(d.daftarAntar.dibuatPada) }
          : null,
        bolehUbahStatus: punyaIzin(izin, IZIN.PENGIRIMAN_UBAH_STATUS),
        bolehSerahKode: dep.kodeAmbilAktif && punyaIzin(izin, IZIN.PENGIRIMAN_SERAH_KODE),
        // Unduh/cetak daftar antar BERKONTAK (massal) — T-072: pii.lihat + pengiriman.unduh_kontak.
        bolehKontak:
          punyaIzin(izin, IZIN.PII_LIHAT) && punyaIzin(izin, IZIN.PENGIRIMAN_UNDUH_KONTAK),
        // AG-06: tombol kontak penuh per paket (tercatat) cukup pii.lihat (termasuk cs).
        bolehKontakPerPaket: punyaIzin(izin, IZIN.PII_LIHAT),
      };
    },
  );

  const format = z.enum(["csv", "cetak"]);

  r.post(
    "/pengiriman/slot/:id/picking/unduh",
    {
      config: { izinAdmin: L, cakupanGudang: G },
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.strictObject({ format, gudangId: z.uuid().optional() }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const g = await pilihGudang(o, req, reply, req.params.id, req.body.gudangId);
      if (g === undefined) return reply;
      const daftar = await o.unduhPicking(req.params.id, g?.id ?? null, dep.konteks(req, L, ""));
      if (req.body.format === "cetak") return { gudang: g, daftarPicking: daftar };
      void reply.header("content-type", "text/csv; charset=utf-8");
      void reply.header(
        "content-disposition",
        `attachment; filename="picking-${req.params.id.slice(0, 8)}${kodeBerkas(g)}-${tanggalBerkas()}.csv"`,
      );
      return reply.send(csvPicking(daftar));
    },
  );

  r.post(
    "/pengiriman/slot/:id/antar/unduh",
    {
      config: { izinAdmin: L, cakupanGudang: G },
      schema: {
        params: z.object({ id: z.uuid() }),
        body: z.strictObject({
          format,
          kontak: z.boolean().default(false),
          kodeTotp: kodeTotp.optional(),
          gudangId: z.uuid().optional(),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const kontak = req.body.kontak;
      // Kontak & alamat penerima (massal) hanya untuk pii.lihat + pengiriman.unduh_kontak (O-12, AG-06, T-072:
      // peran cs hanya lewat tombol per paket yang tercatat, tidak unduh massal).
      const izinSesi = dep.izinSesi(req);
      if (
        kontak &&
        !(punyaIzin(izinSesi, IZIN.PII_LIHAT) && punyaIzin(izinSesi, IZIN.PENGIRIMAN_UNDUH_KONTAK))
      ) {
        return reply.code(403).send(GALAT.TANPA_IZIN_KONTAK);
      }
      // Cakupan & gudang SEBELUM kode TOTP dipakai (gudang lain tidak memakan jatah TOTP, tanpa log).
      const g = await pilihGudang(o, req, reply, req.params.id, req.body.gudangId);
      if (g === undefined) return reply;
      if (kontak && !(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      const h = await o.unduhDaftarAntar(
        req.params.id,
        g?.id ?? null,
        { kontak, format: req.body.format },
        dep.konteks(req, kontak ? IZIN.PENGIRIMAN_UNDUH_KONTAK : L, ""),
      );
      if (req.body.format === "cetak") return { versi: h.versi, gudang: g, kontak, baris: h.baris };
      void reply.header("content-type", "text/csv; charset=utf-8");
      void reply.header(
        "content-disposition",
        `attachment; filename="daftar-antar-${req.params.id.slice(0, 8)}${kodeBerkas(g)}-v${String(h.versi)}${kontak ? "-kontak" : ""}-${tanggalBerkas()}.csv"`,
      );
      return reply.send(csvAntar(h.baris, kontak));
    },
  );

  r.post(
    "/pengiriman/slot/:slotId/paket/:paketId/status",
    {
      config: { izinAdmin: IZIN.PENGIRIMAN_UBAH_STATUS, cakupanGudang: G },
      schema: {
        params: z.object({ slotId: z.uuid(), paketId: z.uuid() }),
        body: z.strictObject({
          ke: z.enum(STATUS_PAKET),
          versiSebelum: z.string().regex(/^\d{1,20}$/),
          alasan: alasanWajib,
          kodeTotp: kodeTotp.optional(),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      // TIDAK_DIAMBIL selalu TOTP. DITERIMA: TOTP hanya bila dikirim (serah drop point tanpa kode); repo
      // menolak SIAP_DIAMBIL → DITERIMA tanpa bukti, DIKIRIM → DITERIMA (antar rumah) tidak butuh TOTP.
      const butuhTotp =
        req.body.ke === "TIDAK_DIAMBIL" ||
        (req.body.ke === "DITERIMA" && req.body.kodeTotp !== undefined);
      // T-080a (CB-6, MG-I7): IDOR + cakupan gudang SEBELUM kode TOTP dipakai — paket gudang lain tidak memakan
      // langkah/jatah TOTP dan tidak menulis log gagal TOTP (pola rute kontak). Repo mengulang di transaksi.
      if (
        butuhTotp &&
        !(await o.paketMilikSlot(req.params.slotId, req.params.paketId, dep.saringanGudang(req)))
      ) {
        return reply.code(404).send(GALAT.PAKET_TIDAK_ADA);
      }
      if (butuhTotp && !(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      const log = {
        ...dep.konteks(req, IZIN.PENGIRIMAN_UBAH_STATUS, req.body.alasan),
        alasan: req.body.alasan,
      };
      return o.ubahStatusPaket({
        slotId: req.params.slotId,
        paketId: req.params.paketId,
        saringanGudang: dep.saringanGudang(req),
        ke: req.body.ke,
        versiSebelum: req.body.versiSebelum,
        log,
        totpLolos: butuhTotp,
      });
    },
  );

  // AL-02 (keputusan.md §17): kurir/admin menandai titik antar sudah diverifikasi di lokasi (kotak centang).
  r.post(
    "/pengiriman/slot/:slotId/paket/:paketId/verifikasi-titik",
    {
      config: { izinAdmin: IZIN.PENGIRIMAN_UBAH_STATUS, cakupanGudang: G },
      schema: {
        params: z.object({ slotId: z.uuid(), paketId: z.uuid() }),
        body: z.strictObject({
          terverifikasi: z.boolean(),
          versiSebelum: z.string().regex(/^\d{1,20}$/),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      return o.ubahVerifikasiTitik({
        slotId: req.params.slotId,
        paketId: req.params.paketId,
        saringanGudang: dep.saringanGudang(req),
        terverifikasi: req.body.terverifikasi,
        versiSebelum: req.body.versiSebelum,
        log: dep.konteks(req, IZIN.PENGIRIMAN_UBAH_STATUS, ""),
      });
    },
  );

  r.post(
    "/pengiriman/slot/:slotId/paket/:paketId/serah-kode",
    {
      config: { izinAdmin: IZIN.PENGIRIMAN_SERAH_KODE, cakupanGudang: G },
      schema: {
        params: z.object({ slotId: z.uuid(), paketId: z.uuid() }),
        body: z.strictObject({
          kode: kodeAmbil,
          versiSebelum: z.string().regex(/^\d{1,20}$/),
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      if (!dep.kodeAmbilAktif) return reply.code(503).send(GALAT.KODE_AMBIL_NONAKTIF);
      const adminId = dep.adminId(req);
      if (!batasSerah.ambil(adminId)) {
        void reply.header("retry-after", String(batasSerah.sisaDetik(adminId)));
        return reply.code(429).send(GALAT.TERLALU_SERING);
      }
      const alasan = "Serah di drop point dengan kode ambil";
      const h = await o.serahDenganKode({
        slotId: req.params.slotId,
        paketId: req.params.paketId,
        saringanGudang: dep.saringanGudang(req),
        kode: req.body.kode,
        versiSebelum: req.body.versiSebelum,
        log: { ...dep.konteks(req, IZIN.PENGIRIMAN_SERAH_KODE, alasan), alasan },
      });
      if (h.hasil === "SALAH") {
        return reply.code(422).send({ ...GALAT.KODE_AMBIL_SALAH, sisaPercobaan: h.sisaPercobaan });
      }
      if (h.hasil === "DIBLOKIR") {
        // Alert (tebakan berkepanjangan): hanya id paket & admin, tanpa kode.
        req.log.error(
          { paketId: req.params.paketId, adminId, alert: "KODE_AMBIL_DIBLOKIR" },
          "kode-ambil: serah dengan kode diblokir",
        );
        return reply.code(423).send(GALAT.KODE_AMBIL_DIBLOKIR);
      }
      if (h.hasil === "TERKUNCI") {
        return reply
          .code(423)
          .send({ ...GALAT.KODE_AMBIL_TERKUNCI, terkunciSampai: h.terkunciSampai.toISOString() });
      }
      return { status: h.status, grupSelesai: h.grupSelesai };
    },
  );

  // AG-06 / O-12 (T-072): kontak penuh penerima satu paket (tanpa mengunduh seluruh daftar antar).
  r.post(
    "/pengiriman/slot/:slotId/paket/:paketId/kontak",
    {
      config: { izinAdmin: IZIN.PII_LIHAT, cakupanGudang: G },
      schema: {
        params: z.object({ slotId: z.uuid(), paketId: z.uuid() }),
        body: z.strictObject({ alasan: alasanWajib, kodeTotp }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      // IDOR + cakupan gudang SEBELUM kode TOTP dipakai (repo mengulang di transaksi tampil).
      const saringan = dep.saringanGudang(req);
      if (!(await o.paketMilikSlot(req.params.slotId, req.params.paketId, saringan))) {
        return reply.code(404).send(GALAT.PAKET_TIDAK_ADA);
      }
      if (!(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      const log = { ...dep.konteks(req, IZIN.PII_LIHAT, req.body.alasan), alasan: req.body.alasan };
      return { kontak: await o.kontakPaket(req.params.slotId, req.params.paketId, log, saringan) };
    },
  );
}
