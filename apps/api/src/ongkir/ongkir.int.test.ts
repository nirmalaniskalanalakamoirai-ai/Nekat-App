// Tes integrasi T-031 terhadap PostgreSQL NYATA: admin (CLI → kata sandi + TOTP) mengisi kapasitas &
// tarif lewat /api/admin/ongkir (izin, CSRF, alasan, log_admin + log_audit), lalu pembeli memanggil
// POST /api/ongkir/pratinjau: sebelum diisi gagal tertutup (503), sesudah diisi = rumus §4.
// Autentikasi pembeli = stub akun nyata (sesi OTP diuji di T-016c). SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatRepoAdminKatalog,
  buatRepoAdminOngkir,
  buatRepoAuthAdmin,
  buatRepoPratinjauOngkir,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
} from "@nekat/db";
import { sumberJarakGarisLurus } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatAdminBaru } from "../admin/buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "../admin/http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "../admin/kripto.js";
import { LayananAuthAdmin } from "../admin/layanan-auth.js";
import { KONFIG_UJI } from "../admin/palsu.test-util.js";
import { buatApp } from "../app.js";
import type { KonfigLokasi } from "../lokasi.js";
import { LayananOngkir } from "./layanan.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const SANDI = "kata-sandi-integrasi-ongkir";
const ORIGIN = "https://nekat.contoh";

