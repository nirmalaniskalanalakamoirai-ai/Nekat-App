import { PgBoss } from "pg-boss";
import { describe, expect, it } from "vitest";
import { bacaKonfigurasi } from "./config.js";
import { buatWorker } from "./worker.js";

// Nilai uji non-rahasia; tidak ada koneksi DB yang dibuka di tes ini.
const URL_UJI = "postgres://pengguna_uji@localhost:5432/nekat_uji";

describe("konfigurasi worker", () => {
  it("menolak DATABASE_URL kosong tanpa membocorkan nilai", () => {
    expect(() => bacaKonfigurasi({ NODE_ENV: "test" })).toThrow(
      "Konfigurasi worker tidak valid: DATABASE_URL",
    );
    expect(() =>
      bacaKonfigurasi({ NODE_ENV: "test", DATABASE_URL: "mysql://rahasia@x/y" }),
    ).toThrow(/^Konfigurasi worker tidak valid: DATABASE_URL$/);
  });

  it("menerima URL postgres; inventory bawaan local", () => {
    const k = bacaKonfigurasi({ NODE_ENV: "test", DATABASE_URL: URL_UJI });
    expect(k.databaseUrl).toBe(URL_UJI);
    expect(k.inventory.sumber).toBe("local");
    expect(k.pembayaran.gateway).toBe("nonaktif");
  });

  it("pagar pembayaran sama dengan API (T-030): NODE_ENV wajib; token callback TIDAK dibaca worker", () => {
    expect(() => bacaKonfigurasi({ DATABASE_URL: URL_UJI })).toThrow(
      /^Konfigurasi worker tidak valid: NODE_ENV$/,
    );
    expect(() =>
      bacaKonfigurasi({
        NODE_ENV: "production",
        DATABASE_URL: URL_UJI,
        PEMBAYARAN_GATEWAY: "xendit",
        PEMBAYARAN_NAMA_MERCHANT: "PT Uji Merchant",
        XENDIT_SECRET_KEY: "xnd_development_" + "x".repeat(20),
      }),
    ).toThrow(/^Konfigurasi worker tidak valid: XENDIT_SECRET_KEY$/);
    const k = bacaKonfigurasi({
      NODE_ENV: "test",
      DATABASE_URL: URL_UJI,
      PEMBAYARAN_GATEWAY: "xendit",
      PEMBAYARAN_NAMA_MERCHANT: "PT Uji Merchant",
      XENDIT_SECRET_KEY: "xnd_development_" + "x".repeat(20),
      // Diabaikan (bahkan bila rusak): worker tidak memegang token.
      XENDIT_CALLBACK_TOKEN: "rusak",
    });
    expect(k.pembayaran.gateway).toBe("xendit");
    expect(k.pembayaran.ambilTokenCallback).toBeNull();
  });

  it("menolak INVENTORY_SOURCE tidak dikenal, menyebut nama variabel saja", () => {
    expect(() =>
      bacaKonfigurasi({
        NODE_ENV: "test",
        DATABASE_URL: "mysql://rahasia@x/y",
        INVENTORY_SOURCE: "rahasia-xyz",
      }),
    ).toThrow(/^Konfigurasi worker tidak valid: DATABASE_URL, INVENTORY_SOURCE$/);
  });
});

describe("buatWorker", () => {
  it("membuat instans pg-boss tanpa menyambung ke database", () => {
    const boss = buatWorker({ databaseUrl: URL_UJI });
    expect(boss).toBeInstanceOf(PgBoss);
  });
});
