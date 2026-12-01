// Tes unit orkestrator J-05 (T-023) dengan repo & port palsu (tanpa DB). Angka fiktif.
import type { KeputusanCutoff, MasukanTerapkanCutoff, RepoCutoff } from "@nekat/domain";
import { InventoryError, type StokTerkonfirmasi } from "@nekat/shared";
import { describe, expect, it } from "vitest";
import { buatPortStokCutoff, jalankanCutoff, type PeristiwaCutoff } from "./job.js";

const SLOT = "0000000d-0000-4000-8000-000000000001";
const G1 = "0000000a-0000-4000-8000-000000000001";
const G2 = "0000000a-0000-4000-8000-000000000002";
const GUDANG = "0000000f-0000-4000-8000-000000000001";
const SKU = "0000000c-0000-4000-8000-000000000001";
const SJ = "0000000b-0000-4000-8000-000000000001";
const T = new Date("2030-01-01T00:01:00Z");

function repoPalsu(o: {
  lease?: boolean[];
  evaluasi?: Record<string, KeputusanCutoff>;
  gagal?: string[];
  tutup?: boolean;
}) {
  const lease = [...(o.lease ?? [])];
  const terapkan: MasukanTerapkanCutoff[] = [];
  const ditutup: string[] = [];
  const repo: RepoCutoff = {
    slotJatuhTempo: () =>
      Promise.resolve([{ id: SLOT, cutOffPada: new Date("2030-01-01T00:00:00Z") }]),
    ambilLease: () => Promise.resolve(lease.length > 0 ? (lease.shift() ?? true) : true),
    daftarGrup: () =>
      Promise.resolve([
        { id: G1, gudangId: GUDANG },
        { id: G2, gudangId: GUDANG },
      ]),
    evaluasi: (g) =>
      Promise.resolve(
        o.evaluasi?.[g] ?? { jenis: "BATAL_TANPA_TAGIHAN", pesertaDibatalkan: [], pesan: [] },
      ),
    terapkan: (m) => {
      terapkan.push(m);
      if (o.gagal?.includes(m.grupId)) return Promise.reject(new TypeError("rusak: data rahasia"));
      return Promise.resolve(
        m.eksternal
          ? { jenis: "HARGA_TERKUNCI", selisihRp: 0, refundRp: 0, picking: true }
          : { jenis: "BATAL_TANPA_TAGIHAN" },
      );
    },
    tutupSlot: (s) => {
      ditutup.push(s);
      return Promise.resolve(o.tutup ?? true);
    },
    klaimStokGrupLain: () => Promise.resolve(new Map()),
  };
  return { repo, terapkan, ditutup };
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

describe("jalankanCutoff", () => {
  it("lease dipegang worker lain → slot dilewati tanpa menyentuh grup", async () => {
    const r = repoPalsu({ lease: [false] });
    const h = await jalankanCutoff({
      repo: r.repo,
      stok: stokTetap,
      harga: hargaTetap,
      pemegang: "w1",
      sekarang: () => T,
    });
    expect(h).toMatchObject({ slotDiproses: 0, slotDilewati: 1, slotDitutup: 0 });
    expect(r.terapkan).toHaveLength(0);
  });

  it("BUTUH_EKSTERNAL → stok & harga diambil di luar transaksi lalu diteruskan ke terapkan", async () => {
    const r = repoPalsu({ evaluasi: { [G1]: butuh } });
    const h = await jalankanCutoff({
      repo: r.repo,
      stok: stokTetap,
      harga: hargaTetap,
      pemegang: "w1",
      sekarang: () => T,
    });
    expect(h.grup).toEqual({ HARGA_TERKUNCI: 1, BATAL_TANPA_TAGIHAN: 1 });
    expect(r.terapkan[0]?.eksternal?.stok?.get(SKU)).toBe(10);
    expect(r.terapkan[1]?.eksternal).toBeUndefined();
    expect(h.slotDitutup).toBe(1);
  });

  it("galat satu grup tidak menghentikan grup lain; log hanya nama kelas (tanpa pesan)", async () => {
    const r = repoPalsu({ gagal: [G1] });
    const log: PeristiwaCutoff[] = [];
    const h = await jalankanCutoff({
      repo: r.repo,
      stok: stokTetap,
      harga: hargaTetap,
      pemegang: "w1",
      sekarang: () => T,
      catat: (p) => log.push(p),
    });
    expect(h.grup).toEqual({ GALAT: 1, BATAL_TANPA_TAGIHAN: 1 });
    const galat = log.find((p) => p.kode === "CUTOFF_GALAT");
    expect(galat).toMatchObject({ grupId: G1, keterangan: "TypeError" });
    expect(JSON.stringify(log)).not.toContain("rahasia");
  });

  it("lease hilang di tengah (heartbeat gagal) → berhenti, slot tidak ditutup", async () => {
    const r = repoPalsu({ lease: [true, false] });
    const h = await jalankanCutoff({
      repo: r.repo,
      stok: stokTetap,
      harga: hargaTetap,
      pemegang: "w1",
      sekarang: () => T,
    });
    expect(r.terapkan).toHaveLength(1);
    expect(r.ditutup).toHaveLength(0);
    expect(h.slotDitutup).toBe(0);
  });

  it("grup sebanyak batas → slot tidak ditutup di putaran ini; terlambat > 2 menit dicatat", async () => {
    const r = repoPalsu({});
    const log: PeristiwaCutoff[] = [];
    await jalankanCutoff({
      repo: r.repo,
      stok: stokTetap,
      harga: hargaTetap,
      pemegang: "w1",
      batasGrup: 2,
      sekarang: () => new Date("2030-01-01T00:05:00Z"),
      catat: (p) => log.push(p),
    });
    expect(r.ditutup).toHaveLength(0);
    expect(log.some((p) => p.kode === "CUTOFF_TERLAMBAT")).toBe(true);
  });
});

describe("buatPortStokCutoff", () => {
  const ok = (qty: number, sku = SKU): Promise<StokTerkonfirmasi> =>
    Promise.resolve({ grupId: G1, skuId: sku, qtyTersedia: qty, dataPada: T.toISOString() });
  const keb = [{ skuId: SKU, qtySatuanDasar: 3 }];

  it("kunci idempotensi konfirmasi:{grup}:v{n}; klaim grup lain dikurangkan, tidak pernah < 0", async () => {
    const kunci: string[] = [];
    const port = buatPortStokCutoff({
      inventory: {
        konfirmasiStok: (r) => {
          kunci.push(r.kunciIdempotensi);
          return ok(7);
        },
      },
      repo: { klaimStokGrupLain: () => Promise.resolve(new Map([[SKU, 5]])) },
    });
    expect((await port({ grupId: G1, gudangId: GUDANG, kebutuhan: keb }))?.get(SKU)).toBe(2);
    expect(kunci).toEqual([`konfirmasi:${G1}:v1`]);
    const port2 = buatPortStokCutoff({
      inventory: { konfirmasiStok: () => ok(3) },
      repo: { klaimStokGrupLain: () => Promise.resolve(new Map([[SKU, 9]])) },
    });
    expect((await port2({ grupId: G1, gudangId: GUDANG, kebutuhan: keb }))?.get(SKU)).toBe(0);
  });

  it("galat sementara diulang; habis percobaan / galat permanen / jawaban SKU lain → null", async () => {
    let n = 0;
    const sementara = buatPortStokCutoff({
      inventory: {
        konfirmasiStok: () => {
          n++;
          return n < 3 ? Promise.reject(new InventoryError("SUMBER_TIDAK_TERJANGKAU", "t")) : ok(4);
        },
      },
      repo: { klaimStokGrupLain: () => Promise.resolve(new Map()) },
      tidur: () => Promise.resolve(),
    });
    expect((await sementara({ grupId: G1, gudangId: GUDANG, kebutuhan: keb }))?.get(SKU)).toBe(4);
    const habis = buatPortStokCutoff({
      inventory: {
        konfirmasiStok: () => Promise.reject(new InventoryError("SUMBER_TIDAK_TERJANGKAU", "t")),
      },
      repo: { klaimStokGrupLain: () => Promise.resolve(new Map()) },
      tidur: () => Promise.resolve(),
    });
    expect(await habis({ grupId: G1, gudangId: GUDANG, kebutuhan: keb })).toBeNull();
    let panggil = 0;
    const permanen = buatPortStokCutoff({
      inventory: {
        konfirmasiStok: () => {
          panggil++;
          return Promise.reject(new InventoryError("KONFLIK_IDEMPOTENSI", "k"));
        },
      },
      repo: { klaimStokGrupLain: () => Promise.resolve(new Map()) },
      tidur: () => Promise.resolve(),
    });
    expect(await permanen({ grupId: G1, gudangId: GUDANG, kebutuhan: keb })).toBeNull();
    expect(panggil).toBe(1);
    const salah = buatPortStokCutoff({
      inventory: { konfirmasiStok: () => ok(4, "0000000c-0000-4000-8000-000000000009") },
      repo: { klaimStokGrupLain: () => Promise.resolve(new Map()) },
    });
    expect(await salah({ grupId: G1, gudangId: GUDANG, kebutuhan: keb })).toBeNull();
  });
});
