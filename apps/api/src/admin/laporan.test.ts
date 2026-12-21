// Tes rute panel "Laporan harian" (T-041) dengan repo palsu: izin laporan.lihat, nominal = laporan.keuangan +
// TOTP ulang (sekali pakai, N-11), CSV tanpa/dengan nominal, rentang, body ketat, 503 bila belum dikonfigurasi,
// tidak ada Rupiah di respons tanpa TOTP. SEMUA DATA FIKTIF.
import type { KonteksLog, RepoAdminLaporan, RingkasLaporanAdmin } from "@nekat/db";
import { susunLaporanHarian, type MentahLaporanHarian } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { IZIN_PERAN, KONFIG_UJI, RepoAuthPalsu, repoKatalogPalsu } from "./palsu.test-util.js";
import { jumlahHariRentang, MAKS_HARI_UNDUH_LAPORAN } from "./rute-laporan.js";

const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const HP = "+6281200000041";
const SANDI = "kata-sandi-uji-laporan-041";
const ORIGIN = "https://nekat.contoh";

IZIN_PERAN["lap_lihat"] = ["laporan.lihat"];
IZIN_PERAN["lap_owner"] = ["laporan.lihat", "laporan.keuangan"];
IZIN_PERAN["lap_keuangan_saja"] = ["laporan.keuangan"];

const MENTAH: MentahLaporanHarian = {
  grupDibuka: 4,
  grupDitutup: [
    { status: "HARGA_TERKUNCI", alasan: null, jumlah: 3 },
    { status: "BATAL", alasan: "KURANG_AKUN_LUNAS", jumlah: 1 },
  ],
  pesertaGrupTercapai: 10,
  tagihanLunas: 9,
  pesananLunas: 10,
  pembeliUnik: 9,
  pesananSelesai: 4,
  repeat: { pembeli: 4, pembeliBerulang: 1 },
  uangTagihanLunas: {
    totalRp: 7_654_321n,
    saldoDipakaiRp: 1_111n,
    ongkirRp: 22_222n,
    subsidiOngkirRp: 3_333n,
    biayaAdminRp: 4_444n,
  },
  kreditSaldo: [{ jenis: "REFUND", jumlah: 1, totalRp: 55_555n }],
  tinjauanTerbuka: [],
  grupDitahanTerbuka: 0,
  outboxGagal: [],
  rekonsiliasi: { selesai: true, dicek: 3, beda: 0, galat: 0 },
  penerimaWa: 1,
};
const RP = ["7654321", "1111", "22222", "3333", "4444", "55555"];
const lap = (tanggal: string) => susunLaporanHarian(tanggal, MENTAH);
const ringkas = (tanggal: string): RingkasLaporanAdmin => ({
  tanggal,
  versi: 1,
  hitungan: lap(tanggal).hitungan,
  penerimaWa: 1,
  kirimUlangKe: 0,
  dibuatPada: new Date("2026-12-19T23:07:01Z"),
});

function repoPalsu(): RepoAdminLaporan & { panggilan: string[] } {
  const panggilan: string[] = [];
  const ada = new Set(["2026-12-18", "2026-12-19"]);
  return {
    panggilan,
    daftar: (h, n) => {
      panggilan.push(`daftar:${String(h)}:${String(n)}`);
      return Promise.resolve({ total: 2, isi: [ringkas("2026-12-19"), ringkas("2026-12-18")] });
    },
    detail: (t) => Promise.resolve(ada.has(t) ? ringkas(t) : null),
    nominal: (t, log: KonteksLog) => {
      panggilan.push(`nominal:${t}:${log.izinKode}`);
      return Promise.resolve(ada.has(t) ? lap(t).nominal : null);
    },
    unduh: (o, log) => {
      panggilan.push(`unduh:${o.dari}:${o.sampai}:${String(o.denganNominal)}:${log.izinKode}`);
      return Promise.resolve(
        ["2026-12-18", "2026-12-19"].map((t) => ({
          hitungan: lap(t).hitungan,
          nominal: o.denganNominal ? lap(t).nominal : null,
        })),
      );
    },
  };
}

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

