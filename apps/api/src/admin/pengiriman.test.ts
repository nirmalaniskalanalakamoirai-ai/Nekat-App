// Tes rute panel "Picking & antar" (T-040) dengan repo palsu: izin terpisah (lihat / ubah status / kontak =
// pii.lihat), body ketat, 503 bila belum dikonfigurasi, galat repo → 404/409/422, CSV aman & tanpa kolom
// kontak bila tidak diminta. SEMUA DATA FIKTIF.
import {
  GalatRepoAdmin,
  type BarisUnduhAntar,
  type HasilSerahKode,
  type KonteksLog,
  type RepoAdminPengiriman,
} from "@nekat/db";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { IZIN_PERAN, KONFIG_UJI, RepoAuthPalsu, repoKatalogPalsu } from "./palsu.test-util.js";
import { csvAntar, csvPicking, KOLOM_CSV_KONTAK } from "./rute-pengiriman.js";

const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const HP = "+6281200000040";
const SANDI = "kata-sandi-uji-pengiriman-040";
const ORIGIN = "https://nekat.contoh";
const SLOT = "0190f1a2-0000-7000-8000-0000000004b1";
const PAKET = "0190f1a2-0000-7000-8000-0000000004c1";
const GUDANG = "0190f1a2-0000-7000-8000-0000000004d1";

IZIN_PERAN["kirim_lihat"] = ["pengiriman.lihat"];
IZIN_PERAN["kirim_semua"] = [
  "pengiriman.lihat",
  "pengiriman.ubah_status",
  "pii.lihat",
  "pengiriman.unduh_kontak",
];
// T-072: pii.lihat tanpa unduh massal (seperti peran cs) → unduh berkontak 403.
IZIN_PERAN["kirim_cs"] = ["pengiriman.lihat", "pii.lihat"];
IZIN_PERAN["kirim_status"] = ["pengiriman.lihat", "pengiriman.ubah_status"];
IZIN_PERAN["kirim_serah"] = ["pengiriman.lihat", "pengiriman.serah_kode"];

const BARIS: BarisUnduhAntar = {
  unitKe: 1,
  armadaKode: "MOTOR",
  urutan: 1,
  kodePaket: "AB23CD-1",
  caraKirim: "ANTAR_RUMAH",
  dropPoint: null,
  status: "DIKEMAS",
  beratGram: 1000,
  jumlahUnit: 1,
  bayarTunaiRp: null,
  verifikasiTitik: "PERLU",
  penerima: '=HYPERLINK("x")',
  hp: "+6281234567890",
  alamat: "Jl. Contoh, No. 1",
  patokan: null,
  catatanKurir: null,
};

