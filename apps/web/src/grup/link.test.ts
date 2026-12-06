import { describe, expect, it } from "vitest";
import {
  barisStatusAjakan,
  baseUrlPublik,
  dataBagikan,
  hariRelatif,
  jamSlot,
  jamWibDariIso,
  linkGrup,
  teksAjakan,
  teksAkhir,
  urlWhatsApp,
} from "./link";

// Domain FIKTIF (.invalid): kode web tidak boleh memuat domain produksi (TC-UI-44).
const ASAL = "https://asal.invalid";

describe("baseUrlPublik", () => {
  it("memakai env bila sah, membuang garis miring akhir", () => {
    expect(baseUrlPublik("https://contoh.invalid/", ASAL)).toBe("https://contoh.invalid");
    expect(baseUrlPublik("  https://contoh.invalid  ", ASAL)).toBe("https://contoh.invalid");
    expect(baseUrlPublik("https://contoh.invalid/toko/", ASAL)).toBe("https://contoh.invalid/toko");
  });

  it("cadangan origin bila kosong / tidak sah", () => {
    for (const v of [
      undefined,
      "",
      "   ",
      "bukan url",
      "javascript:alert(1)",
      "ftp://contoh.invalid",
      "https://u:p@contoh.invalid",
      "https://contoh.invalid/?x=1",
      "https://contoh.invalid/#a",
    ])
      expect(baseUrlPublik(v, `${ASAL}/`)).toBe(ASAL);
  });
});

describe("linkGrup", () => {
  it("memakai pathLink server bila bentuknya sah", () => {
    expect(linkGrup("https://contoh.invalid", "AB2CDE", "/g/AB2CDE")).toBe(
      "https://contoh.invalid/g/AB2CDE",
    );
  });
  it("menyusun dari kode bila pathLink kosong/aneh", () => {
    expect(linkGrup(ASAL, "AB2CDE")).toBe(`${ASAL}/g/AB2CDE`);
    expect(linkGrup(ASAL, "AB2CDE", "//jahat.invalid/g/AB2CDE")).toBe(`${ASAL}/g/AB2CDE`);
    expect(linkGrup(ASAL, "AB2CDE", "/g/AB2CDE?x=1")).toBe(`${ASAL}/g/AB2CDE`);
    expect(linkGrup(ASAL, "AB2CDE", "/g/AB2CDE?ref=a&b=1")).toBe(`${ASAL}/g/AB2CDE`);
    // pathLink untuk kode lain diabaikan.
    expect(linkGrup(ASAL, "AB2CDE", "/g/ZZ2CDE")).toBe(`${ASAL}/g/AB2CDE`);
  });
  it("kode tidak sah → null", () => {
    expect(linkGrup(ASAL, "ab2cde")).toBeNull();
    expect(linkGrup(ASAL, "AB0CDE")).toBeNull();
  });
});

describe("waktu WIB", () => {
  // 2026-12-01 10:00 WIB = 03:00 UTC
  const sekarang = Date.parse("2026-12-01T03:00:00Z");
  it("hariRelatif", () => {
    expect(hariRelatif("2026-12-01", sekarang)).toBe("hari ini");
    expect(hariRelatif("2026-12-02", sekarang)).toBe("besok");
    expect(hariRelatif("2026-12-03", sekarang)).toBe("Kamis, 3 Des");
    expect(hariRelatif("rusak", sekarang)).toBe("rusak");
  });
  it("hari berganti di tengah malam WIB, bukan UTC", () => {
    // 2026-12-01 23:30 WIB = 16:30 UTC → "besok" = 2 Des
    expect(hariRelatif("2026-12-02", Date.parse("2026-12-01T16:30:00Z"))).toBe("besok");
    // 2026-12-02 00:30 WIB = 2026-12-01 17:30 UTC → 2 Des = hari ini
    expect(hariRelatif("2026-12-02", Date.parse("2026-12-01T17:30:00Z"))).toBe("hari ini");
  });
  it("jam", () => {
    expect(jamSlot("09:00:00")).toBe("09.00");
    expect(jamSlot("13:30")).toBe("13.30");
    expect(jamWibDariIso("2026-12-01T13:00:00.000Z")).toBe("20.00");
    expect(jamWibDariIso("rusak")).toBe("—");
  });
});