async function siapkan(o: { peran: string; repo?: RepoAdminLaporan | null }) {
  let jam = new Date("2026-12-20T03:00:00Z");
  const auth = new RepoAuthPalsu();
  const rahasia = buatRahasiaTotp();
  const { id } = await buatAdminBaru(
    auth,
    KONFIG_UJI,
    {
      nama: "Owner Laporan",
      nomorHpE164: HP,
      peran: "owner",
      kataSandi: SANDI,
      rahasiaTotp: rahasia,
      kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
    },
    { sekarang: jam, scrypt: SCRYPT_UJI },
  );
  const repo = o.repo === undefined ? repoPalsu() : o.repo;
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
      laporan: repo,
      sumberInventori: "local",
      originDiizinkan: KONFIG_UJI.originDiizinkan,
      batasMasukPerMenit: 100,
    },
  });
  jam = new Date(jam.getTime() + 31_000);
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
  auth.aturPeran(id, [o.peran]);
  const h = {
    cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
    "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
    origin: ORIGIN,
  };
  /** Kode TOTP langkah berikutnya (jam dimajukan 31 dtk agar langkah belum terpakai). */
  const totp = () => {
    jam = new Date(jam.getTime() + 31_000);
    return kodeTotp(rahasia, langkahTotp(jam));
  };
  return { app, h, repo: repo as ReturnType<typeof repoPalsu>, totp };
}

const tanpaRupiah = (teks: string) => {
  for (const v of RP) expect(teks).not.toContain(v);
};

describe("panel laporan harian T-041: izin laporan.lihat", () => {
  it("laporan.lihat → riwayat & detail hitungan tanpa Rupiah, no-store; bolehNominal false", async () => {
    const l = await siapkan({ peran: "lap_lihat" });
    const d = await l.app.inject({ method: "GET", url: "/api/admin/laporan", headers: l.h });
    expect(d.statusCode).toBe(200);
    expect(d.headers["cache-control"]).toBe("no-store");
    const isi = d.json<{ total: number; laporan: { tanggal: string }[]; bolehNominal: boolean }>();
    expect(isi.total).toBe(2);
    expect(isi.laporan.map((x) => x.tanggal)).toEqual(["2026-12-19", "2026-12-18"]);
    expect(isi.bolehNominal).toBe(false);
    tanpaRupiah(d.body);
    const satu = await l.app.inject({
      method: "GET",
      url: "/api/admin/laporan/2026-12-19",
      headers: l.h,
    });
    expect(satu.statusCode).toBe(200);
    expect(
      satu.json<{ laporan: { hitungan: { wa: { pesanan: number } } } }>().laporan.hitungan.wa
        .pesanan,
    ).toBe(10);
    tanpaRupiah(satu.body);
    const tidakAda = await l.app.inject({
      method: "GET",
      url: "/api/admin/laporan/2026-12-01",
      headers: l.h,
    });
    expect(tidakAda.statusCode).toBe(404);
    for (const t of ["2026-02-30", "19-12-2026", "x"]) {
      const r = await l.app.inject({ method: "GET", url: `/api/admin/laporan/${t}`, headers: l.h });
      expect(r.statusCode, t).toBe(400);
    }
  });

  it("tanpa laporan.lihat → 403 di semua rute (laporan.keuangan saja tidak cukup); repo kosong → 503", async () => {
    IZIN_PERAN["lap_tidak"] = ["grup.lihat"];
    for (const peran of ["lap_tidak", "lap_keuangan_saja"]) {
      const l = await siapkan({ peran });
      for (const [method, url, payload] of [
        ["GET", "/api/admin/laporan", undefined],
        ["GET", "/api/admin/laporan/2026-12-19", undefined],
        ["POST", "/api/admin/laporan/2026-12-19/nominal", { kodeTotp: l.totp() }],
        ["POST", "/api/admin/laporan/unduh", { dari: "2026-12-18", sampai: "2026-12-19" }],
      ] as const) {
        const r = await l.app.inject({
          method,
          url,
          headers: l.h,
          ...(payload ? { payload } : {}),
        });
        expect(r.statusCode, `${peran} ${url}`).toBe(403);
      }
      expect(l.repo.panggilan).toEqual([]);
    }
    const k = await siapkan({ peran: "lap_lihat", repo: null });
    const r = await k.app.inject({ method: "GET", url: "/api/admin/laporan", headers: k.h });
    expect(r.statusCode).toBe(503);
  });
});

