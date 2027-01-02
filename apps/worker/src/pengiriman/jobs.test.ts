import type { RepoPengirimanWorker } from "@nekat/db";
import type { PermintaanAlert } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import {
  jalankanAlertPicking,
  jalankanDaftarAntar,
  jalankanPesananIndividuSiap,
  type PeristiwaPengiriman,
} from "./jobs.js";

const MULAI = new Date("2030-01-02T02:00:00Z");

function repoPalsu(o: Partial<RepoPengirimanWorker> = {}): RepoPengirimanWorker {
  return {
    slotCalonDaftarAntar: () => Promise.resolve([]),
    bangunDaftarAntar: () => Promise.resolve(null),
    pickingBelumTerkirim: () => Promise.resolve([]),
    ...o,
  };
}

describe("jalankanDaftarAntar (J-08)", () => {
  it("menunggu picking yang masih diulang; slot lain tetap jalan; galat dihitung, alert per versi", async () => {
    const dibangun: string[] = [];
    const alert: PermintaanAlert[] = [];
    const catat: PeristiwaPengiriman[] = [];
    const repo = repoPalsu({
      slotCalonDaftarAntar: () =>
        Promise.resolve([
          {
            slotId: "s-tunggu",
            gudangId: "g-a",
            kodeGudang: "g-a",
            statusSlot: "DITUTUP",
            mulaiSlot: MULAI,
            menitSiapPicking: null,
            pickingMenunggu: 1,
          },
          {
            slotId: "s-galat",
            gudangId: "g-a",
            kodeGudang: "g-a",
            statusSlot: "DITUTUP",
            mulaiSlot: MULAI,
            menitSiapPicking: null,
            pickingMenunggu: 0,
          },
          {
            slotId: "s-ok",
            gudangId: "g-a",
            kodeGudang: "g-a",
            statusSlot: "DITUTUP",
            mulaiSlot: MULAI,
            menitSiapPicking: null,
            pickingMenunggu: 0,
          },
          {
            slotId: "s-sama",
            gudangId: "g-a",
            kodeGudang: "g-a",
            statusSlot: "DITUTUP",
            mulaiSlot: MULAI,
            menitSiapPicking: null,
            pickingMenunggu: 0,
          },
        ]),
      bangunDaftarAntar: (slotId) => {
        dibangun.push(slotId);
        if (slotId === "s-galat") return Promise.reject(new Error("db putus"));
        if (slotId === "s-sama") return Promise.resolve(null);
        return Promise.resolve({ versi: 3, paket: 5 });
      },
    });
    const h = await jalankanDaftarAntar({
      repo,
      alert: (a) => {
        alert.push(a);
        return Promise.resolve(true);
      },
      sekarang: () => new Date(MULAI.getTime() - 3_600_000),
      catat: (p) => catat.push(p),
    });
    expect(dibangun).toEqual(["s-galat", "s-ok", "s-sama"]);
    expect(h).toEqual({ dibuat: 1, galat: 1 });
    expect(alert).toEqual([
      {
        kode: "DAFTAR_ANTAR_SIAP",
        refJenis: "slot",
        ref: "s-ok",
        jendela: "v3",
        data: { versi: 3, paket: 5, gudang: "g-a" },
      },
    ]);
    expect(catat.map((c) => c.kode)).toEqual(["DAFTAR_ANTAR_GALAT", "DAFTAR_ANTAR_DIBUAT"]);
  });
});

