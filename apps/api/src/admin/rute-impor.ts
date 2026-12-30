// Rute impor CSV produk (T-038), didaftarkan DI DALAM plugin `ruteAdmin` sehingga mewarisi lapis T-036: sesi
// penuh ber-TOTP (H9), CSRF untuk mutasi, Origin/Sec-Fetch-Site, JSON saja, batas laju umum, RBAC per rute.
//   GET  /api/admin/impor-produk/template     unduh template CSV (contoh FIKTIF, tanpa angka)   produk.impor
//   POST /api/admin/impor-produk/pratinjau    unggah → baca aman → validasi → hasil per baris   produk.impor
//   POST /api/admin/impor-produk/terapkan     konfirmasi: TOTP ulang + alasan + kunci           produk.impor
//
// Berkas dikirim sebagai base64 di JSON (byte mentah → hash SHA-256, cek UTF-8/BOM di server). Konfirmasi
// mengirim ULANG berkas yang sama + `hashBerkas` + `tandaPratinjau` (hash hasil pratinjau yang dilihat admin):
// server menyusun ulang rencana atas data segar di dalam transaksi; beda → 409 PRATINJAU_BERUBAH (tidak ada
// yang ditulis). `kunci` (uuid per pratinjau) = idempotensi: kirim ulang/paralel → hasil tersimpan, efek sekali.
// Pra-cek (berkas, tanda, ada perubahan) dilakukan SEBELUM kode TOTP dipakai (sama dengan T-037).
import { createHash } from "node:crypto";
import { GalatImpor, type KonteksLog, type RepoImporProduk } from "@nekat/db";
import {
  bacaBerkasImpor,
  BATAS_IMPOR,
  IZIN,
  KOLOM_BUTUH_IZIN_HARGA,
  kunciSkuImpor,
  punyaIzin,
  rencanakanImpor,
  templateCsvImpor,
  uraiBarisImpor,
  type AturanDiskon,
  type BarisImpor,
  type KonfigurasiHarga,
  type RencanaImpor,
} from "@nekat/domain";
import type { NamaSumberInventory } from "@nekat/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { BatasLaju } from "./http-util.js";
import type { SumberPromoHarga } from "./rute-harga.js";

type Router = Parameters<FastifyPluginCallbackZod>[0];

export interface DepRuteImporAdmin {
  readonly repo: RepoImporProduk | null;
  readonly sumber: NamaSumberInventory;
  readonly konfigurasiHarga: KonfigurasiHarga;
  readonly promo: SumberPromoHarga | null;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
  readonly izinSesi: (req: FastifyRequest) => ReadonlySet<string>;
  readonly adminId: (req: FastifyRequest) => string;
  /** TOTP ulang per konfirmasi; false = kode salah / sudah dipakai / akun terkunci. */
  readonly verifikasiTotp: (req: FastifyRequest, kode: string) => Promise<boolean>;
  /** Dipanggil setelah impor diterapkan (kosongkan cache katalog). */
  readonly setelahTerapkan?: (() => void) | undefined;
  /** Batas pratinjau + konfirmasi per admin per menit (bawaan 20). */
  readonly batasPerMenit?: number | undefined;
  readonly sekarang?: (() => Date) | undefined;
  readonly buatId?: (() => string) | undefined;
}

/** Galat bersama rute impor CSV (produk T-038, stok T-079). */
export const GALAT_IMPOR = {
  BELUM_SIAP: { kode: "IMPOR_BELUM_SIAP", pesan: "Impor produk belum tersedia di server ini." },
  TOTP: {
    kode: "TOTP_TIDAK_VALID",
    pesan:
      "Kode authenticator salah atau sudah dipakai. Tunggu kode berikutnya (30 detik) lalu coba lagi.",
  },
  TERLALU_SERING: {
    kode: "TERLALU_SERING",
    pesan: "Terlalu banyak unggahan. Tunggu sebentar lalu coba lagi.",
  },
  BASE64: {
    kode: "BERKAS_TIDAK_VALID",
    pesan: "Isi berkas tidak terbaca. Unggah ulang berkas CSV.",
  },
  BERUBAH: {
    kode: "PRATINJAU_BERUBAH",
    pesan:
      "Hasil impor berbeda dengan pratinjau (berkas atau data berubah sejak pratinjau). Tidak ada yang diterapkan; ulangi pratinjau.",
  },
  KUNCI: {
    kode: "KUNCI_DIPAKAI",
    pesan: "Kunci konfirmasi ini sudah dipakai untuk berkas lain. Ulangi pratinjau.",
  },
  TANPA_PERUBAHAN: {
    kode: "TIDAK_ADA_PERUBAHAN",
    pesan:
      "Tidak ada baris valid yang mengubah data. Perbaiki baris bergalat atau periksa isi berkas.",
  },
} as const;
const GALAT = GALAT_IMPOR;

