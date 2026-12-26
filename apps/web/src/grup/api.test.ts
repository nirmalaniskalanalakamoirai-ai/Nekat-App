// Klien API grup dengan fetch palsu: CSRF (ambil, segarkan + ulang sekali), Retry-After, body bukan JSON.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aturCsrfPembeli } from "../masuk/api";
import { apiGrup, GalatGrup } from "./api";

interface Panggilan {
  url: string;
  method: string;
  csrf: string | null;
  body: string | null;
}

type Jawab = (p: Panggilan) => Response;

let panggilan: Panggilan[] = [];

function pasangFetch(jawab: Jawab) {
  panggilan = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      const p: Panggilan = {
        url,
        method: init?.method ?? "GET",
        csrf: h.get("x-csrf-token"),
        body: typeof init?.body === "string" ? init.body : null,
      };
      panggilan.push(p);
      return Promise.resolve(jawab(p));
    }),
  );
}

const json = (status: number, isi: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(isi), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const saya = (token: string) =>
  json(200, {
    akun: { id: "a", nomorHpSamar: "08**", jenisPelanggan: "INDIVIDU", status: "AKTIF" },
    csrfToken: token,
    sesiBerakhir: "2026-12-31T00:00:00Z",
  });

const KELUAR_OK = { keluar: true, hostDipindah: false, grupBatal: false };

beforeEach(() => {
  aturCsrfPembeli(null);
});
afterEach(() => {
  vi.unstubAllGlobals();
  aturCsrfPembeli(null);
});

describe("apiGrup", () => {
  it("GET: kode di-encode, tanpa CSRF, tanpa memanggil /api/saya", async () => {
    pasangFetch(() => json(200, { jenis: "BUKAN_ANGGOTA", grup: {} }));
    await apiGrup.baca("AB2CDE");
    expect(panggilan).toHaveLength(1);
    expect(panggilan[0]?.url).toBe("/api/grup/AB2CDE");
    expect(panggilan[0]?.csrf).toBeNull();
  });

  it("mutasi tanpa token di memori: ambil dari /api/saya lalu kirim header CSRF", async () => {
    pasangFetch((p) => (p.url === "/api/saya" ? saya("tok-1") : json(200, KELUAR_OK)));
    await apiGrup.keluar("AB2CDE");
    expect(panggilan.map((p) => p.url)).toEqual(["/api/saya", "/api/grup/AB2CDE/keluar"]);
    expect(panggilan[1]?.csrf).toBe("tok-1");
  });

  it("token di memori dipakai langsung", async () => {
    aturCsrfPembeli("tok-mem");
    pasangFetch(() => json(200, KELUAR_OK));
    await apiGrup.keluar("AB2CDE");
    expect(panggilan).toHaveLength(1);
    expect(panggilan[0]?.csrf).toBe("tok-mem");
  });

  it("403 CSRF_TIDAK_VALID: token dikosongkan, diambil ulang, dicoba SEKALI lagi", async () => {
    aturCsrfPembeli("tok-lama");
    pasangFetch((p) => {
      if (p.url === "/api/saya") return saya("tok-baru");
      if (p.csrf === "tok-lama")
        return json(403, { kode: "CSRF_TIDAK_VALID", pesan: "Permintaan ditolak." });
      return json(200, { grup: {}, keranjang: {}, anggota: [] });
    });
    await apiGrup.gabung("AB2CDE", {
      jenis: "DROP_POINT",
      dropPointId: "00000000-0000-4000-8000-000000000001",
    });
    expect(panggilan.map((p) => `${p.url}|${p.csrf ?? "-"}`)).toEqual([
      "/api/grup/AB2CDE/gabung|tok-lama",
      "/api/saya|-",
      "/api/grup/AB2CDE/gabung|tok-baru",
    ]);
    expect(JSON.parse(panggilan[2]?.body ?? "{}")).toEqual({
      tujuan: { jenis: "DROP_POINT", dropPointId: "00000000-0000-4000-8000-000000000001" },
    });
  });

  it("CSRF ditolak dua kali → galat diteruskan (tidak berulang tanpa akhir)", async () => {
    pasangFetch((p) =>
      p.url === "/api/saya"
        ? saya("tok-x")
        : json(403, { kode: "CSRF_TIDAK_VALID", pesan: "Permintaan ditolak." }),
    );
    await expect(apiGrup.keluar("AB2CDE")).rejects.toMatchObject({
      status: 403,
      kode: "CSRF_TIDAK_VALID",
    });
    expect(panggilan.filter((p) => p.url.endsWith("/keluar"))).toHaveLength(2);
  });

  it("403 akun dibekukan tidak diulang", async () => {
    aturCsrfPembeli("tok");
    pasangFetch(() => json(403, { kode: "AKUN_DIBEKUKAN", pesan: "Akunmu dibekukan." }));
    await expect(apiGrup.keluar("AB2CDE")).rejects.toMatchObject({ kode: "AKUN_DIBEKUKAN" });
    expect(panggilan).toHaveLength(1);
  });

  it("Retry-After dibaca untuk 429 dan 503 GRUP_SIBUK", async () => {
    pasangFetch(() => json(429, { kode: "TERLALU_SERING", pesan: "x" }, { "retry-after": "42" }));
    await expect(apiGrup.baca("AB2CDE")).rejects.toMatchObject({
      status: 429,
      cobaLagiDetik: 42,
    });
    pasangFetch(() => json(503, { kode: "GRUP_SIBUK", pesan: "x" }, { "retry-after": "2" }));
    await expect(apiGrup.baca("AB2CDE")).rejects.toMatchObject({
      kode: "GRUP_SIBUK",
      cobaLagiDetik: 2,
    });
  });

  it("galat dengan body bukan JSON → kode HTTP_xxx + pesan umum", async () => {
    pasangFetch(() => new Response("<html>Bad Gateway</html>", { status: 502 }));
    const e = await apiGrup.baca("AB2CDE").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GalatGrup);
    expect(e).toMatchObject({ status: 502, kode: "HTTP_502", cobaLagiDetik: null });
  });

  it("sukses tapi body bukan JSON → RESPONS_TIDAK_VALID", async () => {
    pasangFetch(() => new Response("ok", { status: 200 }));
    await expect(apiGrup.baca("AB2CDE")).rejects.toMatchObject({ kode: "RESPONS_TIDAK_VALID" });
  });

  it("fetch gagal (jaringan) → status 0", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await expect(apiGrup.baca("AB2CDE")).rejects.toMatchObject({ status: 0, kode: "JARINGAN" });
  });
});

