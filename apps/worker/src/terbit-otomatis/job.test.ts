// Uji unit orkestrasi J-04 (T-069) dengan repo & use case palsu. Data fiktif.
import type { HasilTerbitOtomatis } from "@nekat/aplikasi";
import type { GrupJatuhTempoJ04, RepoJobTerbitOtomatis } from "@nekat/db";
import type { PermintaanAlert } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { AMBANG_TERLAMBAT_MS, jalankanBatasTerbit } from "./job.js";

const SEKARANG = new Date("2027-01-10T04:00:30Z");

function palsu(o: {
  grup: GrupJatuhTempoJ04[];
  hasil?: (grupId: string) => HasilTerbitOtomatis | Error;
  lease?: boolean;
  ttl?: number | null;
}) {
  const lease: { kunci: string; hasil: string }[] = [];
  const peringatan: string[] = [];
  const terbit: string[] = [];
  const alert: PermintaanAlert[] = [];
  const repo: RepoJobTerbitOtomatis = {
    konteks: () =>
      Promise.resolve({
        ttlMenit: o.ttl === undefined ? 60 : o.ttl,
        nMenitPerlindungan: null,
      }),
    daftarJatuhTempo: () => Promise.resolve(o.grup),
    kirimPeringatan: (g) => {
      peringatan.push(g);
      return Promise.resolve(2);
    },
    ambilLease: () => Promise.resolve(o.lease ?? true),
    akhiriLease: (kunci, _p, _s, hasil) => {
      lease.push({ kunci, hasil });
      return Promise.resolve();
    },
  };
  const checkout = {
    terbitkanOtomatis: (grupId: string): Promise<HasilTerbitOtomatis> => {
      terbit.push(grupId);
      const h = o.hasil?.(grupId) ?? { jenis: "DILEWATI", sebab: "SUDAH_TERBIT" };
      return h instanceof Error ? Promise.reject(h) : Promise.resolve(h);
    },
  };
  return {
    deps: {
      repo,
      checkout,
      pemegang: "uji",
      alert: (a: PermintaanAlert) => {
        alert.push(a);
        return Promise.resolve(true);
      },
      jam: () => SEKARANG,
    },
    lease,
    peringatan,
    terbit,
    alert,
  };
}

const g = (id: string, menitKeBatas: number): GrupJatuhTempoJ04 => ({
  grupId: id,
  kode: "ABCDEF",
  slotId: `slot-${id}`,
  cutOffPada: new Date(SEKARANG.getTime() + (menitKeBatas + 60) * 60_000),
  batas: new Date(SEKARANG.getTime() + menitKeBatas * 60_000),
});

describe("jalankanBatasTerbit", () => {
  it("TTL kosong → tidak menyentuh grup (gagal tertutup)", async () => {
    const f = palsu({ grup: [g("a", -1)], ttl: null });
    const r = await jalankanBatasTerbit(f.deps);
    expect(r.grup).toBe(0);
    expect(f.terbit).toEqual([]);
  });

  it("sebelum batas → peringatan saja; pada batas → terbit + lease SELESAI", async () => {
    const f = palsu({
      grup: [g("a", 3), g("b", 0)],
      hasil: () => ({
        jenis: "TERBIT",
        hasil: {
          jenis: "BARU",
          grupId: "b",
          caraBayar: "SENDIRI",
          tagihanSaya: [],
          jumlahTagihan: 3,
        },
        dikeluarkan: 1,
        dialihkanO08: 0,
        percobaan: 1,
      }),
    });
    const r = await jalankanBatasTerbit(f.deps);
    expect(r).toMatchObject({ grup: 2, peringatan: 2, terbit: 1 });
    expect(f.peringatan).toEqual(["a"]);
    expect(f.terbit).toEqual(["b"]);
    expect(f.lease).toEqual([{ kunci: "terbit-otomatis:b:slot-b", hasil: "SELESAI" }]);
    expect(f.alert).toEqual([]);
  });

  it("BATAL TERBIT_OTOMATIS_GAGAL → alert N-07; BATAL syarat → tanpa alert", async () => {
    const f = palsu({
      grup: [g("a", 0), g("b", 0)],
      hasil: (id) => ({
        jenis: "BATAL",
        alasan: id === "a" ? "TERBIT_OTOMATIS_GAGAL" : "TAGIHAN_TIDAK_TERBIT",
        kodeGalat: id === "a" ? "KATALOG_TIDAK_TERSEDIA" : "KURANG_AKUN",
        dikeluarkan: 0,
        percobaan: 3,
      }),
    });
    const r = await jalankanBatasTerbit(f.deps);
    expect(r.batal).toBe(2);
    expect(f.alert.map((a) => [a.kode, a.ref])).toEqual([["TERBIT_OTOMATIS_GAGAL", "a"]]);
  });

  it("lease dipegang proses lain → dilewati tanpa memanggil use case", async () => {
    const f = palsu({ grup: [g("a", 0)], lease: false });
    const r = await jalankanBatasTerbit(f.deps);
    expect(r.dilewati).toBe(1);
    expect(f.terbit).toEqual([]);
    expect(f.lease).toEqual([]);
  });

  it("galat (BATAL pun gagal) → lease DIBUKA, grup lain tetap diproses", async () => {
    const f = palsu({
      grup: [g("a", 0), g("b", 0)],
      hasil: (id) =>
        id === "a" ? new Error("db putus") : { jenis: "DILEWATI", sebab: "BELUM_BATAS" },
    });
    const r = await jalankanBatasTerbit(f.deps);
    expect(r).toMatchObject({ galat: 1, dilewati: 1 });
    // BELUM_BATAS bukan keadaan final → lease dibuka juga.
    expect(f.lease.map((x) => x.hasil)).toEqual(["BUKA", "BUKA"]);
  });

  it("terlambat > 5 menit dari batas → alert JOB_TERLAMBAT", async () => {
    const f = palsu({ grup: [g("a", -(AMBANG_TERLAMBAT_MS / 60_000) - 1)] });
    await jalankanBatasTerbit(f.deps);
    expect(f.alert.map((a) => a.kode)).toEqual(["JOB_TERLAMBAT"]);
  });
});
