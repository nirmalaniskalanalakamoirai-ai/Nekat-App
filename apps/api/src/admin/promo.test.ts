// Tes rute panel admin "Diskon & Gratis Ongkir" (T-032) dengan repo palsu: sesi ber-TOTP wajib (H9),
// CSRF, RBAC `promo.ubah` / `konfigurasi.ubah`, alasan wajib, body ketat (null ≠ 0), aturan simpan
// domain → 422, gerbang aktivasi (β wajib, pratinjau dampak pagar modal), galat repo → 404/409/422,
// belum dikonfigurasi → 503. T-057: setiap mutasi wajib TOTP ulang (`kodeTotp`), prasyarat dicek sebelum
// kode dipakai. SEMUA ANGKA FIKTIF.
import {
  GalatRepoAdmin,
  type AturanDiskonTersimpan,
  type AturanGratisOngkirTersimpan,
  type KonfigPromoTersimpan,
  type KonteksLog,
  type RepoAdminPromo,
} from "@nekat/db";
import type { DataAturanDiskonAdmin, DataAturanGratisOngkirAdmin } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI, RepoAuthPalsu, repoKatalogPalsu } from "./palsu.test-util.js";
import type { SatuanDampakBernama } from "./rute-promo.js";

const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const HP = "+6281200000032";
const SANDI = "kata-sandi-uji-promo-01";
const ORIGIN = "https://nekat.contoh";
const ID = "0190f1a2-0000-7000-8000-000000000032";
const PRODUK = "0190f1a2-0000-7000-8000-0000000000a1";
const MODAL_PENANDA = 10_007; // fiktif, dicari di body respons (tidak boleh bocor)

type Panggilan =
  | { jenis: "buatDiskon"; d: DataAturanDiskonAdmin; log: KonteksLog }
  | { jenis: "ubahDiskon"; id: string; d: DataAturanDiskonAdmin; versi: string; log: KonteksLog }
  | { jenis: "buatGratis"; d: DataAturanGratisOngkirAdmin; log: KonteksLog }
  | {
      jenis: "ubahGratis";
      id: string;
      d: DataAturanGratisOngkirAdmin;
      versi: string;
      log: KonteksLog;
    }
  | { jenis: "konfig"; nilai: number | null; versi: string | null; log: KonteksLog };

const TERSIMPAN: AturanDiskonTersimpan = {
  id: ID,
  nama: "Diskon uji",
  labelTampil: null,
  jenis: "PERSEN",
  nilaiBp: 1_000,
  nilaiRp: null,
  cakupanJenis: "SEMUA",
  cakupanIds: [],
  level: null,
  minimalBelanjaRp: null,
  berlakuMulai: new Date("2026-12-01T00:00:00Z"),
  berlakuSampai: new Date("2026-12-31T00:00:00Z"),
  kuota: 10,
  terpakai: 4,
  maksPerAkun: null,
  aktif: false,
  versi: "1796083200000000",
  dibuatPada: new Date("2026-12-01T00:00:00Z"),
  diubahPada: new Date("2026-12-01T00:00:00Z"),
};

const ID_GRATIS = "0190f1a2-0000-7000-8000-000000000033";
const TERSIMPAN_GRATIS: AturanGratisOngkirTersimpan = {
  id: ID_GRATIS,
  nama: "Gratis ongkir tersimpan",
  minimalBelanjaRp: null,
  zonaId: null,
  level: null,
  berlakuMulai: new Date("2026-12-01T00:00:00Z"),
  berlakuSampai: new Date("2026-12-31T00:00:00Z"),
  subsidiJenis: "PENUH",
  subsidiMaksRp: null,
  kuota: null,
  terpakai: 0,
  maksPerAkun: null,
  aktif: false,
  versi: "1796083200000005",
  dibuatPada: new Date("2026-12-01T00:00:00Z"),
  diubahPada: new Date("2026-12-01T00:00:00Z"),
};

