// Unit tes pendaftaran antrean pembayaran (T-030) dengan pg-boss tiruan + jendela tanggal WIB.
import { describe, expect, it } from "vitest";
import {
  ANTREAN_PEMBAYARAN,
  CRON_REKONSILIASI,
  daftarkanJobPembayaran,
  idPembayaranDariData,
  pengirimCek,
} from "./jobs.js";
import { jendelaWib } from "./rekonsiliasi.js";

const ID = "0193a1b2-c3d4-7e5f-8a9b-000000000001";

function bossTiruan() {
  const antrean: Record<string, unknown> = {};
  const jadwal: { nama: string; cron: string; opsi: unknown }[] = [];
  const pekerja: Record<string, (jobs: { data: unknown }[]) => Promise<unknown>> = {};
  const kirim: { nama: string; data: unknown; opsi: unknown }[] = [];
  const boss = {
    getQueue: (n: string) => Promise.resolve(antrean[n] === undefined ? null : ({} as never)),
    createQueue: (n: string, o: unknown) => {
      antrean[n] = o;
      return Promise.resolve();
    },
    schedule: (nama: string, cron: string, _d: unknown, opsi?: unknown) => {
      jadwal.push({ nama, cron, opsi });
      return Promise.resolve();
    },
    work: (nama: string, h: (jobs: { data: unknown }[]) => Promise<unknown>) => {
      pekerja[nama] = h;
      return Promise.resolve("id");
    },
    send: (nama: string, data: unknown, opsi: unknown) => {
      kirim.push({ nama, data, opsi });
      return Promise.resolve(null);
    },
  };
  return { boss, antrean, jadwal, pekerja, kirim };
}

describe("daftarkanJobPembayaran", () => {
  it("J-13 stately + retry backoff; sapu per menit; J-12 03.17 WIB missed once", async () => {
    const t = bossTiruan();
    const dicek: string[] = [];
    await daftarkanJobPembayaran(t.boss as never, {
      cek: (id) => {
        dicek.push(id);
        return Promise.resolve();
      },
      sapuCek: () => Promise.resolve(),
      rekonsiliasi: () => Promise.resolve(),
    });
    expect(t.antrean[ANTREAN_PEMBAYARAN.cek]).toMatchObject({
      policy: "stately",
      retryLimit: 6,
      retryDelay: 30,
      retryBackoff: true,
    });
    expect(t.antrean[ANTREAN_PEMBAYARAN.sapuCek]).toMatchObject({ policy: "singleton" });
    expect(t.jadwal).toContainEqual({
      nama: ANTREAN_PEMBAYARAN.rekonsiliasi,
      cron: CRON_REKONSILIASI,
      opsi: { tz: "Asia/Jakarta", missed: "once" },
    });
    await t.pekerja[ANTREAN_PEMBAYARAN.cek]?.([{ data: { pembayaranId: ID } }, { data: { x: 1 } }]);
    expect(dicek).toEqual([ID]);
  });

  it("pengirim cek memakai singletonKey cek:{pembayaran_id}", async () => {
    const t = bossTiruan();
    await pengirimCek(t.boss as never)(ID);
    expect(t.kirim).toEqual([
      {
        nama: ANTREAN_PEMBAYARAN.cek,
        data: { pembayaranId: ID },
        opsi: { singletonKey: `cek:${ID}` },
      },
    ]);
    expect(idPembayaranDariData({ pembayaranId: ID.toUpperCase() })).toBe(ID);
    expect(idPembayaranDariData({ pembayaranId: "x" })).toBeNull();
    expect(idPembayaranDariData(null)).toBeNull();
  });
});

describe("jendelaWib", () => {
  it("kemarin menurut WIB walau UTC masih hari sebelumnya; tanggal eksplisit", () => {
    // 2026-12-01 20:30 UTC = 2026-12-02 03:30 WIB → kemarin WIB = 2026-12-01.
    const j = jendelaWib(new Date("2026-12-01T20:30:00Z"));
    expect(j.tanggal).toBe("2026-12-01");
    expect(j.mulai.toISOString()).toBe("2026-11-30T17:00:00.000Z");
    expect(j.akhir.toISOString()).toBe("2026-12-01T17:00:00.000Z");
    expect(jendelaWib(new Date(), "2026-01-31").mulai.toISOString()).toBe(
      "2026-01-30T17:00:00.000Z",
    );
  });
});
