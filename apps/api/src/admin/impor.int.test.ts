// Tes integrasi impor CSV produk (T-038) terhadap PostgreSQL NYATA:
// template → pratinjau → konfirmasi (TOTP ulang + alasan + kunci) → produk/SKU/satuan/harga tertulis, katalog baru;
// konfirmasi ulang & paralel → efek sekali; data berubah sejak pratinjau → 409 tanpa tulis; pagar harga tidak bisa
// dilewati (domain DAN lapis DB 0018 dengan SAVEPOINT per produk); izin produk.impor / harga.ubah, TOTP, CSRF;
// injeksi formula; berkas besar (5.000 baris). Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF.
import { randomBytes, randomUUID } from "node:crypto";
import {
  buatDb,
  buatPembacaSnapshotInventori,
  buatRepoAdminHarga,
  buatRepoAdminKatalog,
  buatRepoAuthAdmin,
  buatRepoImporProduk,
  buatRepoKatalog,
  GalatImpor,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
} from "@nekat/db";
import {
  bacaBerkasImpor,
  KOLOM_IMPOR,
  KONFIGURASI_HARGA_BAWAAN,
  rencanakanImpor,
  uraiBarisImpor,
} from "@nekat/domain";
import type { KonfigLokasi } from "@nekat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { LayananKatalog } from "../katalog/layanan.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI } from "./palsu.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-integrasi-impor";
const ORIGIN = "https://nekat.contoh";
const LOKASI: KonfigLokasi = {
  versi: 1,
  uji: true,
  gudang: [{ kode: "g-int-impor", nama: "Gudang Uji", jenis: "PUSAT", lat: -6.2, lng: 106.6 }],
  zona: [
    {
      kode: "z-int-impor",
      namaKelurahan: "Kelurahan Uji",
      gudang: "g-int-impor",
      dropPoint: [
        { kode: "dp-int-impor", nama: "DP Uji", lat: -6.2, lng: 106.6, radiusMeter: 2500 },
      ],
    },
  ],
};

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

interface Admin {
  readonly rahasia: Buffer;
  readonly hp: string;
  h: Record<string, string>;
}

/** CSV dengan kolom penuh (pemisah koma). Sel yang memuat koma dikutip. */
function csv(...baris: Record<string, string>[]): string {
  const sel = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [
    KOLOM_IMPOR.join(","),
    ...baris.map((d) => KOLOM_IMPOR.map((k) => sel(d[k] ?? "")).join(",")),
  ].join("\r\n");
}
const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");

interface Pratinjau {
  hashBerkas: string;
  tandaPratinjau: string;
  kunci: string;
  bisaDiterapkan: boolean;
  ringkas: { total: number; baru: number; ubah: number; tetap: number; galat: number };
  baris: {
    nomor: number;
    aksi: string;
    tayang: boolean | null;
    kolomBerubah: string[];
    galat: { kolom: string | null; kode: string }[];
    peringatan: { kode: string }[];
  }[];
  pernahDiterapkan: { id: string } | null;
}

