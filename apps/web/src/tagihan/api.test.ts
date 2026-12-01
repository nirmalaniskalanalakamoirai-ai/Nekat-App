// Klien API tagihan (T-016c): CSRF dikirim pada POST bayar, retry SEKALI setelah 403 CSRF_TIDAK_VALID
// (token disegarkan dari /api/saya), tidak ada retry untuk 403 akun dibekukan, galat /api/saya diteruskan.
// fetch dipalsukan; SEMUA DATA FIKTIF (token jelas palsu).
import { keRupiah, type TagihanBayar } from "@nekat/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { aturCsrfPembeli } from "../masuk/api";
import { GalatTagihan, mulaiBayar } from "./api";

const ID = "0190f1a2-0000-7000-8000-0000000000cc";

const TAGIHAN: TagihanBayar = {
  tagihan: {
    id: ID,
    nomor: "INV-UJI-1",
    status: "DITERBITKAN",
    totalRp: keRupiah(10_000),
    saldoDipakaiRp: keRupiah(0),
    sisaBayarRp: keRupiah(10_000),
    kedaluwarsaPada: "2026-12-01T10:00:00.000Z",
    gabungan: false,
  },
  pembayaran: null,
  metodeTersedia: [],
  waktuServer: "2026-12-01T09:00:00.000Z",
  hasil: "OK",
};

const SAYA = (csrfToken: string) => ({
  akun: { id: "a", nomorHpSamar: "+62 ••••", jenisPelanggan: "PERORANGAN", status: "AKTIF" },
  csrfToken,
  sesiBerakhir: "2026-12-30T00:00:00.000Z",
});

const json = (status: number, isi: unknown) =>
  new Response(JSON.stringify(isi), { status, headers: { "content-type": "application/json" } });

interface Panggilan {
  url: string;
  csrf: string | null;
  method: string;
}

describe("mulaiBayar (CSRF, T-016c)", () => {
  let fetchPalsu: ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;
  const panggilan = (): Panggilan[] =>
    fetchPalsu.mock.calls.map(([url, init]) => ({
      url,
      method: init?.method ?? "GET",
      csrf: new Headers(init?.headers).get("x-csrf-token"),
    }));

  beforeEach(() => {
    fetchPalsu = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
    vi.stubGlobal("fetch", fetchPalsu);
    aturCsrfPembeli(null);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    aturCsrfPembeli(null);
  });

  it("token di memori dikirim di header x-csrf-token", async () => {
    aturCsrfPembeli("csrf-palsu-uji-1");
    fetchPalsu.mockResolvedValueOnce(json(200, TAGIHAN));
    const h = await mulaiBayar(ID, "QRIS");
    expect(h.data.tagihan.id).toBe(ID);
    expect(panggilan()).toEqual([
      { url: `/api/tagihan/${ID}/bayar`, method: "POST", csrf: "csrf-palsu-uji-1" },
    ]);
  });

  it("403 CSRF_TIDAK_VALID → token disegarkan dari /api/saya → dicoba SEKALI lagi → sukses", async () => {
    aturCsrfPembeli("csrf-basi-uji");
    fetchPalsu
      .mockResolvedValueOnce(json(403, { kode: "CSRF_TIDAK_VALID", pesan: "x" }))
      .mockResolvedValueOnce(json(200, SAYA("csrf-baru-uji")))
      .mockResolvedValueOnce(json(200, TAGIHAN));
    const h = await mulaiBayar(ID, "VA", "BNI");
    expect(h.data.hasil).toBe("OK");
    expect(panggilan()).toEqual([
      { url: `/api/tagihan/${ID}/bayar`, method: "POST", csrf: "csrf-basi-uji" },
      { url: "/api/saya", method: "GET", csrf: null },
      { url: `/api/tagihan/${ID}/bayar`, method: "POST", csrf: "csrf-baru-uji" },
    ]);
  });

  it("403 CSRF berulang → tidak retry kedua kali (galat diteruskan)", async () => {
    aturCsrfPembeli("csrf-basi-uji");
    fetchPalsu
      .mockResolvedValueOnce(json(403, { kode: "CSRF_TIDAK_VALID", pesan: "x" }))
      .mockResolvedValueOnce(json(200, SAYA("csrf-baru-uji")))
      .mockResolvedValueOnce(json(403, { kode: "CSRF_TIDAK_VALID", pesan: "x" }));
    await expect(mulaiBayar(ID, "QRIS")).rejects.toMatchObject({
      status: 403,
      kode: "CSRF_TIDAK_VALID",
    });
    expect(fetchPalsu).toHaveBeenCalledTimes(3);
  });

  it("403 AKUN_DIBEKUKAN → TIDAK ada retry, pesan server diteruskan", async () => {
    aturCsrfPembeli("csrf-palsu-uji-1");
    fetchPalsu.mockResolvedValueOnce(
      json(403, { kode: "AKUN_DIBEKUKAN", pesan: "Akunmu sedang dibekukan." }),
    );
    const e = await mulaiBayar(ID, "QRIS").catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GalatTagihan);
    expect(e).toMatchObject({ status: 403, kode: "AKUN_DIBEKUKAN" });
    expect((e as Error).message).toBe("Akunmu sedang dibekukan.");
    expect(fetchPalsu).toHaveBeenCalledTimes(1);
  });

  it("token kosong (muat ulang) → diambil dari /api/saya; /api/saya 401 → 401 BELUM_MASUK tanpa POST", async () => {
    fetchPalsu.mockResolvedValueOnce(json(401, { kode: "BELUM_MASUK", pesan: "x" }));
    await expect(mulaiBayar(ID, "QRIS")).rejects.toMatchObject({ status: 401 });
    expect(panggilan()).toEqual([{ url: "/api/saya", method: "GET", csrf: null }]);
  });

  it("/api/saya 503 MASUK_BELUM_SIAP → status & kode diteruskan, pesan gangguan umum (bukan 'Gagal terhubung')", async () => {
    fetchPalsu.mockResolvedValueOnce(json(503, { kode: "MASUK_BELUM_SIAP", pesan: "x" }));
    const e = await mulaiBayar(ID, "QRIS").catch((x: unknown) => x);
    expect(e).toMatchObject({ status: 503, kode: "MASUK_BELUM_SIAP" });
    expect((e as Error).message).not.toContain("Gagal terhubung");
  });

  it("galat jaringan sungguhan saat /api/saya → 'Gagal terhubung' (status 0)", async () => {
    fetchPalsu.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const e = await mulaiBayar(ID, "QRIS").catch((x: unknown) => x);
    expect(e).toMatchObject({ status: 0, kode: "JARINGAN" });
    expect((e as Error).message).toContain("Gagal terhubung");
  });
});
