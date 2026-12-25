// T-062 (PK-11): kriptografi kode ambil, konfigurasi env, dan rute pembeli dengan repo palsu (tanpa DB).
// SEMUA DATA FIKTIF.
import { randomBytes } from "node:crypto";
import {
  GalatKodeAmbilTidakTerbaca,
  type KodeAmbilPembeli,
  type RefPaketPembeli,
  type RepoKodeAmbil,
} from "@nekat/db";
import { kodeAmbilSah } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { bacaKonfigKodeAmbil, KonfigKodeAmbilTidakValidError } from "./konfig.js";
import { buatPenyandiKodeAmbil, kodeAmbilAcak } from "./kripto.js";

const PAKET_A = "0190f1a2-0000-7000-8000-0000000062a1";
const PAKET_B = "0190f1a2-0000-7000-8000-0000000062b1";
const AKUN = "0190f1a2-0000-7000-8000-0000000062c1";
const PESANAN = "0190f1a2-0000-7000-8000-0000000062d1";

describe("kripto kode ambil", () => {
  const kunci = randomBytes(32);
  const p = buatPenyandiKodeAmbil(kunci);

  it("kode acak sah, beragam", () => {
    const semua = new Set(Array.from({ length: 200 }, () => kodeAmbilAcak()));
    for (const k of semua) expect(kodeAmbilSah(k)).toBe(true);
    expect(semua.size).toBeGreaterThan(190);
  });

  it("sandi → buka kembali; HMAC cocok (dengan normalisasi), kode lain tidak", () => {
    const b = p.buat(PAKET_A);
    expect(b.hmac).toHaveLength(32);
    expect(b.sandi.length).toBe(12 + 16 + 6);
    expect(b.sandi.includes(Buffer.from(b.kode))).toBe(false);
    expect(p.buka(PAKET_A, b.sandi)).toBe(b.kode);
    expect(p.cocok(PAKET_A, b.kode, b.hmac)).toBe(true);
    expect(p.cocok(PAKET_A, `${b.kode.slice(0, 3).toLowerCase()}-${b.kode.slice(3)}`, b.hmac)).toBe(
      true,
    );
    const lain = b.kode === "222222" ? "333333" : "222222";
    expect(p.cocok(PAKET_A, lain, b.hmac)).toBe(false);
    expect(p.cocok(PAKET_A, "", b.hmac)).toBe(false);
    expect(p.cocok(PAKET_A, b.kode, Buffer.alloc(16))).toBe(false);
  });

  it("terikat paket: sandi/HMAC paket A tidak berlaku untuk paket B", () => {
    const b = p.buat(PAKET_A);
    expect(() => p.buka(PAKET_B, b.sandi)).toThrow();
    expect(p.cocok(PAKET_B, b.kode, b.hmac)).toBe(false);
  });

  it("kunci lain / data diubah → gagal dibuka", () => {
    const b = p.buat(PAKET_A);
    expect(() => buatPenyandiKodeAmbil(randomBytes(32)).buka(PAKET_A, b.sandi)).toThrow();
    const rusak = Buffer.from(b.sandi);
    rusak[rusak.length - 1] = (rusak[rusak.length - 1] ?? 0) ^ 1;
    expect(() => p.buka(PAKET_A, rusak)).toThrow();
    expect(() => p.buka(PAKET_A, Buffer.alloc(20))).toThrow();
    expect(() => buatPenyandiKodeAmbil(randomBytes(16))).toThrow();
  });
});

describe("konfigurasi KODE_AMBIL_KUNCI", () => {
  const k = randomBytes(32).toString("base64");

  it("kosong → null (fitur nonaktif)", () => {
    expect(bacaKonfigKodeAmbil({})).toBeNull();
    expect(bacaKonfigKodeAmbil({ KODE_AMBIL_KUNCI: "  " })).toBeNull();
  });

  it("sah (base64 / base64url) → kunci 32 byte + versi", () => {
    const h = bacaKonfigKodeAmbil({ KODE_AMBIL_KUNCI: k, KODE_AMBIL_KUNCI_VERSI: "3" });
    expect(h?.kunci.length).toBe(32);
    expect(h?.versi).toBe(3);
    const url = Buffer.from(k, "base64").toString("base64url");
    expect(
      bacaKonfigKodeAmbil({ KODE_AMBIL_KUNCI: url })?.kunci.equals(h?.kunci ?? Buffer.alloc(0)),
    ).toBe(true);
  });

  it("salah → melempar dengan NAMA variabel saja (tanpa nilai)", () => {
    const kasus: Record<string, string | undefined>[] = [
      { KODE_AMBIL_KUNCI: randomBytes(16).toString("base64") },
      { KODE_AMBIL_KUNCI: "bukan base64!" },
      { KODE_AMBIL_KUNCI: k, KODE_AMBIL_KUNCI_VERSI: "0" },
      { KODE_AMBIL_KUNCI_VERSI: "1" },
      { KODE_AMBIL_KUNCI: k, ADMIN_TOTP_KUNCI: k },
      { KODE_AMBIL_KUNCI: k, OTP_KODE_KUNCI: Buffer.from(k, "base64").toString("base64url") },
    ];
    for (const env of kasus) {
      let galat: unknown;
      try {
        bacaKonfigKodeAmbil(env);
      } catch (e) {
        galat = e;
      }
      expect(galat, JSON.stringify(Object.keys(env))).toBeInstanceOf(
        KonfigKodeAmbilTidakValidError,
      );
      expect((galat as Error).message).not.toContain(k);
    }
  });
});

