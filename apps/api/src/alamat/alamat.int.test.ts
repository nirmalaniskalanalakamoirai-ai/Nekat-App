// Tes integrasi T-052a: rute alamat pembeli di atas PostgreSQL nyata dengan sesi login OTP T-016 sungguhan.
// Dicek: 401 tanpa sesi, CSRF pada mutasi, zona ditentukan server dari titik (luar zona / zona lain → 422,
// tidak tersimpan), body ketat, daftar hanya milik sesi, hapus lunak + 404 identik lintas akun, batas jumlah
// per akun (termasuk bersamaan), batas laju 429, tanpa koordinat di respons, alamat baru bisa dipakai
// pratinjau ongkir antar rumah lewat repo yang sama.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF.
import { LogGateway } from "@nekat/adapters";
import {
  buatDb,
  buatRepoAlamat,
  buatRepoMasukPembeli,
  buatRepoPratinjauOngkir,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
} from "@nekat/db";
import { KEBIJAKAN_OTP_BAWAAN } from "@nekat/domain";
import type { KonfigLokasi } from "@nekat/shared";
import { randomBytes } from "node:crypto";
import { Writable } from "node:stream";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { buatAutentikasiPembeli, COOKIE_SESI_PEMBELI } from "../masuk/autentikasi.js";
import type { KonfigMasuk } from "../masuk/konfig.js";
import { LayananMasukPembeli } from "../masuk/layanan.js";

const URL_UJI = process.env["DATABASE_URL_TEST"];
const JSON_H = { "content-type": "application/json" };
const ID_TIDAK_ADA = "0190f1a2-0000-7000-8000-0000000000aa";

const LOKASI: KonfigLokasi = {
  versi: 1,
  uji: true,
  gudang: [{ kode: "g-alm", nama: "Gudang Uji Alamat", jenis: "PUSAT", lat: -6.2, lng: 106.8 }],
  zona: [
    {
      kode: "z-alm-a",
      namaKelurahan: "Kelurahan Uji A",
      gudang: "g-alm",
      dropPoint: [{ kode: "dp-alm-a", nama: "DP A", lat: -6.2, lng: 106.8, radiusMeter: 2500 }],
    },
    {
      kode: "z-alm-b",
      namaKelurahan: "Kelurahan Uji B",
      gudang: "g-alm",
      dropPoint: [{ kode: "dp-alm-b", nama: "DP B", lat: -6.3, lng: 106.8, radiusMeter: 2500 }],
    },
    {
      kode: "z-alm-mati",
      namaKelurahan: "Kelurahan Uji Nonaktif",
      gudang: "g-alm",
      dropPoint: [{ kode: "dp-alm-m", nama: "DP M", lat: -6.4, lng: 106.8, radiusMeter: 2500 }],
    },
  ],
};

const konfig: KonfigMasuk = {
  kunciHp: new Map([[1, Buffer.alloc(32, 61)]]),
  kunciHpVersi: 1,
  kunciKode: Buffer.alloc(32, 62),
  kunciKodeVersi: 1,
  kunciSesi: Buffer.alloc(32, 63),
  kebijakan: {
    ...KEBIJAKAN_OTP_BAWAAN,
    maksKirimPerIpPerJam: 10_000,
    maksVerifikasiPerIpPerMenit: 10_000,
  },
  sesiHari: 30,
  sesiIdleHari: 14,
  originDiizinkan: [],
};

const TEKS_RAHASIA = "Jalan Fiktif Rahasia Nomor 17";
const badanSah = (o: Record<string, unknown> = {}) => ({
  label: "Rumah",
  alamatTeks: TEKS_RAHASIA,
  patokan: "dekat musala",
  catatanKurir: null,
  lat: -6.201,
  lng: 106.801,
  zonaKode: "z-alm-a",
  ...o,
});

