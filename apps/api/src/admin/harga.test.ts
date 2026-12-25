// Tes rute panel admin "Harga & Margin" (T-037) dengan repo palsu: sesi ber-TOTP wajib (H9), CSRF, RBAC
// `harga.ubah`, TOTP ulang sekali pakai per simpan, alasan wajib, kunci optimistik (409), galat per isian
// (pagar, ≥ modal), konfirmasi peringatan/perubahan tayang, belum dikonfigurasi → 503.
// SEMUA ANGKA FIKTIF (bukan harga/margin produk).
import { GalatRepoAdmin, type HasilCekSimpanHarga, type RepoAdminHarga } from "@nekat/db";
import type { DataHargaProduk, UbahHargaProduk } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI, RepoAuthPalsu, repoKatalogPalsu } from "./palsu.test-util.js";

const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const HP = "+6281200000037";
const SANDI = "kata-sandi-uji-harga-01";
const ORIGIN = "https://nekat.contoh";
const PRODUK = "0190f1a2-0000-7000-8000-0000000003a1";
const SJ = "0190f1a2-0000-7000-8000-0000000003b1";
const VERSI = "0".repeat(32);

function dataAwal(): DataHargaProduk {
  return {
    produk: {
      id: PRODUK,
      nama: "Gula Uji",
      aktif: true,
      bebasPpn: true,
      tinjauanKategori: "TIDAK_PERLU",
    },
    kategori: { id: "k1", kode: "gula", aktif: true, induk: null },
    sku: [
      {
        id: "sku1",
        kodeSku: "GU-1",
        namaVarian: null,
        aktif: true,
        satuan: [
          {
            id: SJ,
            jenis: "PCS_1",
            isiSatuanDasar: 1,
            moqMitraGrosir: null,
            bolehGrup: true,
            harga: [],
            modal: { modalRp: 1000, sumber: "MANUAL", dataPada: new Date() },
            timpaan: null,
          },
        ],
      },
    ],
  };
}

function repoHargaPalsu(o: { galatSimpan?: GalatRepoAdmin } = {}) {
  const simpan: { versi: string; ubah: UbahHargaProduk; hasil: HasilCekSimpanHarga }[] = [];
  let versi = VERSI;
  const repo: RepoAdminHarga = {
    daftar: () => Promise.resolve({ isi: [dataAwal()], terpotong: false }),
    ambil: (id) => Promise.resolve(id === PRODUK ? { data: dataAwal(), versi } : null),
    simpan(_id, v, ubah, cek) {
      if (o.galatSimpan) return Promise.reject(o.galatSimpan);
      const hasil = cek(dataAwal());
      simpan.push({ versi: v, ubah, hasil });
      if (!hasil.ok) return Promise.reject(new Error("cek gagal di repo palsu"));
      versi = "1".repeat(32);
      return Promise.resolve({ versi });
    },
  };
  return { repo, simpan };
}

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

