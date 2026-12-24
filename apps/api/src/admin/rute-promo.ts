// Rute panel admin "Diskon & Gratis Ongkir" (T-032), didaftarkan DI DALAM plugin `ruteAdmin` sehingga
// mewarisi semua lapis T-036: sesi penuh ber-TOTP (H9), CSRF untuk mutasi, origin, batas laju, RBAC.
//   GET   /api/admin/promo                              aturan + konfigurasi β + batas teknis
//   PUT   /api/admin/promo/konfigurasi                  β batas bawah margin promo (K-16), izin konfigurasi.ubah + TOTP
//   POST  /api/admin/promo/diskon/pratinjau             dampak pagar modal (tanpa menyimpan)
//   POST  /api/admin/promo/diskon                       buat aturan diskon
//   PUT   /api/admin/promo/diskon/:id                   ubah (kunci optimistik `versiSebelum`)
//   PATCH /api/admin/promo/diskon/:id/status            aktifkan / nonaktifkan
//   POST|PUT|PATCH /api/admin/promo/gratis-ongkir…      sama untuk gratis ongkir
//
// Izin `promo.ubah` (baru, migrasi 0013 + seed). Alasan WAJIB untuk setiap perubahan. Setiap perubahan
// → log_admin + log_audit (repo). T-057 (CWE-308): setiap mutasi (β, buat/ubah/status diskon & gratis
// ongkir) WAJIB TOTP ulang sekali pakai `kodeTotp`; prasyarat (aturan ada, versi cocok, isian sah, gerbang
// dampak) dicek SEBELUM kode TOTP dipakai, repo mengulang semuanya di transaksi. TIDAK ada angka bawaan: isian kosong = null, bukan 0. Mengaktifkan
// diskon menjalankan pratinjau dampak: semua SKU terdampak pasti terblokir pagar → 422
// `PROMO_DI_BAWAH_BATAS`; sebagian dibatasi → disimpan + daftar peringatan (engine-harga §6.4).
import {
  aturanDiskonSama,
  aturanGratisOngkirSama,
  GalatRepoAdmin,
  type AturanDiskonTersimpan,
  type AturanGratisOngkirTersimpan,
  type KonteksLog,
  type RepoAdminPromo,
} from "@nekat/db";
import {
  BATAS_TEKNIS_PROMO,
  CAKUPAN_DISKON,
  cekAturanDiskonAdmin,
  cekAturanGratisOngkirAdmin,
  IZIN,
  JENIS_DISKON,
  LEVEL_HARGA,
  pratinjauDampakDiskon,
  SUBSIDI_ONGKIR,
  type DataAturanDiskonAdmin,
  type DataAturanGratisOngkirAdmin,
  type HasilDampak,
  type SatuanDampak,
} from "@nekat/domain";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";

type Router = Parameters<FastifyPluginCallbackZod>[0];

/** Satuan tayang + nama untuk pratinjau (dari snapshot katalog PUSAT; internal admin). */
export type SatuanDampakBernama = SatuanDampak & {
  readonly namaProduk: string;
  readonly labelSatuan: string;
};

export interface DepRutePromoAdmin {
  readonly promo: RepoAdminPromo | null;
  /** Sumber satuan tayang untuk pratinjau dampak; null = tidak tersedia (aktivasi ditolak 503). */
  readonly dampak: (() => Promise<readonly SatuanDampakBernama[]>) | null;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
  /** TOTP ulang per mutasi (T-057); false = kode salah / sudah dipakai / akun terkunci. */
  readonly verifikasiTotp: (req: FastifyRequest, kode: string) => Promise<boolean>;
}

const GALAT = {
  BELUM_SIAP: {
    kode: "PROMO_ADMIN_BELUM_SIAP",
    pesan: "Pengaturan promo belum tersedia di server ini.",
  },
  TOTP: {
    kode: "TOTP_TIDAK_VALID",
    pesan:
      "Kode authenticator salah atau sudah dipakai. Tunggu kode berikutnya (30 detik) lalu coba lagi.",
  },
  DAMPAK_BELUM_SIAP: {
    kode: "PRATINJAU_BELUM_SIAP",
    pesan: "Pratinjau dampak (katalog) belum tersedia, jadi aturan belum bisa diaktifkan.",
  },
} as const;

const alasanWajib = z.string().trim().min(3).max(500);
const kodeTotp = z.string().regex(/^\d{6}$/);
const versi = z.string().regex(/^\d{1,20}$/);
const rp = z.number().int().min(1).max(BATAS_TEKNIS_PROMO.nominalRpMaks);
const jumlah = z.number().int().min(1).max(BATAS_TEKNIS_PROMO.kuotaMaks);
const waktu = z.iso.datetime({ offset: true });

