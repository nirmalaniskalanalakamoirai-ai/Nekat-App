// T-069 J-04: orkestrasi job (repo palsu). Integrasi PG16 nyata: terbit-otomatis.int.test.ts.
import { GalatKatalogCheckout, type HasilTerbitOtomatis, type RepoTerbitOtomatis } from "@nekat/db";
import { GalatCheckout } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { jalankanTerbitOtomatis, kodeGalatTerbit, type PeristiwaTerbitOtomatis } from "./job.js";

const T0 = new Date("2026-12-28T02:00:00.000Z");
const CUTOFF = new Date(T0.getTime() + 59 * 60_000);
const BATAS = new Date(CUTOFF.getTime() - 60 * 60_000);

function repoPalsu(o: {
  persiapan?: Awaited<ReturnType<RepoTerbitOtomatis["persiapan"]>>;
  lease?: Awaited<ReturnType<RepoTerbitOtomatis["ambilLease"]>>;
  batas?: Date;
  ttl?: number | null;
}) {
  const jejak: string[] = [];
  const repo: RepoTerbitOtomatis = {
    konfig: () =>
      Promise.resolve({
        ttlMenit: o.ttl === undefined ? 60 : o.ttl,
        menitPerlindungan: null,
        perlindunganRusak: false,
      }),
    kandidat: () =>
      Promise.resolve([{ grupId: "g1", cutOffPada: CUTOFF, batas: o.batas ?? BATAS }]),
    peringatan: () => {
      jejak.push("peringatan");
      return Promise.resolve({
        jenis: "DIPERINGATKAN",
        peringatan: 1,
        pilihanGagalDibuka: false,
        penerimaPilihan: 0,
      });
    },
    ambilLease: () => {
      jejak.push("lease");
      return Promise.resolve(o.lease ?? { boleh: true, mulai: T0, ambilAlih: false });
    },
    selesaiLease: (_g, _p, status, _s, catatan) => {
      jejak.push(`selesai:${status}:${catatan}`);
      return Promise.resolve();
    },
    lepasLease: () => {
      jejak.push("lepas");
      return Promise.resolve();
    },
    persiapan: () => {
      jejak.push("persiapan");
      return Promise.resolve(
        o.persiapan ?? {
          jenis: "SIAP",
          hasil: { jenis: "TERBIT" },
          dikeluarkan: 1,
          batalK11: 0,
          hostDipindah: false,
          cutOffPada: CUTOFF,
          akunSiapBayar: 3,
        },
      );
    },
    batalkan: (_g, alasan, _s, data) => {
      jejak.push(`batal:${alasan}:${String(data["kodeGalat"])}`);
      return Promise.resolve(true);
    },
  };
  return { repo, jejak };
}

const OK: HasilTerbitOtomatis = { jumlahTagihan: 3, jenisHargaGrup: "GRUP", pesertaDialihkan: 0 };

function jalankan(
  repo: RepoTerbitOtomatis,
  terbitkan: (g: string, p: { hargaSatuanPaksa: boolean }) => Promise<HasilTerbitOtomatis>,
  sekarang: () => Date = () => T0,
) {
  const log: PeristiwaTerbitOtomatis[] = [];
  return jalankanTerbitOtomatis({
    repo,
    terbitkan,
    pemegang: "uji",
    sekarang,
    jedaMs: () => 0,
    catat: (p) => log.push(p),
  }).then((r) => ({ r, log }));
}