function repoPromoPalsu(
  o: { beta?: number | null; galat?: GalatRepoAdmin } = {},
): RepoAdminPromo & { panggilan: Panggilan[] } {
  const panggilan: Panggilan[] = [];
  const k: KonfigPromoTersimpan = {
    batasBawahBp: o.beta === undefined ? 500 : o.beta,
    rusak: false,
    versi: o.beta === null ? null : "1",
  };
  const hasil = <T>(v: T) => (o.galat ? Promise.reject(o.galat) : Promise.resolve(v));
  return {
    panggilan,
    konfigurasi: () => Promise.resolve(k),
    aturKonfigurasi(nilai, versi, log) {
      panggilan.push({ jenis: "konfig", nilai, versi, log });
      return hasil(undefined);
    },
    daftarDiskon: () => Promise.resolve([TERSIMPAN]),
    daftarGratisOngkir: () => Promise.resolve([]),
    ambilDiskon: (id) => Promise.resolve(id === ID ? TERSIMPAN : null),
    ambilGratisOngkir: (id) => Promise.resolve(id === ID_GRATIS ? TERSIMPAN_GRATIS : null),
    buatDiskon(d, log) {
      panggilan.push({ jenis: "buatDiskon", d, log });
      return hasil(ID);
    },
    ubahDiskon(id, d, versi, log) {
      panggilan.push({ jenis: "ubahDiskon", id, d, versi, log });
      return hasil(undefined);
    },
    buatGratisOngkir(d, log) {
      panggilan.push({ jenis: "buatGratis", d, log });
      return hasil(ID);
    },
    ubahGratisOngkir(id, d, versi, log) {
      panggilan.push({ jenis: "ubahGratis", id, d, versi, log });
      return hasil(undefined);
    },
  };
}

const SATUAN: SatuanDampakBernama[] = [
  // 10 %: aman / dibatasi / terblokir (β fiktif 500 bp).
  {
    idSatuanJual: "s-aman",
    idProduk: PRODUK,
    kategoriIds: [],
    modalRp: MODAL_PENANDA,
    phi: { pembilang: 1, penyebut: 1 },
    harga: [{ level: "SATUAN", hargaRp: 30_000 }],
    namaProduk: "Beras Uji",
    labelSatuan: "1 pcs",
  },
  {
    idSatuanJual: "s-batas",
    idProduk: "p-2",
    kategoriIds: [],
    modalRp: 10_000,
    phi: { pembilang: 1, penyebut: 1 },
    harga: [{ level: "SATUAN", hargaRp: 10_600 }],
    namaProduk: "Gula Uji",
    labelSatuan: "1 pcs",
  },
  {
    idSatuanJual: "s-blok",
    idProduk: "p-3",
    kategoriIds: [],
    modalRp: 10_000,
    phi: { pembilang: 1, penyebut: 1 },
    harga: [{ level: "MITRA_GROSIR", hargaRp: 10_400 }],
    namaProduk: "Minyak Uji",
    labelSatuan: "dus",
  },
];

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

