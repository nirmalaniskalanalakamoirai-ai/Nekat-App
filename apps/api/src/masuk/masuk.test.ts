// Tes unit login OTP pembeli (T-016) tanpa PostgreSQL: konfigurasi, kriptografi, layanan (retry kirim,
// batas IP), rute (validasi, header keamanan, Origin/JSON, XFF), hook autentikasi kompatibel T-021/T-029.
// SEMUA DATA FIKTIF.
import type { RepoMasukPembeli } from "@nekat/db";
import { KEBIJAKAN_OTP_BAWAAN, WaGalat, type WhatsAppGateway } from "@nekat/domain";
import Fastify from "fastify";
import { describe, expect, it, vi } from "vitest";
import { buatApp, serialisasiGalatAman } from "../app.js";
import { buatAutentikasiPembeli, COOKIE_SESI_PEMBELI, hookWajibMasuk } from "./autentikasi.js";
import { bacaKonfigMasuk, KonfigMasukTidakValidError, type KonfigMasuk } from "./konfig.js";
import { buatKodeOtp, hmacHp, kunciIp } from "./kripto.js";
import { LayananMasukPembeli, type LayananMasuk } from "./layanan.js";
import { bolehEndpointDev, buatPemeriksaTokenDev } from "./rute.js";

const K32 = (n: number) => Buffer.alloc(32, n).toString("base64");
const ENV = { HP_HMAC_KUNCI: K32(1), OTP_KODE_KUNCI: K32(2), SESI_PEMBELI_KUNCI: K32(3) };

const KONFIG_MASUK_UJI: KonfigMasuk = {
  kunciHp: new Map([[1, Buffer.alloc(32, 1)]]),
  kunciHpVersi: 1,
  kunciKode: Buffer.alloc(32, 2),
  kunciKodeVersi: 1,
  kunciSesi: Buffer.alloc(32, 3),
  kebijakan: KEBIJAKAN_OTP_BAWAAN,
  sesiHari: 30,
  sesiIdleHari: 14,
  originDiizinkan: ["https://nekat.contoh"],
};

describe("konfigurasi login pembeli", () => {
  it("tanpa rahasia → null (rute 503); lengkap → aktif dengan DEFAULT", () => {
    expect(bacaKonfigMasuk({})).toBeNull();
    const k = bacaKonfigMasuk(ENV);
    expect(k?.kebijakan).toEqual(KEBIJAKAN_OTP_BAWAAN);
    expect(k?.kunciHpVersi).toBe(1);
  });

  it("sebagian / kunci sama / angka di luar batas → gagal start, hanya nama variabel", () => {
    const salah = (env: Record<string, string>) => {
      try {
        bacaKonfigMasuk(env);
      } catch (e) {
        expect(e).toBeInstanceOf(KonfigMasukTidakValidError);
        return (e as KonfigMasukTidakValidError).variabel;
      }
      return [];
    };
    expect(salah({ HP_HMAC_KUNCI: K32(1) })).toEqual(["OTP_KODE_KUNCI", "SESI_PEMBELI_KUNCI"]);
    expect(salah({ ...ENV, SESI_PEMBELI_KUNCI: K32(1) })).toEqual(["SESI_PEMBELI_KUNCI"]);
    expect(salah({ ...ENV, OTP_MAKS_PERCOBAAN: "0" })).toEqual(["OTP_MAKS_PERCOBAAN"]);
    expect(salah({ ...ENV, HP_HMAC_KUNCI: "pendek" })).toEqual(["HP_HMAC_KUNCI"]);
  });

  it("versi kunci HMAC HP lama dikenali untuk pencarian akun", () => {
    const k = bacaKonfigMasuk({
      ...ENV,
      HP_HMAC_KUNCI_VERSI: "2",
      HP_HMAC_KUNCI_LAMA: `v1:${K32(9)}`,
    });
    expect([...(k?.kunciHp.keys() ?? [])].sort()).toEqual([1, 2]);
  });
});

