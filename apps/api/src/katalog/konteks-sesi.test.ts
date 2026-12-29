// Konteks harga katalog per sesi (T-064, KP-01): tepat satu grup berjalan di gudang yang sama dengan
// syarat terpenuhi → GRUP; selain itu KATALOG. Tamu / sesi ditolak → null. Data FIKTIF.
import type { FastifyRequest } from "fastify";
import { describe, expect, it } from "vitest";
import type { KonteksGrup } from "../grup/layanan.js";
import { buatKonteksHargaSesi, konteksDariGrup } from "./konteks-sesi.js";

const GUDANG = "00000000-0000-4000-8000-0000000000a1";
const AKUN = "00000000-0000-4000-8000-0000000000b1";

const GUDANG_LAMA = "00000000-0000-4000-8000-0000000000a2";
const LOK = { gudangId: GUDANG, zonaKode: null };
const LOK_ZONA = { gudangId: GUDANG, zonaKode: "zona-a" };

const grup = (
  x: {
    status?: string;
    terbit?: boolean;
    gudangId?: string;
    terpenuhi?: boolean;
    zonaKode?: string;
  } = {},
) =>
  ({
    keadaan: {
      grup: {
        status: x.status ?? "AKTIF",
        tagihanDiterbitkanPada: x.terbit ? new Date() : null,
        gudangId: x.gudangId ?? GUDANG,
        zonaKode: x.zonaKode ?? "zona-a",
      },
    },
    syarat: { terpenuhi: x.terpenuhi ?? true },
  }) as unknown as KonteksGrup;

describe("konteksDariGrup", () => {
  it("tepat satu grup berjalan, gudang sama, syarat terpenuhi → GRUP", () => {
    expect(konteksDariGrup([grup()], LOK)).toEqual({ grupBerlaku: true });
    expect(konteksDariGrup([grup({ status: "DIBUKA" })], LOK).grupBerlaku).toBe(true);
  });
  it("selain itu KATALOG: 0 / > 1 grup, belum terpenuhi, gudang lain, bertagihan, status lain", () => {
    for (const daftar of [
      [],
      [grup(), grup()],
      [grup({ terpenuhi: false })],
      [grup({ gudangId: "lain" })],
      [grup({ terbit: true })],
      [grup({ status: "DITAHAN" })],
    ]) {
      expect(konteksDariGrup(daftar, LOK)).toEqual({ grupBerlaku: false });
    }
  });

  it("TC-MG-015 (unit): grup tunggal di zona yang diminta tetapi gudang lama → snapshot gudang grup, harga grup", () => {
    // Zona sudah pindah ke GUDANG; grup dibuat sebelumnya di GUDANG_LAMA.
    expect(konteksDariGrup([grup({ gudangId: GUDANG_LAMA })], LOK_ZONA)).toEqual({
      grupBerlaku: true,
      gudangId: GUDANG_LAMA,
    });
    // Grup di zona lain → gudang zona; gudang berbeda → KATALOG (perilaku lama).
    expect(
      konteksDariGrup([grup({ gudangId: GUDANG_LAMA, zonaKode: "zona-b" })], LOK_ZONA),
    ).toEqual({ grupBerlaku: false });
    // Grup tidak berjalan (sudah bertagihan) → tidak mengganti gudang snapshot.
    expect(konteksDariGrup([grup({ gudangId: GUDANG_LAMA, terbit: true })], LOK_ZONA)).toEqual({
      grupBerlaku: false,
    });
  });
});

describe("buatKonteksHargaSesi", () => {
  const req = (cookie?: string) =>
    ({ headers: cookie === undefined ? {} : { cookie } }) as unknown as FastifyRequest;

  it("tanpa cookie → null tanpa memanggil autentikasi/grup", async () => {
    let dipanggil = 0;
    const f = buatKonteksHargaSesi({
      autentikasi: () => {
        dipanggil++;
        return Promise.resolve({ akunId: AKUN });
      },
      grupTunggal: () => {
        dipanggil++;
        return Promise.resolve(grup());
      },
    });
    expect(await f(req(), LOK)).toBeNull();
    expect(dipanggil).toBe(0);
  });

  it("sesi tidak ada / ditolak / akunId rusak → null; sesi sah → konteks dari grup akun itu", async () => {
    const dengan = (
      hasil: Awaited<ReturnType<Parameters<typeof buatKonteksHargaSesi>[0]["autentikasi"]>>,
    ) =>
      buatKonteksHargaSesi({
        autentikasi: () => Promise.resolve(hasil),
        grupTunggal: (akunId) => Promise.resolve(akunId === AKUN ? grup() : null),
      });
    expect(await dengan(null)(req("x=1"), LOK)).toBeNull();
    expect(await dengan({ tolak: "AKUN_DIBEKUKAN" })(req("x=1"), LOK)).toBeNull();
    expect(await dengan({ akunId: "bukan-uuid" })(req("x=1"), LOK)).toBeNull();
    expect(await dengan({ akunId: AKUN.toUpperCase() })(req("x=1"), LOK)).toEqual({
      grupBerlaku: true,
    });
  });
});
