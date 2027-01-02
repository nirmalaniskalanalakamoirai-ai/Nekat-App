// Rute impor CSV stok per gudang (T-079, S-16; spec T-077 §6.1 butir 3, §6.3), didaftarkan DI DALAM plugin
// `ruteAdmin` (sesi ber-TOTP, CSRF, Origin, JSON, batas laju umum, cakupan, RBAC per rute). Kelas cakupan GUDANG:
// `kode_gudang` di luar cakupan admin = tidak dikenal (galat baris identik `GUDANG_TIDAK_DIKENAL`).
//   GET  /api/admin/impor-stok/template     template CSV (contoh FIKTIF CONTOH-*, selalu ditolak)   stok.impor
//   POST /api/admin/impor-stok/pratinjau    unggah → baca aman → rencana per baris                  stok.impor
//   POST /api/admin/impor-stok/terapkan     TOTP ulang + alasan + kunci (+ konfirmasi di bawah terikat)
// Mode `gudang` → 409 STOK_HANYA_BACA (stok milik Gudang). Pembacaan berkas, skema base64, batas body, dan tanda
// pratinjau memakai bagian yang SAMA dengan impor produk (`rute-impor.ts`, T-038 §2.1).
import {
  GalatImporStok,
  type DataKonteksImporStok,
  type KonteksLog,
  type RepoImporStok,
} from "@nekat/db";
import {
  bacaBerkasImporStok,
  IZIN,
  rencanakanImporStok,
  templateCsvImporStok,
  uraiBarisImporStok,
  type BarisImporStok,
  type RencanaImporStok,
} from "@nekat/domain";
import type { NamaSumberInventory } from "@nekat/shared";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { FastifyPluginCallbackZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { BatasLaju } from "./http-util.js";
import {
  BATAS_BODY_IMPOR,
  berkasBase64,
  decodeBase64,
  fieldTerapkanImpor,
  GALAT_IMPOR,
  namaBerkas,
  sha256,
} from "./rute-impor.js";

type Router = Parameters<FastifyPluginCallbackZod>[0];

export interface DepRuteImporStokAdmin {
  readonly repo: RepoImporStok | null;
  readonly sumber: NamaSumberInventory;
  readonly konteks: (req: FastifyRequest, izinKode: string, alasan: string) => KonteksLog;
  readonly adminId: (req: FastifyRequest) => string;
  /** Saringan cakupan gudang sesi (null = SEMUA). */
  readonly saringanGudang: (req: FastifyRequest) => readonly string[] | null;
  readonly verifikasiTotp: (req: FastifyRequest, kode: string) => Promise<boolean>;
  /** Dipanggil setelah impor diterapkan (kosongkan cache katalog). */
  readonly setelahTerapkan?: (() => void) | undefined;
  readonly batasPerMenit?: number | undefined;
  readonly buatId?: (() => string) | undefined;
}

const GALAT = {
  BELUM_SIAP: { kode: "IMPOR_BELUM_SIAP", pesan: "Impor stok belum tersedia di server ini." },
  HANYA_BACA: {
    kode: "STOK_HANYA_BACA",
    pesan: "Stok diambil dari Gudang (INVENTORY_SOURCE=gudang); impor stok hanya untuk mode lokal.",
  },
  ADA_GALAT: {
    kode: "ADA_BARIS_GALAT",
    pesan:
      "Ada baris bergalat. Impor stok atomik: tidak ada yang diterapkan; perbaiki berkas lalu ulangi.",
  },
  TANPA_PERUBAHAN: { kode: "TIDAK_ADA_PERUBAHAN", pesan: "Tidak ada baris yang mengubah stok." },
  DI_BAWAH_TERIKAT: {
    kode: "STOK_DI_BAWAH_TERIKAT",
    pesan:
      "Ada stok baru di bawah jumlah terikat pesanan. Centang konfirmasi untuk tetap menerapkan.",
  },
} as const;

const skemaPratinjau = z.strictObject({ berkasBase64, namaBerkas });
const skemaTerapkan = z.strictObject({
  ...fieldTerapkanImpor,
  konfirmasiDiBawahTerikat: z.boolean().optional(),
});

export function daftarRuteImporStokAdmin(r: Router, dep: DepRuteImporStokAdmin): void {
  const I = IZIN.STOK_IMPOR;
  const buatId = dep.buatId ?? (() => crypto.randomUUID());
  const batas = new BatasLaju({ maks: dep.batasPerMenit ?? 20, jendelaMs: 60_000 });
  const config = { izinAdmin: I, cakupanGudang: "GUDANG" } as const;

  function siap(reply: FastifyReply): RepoImporStok | null {
    if (dep.sumber !== "local") {
      void reply.code(409).send(GALAT.HANYA_BACA);
      return null;
    }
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
    void reply.code(429).send(GALAT_IMPOR.TERLALU_SERING);
    return true;
  }

  type Terbaca =
    | {
        ok: true;
        hash: string;
        baris: BarisImporStok[];
        pemisah: string;
        adaBom: boolean;
        skuSumber: string[];
      }
    | { ok: false; status: number; badan: Record<string, unknown> };

  function bacaBerkas(b64: string): Terbaca {
    const bytes = decodeBase64(b64);
    if (!bytes) return { ok: false, status: 400, badan: GALAT_IMPOR.BASE64 };
    const hash = sha256(bytes);
    const h = bacaBerkasImporStok(bytes);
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
    const baris = h.baris.map(uraiBarisImporStok);
    const skuSumber = [
      ...new Set(baris.flatMap((x) => (x.skuSumber === null ? [] : [x.skuSumber]))),
    ];
    return { ok: true, hash, baris, pemisah: h.pemisah, adaBom: h.adaBom, skuSumber };
  }

  const rencanakan = (
    req: FastifyRequest,
    baris: readonly BarisImporStok[],
    d: DataKonteksImporStok,
  ): RencanaImporStok => rencanakanImporStok(baris, { ...d, cakupan: dep.saringanGudang(req) });
  const tandaDari = (hash: string, rencana: RencanaImporStok) =>
    sha256(`${hash}\n${rencana.tanda}`);

  r.get(
    "/impor-stok/template",
    {
      config,
      schema: {
        querystring: z.object({ pemisah: z.enum(["koma", "titik-koma"]).default("koma") }),
      },
    },
    async (req, reply) => {
      const tk = req.query.pemisah === "titik-koma";
      void reply.header("content-type", "text/csv; charset=utf-8");
      void reply.header(
        "content-disposition",
        `attachment; filename="template-impor-stok${tk ? "-titik-koma" : ""}.csv"`,
      );
      return reply.send(templateCsvImporStok(tk ? ";" : ","));
    },
  );

  r.post(
    "/impor-stok/pratinjau",
    { config, bodyLimit: BATAS_BODY_IMPOR, schema: { body: skemaPratinjau } },
    async (req, reply) => {
      const o = siap(reply);
      if (!o) return reply;
      if (lewatBatas(req, reply)) return reply;
      const t = bacaBerkas(req.body.berkasBase64);
      if (!t.ok) return reply.code(t.status).send(t.badan);
      const [konteks, pernah] = await Promise.all([
        o.muatKonteks(t.skuSumber),
        // Jejak "pernah diterapkan" hanya milik admin ini (tanpa membocorkan impor admin gudang lain).
        o.terakhirDenganHash(t.hash, dep.adminId(req)),
      ]);
      const rencana = rencanakan(req, t.baris, konteks);
      return {
        hashBerkas: t.hash,
        pemisah: t.pemisah,
        adaBom: t.adaBom,
        ringkas: rencana.ringkas,
        perGudang: rencana.perGudang.map((g) => ({
          kode: g.kode,
          baru: g.baru,
          ubah: g.ubah,
          tetap: g.tetap,
          diBawahTerikat: g.diBawahTerikat,
        })),
        baris: rencana.baris.map((b) => ({
          nomor: b.nomor,
          skuSumber: b.skuSumber,
          kodeGudang: b.kodeGudang,
          aksi: b.aksi,
          tersediaLama: b.tersediaLama,
          tersediaBaru: b.tersediaBaru,
          terikat: b.terikat,
          peringatan: b.diBawahTerikat ? ["DI_BAWAH_TERIKAT"] : [],
          galat: b.galat,
        })),
        bisaDiterapkan: rencana.bisaDiterapkan,
        perluKonfirmasi: rencana.perluKonfirmasi,
        tandaPratinjau: tandaDari(t.hash, rencana),
        kunci: buatId(),
        pernahDiterapkan: pernah ? { id: pernah.id, pada: pernah.dibuatPada.toISOString() } : null,
      };
    },
  );

  r.post(
    "/impor-stok/terapkan",
    { config, bodyLimit: BATAS_BODY_IMPOR, schema: { body: skemaTerapkan } },
    async (req, reply) => {
      const o = siap(reply);
      if (!o) return reply;
      if (lewatBatas(req, reply)) return reply;
      const b = req.body;
      const t = bacaBerkas(b.berkasBase64);
      if (!t.ok) return reply.code(t.status).send(t.badan);
      if (t.hash !== b.hashBerkas) return reply.code(409).send(GALAT_IMPOR.BERUBAH);
      const adminId = dep.adminId(req);

      // Idempotensi: kunci sudah diterapkan → hasil tersimpan (tanpa TOTP, tanpa efek).
      const ada = await o.cariKunci(b.kunci);
      if (ada) {
        if (ada.hashBerkas !== t.hash || ada.adminId !== adminId) {
          return reply.code(409).send(GALAT_IMPOR.KUNCI);
        }
        return { id: ada.id, diulang: true, ringkasan: ada.ringkasan };
      }

      // Pra-cek TANPA memakai kode TOTP.
      const pra = rencanakan(req, t.baris, await o.muatKonteks(t.skuSumber));
      if (tandaDari(t.hash, pra) !== b.tandaPratinjau) {
        return reply.code(409).send(GALAT_IMPOR.BERUBAH);
      }
      if (pra.ringkas.galat > 0) return reply.code(422).send(GALAT.ADA_GALAT);
      if (pra.perubahan.length === 0) return reply.code(422).send(GALAT.TANPA_PERUBAHAN);
      const konfirmasi = b.konfirmasiDiBawahTerikat === true;
      if (pra.perluKonfirmasi && !konfirmasi) {
        return reply.code(409).send(GALAT.DI_BAWAH_TERIKAT);
      }

      if (!(await dep.verifikasiTotp(req, b.kodeTotp))) {
        return reply.code(403).send(GALAT_IMPOR.TOTP);
      }

      try {
        const h = await o.terapkan({
          kunci: b.kunci,
          hashBerkas: t.hash,
          namaBerkas: b.namaBerkas && b.namaBerkas.length > 0 ? b.namaBerkas : null,
          skuSumber: t.skuSumber,
          konfirmasiDiBawahTerikat: konfirmasi,
          rencanakan: (d) => {
            // Data segar DI DALAM transaksi (baris terkunci): harus sama persis dengan pratinjau.
            const rencana = rencanakan(req, t.baris, d);
            if (tandaDari(t.hash, rencana) !== b.tandaPratinjau) {
              throw new GalatImporStok("PRATINJAU_BERUBAH", GALAT_IMPOR.BERUBAH.pesan);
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
        if (err instanceof GalatImporStok) {
          const status =
            err.kode === "TIDAK_ADA_PERUBAHAN" || err.kode === "ADA_BARIS_GALAT" ? 422 : 409;
          return reply.code(status).send({ kode: err.kode, pesan: err.alasan });
        }
        throw err;
      }
    },
  );
}