describe("pesan ajakan WhatsApp", () => {
  const sekarang = Date.parse("2026-12-01T03:00:00Z");
  const slot = {
    tanggal: "2026-12-02",
    mulai: "09:00:00",
    selesai: "12:00:00",
    cutOffPada: "2026-12-01T13:00:00.000Z",
  };
  const link = "https://contoh.invalid/g/AB2CDE";

  it("baris status sesuai syarat (TC-UI-40)", () => {
    expect(barisStatusAjakan({ kurangAkun: 2, kurangRupiah: null, terpenuhi: false })).toBe(
      "Kurang 2 orang lagi biar semua dapat Harga Belanja Bareng.",
    );
    expect(barisStatusAjakan({ kurangAkun: 0, kurangRupiah: 5000, terpenuhi: false })).toMatch(
      /^Grup sudah terbuka/,
    );
    expect(barisStatusAjakan({ kurangAkun: 0, kurangRupiah: 0, terpenuhi: true })).toMatch(
      /sudah berlaku/,
    );
  });

  it("teks bawaan: tanpa Rp/Mitra/drop point/gratis, tanpa link, < 400 huruf (TC-UI-46)", () => {
    const t = teksAjakan({ kurangAkun: 1, kurangRupiah: 20000, terpenuhi: false }, slot, sekarang);
    expect(t).toBe(
      [
        "Yuk ikut Belanja Bareng di NEKAT!",
        "Kurang 1 orang lagi biar semua dapat Harga Belanja Bareng.",
        "Grup tutup hari ini 20.00 WIB, dikirim besok 09.00–12.00 WIB.",
        "Gabung dulu tanpa bayar, bayar setelah tagihan terbit.",
      ].join("\n"),
    );
    expect(t).not.toMatch(/Rp|Mitra|drop point|gratis|https?:/i);
    expect(t.length).toBeLessThan(400);
  });

  it("link muncul tepat sekali di baris terakhir (TC-UI-42, TC-UI-48)", () => {
    expect(teksAkhir("Halo\n\n", link)).toBe(`Halo\n${link}`);
    expect(teksAkhir("", link)).toBe(link);
    expect(teksAkhir(`Ikut ya ${link} cepat`, link)).toBe(`Ikut ya  cepat\n${link}`);
    const url = urlWhatsApp("Halo", link);
    expect(url.startsWith("https://wa.me/?text=")).toBe(true);
    const teks = decodeURIComponent(url.slice("https://wa.me/?text=".length));
    expect(teks.split(link).length - 1).toBe(1);
    expect(teks.endsWith(link)).toBe(true);
  });

  it("ref opaque dari server dipertahankan persis sampai URL wa.me (TC-UI-41)", () => {
    // Server menyusun pathLink (+ ?ref F-22); klien hanya menambah base URL dari konfigurasi.
    const l = linkGrup("https://contoh.invalid", "AB22CD", "/g/AB22CD?ref=x9");
    expect(l).toBe("https://contoh.invalid/g/AB22CD?ref=x9");
    const url = urlWhatsApp("Yuk", l ?? "");
    expect(url).toBe(
      `https://wa.me/?text=${encodeURIComponent("Yuk\nhttps://contoh.invalid/g/AB22CD?ref=x9")}`,
    );
    // `?` & `=` milik link ter-encode di dalam parameter text, tidak bocor jadi parameter wa.me.
    expect(url).not.toContain("?ref=");
  });

  it("Web Share: link hanya di url (TC-UI-49)", () => {
    const d = dataBagikan(`Yuk ikut ${link}`, link);
    expect(d.url).toBe(link);
    expect(d.text).not.toContain(link);
  });
});