function repoPalsu(
  galat?: GalatRepoAdmin,
  serah: HasilSerahKode = { hasil: "DITERIMA", status: "DITERIMA", grupSelesai: false },
): RepoAdminPengiriman & { panggilan: string[] } {
  const panggilan: string[] = [];
  return {
    panggilan,
    paketMilikSlot: () => Promise.resolve(true),
    gudangAda: () => Promise.resolve(true),
    // T-080a: satu gudang terlihat → unduhan tanpa gudangId memakai gudang itu.
    gudangSlot: () => Promise.resolve([{ id: GUDANG, kode: "g-uji", nama: "Gudang Uji" }]),
    kontakPaket: (slotId, paketId, log) => {
      panggilan.push(`kontak:${slotId}:${paketId}:${log.izinKode}`);
      return galat
        ? Promise.reject(galat)
        : Promise.resolve({
            nama: "Budi",
            hp: "+6281200000001",
            caraKirim: "ANTAR_RUMAH",
            alamat: "Jl. Fiktif 1",
            patokan: null,
            catatanKurir: null,
          });
    },
    daftarSlot: () => Promise.resolve({ isi: [], total: 0 }),
    detailSlot: () => Promise.resolve(null),
    unduhPicking: (_s, _g, log: KonteksLog) => {
      panggilan.push(`picking:${log.izinKode}`);
      return Promise.resolve([
        {
          gudangId: GUDANG,
          kodeGudang: "g-uji",
          skuId: "s",
          kodeSku: "GA-1",
          nama: "Gula Pasir",
          satuanDasar: "pcs",
          qty: 3,
          rincian: [{ kode: "AB23CD-1", qty: 3, caraKirim: "DROP_POINT", dropPoint: "DP Uji" }],
        },
      ]);
    },
    unduhDaftarAntar: (_s, _g, o, log) => {
      panggilan.push(`antar:${String(o.kontak)}:${o.format}:${log.izinKode}`);
      return Promise.resolve({
        versi: 2,
        baris: [o.kontak ? BARIS : { ...BARIS, penerima: null, hp: null, alamat: null }],
      });
    },
    ubahStatusPaket: (m) => {
      panggilan.push(
        `status:${m.slotId}:${m.paketId}:${m.ke}:${m.versiSebelum}:${m.log.alasan}` +
          (m.totpLolos ? ":totp" : ""),
      );
      return galat
        ? Promise.reject(galat)
        : Promise.resolve({ status: "DIKIRIM", grupSelesai: false });
    },
    ubahVerifikasiTitik: (m) => {
      panggilan.push(
        `titik:${m.slotId}:${m.paketId}:${String(m.terverifikasi)}:${m.versiSebelum}:${m.log.izinKode}`,
      );
      return galat
        ? Promise.reject(galat)
        : Promise.resolve({
            versi: "124",
            titikDiverifikasiPada: m.terverifikasi ? "2026-12-27T07:00:00.000Z" : null,
          });
    },
    serahDenganKode: (m) => {
      panggilan.push(
        `serah:${m.slotId}:${m.paketId}:${m.kode}:${m.versiSebelum}:${m.log.izinKode}:${m.log.alasan}`,
      );
      return galat ? Promise.reject(galat) : Promise.resolve(serah);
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

async function siapkan(o: {
  peran: string;
  repo?: RepoAdminPengiriman | null;
  kodeAmbilAktif?: boolean;
  batasSerahKodePerMenit?: number;
}) {
  let jam = new Date("2026-12-14T03:00:00Z");
  const auth = new RepoAuthPalsu();
  const rahasia = buatRahasiaTotp();
  const { id } = await buatAdminBaru(
    auth,
    KONFIG_UJI,
    {
      nama: "Admin Kirim",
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
      pengiriman: repo,
      sumberInventori: "local",
      originDiizinkan: KONFIG_UJI.originDiizinkan,
      batasMasukPerMenit: 100,
      kodeAmbilAktif: o.kodeAmbilAktif ?? true,
      ...(o.batasSerahKodePerMenit !== undefined
        ? { batasSerahKodePerMenit: o.batasSerahKodePerMenit }
        : {}),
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
  return { app, h, repo, totp };
}

const status = { ke: "DIKIRIM", versiSebelum: "123", alasan: "kurir berangkat" };
const urlStatus = `/api/admin/pengiriman/slot/${SLOT}/paket/${PAKET}/status`;

describe("panel picking & antar T-040: izin & body", () => {
  it("pengiriman.lihat saja → baca & unduh tanpa kontak boleh; kontak & ubah status 403", async () => {
    const l = await siapkan({ peran: "kirim_lihat" });
    const daftar = await l.app.inject({
      method: "GET",
      url: "/api/admin/pengiriman/slot",
      headers: l.h,
    });
    expect(daftar.statusCode).toBe(200);
    expect(daftar.headers["cache-control"]).toBe("no-store");
    const csv = await l.app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${SLOT}/antar/unduh`,
      headers: l.h,
      payload: { format: "csv" },
    });
    expect(csv.statusCode).toBe(200);
    expect(csv.headers["content-type"]).toContain("text/csv");
    expect(csv.body).not.toContain("hp");
    expect(csv.body).not.toContain("+62");
    const kontak = await l.app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${SLOT}/antar/unduh`,
      headers: l.h,
      payload: { format: "csv", kontak: true },
    });
    expect(kontak.statusCode).toBe(403);
    expect(kontak.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    const ubah = await l.app.inject({
      method: "POST",
      url: urlStatus,
      headers: l.h,
      payload: status,
    });
    expect(ubah.statusCode).toBe(403);
    expect((l.repo as ReturnType<typeof repoPalsu>).panggilan).toEqual([
      "antar:false:csv:pengiriman.lihat",
    ]);
  });

  it("tanpa izin pengiriman → 403 di semua rute; tanpa CSRF → 403", async () => {
    IZIN_PERAN["kirim_tidak"] = ["grup.lihat"];
    const l = await siapkan({ peran: "kirim_tidak" });
    for (const [method, url, payload] of [
      ["GET", "/api/admin/pengiriman/slot", undefined],
      ["GET", `/api/admin/pengiriman/slot/${SLOT}`, undefined],
      ["POST", `/api/admin/pengiriman/slot/${SLOT}/picking/unduh`, { format: "csv" }],
      ["POST", `/api/admin/pengiriman/slot/${SLOT}/antar/unduh`, { format: "cetak" }],
      ["POST", urlStatus, status],
    ] as const) {
      const r = await l.app.inject({ method, url, headers: l.h, ...(payload ? { payload } : {}) });
      expect(r.statusCode, url).toBe(403);
    }
    const s = await siapkan({ peran: "kirim_semua" });
    const tanpaCsrf = await s.app.inject({
      method: "POST",
      url: urlStatus,
      headers: { cookie: s.h.cookie, origin: ORIGIN },
      payload: status,
    });
    expect(tanpaCsrf.statusCode).toBe(403);
    expect((s.repo as ReturnType<typeof repoPalsu>).panggilan).toEqual([]);
  });

  it("ubah status: body ketat (status dikenal, alasan wajib, tanpa field lain), id UUID", async () => {
    const l = await siapkan({ peran: "kirim_status" });
    for (const payload of [
      { ...status, ke: "DIKEMBALIKAN" },
      { ...status, alasan: " " },
      { ...status, alasan: "ok\u0000x" },
      { ...status, versiSebelum: "abc" },
      { ...status, grupId: "x" },
      { ke: "DIKIRIM", versiSebelum: "1" },
    ]) {
      const r = await l.app.inject({ method: "POST", url: urlStatus, headers: l.h, payload });
      expect(r.statusCode, JSON.stringify(payload)).toBe(400);
    }
    const bukanUuid = await l.app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${SLOT}/paket/1/status`,
      headers: l.h,
      payload: status,
    });
    expect(bukanUuid.statusCode).toBe(400);
    const ok = await l.app.inject({
      method: "POST",
      url: urlStatus,
      headers: l.h,
      payload: status,
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ status: "DIKIRIM", grupSelesai: false });
    expect((l.repo as ReturnType<typeof repoPalsu>).panggilan).toEqual([
      `status:${SLOT}:${PAKET}:DIKIRIM:123:kurir berangkat`,
    ]);
  });

  it("AL-02 verifikasi titik: izin ubah status, body ketat, repo dipanggil dengan izin tercatat", async () => {
    const url = `/api/admin/pengiriman/slot/${SLOT}/paket/${PAKET}/verifikasi-titik`;
    const lihat = await siapkan({ peran: "kirim_lihat" });
    expect(
      (
        await lihat.app.inject({
          method: "POST",
          url,
          headers: lihat.h,
          payload: { terverifikasi: true, versiSebelum: "123" },
        })
      ).statusCode,
    ).toBe(403);
    const rp = repoPalsu();
    const l = await siapkan({ peran: "kirim_status", repo: rp });
    for (const payload of [
      { terverifikasi: "ya", versiSebelum: "123" },
      { terverifikasi: true },
      { terverifikasi: true, versiSebelum: "123", adminId: "x" },
    ]) {
      const r = await l.app.inject({ method: "POST", url, headers: l.h, payload });
      expect(r.statusCode, JSON.stringify(payload)).toBe(400);
    }
    const ok = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { terverifikasi: true, versiSebelum: "123" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ versi: "124", titikDiverifikasiPada: "2026-12-27T07:00:00.000Z" });
    expect(rp.panggilan).toContain(`titik:${SLOT}:${PAKET}:true:123:pengiriman.ubah_status`);
  });

  it("galat repo → 404 / 409 / 422; repo kosong → 503", async () => {
    for (const [kode, http] of [
      ["TIDAK_ADA", 404],
      ["KONFLIK", 409],
      ["DITOLAK", 422],
    ] as const) {
      const l = await siapkan({
        peran: "kirim_status",
        repo: repoPalsu(new GalatRepoAdmin(kode, "uji")),
      });
      const r = await l.app.inject({
        method: "POST",
        url: urlStatus,
        headers: l.h,
        payload: status,
      });
      expect(r.statusCode).toBe(http);
    }
    const kosong = await siapkan({ peran: "kirim_lihat", repo: null });
    const r = await kosong.app.inject({
      method: "GET",
      url: "/api/admin/pengiriman/slot",
      headers: kosong.h,
    });
    expect(r.statusCode).toBe(503);
  });

  it("T-072: pii.lihat tanpa pengiriman.unduh_kontak (cs) → unduh/cetak berkontak 403 tanpa memanggil repo", async () => {
    const l = await siapkan({ peran: "kirim_cs" });
    for (const format of ["csv", "cetak"]) {
      const r = await l.app.inject({
        method: "POST",
        url: `/api/admin/pengiriman/slot/${SLOT}/antar/unduh`,
        headers: l.h,
        payload: { format, kontak: true, kodeTotp: "123456" },
      });
      expect(r.statusCode).toBe(403);
      expect(r.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    }
    expect(
      (l.repo as ReturnType<typeof repoPalsu>).panggilan.filter((x) => x.startsWith("antar")),
    ).toEqual([]);
  });

  it("dengan pii.lihat + pengiriman.unduh_kontak: kontak tercatat dengan izin unduh_kontak; data cetak JSON", async () => {
    const l = await siapkan({ peran: "kirim_semua" });
    const r = await l.app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${SLOT}/antar/unduh`,
      headers: l.h,
      payload: { format: "cetak", kontak: true, kodeTotp: l.totp() },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json<{ versi: number; kontak: boolean }>()).toMatchObject({ versi: 2, kontak: true });
    const p = await l.app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${SLOT}/picking/unduh`,
      headers: l.h,
      payload: { format: "csv" },
    });
    expect(p.body.split("\r\n")[1]).toBe("GA-1,Gula Pasir,pcs,3,AB23CD-1,3,DROP_POINT,DP Uji");
    expect((l.repo as ReturnType<typeof repoPalsu>).panggilan).toEqual([
      "antar:true:cetak:pengiriman.unduh_kontak",
      "picking:pengiriman.lihat",
    ]);
  });
});

describe("CSV picking & antar", () => {
  it("kolom kontak hanya bila diminta; sel formula dinetralkan", () => {
    const tanpa = csvAntar([{ ...BARIS, penerima: null, hp: null, alamat: null }], false);
    expect(tanpa.split("\r\n")[0]).not.toContain(KOLOM_CSV_KONTAK[0]);
    const dengan = csvAntar([BARIS], true);
    expect(dengan.split("\r\n")[0]).toContain("penerima,hp,alamat");
    expect(dengan).toContain(`"'=HYPERLINK(""x"")"`);
    expect(dengan).toContain(`"Jl. Contoh, No. 1"`);
    // AL-02: kolom verifikasi titik untuk kurir.
    expect(tanpa.split("\r\n")[0]).toMatch(/,bayar_tunai_rp,verifikasi_titik$/);
    expect(tanpa.split("\r\n")[1]).toMatch(/,PERLU$/);
    expect(csvPicking([]).split("\r\n")[0]).toBe(
      "kode_sku,nama_barang,satuan_dasar,qty_total,kode_paket,qty_paket,cara_kirim,drop_point",
    );
  });
});

describe("TOTP ulang T-040: unduhan berkontak & tidak diambil (F-28)", () => {
  const urlAntar = `/api/admin/pengiriman/slot/${SLOT}/antar/unduh`;
  const panggilanDari = (repo: RepoAdminPengiriman | null) =>
    (repo as ReturnType<typeof repoPalsu>).panggilan;

  it("unduh berkontak tanpa kode → 403 TOTP_WAJIB; kode salah → 403; kode dipakai ulang → 403", async () => {
    const l = await siapkan({ peran: "kirim_semua" });
    const tanpa = await l.app.inject({
      method: "POST",
      url: urlAntar,
      headers: l.h,
      payload: { format: "csv", kontak: true },
    });
    expect(tanpa.statusCode).toBe(403);
    expect(tanpa.json<{ kode: string }>().kode).toBe("TOTP_WAJIB");
    const salah = await l.app.inject({
      method: "POST",
      url: urlAntar,
      headers: l.h,
      payload: { format: "csv", kontak: true, kodeTotp: "000000" },
    });
    expect(salah.statusCode).toBe(403);
    expect(salah.json<{ kode: string }>().kode).toBe("TOTP_TIDAK_VALID");
    expect(panggilanDari(l.repo)).toEqual([]);
    const kode = l.totp();
    const ok = await l.app.inject({
      method: "POST",
      url: urlAntar,
      headers: l.h,
      payload: { format: "csv", kontak: true, kodeTotp: kode },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers["content-disposition"]).toContain("-kontak-");
    const ulang = await l.app.inject({
      method: "POST",
      url: urlAntar,
      headers: l.h,
      payload: { format: "csv", kontak: true, kodeTotp: kode },
    });
    expect(ulang.statusCode).toBe(403);
    expect(panggilanDari(l.repo)).toEqual(["antar:true:csv:pengiriman.unduh_kontak"]);
  });

  it("unduh tanpa kontak tidak butuh TOTP; kodeTotp berformat salah → 400", async () => {
    const l = await siapkan({ peran: "kirim_semua" });
    const r = await l.app.inject({
      method: "POST",
      url: urlAntar,
      headers: l.h,
      payload: { format: "csv" },
    });
    expect(r.statusCode).toBe(200);
    const f = await l.app.inject({
      method: "POST",
      url: urlAntar,
      headers: l.h,
      payload: { format: "csv", kontak: true, kodeTotp: "12ab56" },
    });
    expect(f.statusCode).toBe(400);
  });

  it("TIDAK_DIAMBIL butuh TOTP; dengan kode → repo dipanggil dengan totpLolos", async () => {
    const l = await siapkan({ peran: "kirim_status" });
    const body = { ke: "TIDAK_DIAMBIL", versiSebelum: "9", alasan: "tidak diambil 3 hari" };
    const tanpa = await l.app.inject({
      method: "POST",
      url: urlStatus,
      headers: l.h,
      payload: body,
    });
    expect(tanpa.statusCode).toBe(403);
    expect(tanpa.json<{ kode: string }>().kode).toBe("TOTP_WAJIB");
    const ok = await l.app.inject({
      method: "POST",
      url: urlStatus,
      headers: l.h,
      payload: { ...body, kodeTotp: l.totp() },
    });
    expect(ok.statusCode).toBe(200);
    expect(panggilanDari(l.repo)).toEqual([
      `status:${SLOT}:${PAKET}:TIDAK_DIAMBIL:9:tidak diambil 3 hari:totp`,
    ]);
  });

  it("TIDAK_DIAMBIL tanpa CSRF → 403 sebelum TOTP diperiksa", async () => {
    const l = await siapkan({ peran: "kirim_status" });
    const tanpaCsrf: Record<string, string> = { ...l.h };
    delete tanpaCsrf["x-csrf-token"];
    const r = await l.app.inject({
      method: "POST",
      url: urlStatus,
      headers: tanpaCsrf,
      payload: { ke: "TIDAK_DIAMBIL", versiSebelum: "9", alasan: "uji", kodeTotp: l.totp() },
    });
    expect(r.statusCode).toBe(403);
    expect(panggilanDari(l.repo)).toEqual([]);
  });
});

describe("serah drop point dengan kode ambil (T-062, PK-11)", () => {
  const urlSerah = `/api/admin/pengiriman/slot/${SLOT}/paket/${PAKET}/serah-kode`;
  const panggilanDari = (repo: RepoAdminPengiriman | null) =>
    (repo as ReturnType<typeof repoPalsu>).panggilan;

  it("izin pengiriman.serah_kode wajib; kode dinormalisasi; log tanpa kode", async () => {
    const tanpaIzin = await siapkan({ peran: "kirim_status" });
    const r = await tanpaIzin.app.inject({
      method: "POST",
      url: urlSerah,
      headers: tanpaIzin.h,
      payload: { kode: "AB3K9Z", versiSebelum: "1" },
    });
    expect(r.statusCode).toBe(403);
    expect(panggilanDari(tanpaIzin.repo)).toEqual([]);
    const l = await siapkan({ peran: "kirim_serah" });
    const ok = await l.app.inject({
      method: "POST",
      url: urlSerah,
      headers: l.h,
      payload: { kode: " ab3-k9z ", versiSebelum: "7" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ status: "DITERIMA", grupSelesai: false });
    expect(panggilanDari(l.repo)).toEqual([
      `serah:${SLOT}:${PAKET}:AB3K9Z:7:pengiriman.serah_kode:Serah di drop point dengan kode ambil`,
    ]);
  });

  it("bentuk kode salah / field lain → 400 tanpa memanggil repo", async () => {
    const l = await siapkan({ peran: "kirim_serah" });
    for (const payload of [
      { kode: "AB3K9", versiSebelum: "1" },
      { kode: "AB0K9Z", versiSebelum: "1" },
      { kode: "AB3K9Z", versiSebelum: "x" },
      { kode: "AB3K9Z", versiSebelum: "1", kodeTotp: "123456" },
      { versiSebelum: "1" },
    ]) {
      const r = await l.app.inject({ method: "POST", url: urlSerah, headers: l.h, payload });
      expect(r.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(panggilanDari(l.repo)).toEqual([]);
  });

  it("salah → 422 + sisa percobaan; terkunci → 423; galat repo DITOLAK → 422", async () => {
    const salah = await siapkan({
      peran: "kirim_serah",
      repo: repoPalsu(undefined, { hasil: "SALAH", sisaPercobaan: 3 }),
    });
    const r1 = await salah.app.inject({
      method: "POST",
      url: urlSerah,
      headers: salah.h,
      payload: { kode: "AB3K9Z", versiSebelum: "1" },
    });
    expect(r1.statusCode).toBe(422);
    expect(r1.json()).toMatchObject({ kode: "KODE_AMBIL_SALAH", sisaPercobaan: 3 });
    const sampai = new Date("2026-12-14T03:30:00Z");
    const kunci = await siapkan({
      peran: "kirim_serah",
      repo: repoPalsu(undefined, { hasil: "TERKUNCI", terkunciSampai: sampai }),
    });
    const r2 = await kunci.app.inject({
      method: "POST",
      url: urlSerah,
      headers: kunci.h,
      payload: { kode: "AB3K9Z", versiSebelum: "1" },
    });
    expect(r2.statusCode).toBe(423);
    expect(r2.json()).toMatchObject({
      kode: "KODE_AMBIL_TERKUNCI",
      terkunciSampai: sampai.toISOString(),
    });
    const blokir = await siapkan({
      peran: "kirim_serah",
      repo: repoPalsu(undefined, { hasil: "DIBLOKIR" }),
    });
    const rb = await blokir.app.inject({
      method: "POST",
      url: urlSerah,
      headers: blokir.h,
      payload: { kode: "AB3K9Z", versiSebelum: "1" },
    });
    expect(rb.statusCode).toBe(423);
    expect(rb.json<{ kode: string }>().kode).toBe("KODE_AMBIL_DIBLOKIR");
    const tolak = await siapkan({
      peran: "kirim_serah",
      repo: repoPalsu(new GalatRepoAdmin("DITOLAK", "sudah dipakai")),
    });
    const r3 = await tolak.app.inject({
      method: "POST",
      url: urlSerah,
      headers: tolak.h,
      payload: { kode: "AB3K9Z", versiSebelum: "1" },
    });
    expect(r3.statusCode).toBe(422);
  });

  it("KODE_AMBIL_KUNCI kosong → 503 (gagal tertutup), bolehSerahKode false", async () => {
    const l = await siapkan({ peran: "kirim_serah", kodeAmbilAktif: false });
    const r = await l.app.inject({
      method: "POST",
      url: urlSerah,
      headers: l.h,
      payload: { kode: "AB3K9Z", versiSebelum: "1" },
    });
    expect(r.statusCode).toBe(503);
    expect(r.json<{ kode: string }>().kode).toBe("KODE_AMBIL_NONAKTIF");
    expect(panggilanDari(l.repo)).toEqual([]);
  });

  it("batas laju per admin → 429 + Retry-After", async () => {
    const l = await siapkan({ peran: "kirim_serah", batasSerahKodePerMenit: 2 });
    const kirim = () =>
      l.app.inject({
        method: "POST",
        url: urlSerah,
        headers: l.h,
        payload: { kode: "AB3K9Z", versiSebelum: "1" },
      });
    expect((await kirim()).statusCode).toBe(200);
    expect((await kirim()).statusCode).toBe(200);
    const r = await kirim();
    expect(r.statusCode).toBe(429);
    expect(r.headers["retry-after"]).toBeDefined();
    expect(panggilanDari(l.repo)).toHaveLength(2);
  });

  it("serah tanpa kode: DITERIMA + kodeTotp → TOTP diverifikasi & totpLolos; tanpa kodeTotp → repo yang menilai", async () => {
    const l = await siapkan({ peran: "kirim_status" });
    const body = { ke: "DITERIMA", versiSebelum: "5", alasan: "HP pembeli mati, cek KTP" };
    const salah = await l.app.inject({
      method: "POST",
      url: urlStatus,
      headers: l.h,
      payload: { ...body, kodeTotp: "000000" },
    });
    expect(salah.statusCode).toBe(403);
    const ok = await l.app.inject({
      method: "POST",
      url: urlStatus,
      headers: l.h,
      payload: { ...body, kodeTotp: l.totp() },
    });
    expect(ok.statusCode).toBe(200);
    const biasa = await l.app.inject({
      method: "POST",
      url: urlStatus,
      headers: l.h,
      payload: body,
    });
    expect(biasa.statusCode).toBe(200);
    expect(panggilanDari(l.repo)).toEqual([
      `status:${SLOT}:${PAKET}:DITERIMA:5:HP pembeli mati, cek KTP:totp`,
      `status:${SLOT}:${PAKET}:DITERIMA:5:HP pembeli mati, cek KTP`,
    ]);
  });
});

describe("T-080a unduhan per gudang (TC-MG-069, repo palsu)", () => {
  const G2 = "0190f1a2-0000-7000-8000-0000000004d2";
  const duaGudang = (): RepoAdminPengiriman & { panggilan: string[] } => {
    const r = repoPalsu();
    return {
      ...r,
      gudangSlot: () =>
        Promise.resolve([
          { id: GUDANG, kode: "g-uji", nama: "Gudang Uji" },
          { id: G2, kode: "g-dua", nama: "Gudang Dua" },
        ]),
      unduhPicking: (s, g, log) => {
        r.panggilan.push(`picking-gudang:${String(g)}`);
        return r.unduhPicking(s, g, log);
      },
    };
  };

  it("slot 2 gudang tanpa gudangId → 422 GUDANG_WAJIB tanpa repo unduh; gudangId terlihat → nama berkas memuat kode; gudangId lain → 404 identik dengan slot tak ada", async () => {
    const repo = duaGudang();
    const l = await siapkan({ peran: "kirim_lihat", repo });
    const url = `/api/admin/pengiriman/slot/${SLOT}/picking/unduh`;
    const wajib = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { format: "csv" },
    });
    expect(wajib.statusCode).toBe(422);
    expect(wajib.json<{ kode: string }>().kode).toBe("GUDANG_WAJIB");
    const antar = await l.app.inject({
      method: "POST",
      url: `/api/admin/pengiriman/slot/${SLOT}/antar/unduh`,
      headers: l.h,
      payload: { format: "csv" },
    });
    expect(antar.statusCode).toBe(422);
    expect(repo.panggilan).toEqual([]);
    const ok = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { format: "csv", gudangId: G2 },
    });
    expect(ok.statusCode).toBe(200);
    expect(String(ok.headers["content-disposition"])).toContain("-g-dua-");
    expect(repo.panggilan).toContain(`picking-gudang:${G2}`);
    const lain = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { format: "csv", gudangId: PAKET },
    });
    const tidakAda = await siapkan({
      peran: "kirim_lihat",
      repo: { ...repoPalsu(), gudangSlot: () => Promise.resolve(null) },
    });
    const slotTakAda = await tidakAda.app.inject({
      method: "POST",
      url,
      headers: tidakAda.h,
      payload: { format: "csv" },
    });
    expect([lain.statusCode, slotTakAda.statusCode]).toEqual([404, 404]);
    expect(lain.body).toBe(slotTakAda.body);
  });
});
