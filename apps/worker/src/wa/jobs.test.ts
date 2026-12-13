// Pendaftaran job WA (T-035, T-010 §4.1–§4.2): antrean & policy, dua jadwal J-03 dengan `key` berbeda
// (TC-NJ-42) dan jadwal harian ber-`tz: Asia/Jakarta` + `missed: once` (TC-NJ-24/41).
import { describe, expect, it } from "vitest";
import { barisLogPengirimWa } from "./log.js";
import { ANTREAN_WA, daftarkanJobWa, modePengingatDariData } from "./jobs.js";

describe("daftarkanJobWa", () => {
  it("membuat antrean + jadwal dan meneruskan mode J-03", async () => {
    const dibuat: [string, Record<string, unknown>][] = [];
    const jadwal: [string, string, unknown, Record<string, unknown> | undefined][] = [];
    const pekerja = new Map<string, (j: { data: unknown }[]) => Promise<void>>();
    const boss = {
      getQueue: () => Promise.resolve(null),
      createQueue: (n: string, o: Record<string, unknown>) => {
        dibuat.push([n, o]);
        return Promise.resolve();
      },
      schedule: (n: string, c: string, d?: unknown, o?: Record<string, unknown>) => {
        jadwal.push([n, c, d, o]);
        return Promise.resolve();
      },
      work: (n: string, f: (j: { data: unknown }[]) => Promise<void>) => {
        pekerja.set(n, f);
        return Promise.resolve("id");
      },
    };
    const mode: string[] = [];
    await daftarkanJobWa(boss as never, {
      kirim: () => Promise.resolve(),
      pengingatGrup: (m) => {
        mode.push(m);
        return Promise.resolve();
      },
      pengingatBayar: () => Promise.resolve(),
    });
    expect(dibuat.find(([n]) => n === ANTREAN_WA.kirim)?.[1]).toMatchObject({ policy: "stately" });
    const j03 = jadwal.filter(([n]) => n === ANTREAN_WA.pengingatGrup);
    expect(j03.map(([, c, , o]) => [c, o?.["key"]])).toEqual([
      ["*/5 * * * *", "sapu-5mnt"],
      ["7 10 * * *", "harian"],
    ]);
    expect(j03[1]?.[3]).toMatchObject({ tz: "Asia/Jakarta", missed: "once" });
    expect(jadwal.find(([n]) => n === ANTREAN_WA.pengingatBayar)?.[1]).toBe("* * * * *");
    await pekerja.get(ANTREAN_WA.pengingatGrup)?.([{ data: { mode: "harian" } }, { data: null }]);
    expect(mode).toEqual(["harian", "sapu"]);
    expect(modePengingatDariData({ mode: "lain" })).toBe("sapu");
  });

  it("baris log hanya kode/id/template (tanpa field lain)", () => {
    const b = JSON.parse(
      barisLogPengirimWa({
        kode: "WA_GAGAL",
        outboxId: "x",
        template: "t_v1",
        kelas: "TEMPLATE",
        alert: "WA_TEMPLATE",
      }),
    ) as Record<string, unknown>;
    expect(Object.keys(b).sort()).toEqual([
      "alert",
      "job",
      "kelas",
      "kode",
      "kodeAlert",
      "outboxId",
      "template",
    ]);
  });
});