describe("apiGrup.saya (T-027)", () => {
  const entri = {
    kode: "QW7RTY",
    pathLink: "/g/QW7RTY",
    status: "DIBUKA",
    tagihanTerbit: false,
    peranSaya: "HOST",
    slot: {
      id: "s",
      tanggal: "2030-01-10",
      mulai: "09:00:00",
      selesai: "12:00:00",
      cutOffPada: "2030-01-09T13:00:00.000Z",
    },
    syarat: {
      akunBerbarang: 2,
      minAkun: 3,
      kurangAkun: 1,
      totalGrup: 4444,
      totalJenuh: false,
      minTotal: 5000,
      kurangRupiah: 556,
      terpenuhi: false,
    },
  };

  it("GET /api/grup/saya tanpa CSRF; entri valid diteruskan, entri rusak dibuang", async () => {
    pasangFetch(() =>
      json(200, {
        grup: [
          entri,
          { ...entri, kode: "ZZZZZZ", syarat: { ...entri.syarat, minAkun: 0 } },
          { ...entri, kode: "YYYYYY", peranSaya: "ADMIN" },
          { ...entri, kode: "XXXXXX", syarat: { ...entri.syarat, totalGrup: 1.5 } },
          "bukan objek",
        ],
      }),
    );
    const hasil = await apiGrup.saya();
    expect(panggilan).toEqual([{ url: "/api/grup/saya", method: "GET", csrf: null, body: null }]);
    // T-064: zonaKode tidak dikirim → null.
    expect(hasil).toEqual([{ ...entri, zonaKode: null }]);
  });

  it("field tambahan dari server tidak ikut (bentuk eksplisit)", async () => {
    pasangFetch(() => json(200, { grup: [{ ...entri, anggota: [{ samaran: "S***" }] }] }));
    const hasil = await apiGrup.saya();
    expect(JSON.stringify(hasil)).not.toContain("samaran");
  });

  it("401 belum masuk / 403 akun tidak aktif → null (tampilan netral)", async () => {
    pasangFetch(() => json(401, { kode: "BELUM_MASUK", pesan: "x" }));
    expect(await apiGrup.saya()).toBeNull();
    pasangFetch(() => json(403, { kode: "AKUN_DIBEKUKAN", pesan: "x" }));
    expect(await apiGrup.saya()).toBeNull();
  });

  it("galat lain diteruskan; bentuk respons salah → RESPONS_TIDAK_VALID", async () => {
    pasangFetch(() => json(503, { kode: "GRUP_BELUM_SIAP", pesan: "x" }));
    await expect(apiGrup.saya()).rejects.toMatchObject({ status: 503 });
    pasangFetch(() => json(200, { daftar: [] }));
    await expect(apiGrup.saya()).rejects.toMatchObject({ kode: "RESPONS_TIDAK_VALID" });
  });
});
