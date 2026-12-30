// Uji unit rute lingkaran T-075a/T-075b tanpa DB (repo palsu): pemetaan galat → HTTP (LB-U-11), flag, 503, log URL.
import {
  GalatLingkaran,
  PESAN_GALAT_LINGKARAN,
  type KodeGalatLingkaran,
  type RepoLingkaran,
} from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { buatApp, samarkanUrlLog } from "../app.js";
import { KODE_PG_SIBUK, STATUS_GALAT_LINGKARAN } from "./rute.js";

const AKUN = "0190f1a2-0000-7000-8000-0000000000aa";
const LINGKARAN = "0190f1a2-0000-7000-8000-0000000000bb";

function repoPalsu(o: { aktif?: boolean; galat?: Error } = {}): RepoLingkaran {
  const lempar = () => {
    if (o.galat !== undefined) throw o.galat;
    throw new Error("tidak dipakai");
  };
  return {
    fiturAktif: () => Promise.resolve(o.aktif ?? true),
    daftar: () => Promise.resolve({ dimiliki: [], anggota: [], ditolak: [] }),
    tawaran: () => Promise.resolve([]),
    detail: () => Promise.resolve(lempar()),
    simpan: () => Promise.resolve(lempar()),
    ubahNama: () => Promise.resolve(lempar()),
    persetujuan: () => Promise.resolve(lempar()),
    keluar: () => Promise.resolve(lempar()),
    belanjaLagi: () => Promise.resolve(lempar()),
    daftarUndangan: () => Promise.resolve([]),
    tolakUndangan: () => Promise.resolve(lempar()),
  };
}

const appDengan = (repo: RepoLingkaran | null) =>
  buatApp({
    logger: false,
    lingkaran: {
      repo,
      batas: { maksAnggota: 2, maksPerAkun: 2, maksUlangPerSlot: 1 },
      originDiizinkan: [],
      autentikasi: () => Promise.resolve({ akunId: AKUN }),
    },
  });

const persetujuan = (app: ReturnType<typeof buatApp>) =>
  app.inject({
    method: "POST",
    url: `/api/lingkaran/${LINGKARAN}/persetujuan`,
    headers: { "content-type": "application/json" },
    payload: { setuju: true, sumber: "HALAMAN_GRUP" },
  });

describe("LB-U-11 pemetaan galat lingkaran → HTTP (§7.1)", () => {
  const harapan: Record<KodeGalatLingkaran, number> = {
    FITUR_NONAKTIF: 404,
    LINGKARAN_TIDAK_DITEMUKAN: 404,
    GRUP_TIDAK_DITEMUKAN: 404,
    LINGKARAN_BELUM_SIAP: 503,
    LINGKARAN_SIBUK: 503,
    BUKAN_HOST: 403,
    BUKAN_PEMILIK: 403,
    AKUN_DIBEKUKAN: 403,
    BELUM_SETUJU_SK: 403,
    GRUP_BELUM_BERHASIL: 409,
    GRUP_SUDAH_TERTAUT: 409,
    BATAS_LINGKARAN_AKUN: 409,
    PERLU_SETUJU_KEBIJAKAN_BARU: 409,
    LINGKARAN_PENUH: 409,
    PEMILIK_TIDAK_BISA_GABUNG: 409,
    NAMA_TIDAK_VALID: 422,
    // T-075b
    LINGKARAN_KOSONG: 409,
    LINGKARAN_BEDA_ZONA: 409,
    TIDAK_ADA_SLOT: 409,
    BATAS_ULANG_SLOT: 409,
    UNDANGAN_TIDAK_DITEMUKAN: 404,
    UNDANGAN_SUDAH_DITERIMA: 409,
  };

  it("tabel lengkap untuk setiap kode galat domain", () => {
    expect(STATUS_GALAT_LINGKARAN).toEqual(harapan);
    expect(Object.keys(PESAN_GALAT_LINGKARAN).sort()).toEqual(Object.keys(harapan).sort());
  });

  it.each(Object.entries(harapan))("%s → %i lewat handler galat rute", async (kode, status) => {
    const app = appDengan(
      repoPalsu({ galat: new GalatLingkaran(kode as KodeGalatLingkaran, "pesan") }),
    );
    const r = await persetujuan(app);
    expect(r.statusCode).toBe(status);
    expect(r.json<{ kode: string }>().kode).toBe(kode);
    expect(r.headers["cache-control"]).toBe("no-store");
    await app.close();
  });

  it.each(["55P03", "57014", "40P01"])(
    "SQLSTATE %s (terbungkus cause) → 503 LINGKARAN_SIBUK + Retry-After",
    async (code) => {
      expect(KODE_PG_SIBUK.has(code)).toBe(true);
      const app = appDengan(repoPalsu({ galat: new Error("x", { cause: { code } }) }));
      const r = await persetujuan(app);
      expect(r.statusCode).toBe(503);
      expect(r.json<{ kode: string }>().kode).toBe("LINGKARAN_SIBUK");
      expect(r.headers["retry-after"]).toBe("2");
      await app.close();
    },
  );

  it("galat lain → 500 INTERNAL tanpa detail", async () => {
    const app = appDengan(repoPalsu({ galat: new Error("rahasia db") }));
    const r = await persetujuan(app);
    expect(r.statusCode).toBe(500);
    expect(r.body).not.toContain("rahasia");
    await app.close();
  });
});

describe("flag & kesiapan", () => {
  it("flag mati → 404 FITUR_NONAKTIF; repo null → 503; tanpa autentikasi → 401", async () => {
    const mati = appDengan(repoPalsu({ aktif: false }));
    const r = await mati.inject({ method: "GET", url: "/api/lingkaran" });
    expect(r.statusCode).toBe(404);
    expect(r.json<{ kode: string }>().kode).toBe("FITUR_NONAKTIF");
    await mati.close();
    const kosong = appDengan(null);
    expect((await kosong.inject({ method: "GET", url: "/api/lingkaran/tawaran" })).statusCode).toBe(
      503,
    );
    await kosong.close();
    const bawaan = buatApp({ logger: false });
    expect((await bawaan.inject({ method: "GET", url: "/api/lingkaran" })).statusCode).toBe(401);
    await bawaan.close();
  });
});

describe("log akses", () => {
  it("id lingkaran & kode grup disamarkan; `tawaran` dibiarkan", () => {
    expect(samarkanUrlLog(`/api/lingkaran/${LINGKARAN}/persetujuan?x=1`)).toBe(
      "/api/lingkaran/[id]/persetujuan",
    );
    expect(samarkanUrlLog(`/api/lingkaran/${LINGKARAN}`)).toBe("/api/lingkaran/[id]");
    expect(samarkanUrlLog("/api/lingkaran/tawaran")).toBe("/api/lingkaran/tawaran");
    expect(samarkanUrlLog("/api/lingkaran")).toBe("/api/lingkaran");
    expect(samarkanUrlLog("/api/grup/ABCDEF/lingkaran")).toBe("/api/grup/[kode]/lingkaran");
    expect(samarkanUrlLog(`/api/lingkaran/${LINGKARAN}/belanja-lagi`)).toBe(
      "/api/lingkaran/[id]/belanja-lagi",
    );
    expect(samarkanUrlLog(`/api/undangan/${LINGKARAN}/tolak`)).toBe("/api/undangan/[id]/tolak");
    expect(samarkanUrlLog("/api/undangan")).toBe("/api/undangan");
  });
});
