// T-078a TC-MG-021: drift config/lokasi.json ↔ DB → alert LOKASI_BELUM_DISINKRON sekali per hari WIB, tanpa koordinat.
// Unit (tanpa DB) + integrasi PostgreSQL nyata bila DATABASE_URL_TEST diisi. Koordinat UJI fiktif.
import { randomBytes } from "node:crypto";
import {
  bacaStatusLokasiDb,
  buatDb,
  buatPencatatAlert,
  jalankanMigrasi,
  rencanakanSinkronLokasi,
  sinkronLokasi,
  tutupDb,
  type Db,
} from "@nekat/db";
import { bacaKonfigLokasi, type KonfigLokasi } from "@nekat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CRON_DRIFT_LOKASI,
  daftarkanJobDriftLokasi,
  hitungLangkahDrift,
  jalankanCekDriftLokasi,
} from "./drift.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

const konfig = (zonaB = true): KonfigLokasi =>
  bacaKonfigLokasi({
    versi: 1,
    uji: true,
    gudang: [
      { kode: "g-a", nama: "Gudang A", jenis: "PUSAT", lat: -6.2, lng: 106.6 },
      { kode: "g-b", nama: "Gudang B", jenis: "CABANG", lat: -6.2, lng: 106.7 },
    ],
    zona: [
      {
        kode: "z-a",
        namaKelurahan: "A",
        gudang: "g-a",
        dropPoint: [{ kode: "dp-a", nama: "DP A", lat: -6.2, lng: 106.6, radiusMeter: 2000 }],
      },
      ...(zonaB
        ? [
            {
              kode: "z-b",
              namaKelurahan: "B",
              gudang: "g-b",
              dropPoint: [{ kode: "dp-b", nama: "DP B", lat: -6.2, lng: 106.7, radiusMeter: 2000 }],
            },
          ]
        : []),
    ],
  });

describe("drift lokasi (unit)", () => {
  it("hitungan langkah per jenis:aksi; tanpa selisih → tanpa alert", async () => {
    const r = rencanakanSinkronLokasi(
      konfig(),
      { gudang: [], zona: [], dropPoint: [] },
      {
        multiGudangAktif: true,
      },
    );
    expect(hitungLangkahDrift(r)).toEqual({
      "drop_point:TAMBAH": 2,
      "gudang:TAMBAH": 2,
      "zona:TAMBAH": 2,
    });
    let dipanggil = 0;
    const h = await jalankanCekDriftLokasi({
      rencana: () => Promise.resolve(null),
      alert: () => {
        dipanggil++;
        return Promise.resolve(true);
      },
    });
    expect(h).toMatchObject({ langkah: 0, konflik: 0, alertBaru: false });
    expect(dipanggil).toBe(0);
  });

  it("jadwal harian WIB, singleton", async () => {
    const jadwal: string[] = [];
    await daftarkanJobDriftLokasi(
      {
        getQueue: () => Promise.resolve(null),
        createQueue: () => Promise.resolve(),
        schedule: (n: string, c: string, _d: unknown, o?: { tz?: string }) => {
          jadwal.push(`${n}@${c}@${o?.tz ?? ""}`);
          return Promise.resolve();
        },
        work: () => Promise.resolve("w"),
      },
      () => Promise.resolve(),
    );
    expect(jadwal).toEqual([`lokasi-belum-disinkron@${CRON_DRIFT_LOKASI}@Asia/Jakarta`]);
  });
});

describe.skipIf(!URL_ADMIN)("TC-MG-021 drift lokasi (PostgreSQL nyata)", () => {
  let db: Db;
  const namaDb = `nekat_uji_drift_${randomBytes(4).toString("hex")}`;

  beforeAll(async () => {
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`CREATE DATABASE ${namaDb}`);
    await tutupDb(a);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await sinkronLokasi(db, konfig(false), { izinkanUji: true, multiGudangAktif: true });
  });

  afterAll(async () => {
    await tutupDb(db);
    const a = buatDb(URL_ADMIN ?? "");
    await a.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    await tutupDb(a);
  });

  it("selisih → satu alert per hari WIB (hitungan saja); ulang di hari sama → tidak baru; hari berikut → baru; sesuai → tanpa alert", async () => {
    const alert = buatPencatatAlert(db);
    const cek = (k: KonfigLokasi, jam: Date) =>
      jalankanCekDriftLokasi({
        rencana: async () =>
          rencanakanSinkronLokasi(k, await bacaStatusLokasiDb(db), { multiGudangAktif: true }),
        alert,
        jam: () => jam,
      });
    const hari1 = new Date("2026-12-28T01:00:00Z");
    const a = await cek(konfig(), hari1);
    expect(a).toMatchObject({ tanggal: "2026-12-28", langkah: 2, konflik: 0, alertBaru: true });
    expect((await cek(konfig(), new Date("2026-12-28T10:00:00Z"))).alertBaru).toBe(false);
    expect((await cek(konfig(), new Date("2026-12-29T01:00:00Z"))).alertBaru).toBe(true);
    const log = (
      await db.$client.query<{ data: Record<string, unknown> }>(
        `SELECT data FROM log_audit WHERE jenis = 'ALERT_LOKASI_BELUM_DISINKRON' ORDER BY id`,
      )
    ).rows;
    expect(log).toHaveLength(2);
    expect(log[0]?.data).toMatchObject({
      langkah: 2,
      konflik: 0,
      "langkah_zona:TAMBAH": 1,
      "langkah_drop_point:TAMBAH": 1,
    });
    expect(JSON.stringify(log)).not.toMatch(/106\.|-6\.2|DP B/);
    // Config = DB → tanpa alert.
    expect(await cek(konfig(false), new Date("2026-12-30T01:00:00Z"))).toMatchObject({
      langkah: 0,
      alertBaru: false,
    });
  });
});
