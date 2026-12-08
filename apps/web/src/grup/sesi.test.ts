// Penyegaran cache "grup saya" (T-027) setelah gabung/keluar grup dan masuk/keluar akun.
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { aturUlangGrupSaya, keluarPembeli, KUNCI_GRUP_SAYA, segarkanGrupSaya } from "./sesi";

const isi = [{ kode: "QW7RTY" }];

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sesi grup saya", () => {
  it("segarkanGrupSaya: data tetap, ditandai basi; query grup lain tidak tersentuh", async () => {
    const qc = new QueryClient();
    qc.setQueryData(KUNCI_GRUP_SAYA, isi);
    qc.setQueryData(["grup", "QW7RTY"], { x: 1 });
    await segarkanGrupSaya(qc);
    expect(qc.getQueryState(KUNCI_GRUP_SAYA)?.isInvalidated).toBe(true);
    expect(qc.getQueryData(KUNCI_GRUP_SAYA)).toEqual(isi);
    expect(qc.getQueryState(["grup", "QW7RTY"])?.isInvalidated).toBe(false);
  });

  it("aturUlangGrupSaya (masuk/keluar akun): data akun lama dibuang", async () => {
    const qc = new QueryClient();
    qc.setQueryData(KUNCI_GRUP_SAYA, isi);
    await aturUlangGrupSaya(qc);
    expect(qc.getQueryData(KUNCI_GRUP_SAYA)).toBeUndefined();
  });

  it("keluarPembeli: POST /api/keluar lalu cache dibuang, juga bila POST gagal", async () => {
    const panggil: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        panggil.push(`${init?.method ?? "GET"} ${url}`);
        return Promise.resolve(new Response(null, { status: 204 }));
      }),
    );
    const qc = new QueryClient();
    qc.setQueryData(KUNCI_GRUP_SAYA, isi);
    await keluarPembeli(qc);
    expect(panggil).toEqual(["POST /api/keluar"]);
    expect(qc.getQueryData(KUNCI_GRUP_SAYA)).toBeUndefined();

    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    qc.setQueryData(KUNCI_GRUP_SAYA, isi);
    await expect(keluarPembeli(qc)).rejects.toBeDefined();
    expect(qc.getQueryData(KUNCI_GRUP_SAYA)).toBeUndefined();
  });
});
