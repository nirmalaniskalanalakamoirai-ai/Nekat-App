import { describe, expect, it } from "vitest";
import { bacaDitutupPada, deteksiIos, JEDA_DITUTUP_MS, modeAjakan } from "./pasang-logika";

const T0 = Date.parse("2026-12-01T03:00:00Z");
const dasar = { terpasang: false, ditutupPada: null, sekarang: T0, adaPrompt: false, ios: false };

describe("ajakan Tambah ke layar utama", () => {
  it("Android dengan beforeinstallprompt → tombol Pasang", () => {
    expect(modeAjakan({ ...dasar, adaPrompt: true })).toBe("PROMPT");
  });
  it("iOS tanpa prompt → petunjuk manual", () => {
    expect(modeAjakan({ ...dasar, ios: true })).toBe("PETUNJUK_IOS");
  });
  it("tanpa prompt & bukan iOS → tidak tampil", () => {
    expect(modeAjakan(dasar)).toBeNull();
  });
  it("sudah terpasang → tidak tampil", () => {
    expect(modeAjakan({ ...dasar, adaPrompt: true, terpasang: true })).toBeNull();
  });
  it("ditutup: diam 7 hari, lalu boleh muncul lagi", () => {
    const k = { ...dasar, adaPrompt: true };
    expect(modeAjakan({ ...k, ditutupPada: T0 - 1000 })).toBeNull();
    expect(modeAjakan({ ...k, ditutupPada: T0 - JEDA_DITUTUP_MS - 1 })).toBe("PROMPT");
    // Jam HP mundur (ditutup "di masa depan") tidak membuat ajakan hilang selamanya.
    expect(modeAjakan({ ...k, ditutupPada: T0 + 60_000 })).toBe("PROMPT");
  });
  it("membaca nilai localStorage dengan aman", () => {
    expect(bacaDitutupPada(String(T0))).toBe(T0);
    expect(bacaDitutupPada(null)).toBeNull();
    expect(bacaDitutupPada("abc")).toBeNull();
    expect(bacaDitutupPada("-5")).toBeNull();
    expect(bacaDitutupPada("0")).toBeNull();
  });
  it("deteksi iOS termasuk iPadOS yang mengaku Macintosh", () => {
    expect(deteksiIos("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", 5)).toBe(true);
    expect(deteksiIos("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 5)).toBe(true);
    expect(deteksiIos("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", 0)).toBe(false);
    expect(deteksiIos("Mozilla/5.0 (Linux; Android 13; SM-A045F)", 5)).toBe(false);
  });
});