/** Bentuk aturan diskon (semua kunci WAJIB dikirim; null = kosong) agar "lupa kirim" ≠ "kosong". */
const skemaDataDiskon = z.strictObject({
  nama: z.string().trim().min(3).max(BATAS_TEKNIS_PROMO.namaMaks),
  labelTampil: z.string().trim().min(1).max(BATAS_TEKNIS_PROMO.labelMaks).nullable(),
  jenis: z.enum(JENIS_DISKON),
  /** PERSEN dalam basis poin (1 bp = 0,01 %), < 100 %. */
  nilaiBp: z.number().int().min(1).max(9_999).nullable(),
  nilaiRp: rp.nullable(),
  cakupanJenis: z.enum(CAKUPAN_DISKON),
  cakupanIds: z.array(z.uuid()).max(BATAS_TEKNIS_PROMO.idCakupanMaks),
  level: z.enum(LEVEL_HARGA).nullable(),
  minimalBelanjaRp: rp.nullable(),
  berlakuMulai: waktu,
  berlakuSampai: waktu,
  kuota: jumlah.nullable(),
  maksPerAkun: jumlah.nullable(),
  aktif: z.boolean(),
});
const skemaDataGratis = z.strictObject({
  nama: z.string().trim().min(3).max(BATAS_TEKNIS_PROMO.namaMaks),
  minimalBelanjaRp: rp.nullable(),
  zonaId: z.uuid().nullable(),
  level: z.enum(LEVEL_HARGA).nullable(),
  berlakuMulai: waktu,
  berlakuSampai: waktu,
  subsidiJenis: z.enum(SUBSIDI_ONGKIR),
  subsidiMaksRp: rp.nullable(),
  kuota: jumlah.nullable(),
  maksPerAkun: jumlah.nullable(),
  aktif: z.boolean(),
});
const skemaPratinjau = z.strictObject({
  jenis: z.enum(JENIS_DISKON),
  nilaiBp: z.number().int().min(1).max(9_999).nullable(),
  nilaiRp: rp.nullable(),
  cakupanJenis: z.enum(CAKUPAN_DISKON),
  cakupanIds: z.array(z.uuid()).max(BATAS_TEKNIS_PROMO.idCakupanMaks),
});
const skemaStatus = z.strictObject({
  aktif: z.boolean(),
  versiSebelum: versi,
  alasan: alasanWajib,
  kodeTotp,
});
const paramId = z.object({ id: z.uuid() });

type BodyDiskon = z.infer<typeof skemaDataDiskon>;
type BodyGratis = z.infer<typeof skemaDataGratis>;

const keDataDiskon = (b: BodyDiskon): DataAturanDiskonAdmin => ({
  ...b,
  berlakuMulai: new Date(b.berlakuMulai),
  berlakuSampai: new Date(b.berlakuSampai),
});
const keDataGratis = (b: BodyGratis): DataAturanGratisOngkirAdmin => ({
  ...b,
  berlakuMulai: new Date(b.berlakuMulai),
  berlakuSampai: new Date(b.berlakuSampai),
});
const dariDiskon = (a: AturanDiskonTersimpan): DataAturanDiskonAdmin => ({
  nama: a.nama,
  labelTampil: a.labelTampil,
  jenis: a.jenis,
  nilaiBp: a.nilaiBp,
  nilaiRp: a.nilaiRp,
  cakupanJenis: a.cakupanJenis,
  cakupanIds: a.cakupanIds,
  level: a.level,
  minimalBelanjaRp: a.minimalBelanjaRp,
  berlakuMulai: a.berlakuMulai,
  berlakuSampai: a.berlakuSampai,
  kuota: a.kuota,
  maksPerAkun: a.maksPerAkun,
  aktif: a.aktif,
});
const dariGratis = (a: AturanGratisOngkirTersimpan): DataAturanGratisOngkirAdmin => ({
  nama: a.nama,
  minimalBelanjaRp: a.minimalBelanjaRp,
  zonaId: a.zonaId,
  level: a.level,
  berlakuMulai: a.berlakuMulai,
  berlakuSampai: a.berlakuSampai,
  subsidiJenis: a.subsidiJenis,
  subsidiMaksRp: a.subsidiMaksRp,
  kuota: a.kuota,
  maksPerAkun: a.maksPerAkun,
  aktif: a.aktif,
});