describe("nominal uang: laporan.keuangan + TOTP ulang (N-11)", () => {
  it("laporan.lihat tanpa laporan.keuangan → 403 TANPA_IZIN, TOTP tidak dipakai", async () => {
    const l = await siapkan({ peran: "lap_lihat" });
    const r = await l.app.inject({
      method: "POST",
      url: "/api/admin/laporan/2026-12-19/nominal",
      headers: l.h,
      payload: { kodeTotp: l.totp() },
    });
    expect(r.statusCode).toBe(403);
    expect(r.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    tanpaRupiah(r.body);
    expect(l.repo.panggilan).toEqual([]);
  });

  it("owner: tanpa kode → TOTP_WAJIB; kode salah → TOTP_TIDAK_VALID; kode benar → nominal + tercatat; kode sama dipakai ulang → ditolak", async () => {
    const l = await siapkan({ peran: "lap_owner" });
    const url = "/api/admin/laporan/2026-12-19/nominal";
    const tanpa = await l.app.inject({ method: "POST", url, headers: l.h, payload: {} });
    expect(tanpa.statusCode).toBe(403);
    expect(tanpa.json<{ kode: string }>().kode).toBe("TOTP_WAJIB");
    const salah = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { kodeTotp: "000000" },
    });
    expect(salah.statusCode).toBe(403);
    expect(salah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    tanpaRupiah(salah.body);
    const kode = l.totp();
    const ok = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { kodeTotp: kode },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(
      ok.json<{ nominal: { tagihanLunas: { totalRp: string } } }>().nominal.tagihanLunas.totalRp,
    ).toBe("7654321");
    const ulang = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { kodeTotp: kode },
    });
    expect(ulang.statusCode).toBe(403);
    expect(l.repo.panggilan).toEqual(["nominal:2026-12-19:laporan.keuangan"]);
  });

  it("tanggal tanpa laporan → 404 SEBELUM TOTP diverifikasi: kode yang sama masih bisa dipakai sesudahnya", async () => {
    const l = await siapkan({ peran: "lap_owner" });
    const kode = l.totp();
    const kosong = await l.app.inject({
      method: "POST",
      url: "/api/admin/laporan/2026-12-01/nominal",
      headers: l.h,
      payload: { kodeTotp: kode },
    });
    expect(kosong.statusCode).toBe(404);
    // Tanpa kode pun 404 (bukan TOTP_WAJIB): keberadaan dicek lebih dulu.
    const tanpaKode = await l.app.inject({
      method: "POST",
      url: "/api/admin/laporan/2026-12-01/nominal",
      headers: l.h,
      payload: {},
    });
    expect(tanpaKode.statusCode).toBe(404);
    // Langkah TOTP belum terpakai → kode yang sama diterima untuk tanggal yang ada.
    const ok = await l.app.inject({
      method: "POST",
      url: "/api/admin/laporan/2026-12-19/nominal",
      headers: l.h,
      payload: { kodeTotp: kode },
    });
    expect(ok.statusCode).toBe(200);
    expect(l.repo.panggilan).toEqual(["nominal:2026-12-19:laporan.keuangan"]);
  });

  it("body ketat & CSRF wajib untuk nominal", async () => {
    const l = await siapkan({ peran: "lap_owner" });
    const url = "/api/admin/laporan/2026-12-19/nominal";
    for (const payload of [{ kodeTotp: "12345" }, { kodeTotp: l.totp(), tanggal: "x" }]) {
      const r = await l.app.inject({ method: "POST", url, headers: l.h, payload });
      expect(r.statusCode, JSON.stringify(payload)).toBe(400);
    }
    const tanpaCsrf = await l.app.inject({
      method: "POST",
      url,
      headers: { cookie: l.h.cookie, origin: ORIGIN },
      payload: { kodeTotp: l.totp() },
    });
    expect(tanpaCsrf.statusCode).toBe(403);
    expect(l.repo.panggilan).toEqual([]);
  });
});