async function siapkan(
  opsi: {
    promo?: RepoAdminPromo | null;
    dampak?: SatuanDampakBernama[] | null;
    peran?: "owner" | "admin";
    tanpaIzin?: boolean;
  } = {},
) {
  let jam = new Date("2026-12-07T03:00:00Z");
  const repo = new RepoAuthPalsu();
  const rahasia = buatRahasiaTotp();
  const { id } = await buatAdminBaru(
    repo,
    KONFIG_UJI,
    {
      nama: "Admin Promo",
      nomorHpE164: HP,
      peran: "owner",
      kataSandi: SANDI,
      rahasiaTotp: rahasia,
      kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
    },
    { sekarang: jam, scrypt: SCRYPT_UJI },
  );
  const promo = opsi.promo === undefined ? repoPromoPalsu() : opsi.promo;
  const dampak = opsi.dampak === undefined ? SATUAN : opsi.dampak;
  const app = buatApp({
    logger: false,
    admin: {
      auth: new LayananAuthAdmin({
        repo,
        konfig: KONFIG_UJI,
        sekarang: () => jam,
        scrypt: SCRYPT_UJI,
      }),
      katalog: repoKatalogPalsu(),
      promo,
      dampakPromo: dampak === null ? null : () => Promise.resolve(dampak),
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
  const pra = cookieDari(r1.headers["set-cookie"], COOKIE_PRA);
  const csrfPra = r1.json<{ csrfToken: string }>().csrfToken;
  const r2 = await app.inject({
    method: "POST",
    url: "/api/admin/masuk/totp",
    headers: { cookie: `${COOKIE_PRA}=${pra}`, "x-csrf-token": csrfPra, origin: ORIGIN },
    payload: { kode: kodeTotp(rahasia, langkahTotp(jam)) },
  });
  expect(r2.statusCode).toBe(200);
  const sesi = cookieDari(r2.headers["set-cookie"], COOKIE_SESI);
  const csrf = r2.json<{ csrfToken: string }>().csrfToken;
  // Admin pertama wajib owner; peran lain dipasang setelah sesi penuh dibuat (RBAC dibaca per permintaan).
  if (opsi.peran === "admin") repo.aturPeran(id, ["admin"]);
  if (opsi.tanpaIzin) repo.aturPeran(id, []);
  return {
    app,
    promo: promo as ReturnType<typeof repoPromoPalsu> | null,
    /** Kode TOTP langkah berikutnya (satu langkah hanya diterima sekali). */
    totp: () => {
      jam = new Date(jam.getTime() + 31_000);
      return kodeTotp(rahasia, langkahTotp(jam));
    },
    adminId: id,
    pra,
    csrfPra,
    h: { cookie: `${COOKIE_SESI}=${sesi}`, "x-csrf-token": csrf, origin: ORIGIN },
  };
}

const DISKON = {
  nama: "Diskon akhir tahun uji",
  labelTampil: null,
  jenis: "PERSEN",
  nilaiBp: null,
  nilaiRp: null,
  cakupanJenis: "SEMUA",
  cakupanIds: [],
  level: null,
  minimalBelanjaRp: null,
  berlakuMulai: "2026-12-01T00:00:00+07:00",
  berlakuSampai: "2026-12-31T00:00:00+07:00",
  kuota: null,
  maksPerAkun: null,
  aktif: false,
  alasan: "Siapkan aturan uji",
  kodeTotp: "000000",
};
const GRATIS = {
  nama: "Gratis ongkir uji",
  minimalBelanjaRp: null,
  zonaId: null,
  level: null,
  berlakuMulai: "2026-12-01T00:00:00Z",
  berlakuSampai: "2026-12-31T00:00:00Z",
  subsidiJenis: "PENUH",
  subsidiMaksRp: null,
  kuota: null,
  maksPerAkun: null,
  aktif: false,
  alasan: "Siapkan aturan uji",
  kodeTotp: "000000",
};

/** Isian PUT yang sama persis dengan aturan tersimpan (waktu ditulis dengan zona berbeda, tetap instan sama). */
const DISKON_SAMA = {
  nama: TERSIMPAN.nama,
  labelTampil: TERSIMPAN.labelTampil,
  jenis: TERSIMPAN.jenis,
  nilaiBp: TERSIMPAN.nilaiBp,
  nilaiRp: TERSIMPAN.nilaiRp,
  cakupanJenis: TERSIMPAN.cakupanJenis,
  cakupanIds: [...TERSIMPAN.cakupanIds],
  level: TERSIMPAN.level,
  minimalBelanjaRp: TERSIMPAN.minimalBelanjaRp,
  berlakuMulai: "2026-12-01T07:00:00+07:00",
  berlakuSampai: "2026-12-31T00:00:00Z",
  kuota: TERSIMPAN.kuota,
  maksPerAkun: TERSIMPAN.maksPerAkun,
  aktif: TERSIMPAN.aktif,
  alasan: "Tidak berubah",
};
const GRATIS_SAMA = {
  nama: TERSIMPAN_GRATIS.nama,
  minimalBelanjaRp: TERSIMPAN_GRATIS.minimalBelanjaRp,
  zonaId: TERSIMPAN_GRATIS.zonaId,
  level: TERSIMPAN_GRATIS.level,
  berlakuMulai: "2026-12-01T00:00:00Z",
  berlakuSampai: "2026-12-31T07:00:00+07:00",
  subsidiJenis: TERSIMPAN_GRATIS.subsidiJenis,
  subsidiMaksRp: TERSIMPAN_GRATIS.subsidiMaksRp,
  kuota: TERSIMPAN_GRATIS.kuota,
  maksPerAkun: TERSIMPAN_GRATIS.maksPerAkun,
  aktif: TERSIMPAN_GRATIS.aktif,
  alasan: "Tidak berubah",
};

describe("panel admin promo: sesi, TOTP, CSRF, izin", () => {
  it("tanpa sesi → 401; sesi pra (belum TOTP) → 401; repo tidak disentuh", async () => {
    const l = await siapkan();
    for (const [method, url, payload] of [
      ["GET", "/api/admin/promo", undefined],
      ["POST", "/api/admin/promo/diskon", DISKON],
      [
        "PUT",
        "/api/admin/promo/konfigurasi",
        { batasBawahBp: 500, versiSebelum: null, alasan: "uji ya", kodeTotp: "000000" },
      ],
      [
        "PATCH",
        `/api/admin/promo/diskon/${ID}/status`,
        { aktif: true, versiSebelum: "1", alasan: "uji", kodeTotp: "000000" },
      ],
      ["POST", "/api/admin/promo/gratis-ongkir", GRATIS],
    ] as const) {
      const tanpa = await l.app.inject({
        method,
        url,
        headers: { origin: ORIGIN },
        ...(payload ? { payload } : {}),
      });
      expect(tanpa.statusCode).toBe(401);
      const pra = await l.app.inject({
        method,
        url,
        headers: { cookie: `${COOKIE_SESI}=${l.pra}`, "x-csrf-token": l.csrfPra, origin: ORIGIN },
        ...(payload ? { payload } : {}),
      });
      expect(pra.statusCode).toBe(401);
    }
    expect(l.promo?.panggilan).toHaveLength(0);
  });

  it("mutasi tanpa CSRF → 403; origin asing → 403", async () => {
    const l = await siapkan();
    const a = await l.app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon",
      headers: { cookie: l.h.cookie, origin: ORIGIN },
      payload: DISKON,
    });
    expect(a.statusCode).toBe(403);
    const b = await l.app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon",
      headers: { ...l.h, origin: "https://jahat.contoh" },
      payload: DISKON,
    });
    expect(b.statusCode).toBe(403);
    expect(l.promo?.panggilan).toHaveLength(0);
  });

  it("tanpa izin promo.ubah → 403; admin biasa tidak boleh ubah β (konfigurasi.ubah hanya owner)", async () => {
    const t = await siapkan({ tanpaIzin: true });
    const g = await t.app.inject({ method: "GET", url: "/api/admin/promo", headers: t.h });
    expect([g.statusCode, g.json<{ kode: string }>().kode]).toEqual([403, "TANPA_IZIN"]);
    const p = await t.app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon",
      headers: t.h,
      payload: DISKON,
    });
    expect(p.statusCode).toBe(403);

    const a = await siapkan({ peran: "admin" });
    expect(
      (await a.app.inject({ method: "GET", url: "/api/admin/promo", headers: a.h })).statusCode,
    ).toBe(200);
    const k = await a.app.inject({
      method: "PUT",
      url: "/api/admin/promo/konfigurasi",
      headers: a.h,
      payload: { batasBawahBp: 500, versiSebelum: null, alasan: "uji β", kodeTotp: "000000" },
    });
    expect(k.statusCode).toBe(403);
    expect(a.promo?.panggilan).toHaveLength(0);

    const o = await siapkan();
    const ko = await o.app.inject({
      method: "PUT",
      url: "/api/admin/promo/konfigurasi",
      headers: o.h,
      payload: {
        batasBawahBp: 600,
        versiSebelum: "1",
        alasan: "Isi β sesuai K-16",
        kodeTotp: o.totp(),
      },
    });
    expect(ko.statusCode).toBe(204);
    expect(o.promo?.panggilan[0]).toMatchObject({
      jenis: "konfig",
      nilai: 600,
      versi: "1",
      log: { adminId: o.adminId, izinKode: "konfigurasi.ubah", alasan: "Isi β sesuai K-16" },
    });
  });

  it("belum dikonfigurasi → 503", async () => {
    const l = await siapkan({ promo: null });
    expect(
      (await l.app.inject({ method: "GET", url: "/api/admin/promo", headers: l.h })).statusCode,
    ).toBe(503);
    expect(
      (
        await l.app.inject({
          method: "POST",
          url: "/api/admin/promo/diskon",
          headers: l.h,
          payload: DISKON,
        })
      ).statusCode,
    ).toBe(503);
  });
});

