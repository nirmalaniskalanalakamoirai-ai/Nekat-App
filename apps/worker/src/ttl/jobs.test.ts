// Unit tes pendaftaran antrean J-01 & alert CUTOFF_TERTAHAN (T-033a) dengan pg-boss tiruan + env worker.
import { describe, expect, it } from "vitest";
import { bacaKonfigurasi } from "../config.js";
import {
  ANTREAN_TTL,
  daftarkanJobAlertTertahan,
  daftarkanJobTtl,
  idInvoiceDariData,
  OPSI_ANTREAN_TTL,
  pengirimTtl,
} from "./jobs.js";

const ID = "0193a1b2-c3d4-7e5f-8a9b-000000000001";
const URL_UJI = "postgres://pengguna_uji@localhost:5432/nekat_uji";

function bossTiruan() {
  const antrean: Record<string, unknown> = {};
  const jadwal: { nama: string; cron: string }[] = [];
  const pekerja: Record<string, (jobs: { data: unknown }[]) => Promise<unknown>> = {};
  const kirim: { nama: string; data: unknown; opsi: unknown }[] = [];
  const boss = {
    getQueue: (n: string) => Promise.resolve(antrean[n] === undefined ? null : ({} as never)),
    createQueue: (n: string, o: unknown) => {
      antrean[n] = o;
      return Promise.resolve();
    },
    schedule: (nama: string, cron: string) => {
      jadwal.push({ nama, cron });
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

describe("antrean J-01 (T-010 §4.2)", () => {
  it("tagihan-ttl stately + retry 5× backoff 30 dtk + batas 120 dtk; sapu & alert tiap menit (singleton)", async () => {
    const t = bossTiruan();
    const diproses: string[] = [];
    let sapu = 0;
    await daftarkanJobTtl(t.boss as never, {
      proses: (id) => {
        diproses.push(id);
        return Promise.resolve();
      },
      sapu: () => {
        sapu++;
        return Promise.resolve();
      },
    });
    let alert = 0;
    await daftarkanJobAlertTertahan(t.boss as never, () => {
      alert++;
      return Promise.resolve();
    });
    expect(t.antrean[ANTREAN_TTL.proses]).toEqual(OPSI_ANTREAN_TTL);
    expect(OPSI_ANTREAN_TTL).toMatchObject({
      policy: "stately",
      retryLimit: 5,
      retryDelay: 30,
      retryBackoff: true,
      expireInSeconds: 120,
    });
    expect(t.antrean[ANTREAN_TTL.sapu]).toEqual({ policy: "singleton" });
    expect(t.antrean[ANTREAN_TTL.alertTertahan]).toEqual({ policy: "singleton" });
    expect(t.jadwal).toEqual([
      { nama: ANTREAN_TTL.sapu, cron: "* * * * *" },
      { nama: ANTREAN_TTL.alertTertahan, cron: "* * * * *" },
    ]);
    await t.pekerja[ANTREAN_TTL.proses]?.([{ data: { invoiceId: ID } }, { data: { x: 1 } }]);
    await t.pekerja[ANTREAN_TTL.sapu]?.([]);
    await t.pekerja[ANTREAN_TTL.alertTertahan]?.([]);
    expect(diproses).toEqual([ID]);
    expect(sapu).toBe(1);
    expect(alert).toBe(1);
  });

  it("pengirim memakai singletonKey ttl:{invoice_id}; data rusak ditolak", async () => {
    const t = bossTiruan();
    await pengirimTtl(t.boss as never)(ID);
    expect(t.kirim).toEqual([
      { nama: ANTREAN_TTL.proses, data: { invoiceId: ID }, opsi: { singletonKey: `ttl:${ID}` } },
    ]);
    expect(idInvoiceDariData({ invoiceId: ID.toUpperCase() })).toBe(ID);
    expect(idInvoiceDariData({ invoiceId: "x" })).toBeNull();
    expect(idInvoiceDariData("x")).toBeNull();
  });
});

describe("env alert CUTOFF_TERTAHAN", () => {
  it("bawaan 5 & 60 menit; nilai sah dibaca; rusak → hanya nama variabel", () => {
    const k = bacaKonfigurasi({ NODE_ENV: "test", DATABASE_URL: URL_UJI });
    expect(k.cutoffTertahan).toEqual({ batasMenit: 5, jendelaMenit: 60 });
    expect(
      bacaKonfigurasi({
        NODE_ENV: "test",
        DATABASE_URL: URL_UJI,
        CUTOFF_TERTAHAN_MENIT: "10",
        CUTOFF_TERTAHAN_JENDELA_MENIT: " 30 ",
      }).cutoffTertahan,
    ).toEqual({ batasMenit: 10, jendelaMenit: 30 });
    for (const [nama, nilai] of [
      ["CUTOFF_TERTAHAN_MENIT", "0"],
      ["CUTOFF_TERTAHAN_MENIT", "abc"],
      ["CUTOFF_TERTAHAN_JENDELA_MENIT", "1441"],
      ["CUTOFF_TERTAHAN_JENDELA_MENIT", "-5"],
    ] as const) {
      expect(() =>
        bacaKonfigurasi({ NODE_ENV: "test", DATABASE_URL: URL_UJI, [nama]: nilai }),
      ).toThrow(new RegExp(`^Konfigurasi worker tidak valid: ${nama}$`));
    }
  });
});