describe.skipIf(!URL_UJI)("T-052a rute alamat pembeli (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_alamat_${randomBytes(4).toString("hex")}`;
  let nomorKe = 0;
  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const log: string[] = [];

  function rakit(o: { batasUbah?: number; maks?: number; tanpaLokasi?: boolean } = {}) {
    const gw = new LogGateway({ ttlKodeMs: 5 * 60_000 });
    const masuk = new LayananMasukPembeli({ repo: buatRepoMasukPembeli(db), gateway: gw, konfig });
    const app = buatApp({
      logStream: new Writable({
        write(c: Buffer, _e, cb) {
          log.push(c.toString());
          cb();
        },
      }),
      lokasi: o.tanpaLokasi ? null : LOKASI,
      masuk: { layanan: masuk, originDiizinkan: [] },
      alamat: {
        repo: buatRepoAlamat(db),
        autentikasi: buatAutentikasiPembeli(masuk),
        batas: { permintaanPerAkunPerMenit: 10_000, ubahPerAkunPerMenit: o.batasUbah ?? 10_000 },
        ...(o.maks === undefined ? {} : { maksPerAkun: o.maks }),
      },
    });
    const sesiBaru = async () => {
      const nomor = `+62812990${String(++nomorKe).padStart(5, "0")}`;
      await app.inject({
        method: "POST",
        url: "/api/masuk/otp",
        headers: JSON_H,
        payload: { nomorHp: nomor },
      });
      const r = await app.inject({
        method: "POST",
        url: "/api/masuk/verifikasi",
        headers: JSON_H,
        payload: { nomorHp: nomor, kode: gw.ambilKodeTerakhir(nomor) ?? "" },
      });
      expect(r.statusCode).toBe(200);
      const daftar = ([] as string[]).concat(r.headers["set-cookie"] ?? []);
      const token = /^__Host-nekat_sesi=([^;]+)/m.exec(daftar.join("\n"))?.[1] ?? "";
      const [a] = await q("SELECT id FROM akun WHERE nomor_hp_e164 = $1", [nomor]);
      return {
        cookie: `${COOKIE_SESI_PEMBELI}=${token}`,
        csrf: r.json<{ csrfToken: string }>().csrfToken,
        akunId: String(a?.["id"]),
      };
    };
    type Sesi = Awaited<ReturnType<typeof sesiBaru>>;
    const daftar = (s?: Sesi) =>
      app.inject({ method: "GET", url: "/api/alamat", headers: s ? { cookie: s.cookie } : {} });
    const tambah = (s: Sesi | null, body: unknown, csrf = s?.csrf) =>
      app.inject({
        method: "POST",
        url: "/api/alamat",
        headers: {
          ...JSON_H,
          ...(s ? { cookie: s.cookie } : {}),
          ...(csrf ? { "x-csrf-token": csrf } : {}),
        },
        payload: JSON.stringify(body),
      });
    const hapus = (s: Sesi | null, id: string) =>
      app.inject({
        method: "DELETE",
        url: `/api/alamat/${id}`,
        headers: s ? { cookie: s.cookie, "x-csrf-token": s.csrf } : {},
      });
    return { app, sesiBaru, daftar, tambah, hapus };
  }

  beforeAll(async () => {
    const a = buatDb(URL_UJI ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_UJI ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    const [g] = await q(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-alm', 'Gudang Uji Alamat', 'PUSAT') RETURNING id`,
    );
    for (const [kode, aktif] of [
      ["z-alm-a", true],
      ["z-alm-b", true],
      ["z-alm-mati", false],
    ] as const) {
      const [z] = await q(
        `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ($1, $1, $2) RETURNING id`,
        [kode, g?.["id"]],
      );
      const [dp] = await q(
        `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama) VALUES ($1, $2, $3, $1) RETURNING id`,
        [`dp-${kode}`, z?.["id"], g?.["id"]],
      );
      // Zona aktif wajib punya drop point pusat (pagar DB).
      await q(`UPDATE zona SET drop_point_pusat_id = $1, aktif = $2 WHERE id = $3`, [
        dp?.["id"],
        aktif,
        z?.["id"],
      ]);
    }
  });

  afterAll(async () => {
    await tutupDb(db);
    const a = buatDb(URL_UJI ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("tanpa sesi → 401 (GET/POST/DELETE); POST tanpa CSRF → 403", async () => {
    const t = rakit();
    expect((await t.daftar()).statusCode).toBe(401);
    expect((await t.tambah(null, badanSah())).statusCode).toBe(401);
    expect((await t.hapus(null, ID_TIDAK_ADA)).statusCode).toBe(401);
    const s = await t.sesiBaru();
    const r = await t.tambah(s, badanSah(), "");
    expect(r.statusCode).toBe(403);
    expect(r.json()).toMatchObject({ kode: "CSRF_TIDAK_VALID" });
    expect(await q("SELECT 1 FROM alamat WHERE akun_id = $1", [s.akunId])).toHaveLength(0);
  });

  it("tambah sah → 201 dengan zona dari server, tanpa koordinat; daftar memuatnya; no-store", async () => {
    const t = rakit();
    const s = await t.sesiBaru();
    const r = await t.tambah(s, badanSah({ label: "  Rumah   Ibu ", catatanKurir: "" }));
    expect(r.statusCode).toBe(201);
    const a = r.json<Record<string, unknown>>();
    expect(a).toEqual({
      id: expect.any(String) as unknown,
      label: "Rumah Ibu",
      alamatTeks: TEKS_RAHASIA,
      patokan: "dekat musala",
      catatanKurir: null,
      zonaKode: "z-alm-a",
      adaTitik: true,
    });
    expect(r.body).not.toMatch(/106\.8|lat|lng|akun/);
    const d = await t.daftar(s);
    expect(d.statusCode).toBe(200);
    expect(d.headers["cache-control"]).toBe("no-store");
    expect(d.json<{ alamat: unknown[] }>().alamat).toEqual([a]);
    const [baris] = await q("SELECT zona_id IS NOT NULL AS z, lat, lng FROM alamat WHERE id = $1", [
      a["id"],
    ]);
    expect(baris).toMatchObject({ z: true, lat: "-6.201000", lng: "106.801000" });
    // Alamat baru langsung bisa dipakai tujuan ANTAR_RUMAH (repo pratinjau ongkir yang sama dengan T-051).
    expect(
      await buatRepoPratinjauOngkir(db).tujuan(s.akunId, {
        jenis: "ALAMAT",
        alamatId: String(a["id"]),
      }),
    ).toMatchObject({ jenis: "ALAMAT", zonaKode: "z-alm-a", zonaAktif: true });
  });

  it("titik di luar semua zona → 422 ALAMAT_LUAR_ZONA; zona lain → 422 ALAMAT_ZONA_BERBEDA; zona nonaktif → 422; tidak tersimpan", async () => {
    const t = rakit();
    const s = await t.sesiBaru();
    const luar = await t.tambah(s, badanSah({ lat: -7.5, lng: 110 }));
    expect(luar.statusCode).toBe(422);
    expect(luar.json()).toMatchObject({ kode: "ALAMAT_LUAR_ZONA" });
    const lain = await t.tambah(s, badanSah({ lat: -6.301, lng: 106.801 }));
    expect(lain.statusCode).toBe(422);
    expect(lain.json()).toMatchObject({ kode: "ALAMAT_ZONA_BERBEDA" });
    // Klien tidak bisa memaksa zona: zonaKode = zona B tetapi titik di zona A → ditolak.
    const paksa = await t.tambah(s, badanSah({ zonaKode: "z-alm-b" }));
    expect(paksa.json()).toMatchObject({ kode: "ALAMAT_ZONA_BERBEDA" });
    const mati = await t.tambah(s, badanSah({ lat: -6.401, lng: 106.801, zonaKode: "z-alm-mati" }));
    expect(mati.statusCode).toBe(422);
    expect(mati.json()).toMatchObject({ kode: "ALAMAT_ZONA_TIDAK_AKTIF" });
    expect(await q("SELECT 1 FROM alamat WHERE akun_id = $1", [s.akunId])).toHaveLength(0);
  });

  it("body ketat: field asing (akunId, zonaId), teks pendek, karakter kontrol, tanpa titik → 400", async () => {
    const t = rakit();
    const s = await t.sesiBaru();
    const B = await t.sesiBaru();
    for (const body of [
      badanSah({ akunId: B.akunId }),
      badanSah({ zonaId: ID_TIDAK_ADA }),
      badanSah({ alamatTeks: "pendek" }),
      badanSah({ alamatTeks: "Jalan Fiktif \u0000 Nomor 1" }),
      badanSah({ label: "x".repeat(31) }),
      badanSah({ lat: undefined }),
      badanSah({ lat: 91 }),
      badanSah({ zonaKode: "Z A" }),
    ]) {
      const r = await t.tambah(s, body);
      expect(r.statusCode, JSON.stringify(body)).toBe(400);
      expect(r.json()).toMatchObject({ kode: "INPUT_TIDAK_VALID" });
    }
    expect(await q("SELECT 1 FROM alamat WHERE akun_id = $1", [B.akunId])).toHaveLength(0);
    expect(await q("SELECT 1 FROM alamat WHERE akun_id = $1", [s.akunId])).toHaveLength(0);
  });

  it("lintas akun: daftar B tidak memuat alamat A; hapus milik A oleh B → 404 identik dengan id tidak ada; A hapus → 204 lalu 404", async () => {
    const t = rakit();
    const A = await t.sesiBaru();
    const B = await t.sesiBaru();
    const id = (await t.tambah(A, badanSah())).json<{ id: string }>().id;
    const db_ = await t.daftar(B);
    expect(db_.json()).toEqual({ alamat: [] });
    expect(db_.body).not.toContain(id);
    const serang = await t.hapus(B, id);
    const tidakAda = await t.hapus(B, ID_TIDAK_ADA);
    expect(serang.statusCode).toBe(404);
    expect(serang.body).toBe(tidakAda.body);
    expect(await q("SELECT dihapus_pada FROM alamat WHERE id = $1", [id])).toEqual([
      { dihapus_pada: null },
    ]);
    const ok = await t.hapus(A, id.toUpperCase());
    expect(ok.statusCode).toBe(204);
    expect((await t.hapus(A, id)).statusCode).toBe(404);
    expect((await t.daftar(A)).json()).toEqual({ alamat: [] });
    // Hapus lunak: baris tetap ada (FK snapshot pesanan), tidak lagi bisa dipakai sebagai tujuan.
    const [b] = await q("SELECT dihapus_pada IS NOT NULL AS h FROM alamat WHERE id = $1", [id]);
    expect(b).toEqual({ h: true });
    expect(
      await buatRepoPratinjauOngkir(db).tujuan(A.akunId, { jenis: "ALAMAT", alamatId: id }),
    ).toBeNull();
  });

  it("batas jumlah per akun: penuh → 422 ALAMAT_PENUH, juga saat bersamaan; hapus membuka slot", async () => {
    const t = rakit({ maks: 3 });
    const s = await t.sesiBaru();
    const hasil = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        t.tambah(s, badanSah({ alamatTeks: `Jalan Fiktif Bersamaan ${String(i)}` })),
      ),
    );
    const kode = hasil.map((r) => r.statusCode).sort();
    expect(kode).toEqual([201, 201, 201, 422, 422, 422]);
    expect(hasil.find((r) => r.statusCode === 422)?.json()).toMatchObject({
      kode: "ALAMAT_PENUH",
      pesan: "Maksimal 3 alamat. Hapus alamat lama dulu.",
    });
    const [n] = await q(
      "SELECT count(*)::int AS n FROM alamat WHERE akun_id = $1 AND dihapus_pada IS NULL",
      [s.akunId],
    );
    expect(n).toEqual({ n: 3 });
    const satu = hasil.find((r) => r.statusCode === 201)?.json<{ id: string }>().id ?? "";
    expect((await t.hapus(s, satu)).statusCode).toBe(204);
    expect((await t.tambah(s, badanSah())).statusCode).toBe(201);
  });

  it("batas laju mutasi per akun → 429 dengan Retry-After; config lokasi kosong → tambah 503", async () => {
    const t = rakit({ batasUbah: 2 });
    const s = await t.sesiBaru();
    expect((await t.tambah(s, badanSah())).statusCode).toBe(201);
    expect((await t.hapus(s, ID_TIDAK_ADA)).statusCode).toBe(404);
    const r = await t.tambah(s, badanSah());
    expect(r.statusCode).toBe(429);
    expect(Number(r.headers["retry-after"])).toBeGreaterThan(0);
    expect((await t.daftar(s)).statusCode).toBe(200);

    const t2 = rakit({ tanpaLokasi: true });
    const s2 = await t2.sesiBaru();
    const x = await t2.tambah(s2, badanSah());
    expect(x.statusCode).toBe(503);
    expect(x.json()).toMatchObject({ kode: "ALAMAT_BELUM_SIAP" });
  });

  it("log tidak memuat teks alamat / patokan / koordinat", () => {
    const semua = log.join("");
    expect(semua.length).toBeGreaterThan(0);
    for (const x of [TEKS_RAHASIA, "dekat musala", "106.801", "-6.201"]) {
      expect(semua).not.toContain(x);
    }
  });
});