describe("panel admin promo: validasi & penyimpanan", () => {
  it("nonaktif boleh kosong: null diteruskan (bukan 0), konteks log berisi izin & alasan", async () => {
    const l = await siapkan();
    const r = await l.app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon",
      headers: l.h,
      payload: { ...DISKON, kodeTotp: l.totp() },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ id: ID, dampak: null });
    const p = l.promo?.panggilan[0];
    expect(p).toMatchObject({
      jenis: "buatDiskon",
      d: { nilaiBp: null, nilaiRp: null, kuota: null, minimalBelanjaRp: null, aktif: false },
      log: { adminId: l.adminId, izinKode: "promo.ubah", alasan: "Siapkan aturan uji" },
    });
    if (p?.jenis === "buatDiskon")
      expect(p.d.berlakuMulai.toISOString()).toBe("2026-11-30T17:00:00.000Z");
  });

  it("body ketat: alasan wajib, kunci wajib, field asing, angka pecahan/negatif/terlalu besar → 400", async () => {
    const l = await siapkan();
    const kirim = (payload: object) =>
      l.app.inject({ method: "POST", url: "/api/admin/promo/diskon", headers: l.h, payload });
    const tanpaAlasan: Partial<typeof DISKON> = { ...DISKON };
    delete tanpaAlasan.alasan;
    const tanpaKunci: Partial<typeof DISKON> = { ...DISKON };
    delete tanpaKunci.nilaiRp;
    for (const salah of [
      tanpaAlasan,
      { ...DISKON, alasan: "  " },
      tanpaKunci,
      { ...DISKON, modal: 1 },
      { ...DISKON, nilaiBp: 12.5 },
      { ...DISKON, nilaiBp: 10_000 },
      { ...DISKON, nilaiBp: 0 },
      { ...DISKON, jenis: "NOMINAL", nilaiRp: -1 },
      { ...DISKON, jenis: "NOMINAL", nilaiRp: "5000" },
      { ...DISKON, kuota: 0 },
      { ...DISKON, berlakuMulai: "kemarin" },
      { ...DISKON, cakupanIds: ["bukan-uuid"] },
      { ...DISKON, labelTampil: "x".repeat(41) },
      { ...DISKON, kodeTotp: undefined },
      { ...DISKON, kodeTotp: "12a456" },
    ]) {
      const r = await kirim(salah);
      expect(r.statusCode).toBe(400);
    }
    expect(l.promo?.panggilan).toHaveLength(0);
  });

  it("aturan simpan domain → 422 DITOLAK (cakupan tanpa id, periode terbalik, aktif tanpa nilai)", async () => {
    const l = await siapkan();
    for (const salah of [
      { ...DISKON, cakupanJenis: "PRODUK" },
      { ...DISKON, berlakuSampai: DISKON.berlakuMulai },
      { ...DISKON, aktif: true },
      { ...DISKON, jenis: "NOMINAL", nilaiBp: 100 },
    ]) {
      const r = await l.app.inject({
        method: "POST",
        url: "/api/admin/promo/diskon",
        headers: l.h,
        payload: salah,
      });
      expect(r.statusCode).toBe(422);
      expect(r.json<{ kode: string }>().kode).toBe("DITOLAK");
    }
    const g = await l.app.inject({
      method: "POST",
      url: "/api/admin/promo/gratis-ongkir",
      headers: l.h,
      payload: { ...GRATIS, aktif: true, subsidiJenis: "MAKS" },
    });
    expect(g.statusCode).toBe(422);
    // Kuota di bawah terpakai (4) saat ubah.
    const u = await l.app.inject({
      method: "PUT",
      url: `/api/admin/promo/diskon/${ID}`,
      headers: l.h,
      payload: { ...DISKON, kuota: 3, versiSebelum: TERSIMPAN.versi },
    });
    expect(u.statusCode).toBe(422);
    expect(l.promo?.panggilan).toHaveLength(0);
  });

  it("aktivasi: β belum diatur → 422; semua SKU terblokir → 422 PROMO_DI_BAWAH_BATAS; sebagian → simpan + peringatan", async () => {
    const tanpaBeta = await siapkan({ promo: repoPromoPalsu({ beta: null }) });
    const aktif = { ...DISKON, aktif: true, nilaiBp: 1_000 };
    const r0 = await tanpaBeta.app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon",
      headers: tanpaBeta.h,
      payload: aktif,
    });
    expect([r0.statusCode, r0.json<{ kode: string }>().kode]).toEqual([
      422,
      "BATAS_PROMO_BELUM_DIATUR",
    ]);
    expect(tanpaBeta.promo?.panggilan).toHaveLength(0);

    const l = await siapkan();
    const blok = await l.app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon",
      headers: l.h,
      payload: {
        ...aktif,
        cakupanJenis: "PRODUK",
        cakupanIds: ["0190f1a2-0000-7000-8000-0000000000a3"],
        kodeTotp: l.totp(),
      },
    });
    // p-3 bukan uuid → tidak ada satuan terdampak → tidak ditolak; pakai cakupan SEMUA + satuan terblokir saja
    expect(blok.statusCode).toBe(201);
    const hanyaBlok = await siapkan({ dampak: SATUAN.slice(2, 3) });
    const r1 = await hanyaBlok.app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon",
      headers: hanyaBlok.h,
      payload: aktif,
    });
    expect(r1.statusCode).toBe(422);
    const b1 = r1.json<{ kode: string; dampak: { terblokir: number; tolak: boolean } }>();
    expect([b1.kode, b1.dampak.terblokir, b1.dampak.tolak]).toEqual([
      "PROMO_DI_BAWAH_BATAS",
      1,
      true,
    ]);
    expect(hanyaBlok.promo?.panggilan).toHaveLength(0);

    const r2 = await l.app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon",
      headers: l.h,
      payload: { ...aktif, kodeTotp: l.totp() },
    });
    expect(r2.statusCode).toBe(201);
    const b2 = r2.json<{
      dampak: { aman: number; dibatasi: number; terblokir: number; peringatan: unknown[] };
    }>();
    expect([b2.dampak.aman, b2.dampak.dibatasi, b2.dampak.terblokir]).toEqual([1, 1, 1]);
    expect(b2.dampak.peringatan).toEqual([
      {
        idSatuanJual: "s-batas",
        idProduk: "p-2",
        namaProduk: "Gula Uji",
        labelSatuan: "1 pcs",
        level: "SATUAN",
        status: "DIBATASI",
      },
      {
        idSatuanJual: "s-blok",
        idProduk: "p-3",
        namaProduk: "Minyak Uji",
        labelSatuan: "dus",
        level: "MITRA_GROSIR",
        status: "TERBLOKIR",
      },
    ]);
    // Modal tidak pernah ada di respons pratinjau.
    expect(r2.body).not.toContain(String(MODAL_PENANDA));

    const tanpaDampak = await siapkan({ dampak: null });
    const r3 = await tanpaDampak.app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon",
      headers: tanpaDampak.h,
      payload: aktif,
    });
    expect(r3.statusCode).toBe(503);
  });

  it("pratinjau tanpa menyimpan; PATCH status memakai data tersimpan + versi; galat repo → 409/404", async () => {
    const l = await siapkan();
    const p = await l.app.inject({
      method: "POST",
      url: "/api/admin/promo/diskon/pratinjau",
      headers: l.h,
      payload: {
        jenis: "NOMINAL",
        nilaiBp: null,
        nilaiRp: 1_000,
        cakupanJenis: "PRODUK",
        cakupanIds: [PRODUK],
      },
    });
    expect(p.statusCode).toBe(200);
    expect(p.json()).toMatchObject({ jumlahTerdampak: 1, aman: 1, tolak: false });
    expect(l.promo?.panggilan).toHaveLength(0);

    const s = await l.app.inject({
      method: "PATCH",
      url: `/api/admin/promo/diskon/${ID}/status`,
      headers: l.h,
      payload: {
        aktif: true,
        versiSebelum: TERSIMPAN.versi,
        alasan: "Mulai promo",
        kodeTotp: l.totp(),
      },
    });
    expect(s.statusCode).toBe(200);
    expect(l.promo?.panggilan[0]).toMatchObject({
      jenis: "ubahDiskon",
      id: ID,
      versi: TERSIMPAN.versi,
      d: { aktif: true, nilaiBp: 1_000, kuota: 10 },
      log: { izinKode: "promo.ubah", alasan: "Mulai promo" },
    });
    const tidakAda = await l.app.inject({
      method: "PATCH",
      url: "/api/admin/promo/diskon/0190f1a2-0000-7000-8000-000000000999/status",
      headers: l.h,
      payload: { aktif: false, versiSebelum: "1", alasan: "Hentikan", kodeTotp: "000000" },
    });
    expect(tidakAda.statusCode).toBe(404);

    const k = await siapkan({
      promo: repoPromoPalsu({ galat: new GalatRepoAdmin("KONFLIK", "Sudah diubah") }),
    });
    const r = await k.app.inject({
      method: "PUT",
      url: `/api/admin/promo/diskon/${ID}`,
      headers: k.h,
      payload: { ...DISKON, versiSebelum: TERSIMPAN.versi, kodeTotp: k.totp() },
    });
    expect([r.statusCode, r.json<{ kode: string }>().kode]).toEqual([409, "KONFLIK"]);
    expect(r.json<{ pesan: string }>().pesan).toBe("Sudah diubah");
  });

  it("GET: daftar + konfigurasi + batas teknis; log terbaca per entitas promo", async () => {
    const l = await siapkan();
    const r = await l.app.inject({ method: "GET", url: "/api/admin/promo", headers: l.h });
    expect(r.statusCode).toBe(200);
    const b = r.json<{
      konfigurasi: unknown;
      diskon: { id: string; terpakai: number; berlakuMulai: string }[];
    }>();
    expect(b.konfigurasi).toEqual({ batasBawahBp: 500, rusak: false, versi: "1" });
    expect(b.diskon[0]).toMatchObject({
      id: ID,
      terpakai: 4,
      berlakuMulai: "2026-12-01T00:00:00.000Z",
    });
    const log = await l.app.inject({
      method: "GET",
      url: "/api/admin/log?entitasJenis=aturan_diskon",
      headers: l.h,
    });
    expect(log.statusCode).toBe(200);
  });
});