/** DTO dampak: tanpa modal/harga (hanya status per SKU), nama untuk dibaca admin. */
function keDampak(h: HasilDampak, satuan: readonly SatuanDampakBernama[]) {
  const nama = new Map(satuan.map((s) => [s.idSatuanJual, s]));
  return {
    batasBawahDiatur: h.batasBawahDiatur,
    jumlahTerdampak: h.jumlahTerdampak,
    aman: h.aman,
    dibatasi: h.dibatasi,
    terblokir: h.terblokir,
    tolak: h.tolak,
    peringatan: h.peringatan.slice(0, 200).map((p) => ({
      idSatuanJual: p.idSatuanJual,
      idProduk: p.idProduk,
      namaProduk: nama.get(p.idSatuanJual)?.namaProduk ?? "",
      labelSatuan: nama.get(p.idSatuanJual)?.labelSatuan ?? "",
      level: p.level,
      status: p.status,
    })),
    peringatanTerpotong: h.peringatan.length > 200,
  };
}

const iso = (d: Date) => d.toISOString();
/** T-059: pra-cek "tidak ada perubahan" SEBELUM TOTP (definisi sama dengan repo; repo tetap mengulang). */
const TIDAK_ADA_PERUBAHAN = () => new GalatRepoAdmin("DITOLAK", "Tidak ada perubahan.");
const KONFLIK_ATURAN = () =>
  new GalatRepoAdmin("KONFLIK", "Aturan sudah diubah orang lain. Muat ulang lalu coba lagi.");
const angkaAtauNull = (n: number | null) => (n === null || Number.isNaN(n) ? null : n);