// Gudang & alamat di meridian sama: 0,01° lintang ≈ 1.112 m (garis lurus).
const LOKASI: KonfigLokasi = {
  versi: 1,
  uji: true,
  gudang: [{ kode: "g-int-ongkir", nama: "Gudang Uji", jenis: "PUSAT", lat: -6.2, lng: 106.6 }],
  zona: [
    {
      kode: "z-int-ongkir",
      namaKelurahan: "Kelurahan Uji",
      gudang: "g-int-ongkir",
      dropPoint: [
        { kode: "dp-int-ongkir", nama: "DP Uji", lat: -6.2, lng: 106.6, radiusMeter: 2500 },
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

describe.skipIf(!URL_ADMIN)("ongkir T-031 (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_ongkir_api_${randomBytes(4).toString("hex")}`;
  let jam = new Date();
  let app: ReturnType<typeof buatApp>;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  const q = async (s: string) => (await db.$client.query<Record<string, unknown>>(s)).rows;
  const satu = async (s: string) => String((await q(s))[0]?.["id"]);
  let h: Record<string, string> = {};
  const rahasia = buatRahasiaTotp();
  /** T-057: kode TOTP ulang langkah berikutnya (mutasi armada/tarif wajib `kodeTotp`, sekali pakai). */
  const totp = () => {
    jam = new Date(jam.getTime() + 31_000);
    return kodeTotp(rahasia, langkahTotp(jam));
  };

  const pratinjau = (payload: unknown) =>
    app.inject({ method: "POST", url: "/api/ongkir/pratinjau", payload: payload as object });
  const keAlamat = (qty: number) => ({
    tujuan: { jenis: "ALAMAT", alamatId: v("alamat") },
    zonaKode: "z-int-ongkir",
    keranjang: [{ satuanJualId: v("sj"), qty }],
  });
  /** Versi armada yang sedang dilihat admin (kunci optimistik PATCH). */
  const versi = async (kode: string) => {
    const r = await app.inject({ method: "GET", url: "/api/admin/ongkir", headers: h });
    return r
      .json<{ armada: { kode: string; versi: string }[] }>()
      .armada.find((a) => a.kode === kode)?.versi;
  };

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);

    id["g"] = await satu(
      "INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-int-ongkir', 'Pusat', 'PUSAT') RETURNING id",
    );
    id["zona"] = await satu(`INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id)
      VALUES ('z-int-ongkir', 'Kelurahan Uji', '${v("g")}') RETURNING id`);
    id["dp"] = await satu(`INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama, jam_ambil)
      VALUES ('dp-int-ongkir', '${v("zona")}', '${v("g")}', 'DP Uji', '08.00–20.00') RETURNING id`);
    await q(
      `UPDATE zona SET drop_point_pusat_id = '${v("dp")}', aktif = true WHERE id = '${v("zona")}'`,
    );
    // Zona kedua (aktif) dengan drop point sendiri: dipakai uji ZONA_BERBEDA.
    id["zona2"] = await satu(`INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id)
      VALUES ('z-int-ongkir-2', 'Kelurahan Uji 2', '${v("g")}') RETURNING id`);
    id["dp2"] = await satu(`INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama)
      VALUES ('dp-int-ongkir-2', '${v("zona2")}', '${v("g")}', 'DP Uji 2') RETURNING id`);
    // AL-02: ongkir minimum zona diisi 0 (data uji = tanpa batas bawah); kosong = antar rumah nonaktif.
    await q(`UPDATE zona SET ongkir_minimum_rp = 0`);
    await q(
      `UPDATE zona SET drop_point_pusat_id = '${v("dp2")}', aktif = true WHERE id = '${v("zona2")}'`,
    );
    id["akun"] =
      await satu(`INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
      VALUES ('+6281399990031', '\\x${randomBytes(16).toString("hex")}', 1, now()) RETURNING id`);
    id["alamat"] = await satu(`INSERT INTO alamat (akun_id, zona_id, alamat_teks, lat, lng)
      VALUES ('${v("akun")}', '${v("zona")}', 'Jl. Uji', -6.21, 106.6) RETURNING id`);
    const p = await satu(`INSERT INTO produk (kategori_id, nama, bebas_ppn)
      SELECT id, 'Beras Uji', true FROM kategori WHERE kode = 'beras' RETURNING id`);
    const s = await satu(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ('${p}', 'ONGKIR-INT', 'pcs') RETURNING id`,
    );
    id["sj"] =
      await satu(`INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram, tayang)
      VALUES ('${s}', 'PCS_1', 1, 5000, true) RETURNING id`);

    const repoAuth = buatRepoAuthAdmin(db);
    const dibuat = await buatAdminBaru(
      repoAuth,
      KONFIG_UJI,
      {
        nama: "Owner Ongkir",
        nomorHpE164: "+6281300000731",
        peran: "owner",
        kataSandi: SANDI,
        rahasiaTotp: rahasia,
        kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
      },
      { sekarang: jam, scrypt: SCRYPT_UJI },
    );
    id["admin"] = dibuat.id;
    jam = new Date(jam.getTime() + 30_000);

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
        ongkir: buatRepoAdminOngkir(db),
        sumberInventori: "local",
        originDiizinkan: KONFIG_UJI.originDiizinkan,
      },
      ongkir: {
        layanan: new LayananOngkir({
          repo: buatRepoPratinjauOngkir(db),
          lokasi: LOKASI,
          jarak: sumberJarakGarisLurus,
        }),
        autentikasi: () => Promise.resolve({ akunId: v("akun") }),
      },
    });

    const r1 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk",
      headers: { origin: ORIGIN },
      payload: { nomorHp: "+6281300000731", kataSandi: SANDI },
    });
    const pra = cookieDari(r1.headers["set-cookie"], COOKIE_PRA);
    const r2 = await app.inject({
      method: "POST",
      url: "/api/admin/masuk/totp",
      headers: {
        cookie: `${COOKIE_PRA}=${pra}`,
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
  });

  afterAll(async () => {
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("sebelum diisi admin: antar rumah 503 (gagal tertutup), drop point tetap Rp0", async () => {
    const r = await pratinjau(keAlamat(1));
    expect(r.statusCode).toBe(503);
    expect(r.json<{ kode: string }>().kode).toBe("ARMADA_KOSONG");
    const d = await pratinjau({
      tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-int-ongkir" },
      zonaKode: "z-int-ongkir",
      keranjang: [{ satuanJualId: v("sj"), qty: 1 }],
    });
    expect(d.statusCode).toBe(200);
    expect(d.json()).toMatchObject({ caraKirim: "DROP_POINT", ongkirRp: 0 });
  });

  it("drop point / alamat di zona lain dari zonaKode → 403 ZONA_BERBEDA; zonaKode wajib (400)", async () => {
    for (const tujuan of [
      { jenis: "DROP_POINT", dropPointKode: "dp-int-ongkir-2" },
      { jenis: "DROP_POINT", dropPointId: v("dp2") },
    ]) {
      const r = await pratinjau({
        tujuan,
        zonaKode: "z-int-ongkir",
        keranjang: [{ satuanJualId: v("sj"), qty: 1 }],
      });
      expect(r.statusCode).toBe(403);
      expect(r.json<{ kode: string }>().kode).toBe("ZONA_BERBEDA");
    }
    const alamatLain = await pratinjau({ ...keAlamat(1), zonaKode: "z-int-ongkir-2" });
    expect(alamatLain.statusCode).toBe(403);
    const dasar = keAlamat(1);
    const tanpaZona = { tujuan: dasar.tujuan, keranjang: dasar.keranjang };
    expect((await pratinjau(tanpaZona)).statusCode).toBe(400);
  });

  it("admin melihat armada kosong; mengaktifkan tanpa tarif ditolak 422", async () => {
    const g = await app.inject({ method: "GET", url: "/api/admin/ongkir", headers: h });
    expect(g.statusCode).toBe(200);
    const armada = g.json<{
      armada: { kode: string; kapasitasGram: number | null; tarif: unknown }[];
    }>().armada;
    expect(armada.every((a) => a.kapasitasGram === null && a.tarif === null)).toBe(true);
    const k = await app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/armada/MOTOR",
      headers: h,
      payload: {
        kapasitasGram: 20_000,
        versiSebelum: await versi("MOTOR"),
        alasan: "Isi kapasitas motor uji",
        kodeTotp: totp(),
      },
    });
    expect(k.statusCode).toBe(204);
    const aktif = await app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/armada/MOTOR",
      headers: h,
      payload: {
        aktif: true,
        versiSebelum: await versi("MOTOR"),
        alasan: "Aktifkan",
        kodeTotp: totp(),
      },
    });
    expect(aktif.statusCode).toBe(422);
  });

  it("admin mengisi tarif + mengaktifkan → pratinjau antar rumah memakai rumus §4", async () => {
    const t = await app.inject({
      method: "POST",
      url: "/api/admin/ongkir/armada/MOTOR/tarif",
      headers: h,
      payload: {
        tarifDasarRp: 5_000,
        tarifPerKgRp: 1_000,
        tarifPerKmRp: 2_000,
        tarifIdSebelum: null,
        alasan: "Tarif motor uji",
        kodeTotp: totp(),
      },
    });
    expect(t.statusCode).toBe(201);
    const ulang = await app.inject({
      method: "POST",
      url: "/api/admin/ongkir/armada/MOTOR/tarif",
      headers: h,
      payload: {
        tarifDasarRp: 9_000,
        tarifPerKgRp: 1_000,
        tarifPerKmRp: 2_000,
        tarifIdSebelum: null,
        alasan: "Basi",
        kodeTotp: totp(),
      },
    });
    expect(ulang.statusCode).toBe(409);
    const a = await app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/armada/MOTOR",
      headers: h,
      payload: {
        aktif: true,
        versiSebelum: await versi("MOTOR"),
        alasan: "Aktifkan motor",
        kodeTotp: totp(),
      },
    });
    expect(a.statusCode).toBe(204);

    const r = await pratinjau(keAlamat(2));
    expect(r.statusCode).toBe(200);
    // B = 10.000 g; J = jarak garis lurus (meter). Ongkir = ⌊(1000×5000 + 10000×1000 + J×2000)/1000⌋.
    const [{ jarak } = { jarak: 0 }] = (await q(
      "SELECT round(6371008.8 * 2 * asin(sqrt(power(sin(radians(-6.21 - -6.2) / 2), 2))))::int AS jarak",
    )) as { jarak: number }[];
    expect(jarak).toBeGreaterThan(1_100);
    expect(r.json()).toEqual({
      caraKirim: "ANTAR_RUMAH",
      ongkirRp: Math.floor((1000 * 5_000 + 10_000 * 1_000 + jarak * 2_000) / 1000),
      perkiraan: true,
      beratGram: 10_000,
      armada: [{ kode: "MOTOR", jumlahUnit: 1 }],
    });
    // AL-02: ongkir minimum zona (angka uji FIKTIF). Di atas ongkir hitung → dinaikkan; kosong → 503 gagal
    // tertutup (antar rumah zona ini nonaktif), drop point tetap boleh.
    const dihitung = r.json<{ ongkirRp: number }>().ongkirRp;
    try {
      await q(
        `UPDATE zona SET ongkir_minimum_rp = ${String(dihitung + 1_234)} WHERE id = '${v("zona")}'`,
      );
      expect((await pratinjau(keAlamat(2))).json<{ ongkirRp: number }>().ongkirRp).toBe(
        dihitung + 1_234,
      );
      await q(
        `UPDATE zona SET ongkir_minimum_rp = ${String(dihitung - 1)} WHERE id = '${v("zona")}'`,
      );
      expect((await pratinjau(keAlamat(2))).json<{ ongkirRp: number }>().ongkirRp).toBe(dihitung);
      await q(`UPDATE zona SET ongkir_minimum_rp = NULL WHERE id = '${v("zona")}'`);
      const kosong = await pratinjau(keAlamat(2));
      expect(kosong.statusCode).toBe(503);
      expect(kosong.json()).toMatchObject({ kode: "ONGKIR_MINIMUM_KOSONG" });
      expect(kosong.json<{ pesan: string }>().pesan).toMatch(/drop point/);
    } finally {
      await q(`UPDATE zona SET ongkir_minimum_rp = 0 WHERE id = '${v("zona")}'`);
    }
    // 5 × 5 kg = 25 kg > 20 kg motor (satu-satunya armada aktif) → 1 unit penuh 20 kg + 1 unit 5 kg.
    const besar = await pratinjau(keAlamat(5));
    expect(besar.json<{ armada: unknown }>().armada).toEqual([
      { kode: "MOTOR", jumlahUnit: 1 },
      { kode: "MOTOR", jumlahUnit: 1 },
    ]);
    const ongkirUnit = (g: number) => Math.floor((1000 * 5_000 + g * 1_000 + jarak * 2_000) / 1000);
    expect(besar.json<{ ongkirRp: number }>().ongkirRp).toBe(
      ongkirUnit(20_000) + ongkirUnit(5_000),
    );
  });

  it("armada lain diaktifkan tanpa tarif lengkap tidak mungkin; tarif TOSSA kosong tidak memengaruhi", async () => {
    const t = await app.inject({
      method: "POST",
      url: "/api/admin/ongkir/armada/TOSSA/tarif",
      headers: h,
      payload: {
        tarifDasarRp: null,
        tarifPerKgRp: null,
        tarifPerKmRp: 3_000,
        tarifIdSebelum: null,
        alasan: "Sebagian dulu",
        kodeTotp: totp(),
      },
    });
    expect(t.statusCode).toBe(201);
    expect((await pratinjau(keAlamat(1))).statusCode).toBe(200);
  });

  it("jejak: log_admin + log_audit berisi sebelum/sesudah & alasan; terbaca di /api/admin/log", async () => {
    const la = await q(
      `SELECT entitas_jenis, alasan, sebelum, sesudah FROM log_admin
       WHERE entitas_jenis IN ('armada','tarif_armada') ORDER BY id`,
    );
    expect(la.map((r) => r["alasan"])).toEqual([
      "Isi kapasitas motor uji",
      "Tarif motor uji",
      "Aktifkan motor",
      "Sebagian dulu",
    ]);
    expect(la[1]).toMatchObject({
      sebelum: null,
      sesudah: { dasarRp: 5_000, perKgRp: 1_000, perKmRp: 2_000 },
    });
    const au = await q(
      "SELECT jenis FROM log_audit WHERE jenis LIKE 'ONGKIR_%' AND aktor = 'ADMIN' ORDER BY id",
    );
    expect(au).toHaveLength(4);
    const log = await app.inject({
      method: "GET",
      url: "/api/admin/log?entitasJenis=tarif_armada",
      headers: h,
    });
    expect(log.statusCode).toBe(200);
    expect(log.json<{ log: unknown[] }>().log).toHaveLength(2);
  });

  it("AL-02 panel: ongkir minimum zona diisi lewat PATCH (TOTP, alasan) → pratinjau memakainya; dikosongkan → 503; tercatat", async () => {
    const zonaDaftar = async () =>
      (await app.inject({ method: "GET", url: "/api/admin/ongkir", headers: h })).json<{
        zona: { kode: string; ongkirMinimumRp: number | null; versi: string }[];
      }>().zona;
    const z = (await zonaDaftar()).find((x) => x.kode === "z-int-ongkir");
    expect(z?.ongkirMinimumRp).toBe(0);
    const ubah = await app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/zona/z-int-ongkir",
      headers: h,
      payload: {
        ongkirMinimumRp: 999_999,
        versiSebelum: z?.versi,
        alasan: "Minimum zona uji",
        kodeTotp: totp(),
      },
    });
    expect(ubah.statusCode).toBe(204);
    expect((await pratinjau(keAlamat(1))).json<{ ongkirRp: number }>().ongkirRp).toBe(999_999);
    const z2 = (await zonaDaftar()).find((x) => x.kode === "z-int-ongkir");
    const kosong = await app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/zona/z-int-ongkir",
      headers: h,
      payload: {
        ongkirMinimumRp: null,
        versiSebelum: z2?.versi,
        alasan: "Kosongkan minimum uji",
        kodeTotp: totp(),
      },
    });
    expect(kosong.statusCode).toBe(204);
    expect((await pratinjau(keAlamat(1))).statusCode).toBe(503);
    const la = await q(
      `SELECT alasan, sebelum, sesudah FROM log_admin WHERE entitas_jenis = 'zona' ORDER BY id`,
    );
    expect(la).toEqual([
      {
        alasan: "Minimum zona uji",
        sebelum: { ongkirMinimumRp: 0 },
        sesudah: { ongkirMinimumRp: 999_999 },
      },
      {
        alasan: "Kosongkan minimum uji",
        sebelum: { ongkirMinimumRp: 999_999 },
        sesudah: { ongkirMinimumRp: null },
      },
    ]);
    expect(
      await q(
        `SELECT count(*)::int AS n FROM log_audit WHERE jenis = 'ONGKIR_MINIMUM_ZONA_DIUBAH'`,
      ),
    ).toEqual([{ n: 2 }]);
    await q(`UPDATE zona SET ongkir_minimum_rp = 0 WHERE kode_konfig = 'z-int-ongkir'`);
  });
});
