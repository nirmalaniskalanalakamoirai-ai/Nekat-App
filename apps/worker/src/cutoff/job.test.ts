// Tes unit orkestrator J-05 (T-023) dengan repo & port palsu (tanpa DB). Angka fiktif.
import type { GrupDiSlot, KeputusanCutoff, MasukanTerapkanCutoff, RepoCutoff } from "@nekat/domain";
import { InventoryError, type StokTerkonfirmasi } from "@nekat/shared";
import { describe, expect, it } from "vitest";
import { buatPortStokCutoff, jalankanCutoff, type PeristiwaCutoff } from "./job.js";

const SLOT = "0000000d-0000-4000-8000-000000000001";
const G1 = "0000000a-0000-4000-8000-000000000001";
const G2 = "0000000a-0000-4000-8000-000000000002";
const G3 = "0000000a-0000-4000-8000-000000000003";
const GUDANG = "0000000f-0000-4000-8000-000000000001";
const SKU = "0000000c-0000-4000-8000-000000000001";
const SJ = "0000000b-0000-4000-8000-000000000001";
const CUTOFF = new Date("2030-01-01T00:00:00Z");
const T = new Date("2030-01-01T00:01:00Z");

function repoPalsu(o: {
  lease?: boolean[];
  evaluasi?: Record<string, KeputusanCutoff>;
  gagal?: string[];
  tutup?: boolean;
  grup?: string[];
  cursor?: string | null;
  ditahanSetelah?: number;
}) {
  const lease = [...(o.lease ?? [])];
  const terapkan: MasukanTerapkanCutoff[] = [];
  const ditutup: string[] = [];
  const percobaan: string[] = [];
  const reset: string[] = [];
  const cursor: (string | null)[] = [];
  let cursorTersimpan = o.cursor ?? null;
  const semua: GrupDiSlot[] = (o.grup ?? [G1, G2]).map((id) => ({ id, gudangId: GUDANG }));
  const repo: RepoCutoff = {
    slotJatuhTempo: () => Promise.resolve([{ id: SLOT, cutOffPada: CUTOFF }]),
    ambilLease: () =>
      Promise.resolve(
        (lease.length > 0 ? (lease.shift() ?? true) : true) ? { cursor: cursorTersimpan } : null,
      ),
    simpanCursor: (_k, _p, c) => {
      cursor.push(c);
      cursorTersimpan = c;
      return Promise.resolve();
    },
    daftarGrup: (_s, batas, setelah) =>
      Promise.resolve(semua.filter((g) => setelah == null || g.id > setelah).slice(0, batas)),
    evaluasi: (g) =>
      Promise.resolve(
        o.evaluasi?.[g] ?? { jenis: "BATAL_TANPA_TAGIHAN", pesertaDibatalkan: [], pesan: [] },
      ),
    terapkan: (m) => {
      terapkan.push(m);
      if (o.gagal?.includes(m.grupId)) return Promise.reject(new TypeError("rusak: data rahasia"));
      return Promise.resolve(
        m.eksternal
          ? { jenis: "HARGA_TERKUNCI", selisihRp: 0, refundRp: 0, picking: true, danaDitahan: 0 }
          : { jenis: "BATAL_TANPA_TAGIHAN" },
      );
    },
    catatPercobaanGagal: (m) => {
      percobaan.push(`${m.grupId}:${m.jenis}:${m.kelas}`);
      const n = percobaan.filter((p) => p.startsWith(`${m.grupId}:${m.jenis}`)).length;
      const ditahan =
        n >= (o.ditahanSetelah ?? m.batas)
          ? m.jenis === "STOK_SEMENTARA"
            ? "STOK_TIDAK_TERKONFIRMASI"
            : m.jenis === "HARGA_SEMENTARA"
              ? "HARGA_TIDAK_TERSEDIA"
              : "DATA_TIDAK_KONSISTEN"
          : null;
      return Promise.resolve({ percobaan: n, ditahan });
    },
    resetPercobaanGagal: (grupId) => {
      reset.push(grupId);
      for (let i = percobaan.length - 1; i >= 0; i--) {
        if (percobaan[i]?.startsWith(grupId)) percobaan.splice(i, 1);
      }
      return Promise.resolve();
    },
    tutupSlot: (s) => {
      ditutup.push(s);
      return Promise.resolve(o.tutup ?? true);
    },
    klaimStokGrupLain: () => Promise.resolve(new Map()),
    stokLokalDanKlaim: () => Promise.resolve(new Map()),
  };
  return { repo, terapkan, ditutup, percobaan, cursor, reset };
}

