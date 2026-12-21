// T-044 / API-C10 (AH-05): panel "Harga & Margin" × aturan diskon AKTIF lewat HTTP di atas PostgreSQL NYATA.
// Perubahan harga yang membuat potongan promo DIBATASI / TERBLOKIR oleh β (K-16) wajib dikonfirmasi:
// pratinjau menampilkan dampak + tanda konfirmasi; simpan tanpa tanda → 422 PERLU_KONFIRMASI (sebelum TOTP
// dipakai); simpan dengan tanda → 200. Dampak yang sudah ada sebelumnya tidak diminta ulang; DIBATASI yang
// memburuk menjadi TERBLOKIR diminta ulang. Tanpa β → tanpa peringatan promo (gagal tertutup di tagihan).
// Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF (bukan harga/margin/β NEKAT).
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatRepoAdminHarga,
  buatRepoAdminKatalog,
  buatRepoAdminPromo,
  buatRepoAuthAdmin,
  buatRepoPromoKatalog,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
  type KonteksLog,
} from "@nekat/db";
import { KONFIGURASI_HARGA_BAWAAN } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI } from "./palsu.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-integrasi-harga-promo";
const ORIGIN = "https://nekat.contoh";
const HP = "+6281300004501";

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

interface Dampak {
  aturanId: string;
  satuanJualId: string;
  level: "SATUAN" | "MITRA_GROSIR";
  status: "DIBATASI" | "TERBLOKIR";
}