describe("kriptografi", () => {
  it("kode OTP 6 digit, tersebar", () => {
    const kode = Array.from({ length: 300 }, buatKodeOtp);
    expect(kode.every((k) => /^\d{6}$/.test(k))).toBe(true);
    expect(new Set(kode).size).toBeGreaterThan(290);
  });

  it("HMAC nomor deterministik per kunci", () => {
    const a = hmacHp(Buffer.alloc(32, 1), "+6281200001111");
    expect(a.equals(hmacHp(Buffer.alloc(32, 1), "+6281200001111"))).toBe(true);
    expect(a.equals(hmacHp(Buffer.alloc(32, 2), "+6281200001111"))).toBe(false);
  });

  it("kunci IP: IPv6 per /64, IPv4-mapped = IPv4", () => {
    expect(kunciIp("203.0.113.7")).toBe("203.0.113.7");
    expect(kunciIp("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(kunciIp("2001:db8:aa:bb:1:2:3:4")).toBe("2001:db8:aa:bb::/64");
    expect(kunciIp("2001:db8:aa:bb::99")).toBe("2001:db8:aa:bb::/64");
    expect(kunciIp("2001:db8::1")).toBe("2001:db8:0:0::/64");
  });
});

function repoPalsu(anggaranUlang = true): RepoMasukPembeli & { batal: [string, boolean][] } {
  const batal: [string, boolean][] = [];
  let n = 0;
  return {
    batal,
    buatOtp: (d) => {
      n++;
      return Promise.resolve({
        ok: true,
        id: `otp-${String(n)}`,
        kedaluwarsaPada: new Date(d.sekarang.getTime() + 300_000),
      });
    },
    ambilAnggaranKirim: () => Promise.resolve(anggaranUlang),
    batalkanOtpGagalKirim: (id, _h, _t, _s, kembalikan) => {
      batal.push([id, kembalikan]);
      return Promise.resolve();
    },
    verifikasiOtp: () => Promise.resolve({ ok: false, alasan: "TIDAK_BERLAKU" }),
    pemakaianAnggaran: () => Promise.resolve({ jam: 0, hari: 0 }),
    cariSesi: () => Promise.resolve(null),
    sentuhSesi: () => Promise.resolve(),
    cabutSesi: () => Promise.resolve(),
    ringkasanAkun: () => Promise.resolve(null),
    catatAudit: () => Promise.resolve(),
  };
}

function gatewayGagal(urutan: (WaGalat | null)[]): WhatsAppGateway & { n: number } {
  const g = {
    mode: "meta" as const,
    n: 0,
    kirimTemplate: () => Promise.reject(new Error("tidak dipakai")),
    kirimOtp: () => {
      const e = urutan[g.n++] ?? null;
      return e ? Promise.reject(e) : Promise.resolve({ idPesanPenyedia: "wamid.X" });
    },
  };
  return g;
}

const g5xx = () => new WaGalat("SEMENTARA", { kodePenyedia: "HTTP_503", statusHttp: 503 });
const g429 = () => new WaGalat("BATAS", { kodePenyedia: "130429", statusHttp: 429 });

describe("layanan: kirim OTP sinkron (T-010 §3.3a)", () => {
  const tidur = () => Promise.resolve();
  const NOMOR = "+6281200001111";
  const IP = "203.0.113.1";

  it("5xx lalu sukses → 2 panggilan, OTP tetap", async () => {
    const gw = gatewayGagal([g5xx(), null]);
    const repo = repoPalsu();
    const l = new LayananMasukPembeli({ repo, gateway: gw, konfig: KONFIG_MASUK_UJI, tidur });
    expect((await l.mintaOtp(NOMOR, IP)).ok).toBe(true);
    expect(gw.n).toBe(2);
    expect(repo.batal).toEqual([]);
  });

  it("maks 2 percobaan; 5xx akhir → OTP batal TANPA mengembalikan jatah", async () => {
    const gw = gatewayGagal([g5xx(), g5xx(), null]);
    const repo = repoPalsu();
    const l = new LayananMasukPembeli({ repo, gateway: gw, konfig: KONFIG_MASUK_UJI, tidur });
    expect(await l.mintaOtp(NOMOR, IP)).toEqual({ ok: false, alasan: "TIDAK_TERKIRIM" });
    expect(gw.n).toBe(2);
    expect(repo.batal).toEqual([["otp-1", false]]);
  });

  it("429 dua kali → ditolak eksplisit → OTP batal + jatah dikembalikan", async () => {
    const gw = gatewayGagal([g429(), g429()]);
    const repo = repoPalsu();
    const l = new LayananMasukPembeli({ repo, gateway: gw, konfig: KONFIG_MASUK_UJI, tidur });
    expect((await l.mintaOtp(NOMOR, IP)).ok).toBe(false);
    expect(repo.batal).toEqual([["otp-1", true]]);
  });

  it("4xx (nomor bukan WA) → tidak dicoba ulang, jatah dikembalikan", async () => {
    const gw = gatewayGagal([new WaGalat("PENERIMA", { kodePenyedia: "131026", statusHttp: 400 })]);
    const repo = repoPalsu();
    const l = new LayananMasukPembeli({ repo, gateway: gw, konfig: KONFIG_MASUK_UJI, tidur });
    expect((await l.mintaOtp(NOMOR, IP)).ok).toBe(false);
    expect(gw.n).toBe(1);
    expect(repo.batal).toEqual([["otp-1", true]]);
  });

  it.each([
    ["TIMEOUT", new WaGalat("SEMENTARA", { kodePenyedia: "TIMEOUT" })],
    ["JARINGAN", new WaGalat("SEMENTARA", { kodePenyedia: "JARINGAN" })],
    ["TANPA_WAMID", new WaGalat("SEMENTARA", { kodePenyedia: "TANPA_WAMID", statusHttp: 200 })],
  ])(
    "%s (status tidak diketahui) → TIDAK dikirim ulang, OTP tetap berlaku, jatah tetap",
    async (_n, galat) => {
      const gw = gatewayGagal([galat, null]);
      const repo = repoPalsu();
      const lapor = vi.fn();
      const l = new LayananMasukPembeli({
        repo,
        gateway: gw,
        konfig: KONFIG_MASUK_UJI,
        tidur,
        lapor,
      });
      expect((await l.mintaOtp(NOMOR, IP)).ok).toBe(true);
      expect(gw.n).toBe(1);
      expect(repo.batal).toEqual([]);
      expect(lapor).toHaveBeenCalledWith(
        expect.objectContaining({ jenis: "OTP_STATUS_TIDAK_DIKETAHUI" }),
      );
    },
  );

  it("galat bukan WaGalat (bug adapter) → GAGAL_SERVER kritis, OTP dibatalkan, tidak dianggap terkirim", async () => {
    const gw = gatewayGagal([new Error("bug") as unknown as WaGalat, null]);
    const repo = repoPalsu();
    const lapor = vi.fn();
    const l = new LayananMasukPembeli({
      repo,
      gateway: gw,
      konfig: KONFIG_MASUK_UJI,
      tidur,
      lapor,
    });
    expect((await l.mintaOtp(NOMOR, IP)).ok).toBe(false);
    expect(gw.n).toBe(1);
    expect(repo.batal.length).toBe(1);
    expect(lapor).toHaveBeenCalledWith(
      expect.objectContaining({ jenis: "OTP_GAGAL_KIRIM", kelas: "TAK_TERDUGA", kritis: true }),
    );
  });

  it("tidak dikirim ulang bila sisa waktu < tunda + timeout, atau anggaran ulang habis", async () => {
    const gw = gatewayGagal([g5xx(), null]);
    const l = new LayananMasukPembeli({
      repo: repoPalsu(),
      gateway: gw,
      konfig: KONFIG_MASUK_UJI,
      tidur,
      batasKirimMs: 5_400,
      timeoutKirimMs: 5_000,
    });
    expect((await l.mintaOtp(NOMOR, IP)).ok).toBe(false);
    expect(gw.n).toBe(1);
    const gw2 = gatewayGagal([g5xx(), null]);
    const l2 = new LayananMasukPembeli({
      repo: repoPalsu(false),
      gateway: gw2,
      konfig: KONFIG_MASUK_UJI,
      tidur,
    });
    expect((await l2.mintaOtp(NOMOR, IP)).ok).toBe(false);
    expect(gw2.n).toBe(1);
  });

  it("OTENTIKASI → laporan kritis tanpa PII", async () => {
    const lapor = vi.fn();
    const gw = gatewayGagal([new WaGalat("OTENTIKASI", { kodePenyedia: "190", statusHttp: 401 })]);
    const l = new LayananMasukPembeli({
      repo: repoPalsu(),
      gateway: gw,
      konfig: KONFIG_MASUK_UJI,
      tidur,
      lapor,
    });
    await l.mintaOtp(NOMOR, IP);
    const terakhir = JSON.stringify(lapor.mock.calls.at(-1));
    expect(terakhir).toContain('"kritis":true');
    expect(terakhir).not.toContain("81200001111");
  });

  it("batas per IP: tidak bisa dilewati dengan memutar alamat di /64 yang sama", async () => {
    const konfig = {
      ...KONFIG_MASUK_UJI,
      kebijakan: { ...KEBIJAKAN_OTP_BAWAAN, maksKirimPerIpPerJam: 2 },
    };
    const l = new LayananMasukPembeli({
      repo: repoPalsu(),
      gateway: gatewayGagal([]),
      konfig,
      tidur,
    });
    expect((await l.mintaOtp("+6281200000001", "2001:db8:1:2::1")).ok).toBe(true);
    expect((await l.mintaOtp("+6281200000002", "2001:db8:1:2::2")).ok).toBe(true);
    const h = await l.mintaOtp("+6281200000003", "2001:db8:1:2:ffff::3");
    expect(h).toMatchObject({ ok: false, alasan: "BATAS" });
    expect((await l.mintaOtp("+6281200000004", "2001:db8:1:3::1")).ok).toBe(true);
  });
});

describe("layanan: captcha W-06 (T-072)", () => {
  const tidur = () => Promise.resolve();
  const NOMOR = "+6281200002222";
  const IP = "203.0.113.2";
  const konfig: KonfigMasuk = {
    ...KONFIG_MASUK_UJI,
    kebijakan: { ...KEBIJAKAN_OTP_BAWAAN, anggaranPerJam: 100, anggaranPerHari: 1_000 },
    captchaAmbangPersen: 70,
  };
  function repoPakai(jam: number, hari: number) {
    const r = repoPalsu();
    let buat = 0;
    return {
      ...r,
      pemakaianAnggaran: () => Promise.resolve({ jam, hari }),
      buatOtp: (d: Parameters<RepoMasukPembeli["buatOtp"]>[0]) => {
        buat++;
        return r.buatOtp(d);
      },
      get jumlahBuat() {
        return buat;
      },
    };
  }

  it("tanpa penyedia captcha → tidak pernah diminta walau anggaran hampir habis (gagal terbuka)", async () => {
    const repo = repoPakai(99, 999);
    const l = new LayananMasukPembeli({ repo, gateway: gatewayGagal([]), konfig, tidur });
    expect((await l.mintaOtp(NOMOR, IP)).ok).toBe(true);
  });

  it("penyedia ada + anggaran ≥ ambang → token wajib; token salah/galat → CAPTCHA tanpa OTP dibuat", async () => {
    const periksa = vi.fn((token: string, ipHmac: Buffer) => {
      expect(ipHmac.length).toBe(32);
      if (token === "galat") return Promise.reject(new Error("penyedia mati"));
      return Promise.resolve(token === "lolos");
    });
    const lapor = vi.fn();
    const repo = repoPakai(70, 10);
    const l = new LayananMasukPembeli({
      repo,
      gateway: gatewayGagal([]),
      konfig,
      tidur,
      lapor,
      captcha: { periksa },
    });
    expect(await l.mintaOtp(NOMOR, IP)).toEqual({ ok: false, alasan: "CAPTCHA" });
    expect(await l.mintaOtp(NOMOR, IP, "salah")).toEqual({ ok: false, alasan: "CAPTCHA" });
    expect(await l.mintaOtp(NOMOR, IP, "galat")).toEqual({ ok: false, alasan: "CAPTCHA" });
    expect(repo.jumlahBuat).toBe(0);
    expect((await l.mintaOtp(NOMOR, IP, "lolos")).ok).toBe(true);
    expect(repo.jumlahBuat).toBe(1);
    expect(lapor).toHaveBeenCalledWith({ jenis: "OTP_CAPTCHA_DIMINTA", lolos: true });
    // Tanpa token: penyedia tidak dipanggil.
    expect(periksa).toHaveBeenCalledTimes(3);
  });

  it("anggaran di bawah ambang → captcha tidak diminta", async () => {
    const periksa = vi.fn(() => Promise.resolve(false));
    const l = new LayananMasukPembeli({
      repo: repoPakai(69, 699),
      gateway: gatewayGagal([]),
      konfig,
      tidur,
      captcha: { periksa },
    });
    expect((await l.mintaOtp(NOMOR, IP)).ok).toBe(true);
    expect(periksa).not.toHaveBeenCalled();
  });

  it("verifikasi TUNGGU dari repo (jeda bertahap) → BATAS + tungguDetik", async () => {
    const repo = {
      ...repoPalsu(),
      verifikasiOtp: () =>
        Promise.resolve({ ok: false as const, alasan: "TUNGGU" as const, tungguDetik: 45 }),
    };
    const l = new LayananMasukPembeli({ repo, gateway: gatewayGagal([]), konfig, tidur });
    const h = await l.verifikasi({
      nomorE164: NOMOR,
      kode: "123456",
      waOptin: false,
      ip: IP,
      tokenLama: null,
    });
    expect(h).toEqual({ ok: false, alasan: "BATAS", tungguDetik: 45 });
  });
});

describe("syarat endpoint dev (NODE_ENV × WA_MODE)", () => {
  it.each([
    ["development", "log", true],
    ["test", "log", true],
    ["staging", "log", false],
    ["production", "log", false],
    ["development", "sandbox", false],
    ["test", "sandbox", false],
    ["staging", "sandbox", false],
    ["production", "meta", false],
    ["development", "meta", false],
  ])("%s + %s → %s", (env, mode, hasil) => {
    expect(bolehEndpointDev(env, mode)).toBe(hasil);
  });
});

describe("serializer galat log", () => {
  it("hanya nama/kode/lokasi; message, params, dan cause.message tidak ikut", () => {
    const sebab = Object.assign(new Error("duplicate key +6281200001111"), { code: "23505" });
    const e = Object.assign(new Error("Failed query: select $1\nparams: +6281200001111"), {
      name: "DrizzleQueryError",
      cause: sebab,
      params: ["+6281200001111"],
      query: "select $1",
    });
    const s = serialisasiGalatAman(e);
    expect(s).toMatchObject({
      type: "DrizzleQueryError",
      causeCode: "23505",
      message: "[disensor]",
    });
    expect(JSON.stringify(s)).not.toContain("81200001111");
    expect(JSON.stringify(s)).not.toContain("select");
  });
});

function layananPalsu(o: Partial<LayananMasuk> = {}): LayananMasuk & { panggilOtp: string[] } {
  const panggilOtp: string[] = [];
  return {
    panggilOtp,
    sesiHari: 30,
    mintaOtp: (nomor) => {
      panggilOtp.push(nomor);
      return Promise.resolve({ ok: true, kedaluwarsaDetik: 300, kirimUlangDetik: 60 });
    },
    verifikasi: () => Promise.resolve({ ok: false, alasan: "TIDAK_BERLAKU" }),
    sesi: (t) =>
      Promise.resolve(
        t.startsWith("sesi-sah-")
          ? {
              akunId: "0193b9a0-0000-7000-8000-000000000001",
              kedaluwarsaPada: new Date(Date.now() + 1e9),
              statusAkun: "AKTIF" as const,
            }
          : null,
      ),
    csrf: (t) => `csrf-${t}`,
    keluar: () => Promise.resolve(),
    saya: (id) =>
      Promise.resolve({
        id,
        nomorHpE164: "+6281200001111",
        namaPanggilan: "Rahasia",
        jenisPelanggan: "PERORANGAN",
        status: "AKTIF",
      }),
    ...o,
  };
}

const TOKEN = "sesi-sah-" + "x".repeat(16); // token sesi palsu untuk tes (bukan rahasia)
const JSON_H = { "content-type": "application/json" };

describe("rute masuk", () => {
  it("tanpa konfigurasi → 503", async () => {
    const app = buatApp({ logger: false });
    const r = await app.inject({
      method: "POST",
      url: "/api/masuk/otp",
      headers: JSON_H,
      payload: { nomorHp: "0812" },
    });
    expect(r.statusCode).toBe(503);
  });

  it("kirim OTP: normalisasi +62, header keamanan, nomor salah → pesan umum", async () => {
    const l = layananPalsu();
    const app = buatApp({ logger: false, masuk: { layanan: l, originDiizinkan: [] } });
    const ok = await app.inject({
      method: "POST",
      url: "/api/masuk/otp",
      headers: JSON_H,
      payload: { nomorHp: "0812-0000-1111" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ kedaluwarsaDetik: 300, kirimUlangDetik: 60 });
    expect(l.panggilOtp).toEqual(["+6281200001111"]);
    expect(ok.headers["cache-control"]).toBe("no-store");
    expect(ok.headers["x-frame-options"]).toBe("DENY");
    const salah = await app.inject({
      method: "POST",
      url: "/api/masuk/otp",
      headers: JSON_H,
      payload: { nomorHp: "021-555" },
    });
    expect(salah.statusCode).toBe(400);
    expect(salah.json()).toMatchObject({ kode: "NOMOR_HP_TIDAK_VALID" });
    expect(salah.body).not.toContain("021-555");
  });

  it("W-06: CAPTCHA → 403 CAPTCHA_WAJIB; token captcha diteruskan ke layanan; token terlalu panjang → 400", async () => {
    const token: (string | undefined)[] = [];
    const l = layananPalsu({
      mintaOtp: (_n, _ip, t) => {
        token.push(t);
        return Promise.resolve({ ok: false, alasan: "CAPTCHA" });
      },
    });
    const app = buatApp({ logger: false, masuk: { layanan: l, originDiizinkan: [] } });
    const r = await app.inject({
      method: "POST",
      url: "/api/masuk/otp",
      headers: JSON_H,
      payload: { nomorHp: "0812-0000-1111", captchaToken: "tok-uji" },
    });
    expect(r.statusCode).toBe(403);
    expect(r.json()).toMatchObject({ kode: "CAPTCHA_WAJIB" });
    expect(token).toEqual(["tok-uji"]);
    const panjang = await app.inject({
      method: "POST",
      url: "/api/masuk/otp",
      headers: JSON_H,
      payload: { nomorHp: "0812-0000-1111", captchaToken: "x".repeat(4097) },
    });
    expect(panjang.statusCode).toBe(400);
  });

  it("mutasi wajib JSON; Origin asing / sec-fetch-site cross-site ditolak", async () => {
    const app = buatApp({
      logger: false,
      masuk: { layanan: layananPalsu(), originDiizinkan: ["https://nekat.contoh"] },
    });
    const form = await app.inject({
      method: "POST",
      url: "/api/masuk/otp",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      payload: "nomorHp=081200001111",
    });
    expect(form.statusCode).toBe(415);
    const asing = await app.inject({
      method: "POST",
      url: "/api/masuk/otp",
      headers: { ...JSON_H, origin: "https://jahat.contoh" },
      payload: { nomorHp: "081200001111" },
    });
    expect(asing.statusCode).toBe(403);
    const lintas = await app.inject({
      method: "POST",
      url: "/api/masuk/otp",
      headers: { ...JSON_H, "sec-fetch-site": "cross-site" },
      payload: { nomorHp: "081200001111" },
    });
    expect(lintas.statusCode).toBe(403);
    const sah = await app.inject({
      method: "POST",
      url: "/api/masuk/otp",
      headers: { ...JSON_H, origin: "https://nekat.contoh" },
      payload: { nomorHp: "081200001111" },
    });
    expect(sah.statusCode).toBe(200);
  });

  it("X-Forwarded-For diabaikan tanpa TRUST_PROXY (batas IP tidak bisa dilewati)", async () => {
    const ip: string[] = [];
    const l = layananPalsu({
      mintaOtp: (_n, i) => {
        ip.push(i);
        return Promise.resolve({ ok: true, kedaluwarsaDetik: 300, kirimUlangDetik: 60 });
      },
    });
    const app = buatApp({ logger: false, masuk: { layanan: l, originDiizinkan: [] } });
    for (const xff of ["1.1.1.1", "2.2.2.2"]) {
      await app.inject({
        method: "POST",
        url: "/api/masuk/otp",
        headers: { ...JSON_H, "x-forwarded-for": xff },
        payload: { nomorHp: "081200001111" },
        remoteAddress: "203.0.113.9",
      });
    }
    expect(ip).toEqual(["203.0.113.9", "203.0.113.9"]);
  });

  it("verifikasi sukses → cookie __Host- HttpOnly Secure SameSite=Lax + token CSRF; cookie lama ikut dikirim untuk rotasi", async () => {
    const terima = vi.fn();
    const l = layananPalsu({
      verifikasi: (i) => {
        terima(i);
        return Promise.resolve({
          ok: true,
          token: "token-baru-0123456789",
          kedaluwarsaPada: new Date("2026-12-28T00:00:00Z"),
          akunId: "0193b9a0-0000-7000-8000-000000000001",
        });
      },
    });
    const app = buatApp({ logger: false, masuk: { layanan: l, originDiizinkan: [] } });
    const r = await app.inject({
      method: "POST",
      url: "/api/masuk/verifikasi",
      headers: { ...JSON_H, cookie: `${COOKIE_SESI_PEMBELI}=token-lama-0123456789` },
      payload: { nomorHp: "+6281200001111", kode: "123456" },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      csrfToken: "csrf-token-baru-0123456789",
      sesiBerakhir: "2026-12-28T00:00:00.000Z",
    });
    const c = String(r.headers["set-cookie"]);
    expect(c).toMatch(
      /^__Host-nekat_sesi=token-baru-0123456789; Path=\/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$/,
    );
    expect(terima).toHaveBeenCalledWith(
      expect.objectContaining({
        waOptin: false,
        tokenLama: "token-lama-0123456789",
        kode: "123456",
      }),
    );
  });

  it("verifikasi: kode bukan 6 digit → 400; kode salah → sisa percobaan", async () => {
    const l = layananPalsu({
      verifikasi: () => Promise.resolve({ ok: false, alasan: "KODE_SALAH", sisaPercobaan: 2 }),
    });
    const app = buatApp({ logger: false, masuk: { layanan: l, originDiizinkan: [] } });
    const pendek = await app.inject({
      method: "POST",
      url: "/api/masuk/verifikasi",
      headers: JSON_H,
      payload: { nomorHp: "081200001111", kode: "12345" },
    });
    expect(pendek.json()).toMatchObject({ kode: "KODE_TIDAK_VALID" });
    const salah = await app.inject({
      method: "POST",
      url: "/api/masuk/verifikasi",
      headers: JSON_H,
      payload: { nomorHp: "081200001111", kode: "123456", waOptin: true },
    });
    expect(salah.statusCode).toBe(401);
    expect(salah.json()).toMatchObject({
      sisaPercobaan: 2,
      pesan: "Kode salah. Sisa 2 percobaan.",
    });
  });

  it("GET /api/saya minimal (nomor tersamar, tanpa nama); tanpa sesi 401", async () => {
    const app = buatApp({ logger: false, masuk: { layanan: layananPalsu(), originDiizinkan: [] } });
    const tanpa = await app.inject({ method: "GET", url: "/api/saya" });
    expect(tanpa.statusCode).toBe(401);
    const r = await app.inject({
      method: "GET",
      url: "/api/saya",
      headers: { cookie: `${COOKIE_SESI_PEMBELI}=${TOKEN}` },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json<{ akun: unknown }>().akun).toEqual({
      id: "0193b9a0-0000-7000-8000-000000000001",
      nomorHpSamar: "+62 812•••• 11",
      jenisPelanggan: "PERORANGAN",
      status: "AKTIF",
    });
    expect(r.body).not.toContain("Rahasia");
    expect(r.body).not.toContain("81200001111");
  });

  it("keluar: sesi hidup tanpa CSRF → 403; dengan CSRF → 204 + cookie dihapus", async () => {
    const keluar = vi.fn(() => Promise.resolve());
    const app = buatApp({
      logger: false,
      masuk: { layanan: layananPalsu({ keluar }), originDiizinkan: [] },
    });
    const cookie = `${COOKIE_SESI_PEMBELI}=${TOKEN}`;
    const tanpa = await app.inject({
      method: "POST",
      url: "/api/keluar",
      headers: { ...JSON_H, cookie },
      payload: {},
    });
    expect(tanpa.statusCode).toBe(403);
    const ok = await app.inject({
      method: "POST",
      url: "/api/keluar",
      headers: { ...JSON_H, cookie, "x-csrf-token": `csrf-${TOKEN}` },
      payload: {},
    });
    expect(ok.statusCode).toBe(204);
    expect(String(ok.headers["set-cookie"])).toContain("Max-Age=0");
    expect(keluar).toHaveBeenCalledWith(TOKEN);
  });

  it("endpoint kode dev hanya ada bila diaktifkan (mode log)", async () => {
    const mati = buatApp({
      logger: false,
      masuk: { layanan: layananPalsu(), originDiizinkan: [] },
    });
    const dev = {
      method: "POST" as const,
      url: "/api/dev/otp-terakhir",
      headers: JSON_H,
      payload: { nomorHp: "081200001111" },
    };
    expect((await mati.inject(dev)).statusCode).toBe(404);
    const hidup = buatApp({
      logger: false,
      masuk: {
        layanan: layananPalsu(),
        originDiizinkan: [],
        kodeDev: (n) => (n === "+6281200001111" ? "424242" : null),
      },
    });
    const r = await hidup.inject(dev);
    expect(r.json()).toEqual({ kode: "424242" });
  });

  it("T-050: DEV_OTP_TOKEN diisi → endpoint dev wajib header token (tanpa/salah → 404)", async () => {
    const TOKEN_DEV = "tokenDevUji_0123456789abcdefXYZ";
    const app = buatApp({
      logger: false,
      masuk: {
        layanan: layananPalsu(),
        originDiizinkan: [],
        kodeDev: (n) => (n === "+6281200001111" ? "424242" : null),
        tokenDev: TOKEN_DEV,
      },
    });
    const minta = (headers: Record<string, string>, url = "/api/dev/otp-terakhir") =>
      app.inject({
        method: "POST",
        url,
        headers: { ...JSON_H, ...headers },
        payload: { nomorHp: "081200001111" },
      });
    const tanpa = await minta({});
    expect(tanpa.statusCode).toBe(404);
    expect(tanpa.body).not.toContain("424242");
    expect((await minta({ "x-nekat-dev-token": "salah" })).statusCode).toBe(404);
    expect((await minta({ "x-nekat-dev-token": `${TOKEN_DEV}x` })).statusCode).toBe(404);
    // Path ter-encode (%64ev) tetap melewati pemeriksaan token yang sama.
    expect((await minta({}, "/api/%64ev/otp-terakhir")).statusCode).toBe(404);
    const ok = await minta({ "x-nekat-dev-token": TOKEN_DEV });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ kode: "424242" });

    // T-057: tanpa token, Origin asing / jenis konten salah / body tidak sah tetap 404 identik rute tak
    // dikenal (token dicek sebelum pemeriksaan lain → keberadaan endpoint tidak bocor lewat 403/415/400).
    const tidakDikenal = await minta({}, "/api/dev/tidak-ada");
    for (const r of [
      await minta({ origin: "https://jahat.contoh" }),
      await minta({ "sec-fetch-site": "cross-site" }),
      await minta({ "content-type": "text/plain" }),
      await app.inject({
        method: "POST",
        url: "/api/dev/otp-terakhir",
        headers: JSON_H,
        payload: { nomorHp: 1, lain: true },
      }),
    ]) {
      expect(r.statusCode).toBe(404);
      expect(r.body).toBe(tidakDikenal.body);
    }
  });

  it("T-050: pemeriksa token dev constant-time menolak kosong/bukan string", () => {
    const periksa = buatPemeriksaTokenDev("tokenDevUji_0123456789abcdefXYZ");
    expect(periksa("tokenDevUji_0123456789abcdefXYZ")).toBe(true);
    expect(periksa("")).toBe(false);
    expect(periksa(undefined)).toBe(false);
    expect(periksa(["tokenDevUji_0123456789abcdefXYZ"])).toBe(false);
  });
});

describe("hook autentikasi pembeli (kompatibel T-021/T-029)", () => {
  function appUji(l: LayananMasuk | null) {
    const app = Fastify();
    const autentikasi = l ? buatAutentikasiPembeli(l) : null;
    app.get("/lama", async (req) => ({ sesi: autentikasi ? await autentikasi(req) : null }));
    app.post("/lama", async (req) => ({ sesi: autentikasi ? await autentikasi(req) : null }));
    void app.register((r, _o, done) => {
      r.addHook("onRequest", hookWajibMasuk(l));
      r.get("/baru", (req) => ({ akunSesi: req.akunSesi ?? null }));
      r.post("/baru", (req) => ({ akunSesi: req.akunSesi ?? null }));
      done();
    });
    return app;
  }
  const cookie = `${COOKIE_SESI_PEMBELI}=${TOKEN}`;

  it("AutentikasiPembeli: GET dengan sesi → {akunId}; mutasi tanpa CSRF → {tolak: CSRF}", async () => {
    const app = appUji(layananPalsu());
    const get = await app.inject({ method: "GET", url: "/lama", headers: { cookie } });
    expect(get.json()).toEqual({ sesi: { akunId: "0193b9a0-0000-7000-8000-000000000001" } });
    const post = await app.inject({ method: "POST", url: "/lama", headers: { cookie } });
    expect(post.json()).toEqual({ sesi: { tolak: "CSRF" } });
    const postCsrf = await app.inject({
      method: "POST",
      url: "/lama",
      headers: { cookie, "x-csrf-token": `csrf-${TOKEN}` },
    });
    expect(postCsrf.json()).toEqual({ sesi: { akunId: "0193b9a0-0000-7000-8000-000000000001" } });
    const asing = await app.inject({
      method: "GET",
      url: "/lama",
      headers: { cookie: `${COOKIE_SESI_PEMBELI}=sesi-palsu-0123456789` },
    });
    expect(asing.json()).toEqual({ sesi: null });
  });

  it("hookWajibMasuk: 401 / 403 CSRF / 503 nonaktif; sukses mengisi req.akunSesi", async () => {
    const app = appUji(layananPalsu());
    expect((await app.inject({ method: "GET", url: "/baru" })).statusCode).toBe(401);
    expect(
      (await app.inject({ method: "POST", url: "/baru", headers: { cookie } })).statusCode,
    ).toBe(403);
    const ok = await app.inject({ method: "GET", url: "/baru", headers: { cookie } });
    expect(ok.json()).toEqual({ akunSesi: { akunId: "0193b9a0-0000-7000-8000-000000000001" } });
    expect((await appUji(null).inject({ method: "GET", url: "/baru" })).statusCode).toBe(503);
  });

  // T-016c: akun DIBEKUKAN/DIHAPUS ditolak 403 dengan kode jelas di semua rute pembeli.
  const palsuStatus = (statusAkun: "AKTIF" | "DIBEKUKAN" | "DIHAPUS") =>
    layananPalsu({
      sesi: () =>
        Promise.resolve({
          akunId: "0193b9a0-0000-7000-8000-000000000001",
          kedaluwarsaPada: new Date(Date.now() + 1e9),
          statusAkun,
        }),
    });

  it.each([
    ["DIBEKUKAN", "AKUN_DIBEKUKAN"],
    ["DIHAPUS", "AKUN_DIHAPUS"],
  ] as const)("akun %s → {tolak: %s} (GET & POST ber-CSRF)", async (status, kode) => {
    const app = appUji(palsuStatus(status));
    // C16-01: AKUN_DIBEKUKAN membawa akunId (rute baca `bekuBolehBaca`); AKUN_DIHAPUS tidak.
    const isi =
      kode === "AKUN_DIBEKUKAN"
        ? { tolak: kode, akunId: "0193b9a0-0000-7000-8000-000000000001" }
        : { tolak: kode };
    const get = await app.inject({ method: "GET", url: "/lama", headers: { cookie } });
    expect(get.json()).toEqual({ sesi: isi });
    const post = await app.inject({
      method: "POST",
      url: "/lama",
      headers: { cookie, "x-csrf-token": `csrf-${TOKEN}` },
    });
    expect(post.json()).toEqual({ sesi: isi });
    // CSRF gagal didahulukan (permintaan mungkin palsu): tidak membocorkan status akun.
    const tanpaCsrf = await app.inject({ method: "POST", url: "/lama", headers: { cookie } });
    expect(tanpaCsrf.json()).toEqual({ sesi: { tolak: "CSRF" } });
    // hookWajibMasuk juga 403 dengan kode yang sama.
    const baru = await app.inject({ method: "GET", url: "/baru", headers: { cookie } });
    expect(baru.statusCode).toBe(403);
    expect(baru.json()).toMatchObject({ kode });
  });

  it("/api/saya: sesi akun DIHAPUS = belum masuk (401 + cookie dihapus); DIBEKUKAN tetap 200", async () => {
    const hapus = buatApp({
      logger: false,
      masuk: { layanan: palsuStatus("DIHAPUS"), originDiizinkan: [] },
    });
    const r = await hapus.inject({ method: "GET", url: "/api/saya", headers: { cookie } });
    expect(r.statusCode).toBe(401);
    expect(String(r.headers["set-cookie"])).toContain("Max-Age=0");
    const beku = buatApp({
      logger: false,
      masuk: { layanan: palsuStatus("DIBEKUKAN"), originDiizinkan: [] },
    });
    const b = await beku.inject({ method: "GET", url: "/api/saya", headers: { cookie } });
    expect(b.statusCode).toBe(200);
  });
});