const butuh: KeputusanCutoff = {
  jenis: "BUTUH_EKSTERNAL",
  kebutuhanStok: [{ skuId: SKU, qtySatuanDasar: 3 }],
  satuanJualIds: [SJ],
};

const stokTetap = () => Promise.resolve(new Map([[SKU, 10]]));
const hargaTetap = () =>
  Promise.resolve({
    harga: new Map([[SJ, { modalRp: 1, hargaPerLevel: {} }]]),
    ppnFaktor: null,
  });
const dasar = { stok: stokTetap, harga: hargaTetap, pemegang: "w1", sekarang: () => T };

describe("jalankanCutoff", () => {
  it("lease dipegang worker lain → slot dilewati tanpa menyentuh grup", async () => {
    const r = repoPalsu({ lease: [false] });
    const h = await jalankanCutoff({ ...dasar, repo: r.repo });
    expect(h).toMatchObject({ slotDiproses: 0, slotDilewati: 1, slotDitutup: 0 });
    expect(r.terapkan).toHaveLength(0);
  });

  it("BUTUH_EKSTERNAL → stok & harga diambil di luar transaksi lalu diteruskan ke terapkan", async () => {
    const r = repoPalsu({ evaluasi: { [G1]: butuh } });
    const h = await jalankanCutoff({ ...dasar, repo: r.repo });
    expect(h.grup).toEqual({ HARGA_TERKUNCI: 1, BATAL_TANPA_TAGIHAN: 1 });
    expect(r.terapkan[0]?.eksternal?.stok?.get(SKU)).toBe(10);
    expect(r.terapkan[1]?.eksternal).toBeUndefined();
    expect(h.slotDitutup).toBe(1);
  });

  it("stok SEMENTARA → tidak ada transaksi; dicatat; setelah batas → DITAHAN (T-009 §4)", async () => {
    const r = repoPalsu({ evaluasi: { [G1]: butuh }, grup: [G1] });
    const o = { ...dasar, repo: r.repo, stok: () => Promise.resolve("SEMENTARA" as const) };
    for (let i = 0; i < 4; i++) {
      expect((await jalankanCutoff(o)).grup).toEqual({ BUTUH_EKSTERNAL: 1 });
    }
    expect((await jalankanCutoff(o)).grup).toEqual({ DITAHAN: 1 });
    expect(r.terapkan).toHaveLength(0);
    expect(r.percobaan.every((p) => p.endsWith("STOK_SEMENTARA:STOK_SEMENTARA"))).toBe(true);
  });

  it("T-055: harga SEMENTARA → tanpa transaksi, dicatat (kode galat) dengan hitungan terpisah; batas → DITAHAN", async () => {
    const r = repoPalsu({ evaluasi: { [G1]: butuh }, grup: [G1] });
    const peristiwa: PeristiwaCutoff[] = [];
    const o = {
      ...dasar,
      repo: r.repo,
      batasHargaSementara: 4,
      harga: () =>
        Promise.resolve({ harga: "SEMENTARA" as const, ppnFaktor: null, galat: "57014" }),
      catat: (p: PeristiwaCutoff) => peristiwa.push(p),
    };
    for (let i = 0; i < 3; i++) {
      expect((await jalankanCutoff(o)).grup).toEqual({ BUTUH_EKSTERNAL: 1 });
    }
    expect((await jalankanCutoff(o)).grup).toEqual({ DITAHAN: 1 });
    expect(r.terapkan).toHaveLength(0);
    expect(r.percobaan).toEqual(Array(4).fill(`${G1}:HARGA_SEMENTARA:57014`));
    const kode = peristiwa.filter((p) => p.kode.startsWith("CUTOFF_HARGA_SEMENTARA"));
    expect(kode.map((p) => `${p.kode}:${p.keterangan ?? ""}:${p.grupId ?? ""}`)).toEqual([
      ...Array<string>(4).fill(`CUTOFF_HARGA_SEMENTARA:57014:${G1}`),
      `CUTOFF_HARGA_SEMENTARA_DITAHAN:57014:${G1}`,
    ]);
  });

  it("T-055: harga SEMENTARA memakai batas terpisah (bawaan 30), bukan batas galat 5", async () => {
    const r = repoPalsu({ evaluasi: { [G1]: butuh }, grup: [G1] });
    const o = {
      ...dasar,
      repo: r.repo,
      harga: () => Promise.resolve({ harga: "SEMENTARA" as const, ppnFaktor: null }),
    };
    for (let i = 0; i < 29; i++) {
      expect((await jalankanCutoff(o)).grup).toEqual({ BUTUH_EKSTERNAL: 1 });
    }
    expect(r.percobaan.at(-1)).toBe(`${G1}:HARGA_SEMENTARA:TIDAK_DIKETAHUI`);
    expect((await jalankanCutoff(o)).grup).toEqual({ DITAHAN: 1 });
    // Pulih sebelum batas pada grup lain → harga dikunci seperti biasa.
    const r2 = repoPalsu({ evaluasi: { [G1]: butuh }, grup: [G1] });
    expect((await jalankanCutoff({ ...dasar, repo: r2.repo })).grup).toEqual({ HARGA_TERKUNCI: 1 });
  });

  it("T-055: harga null (memang tidak tersedia) tetap diteruskan ke terapkan (gagal tertutup di domain)", async () => {
    const r = repoPalsu({ evaluasi: { [G1]: butuh }, grup: [G1] });
    await jalankanCutoff({
      ...dasar,
      repo: r.repo,
      harga: () => Promise.resolve({ harga: null, ppnFaktor: null }),
    });
    expect(r.terapkan).toHaveLength(1);
    expect(r.terapkan[0]?.eksternal?.harga).toBeNull();
  });

  it("galat berulang dihitung (log hanya nama kelas); setelah batas → DITAHAN; grup lain jalan", async () => {
    const r = repoPalsu({ gagal: [G1] });
    const log: PeristiwaCutoff[] = [];
    const o = { ...dasar, repo: r.repo, catat: (p: PeristiwaCutoff) => log.push(p) };
    const h = await jalankanCutoff(o);
    expect(h.grup).toEqual({ GALAT: 1, BATAL_TANPA_TAGIHAN: 1 });
    expect(log.find((p) => p.kode === "CUTOFF_GALAT")).toMatchObject({
      grupId: G1,
      keterangan: "TypeError",
    });
    expect(JSON.stringify(log)).not.toContain("rahasia");
    expect(r.percobaan).toEqual([`${G1}:GALAT:TypeError`]);
    for (let i = 0; i < 3; i++) await jalankanCutoff(o);
    expect((await jalankanCutoff(o)).grup.DITAHAN).toBe(1);
  });

  it("galat balapan/beban (SQLSTATE 40P01, 55P03) tidak dihitung ke batas percobaan", async () => {
    const r = repoPalsu({ grup: [G1] });
    r.repo.terapkan = () =>
      Promise.reject(
        Object.assign(new Error("x", { cause: { code: "40P01" } }), { code: "55P03" }),
      );
    await jalankanCutoff({ ...dasar, repo: r.repo });
    expect(r.percobaan).toHaveLength(0);
  });

  it("galat jaringan tanpa SQLSTATE (ECONNRESET, Connection terminated) tidak dihitung", async () => {
    const r = repoPalsu({ grup: [G1] });
    r.repo.terapkan = () =>
      Promise.reject(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }));
    await jalankanCutoff({ ...dasar, repo: r.repo });
    r.repo.terapkan = () =>
      Promise.reject(new Error("x", { cause: new Error("Connection terminated unexpectedly") }));
    await jalankanCutoff({ ...dasar, repo: r.repo });
    expect(r.percobaan).toHaveLength(0);
  });

  it("hitungan berturut-turut: kemajuan (MENUNGGU_TAGIHAN) mereset; galat selang-seling tidak pernah DITAHAN", async () => {
    let gagal = true;
    const r = repoPalsu({ grup: [G1] });
    r.repo.terapkan = () => {
      gagal = !gagal;
      return gagal
        ? Promise.reject(new TypeError("rusak"))
        : Promise.resolve({ jenis: "MENUNGGU_TAGIHAN" as const });
    };
    const hasil: string[] = [];
    for (let i = 0; i < 12; i++) {
      const h = await jalankanCutoff({ ...dasar, repo: r.repo });
      hasil.push(...Object.keys(h.grup));
    }
    expect(hasil).not.toContain("DITAHAN");
    expect(r.reset.length).toBeGreaterThanOrEqual(5);
  });

  it("BUTUH_EKSTERNAL berulang setelah data luar diambil ikut dihitung → DITAHAN di batas", async () => {
    const r = repoPalsu({ evaluasi: { [G1]: butuh }, grup: [G1] });
    r.repo.terapkan = () => Promise.resolve({ jenis: "BUTUH_EKSTERNAL" as const });
    for (let i = 0; i < 4; i++) await jalankanCutoff({ ...dasar, repo: r.repo });
    expect((await jalankanCutoff({ ...dasar, repo: r.repo })).grup).toEqual({ DITAHAN: 1 });
    expect(r.percobaan.every((p) => p.endsWith("GALAT:BUTUH_EKSTERNAL"))).toBe(true);
  });

  it("kursor: batasGrup=2, dua grup macet di depan → grup siap tetap diproses putaran berikutnya", async () => {
    const tunggu: KeputusanCutoff = { jenis: "MENUNGGU_TAGIHAN" };
    const r = repoPalsu({ grup: [G1, G2, G3], evaluasi: { [G1]: tunggu, [G2]: tunggu } });
    r.repo.terapkan = (m) => {
      r.terapkan.push(m);
      return Promise.resolve(
        m.grupId === G3 ? { jenis: "BATAL_TANPA_TAGIHAN" } : { jenis: "MENUNGGU_TAGIHAN" },
      );
    };
    const o = { ...dasar, repo: r.repo, batasGrup: 2 };
    await jalankanCutoff(o);
    expect(r.terapkan.map((t) => t.grupId)).toEqual([G1, G2]);
    expect(r.cursor).toEqual([G2]);
    expect(r.ditutup).toHaveLength(0);
    await jalankanCutoff(o);
    expect(r.terapkan.map((t) => t.grupId)).toEqual([G1, G2, G3]);
    // Ekor tercapai → kursor kembali ke awal, slot belum ditutup sampai satu putaran penuh dari awal.
    expect(r.cursor).toEqual([G2, null]);
    expect(r.ditutup).toHaveLength(0);
  });

  it("lease hilang di tengah (heartbeat gagal) → berhenti, slot tidak ditutup", async () => {
    const r = repoPalsu({ lease: [true, false] });
    const h = await jalankanCutoff({ ...dasar, repo: r.repo });
    expect(r.terapkan).toHaveLength(1);
    expect(r.ditutup).toHaveLength(0);
    expect(h.slotDitutup).toBe(0);
  });

  it("run > 2 menit setelah cut-off → CUTOFF_TERLAMBAT", async () => {
    const r = repoPalsu({});
    const log: PeristiwaCutoff[] = [];
    await jalankanCutoff({
      ...dasar,
      repo: r.repo,
      sekarang: () => new Date("2030-01-01T00:05:00Z"),
      catat: (p) => log.push(p),
    });
    expect(log.some((p) => p.kode === "CUTOFF_TERLAMBAT")).toBe(true);
  });
});

