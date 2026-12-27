// Tes rute panel admin "Grup & Pesanan" (T-039) dengan repo palsu: izin TERPISAH per tindakan,
// TOTP ulang per tindakan uang (salah berulang → akun terkunci + sesi dicabut), body ketat, 503 bila
// belum dikonfigurasi, galat repo → 404/409/422, CSV tanpa PII. SEMUA DATA FIKTIF.
import { GalatRepoAdmin, type KonteksLog, type RepoAdminGrup } from "@nekat/db";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { IZIN_PERAN, KONFIG_UJI, RepoAuthPalsu, repoKatalogPalsu } from "./palsu.test-util.js";
import { csvPesanan, type AksiGrupAdmin } from "./rute-grup.js";

const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const HP = "+6281200000039";
const SANDI = "kata-sandi-uji-grup-039";
const ORIGIN = "https://nekat.contoh";
const GRUP = "0190f1a2-0000-7000-8000-000000000039";
const SLOT = "0190f1a2-0000-7000-8000-0000000000b1";
const SLOT2 = "0190f1a2-0000-7000-8000-0000000000b2";

// Peran uji (palsu): izin per tindakan bisa dipisah.
IZIN_PERAN["grup_semua"] = [
  "grup.lihat",
  "grup.lepas_tahan",
  "grup.batalkan",
  "slot.batalkan",
  "tinjauan.tangani",
  "pesanan.lihat",
  "pesanan.ekspor",
];
IZIN_PERAN["grup_lihat"] = ["grup.lihat"];
IZIN_PERAN["grup_pii"] = ["grup.lihat", "pii.lihat"];

function repoPalsu(galat?: GalatRepoAdmin): RepoAdminGrup & { panggilan: string[] } {
  const panggilan: string[] = [];
  const tolak = <T>(v: T) => (galat ? Promise.reject(galat) : Promise.resolve(v));
  return {
    panggilan,
    pesertaMilikGrup: () => Promise.resolve(true),
    kontakPeserta: (grupId, pesertaId, log) => {
      panggilan.push(`kontak:${grupId}:${pesertaId}:${log.izinKode}:${log.alasan}`);
      return tolak({
        nama: "Budi",
        hp: "+6281200000001",
        caraKirim: "ANTAR_RUMAH",
        alamat: "Jl. Fiktif 1",
        patokan: null,
        catatanKurir: null,
      });
    },
    daftarZona: () => Promise.resolve([{ id: "z", nama: "Kel" }]),
    daftarGrup: () => Promise.resolve({ isi: [], total: 0 }),
    detailGrup: (_id, o) => {
      panggilan.push(`detail:${String(o.pii)}`);
      return Promise.resolve(null);
    },
    daftarSlot: () => Promise.resolve({ isi: [], total: 0 }),
    batalkanSlot: (m) => {
      panggilan.push(`slot:${m.slotTujuanId}:${m.log.alasan}`);
      return tolak({
        slotDibatalkan: true,
        dipindah: [],
        perluSlotLain: [],
        individu: { dibatalkan: 0, direfund: 0, danaKembaliRp: 0, danaDitahan: 0 },
      });
    },
    daftarTinjauan: (f) => {
      panggilan.push(`tinjauan:${f.status ?? ""}`);
      return Promise.resolve({ isi: [], total: 0 });
    },
    tutupTinjauanGrup: () => tolak(undefined),
    daftarPesanan: () => Promise.resolve({ isi: [], total: 0 }),
    eksporPesanan: (_f, log: KonteksLog) => {
      panggilan.push(`ekspor:${log.izinKode}`);
      return Promise.resolve([]);
    },
  };
}