describe("unduh CSV", () => {
  const url = "/api/admin/laporan/unduh";

  it("tanpa nominal: CSV aman tanpa kolom/angka Rupiah, tercatat izin laporan.lihat", async () => {
    const l = await siapkan({ peran: "lap_lihat" });
    const r = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { dari: "2026-12-18", sampai: "2026-12-19" },
    });
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/csv");
    expect(r.headers["content-disposition"]).toContain("laporan-harian-2026-12-18-2026-12-19.csv");
    expect(r.body.split("\r\n")[0]).not.toMatch(/_rp/);
    tanpaRupiah(r.body);
    expect(r.body.split("\r\n").filter(Boolean)).toHaveLength(3);
    expect(l.repo.panggilan).toEqual(["unduh:2026-12-18:2026-12-19:false:laporan.lihat"]);
  });

  it("nominal: tanpa laporan.keuangan → 403; owner tanpa/salah TOTP → 403; TOTP benar → kolom Rupiah", async () => {
    const lihat = await siapkan({ peran: "lap_lihat" });
    const r0 = await lihat.app.inject({
      method: "POST",
      url,
      headers: lihat.h,
      payload: { dari: "2026-12-18", sampai: "2026-12-19", nominal: true, kodeTotp: lihat.totp() },
    });
    expect(r0.statusCode).toBe(403);
    tanpaRupiah(r0.body);

    const l = await siapkan({ peran: "lap_owner" });
    const tanpa = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { dari: "2026-12-18", sampai: "2026-12-19", nominal: true },
    });
    expect(tanpa.json<{ kode: string }>().kode).toBe("TOTP_WAJIB");
    const ok = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { dari: "2026-12-18", sampai: "2026-12-19", nominal: true, kodeTotp: l.totp() },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["content-disposition"]).toContain("-nominal.csv");
    expect(ok.body.split("\r\n")[0]).toContain("nilai_tagihan_lunas_rp");
    expect(ok.body).toContain("7654321");
    expect(l.repo.panggilan).toEqual(["unduh:2026-12-18:2026-12-19:true:laporan.keuangan"]);
  });

  it("rentang: akhir < awal / > 366 hari → 422; tanggal tidak sah / field asing → 400", async () => {
    const l = await siapkan({ peran: "lap_lihat" });
    for (const payload of [
      { dari: "2026-12-19", sampai: "2026-12-18" },
      { dari: "2025-01-01", sampai: "2026-01-02" },
    ]) {
      const r = await l.app.inject({ method: "POST", url, headers: l.h, payload });
      expect(r.statusCode, JSON.stringify(payload)).toBe(422);
    }
    for (const payload of [
      { dari: "2026-02-30", sampai: "2026-03-01" },
      { dari: "2026-12-18" },
      { dari: "2026-12-18", sampai: "2026-12-19", format: "xlsx" },
    ]) {
      const r = await l.app.inject({ method: "POST", url, headers: l.h, payload });
      expect(r.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(l.repo.panggilan).toEqual([]);
  });

  it("jumlahHariRentang inklusif, kabisat", () => {
    expect(jumlahHariRentang("2026-12-19", "2026-12-19")).toBe(1);
    expect(jumlahHariRentang("2028-02-28", "2028-03-01")).toBe(3);
    expect(jumlahHariRentang("2026-12-19", "2026-12-18")).toBeNull();
    expect(jumlahHariRentang("2028-01-01", "2028-12-31")).toBe(MAKS_HARI_UNDUH_LAPORAN);
    expect(jumlahHariRentang("2025-01-01", "2027-01-01")).toBe(MAKS_HARI_UNDUH_LAPORAN + 2);
  });
});