async function siapkan(o: { repo?: RepoAdminHarga | null; peran?: string[] } = {}) {
  let jam = new Date("2026-12-14T03:00:00Z");
  const auth = new RepoAuthPalsu();
  const rahasia = buatRahasiaTotp();
  const { id } = await buatAdminBaru(
    auth,
    KONFIG_UJI,
    {
      nama: "Admin Harga",
      nomorHpE164: HP,
      peran: "owner",
      kataSandi: SANDI,
      rahasiaTotp: rahasia,
      kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
    },
    { sekarang: jam, scrypt: SCRYPT_UJI },
  );
  const palsu = repoHargaPalsu();
  const app = buatApp({
    logger: false,
    admin: {
      auth: new LayananAuthAdmin({
        repo: auth,
        konfig: KONFIG_UJI,
        sekarang: () => jam,
        scrypt: SCRYPT_UJI,
      }),
      katalog: repoKatalogPalsu(),
      harga: o.repo === undefined ? palsu.repo : o.repo,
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
  auth.aturPeran(id, o.peran ?? ["harga_uji"]);
  const sesi = cookieDari(r2.headers["set-cookie"], COOKIE_SESI);
  const csrf = r2.json<{ csrfToken: string }>().csrfToken;
  return {
    app,
    palsu,
    h: { cookie: `${COOKIE_SESI}=${sesi}`, "x-csrf-token": csrf, origin: ORIGIN },
    /** Kode TOTP langkah berikutnya (langkah yang sama hanya diterima sekali). */
    totpBaru() {
      jam = new Date(jam.getTime() + 30_000);
      return kodeTotp(rahasia, langkahTotp(jam));
    },
    totpSekarang: () => kodeTotp(rahasia, langkahTotp(jam)),
  };
}

const sel = (SATUAN: unknown, MITRA_GROSIR: unknown = null) => ({
  SATUAN,
  MITRA_GROSIR,
  FRANCHISE: null,
});
const satuan = (s: ReturnType<typeof sel>) => [
  { id: SJ, sel: s, moqMitraGrosir: null, bolehGrup: true },
];
const BADAN = (s: ReturnType<typeof sel>, tanda = "", kodeTotp = "000000") => ({
  satuan: satuan(s),
  versiSebelum: VERSI,
  alasan: "Isi harga uji",
  kodeTotp,
  tandaKonfirmasi: tanda,
});
const URL_PRODUK = `/api/admin/harga/produk/${PRODUK}`;

describe("akses: sesi, izin, CSRF, TOTP", () => {
  it("tanpa sesi → 401; tanpa harga.ubah → 403 untuk baca & simpan", async () => {
    const t = await siapkan({ peran: ["cs_uji"] });
    const anon = await t.app.inject({ method: "GET", url: "/api/admin/harga" });
    expect(anon.statusCode).toBe(401);
    for (const [method, url] of [
      ["GET", "/api/admin/harga"],
      ["GET", URL_PRODUK],
      ["PUT", URL_PRODUK],
    ] as const) {
      const r = await t.app.inject({
        method,
        url,
        headers: t.h,
        ...(method === "PUT" ? { payload: BADAN(sel({ mode: "RUPIAH", rupiah: 1200 })) } : {}),
      });
      expect(r.statusCode).toBe(403);
      expect(r.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    }
    expect(t.palsu.simpan).toHaveLength(0);
  });

  it("simpan tanpa CSRF → 403, repo tidak dipanggil", async () => {
    const t = await siapkan();
    const r = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: { cookie: t.h.cookie, origin: ORIGIN },
      payload: BADAN(sel({ mode: "RUPIAH", rupiah: 1200 }), "", t.totpBaru()),
    });
    expect(r.statusCode).toBe(403);
    expect(r.json<{ kode: string }>().kode).toBe("CSRF_TIDAK_VALID");
    expect(t.palsu.simpan).toHaveLength(0);
  });

  it("origin situs lain → 403", async () => {
    const t = await siapkan();
    const r = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: { ...t.h, origin: "https://jahat.contoh" },
      payload: BADAN(sel({ mode: "RUPIAH", rupiah: 1200 }), "", t.totpBaru()),
    });
    expect(r.statusCode).toBe(403);
    expect(t.palsu.simpan).toHaveLength(0);
  });

  it("TOTP salah → 403; TOTP dipakai ulang → 403; tanpa kodeTotp → 400", async () => {
    const t = await siapkan();
    const pratinjau = await t.app.inject({
      method: "POST",
      url: `${URL_PRODUK}/pratinjau`,
      headers: t.h,
      payload: { satuan: satuan(sel({ mode: "RUPIAH", rupiah: 1200 })) },
    });
    const tanda = pratinjau.json<{ tandaKonfirmasi: string }>().tandaKonfirmasi;
    const salah = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: BADAN(sel({ mode: "RUPIAH", rupiah: 1200 }), tanda, "123456"),
    });
    expect(salah.statusCode).toBe(403);
    expect(salah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    expect(t.palsu.simpan).toHaveLength(0);

    const kode = t.totpBaru();
    const ok = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: BADAN(sel({ mode: "RUPIAH", rupiah: 1200 }), tanda, kode),
    });
    expect(ok.statusCode).toBe(200);
    // Kode yang sama (langkah sama) tidak diterima lagi, walau versi juga sudah berubah → 409 dulu.
    const ulang = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: {
        ...BADAN(sel({ mode: "RUPIAH", rupiah: 1300 }), tanda, kode),
        versiSebelum: "1".repeat(32),
      },
    });
    expect(ulang.statusCode).toBe(403);
    expect(ulang.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    const tanpa = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: { ...BADAN(sel({ mode: "RUPIAH", rupiah: 1200 })), kodeTotp: undefined },
    });
    expect(tanpa.statusCode).toBe(400);
    expect(t.palsu.simpan).toHaveLength(1);
  });

  it("alasan wajib (min 3 huruf)", async () => {
    const t = await siapkan();
    const r = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: { ...BADAN(sel(null)), alasan: " " },
    });
    expect(r.statusCode).toBe(400);
  });

  it("repo belum dikonfigurasi → 503", async () => {
    const t = await siapkan({ repo: null });
    const r = await t.app.inject({ method: "GET", url: "/api/admin/harga", headers: t.h });
    expect(r.statusCode).toBe(503);
  });
});

