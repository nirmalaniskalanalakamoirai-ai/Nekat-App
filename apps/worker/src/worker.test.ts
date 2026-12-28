import { PgBoss } from "pg-boss";
import { describe, expect, it } from "vitest";
import { bacaKonfigurasi } from "./config.js";
import { ANTREAN_TERBIT_OTOMATIS, buatWorker, daftarkanJobTerbitOtomatis } from "./worker.js";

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

describe("T-069 J-04 terbit otomatis: konfigurasi & antrean", () => {
  it("bawaan: maks 60 dtk (N-07), config lokasi bawaan, tanpa kunci versi harga = J-04 tidak aktif", () => {
    const k = bacaKonfigurasi({ NODE_ENV: "test", DATABASE_URL: URL_UJI });
    expect(k.terbitOtomatis).toEqual({
      maksDetik: 60,
      lokasiConfig: "config/lokasi.json",
      versiHargaKunci: null,
      versiHargaKunciTidakSah: false,
    });
  });

  it("nilai rusak ditolak dengan nama variabel saja (tanpa nilai)", () => {
    expect(() =>
      bacaKonfigurasi({
        NODE_ENV: "test",
        DATABASE_URL: URL_UJI,
        TERBIT_OTOMATIS_MAKS_DETIK: "5",
      }),
    ).toThrow(/^Konfigurasi worker tidak valid: TERBIT_OTOMATIS_MAKS_DETIK$/);
    // VERSI_HARGA_KUNCI tidak sah (validasi sama dengan API: 32–512) → hanya J-04 nonaktif, worker tetap jalan.
    for (const rusak of ["pendek-rahasia", "k".repeat(31), "k".repeat(513), " ".repeat(10)]) {
      const r = bacaKonfigurasi({
        NODE_ENV: "test",
        DATABASE_URL: URL_UJI,
        VERSI_HARGA_KUNCI: rusak,
      });
      expect(r.terbitOtomatis.versiHargaKunci).toBeNull();
      expect(r.terbitOtomatis.versiHargaKunciTidakSah).toBe(true);
    }
    expect(
      bacaKonfigurasi({
        NODE_ENV: "test",
        DATABASE_URL: URL_UJI,
        VERSI_HARGA_KUNCI: "k".repeat(512),
      }).terbitOtomatis.versiHargaKunci,
    ).toBe("k".repeat(512));
    const k = bacaKonfigurasi({
      NODE_ENV: "test",
      DATABASE_URL: URL_UJI,
      VERSI_HARGA_KUNCI: "k".repeat(32),
      TERBIT_OTOMATIS_MAKS_DETIK: "90",
    });
    expect(k.terbitOtomatis.versiHargaKunci).toBe("k".repeat(32));
    expect(k.terbitOtomatis.maksDetik).toBe(90);
  });

  it("antrean grup-batas-terbit singleton, tiap menit", async () => {
    const jejak: unknown[] = [];
    await daftarkanJobTerbitOtomatis(
      {
        getQueue: () => Promise.resolve(null),
        createQueue: (nama: string, o: unknown) => {
          jejak.push(["create", nama, o]);
          return Promise.resolve();
        },
        schedule: (nama: string, cron: string) => {
          jejak.push(["schedule", nama, cron]);
          return Promise.resolve();
        },
        work: (nama: string) => {
          jejak.push(["work", nama]);
          return Promise.resolve("id");
        },
      },
      () => Promise.resolve(),
    );
    expect(ANTREAN_TERBIT_OTOMATIS).toBe("grup-batas-terbit");
    expect(jejak).toEqual([
      ["create", "grup-batas-terbit", { policy: "singleton" }],
      ["schedule", "grup-batas-terbit", "* * * * *"],
      ["work", "grup-batas-terbit"],
    ]);
  });
});

describe("buatWorker", () => {
  it("membuat instans pg-boss tanpa menyambung ke database", () => {
    const boss = buatWorker({ databaseUrl: URL_UJI });
    expect(boss).toBeInstanceOf(PgBoss);
  });
});