describe.skipIf(!URL_ADMIN)("T-044 API-C10 dampak promo di panel harga (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_harga_promo_${randomBytes(4).toString("hex")}`;
  let jam = new Date();
  let app: ReturnType<typeof buatApp>;
  const rahasia = buatRahasiaTotp();
  let h: Record<string, string> = {};
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const totp = () => {
    jam = new Date(jam.getTime() + 30_000);
    return kodeTotp(rahasia, langkahTotp(jam));
  };

  /** Badan harga satu satuan PCS (modal manual 1.000, fiktif). */
  const badan = (satuanRp: number, mitraRp: number) => ({
    bebasPpn: true,
    satuan: [
      {
        id: v("pcs"),
        sel: {
          SATUAN: { mode: "RUPIAH", rupiah: satuanRp },
          MITRA_GROSIR: { mode: "RUPIAH", rupiah: mitraRp },
          FRANCHISE: null,
        },
        moqMitraGrosir: null,
        bolehGrup: true,
        modalRp: 1_000,
      },
    ],
  });

  const pratinjau = async (b: object) => {
    const r = await app.inject({
      method: "POST",
      url: `/api/admin/harga/produk/${v("produk")}/pratinjau`,
      headers: h,
      payload: b,
    });
    expect(r.statusCode).toBe(200);
    return r.json<{ versi: string; tandaKonfirmasi: string; dampakPromo: Dampak[] }>();
  };
  const simpan = (b: object, versi: string, tanda: string, kode = totp()) =>
    app.inject({
      method: "PUT",
      url: `/api/admin/harga/produk/${v("produk")}`,
      headers: h,
      payload: {
        ...b,
        versiSebelum: versi,
        alasan: "Uji dampak promo",
        kodeTotp: kode,
        tandaKonfirmasi: tanda,
      },
    });
  const hargaDb = async () =>
    Object.fromEntries(
      (
        await q(`SELECT level, harga_jual_rp FROM harga_level WHERE satuan_jual_id = $1`, [
          v("pcs"),
        ])
      ).map((x) => [String(x["level"]), Number(x["harga_jual_rp"])]),
    );

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);

    await satu(
      "INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-harga-promo', 'Gudang Uji', 'PUSAT') RETURNING id",
    );
    id["produk"] = await satu(
      "INSERT INTO produk (kategori_id, nama) SELECT id, 'Produk Uji Promo' FROM kategori WHERE kode = 'gula' RETURNING id",
    );
    id["sku"] = await satu(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, 'HPR-1', 'pcs') RETURNING id`,
      [v("produk")],
    );
    id["pcs"] = await satu(
      `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_1', 1, 1000) RETURNING id`,
      [v("sku")],
    );

    const repoAuth = buatRepoAuthAdmin(db);
    id["admin"] = (
      await buatAdminBaru(
        repoAuth,
        KONFIG_UJI,
        {
          nama: "Owner Uji",
          nomorHpE164: HP,
          peran: "owner",
          kataSandi: SANDI,
          rahasiaTotp: rahasia,
          kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
        },
        { sekarang: jam, scrypt: SCRYPT_UJI },
      )
    ).id;

    app = buatApp({
      logger: false,
      admin: {
        auth: new LayananAuthAdmin({
          repo: repoAuth,
          konfig: KONFIG_UJI,
          sekarang: () => jam,
          scrypt: SCRYPT_UJI,
        }),
        katalog: buatRepoAdminKatalog(db),
        harga: buatRepoAdminHarga(db),
        konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
        // Sama dengan server.ts: bacaan promo untuk peringatan dampak.
        promoHarga: buatRepoPromoKatalog(db),
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
        batasMasukPerMenit: 100,
      },
    });

    jam = new Date(jam.getTime() + 30_000);
    const r1 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk",
      headers: { origin: ORIGIN },
      payload: { nomorHp: HP, kataSandi: SANDI },
    });
    const r2 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk/totp",
      headers: {
        cookie: `${COOKIE_PRA}=${cookieDari(r1.headers["set-cookie"], COOKIE_PRA)}`,
        "x-csrf-token": r1.json<{ csrfToken: string }>().csrfToken,
        origin: ORIGIN,
      },
      payload: { kode: kodeTotp(rahasia, langkahTotp(jam)) },
    });
    expect(r2.statusCode).toBe(200);
    h = {
      cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
      "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
      origin: ORIGIN,
    };

    // Harga awal (fiktif) sebelum ada promo: Satuan 1.500 / Belanja Bareng 1.400, modal 1.000.
    const p0 = await pratinjau(badan(1_500, 1_400));
    expect(p0.dampakPromo).toEqual([]);
    expect((await simpan(badan(1_500, 1_400), p0.versi, p0.tandaKonfirmasi)).statusCode).toBe(200);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  const log = (izinKode: string): KonteksLog => ({
    adminId: v("admin"),
    izinKode,
    ipHmac: null,
    alasan: "uji",
  });

  it("API-C10 (AH-05): tanpa β (K-16 belum diatur) → pratinjau tanpa dampak promo walau ada aturan diskon", async () => {
    const repo = buatRepoAdminPromo(db);
    // Aturan nonaktif boleh dibuat tanpa β; harga turun drastis tidak memunculkan dampak promo.
    id["diskon"] = await repo.buatDiskon(
      {
        nama: "Diskon uji 5%",
        labelTampil: null,
        jenis: "PERSEN",
        nilaiBp: 500,
        nilaiRp: null,
        cakupanJenis: "SEMUA",
        cakupanIds: [],
        level: null,
        minimalBelanjaRp: null,
        berlakuMulai: new Date(Date.now() - 86_400_000),
        berlakuSampai: new Date(Date.now() + 86_400_000),
        kuota: null,
        maksPerAkun: null,
        aktif: false,
      },
      log("promo.ubah"),
    );
    const p = await pratinjau(badan(1_120, 1_100));
    expect(p.dampakPromo).toEqual([]);
  });

  it("API-C10 (AH-05): harga baru membuat diskon aktif DIBATASI/TERBLOKIR → wajib konfirmasi; tanpa tanda 422 (TOTP tidak terpakai); dengan tanda 200", async () => {
    const repo = buatRepoAdminPromo(db);
    // β = 10 % (fiktif) lalu aktifkan diskon 5 %.
    await repo.aturKonfigurasi(1_000, null, log("konfigurasi.ubah"));
    await q(`UPDATE aturan_diskon SET aktif = true WHERE id = $1`, [v("diskon")]);

    // Harga sekarang (1.500 / 1.400): ruang di atas modal × 1,1 = 400 / 300 ≥ potongan 75 / 70 → AMAN.
    expect((await pratinjau(badan(1_500, 1_400))).dampakPromo).toEqual([]);

    // Satuan 1.120: ruang 20 < potongan 56 → DIBATASI. Belanja Bareng 1.100: ruang 0 → TERBLOKIR.
    const b = badan(1_120, 1_100);
    const p = await pratinjau(b);
    const ringkas = p.dampakPromo
      .map((d) => `${d.level}:${d.status}:${d.aturanId === v("diskon") ? "ok" : "lain"}`)
      .sort();
    expect(ringkas).toEqual(["MITRA_GROSIR:TERBLOKIR:ok", "SATUAN:DIBATASI:ok"]);
    expect(p.tandaKonfirmasi).not.toBe("");

    const kode = totp();
    const tanpaTanda = await simpan(b, p.versi, "", kode);
    expect(tanpaTanda.statusCode).toBe(422);
    const j = tanpaTanda.json<{ kode: string; dampakPromo: Dampak[]; tandaKonfirmasi: string }>();
    expect(j.kode).toBe("PERLU_KONFIRMASI");
    expect(j.dampakPromo).toHaveLength(2);
    expect(j.tandaKonfirmasi).toBe(p.tandaKonfirmasi);
    // Tanda salah juga ditolak.
    expect((await simpan(b, p.versi, `${p.tandaKonfirmasi};palsu`, kode)).statusCode).toBe(422);
    expect(await hargaDb()).toEqual({ SATUAN: 1_500, MITRA_GROSIR: 1_400 });

    // Kode TOTP yang SAMA masih berlaku (pra-cek konfirmasi terjadi sebelum TOTP dipakai).
    const ok = await simpan(b, p.versi, p.tandaKonfirmasi, kode);
    expect(ok.statusCode).toBe(200);
    expect(await hargaDb()).toEqual({ SATUAN: 1_120, MITRA_GROSIR: 1_100 });
    // Konfirmasi tercatat di log admin harga.
    const [lg] = await q(
      `SELECT sesudah FROM log_admin WHERE entitas_jenis = 'harga_produk' ORDER BY id DESC LIMIT 1`,
    );
    expect(JSON.stringify(lg?.["sesudah"])).toContain(v("diskon"));
  });

  it("API-C10 (AH-05): dampak yang sudah ada tidak diminta ulang; DIBATASI yang memburuk jadi TERBLOKIR diminta ulang", async () => {
    // Satuan 1.130 (masih DIBATASI), Belanja Bareng tetap TERBLOKIR → tidak ada dampak BARU.
    const tetap = badan(1_130, 1_100);
    const p1 = await pratinjau(tetap);
    expect(p1.dampakPromo).toEqual([]);
    expect(p1.tandaKonfirmasi).toBe("");
    expect((await simpan(tetap, p1.versi, "")).statusCode).toBe(200);

    // Memburuk: modal naik ke 1.030 → lantai promo 1.030 × 1,1 = 1.133 > Satuan 1.130 → ruang 0.
    const memburuk = {
      ...tetap,
      satuan: tetap.satuan.map((s) => ({ ...s, modalRp: 1_030 })),
    };
    const p2 = await pratinjau(memburuk);
    // Satuan: DIBATASI → TERBLOKIR (diminta ulang). Belanja Bareng: sudah TERBLOKIR sebelumnya → tidak diulang.
    expect(p2.dampakPromo.map((d) => `${d.level}:${d.status}`)).toEqual(["SATUAN:TERBLOKIR"]);
    expect(p2.tandaKonfirmasi).not.toBe("");
    expect((await simpan(memburuk, p2.versi, "")).statusCode).toBe(422);
    expect((await simpan(memburuk, p2.versi, p2.tandaKonfirmasi)).statusCode).toBe(200);
  });
});