function adaKontrol(v: string): boolean {
  for (let i = 0; i < v.length; i++) {
    const k = v.charCodeAt(i);
    if ((k < 32 && k !== 9 && k !== 10 && k !== 13) || k === 127) return true;
  }
  return false;
}

/** base64 standar; panjang maksimal setara batas byte berkas. */
const MAKS_BASE64 = Math.ceil(BATAS_IMPOR.maksByte / 3) * 4;
export const berkasBase64 = z
  .string()
  .min(1)
  .max(MAKS_BASE64 + 4)
  .regex(/^[A-Za-z0-9+/]+={0,2}$/);
export const namaBerkas = z
  .string()
  .trim()
  .max(200)
  .refine((v) => !adaKontrol(v), "Memuat karakter kontrol")
  .optional();
const skemaPratinjau = z.strictObject({ berkasBase64, namaBerkas });
/** Field konfirmasi impor bersama (produk T-038, stok T-079). */
export const fieldTerapkanImpor = {
  berkasBase64,
  namaBerkas,
  hashBerkas: z.string().regex(/^[0-9a-f]{64}$/),
  tandaPratinjau: z.string().regex(/^[0-9a-f]{64}$/),
  kunci: z.uuid(),
  alasan: z
    .string()
    .trim()
    .min(3)
    .max(500)
    .refine((v) => !adaKontrol(v), "Memuat karakter kontrol"),
  kodeTotp: z.string().regex(/^\d{6}$/),
};
const skemaTerapkan = z.strictObject(fieldTerapkanImpor);

/** Batas body JSON: base64 berkas + sedikit ruang field lain. */
export const BATAS_BODY_IMPOR = MAKS_BASE64 + 64 * 1024;
const BATAS_BODY = BATAS_BODY_IMPOR;

