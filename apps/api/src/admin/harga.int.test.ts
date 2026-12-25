// Tes integrasi panel "Harga & Margin" (T-037) terhadap PostgreSQL NYATA + katalog nyata:
// login 2 langkah → pratinjau → simpan (TOTP ulang, alasan, konfirmasi) → katalog kartu = detail = pratinjau;
// pagar & di bawah modal ditolak; race dua admin → 409; bypass izin/TOTP/CSRF ditolak; log harga hanya untuk
// pemegang harga.ubah. Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF (bukan harga/margin produk).
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatPembacaSnapshotInventori,
  buatRepoAdminHarga,
  buatRepoAdminKatalog,
  buatRepoAuthAdmin,
  buatRepoKatalog,
  jalankanMigrasi,
  jalankanSeed,
  type Db,
  tutupDb,
} from "@nekat/db";
import { KONFIGURASI_HARGA_BAWAAN } from "@nekat/domain";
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
const SANDI = "kata-sandi-integrasi-harga";
const ORIGIN = "https://nekat.contoh";
const LOKASI: KonfigLokasi = {
  versi: 1,
  uji: true,
  gudang: [{ kode: "g-int-harga", nama: "Gudang Uji", jenis: "PUSAT", lat: -6.2, lng: 106.6 }],
  zona: [
    {
      kode: "z-int-harga",
      namaKelurahan: "Kelurahan Uji",
      gudang: "g-int-harga",
      dropPoint: [
        { kode: "dp-int-harga", nama: "DP Uji", lat: -6.2, lng: 106.6, radiusMeter: 2500 },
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

type Sel = { mode: "RUPIAH"; rupiah: number } | { mode: "PERSEN"; persen: string } | null;
interface Admin {
  readonly rahasia: Buffer;
  readonly hp: string;
  h: Record<string, string>;
}

describe.skipIf(!URL_ADMIN)("panel harga & margin (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_harga_${randomBytes(4).toString("hex")}`;
  let jam = new Date();
  let app: ReturnType<typeof buatApp>;
  let katalog: LayananKatalog;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const admin: Record<"owner" | "admin" | "cs", Admin> = {
    owner: { rahasia: buatRahasiaTotp(), hp: "+6281300000371", h: {} },
    admin: { rahasia: buatRahasiaTotp(), hp: "+6281300000372", h: {} },
    cs: { rahasia: buatRahasiaTotp(), hp: "+6281300000373", h: {} },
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

  const satuan = (
    sj: string,
    sel: { SATUAN?: Sel; MITRA_GROSIR?: Sel },
    modalRp?: number | null,
  ) => ({
    id: sj,
    sel: { SATUAN: sel.SATUAN ?? null, MITRA_GROSIR: sel.MITRA_GROSIR ?? null, FRANCHISE: null },
    moqMitraGrosir: null,
    bolehGrup: true,
    ...(modalRp !== undefined ? { modalRp } : {}),
  });

  async function pratinjau(a: Admin, badan: object) {
    const r = await app.inject({
      method: "POST",
      url: `/api/admin/harga/produk/${v("produk")}/pratinjau`,
      headers: a.h,
      payload: badan,
    });
    return r;
  }

  /** Pratinjau → ambil versi & tanda konfirmasi → simpan dengan TOTP baru. */
  async function simpan(
    a: Admin,
    badan: { bebasPpn?: boolean; satuan: object[] },
    alasan = "Isi harga uji",
  ) {
    const p = await pratinjau(a, badan);
    expect(p.statusCode).toBe(200);
    const b = p.json<{ versi: string; tandaKonfirmasi: string }>();
    return app.inject({
      method: "PUT",
      url: `/api/admin/harga/produk/${v("produk")}`,
      headers: a.h,
      payload: {
        ...badan,
        versiSebelum: b.versi,
        alasan,
        kodeTotp: totp(a),
        tandaKonfirmasi: b.tandaKonfirmasi,
      },
    });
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
      "INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-int-harga', 'Gudang Uji', 'PUSAT') RETURNING id",
    );
    // Produk kena PPN secara bawaan (bebas_ppn = false): panel yang menandai bebas PPN (G-04, K-46).
    id["produk"] = await satu(
      "INSERT INTO produk (kategori_id, nama) SELECT id, 'Gula Uji Harga' FROM kategori WHERE kode = 'gula' RETURNING id",
    );
    id["sku"] = await satu(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, 'GUH-1', 'pcs') RETURNING id`,
      [v("produk")],
    );
    id["pcs"] = await satu(
      `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_1', 1, 1000) RETURNING id`,
      [v("sku")],
    );
    id["lusin"] = await satu(
      `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'LUSIN', 12, 12000) RETURNING id`,
      [v("sku")],
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 50, now(), now())`,
      [v("sku"), v("gudang")],
    );

    const repoAuth = buatRepoAuthAdmin(db);
    for (const [k, peran] of [
      ["owner", "owner"],
      ["admin", "admin"],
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
    // Peran uji tanpa harga.ubah (hanya produk.ubah).
    await q(`INSERT INTO peran (kode, nama) VALUES ('cs_uji', 'CS Uji')`);
    await q(`INSERT INTO peran_izin (peran_kode, izin_kode) VALUES ('cs_uji', 'produk.ubah')`);
    await q(`DELETE FROM admin_peran WHERE admin_id = $1`, [v("admin-cs")]);
    await q(`INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'cs_uji')`, [
      v("admin-cs"),
    ]);

    katalog = new LayananKatalog({
      repo: buatRepoKatalog(db),
      snapshot: buatPembacaSnapshotInventori(db),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      // Cache panjang: simpan harga WAJIB mengosongkannya (kartu & detail langsung baru).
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
        konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
        setelahSimpanHarga: () => {
          katalog.kosongkanCache();
        },
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
        batasMasukPerMenit: 100,
      },
    });
    for (const k of ["owner", "admin", "cs"] as const) await masuk(admin[k]);
  });

  afterAll(async () => {
    await app.close();
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("produk baru: semua isian KOSONG, tidak tayang, katalog tidak menampilkan", async () => {
    const r = await app.inject({
      method: "GET",
      url: "/api/admin/harga?status=tidak_tayang",
      headers: admin.owner.h,
    });
    expect(r.statusCode).toBe(200);
    const b = r.json<{ produk: { id: string; status: string; alasan: string[] }[] }>();
    const p = b.produk.find((x) => x.id === v("produk"));
    expect(p?.status).toBe("TIDAK_TAYANG");
    expect(p?.alasan).toContain("MODAL_KOSONG");
    const d = await app.inject({
      method: "GET",
      url: `/api/admin/harga/produk/${v("produk")}`,
      headers: admin.owner.h,
    });
    const isian = d
      .json<{ hasil: { sku: { satuan: { isian: unknown }[] }[] } }>()
      .hasil.sku[0]?.satuan.map((s) => s.isian);
    expect(isian).toEqual([
      { SATUAN: null, MITRA_GROSIR: null, FRANCHISE: null },
      { SATUAN: null, MITRA_GROSIR: null, FRANCHISE: null },
    ]);
    const k = await app.inject({ method: "GET", url: `/api/katalog/produk/${v("produk")}` });
    expect(k.statusCode).toBe(404);
  });

  it("bypass ditolak: tanpa izin harga.ubah (403), tanpa CSRF (403), TOTP salah (403)", async () => {
    const badan = {
      bebasPpn: true,
      satuan: [satuan(v("pcs"), { SATUAN: { mode: "RUPIAH", rupiah: 1200 } }, 1000)],
    };
    const tanpaIzin = await app.inject({
      method: "GET",
      url: "/api/admin/harga",
      headers: admin.cs.h,
    });
    expect(tanpaIzin.statusCode).toBe(403);
    const putTanpaIzin = await app.inject({
      method: "PUT",
      url: `/api/admin/harga/produk/${v("produk")}`,
      headers: admin.cs.h,
      payload: {
        ...badan,
        versiSebelum: "0".repeat(32),
        alasan: "coba",
        kodeTotp: totp(admin.cs),
        tandaKonfirmasi: "",
      },
    });
    expect(putTanpaIzin.statusCode).toBe(403);

    const p = (await pratinjau(admin.owner, badan)).json<{
      versi: string;
      tandaKonfirmasi: string;
    }>();
    const isi = {
      ...badan,
      versiSebelum: p.versi,
      alasan: "coba",
      tandaKonfirmasi: p.tandaKonfirmasi,
    };
    const tanpaCsrf = await app.inject({
      method: "PUT",
      url: `/api/admin/harga/produk/${v("produk")}`,
      headers: { cookie: admin.owner.h["cookie"] ?? "", origin: ORIGIN },
      payload: { ...isi, kodeTotp: totp(admin.owner) },
    });
    expect(tanpaCsrf.statusCode).toBe(403);
    const totpSalah = await app.inject({
      method: "PUT",
      url: `/api/admin/harga/produk/${v("produk")}`,
      headers: admin.owner.h,
      payload: { ...isi, kodeTotp: "000000" },
    });
    expect(totpSalah.statusCode).toBe(403);
    expect(totpSalah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    const n = await q(`SELECT count(*)::int AS n FROM harga_level`);
    expect(n[0]?.["n"]).toBe(0);
    const audit = await q(
      `SELECT count(*)::int AS n FROM log_audit WHERE jenis = 'TINDAKAN_TOTP_GAGAL'`,
    );
    expect(Number(audit[0]?.["n"])).toBeGreaterThanOrEqual(1);
  });

  it("di bawah modal & pagar dilanggar ditolak 422 dengan galat per isian; DB tidak berubah", async () => {
    const bawah = await simpan(admin.owner, {
      bebasPpn: true,
      satuan: [satuan(v("pcs"), { SATUAN: { mode: "RUPIAH", rupiah: 900 } }, 1000)],
    });
    expect(bawah.statusCode).toBe(422);
    expect(bawah.json<{ galat: { kode: string; level: string }[] }>().galat).toContainEqual(
      expect.objectContaining({ kode: "MARGIN_NEGATIF", level: "SATUAN" }),
    );
    const pagar = await simpan(admin.owner, {
      bebasPpn: true,
      satuan: [
        satuan(
          v("pcs"),
          {
            SATUAN: { mode: "RUPIAH", rupiah: 1200 },
            MITRA_GROSIR: { mode: "RUPIAH", rupiah: 1300 },
          },
          1000,
        ),
      ],
    });
    expect(pagar.statusCode).toBe(422);
    expect(pagar.json<{ galat: { kode: string }[] }>().galat.map((g) => g.kode)).toContain(
      "PAGAR_LEVEL_DILANGGAR",
    );
    const kemasan = await simpan(admin.owner, {
      bebasPpn: true,
      satuan: [
        satuan(v("pcs"), { SATUAN: { mode: "RUPIAH", rupiah: 1200 } }, 1000),
        satuan(v("lusin"), { SATUAN: { mode: "RUPIAH", rupiah: 15_000 } }, 12_000),
      ],
    });
    expect(kemasan.statusCode).toBe(422);
    expect(kemasan.json<{ galat: { kode: string }[] }>().galat.map((g) => g.kode)).toContain(
      "PAGAR_KEMASAN_DILANGGAR",
    );
    const n = await q(`SELECT count(*)::int AS n FROM harga_level`);
    expect(n[0]?.["n"]).toBe(0);
    const m = await q(`SELECT count(*)::int AS n FROM modal_satuan_jual`);
    expect(m[0]?.["n"]).toBe(0);
  });

  it("simpan sah → tayang; katalog kartu = detail = pratinjau; log sebelum/sesudah", async () => {
    const badan = {
      bebasPpn: true,
      satuan: [
        satuan(
          v("pcs"),
          {
            SATUAN: { mode: "PERSEN", persen: "20" },
            MITRA_GROSIR: { mode: "RUPIAH", rupiah: 1150 },
          },
          1000,
        ),
      ],
    };
    // Muat katalog dulu (cache terisi), lalu simpan: cache wajib dikosongkan.
    await app.inject({ method: "GET", url: "/api/katalog/produk" });
    const p = await pratinjau(admin.owner, badan);
    const pr = p.json<{
      hasil: { sku: { satuan: { id: string; tampilan: unknown }[] }[] };
      perubahanTayang: { satuanJualId: string; ke: boolean }[];
    }>();
    expect(pr.perubahanTayang).toEqual([
      expect.objectContaining({ satuanJualId: v("pcs"), ke: true }),
    ]);
    const tampilanPratinjau = pr.hasil.sku[0]?.satuan.find((s) => s.id === v("pcs"))?.tampilan;
    expect(tampilanPratinjau).toEqual({ hargaSatuan: 1200, hargaBelanjaBareng: 1150 });

    const r = await simpan(admin.owner, badan);
    expect(r.statusCode).toBe(200);

    const daftar = await app.inject({ method: "GET", url: "/api/katalog/produk" });
    const kartu = daftar
      .json<{ produk: { id: string; satuan: { id: string; harga: unknown } }[] }>()
      .produk.find((x) => x.id === v("produk"));
    const detail = await app.inject({ method: "GET", url: `/api/katalog/produk/${v("produk")}` });
    expect(detail.statusCode).toBe(200);
    const hargaDetail = detail
      .json<{ varian: { satuan: { id: string; harga: unknown }[] }[] }>()
      .varian[0]?.satuan.find((s) => s.id === v("pcs"))?.harga;
    expect(kartu?.satuan.id).toBe(v("pcs"));
    // Tamu = konteks KATALOG (KP-01): pratinjau + harga aktif = harga satuan, tanpa coret/keterangan.
    expect(kartu?.satuan.harga).toMatchObject(tampilanPratinjau ?? {});
    expect(kartu?.satuan.harga).toMatchObject({ hargaCoret: null, keteranganHarga: null });
    expect(hargaDetail).toEqual(kartu?.satuan.harga);

    const [sj] = await q(`SELECT tayang, alasan_tidak_tayang FROM satuan_jual WHERE id = $1`, [
      v("pcs"),
    ]);
    expect(sj).toMatchObject({ tayang: true, alasan_tidak_tayang: [] });
    const [lusin] = await q(`SELECT tayang, alasan_tidak_tayang FROM satuan_jual WHERE id = $1`, [
      v("lusin"),
    ]);
    expect(lusin?.["tayang"]).toBe(false);
    const hl = await q(
      `SELECT level, mode, margin_persen::text AS mp, harga_jual_rp FROM harga_level WHERE satuan_jual_id = $1 ORDER BY level`,
      [v("pcs")],
    );
    expect(hl).toEqual([
      { level: "MITRA_GROSIR", mode: "RUPIAH", mp: null, harga_jual_rp: "1150" },
      { level: "SATUAN", mode: "PERSEN", mp: "20.0000", harga_jual_rp: null },
    ]);
    const [m] = await q(
      `SELECT modal_rp, sumber FROM modal_satuan_jual WHERE satuan_jual_id = $1`,
      [v("pcs")],
    );
    expect(m).toMatchObject({ modal_rp: "1000", sumber: "MANUAL" });
    const [log] = await q(
      `SELECT izin_kode, alasan, sebelum, sesudah, ip_hmac IS NOT NULL AS ip FROM log_admin WHERE entitas_jenis = 'harga_produk' ORDER BY id DESC LIMIT 1`,
    );
    expect(log).toMatchObject({ izin_kode: "harga.ubah", alasan: "Isi harga uji", ip: true });
    expect(JSON.stringify(log?.["sebelum"])).toContain('"bebasPpn":false');
    expect(JSON.stringify(log?.["sesudah"])).toContain('"persen":"20"');
    expect(JSON.stringify(log?.["sesudah"])).toContain(`T:${v("pcs")}:1`);
    const audit = await q(`SELECT data FROM log_audit WHERE jenis = 'HARGA_PRODUK_DIUBAH'`);
    expect(audit).toHaveLength(1);
  });

  it("race dua admin dengan versi sama → satu 200, satu 409", async () => {
    const badan = (rp: number) => ({
      satuan: [
        satuan(v("pcs"), {
          SATUAN: { mode: "RUPIAH", rupiah: rp },
          MITRA_GROSIR: { mode: "RUPIAH", rupiah: 1150 },
        }),
      ],
    });
    const pa = (await pratinjau(admin.owner, badan(1250))).json<{
      versi: string;
      tandaKonfirmasi: string;
    }>();
    const pb = (await pratinjau(admin.admin, badan(1260))).json<{
      versi: string;
      tandaKonfirmasi: string;
    }>();
    expect(pa.versi).toBe(pb.versi);
    const kodeA = totp(admin.owner);
    const kodeB = kodeTotp(admin.admin.rahasia, langkahTotp(jam));
    const [ra, rb] = await Promise.all([
      app.inject({
        method: "PUT",
        url: `/api/admin/harga/produk/${v("produk")}`,
        headers: admin.owner.h,
        payload: {
          ...badan(1250),
          versiSebelum: pa.versi,
          alasan: "race A",
          kodeTotp: kodeA,
          tandaKonfirmasi: pa.tandaKonfirmasi,
        },
      }),
      app.inject({
        method: "PUT",
        url: `/api/admin/harga/produk/${v("produk")}`,
        headers: admin.admin.h,
        payload: {
          ...badan(1260),
          versiSebelum: pb.versi,
          alasan: "race B",
          kodeTotp: kodeB,
          tandaKonfirmasi: pb.tandaKonfirmasi,
        },
      }),
    ]);
    expect([ra.statusCode, rb.statusCode].sort()).toEqual([200, 409]);
    const logRace = await q(
      `SELECT count(*)::int AS n FROM log_admin WHERE entitas_jenis = 'harga_produk' AND alasan LIKE 'race%'`,
    );
    expect(logRace[0]?.["n"]).toBe(1);
  });

  it("mengosongkan Harga Satuan → wajib konfirmasi berhenti tayang; baris dihapus (bukan 0)", async () => {
    const badan = {
      satuan: [satuan(v("pcs"), { MITRA_GROSIR: { mode: "RUPIAH", rupiah: 1150 } })],
    };
    const p = (await pratinjau(admin.owner, badan)).json<{
      versi: string;
      tandaKonfirmasi: string;
      perubahanTayang: { ke: boolean }[];
    }>();
    expect(p.perubahanTayang).toEqual([expect.objectContaining({ ke: false })]);
    const tanpaKonfirmasi = await app.inject({
      method: "PUT",
      url: `/api/admin/harga/produk/${v("produk")}`,
      headers: admin.owner.h,
      payload: {
        ...badan,
        versiSebelum: p.versi,
        alasan: "kosongkan",
        kodeTotp: totp(admin.owner),
        tandaKonfirmasi: "",
      },
    });
    expect(tanpaKonfirmasi.statusCode).toBe(422);
    expect(tanpaKonfirmasi.json<{ kode: string }>().kode).toBe("PERLU_KONFIRMASI");
    const r = await simpan(admin.owner, badan, "kosongkan");
    expect(r.statusCode).toBe(200);
    const hl = await q(`SELECT level FROM harga_level WHERE satuan_jual_id = $1`, [v("pcs")]);
    expect(hl.map((x) => x["level"])).toEqual(["MITRA_GROSIR"]);
    const [sj] = await q(`SELECT tayang, alasan_tidak_tayang FROM satuan_jual WHERE id = $1`, [
      v("pcs"),
    ]);
    expect(sj).toMatchObject({ tayang: false, alasan_tidak_tayang: ["SEL_KOSONG"] });
    const k = await app.inject({ method: "GET", url: `/api/katalog/produk/${v("produk")}` });
    expect(k.statusCode).toBe(404);
    // Kembalikan agar tayang lagi (untuk tes berikutnya).
    const lagi = await simpan(admin.owner, {
      satuan: [
        satuan(v("pcs"), {
          SATUAN: { mode: "RUPIAH", rupiah: 1250 },
          MITRA_GROSIR: { mode: "RUPIAH", rupiah: 1150 },
        }),
      ],
    });
    expect(lagi.statusCode).toBe(200);
  });

  it("log harga hanya terbaca pemegang harga.ubah", async () => {
    const owner = await app.inject({
      method: "GET",
      url: "/api/admin/log?entitasJenis=harga_produk",
      headers: admin.owner.h,
    });
    expect(owner.json<{ log: unknown[] }>().log.length).toBeGreaterThan(0);
    const cs = await app.inject({ method: "GET", url: "/api/admin/log", headers: admin.cs.h });
    expect(cs.statusCode).toBe(200);
    const jenis = cs.json<{ log: { entitasJenis: string }[] }>().log.map((x) => x.entitasJenis);
    expect(jenis).not.toContain("harga_produk");
    const csFilter = await app.inject({
      method: "GET",
      url: "/api/admin/log?entitasJenis=harga_produk",
      headers: admin.cs.h,
    });
    expect(csFilter.json<{ log: unknown[] }>().log).toHaveLength(0);
  });
});