describe("validasi & simpan", () => {
  it("pratinjau: harga per level + kartu = detail + galat per isian, tanpa menyimpan", async () => {
    const t = await siapkan();
    const r = await t.app.inject({
      method: "POST",
      url: `${URL_PRODUK}/pratinjau`,
      headers: t.h,
      payload: {
        satuan: satuan(sel({ mode: "PERSEN", persen: "20" }, { mode: "RUPIAH", rupiah: 1300 })),
      },
    });
    expect(r.statusCode).toBe(200);
    const b = r.json<{
      bisaDisimpan: boolean;
      galat: { kode: string; level: string; satuanJualId: string }[];
      hasil: { sku: { satuan: { sel: Record<string, { hargaTerhitung: number }> }[] }[] };
    }>();
    expect(b.bisaDisimpan).toBe(false);
    expect(b.galat).toContainEqual(
      expect.objectContaining({ kode: "PAGAR_LEVEL_DILANGGAR", satuanJualId: SJ }),
    );
    expect(b.hasil.sku[0]?.satuan[0]?.sel["SATUAN"]?.hargaTerhitung).toBe(1200);
    expect(t.palsu.simpan).toHaveLength(0);
  });

  it("pagar dilanggar → 422 + galat, TOTP tidak terpakai", async () => {
    const t = await siapkan();
    const kode = t.totpBaru();
    const r = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: BADAN(
        sel({ mode: "RUPIAH", rupiah: 1100 }, { mode: "RUPIAH", rupiah: 1200 }),
        "",
        kode,
      ),
    });
    expect(r.statusCode).toBe(422);
    const b = r.json<{ kode: string; galat: { kode: string }[] }>();
    expect(b.kode).toBe("DITOLAK");
    expect(b.galat.map((g) => g.kode)).toContain("PAGAR_LEVEL_DILANGGAR");
    expect(t.palsu.simpan).toHaveLength(0);
  });

  it("di bawah modal → 422 MARGIN_NEGATIF; persen pecahan → HARGA_PECAHAN; format persen → FORMAT_PERSEN", async () => {
    const t = await siapkan();
    for (const [isi, kode] of [
      [{ mode: "RUPIAH", rupiah: 999 }, "MARGIN_NEGATIF"],
      [{ mode: "PERSEN", persen: "0,01" }, "HARGA_PECAHAN"],
      [{ mode: "PERSEN", persen: "abc" }, "FORMAT_PERSEN"],
    ] as const) {
      const r = await t.app.inject({
        method: "PUT",
        url: URL_PRODUK,
        headers: t.h,
        payload: BADAN(sel(isi), "", t.totpSekarang()),
      });
      expect(r.statusCode).toBe(422);
      expect(r.json<{ galat: { kode: string }[] }>().galat.map((g) => g.kode)).toContain(kode);
    }
    expect(t.palsu.simpan).toHaveLength(0);
  });

  it("isian rupiah pecahan / negatif / 0 ditolak skema (400), tidak pernah dibulatkan", async () => {
    const t = await siapkan();
    for (const rupiah of [1200.5, -1, 0]) {
      const r = await t.app.inject({
        method: "PUT",
        url: URL_PRODUK,
        headers: t.h,
        payload: BADAN(sel({ mode: "RUPIAH", rupiah })),
      });
      expect(r.statusCode).toBe(400);
    }
  });

  it("tanpa perubahan → 422 TIDAK_ADA_PERUBAHAN di pra-cek; kode TOTP tidak terpakai", async () => {
    const t = await siapkan();
    const kode = t.totpBaru();
    const sama = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: BADAN(sel(null), "", kode),
    });
    expect(sama.statusCode).toBe(422);
    expect(sama.json<{ kode: string }>().kode).toBe("TIDAK_ADA_PERUBAHAN");
    expect(t.palsu.simpan).toHaveLength(0);
    // Kode yang sama masih berlaku untuk simpan yang benar-benar mengubah.
    const pr = await t.app.inject({
      method: "POST",
      url: `${URL_PRODUK}/pratinjau`,
      headers: t.h,
      payload: { satuan: satuan(sel({ mode: "RUPIAH", rupiah: 1200 })) },
    });
    const ok = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: BADAN(
        sel({ mode: "RUPIAH", rupiah: 1200 }),
        pr.json<{ tandaKonfirmasi: string }>().tandaKonfirmasi,
        kode,
      ),
    });
    expect(ok.statusCode).toBe(200);
  });

  it("versi beda → 409 tanpa memakai TOTP", async () => {
    const t = await siapkan();
    const kode = t.totpBaru();
    const r = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: {
        ...BADAN(sel({ mode: "RUPIAH", rupiah: 1200 }), "", kode),
        versiSebelum: "f".repeat(32),
      },
    });
    expect(r.statusCode).toBe(409);
    expect(r.json<{ kode: string }>().kode).toBe("KONFLIK");
    expect(t.palsu.simpan).toHaveLength(0);
  });

  it("KONFLIK di dalam transaksi (race) → 409", async () => {
    const repo = repoHargaPalsu({
      galatSimpan: new GalatRepoAdmin("KONFLIK", "Harga sudah diubah admin lain."),
    }).repo;
    const t = await siapkan({ repo });
    const pr = await t.app.inject({
      method: "POST",
      url: `${URL_PRODUK}/pratinjau`,
      headers: t.h,
      payload: { satuan: satuan(sel({ mode: "RUPIAH", rupiah: 1200 })) },
    });
    const r = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: BADAN(
        sel({ mode: "RUPIAH", rupiah: 1200 }),
        pr.json<{ tandaKonfirmasi: string }>().tandaKonfirmasi,
        t.totpBaru(),
      ),
    });
    expect(r.statusCode).toBe(409);
  });

  it("perubahan tayang wajib dikonfirmasi: tanpa tanda → 422 PERLU_KONFIRMASI; dengan tanda → 200", async () => {
    const t = await siapkan();
    const tanpa = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: BADAN(sel({ mode: "RUPIAH", rupiah: 1200 }), "", t.totpBaru()),
    });
    expect(tanpa.statusCode).toBe(422);
    const b = tanpa.json<{
      kode: string;
      tandaKonfirmasi: string;
      perubahanTayang: { satuanJualId: string; ke: boolean }[];
    }>();
    expect(b.kode).toBe("PERLU_KONFIRMASI");
    expect(b.perubahanTayang).toEqual([expect.objectContaining({ satuanJualId: SJ, ke: true })]);
    expect(t.palsu.simpan).toHaveLength(0);

    const ok = await t.app.inject({
      method: "PUT",
      url: URL_PRODUK,
      headers: t.h,
      payload: BADAN(sel({ mode: "RUPIAH", rupiah: 1200 }), b.tandaKonfirmasi, t.totpSekarang()),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ versi: string }>().versi).toBe("1".repeat(32));
    const s = t.palsu.simpan[0];
    expect(s?.hasil.ok).toBe(true);
    if (s?.hasil.ok) {
      expect(s.hasil.tayang.get(SJ)).toEqual({ tayang: true, alasan: [] });
      expect(s.hasil.dikonfirmasi).toEqual([`T:${SJ}:1`]);
    }
  });

  it("daftar: filter tidak_tayang & lencana alasan (kode saja)", async () => {
    const t = await siapkan();
    const r = await t.app.inject({
      method: "GET",
      url: "/api/admin/harga?status=tidak_tayang",
      headers: t.h,
    });
    expect(r.statusCode).toBe(200);
    const b = r.json<{ total: number; produk: { status: string; alasan: string[] }[] }>();
    expect(b.total).toBe(1);
    expect(b.produk[0]).toMatchObject({ status: "TIDAK_TAYANG", alasan: ["SEL_KOSONG"] });
    const tayang = await t.app.inject({
      method: "GET",
      url: "/api/admin/harga?status=tayang",
      headers: t.h,
    });
    expect(tayang.json<{ total: number }>().total).toBe(0);
  });

  it("detail: isian kosong tampil null (tidak diisi otomatis)", async () => {
    const t = await siapkan();
    const r = await t.app.inject({ method: "GET", url: URL_PRODUK, headers: t.h });
    expect(r.statusCode).toBe(200);
    const b = r.json<{
      versi: string;
      hasil: { sku: { satuan: { isian: unknown; timpaanDiBawahModalGudang: unknown }[] }[] };
    }>();
    expect(b.versi).toBe(VERSI);
    expect(b.hasil.sku[0]?.satuan[0]?.isian).toEqual({
      SATUAN: null,
      MITRA_GROSIR: null,
      FRANCHISE: null,
    });
    // T-059: penanda timpaan < modal Gudang selalu ada (tanpa timpaan → false).
    expect(b.hasil.sku[0]?.satuan[0]?.timpaanDiBawahModalGudang).toBe(false);
  });
});