describe("panel admin promo: TOTP ulang (T-057)", () => {
  const MUTASI = [
    [
      "PUT",
      "/api/admin/promo/konfigurasi",
      { batasBawahBp: 600, versiSebelum: "1", alasan: "Ubah β" },
    ],
    ["POST", "/api/admin/promo/diskon", DISKON],
    ["PUT", `/api/admin/promo/diskon/${ID}`, { ...DISKON, versiSebelum: TERSIMPAN.versi }],
    [
      "PATCH",
      `/api/admin/promo/diskon/${ID}/status`,
      { aktif: true, versiSebelum: TERSIMPAN.versi, alasan: "Mulai" },
    ],
    ["POST", "/api/admin/promo/gratis-ongkir", GRATIS],
    [
      "PUT",
      `/api/admin/promo/gratis-ongkir/${ID_GRATIS}`,
      { ...GRATIS, versiSebelum: TERSIMPAN_GRATIS.versi },
    ],
    [
      "PATCH",
      `/api/admin/promo/gratis-ongkir/${ID_GRATIS}/status`,
      { aktif: true, versiSebelum: TERSIMPAN_GRATIS.versi, alasan: "Mulai" },
    ],
  ] as const;

  it("semua mutasi: TOTP salah → 403 TOTP_TIDAK_VALID, tanpa kodeTotp → 400; repo tidak disentuh", async () => {
    for (const [method, url, payload] of MUTASI) {
      // Sesi baru per rute: TOTP salah berulang mengunci akun & mencabut sesi (CWE-307).
      const l = await siapkan();
      const salah = await l.app.inject({
        method,
        url,
        headers: l.h,
        payload: { ...payload, kodeTotp: "000000" },
      });
      expect([salah.statusCode, salah.json<{ kode: string }>().kode], url).toEqual([
        403,
        "TOTP_TIDAK_VALID",
      ]);
      const tanpa: Record<string, unknown> = { ...payload };
      delete tanpa["kodeTotp"];
      const r = await l.app.inject({ method, url, headers: l.h, payload: tanpa });
      expect(r.statusCode, url).toBe(400);
      expect(l.promo?.panggilan).toHaveLength(0);
    }
  });

  it("semua mutasi lolos dengan TOTP baru; kode yang sama dipakai ulang → 403", async () => {
    const l = await siapkan();
    for (const [method, url, payload] of MUTASI) {
      const r = await l.app.inject({
        method,
        url,
        headers: l.h,
        payload: { ...payload, kodeTotp: l.totp() },
      });
      expect(r.statusCode, url).toBeLessThan(300);
    }
    expect(l.promo?.panggilan.map((p) => p.jenis)).toEqual([
      "konfig",
      "buatDiskon",
      "ubahDiskon",
      "ubahDiskon",
      "buatGratis",
      "ubahGratis",
      "ubahGratis",
    ]);
    const kode = l.totp();
    const [method, url, payload] = MUTASI[1];
    const a = await l.app.inject({
      method,
      url,
      headers: l.h,
      payload: { ...payload, kodeTotp: kode },
    });
    expect(a.statusCode).toBe(201);
    const b = await l.app.inject({
      method,
      url,
      headers: l.h,
      payload: { ...payload, kodeTotp: kode },
    });
    expect([b.statusCode, b.json<{ kode: string }>().kode]).toEqual([403, "TOTP_TIDAK_VALID"]);
  });

  it("prasyarat dicek SEBELUM TOTP dipakai: versi basi 409, β/aturan tanpa perubahan 422, aturan tak ada 404", async () => {
    const l = await siapkan();
    const kode = l.totp();
    for (const [method, url, payload, status] of [
      [
        "PUT",
        "/api/admin/promo/konfigurasi",
        { batasBawahBp: 600, versiSebelum: null, alasan: "Basi" },
        409,
      ],
      [
        "PUT",
        "/api/admin/promo/konfigurasi",
        { batasBawahBp: 500, versiSebelum: "1", alasan: "Sama" },
        422,
      ],
      ["PUT", `/api/admin/promo/diskon/${ID}`, { ...DISKON, versiSebelum: "1" }, 409],
      [
        "PATCH",
        `/api/admin/promo/diskon/${ID}/status`,
        { aktif: true, versiSebelum: "1", alasan: "Basi" },
        409,
      ],
      ["PUT", `/api/admin/promo/gratis-ongkir/${ID_GRATIS}`, { ...GRATIS, versiSebelum: "1" }, 409],
      [
        "PATCH",
        `/api/admin/promo/gratis-ongkir/${ID_GRATIS}/status`,
        { aktif: true, versiSebelum: "1", alasan: "Basi" },
        409,
      ],
      ["PUT", `/api/admin/promo/gratis-ongkir/${ID}`, { ...GRATIS, versiSebelum: "1" }, 404],
      ["POST", "/api/admin/promo/diskon", { ...DISKON, aktif: true }, 422],
      // T-059: isian sama persis dengan yang tersimpan → 422 "Tidak ada perubahan" sebelum TOTP.
      [
        "PUT",
        `/api/admin/promo/diskon/${ID}`,
        { ...DISKON_SAMA, versiSebelum: TERSIMPAN.versi },
        422,
      ],
      [
        "PUT",
        `/api/admin/promo/gratis-ongkir/${ID_GRATIS}`,
        { ...GRATIS_SAMA, versiSebelum: TERSIMPAN_GRATIS.versi },
        422,
      ],
      [
        "PATCH",
        `/api/admin/promo/diskon/${ID}/status`,
        { aktif: TERSIMPAN.aktif, versiSebelum: TERSIMPAN.versi, alasan: "Sama" },
        422,
      ],
      [
        "PATCH",
        `/api/admin/promo/gratis-ongkir/${ID_GRATIS}/status`,
        { aktif: TERSIMPAN_GRATIS.aktif, versiSebelum: TERSIMPAN_GRATIS.versi, alasan: "Sama" },
        422,
      ],
    ] as const) {
      const r = await l.app.inject({
        method,
        url,
        headers: l.h,
        payload: { ...payload, kodeTotp: kode },
      });
      expect(r.statusCode, `${method} ${url}`).toBe(status);
    }
    expect(l.promo?.panggilan).toHaveLength(0);
    // Kode belum terpakai: permintaan sah berikutnya dengan kode yang sama lolos.
    const ok = await l.app.inject({
      method: "PUT",
      url: "/api/admin/promo/konfigurasi",
      headers: l.h,
      payload: { batasBawahBp: 600, versiSebelum: "1", alasan: "Ubah β", kodeTotp: kode },
    });
    expect(ok.statusCode).toBe(204);
  });
});