export function daftarRutePromoAdmin(r: Router, dep: DepRutePromoAdmin): void {
  const P = IZIN.PROMO_UBAH;

  function repo(reply: FastifyReply): RepoAdminPromo | null {
    if (!dep.promo) {
      void reply.code(503).send(GALAT.BELUM_SIAP);
      return null;
    }
    return dep.promo;
  }

  /**
   * Gerbang aktivasi diskon: β wajib diatur, dampak dihitung dari satuan tayang. Mengembalikan DTO
   * dampak, atau `null` bila balasan galat sudah dikirim.
   */
  async function gerbangDiskon(
    d: Pick<
      DataAturanDiskonAdmin,
      "jenis" | "nilaiBp" | "nilaiRp" | "cakupanJenis" | "cakupanIds" | "aktif"
    >,
    o: RepoAdminPromo,
    reply: FastifyReply,
  ): Promise<ReturnType<typeof keDampak> | null | "LEWAT"> {
    if (!d.aktif) return "LEWAT";
    if (!dep.dampak) {
      void reply.code(503).send(GALAT.DAMPAK_BELUM_SIAP);
      return null;
    }
    const [satuan, k] = await Promise.all([dep.dampak(), o.konfigurasi()]);
    const h = pratinjauDampakDiskon(d, satuan, { batasBawahBp: k.batasBawahBp });
    const dto = keDampak(h, satuan);
    if (!h.batasBawahDiatur) {
      void reply.code(422).send({
        kode: "BATAS_PROMO_BELUM_DIATUR",
        pesan:
          "Batas bawah margin promo (K-16) belum diatur pemilik. Simpan aturan sebagai nonaktif.",
      });
      return null;
    }
    if (h.tolak) {
      void reply.code(422).send({
        kode: "PROMO_DI_BAWAH_BATAS",
        pesan:
          "Diskon ini pasti melanggar batas bawah margin untuk SEMUA barang dalam cakupan, jadi tidak bisa diaktifkan.",
        dampak: dto,
      });
      return null;
    }
    return dto;
  }

  /** TOTP ulang; false = balasan 403 sudah dikirim. Dipanggil SETELAH semua prasyarat lolos. */
  async function totpLolos(req: FastifyRequest, reply: FastifyReply, kode: string) {
    if (await dep.verifikasiTotp(req, kode)) return true;
    void reply.code(403).send(GALAT.TOTP);
    return false;
  }

  function cekDiskon(d: DataAturanDiskonAdmin, terpakai: number): void {
    const c = cekAturanDiskonAdmin(d, terpakai);
    if (!c.ok) throw new GalatRepoAdmin("DITOLAK", c.alasan);
  }
  function cekGratis(d: DataAturanGratisOngkirAdmin, terpakai: number): void {
    const c = cekAturanGratisOngkirAdmin(d, terpakai);
    if (!c.ok) throw new GalatRepoAdmin("DITOLAK", c.alasan);
  }

  r.get("/promo", { config: { izinAdmin: P } }, async (_req, reply) => {
    const o = repo(reply);
    if (!o) return reply;
    const [k, diskon, gratis] = await Promise.all([
      o.konfigurasi(),
      o.daftarDiskon(),
      o.daftarGratisOngkir(),
    ]);
    return {
      konfigurasi: { batasBawahBp: k.batasBawahBp, rusak: k.rusak, versi: k.versi },
      diskon: diskon.map((a) => ({
        id: a.id,
        nama: a.nama,
        labelTampil: a.labelTampil,
        jenis: a.jenis,
        nilaiBp: angkaAtauNull(a.nilaiBp),
        nilaiRp: a.nilaiRp,
        cakupanJenis: a.cakupanJenis,
        cakupanIds: a.cakupanIds,
        level: a.level,
        minimalBelanjaRp: a.minimalBelanjaRp,
        berlakuMulai: iso(a.berlakuMulai),
        berlakuSampai: iso(a.berlakuSampai),
        kuota: a.kuota,
        terpakai: a.terpakai,
        maksPerAkun: a.maksPerAkun,
        aktif: a.aktif,
        versi: a.versi,
      })),
      gratisOngkir: gratis.map((a) => ({
        id: a.id,
        nama: a.nama,
        minimalBelanjaRp: a.minimalBelanjaRp,
        zonaId: a.zonaId,
        level: a.level,
        berlakuMulai: iso(a.berlakuMulai),
        berlakuSampai: iso(a.berlakuSampai),
        subsidiJenis: a.subsidiJenis,
        subsidiMaksRp: a.subsidiMaksRp,
        kuota: a.kuota,
        terpakai: a.terpakai,
        maksPerAkun: a.maksPerAkun,
        aktif: a.aktif,
        versi: a.versi,
      })),
      batas: { ...BATAS_TEKNIS_PROMO },
    };
  });

  r.put(
    "/promo/konfigurasi",
    {
      config: { izinAdmin: IZIN.KONFIGURASI_UBAH },
      schema: {
        body: z.strictObject({
          batasBawahBp: z.number().int().min(0).max(BATAS_TEKNIS_PROMO.batasBawahBpMaks).nullable(),
          versiSebelum: versi.nullable(),
          alasan: alasanWajib,
          kodeTotp,
        }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const b = req.body;
      // Prasyarat sebelum TOTP dipakai (repo mengulang di bawah kunci baris).
      const k = await o.konfigurasi();
      if (k.versi !== b.versiSebelum) {
        throw new GalatRepoAdmin("KONFLIK", "Konfigurasi sudah diubah orang lain. Muat ulang.");
      }
      if (!k.rusak && k.batasBawahBp === b.batasBawahBp) {
        throw new GalatRepoAdmin("DITOLAK", "Tidak ada perubahan.");
      }
      if (!(await totpLolos(req, reply, b.kodeTotp))) return reply;
      await o.aturKonfigurasi(
        b.batasBawahBp,
        b.versiSebelum,
        dep.konteks(req, IZIN.KONFIGURASI_UBAH, b.alasan),
      );
      return reply.code(204).send();
    },
  );

  r.post(
    "/promo/diskon/pratinjau",
    { config: { izinAdmin: P }, schema: { body: skemaPratinjau } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      if (!dep.dampak) return reply.code(503).send(GALAT.DAMPAK_BELUM_SIAP);
      const [satuan, k] = await Promise.all([dep.dampak(), o.konfigurasi()]);
      return keDampak(
        pratinjauDampakDiskon(req.body, satuan, { batasBawahBp: k.batasBawahBp }),
        satuan,
      );
    },
  );

  r.post(
    "/promo/diskon",
    {
      config: { izinAdmin: P },
      schema: { body: skemaDataDiskon.extend({ alasan: alasanWajib, kodeTotp }) },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const { alasan, kodeTotp: kode, ...isi } = req.body;
      const d = keDataDiskon(isi);
      cekDiskon(d, 0);
      const dampak = await gerbangDiskon(d, o, reply);
      if (dampak === null) return reply;
      if (!(await totpLolos(req, reply, kode))) return reply;
      const id = await o.buatDiskon(d, dep.konteks(req, P, alasan));
      return reply.code(201).send({ id, dampak: dampak === "LEWAT" ? null : dampak });
    },
  );

  r.put(
    "/promo/diskon/:id",
    {
      config: { izinAdmin: P },
      schema: {
        params: paramId,
        body: skemaDataDiskon.extend({ versiSebelum: versi, alasan: alasanWajib, kodeTotp }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const { alasan, versiSebelum, kodeTotp: kode, ...isi } = req.body;
      const lama = await o.ambilDiskon(req.params.id);
      if (!lama) throw new GalatRepoAdmin("TIDAK_ADA", "Aturan diskon tidak ditemukan.");
      if (lama.versi !== versiSebelum) throw KONFLIK_ATURAN();
      const d = keDataDiskon(isi);
      if (aturanDiskonSama(lama, d)) throw TIDAK_ADA_PERUBAHAN();
      cekDiskon(d, lama.terpakai);
      const dampak = await gerbangDiskon(d, o, reply);
      if (dampak === null) return reply;
      if (!(await totpLolos(req, reply, kode))) return reply;
      await o.ubahDiskon(req.params.id, d, versiSebelum, dep.konteks(req, P, alasan));
      return { dampak: dampak === "LEWAT" ? null : dampak };
    },
  );

  r.patch(
    "/promo/diskon/:id/status",
    { config: { izinAdmin: P }, schema: { params: paramId, body: skemaStatus } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const lama = await o.ambilDiskon(req.params.id);
      if (!lama) throw new GalatRepoAdmin("TIDAK_ADA", "Aturan diskon tidak ditemukan.");
      if (lama.versi !== req.body.versiSebelum) throw KONFLIK_ATURAN();
      const d = { ...dariDiskon(lama), aktif: req.body.aktif };
      if (aturanDiskonSama(lama, d)) throw TIDAK_ADA_PERUBAHAN();
      cekDiskon(d, lama.terpakai);
      const dampak = await gerbangDiskon(d, o, reply);
      if (dampak === null) return reply;
      if (!(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      await o.ubahDiskon(
        req.params.id,
        d,
        req.body.versiSebelum,
        dep.konteks(req, P, req.body.alasan),
      );
      return { dampak: dampak === "LEWAT" ? null : dampak };
    },
  );

  r.post(
    "/promo/gratis-ongkir",
    {
      config: { izinAdmin: P },
      schema: { body: skemaDataGratis.extend({ alasan: alasanWajib, kodeTotp }) },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const { alasan, kodeTotp: kode, ...isi } = req.body;
      const d = keDataGratis(isi);
      cekGratis(d, 0);
      if (!(await totpLolos(req, reply, kode))) return reply;
      const id = await o.buatGratisOngkir(d, dep.konteks(req, P, alasan));
      return reply.code(201).send({ id });
    },
  );

  r.put(
    "/promo/gratis-ongkir/:id",
    {
      config: { izinAdmin: P },
      schema: {
        params: paramId,
        body: skemaDataGratis.extend({ versiSebelum: versi, alasan: alasanWajib, kodeTotp }),
      },
    },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const { alasan, versiSebelum, kodeTotp: kode, ...isi } = req.body;
      const lama = await o.ambilGratisOngkir(req.params.id);
      if (!lama) throw new GalatRepoAdmin("TIDAK_ADA", "Aturan gratis ongkir tidak ditemukan.");
      if (lama.versi !== versiSebelum) throw KONFLIK_ATURAN();
      const d = keDataGratis(isi);
      if (aturanGratisOngkirSama(lama, d)) throw TIDAK_ADA_PERUBAHAN();
      cekGratis(d, lama.terpakai);
      if (!(await totpLolos(req, reply, kode))) return reply;
      await o.ubahGratisOngkir(req.params.id, d, versiSebelum, dep.konteks(req, P, alasan));
      return reply.code(204).send();
    },
  );

  r.patch(
    "/promo/gratis-ongkir/:id/status",
    { config: { izinAdmin: P }, schema: { params: paramId, body: skemaStatus } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      const lama = await o.ambilGratisOngkir(req.params.id);
      if (!lama) throw new GalatRepoAdmin("TIDAK_ADA", "Aturan gratis ongkir tidak ditemukan.");
      if (lama.versi !== req.body.versiSebelum) throw KONFLIK_ATURAN();
      const d = { ...dariGratis(lama), aktif: req.body.aktif };
      if (aturanGratisOngkirSama(lama, d)) throw TIDAK_ADA_PERUBAHAN();
      cekGratis(d, lama.terpakai);
      if (!(await totpLolos(req, reply, req.body.kodeTotp))) return reply;
      await o.ubahGratisOngkir(
        req.params.id,
        d,
        req.body.versiSebelum,
        dep.konteks(req, P, req.body.alasan),
      );
      return reply.code(204).send();
    },
  );
}