function aksiPalsu(): AksiGrupAdmin & { panggilan: string[] } {
  const panggilan: string[] = [];
  return {
    panggilan,
    ajukanLepasTahan: (g, v, log) => {
      panggilan.push(`lepas:${g}:${v}:${log.izinKode}`);
      return Promise.resolve({ permintaanId: "p" });
    },
    batalkanGrup: (g, v, log) => {
      panggilan.push(`batal:${g}:${v}:${log.izinKode}`);
      return Promise.resolve({ refundRp: 1, danaDitahan: 0 });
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

async function siapkan(o: { peran?: string; repo?: RepoAdminGrup | null } = {}) {
  let jam = new Date("2026-12-13T03:00:00Z");
  const auth = new RepoAuthPalsu();
  const rahasia = buatRahasiaTotp();
  const { id } = await buatAdminBaru(
    auth,
    KONFIG_UJI,
    {
      nama: "Admin Grup",
      nomorHpE164: HP,
      peran: "owner",
      kataSandi: SANDI,
      rahasiaTotp: rahasia,
      kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
    },
    { sekarang: jam, scrypt: SCRYPT_UJI },
  );
  const repo = o.repo === undefined ? repoPalsu() : o.repo;
  const aksi = aksiPalsu();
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
      grup: repo,
      aksiGrup: aksi,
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
  auth.aturPeran(id, [o.peran ?? "grup_semua"]);
  const h = {
    cookie: `${COOKIE_SESI}=${cookieDari(r2.headers["set-cookie"], COOKIE_SESI)}`,
    "x-csrf-token": r2.json<{ csrfToken: string }>().csrfToken,
    origin: ORIGIN,
  };
  const totpBerikut = () => {
    jam = new Date(jam.getTime() + 31_000);
    return kodeTotp(rahasia, langkahTotp(jam));
  };
  return { app, h, repo, aksi, auth, totpBerikut };
}

const tindakan = (kode: string) => ({ versiSebelum: "123", alasan: "alasan uji", kodeTotp: kode });

describe("panel grup & pesanan T-039: izin, TOTP, body", () => {
  it("izin terpisah: grup.lihat saja → baca boleh, semua tindakan/pesanan 403", async () => {
    const l = await siapkan({ peran: "grup_lihat" });
    expect(
      (await l.app.inject({ method: "GET", url: "/api/admin/grup", headers: l.h })).statusCode,
    ).toBe(200);
    for (const [method, url, payload] of [
      ["POST", `/api/admin/grup/${GRUP}/lepas-tahan`, tindakan("123456")],
      ["POST", `/api/admin/grup/${GRUP}/batalkan`, tindakan("123456")],
      ["POST", `/api/admin/slot/${SLOT}/batalkan`, { ...tindakan("123456"), slotTujuanId: SLOT2 }],
      ["POST", `/api/admin/tinjauan/${GRUP}/tutup`, { alasan: "alasan uji" }],
      ["GET", "/api/admin/pesanan", undefined],
      ["POST", "/api/admin/pesanan/ekspor", {}],
    ] as const) {
      const r = await l.app.inject({ method, url, headers: l.h, ...(payload ? { payload } : {}) });
      expect(r.statusCode, url).toBe(403);
      expect(r.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    }
    expect(l.aksi.panggilan).toEqual([]);
    // Tanpa pii.lihat → detail tanpa data tersamar.
    await l.app.inject({ method: "GET", url: `/api/admin/grup/${GRUP}`, headers: l.h });
    expect((l.repo as ReturnType<typeof repoPalsu> | null)?.panggilan).toContain("detail:false");
  });

  it("TOTP ulang wajib; benar → aksi dipanggil dengan izin tindakan; salah 5× → terkunci, sesi dicabut", async () => {
    const l = await siapkan();
    const ok = await l.app.inject({
      method: "POST",
      url: `/api/admin/grup/${GRUP}/batalkan`,
      headers: l.h,
      payload: tindakan(l.totpBerikut()),
    });
    expect(ok.statusCode).toBe(200);
    expect(l.aksi.panggilan).toEqual([`batal:${GRUP}:123:grup.batalkan`]);
    const lepas = await l.app.inject({
      method: "POST",
      url: `/api/admin/grup/${GRUP}/lepas-tahan`,
      headers: l.h,
      payload: tindakan(l.totpBerikut()),
    });
    expect(lepas.statusCode).toBe(202);
    for (let i = 0; i < 5; i++) {
      const r = await l.app.inject({
        method: "POST",
        url: `/api/admin/grup/${GRUP}/batalkan`,
        headers: l.h,
        payload: tindakan("000000"),
      });
      expect([403, 401]).toContain(r.statusCode);
    }
    expect(l.aksi.panggilan).toHaveLength(2);
    // Akun terkunci karena tebakan TOTP → semua sesi dicabut (indikasi sesi dicuri).
    expect(
      (await l.app.inject({ method: "GET", url: "/api/admin/grup", headers: l.h })).statusCode,
    ).toBe(401);
    expect(l.auth.audit.some((a) => a.jenis === "LOGIN_ADMIN_DIKUNCI")).toBe(true);
  });

  it("body ketat: alasan wajib ≥3, kode TOTP 6 digit, field asing ditolak, UUID wajib", async () => {
    const l = await siapkan();
    for (const payload of [
      { ...tindakan("123456"), alasan: "x" },
      { ...tindakan("12345") },
      { ...tindakan("123456"), refundRp: 999 },
      { alasan: "alasan uji", kodeTotp: "123456" },
    ]) {
      const r = await l.app.inject({
        method: "POST",
        url: `/api/admin/grup/${GRUP}/batalkan`,
        headers: l.h,
        payload,
      });
      expect(r.statusCode).toBe(400);
    }
    expect(
      (
        await l.app.inject({
          method: "POST",
          url: "/api/admin/grup/bukan-uuid/batalkan",
          headers: l.h,
          payload: tindakan("123456"),
        })
      ).statusCode,
    ).toBe(400);
    expect(l.aksi.panggilan).toEqual([]);
  });

  it("galat repo diterjemahkan; repo kosong → 503; tinjauan bawaan TERBUKA; ekspor memakai izin ekspor", async () => {
    const konflik = await siapkan({ repo: repoPalsu(new GalatRepoAdmin("KONFLIK", "x")) });
    const r = await konflik.app.inject({
      method: "POST",
      url: `/api/admin/slot/${SLOT}/batalkan`,
      headers: konflik.h,
      payload: { ...tindakan(konflik.totpBerikut()), slotTujuanId: SLOT2 },
    });
    expect(r.statusCode).toBe(409);
    const kosong = await siapkan({ repo: null });
    expect(
      (await kosong.app.inject({ method: "GET", url: "/api/admin/grup", headers: kosong.h }))
        .statusCode,
    ).toBe(503);
    const l = await siapkan();
    await l.app.inject({ method: "GET", url: "/api/admin/tinjauan", headers: l.h });
    const e = await l.app.inject({
      method: "POST",
      url: "/api/admin/pesanan/ekspor",
      headers: l.h,
      payload: { status: "LUNAS" },
    });
    expect(e.statusCode).toBe(200);
    expect(e.body).toBe(
      "nomor_tagihan,kode_grup,status_tagihan,status_grup,zona,tanggal_slot,jam_slot,jumlah_peserta,total_rp,saldo_dipakai_rp,diterbitkan_pada,lunas_pada\r\n",
    );
    expect((l.repo as ReturnType<typeof repoPalsu> | null)?.panggilan).toEqual([
      "tinjauan:TERBUKA",
      "ekspor:pesanan.ekspor",
    ]);
  });

  it("csvPesanan: satu baris per tagihan, tanpa id akun / PII", () => {
    const csv = csvPesanan([
      {
        id: "i",
        nomor: "=INV-1",
        status: "LUNAS",
        gabungan: false,
        grup: { id: "g", kode: "ABCDEF", status: "HARGA_TERKUNCI" },
        zona: "Kel, Uji",
        slot: { tanggal: "2030-01-02", mulai: "09:00", selesai: "12:00" },
        jumlahPeserta: 1,
        totalRp: 1000,
        saldoDipakaiRp: 0,
        sisaBayarRp: 1000,
        diterbitkanPada: new Date("2030-01-01T00:00:00Z"),
        lunasPada: null,
        pembayaranTerakhir: null,
      },
    ]);
    expect(csv.split("\r\n")[1]).toBe(
      `"'=INV-1",ABCDEF,LUNAS,HARGA_TERKUNCI,"Kel, Uji",2030-01-02,09:00-12:00,1,1000,0,2030-01-01T00:00:00.000Z,`,
    );
  });
});

describe("T-072 AG-06 kontak penuh peserta (unit)", () => {
  const PESERTA = "0190f1a2-0000-7000-8000-0000000000e1";
  it("tanpa pii.lihat → 403; TOTP salah → 403 tanpa repo; benar → repo dipanggil dengan izin pii.lihat + alasan", async () => {
    const tanpa = await siapkan({ peran: "grup_lihat" });
    const url = `/api/admin/grup/${GRUP}/peserta/${PESERTA}/kontak`;
    const r0 = await tanpa.app.inject({
      method: "POST",
      url,
      headers: tanpa.h,
      payload: { alasan: "uji", kodeTotp: tanpa.totpBerikut() },
    });
    expect(r0.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    const l = await siapkan({ peran: "grup_pii" });
    const salah = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { alasan: "uji", kodeTotp: "000000" },
    });
    expect(salah.statusCode).toBe(403);
    const repo = l.repo as ReturnType<typeof repoPalsu>;
    expect(repo.panggilan.filter((x) => x.startsWith("kontak"))).toEqual([]);
    for (const payload of [
      { kodeTotp: "123456" },
      { alasan: "uji", kodeTotp: "1" },
      { alasan: "uji", kodeTotp: "123456", x: 1 },
    ]) {
      expect((await l.app.inject({ method: "POST", url, headers: l.h, payload })).statusCode).toBe(
        400,
      );
    }
    const ok = await l.app.inject({
      method: "POST",
      url,
      headers: l.h,
      payload: { alasan: "hubungi pembeli", kodeTotp: l.totpBerikut() },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json<{ kontak: { hp: string } }>().kontak.hp).toBe("+6281200000001");
    expect(repo.panggilan).toContain(`kontak:${GRUP}:${PESERTA}:pii.lihat:hubungi pembeli`);
    expect(
      (
        await l.app.inject({
          method: "POST",
          url: `/api/admin/grup/bukan-uuid/peserta/${PESERTA}/kontak`,
          headers: l.h,
          payload: { alasan: "uji", kodeTotp: l.totpBerikut() },
        })
      ).statusCode,
    ).toBe(400);
  });
});

describe("panel grup T-039 putaran 1", () => {
  it("alasan dengan karakter kontrol → 400 (bukan 500), aksi tidak dipanggil", async () => {
    const l = await siapkan();
    const r = await l.app.inject({
      method: "POST",
      url: `/api/admin/grup/${GRUP}/batalkan`,
      headers: l.h,
      payload: { versiSebelum: "1", alasan: "alasan\u0000uji", kodeTotp: l.totpBerikut() },
    });
    expect(r.statusCode).toBe(400);
    expect(l.aksi.panggilan).toEqual([]);
  });
});