describe("buatPortStokCutoff", () => {
  const ok = (qty: number, sku = SKU, dataPada = T): Promise<StokTerkonfirmasi> =>
    Promise.resolve({ grupId: G1, skuId: sku, qtyTersedia: qty, dataPada: dataPada.toISOString() });
  const keb = [{ skuId: SKU, qtySatuanDasar: 3 }];
  const m = (sekarang = T) => ({
    grupId: G1,
    gudangId: GUDANG,
    kebutuhan: keb,
    cutOffPada: CUTOFF,
    sekarang,
  });
  const tanpaKlaim = { klaimStokGrupLain: () => Promise.resolve(new Map<string, number>()) };
  const peta = (x: unknown) => (x instanceof Map ? (x as Map<string, number>) : null);

  it("kunci berganti tiap menit sejak cut-off; klaim grup lain dikurangkan, tidak pernah < 0", async () => {
    const kunci: string[] = [];
    const port = buatPortStokCutoff({
      inventory: {
        konfirmasiStok: (r) => {
          kunci.push(r.kunciIdempotensi);
          return ok(7, SKU, new Date(CUTOFF.getTime() + kunci.length * 3_600_000));
        },
      },
      repo: { klaimStokGrupLain: () => Promise.resolve(new Map([[SKU, 5]])) },
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
    });
    expect(peta(await port(m(new Date(CUTOFF.getTime() + 3_600_000))))?.get(SKU)).toBe(2);
    expect(peta(await port(m(new Date(CUTOFF.getTime() + 7_200_000))))?.get(SKU)).toBe(2);
    expect(kunci).toEqual([`konfirmasi:${G1}:v60001`, `konfirmasi:${G1}:v120001`]);
    const port2 = buatPortStokCutoff({
      inventory: { konfirmasiStok: () => ok(3) },
      repo: { klaimStokGrupLain: () => Promise.resolve(new Map([[SKU, 9]])) },
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
    });
    expect(peta(await port2(m()))?.get(SKU)).toBe(0);
  });

  it("T-066 mode lokal: stok bebas = min(konfirmasi, tersedia snapshot) − klaim snapshot; wajib repo snapshot", async () => {
    let klaimTerpisah = 0;
    const port = buatPortStokCutoff({
      // Konfirmasi dibaca SEBELUM picking grup lain commit (100); snapshot sesudahnya: tersedia 94, klaim 10.
      inventory: { konfirmasiStok: () => ok(100) },
      repo: {
        klaimStokGrupLain: () => {
          klaimTerpisah++;
          return Promise.resolve(new Map<string, number>());
        },
        stokLokalDanKlaim: () => Promise.resolve(new Map([[SKU, { tersedia: 94, klaim: 10 }]])),
      },
      maksUmurDataMenit: 15,
      sumberStok: "local",
    });
    expect(peta(await port(m()))?.get(SKU)).toBe(84);
    expect(klaimTerpisah).toBe(0);
    // Stok naik setelah konfirmasi → konfirmasi tetap batas atas; SKU tanpa baris stok → 0.
    const naik = buatPortStokCutoff({
      inventory: { konfirmasiStok: () => ok(50) },
      repo: {
        ...tanpaKlaim,
        stokLokalDanKlaim: () => Promise.resolve(new Map([[SKU, { tersedia: 80, klaim: 5 }]])),
      },
      maksUmurDataMenit: 15,
      sumberStok: "local",
    });
    expect(peta(await naik(m()))?.get(SKU)).toBe(45);
    const kosong = buatPortStokCutoff({
      inventory: { konfirmasiStok: () => ok(50) },
      repo: { ...tanpaKlaim, stokLokalDanKlaim: () => Promise.resolve(new Map()) },
      maksUmurDataMenit: 15,
      sumberStok: "local",
    });
    expect(peta(await kosong(m()))?.get(SKU)).toBe(0);
    expect(() =>
      buatPortStokCutoff({
        inventory: { konfirmasiStok: () => ok(1) },
        repo: tanpaKlaim,
        maksUmurDataMenit: 15,
        sumberStok: "local",
      }),
    ).toThrow(/stokLokalDanKlaim/);
  });

  it("hasil konfirmasi lebih tua dari batas umur (replay basi) → SEMENTARA", async () => {
    const port = buatPortStokCutoff({
      inventory: { konfirmasiStok: () => ok(10, SKU, CUTOFF) },
      repo: tanpaKlaim,
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
    });
    expect(await port(m(new Date(CUTOFF.getTime() + 16 * 60_000)))).toBe("SEMENTARA");
  });

  it("dataPada di masa depan melebihi toleransi jam → SEMENTARA", async () => {
    const port = buatPortStokCutoff({
      inventory: { konfirmasiStok: () => ok(10, SKU, new Date(T.getTime() + 5 * 60_000)) },
      repo: tanpaKlaim,
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
    });
    expect(await port(m())).toBe("SEMENTARA");
  });

  it("galat sementara → SEMENTARA (diulang putaran berikut); permanen / SKU lain → null", async () => {
    let n = 0;
    const dalamPutaran = buatPortStokCutoff({
      inventory: {
        konfirmasiStok: () => {
          n++;
          return n < 3 ? Promise.reject(new InventoryError("SUMBER_TIDAK_TERJANGKAU", "t")) : ok(4);
        },
      },
      repo: tanpaKlaim,
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
      percobaan: 5,
      tidur: () => Promise.resolve(),
    });
    expect(peta(await dalamPutaran(m()))?.get(SKU)).toBe(4);
    const sementara = buatPortStokCutoff({
      inventory: {
        konfirmasiStok: () => Promise.reject(new InventoryError("SUMBER_TIDAK_TERJANGKAU", "t")),
      },
      repo: tanpaKlaim,
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
    });
    expect(await sementara(m())).toBe("SEMENTARA");
    let panggil = 0;
    const permanen = buatPortStokCutoff({
      inventory: {
        konfirmasiStok: () => {
          panggil++;
          return Promise.reject(new InventoryError("KONFLIK_IDEMPOTENSI", "k"));
        },
      },
      repo: tanpaKlaim,
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
      percobaan: 5,
    });
    expect(await permanen(m())).toBeNull();
    expect(panggil).toBe(1);
    const salah = buatPortStokCutoff({
      inventory: { konfirmasiStok: () => ok(4, "0000000c-0000-4000-8000-000000000009") },
      repo: tanpaKlaim,
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
    });
    expect(await salah(m())).toBeNull();
  });
});
