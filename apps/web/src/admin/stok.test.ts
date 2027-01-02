// TC-MG-041 (T-079): logika panel stok per gudang — pemilih gudang, kolom terikat/bebas, label Nonaktif, dialog
// konfirmasi di bawah terikat, menu admin gudang. DATA FIKTIF.
import { describe, expect, it } from "vitest";
import { GalatAdmin } from "./api";
import {
  bolehTerapkanStok,
  diBawahTerikat,
  gudangTerpilih,
  labelGudang,
  menuTerlihat,
  teksAngka,
  terikatDariGalat,
  type PratinjauImporStok,
} from "./stok";

const g = (id: string, aktif = true) => ({ id, kode: `g-${id}`, nama: `Gudang ${id}`, aktif });

describe("TC-MG-041 panel stok per gudang", () => {
  it("pemilih gudang: satu gudang terpilih otomatis; lebih dari satu → wajib dipilih, tanpa bawaan", () => {
    expect(gudangTerpilih([], null)).toEqual({ id: null, tampilkanPemilih: false });
    expect(gudangTerpilih([g("a")], null)).toEqual({ id: "a", tampilkanPemilih: false });
    expect(gudangTerpilih([g("a"), g("b")], null)).toEqual({ id: null, tampilkanPemilih: true });
    expect(gudangTerpilih([g("a"), g("b")], "b")).toEqual({ id: "b", tampilkanPemilih: true });
    // Pilihan lama yang tidak lagi ada di daftar (cakupan berubah) → harus memilih lagi.
    expect(gudangTerpilih([g("a"), g("b")], "x").id).toBeNull();
  });

  it("label Nonaktif; angka terikat/bebas (bebas negatif apa adanya, tanpa stok → —)", () => {
    expect(labelGudang(g("a"))).toBe("Gudang a (g-a)");
    expect(labelGudang(g("n", false))).toBe("Gudang n (g-n) — Nonaktif");
    expect(teksAngka(null, "pcs")).toBe("—");
    expect(teksAngka(-3, "pcs")).toBe("-3 pcs");
    expect(teksAngka(1200, "pcs")).toBe(`${(1200).toLocaleString("id-ID")} pcs`);
  });

  it("dialog konfirmasi: di bawah terikat → dialog; 409 server membawa angka terikat", () => {
    expect(diBawahTerikat(4, 5)).toBe(true);
    expect(diBawahTerikat(5, 5)).toBe(false);
    const e = new GalatAdmin(409, "STOK_DI_BAWAH_TERIKAT", "di bawah", [], {
      kode: "STOK_DI_BAWAH_TERIKAT",
      terikat: 7,
    });
    expect(terikatDariGalat(e)).toBe(7);
    expect(terikatDariGalat(new GalatAdmin(409, "KONFLIK", "x"))).toBeNull();
    expect(terikatDariGalat(new Error("x"))).toBeNull();
  });

  it("impor: terapkan hanya bila bisa diterapkan dan peringatan terikat dicentang", () => {
    const p = { bisaDiterapkan: true, perluKonfirmasi: true } as PratinjauImporStok;
    expect(bolehTerapkanStok(p, false)).toBe(false);
    expect(bolehTerapkanStok(p, true)).toBe(true);
    expect(bolehTerapkanStok({ ...p, bisaDiterapkan: false }, true)).toBe(false);
    expect(bolehTerapkanStok({ ...p, perluKonfirmasi: false }, false)).toBe(true);
  });

  it("menu: operasional_gudang hanya melihat Stok & Gudang + Picking & antar (bila punya cakupan); admin SEMUA per izin", () => {
    const izin = new Set(["stok.ubah", "pengiriman.lihat", "stok.impor"]);
    const terbatas = { jenis: "TERBATAS" as const, gudang: [{ id: "a", kode: "g-a", nama: "A" }] };
    const stok = { ke: "/admin/stok", izin: "stok.ubah" };
    const kirim = { ke: "/admin/pengiriman", izin: "pengiriman.lihat" };
    const log = { ke: "/admin/log", izin: null };
    expect(menuTerlihat(terbatas, stok, izin)).toBe(true);
    // T-080a: picking & antar kelas GUDANG → terlihat bagi admin gudang.
    expect(menuTerlihat(terbatas, kirim, izin)).toBe(true);
    expect(menuTerlihat(terbatas, log, izin)).toBe(false);
    expect(menuTerlihat({ jenis: "TERBATAS", gudang: [] }, stok, izin)).toBe(false);
    expect(menuTerlihat({ jenis: "SEMUA" }, kirim, izin)).toBe(true);
    expect(menuTerlihat({ jenis: "SEMUA" }, log, izin)).toBe(true);
    expect(menuTerlihat({ jenis: "SEMUA" }, stok, new Set())).toBe(false);
  });
});