describe.skipIf(!URL_ADMIN)("impor CSV produk (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_impor_${randomBytes(4).toString("hex")}`;
  let jam = new Date();
  let app: ReturnType<typeof buatApp>;
  let katalog: LayananKatalog;
  const id: Record<string, string> = {};
  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const n = async (s: string, p: unknown[] = []) => Number((await q(s, p))[0]?.["n"]);
  const admin: Record<"owner" | "impor" | "cs", Admin> = {
    owner: { rahasia: buatRahasiaTotp(), hp: "+6281300000381", h: {} },
    impor: { rahasia: buatRahasiaTotp(), hp: "+6281300000382", h: {} },
    cs: { rahasia: buatRahasiaTotp(), hp: "+6281300000383", h: {} },
  };
  const totp = (a: Admin) => {
    jam = new Date(jam.getTime() + 30_000);
    return kodeTotp(a.rahasia, langkahTotp(jam));
  };

  async function masuk(a: Admin) {
    jam = new Date(jam.getTime() + 30_000);
    const r1 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk",
      headers: { origin: ORIGIN },
      payload: { nomorHp: a.hp, kataSandi: SANDI },
    });
    expect(r1.statusCode).toBe(200);
    const pra = cookieDari(r1.headers["set-cookie"], COOKIE_PRA);
    const r2 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk/totp",
      headers: {
        cookie: `${COOKIE_PRA}=${pra}`,
        "x-csrf-token": r1.json<{ csrfToken: string }>().csrfToken,
        origin: ORIGIN,
      },
      payload: { kode: kodeTotp(a.rahasia, langkahTotp(jam)) },
    });
    expect(r2.statusCode).toBe(200);
    a.h = {
      cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
      "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
      origin: ORIGIN,
    };
  }

  async function pratinjau(a: Admin, isi: string) {
    return app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/pratinjau",
      headers: a.h,
      payload: { berkasBase64: b64(isi), namaBerkas: "uji.csv" },
    });
  }
  async function terapkan(a: Admin, isi: string, p: Pratinjau, o: Record<string, unknown> = {}) {
    return app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/terapkan",
      headers: a.h,
      payload: {
        berkasBase64: b64(isi),
        namaBerkas: "uji.csv",
        hashBerkas: p.hashBerkas,
        tandaPratinjau: p.tandaPratinjau,
        kunci: p.kunci,
        alasan: "Impor data uji",
        kodeTotp: totp(a),
        ...o,
      },
    });
  }
  async function pratinjauOk(a: Admin, isi: string): Promise<Pratinjau> {
    const r = await pratinjau(a, isi);
    expect(r.statusCode, r.body).toBe(200);
    return r.json<Pratinjau>();
  }

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    id["gudang"] = await satu(
      "INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-int-impor', 'Gudang Uji', 'PUSAT') RETURNING id",
    );

    const repoAuth = buatRepoAuthAdmin(db);
    for (const [k, peran] of [
      ["owner", "owner"],
      ["impor", "admin"],
      ["cs", "admin"],
    ] as const) {
      const ad = admin[k];
      const dibuat = await buatAdminBaru(
        repoAuth,
        KONFIG_UJI,
        {
          nama: `Admin ${k}`,
          nomorHpE164: ad.hp,
          peran,
          kataSandi: SANDI,
          rahasiaTotp: ad.rahasia,
          kodeKonfirmasi: kodeTotp(ad.rahasia, langkahTotp(jam)),
        },
        { sekarang: jam, scrypt: SCRYPT_UJI },
      );
      id[`admin-${k}`] = dibuat.id;
    }
    // Peran uji: impor (produk.impor + produk.ubah) TANPA harga.ubah; cs hanya produk.ubah (tanpa produk.impor).
    await q(
      `INSERT INTO peran (kode, nama) VALUES ('impor_uji', 'Impor Uji'), ('cs_uji', 'CS Uji')`,
    );
    await q(
      `INSERT INTO peran_izin (peran_kode, izin_kode) VALUES ('impor_uji', 'produk.impor'), ('impor_uji', 'produk.ubah'), ('cs_uji', 'produk.ubah')`,
    );
    for (const [k, peran] of [
      ["impor", "impor_uji"],
      ["cs", "cs_uji"],
    ] as const) {
      await q(`DELETE FROM admin_peran WHERE admin_id = $1`, [id[`admin-${k}`]]);
      await q(`INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, $2)`, [
        id[`admin-${k}`],
        peran,
      ]);
    }

    katalog = new LayananKatalog({
      repo: buatRepoKatalog(db),
      snapshot: buatPembacaSnapshotInventori(db),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      cacheMs: 600_000,
    });
    app = buatApp({
      logger: false,
      lokasi: LOKASI,
      katalog,
      admin: {
        auth: new LayananAuthAdmin({
          repo: repoAuth,
          konfig: KONFIG_UJI,
          sekarang: () => jam,
          scrypt: SCRYPT_UJI,
        }),
        katalog: buatRepoAdminKatalog(db),
        harga: buatRepoAdminHarga(db),
        imporProduk: buatRepoImporProduk(db),
        konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
        setelahSimpanHarga: () => {
          katalog.kosongkanCache();
        },
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
        batasMasukPerMenit: 100,
        batasUmumPerMenit: 10_000,
        batasImporPerMenit: 1_000,
      },
    });
    for (const k of ["owner", "impor", "cs"] as const) await masuk(admin[k]);
  });

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("template: unduh CSV (izin produk.impor), contoh fiktif ditolak saat diimpor", async () => {
    const r = await app.inject({
      method: "GET",
      url: "/api/admin/impor-produk/template",
      headers: admin.owner.h,
    });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/csv");
    expect(r.headers["content-disposition"]).toContain("template-impor-produk.csv");
    expect(r.body.startsWith("\uFEFF")).toBe(true);
    const tanpaIzin = await app.inject({
      method: "GET",
      url: "/api/admin/impor-produk/template",
      headers: admin.cs.h,
    });
    expect(tanpaIzin.statusCode).toBe(403);
    const p = await pratinjauOk(admin.owner, r.body);
    expect(p.bisaDiterapkan).toBe(false);
    expect(p.baris.every((x) => x.galat.some((g) => g.kode === "BARIS_CONTOH"))).toBe(true);
  });

  it("produk baru tanpa harga: pratinjau BARU tanpa tulis → konfirmasi → tersimpan TIDAK tayang + log", async () => {
    const isi = csv(
      {
        sku_sumber: "IMP-1",
        kode_satuan: "PCS_1",
        nama: "Gula Impor Uji",
        kategori: "sembako",
        subkategori: "gula",
        berat_gram: "1000",
        bebas_ppn: "ya",
      },
      { sku_sumber: "IMP-1", kode_satuan: "DUS", isi: "10", berat_gram: "10200" },
      {
        sku_sumber: "IMP-2",
        kode_satuan: "PCS_1",
        nama: "Kretek Uji",
        kategori: "rokok",
        subkategori: "kretek",
        berat_gram: "20",
      },
    );
    const p = await pratinjauOk(admin.owner, isi);
    expect(p.ringkas).toMatchObject({ total: 3, baru: 2, galat: 1 });
    expect(p.baris[2]?.galat.map((g) => g.kode)).toEqual(["KATEGORI_TERLARANG"]);
    expect(await n(`SELECT count(*)::int AS n FROM sku WHERE kode_sku LIKE 'IMP-%'`)).toBe(0);

    const r = await terapkan(admin.owner, isi, p);
    expect(r.statusCode, r.body).toBe(200);
    const h = r.json<{
      id: string;
      diulang: boolean;
      ringkasan: { ringkas: { baru: number; produkDiterapkan: number } };
    }>();
    expect(h.diulang).toBe(false);
    expect(h.ringkasan.ringkas).toMatchObject({ baru: 2, produkDiterapkan: 1 });
    const sj = await q(
      `SELECT sj.jenis, sj.isi_satuan_dasar, sj.berat_gram, sj.tayang, sj.alasan_tidak_tayang, p.bebas_ppn
         FROM satuan_jual sj JOIN sku s ON s.id = sj.sku_id JOIN produk p ON p.id = s.produk_id
        WHERE s.kode_sku = 'IMP-1' ORDER BY sj.isi_satuan_dasar`,
    );
    expect(
      sj.map((x) => [
        x["jenis"],
        x["isi_satuan_dasar"],
        x["berat_gram"],
        x["tayang"],
        x["bebas_ppn"],
      ]),
    ).toEqual([
      ["PCS_1", 1, 1000, false, true],
      ["DUS", 10, 10200, false, true],
    ]);
    expect(sj[0]?.["alasan_tidak_tayang"]).toContain("MODAL_KOSONG");
    // Agen tidak mengisi angka: tidak ada harga/modal yang tercipta.
    expect(await n(`SELECT count(*)::int AS n FROM harga_level`)).toBe(0);
    expect(await n(`SELECT count(*)::int AS n FROM modal_satuan_jual`)).toBe(0);
    expect(await n(`SELECT count(*)::int AS n FROM produk WHERE nama = 'Kretek Uji'`)).toBe(0);
    const log = await q(
      `SELECT entitas_jenis, alasan FROM log_admin WHERE entitas_jenis IN ('impor_produk','harga_produk') ORDER BY id`,
    );
    expect(log.map((x) => x["entitas_jenis"])).toEqual(["harga_produk", "impor_produk"]);
    expect(log[1]?.["alasan"]).toBe("Impor data uji");
    expect(
      await n(`SELECT count(*)::int AS n FROM log_audit WHERE jenis = 'IMPOR_PRODUK_DITERAPKAN'`),
    ).toBe(1);
    const ip = await q(`SELECT hash_berkas, nama_berkas FROM impor_produk`);
    expect(ip).toEqual([{ hash_berkas: p.hashBerkas, nama_berkas: "uji.csv" }]);
    // impor_produk append-only.
    await expect(q(`UPDATE impor_produk SET alasan = 'ubah'`)).rejects.toThrow();

    // Konfirmasi ULANG dengan kunci sama → hasil tersimpan, tanpa efek kedua (tanpa TOTP pun).
    const ulang = await terapkan(admin.owner, isi, p, { kodeTotp: "000000" });
    expect(ulang.statusCode).toBe(200);
    expect(ulang.json<{ id: string; diulang: boolean }>()).toMatchObject({
      id: h.id,
      diulang: true,
    });
    expect(await n(`SELECT count(*)::int AS n FROM sku WHERE kode_sku = 'IMP-1'`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM impor_produk`)).toBe(1);
    // Kunci sama untuk berkas lain → 409.
    const lain = csv({ sku_sumber: "IMP-1", kode_satuan: "PCS_1", berat_gram: "999" });
    const kunciLain = await terapkan(admin.owner, lain, {
      ...p,
      hashBerkas: (await pratinjauOk(admin.owner, lain)).hashBerkas,
    });
    expect(kunciLain.statusCode).toBe(409);
    expect(kunciLain.json<{ kode: string }>().kode).toBe("KUNCI_DIPAKAI");
    // Pratinjau berkas yang sama memberi info "pernah diterapkan".
    expect((await pratinjauOk(admin.owner, isi)).pernahDiterapkan?.id).toBe(h.id);
  });

  it("isi harga & modal lewat impor → tayang; katalog kartu = detail; sel kosong tidak mengubah (P-11)", async () => {
    const isi = csv(
      {
        sku_sumber: "imp-1",
        kode_satuan: "PCS_1",
        modal: "1000",
        harga_individu: "20%",
        harga_mitra_grosir: "Rp1.150",
      },
      { sku_sumber: "IMP-1", kode_satuan: "DUS", modal: "Rp9.000", harga_individu: "Rp11.000" },
    );
    const p = await pratinjauOk(admin.owner, isi);
    expect(p.baris.map((x) => [x.aksi, x.tayang])).toEqual([
      ["UBAH", true],
      ["UBAH", true],
    ]);
    expect(p.baris[0]?.peringatan.map((x) => x.kode)).toContain("MULAI_TAYANG");
    await app.inject({ method: "GET", url: "/api/katalog/produk" }); // isi cache katalog
    const r = await terapkan(admin.owner, isi, p);
    expect(r.statusCode, r.body).toBe(200);
    const produkId = String(
      (await q(`SELECT produk_id FROM sku WHERE kode_sku = 'IMP-1'`))[0]?.["produk_id"],
    );
    id["produk-imp"] = produkId;
    const harga = await q(
      `SELECT sj.jenis, h.level, h.mode, h.margin_persen::text AS persen, h.harga_jual_rp
         FROM harga_level h JOIN satuan_jual sj ON sj.id = h.satuan_jual_id ORDER BY sj.isi_satuan_dasar, h.level`,
    );
    expect(
      harga.map((x) => [x["jenis"], x["level"], x["mode"], x["persen"], x["harga_jual_rp"]]),
    ).toEqual([
      ["PCS_1", "MITRA_GROSIR", "RUPIAH", null, "1150"],
      ["PCS_1", "SATUAN", "PERSEN", "20.0000", null],
      ["DUS", "SATUAN", "RUPIAH", null, "11000"],
    ]);
    // Riwayat harga (trigger 0018) tercatat dengan admin pelaku.
    expect(
      await n(`SELECT count(*)::int AS n FROM riwayat_harga_level WHERE admin_id = $1`, [
        id["admin-owner"],
      ]),
    ).toBe(3);
    // Katalog: cache dikosongkan setelah impor; kartu = detail (PG-6).
    const kartu = await app.inject({ method: "GET", url: "/api/katalog/produk" });
    const detail = await app.inject({ method: "GET", url: `/api/katalog/produk/${produkId}` });
    expect(detail.statusCode, detail.body).toBe(200);
    const k = kartu
      .json<{ produk: { id: string; satuan: { id: string; harga: unknown } }[] }>()
      .produk.find((x) => x.id === produkId);
    const d = detail.json<{ varian: { satuan: { id: string; harga: unknown }[] }[] }>();
    const hargaDetail = d.varian[0]?.satuan.find((s) => s.id === k?.satuan.id)?.harga;
    expect(k?.satuan.harga).toEqual({
      hargaSatuan: 1200,
      hargaBelanjaBareng: 1150,
      hargaAktif: 1200,
      hargaCoret: null,
      keteranganHarga: null,
    });
    expect(hargaDetail).toEqual(k?.satuan.harga);

    // P-11: baris hanya berat → harga & modal tetap.
    const isi2 = csv({ sku_sumber: "IMP-1", kode_satuan: "PCS_1", berat_gram: "1001" });
    const p2 = await pratinjauOk(admin.owner, isi2);
    expect(p2.baris[0]).toMatchObject({ aksi: "UBAH", kolomBerubah: ["berat_gram"], tayang: true });
    expect((await terapkan(admin.owner, isi2, p2)).statusCode).toBe(200);
    expect(await n(`SELECT count(*)::int AS n FROM harga_level`)).toBe(3);
  });

  it("pagar harga lewat impor TIDAK bisa dilewati: domain menolak; DB 0018 menolak per produk (SAVEPOINT)", async () => {
    const isi = csv(
      { sku_sumber: "IMP-1", kode_satuan: "PCS_1", harga_individu: "Rp1.000" },
      { sku_sumber: "IMP-1", kode_satuan: "DUS", harga_individu: "Rp10.500" },
    );
    const p = await pratinjauOk(admin.owner, isi);
    expect(p.baris[0]?.galat.map((g) => g.kode)).toContain("MARGIN_NOL");
    expect(p.baris[0]?.galat.map((g) => g.kode)).toContain("PAGAR_LEVEL_DILANGGAR");
    expect(p.baris[1]?.galat.map((g) => g.kode)).toEqual(["BARIS_LAIN_GALAT"]);
    expect(p.bisaDiterapkan).toBe(false);
    const r = await terapkan(admin.owner, isi, p);
    expect(r.statusCode).toBe(422);
    expect(r.json<{ kode: string }>().kode).toBe("TIDAK_ADA_PERUBAHAN");

    // Lapis DB: rencana dimanipulasi (domain dilewati) → trigger harga_level_pagar IMMEDIATE menolak produk itu
    // saja (ROLLBACK TO SAVEPOINT), produk lain dalam impor yang sama tetap masuk.
    const repo = buatRepoImporProduk(db);
    const berkas = csv(
      { sku_sumber: "IMP-1", kode_satuan: "PCS_1", harga_individu: "Rp1.250" },
      {
        sku_sumber: "DBX-1",
        kode_satuan: "PCS_1",
        nama: "Produk Lain Uji",
        kategori: "sembako",
        subkategori: "beras",
        berat_gram: "5",
      },
    );
    const bt = bacaBerkasImpor(new TextEncoder().encode(berkas));
    if (!bt.ok) throw new Error("berkas uji");
    const baris = bt.baris.map(uraiBarisImpor);
    const h = await repo.terapkan({
      kunci: randomUUID(),
      hashBerkas: "a".repeat(64),
      namaBerkas: null,
      kunciSku: ["IMP-1", "DBX-1"],
      sumber: "local",
      rencanakan: (d) => {
        const r0 = rencanakanImpor(baris, {
          sumber: "local",
          konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
          sekarang: new Date(),
          bolehUbahHarga: true,
          bolehUbahProduk: true,
          kategori: d.kategori,
          skuAda: d.skuAda,
          produkAda: d.produkAda,
          beratSatuan: d.beratSatuan,
          promo: { aturan: [], batasBawahBp: null },
          buatId: () => randomUUID(),
        });
        // Paksa harga Rp900 (di bawah modal 1000) pada produk IMP-1, seolah domain terlewati.
        return {
          ...r0,
          produk: r0.produk.map((rp) => ({
            ...rp,
            sesudah: {
              ...rp.sesudah,
              sku: rp.sesudah.sku.map((k) => ({
                ...k,
                satuan: k.satuan.map((s) =>
                  s.jenis === "PCS_1" && k.kodeSku === "IMP-1"
                    ? {
                        ...s,
                        harga: s.harga.map((x) =>
                          x.level === "SATUAN"
                            ? { ...x, mode: "RUPIAH", marginPersen: null, hargaJualRp: 900 }
                            : x,
                        ),
                      }
                    : s,
                ),
              })),
            },
          })),
        };
      },
      log: {
        adminId: id["admin-owner"] ?? "",
        izinKode: "produk.impor",
        ipHmac: null,
        alasan: "uji pagar db",
      },
    });
    expect(h.diulang).toBe(false);
    if (h.diulang) return;
    expect(h.ringkasan.baris.map((x) => [x.nomor, x.aksi, x.kodeGalat])).toEqual([
      [2, "DITOLAK_DB", ["HARGA_DI_BAWAH_MODAL"]],
      [3, "BARU", []],
    ]);
    const hargaSatuan = await q(
      `SELECT h.mode, h.margin_persen::text AS persen FROM harga_level h JOIN satuan_jual sj ON sj.id = h.satuan_jual_id
         JOIN sku s ON s.id = sj.sku_id WHERE s.kode_sku = 'IMP-1' AND sj.jenis = 'PCS_1' AND h.level = 'SATUAN'`,
    );
    expect(hargaSatuan).toEqual([{ mode: "PERSEN", persen: "20.0000" }]); // tidak berubah
    expect(await n(`SELECT count(*)::int AS n FROM sku WHERE kode_sku = 'DBX-1'`)).toBe(1);
    // Tidak ada log harga_produk untuk produk yang ditolak DB (ikut di-rollback ke savepoint).
    expect(
      await n(
        `SELECT count(*)::int AS n FROM log_admin WHERE entitas_jenis = 'harga_produk' AND alasan = 'uji pagar db' AND entitas_id = $1`,
        [id["produk-imp"]],
      ),
    ).toBe(0);
  });

  it("konfirmasi PARALEL: kunci sama → satu efek + satu ulangan; kunci beda → satu efek + 409", async () => {
    // Lewat HTTP: dua klik bersamaan. Kode TOTP sekali pakai bisa menolak salah satunya (403), tetapi efek tetap
    // tepat sekali.
    const isi = csv({
      sku_sumber: "PAR-1",
      kode_satuan: "PCS_1",
      nama: "Paralel Uji",
      kategori: "sembako",
      subkategori: "gula",
      berat_gram: "7",
    });
    const p = await pratinjauOk(admin.owner, isi);
    const [a, b] = await Promise.all([
      terapkan(admin.owner, isi, p),
      terapkan(admin.owner, isi, p),
    ]);
    expect(
      [a, b].some((x) => x.statusCode === 200 && !x.json<{ diulang: boolean }>().diulang),
    ).toBe(true);
    for (const x of [a, b]) expect([200, 403]).toContain(x.statusCode);
    expect(await n(`SELECT count(*)::int AS n FROM sku WHERE kode_sku = 'PAR-1'`)).toBe(1);
    const isi2 = csv({
      sku_sumber: "PAR-2",
      kode_satuan: "PCS_1",
      nama: "Paralel Dua",
      kategori: "sembako",
      subkategori: "gula",
      berat_gram: "7",
    });
    const p1 = await pratinjauOk(admin.owner, isi2);
    const p2 = await pratinjauOk(admin.owner, isi2);
    expect(p1.kunci).not.toBe(p2.kunci);
    const hasil = await Promise.all([
      terapkan(admin.owner, isi2, p1),
      terapkan(admin.owner, isi2, p2),
    ]);
    expect(hasil.filter((x) => x.statusCode === 200)).toHaveLength(1);
    for (const x of hasil) expect([200, 403, 409]).toContain(x.statusCode);
    expect(await n(`SELECT count(*)::int AS n FROM sku WHERE kode_sku = 'PAR-2'`)).toBe(1);

    // Lewat repo (tanpa TOTP) agar urutan benar-benar bersaing di transaksi: advisory lock + kunci unik + tanda.
    const repo = buatRepoImporProduk(db);
    const siapkan = async (kode: string) => {
      const berkas = csv({
        sku_sumber: kode,
        kode_satuan: "PCS_1",
        nama: `Paralel ${kode}`,
        kategori: "sembako",
        subkategori: "gula",
        berat_gram: "7",
      });
      const bt = bacaBerkasImpor(new TextEncoder().encode(berkas));
      if (!bt.ok) throw new Error("berkas uji");
      const baris = bt.baris.map(uraiBarisImpor);
      const rencana = (d: Awaited<ReturnType<typeof repo.muatKonteks>>) =>
        rencanakanImpor(baris, {
          sumber: "local",
          konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
          sekarang: new Date(),
          bolehUbahHarga: true,
          bolehUbahProduk: true,
          kategori: d.kategori,
          skuAda: d.skuAda,
          produkAda: d.produkAda,
          beratSatuan: d.beratSatuan,
          promo: { aturan: [], batasBawahBp: null },
          buatId: () => randomUUID(),
        });
      const tandaAwal = rencana(await repo.muatKonteks([kode], "local")).tanda;
      return (kunci: string) => ({
        kunci,
        hashBerkas: "b".repeat(64),
        namaBerkas: null,
        kunciSku: [kode],
        sumber: "local" as const,
        rencanakan: (d: Awaited<ReturnType<typeof repo.muatKonteks>>) => {
          const r0 = rencana(d);
          if (r0.tanda !== tandaAwal) throw new GalatImpor("PRATINJAU_BERUBAH", "beda");
          return r0;
        },
        log: {
          adminId: id["admin-owner"] ?? "",
          izinKode: "produk.impor",
          ipHmac: null,
          alasan: "uji paralel",
        },
      });
    };
    // Kunci SAMA bersamaan: satu menerapkan, satu mendapat hasil tersimpan (diulang).
    const par3 = await siapkan("PAR-3");
    const kSama = randomUUID();
    const hasilSama = await Promise.all([repo.terapkan(par3(kSama)), repo.terapkan(par3(kSama))]);
    expect(hasilSama.map((x) => x.diulang).sort()).toEqual([false, true]);
    expect(await n(`SELECT count(*)::int AS n FROM sku WHERE kode_sku = 'PAR-3'`)).toBe(1);
    // Kunci BEDA bersamaan (berkas sama): tepat satu menerapkan, yang lain PRATINJAU_BERUBAH.
    const par4 = await siapkan("PAR-4");
    const beda = await Promise.allSettled([
      repo.terapkan(par4(randomUUID())),
      repo.terapkan(par4(randomUUID())),
    ]);
    expect(beda.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    const ditolak = beda.find((x) => x.status === "rejected");
    expect(
      ditolak?.status === "rejected" && ditolak.reason instanceof GalatImpor && ditolak.reason.kode,
    ).toBe("PRATINJAU_BERUBAH");
    expect(await n(`SELECT count(*)::int AS n FROM sku WHERE kode_sku = 'PAR-4'`)).toBe(1);
    expect(
      await n(`SELECT count(*)::int AS n FROM impor_produk WHERE alasan = 'uji paralel'`),
    ).toBe(2);
  });

  it("data berubah sejak pratinjau → 409 PRATINJAU_BERUBAH, tidak ada yang ditulis", async () => {
    const isi = csv({ sku_sumber: "IMP-1", kode_satuan: "DUS", berat_gram: "10300" });
    const p = await pratinjauOk(admin.owner, isi);
    await q(
      `UPDATE satuan_jual SET berat_gram = 10300 WHERE id IN (SELECT sj.id FROM satuan_jual sj JOIN sku s ON s.id = sj.sku_id WHERE s.kode_sku = 'IMP-1' AND sj.jenis = 'DUS')`,
    );
    const r = await terapkan(admin.owner, isi, p);
    expect(r.statusCode).toBe(409);
    expect(r.json<{ kode: string }>().kode).toBe("PRATINJAU_BERUBAH");
    // Berkas diganti setelah pratinjau → 409 juga.
    const r2 = await terapkan(admin.owner, `${isi}\r\n`, p);
    expect(r2.statusCode).toBe(409);
  });

  it("izin: tanpa produk.impor 403; tanpa harga.ubah kolom harga ditolak per baris; TOTP salah/ulang & CSRF 403", async () => {
    const isi = csv(
      {
        sku_sumber: "IZN-1",
        kode_satuan: "PCS_1",
        nama: "Izin Uji",
        kategori: "sembako",
        subkategori: "gula",
        berat_gram: "3",
        modal: "500",
      },
      {
        sku_sumber: "IZN-2",
        kode_satuan: "PCS_1",
        nama: "Izin Dua",
        kategori: "sembako",
        subkategori: "gula",
        berat_gram: "3",
      },
    );
    expect((await pratinjau(admin.cs, isi)).statusCode).toBe(403);
    const p = await pratinjauOk(admin.impor, isi);
    expect(p.baris[0]?.galat.map((g) => g.kode)).toEqual(["IZIN_HARGA_DIPERLUKAN"]);
    expect(p.baris[1]?.aksi).toBe("BARU");

    const tanpaCsrf = await app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/terapkan",
      headers: { cookie: admin.impor.h["cookie"] ?? "", origin: ORIGIN },
      payload: {
        berkasBase64: b64(isi),
        hashBerkas: p.hashBerkas,
        tandaPratinjau: p.tandaPratinjau,
        kunci: p.kunci,
        alasan: "uji",
        kodeTotp: totp(admin.impor),
      },
    });
    expect(tanpaCsrf.statusCode).toBe(403);
    expect(tanpaCsrf.json<{ kode: string }>().kode).toBe("CSRF_TIDAK_VALID");
    const salah = await terapkan(admin.impor, isi, p, { kodeTotp: "000000" });
    expect(salah.statusCode).toBe(403);
    expect(salah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    expect(await n(`SELECT count(*)::int AS n FROM sku WHERE kode_sku LIKE 'IZN-%'`)).toBe(0);
    const kode = totp(admin.impor);
    expect((await terapkan(admin.impor, isi, p, { kodeTotp: kode })).statusCode).toBe(200);
    // Kode yang sama tidak bisa dipakai lagi untuk konfirmasi lain.
    const isi3 = csv({
      sku_sumber: "IZN-3",
      kode_satuan: "PCS_1",
      nama: "Izin Tiga",
      kategori: "sembako",
      subkategori: "gula",
      berat_gram: "3",
    });
    const p3 = await pratinjauOk(admin.impor, isi3);
    expect((await terapkan(admin.impor, isi3, p3, { kodeTotp: kode })).statusCode).toBe(403);
    expect(await n(`SELECT count(*)::int AS n FROM sku WHERE kode_sku = 'IZN-2'`)).toBe(1);
    expect(await n(`SELECT count(*)::int AS n FROM sku WHERE kode_sku = 'IZN-1'`)).toBe(0);
    // Log: entri harga_produk (memuat modal) tidak terbaca tanpa harga.ubah; ringkasan impor terbaca.
    const log = await app.inject({ method: "GET", url: "/api/admin/log", headers: admin.impor.h });
    const jenis = log.json<{ log: { entitasJenis: string }[] }>().log.map((x) => x.entitasJenis);
    expect(jenis).toContain("impor_produk");
    expect(jenis).not.toContain("harga_produk");
  });

  it("berkas aman: injeksi formula & berkas rusak ditolak; base64 rusak 400; JSON saja (415)", async () => {
    const isi = csv(
      {
        sku_sumber: "FRM-1",
        kode_satuan: "PCS_1",
        nama: '=HYPERLINK("http://x")',
        kategori: "sembako",
        subkategori: "gula",
        berat_gram: "3",
      },
      {
        sku_sumber: "FRM-2",
        kode_satuan: "PCS_1",
        nama: "＠SUM(1)",
        kategori: "sembako",
        subkategori: "gula",
        berat_gram: "3",
      },
    );
    const p = await pratinjauOk(admin.owner, isi);
    expect(p.baris.map((x) => x.galat.map((g) => g.kode))).toEqual([
      ["SEL_FORMULA"],
      ["SEL_FORMULA"],
    ]);
    const rusak = await pratinjau(
      admin.owner,
      `${KOLOM_IMPOR.join(",")}\r\nA,PCS_1,"tidak ditutup`,
    );
    expect(rusak.statusCode).toBe(422);
    expect(rusak.json<{ galatBerkas: { kode: string }[] }>().galatBerkas[0]?.kode).toBe(
      "KUTIP_TIDAK_DITUTUP",
    );
    const bukanUtf8 = await app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/pratinjau",
      headers: admin.owner.h,
      payload: { berkasBase64: Buffer.from([0x73, 0x6b, 0x75, 0xff, 0x0a]).toString("base64") },
    });
    expect(bukanUtf8.json<{ galatBerkas: { kode: string }[] }>().galatBerkas[0]?.kode).toBe(
      "BERKAS_BUKAN_UTF8",
    );
    const b64Rusak = await app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/pratinjau",
      headers: admin.owner.h,
      payload: { berkasBase64: "YWJj" + "=" },
    });
    expect([400, 422]).toContain(b64Rusak.statusCode);
    const multipart = await app.inject({
      method: "POST",
      url: "/api/admin/impor-produk/pratinjau",
      headers: { ...admin.owner.h, "content-type": "text/csv" },
      payload: isi,
    });
    expect(multipart.statusCode).toBe(415);
  });

  it("berkas besar: 5.000 baris (batas) → pratinjau & konfirmasi berhasil; lebih dari batas ditolak", async () => {
    const baris: Record<string, string>[] = [];
    for (let i = 0; i < 2_500; i++) {
      const s = `BSR-${String(i).padStart(4, "0")}`;
      baris.push(
        {
          sku_sumber: s,
          kode_satuan: "PCS_1",
          nama: `Produk Besar ${String(i)}`,
          kategori: "dapur",
          subkategori: "bumbu",
          berat_gram: "100",
        },
        { sku_sumber: s, kode_satuan: "LUSIN", berat_gram: "1200" },
      );
    }
    const isi = csv(...baris);
    const t0 = Date.now();
    const p = await pratinjauOk(admin.owner, isi);
    expect(p.ringkas).toMatchObject({ total: 5_000, baru: 5_000, galat: 0 });
    const r = await terapkan(admin.owner, isi, p);
    expect(r.statusCode, r.body.slice(0, 300)).toBe(200);
    expect(await n(`SELECT count(*)::int AS n FROM sku WHERE kode_sku LIKE 'BSR-%'`)).toBe(2_500);
    expect(
      await n(
        `SELECT count(*)::int AS n FROM satuan_jual sj JOIN sku s ON s.id = sj.sku_id WHERE s.kode_sku LIKE 'BSR-%'`,
      ),
    ).toBe(5_000);
    expect(Date.now() - t0).toBeLessThan(120_000);
    const lebih = await pratinjau(
      admin.owner,
      csv(...baris, { sku_sumber: "BSR-X", kode_satuan: "PCS_1" }),
    );
    expect(lebih.statusCode).toBe(422);
    expect(lebih.json<{ galatBerkas: { kode: string }[] }>().galatBerkas[0]?.kode).toBe(
      "BARIS_TERLALU_BANYAK",
    );
  }, 180_000);
});