describe("J-04 orkestrasi", () => {
  it("TTL kosong → tidak berjalan (gagal tertutup)", async () => {
    const { repo, jejak } = repoPalsu({ ttl: null });
    const { r, log } = await jalankan(repo, () => Promise.resolve(OK));
    expect(r.kandidat).toBe(0);
    expect(jejak).toEqual([]);
    expect(log).toEqual([{ kode: "J04_TTL_KOSONG" }]);
  });

  it("sebelum batas → hanya peringatan (tanpa lease)", async () => {
    const { repo, jejak } = repoPalsu({ batas: new Date(T0.getTime() + 60_000) });
    const { r } = await jalankan(repo, () => Promise.resolve(OK));
    expect(r.diperingatkan).toBe(1);
    expect(jejak).toEqual(["peringatan"]);
  });

  it("di batas → lease → persiapan → terbit; lease SELESAI", async () => {
    const { repo, jejak } = repoPalsu({});
    const panggilan: boolean[] = [];
    const { r } = await jalankan(repo, (_g, p) => {
      panggilan.push(p.hargaSatuanPaksa);
      return Promise.resolve(OK);
    });
    expect(r.terbit).toBe(1);
    expect(panggilan).toEqual([false]);
    expect(jejak).toEqual(["lease", "persiapan", "selesai:SELESAI:TERBIT:3"]);
  });

  it("K-11 lanjut satuan → terbit dengan harga satuan paksa", async () => {
    const { repo } = repoPalsu({
      persiapan: {
        jenis: "SIAP",
        hasil: { jenis: "TERBIT_SATUAN" },
        dikeluarkan: 0,
        batalK11: 1,
        hostDipindah: true,
        cutOffPada: CUTOFF,
        akunSiapBayar: 1,
      },
    });
    const panggilan: boolean[] = [];
    await jalankan(repo, (_g, p) => {
      panggilan.push(p.hargaSatuanPaksa);
      return Promise.resolve({ ...OK, jenisHargaGrup: "SATUAN" });
    });
    expect(panggilan).toEqual([true]);
  });

  it("persiapan BATAL (K-11 default) → tanpa penerbitan, lease SELESAI", async () => {
    const { repo, jejak } = repoPalsu({
      persiapan: {
        jenis: "SIAP",
        hasil: { jenis: "BATAL", alasan: "SYARAT_GRUP_TIDAK_TERPENUHI" },
        dikeluarkan: 0,
        batalK11: 0,
        hostDipindah: false,
        cutOffPada: CUTOFF,
        akunSiapBayar: 1,
      },
    });
    let n = 0;
    const { r } = await jalankan(repo, () => {
      n++;
      return Promise.resolve(OK);
    });
    expect(n).toBe(0);
    expect(r.batal).toBe(1);
    expect(jejak.at(-1)).toBe("selesai:SELESAI:BATAL:SYARAT_GRUP_TIDAK_TERPENUHI");
  });

  it("lease dipegang / SELESAI / GAGAL → dilewati (tanpa retry lintas run)", async () => {
    const { repo, jejak } = repoPalsu({ lease: { boleh: false, status: "GAGAL" } });
    const { r } = await jalankan(repo, () => Promise.resolve(OK));
    expect(r.dilewati).toBe(1);
    expect(jejak).toEqual(["lease"]);
  });

  it("N-07: galat SEMENTARA diulang (maks 3) lalu sukses", async () => {
    const { repo } = repoPalsu({});
    let n = 0;
    const { r, log } = await jalankan(repo, () => {
      n++;
      return n < 3 ? Promise.reject(new GalatKatalogCheckout()) : Promise.resolve(OK);
    });
    expect(n).toBe(3);
    expect(r.terbit).toBe(1);
    expect(log.filter((p) => p.kode === "J04_ULANG")).toHaveLength(2);
  });

  it("N-07: 3× SEMENTARA → BATAL TERBIT_OTOMATIS_GAGAL + lease GAGAL", async () => {
    const { repo, jejak } = repoPalsu({});
    let n = 0;
    const { r, log } = await jalankan(repo, () => {
      n++;
      return Promise.reject(new GalatCheckout("STOK_SEDANG_DICEK"));
    });
    expect(n).toBe(3);
    expect(r.batal).toBe(1);
    expect(jejak).toContain("batal:TERBIT_OTOMATIS_GAGAL:STOK_SEDANG_DICEK");
    expect(jejak.at(-1)).toBe("selesai:GAGAL:GAGAL:STOK_SEDANG_DICEK");
    expect(log.some((p) => p.kode === "J04_GAGAL_BATAL")).toBe(true);
  });

  it("N-07: jendela detik habis → tidak diulang walau percobaan < 3", async () => {
    const { repo } = repoPalsu({});
    let n = 0;
    let t = T0.getTime();
    await jalankan(
      repo,
      () => {
        n++;
        t += 61_000;
        return Promise.reject(new GalatKatalogCheckout());
      },
      () => new Date(t),
    );
    expect(n).toBe(1);
  });

  it("galat FINAL (stok kurang) → langsung BATAL tanpa retry", async () => {
    const { repo, jejak } = repoPalsu({});
    let n = 0;
    await jalankan(repo, () => {
      n++;
      return Promise.reject(new GalatCheckout("STOK_KURANG"));
    });
    expect(n).toBe(1);
    expect(jejak).toContain("batal:TERBIT_OTOMATIS_GAGAL:STOK_KURANG");
  });

  it("T-078a (MG-02): gudang pemenuhan nonaktif → BATAL tanpa retry; alert J-04 membawa alasan GUDANG_NONAKTIF", async () => {
    const { repo, jejak } = repoPalsu({});
    let n = 0;
    const { log } = await jalankan(repo, () => {
      n++;
      return Promise.reject(new GalatCheckout("GUDANG_NONAKTIF"));
    });
    expect(n).toBe(1);
    expect(jejak).toContain("batal:TERBIT_OTOMATIS_GAGAL:GUDANG_NONAKTIF");
    expect(log).toContainEqual(
      expect.objectContaining({ kode: "J04_GAGAL_BATAL", kodeGalat: "GUDANG_NONAKTIF" }),
    );
  });

  it("galat TUTUP (host/cut-off lebih dulu) → tanpa efek, lease SELESAI", async () => {
    const { repo, jejak } = repoPalsu({});
    const { r } = await jalankan(repo, () =>
      Promise.reject(new GalatCheckout("TAGIHAN_SUDAH_TERBIT")),
    );
    expect(r.tutup).toBe(1);
    expect(jejak.some((x) => x.startsWith("batal"))).toBe(false);
    expect(jejak.at(-1)).toBe("selesai:SELESAI:TUTUP:TAGIHAN_SUDAH_TERBIT");
  });

  it("persiapan TUTUP (slot ditutup di antara sapuan & kunci) → lease dilepas, bukan SELESAI", async () => {
    const { repo, jejak } = repoPalsu({ persiapan: { jenis: "TUTUP", alasan: "SLOT_DITUTUP" } });
    const { r } = await jalankan(repo, () => Promise.resolve(OK));
    expect(r.tutup).toBe(1);
    expect(jejak).toEqual(["lease", "persiapan", "lepas"]);
  });

  it("galat tak terduga di persiapan → grup lain tetap jalan, lease dibiarkan habis", async () => {
    const { repo, jejak } = repoPalsu({});
    repo.persiapan = () => Promise.reject(new Error("koneksi"));
    const { r } = await jalankan(repo, () => Promise.resolve(OK));
    expect(r.galat).toBe(1);
    expect(jejak.some((x) => x.startsWith("selesai"))).toBe(false);
  });

  it("kodeGalatTerbit: kode aman", () => {
    expect(kodeGalatTerbit(new GalatCheckout("SLOT_PENUH"))).toBe("SLOT_PENUH");
    expect(kodeGalatTerbit(new GalatKatalogCheckout())).toBe("KATALOG_TIDAK_TERSEDIA");
    expect(kodeGalatTerbit(Object.assign(new Error("x"), { code: "40P01" }))).toBe("DB_SEMENTARA");
    expect(kodeGalatTerbit(Object.assign(new Error("x"), { code: "08006" }))).toBe("DB_SEMENTARA");
    expect(kodeGalatTerbit(new Error("rahasia"))).toBe("GALAT_LAIN");
  });
});