export function sha256(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Decode base64 KETAT (encode ulang harus sama persis). null = tidak sah. */
export function decodeBase64(s: string): Buffer | null {
  const b = Buffer.from(s, "base64");
  return b.toString("base64") === s ? b : null;
}

export function daftarRuteImporAdmin(r: Router, dep: DepRuteImporAdmin): void {
  const I = IZIN.PRODUK_IMPOR;
  const sekarang = dep.sekarang ?? (() => new Date());
  const buatId = dep.buatId ?? (() => crypto.randomUUID());
  const batas = new BatasLaju({ maks: dep.batasPerMenit ?? 20, jendelaMs: 60_000 });

  function repo(reply: FastifyReply): RepoImporProduk | null {
    if (!dep.repo) {
      void reply.code(503).send(GALAT.BELUM_SIAP);
      return null;
    }
    return dep.repo;
  }

  function lewatBatas(req: FastifyRequest, reply: FastifyReply): boolean {
    const k = dep.adminId(req);
    if (batas.ambil(k)) return false;
    void reply.header("retry-after", String(batas.sisaDetik(k)));
    void reply.code(429).send(GALAT.TERLALU_SERING);
    return true;
  }

  async function bacaPromo(): Promise<{ aturan: AturanDiskon[]; batasBawahBp: number | null }> {
    if (!dep.promo) return { aturan: [], batasBawahBp: null };
    const [aturan, k] = await Promise.all([dep.promo.aturanDiskonAktif(), dep.promo.konfigurasi()]);
    return { aturan, batasBawahBp: k.batasBawahBp };
  }

  type Terbaca =
    | {
        ok: true;
        hash: string;
        baris: BarisImpor[];
        pemisah: string;
        adaBom: boolean;
        kunciSku: string[];
      }
    | { ok: false; status: number; badan: Record<string, unknown> };

  function bacaBerkas(b64: string): Terbaca {
    const bytes = decodeBase64(b64);
    if (!bytes) return { ok: false, status: 400, badan: GALAT.BASE64 };
    const hash = sha256(bytes);
    const h = bacaBerkasImpor(bytes);
    if (!h.ok) {
      return {
        ok: false,
        status: 422,
        badan: {
          kode: "BERKAS_DITOLAK",
          pesan: "Berkas tidak bisa dibaca. Perbaiki lalu unggah lagi.",
          hashBerkas: hash,
          galatBerkas: h.galat,
        },
      };
    }
    const baris = h.baris.map(uraiBarisImpor);
    const kunciSku = [
      ...new Set(
        baris.flatMap((x) =>
          x.skuSumber === null ? [] : [kunciSkuImpor(x.skuSumber, dep.sumber)],
        ),
      ),
    ];
    return { ok: true, hash, baris, pemisah: h.pemisah, adaBom: h.adaBom, kunciSku };
  }

  function rencanakan(
    baris: readonly BarisImpor[],
    d: Awaited<ReturnType<RepoImporProduk["muatKonteks"]>>,
    izin: { harga: boolean; produk: boolean },
    promo: { aturan: AturanDiskon[]; batasBawahBp: number | null },
  ): RencanaImpor {
    return rencanakanImpor(baris, {
      sumber: dep.sumber,
      konfigurasiHarga: dep.konfigurasiHarga,
      sekarang: sekarang(),
      bolehUbahHarga: izin.harga,
      bolehUbahProduk: izin.produk,
      kategori: d.kategori,
      skuAda: d.skuAda,
      produkAda: d.produkAda,
      beratSatuan: d.beratSatuan,
      promo,
      buatId,
    });
  }

  const tandaDari = (hash: string, rencana: RencanaImpor) => sha256(`${hash}\n${rencana.tanda}`);

  r.get(
    "/impor-produk/template",
    {
      config: { izinAdmin: I },
      schema: {
        querystring: z.object({ pemisah: z.enum(["koma", "titik-koma"]).default("koma") }),
      },
    },
    async (req, reply) => {
      // `titik-koma` untuk Excel berlokal id-ID (pemisah daftar `;`).
      const tk = req.query.pemisah === "titik-koma";
      void reply.header("content-type", "text/csv; charset=utf-8");
      void reply.header(
        "content-disposition",
        `attachment; filename="template-impor-produk${tk ? "-titik-koma" : ""}.csv"`,
      );
      return reply.send(templateCsvImpor(tk ? ";" : ","));
    },
  );

  r.post(
    "/impor-produk/pratinjau",
    { config: { izinAdmin: I }, bodyLimit: BATAS_BODY, schema: { body: skemaPratinjau } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      if (lewatBatas(req, reply)) return reply;
      const t = bacaBerkas(req.body.berkasBase64);
      if (!t.ok) return reply.code(t.status).send(t.badan);
      const izinSesi = dep.izinSesi(req);
      const bolehHarga = punyaIzin(izinSesi, IZIN.HARGA_UBAH);
      const izin = { harga: bolehHarga, produk: punyaIzin(izinSesi, IZIN.PRODUK_UBAH) };
      const [konteks, promo, pernah] = await Promise.all([
        o.muatKonteks(t.kunciSku, dep.sumber),
        bacaPromo(),
        o.terakhirDenganHash(t.hash),
      ]);
      const rencana = rencanakan(t.baris, konteks, izin, promo);
      return {
        hashBerkas: t.hash,
        pemisah: t.pemisah,
        adaBom: t.adaBom,
        sumberInventori: dep.sumber,
        bolehUbahHarga: bolehHarga,
        bolehUbahProduk: izin.produk,
        ringkas: rencana.ringkas,
        baris: rencana.baris.map((b) => ({
          nomor: b.nomor,
          skuSumber: b.skuSumber,
          kodeSatuan: b.kodeSatuan,
          nama: b.nama,
          aksi: b.aksi,
          produkBaru: b.produkBaru,
          tayang: b.tayang,
          alasanTidakTayang: b.alasanTidakTayang,
          kolomBerubah: b.kolomBerubah,
          // Nilai sebelum → sesudah kolom harga/modal hanya untuk pemegang harga.ubah (sama dengan panel T-037).
          perubahan: b.perubahan.filter(
            (x) => bolehHarga || !KOLOM_BUTUH_IZIN_HARGA.includes(x.kolom),
          ),
          galat: b.galat,
          peringatan: b.peringatan,
        })),
        bisaDiterapkan: rencana.produk.length > 0,
        tandaPratinjau: tandaDari(t.hash, rencana),
        kunci: buatId(),
        pernahDiterapkan: pernah ? { id: pernah.id, pada: pernah.dibuatPada.toISOString() } : null,
      };
    },
  );

  r.post(
    "/impor-produk/terapkan",
    { config: { izinAdmin: I }, bodyLimit: BATAS_BODY, schema: { body: skemaTerapkan } },
    async (req, reply) => {
      const o = repo(reply);
      if (!o) return reply;
      if (lewatBatas(req, reply)) return reply;
      const b = req.body;
      const t = bacaBerkas(b.berkasBase64);
      if (!t.ok) return reply.code(t.status).send(t.badan);
      if (t.hash !== b.hashBerkas) return reply.code(409).send(GALAT.BERUBAH);
      const adminId = dep.adminId(req);

      // Idempotensi: kunci sudah diterapkan → hasil tersimpan (tanpa TOTP, tanpa efek).
      const ada = await o.cariKunci(b.kunci);
      if (ada) {
        if (ada.hashBerkas !== t.hash || ada.adminId !== adminId) {
          return reply.code(409).send(GALAT.KUNCI);
        }
        return { id: ada.id, diulang: true, ringkasan: ada.ringkasan };
      }

      // Pra-cek TANPA memakai kode TOTP.
      const izinSesi = dep.izinSesi(req);
      const bolehHarga = punyaIzin(izinSesi, IZIN.HARGA_UBAH);
      const izin = { harga: bolehHarga, produk: punyaIzin(izinSesi, IZIN.PRODUK_UBAH) };
      const promo = await bacaPromo();
      const pra = rencanakan(t.baris, await o.muatKonteks(t.kunciSku, dep.sumber), izin, promo);
      if (tandaDari(t.hash, pra) !== b.tandaPratinjau) return reply.code(409).send(GALAT.BERUBAH);
      if (pra.produk.length === 0) return reply.code(422).send(GALAT.TANPA_PERUBAHAN);

      if (!(await dep.verifikasiTotp(req, b.kodeTotp))) return reply.code(403).send(GALAT.TOTP);

      try {
        const h = await o.terapkan({
          kunci: b.kunci,
          hashBerkas: t.hash,
          namaBerkas: b.namaBerkas && b.namaBerkas.length > 0 ? b.namaBerkas : null,
          kunciSku: t.kunciSku,
          sumber: dep.sumber,
          rencanakan: (d) => {
            // Data segar DI DALAM transaksi (produk terkunci): harus sama persis dengan pratinjau.
            const rencana = rencanakan(t.baris, d, izin, promo);
            if (tandaDari(t.hash, rencana) !== b.tandaPratinjau) {
              throw new GalatImpor("PRATINJAU_BERUBAH", GALAT.BERUBAH.pesan);
            }
            return rencana;
          },
          log: { ...dep.konteks(req, I, b.alasan), alasan: b.alasan },
        });
        if (h.diulang) {
          return { id: h.tersimpan.id, diulang: true, ringkasan: h.tersimpan.ringkasan };
        }
        dep.setelahTerapkan?.();
        return { id: h.id, diulang: false, ringkasan: h.ringkasan };
      } catch (err) {
        if (err instanceof GalatImpor) {
          const status = err.kode === "TIDAK_ADA_PERUBAHAN" ? 422 : 409;
          return reply.code(status).send({ kode: err.kode, pesan: err.alasan });
        }
        throw err;
      }
    },
  );
}