describe("rute pembeli GET kode-ambil", () => {
  function repoPalsu(h: KodeAmbilPembeli | null | Error): RepoKodeAmbil & { panggilan: string[] } {
    const panggilan: string[] = [];
    return {
      panggilan,
      untukPembeli(akunId: string, ref: RefPaketPembeli) {
        panggilan.push(
          `${akunId}:${ref.jenis}:${ref.jenis === "GRUP" ? ref.pesertaId : ref.invoiceId}`,
        );
        return h instanceof Error ? Promise.reject(h) : Promise.resolve(h);
      },
    };
  }
  const siap: KodeAmbilPembeli = {
    statusPaket: "SIAP_DIAMBIL",
    kode: "AB3K9Z",
    namaDropPoint: "DP Uji",
    terkunciSampai: null,
  };
  const app = (repo: RepoKodeAmbil | null, masuk = true, batas?: number) =>
    buatApp({
      logger: false,
      kodeAmbil: {
        repo,
        ...(masuk ? { autentikasi: () => Promise.resolve({ akunId: AKUN }) } : {}),
        ...(batas !== undefined ? { batasPerAkunPerMenit: batas } : {}),
      },
    });

  it("tanpa sesi → 401 (repo tidak disentuh)", async () => {
    const repo = repoPalsu(siap);
    const r = await app(repo, false).inject({ url: `/api/pesanan/${PESANAN}/kode-ambil` });
    expect(r.statusCode).toBe(401);
    expect(repo.panggilan).toEqual([]);
  });

  it("grup & individu: akunId dari sesi, no-store, kode tampil", async () => {
    const repo = repoPalsu(siap);
    const a = app(repo);
    const g = await a.inject({ url: `/api/pesanan/${PESANAN.toUpperCase()}/kode-ambil` });
    expect(g.statusCode).toBe(200);
    expect(g.headers["cache-control"]).toBe("no-store");
    expect(g.json()).toEqual({ ...siap, terkunciSampai: null });
    const i = await a.inject({ url: `/api/pesanan-individu/${PESANAN}/kode-ambil` });
    expect(i.statusCode).toBe(200);
    expect(repo.panggilan).toEqual([`${AKUN}:GRUP:${PESANAN}`, `${AKUN}:INDIVIDU:${PESANAN}`]);
  });

  it("bukan milik / tidak ada / bukan UUID → 404 identik", async () => {
    const a = app(repoPalsu(null));
    const r1 = await a.inject({ url: `/api/pesanan/${PESANAN}/kode-ambil` });
    const r2 = await a.inject({ url: `/api/pesanan/bukan-uuid/kode-ambil` });
    expect(r1.statusCode).toBe(404);
    expect(r2.statusCode).toBe(404);
    expect(r1.body).toBe(r2.body);
  });

  it("repo kosong (KODE_AMBIL_KUNCI tidak diisi) → 503 KODE_AMBIL_NONAKTIF", async () => {
    const r = await app(null).inject({ url: `/api/pesanan/${PESANAN}/kode-ambil` });
    expect(r.statusCode).toBe(503);
    expect(r.json<{ kode: string }>().kode).toBe("KODE_AMBIL_NONAKTIF");
  });

  it("sandi tidak terbaca → 503 tanpa kode di respons", async () => {
    const r = await app(repoPalsu(new GalatKodeAmbilTidakTerbaca(PAKET_A))).inject({
      url: `/api/pesanan/${PESANAN}/kode-ambil`,
    });
    expect(r.statusCode).toBe(503);
    expect(r.json<{ kode: string }>().kode).toBe("KODE_AMBIL_GANGGUAN");
  });

  it("batas laju per akun → 429", async () => {
    const a = app(repoPalsu(siap), true, 2);
    const url = `/api/pesanan/${PESANAN}/kode-ambil`;
    expect((await a.inject({ url })).statusCode).toBe(200);
    expect((await a.inject({ url })).statusCode).toBe(200);
    expect((await a.inject({ url })).statusCode).toBe(429);
  });
});
