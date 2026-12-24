// Unit tes job harian timpaan di bawah modal Gudang (T-059): pendaftaran cron WIB + missed once, alert sekali per
// hari WIB berisi jumlah & ID (tanpa nominal), tanpa temuan → tanpa alert.
import type { HasilTimpaanDiBawahModal, RepoTimpaanModal } from "@nekat/db";
import type { PermintaanAlert } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import {
  ANTREAN_CEK_TIMPAAN,
  CRON_CEK_TIMPAAN,
  daftarkanJobCekTimpaan,
  jalankanCekTimpaan,
  MAKS_ID_ALERT_TIMPAAN,
} from "./timpaan.js";

const repoDari = (h: HasilTimpaanDiBawahModal, batasDiminta: number[] = []): RepoTimpaanModal => ({
  timpaanDiBawahModalGudang: (batas) => {
    batasDiminta.push(batas);
    return Promise.resolve(h);
  },
});

describe("daftarkanJobCekTimpaan", () => {
  it("antrean singleton + jadwal harian WIB missed once (menit bukan :00); satu batch job → satu cek", async () => {
    const dibuat: [string, Record<string, unknown>][] = [];
    const jadwal: unknown[][] = [];
    let pekerja: ((j: unknown[]) => Promise<void>) | null = null;
    const boss = {
      getQueue: () => Promise.resolve(null),
      createQueue: (n: string, o: Record<string, unknown>) => {
        dibuat.push([n, o]);
        return Promise.resolve();
      },
      schedule: (...a: unknown[]) => {
        jadwal.push(a);
        return Promise.resolve();
      },
      work: (_n: string, f: (j: unknown[]) => Promise<void>) => {
        pekerja = f;
        return Promise.resolve("id");
      },
    };
    let n = 0;
    await daftarkanJobCekTimpaan(boss as never, () => {
      n++;
      return Promise.resolve();
    });
    expect(dibuat).toEqual([
      [ANTREAN_CEK_TIMPAAN, expect.objectContaining({ policy: "singleton" })],
    ]);
    expect(jadwal).toEqual([
      [ANTREAN_CEK_TIMPAAN, CRON_CEK_TIMPAAN, null, { tz: "Asia/Jakarta", missed: "once" }],
    ]);
    expect(CRON_CEK_TIMPAAN.startsWith("0 ")).toBe(false);
    const kerjakan = pekerja as unknown as (j: unknown[]) => Promise<void>;
    await kerjakan([{}, {}]);
    expect(n).toBe(1);
    await kerjakan([]);
    expect(n).toBe(1);
  });
});

describe("jalankanCekTimpaan", () => {
  // 23.30 UTC = 06.30 WIB keesokan harinya → tanggal WIB 2026-12-25.
  const JAM = new Date("2026-12-24T23:30:00Z");

  it("tidak ada timpaan di bawah modal → tanpa alert", async () => {
    const alert: PermintaanAlert[] = [];
    const h = await jalankanCekTimpaan({
      repo: repoDari({ jumlah: 0, satuanJualIds: [] }),
      alert: (a) => {
        alert.push(a);
        return Promise.resolve(true);
      },
      jam: () => JAM,
    });
    expect(h).toEqual({ tanggal: "2026-12-25", jumlah: 0, alertBaru: false });
    expect(alert).toEqual([]);
  });

  it("ada temuan → satu alert per hari WIB berisi jumlah + ID (terpotong ditandai); tanpa nominal", async () => {
    const batas: number[] = [];
    const alert: PermintaanAlert[] = [];
    const h = await jalankanCekTimpaan({
      repo: repoDari({ jumlah: 3, satuanJualIds: ["a", "b"] }, batas),
      alert: (a) => {
        alert.push(a);
        return Promise.resolve(true);
      },
      jam: () => JAM,
    });
    expect(batas).toEqual([MAKS_ID_ALERT_TIMPAAN]);
    expect(h).toEqual({ tanggal: "2026-12-25", jumlah: 3, alertBaru: true });
    expect(alert).toEqual([
      {
        kode: "TIMPAAN_DI_BAWAH_MODAL_GUDANG",
        refJenis: "timpaan",
        ref: "2026-12-25",
        jendela: "2026-12-25",
        data: { jumlah: 3, satuanJualIds: "a,b", terpotong: true },
      },
    ]);
  });

  it("alert hari yang sama sudah tercatat → alertBaru false (pencatat dedup)", async () => {
    const h = await jalankanCekTimpaan({
      repo: repoDari({ jumlah: 1, satuanJualIds: ["a"] }),
      alert: () => Promise.resolve(false),
      jam: () => JAM,
    });
    expect(h.alertBaru).toBe(false);
  });
});