describe("jalankanAlertPicking (J-06 tambahan)", () => {
  it("GAGAL → alert per jam WIB; MENUNGGU hanya setelah waktu siap picking; tanpa PII di data", async () => {
    const alert: PermintaanAlert[] = [];
    const repo = repoPalsu({
      pickingBelumTerkirim: () =>
        Promise.resolve([
          {
            grupId: "g-gagal",
            invoiceId: null,
            outboxId: "o1",
            statusOutbox: "GAGAL",
            galatTerakhir: "DITOLAK",
            mulaiSlot: MULAI,
            menitSiapPicking: null,
            slotId: "s-1",
            kodeGudang: "g-a",
          },
          {
            grupId: "g-tunggu",
            invoiceId: null,
            outboxId: "o2",
            statusOutbox: "MENUNGGU",
            galatTerakhir: null,
            mulaiSlot: MULAI,
            menitSiapPicking: null,
            slotId: "s-1",
            kodeGudang: "g-a",
          },
          {
            grupId: "g-telat",
            invoiceId: null,
            outboxId: "o3",
            statusOutbox: "MENUNGGU",
            galatTerakhir: "DIBATASI",
            mulaiSlot: MULAI,
            menitSiapPicking: 120,
            slotId: "s-1",
            kodeGudang: "g-a",
          },
        ]),
    });
    const h = await jalankanAlertPicking({
      repo,
      alert: (a) => {
        alert.push(a);
        return Promise.resolve(a.ref === "g-gagal");
      },
      sekarang: () => new Date(MULAI.getTime() - 3_600_000),
    });
    expect(alert.map((a) => a.ref)).toEqual(["g-gagal", "g-telat"]);
    expect(alert[0]).toMatchObject({
      kode: "PICKING_BELUM_TERKIRIM",
      refJenis: "grup",
      jendela: "2030-01-02T08+07",
      data: { status: "GAGAL", galat: "DITOLAK" },
    });
    expect(h.alertBaru).toBe(1);
  });
});

describe("alert picking pesanan individu (T-052c)", () => {
  it("ref = invoice, refJenis invoice", async () => {
    const alert: PermintaanAlert[] = [];
    await jalankanAlertPicking({
      repo: repoPalsu({
        pickingBelumTerkirim: () =>
          Promise.resolve([
            {
              grupId: null,
              invoiceId: "inv-1",
              outboxId: "o9",
              statusOutbox: "GAGAL",
              galatTerakhir: "DITOLAK",
              mulaiSlot: MULAI,
              menitSiapPicking: null,
              slotId: "s-1",
              kodeGudang: "g-a",
            },
          ]),
      }),
      alert: (a) => {
        alert.push(a);
        return Promise.resolve(true);
      },
      sekarang: () => MULAI,
    });
    expect(alert[0]).toMatchObject({ refJenis: "invoice", ref: "inv-1" });
  });
});

describe("jalankanPesananIndividuSiap (T-052c)", () => {
  it("COD → Xendit → hentikan batal, dengan jam & batas yang sama; alert per tinjauan baru", async () => {
    const urutan: string[] = [];
    const alert: PermintaanAlert[] = [];
    const sekarang = new Date("2030-01-01T00:00:00Z");
    const h = await jalankanPesananIndividuSiap({
      repo: {
        prosesCodDiterbitkan: (b, t) => {
          urutan.push(`cod:${String(b)}:${t.toISOString()}`);
          return Promise.resolve({
            diantrekan: 2,
            sudahAda: 1,
            dilewati: 1,
            gagal: 0,
            tinjauanBaru: [{ invoiceId: "inv-a", alasan: "SLOT_SUDAH_LEWAT" }],
          });
        },
        sapuLunasXendit: (b) => {
          urutan.push(`xendit:${String(b)}`);
          return Promise.resolve({
            diantrekan: 1,
            sudahAda: 0,
            dilewati: 0,
            gagal: 1,
            tinjauanBaru: [],
          });
        },
        hentikanPickingBatal: () => {
          urutan.push("hentikan");
          return Promise.resolve(3);
        },
      },
      alert: (a) => {
        alert.push(a);
        return Promise.resolve(true);
      },
      sekarang: () => sekarang,
      batas: 7,
    });
    expect(urutan).toEqual([`cod:7:${sekarang.toISOString()}`, "xendit:7", "hentikan"]);
    expect(h).toEqual({
      cod: { diantrekan: 2, dilewati: 1, gagal: 0 },
      xendit: { diantrekan: 1, dilewati: 0, gagal: 1 },
      pickingDihentikan: 3,
      tinjauanBaru: 1,
    });
    expect(alert).toEqual([
      {
        kode: "PESANAN_INDIVIDU_PERLU_TINJAUAN",
        refJenis: "invoice",
        ref: "inv-a",
        jendela: "2030-01-01T07+07",
        data: { alasan: "SLOT_SUDAH_LEWAT" },
      },
    ]);
  });
});
