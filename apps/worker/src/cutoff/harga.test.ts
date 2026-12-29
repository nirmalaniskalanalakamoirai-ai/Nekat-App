// Tes unit port harga cut-off (T-023): engine harga atas snapshot katalog yang sama dengan kartu/detail.
// Angka fiktif dari fixture katalog (bukan harga/modal NEKAT).
import { KONFIGURASI_HARGA_BAWAAN, type PembacaSnapshotInventori } from "@nekat/domain";
import type { NamaSumberInventory } from "@nekat/shared";
import { describe, expect, it } from "vitest";
// Fixture katalog khusus tes (tidak diekspor paket domain, tidak ikut build).
import {
  dataDari,
  produkSederhana,
  SEKARANG,
  uid,
} from "../../../../packages/domain/src/katalog/fixture.test-util.js";
import { petaHarga } from "./harga-peta.test-util.js";
import { buatPortHargaCutoff } from "./harga.js";

const GUDANG = uid(9);

interface OpsiUji {
  readonly sumber?: NamaSumberInventory;
  readonly maksUmurDataMenit?: number;
  readonly batasKonfigMenit?: number | null;
}

function port(produk = [produkSederhana(1)], gagal = false, u: OpsiUji = {}) {
  const { data, stok, modal } = dataDari(produk);
  const snapshot: PembacaSnapshotInventori = {
    stok: (ids) =>
      Promise.resolve(
        ids.flatMap((id) => {
          const s = stok.get(id);
          return s
            ? [{ skuId: id, gudangId: GUDANG, tersedia: s.tersedia, dataPada: s.dataPada }]
            : [];
        }),
      ),
    modal: (ids) =>
      Promise.resolve(
        [...modal.entries()]
          .map(([k, m]) => {
            const [skuId = "", jenis = ""] = k.split("\u0000");
            return { skuId, jenis, modalRp: m.modal, dataPada: m.dataPada };
          })
          .filter((m) => ids.includes(m.skuId)),
      ),
  };
  return buatPortHargaCutoff({
    repo: {
      muatData: () => (gagal ? Promise.reject(new Error("db")) : Promise.resolve(data)),
      idGudang: () => Promise.resolve(GUDANG),
      petaZonaGudang: () => Promise.resolve({ versi: "1", peta: new Map<string, string>() }),
      versiLokasi: () => Promise.resolve("1"),
    },
    snapshot,
    sumber: u.sumber ?? "local",
    konfigurasiHarga: {
      ...KONFIGURASI_HARGA_BAWAAN,
      batasUsiaModalMenit: u.batasKonfigMenit ?? null,
    },
    maksUmurDataMenit: u.maksUmurDataMenit ?? 15,
  });
}

describe("buatPortHargaCutoff", () => {
  it("satuan tayang → modal terkini + harga sel valid per level", async () => {
    const sj = uid(3001);
    const r = await port()({ gudangId: GUDANG, satuanJualIds: [sj], sekarang: SEKARANG });
    expect(petaHarga(r)?.get(sj)).toEqual({
      modalRp: 1_000,
      hargaPerLevel: { SATUAN: 1_200, MITRA_GROSIR: 1_100, FRANCHISE: null },
    });
    expect(r.ppnFaktor).toBeNull();
  });

  it("satuan tidak tayang / tidak dikenal → entri tetap ada dengan modal null (gagal tertutup)", async () => {
    const tanpaModal = produkSederhana(2, {
      sku: [
        {
          id: uid(2002),
          kodeSku: "UJI-2",
          stok: 10,
          satuan: [{ id: uid(3002), jenis: "PCS_1", isi: 1, modal: null, satuanRp: 1_200 }],
        },
      ],
    });
    const r = await port([tanpaModal])({
      gudangId: GUDANG,
      satuanJualIds: [uid(3002), uid(3999)],
      sekarang: SEKARANG,
    });
    expect(petaHarga(r)?.get(uid(3002))).toEqual({ modalRp: null, hargaPerLevel: {} });
    expect(petaHarga(r)?.get(uid(3999))).toEqual({ modalRp: null, hargaPerLevel: {} });
  });

  it("sumber gagal → harga null (grup DITAHAN HARGA_TIDAK_TERSEDIA bila ada alokasi)", async () => {
    const r = await port(
      undefined,
      true,
    )({
      gudangId: GUDANG,
      satuanJualIds: [uid(3001)],
      sekarang: SEKARANG,
    });
    expect(r.harga).toBeNull();
  });

  // T-023b (TEMUAN T-044 #1): batas usia modal P-10 diturunkan dari sumber + maksUmurDataMenit, sama
  // dengan checkout. Data modal fixture berumur tepat 60 menit terhadap SEKARANG.
  describe("kesegaran modal P-10", () => {
    const tanya = (u: OpsiUji) =>
      port(
        undefined,
        false,
        u,
      )({ gudangId: GUDANG, satuanJualIds: [uid(3001)], sekarang: SEKARANG });

    it("mode gudang, modal 60 mnt > P-10 15 mnt → modal null walau konfigurasi harga bawaan null", async () => {
      const r = await tanya({ sumber: "gudang", maksUmurDataMenit: 15 });
      expect(petaHarga(r)?.get(uid(3001))).toEqual({ modalRp: null, hargaPerLevel: {} });
    });

    it("mode gudang, umur tepat sama dengan P-10 → masih segar, modal dipakai", async () => {
      const r = await tanya({ sumber: "gudang", maksUmurDataMenit: 60 });
      expect(petaHarga(r)?.get(uid(3001))?.modalRp).toBe(1_000);
    });

    it("mode gudang, konfigurasi harga lebih ketat dari P-10 → yang lebih ketat dipakai", async () => {
      const r = await tanya({ sumber: "gudang", maksUmurDataMenit: 120, batasKonfigMenit: 30 });
      expect(petaHarga(r)?.get(uid(3001))?.modalRp).toBeNull();
    });

    it("mode local → P-10 tidak berlaku (sama dengan checkout), modal dipakai", async () => {
      const r = await tanya({ sumber: "local", maksUmurDataMenit: 15 });
      expect(petaHarga(r)?.get(uid(3001))?.modalRp).toBe(1_000);
    });

    it.each([0, -1, Number.NaN, 1.5])(
      "mode gudang, P-10 tidak sah (%s) → harga null (gagal tertutup)",
      async (maks) => {
        const r = await tanya({ sumber: "gudang", maksUmurDataMenit: maks });
        expect(r.harga).toBeNull();
      },
    );
  });
});

// T-054: cache snapshot hanya dipakai ulang bila versi harga/modal SKU yang diminta tidak berubah.
describe("buatPortHargaCutoff — cache berversi (T-054)", () => {
  const sj = uid(3001);
  const sku = uid(2001);

  function siapkan(o: { versi?: boolean; gagalVersi?: boolean } = {}) {
    const { data } = dataDari([produkSederhana(1)]);
    const hitung = { muat: 0, versi: 0 };
    let v = "v1";
    /** Versi berubah tepat di tengah penyusunan berikutnya (antara bacaan sebelum & sesudah). */
    let ubahSaatMuat = false;
    const p = buatPortHargaCutoff({
      repo: {
        muatData: () => {
          hitung.muat++;
          if (ubahSaatMuat) {
            ubahSaatMuat = false;
            v = `${v}'`;
          }
          return Promise.resolve(data);
        },
        idGudang: () => Promise.resolve(GUDANG),
        petaZonaGudang: () => Promise.resolve({ versi: "1", peta: new Map<string, string>() }),
        versiLokasi: () => Promise.resolve("1"),
      },
      snapshot: { stok: () => Promise.resolve([]), modal: () => Promise.resolve([]) },
      ...(o.versi === false
        ? {}
        : {
            versi: {
              versiPerSku: () => {
                hitung.versi++;
                return o.gagalVersi
                  ? Promise.reject(new Error("db"))
                  : Promise.resolve(new Map([[sku, v]]));
              },
            },
          }),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
    });
    const tanya = (dtk = 0) =>
      p({
        gudangId: GUDANG,
        satuanJualIds: [sj],
        sekarang: new Date(SEKARANG.getTime() + dtk * 1_000),
      });
    return {
      tanya,
      hitung,
      ubah: () => {
        v = `${v}+`;
      },
      ubahDiTengahPenyusunan: () => {
        ubahSaatMuat = true;
      },
    };
  }

  it("versi sama di dalam jendela → snapshot dipakai ulang", async () => {
    const s = siapkan();
    await s.tanya(0);
    await s.tanya(5);
    expect(s.hitung.muat).toBe(1);
  });

  it("versi berubah → disusun ulang walau masih di dalam jendela waktu", async () => {
    const s = siapkan();
    await s.tanya(0);
    s.ubah();
    await s.tanya(5);
    expect(s.hitung.muat).toBe(2);
  });

  it("lewat jendela waktu → disusun ulang walau versi sama", async () => {
    const s = siapkan();
    await s.tanya(0);
    await s.tanya(31);
    expect(s.hitung.muat).toBe(2);
  });

  it("versi berubah DI TENGAH penyusunan → snapshot itu tidak dianggap mencerminkan versi baru", async () => {
    const s = siapkan();
    s.ubahDiTengahPenyusunan();
    await s.tanya(0);
    await s.tanya(5);
    expect(s.hitung.muat).toBe(2);
  });

  it("tanpa pembaca versi → tanpa cache (setiap panggilan menyusun ulang)", async () => {
    const s = siapkan({ versi: false });
    await s.tanya(0);
    await s.tanya(1);
    expect(s.hitung.muat).toBe(2);
    expect(s.hitung.versi).toBe(0);
  });

  it("pembaca versi gagal → harga null (gagal tertutup, grup DITAHAN HARGA_TIDAK_TERSEDIA)", async () => {
    const s = siapkan({ gagalVersi: true });
    expect((await s.tanya(0)).harga).toBeNull();
  });
});

// T-055: galat sementara sumber (SQLSTATE/jaringan, klasifikasi SAMA dengan job J-05) → "SEMENTARA" (diulang
// putaran berikutnya), bukan null (DITAHAN HARGA_TIDAK_TERSEDIA). Galat lain tetap gagal tertutup.
describe("buatPortHargaCutoff — galat sementara (T-055)", () => {
  const galatPg = (code: string, pesan = "galat pg") => Object.assign(new Error(pesan), { code });
  const dibungkus = (sebab: unknown) => new Error("Failed query", { cause: sebab });

  function portGagal(galat: unknown, di: "muat" | "versi" | "snapshot" = "muat") {
    const { data } = dataDari([produkSederhana(1)]);
    // Sengaja juga menolak dengan nilai bukan Error (kasus "bukan Error" → gagal tertutup).
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
    const tolak = () => Promise.reject(galat);
    return buatPortHargaCutoff({
      repo: {
        muatData: () => (di === "muat" ? tolak() : Promise.resolve(data)),
        idGudang: () => Promise.resolve(GUDANG),
        petaZonaGudang: () => Promise.resolve({ versi: "1", peta: new Map<string, string>() }),
        versiLokasi: () => Promise.resolve("1"),
      },
      snapshot: {
        stok: () => (di === "snapshot" ? tolak() : Promise.resolve([])),
        modal: () => Promise.resolve([]),
      },
      versi: {
        versiPerSku: () =>
          di === "versi" ? tolak() : Promise.resolve(new Map([[uid(2001), "v1"]])),
      },
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
    })({ gudangId: GUDANG, satuanJualIds: [uid(3001)], sekarang: SEKARANG });
  }

  it.each([
    ["40001 serialisasi", galatPg("40001")],
    ["40P01 deadlock", galatPg("40P01")],
    ["55P03 lock_timeout", galatPg("55P03")],
    ["57014 statement_timeout", galatPg("57014")],
    ["57P01 admin_shutdown", galatPg("57P01")],
    ["08006 koneksi putus", galatPg("08006")],
    ["ECONNRESET", galatPg("ECONNRESET")],
    ["pesan driver 'Connection terminated'", new Error("Connection terminated unexpectedly")],
    ["SQLSTATE dibungkus drizzle (cause)", dibungkus(galatPg("40P01"))],
  ])("%s → SEMENTARA", async (_n, galat) => {
    const r = await portGagal(galat);
    expect(r.harga).toBe("SEMENTARA");
    expect(typeof r.galat).toBe("string");
    expect(r.ppnFaktor).toEqual(KONFIGURASI_HARGA_BAWAAN.ppnFaktor);
  });

  it("kode galat dibawa untuk log/alert: SQLSTATE dari rantai cause, PESAN_JARINGAN bila hanya pesan", async () => {
    expect((await portGagal(dibungkus(galatPg("40P01")))).galat).toBe("40P01");
    expect((await portGagal(new Error("Connection terminated unexpectedly"))).galat).toBe(
      "PESAN_JARINGAN",
    );
    expect((await portGagal(new Error("db"))).galat).toBeUndefined();
  });

  it.each(["08000", "08001", "08003", "08004", "08006"])(
    "kode koneksi %s → SEMENTARA",
    async (kode) => {
      expect((await portGagal(galatPg(kode))).harga).toBe("SEMENTARA");
    },
  );

  it.each(["versi", "snapshot"] as const)(
    "galat sementara di pembaca %s → SEMENTARA",
    async (di) => {
      expect((await portGagal(galatPg("57014"), di)).harga).toBe("SEMENTARA");
    },
  );

  it.each([
    ["galat biasa", new Error("db")],
    ["23514 check_violation (cacat data)", galatPg("23514")],
    ["42P01 tabel tidak ada", dibungkus(galatPg("42P01"))],
    ["22003 angka di luar batas", galatPg("22003")],
    ["08P01 protocol_violation (kelas 08 bukan koneksi)", galatPg("08P01")],
    ["08007 transaction_resolution_unknown", galatPg("08007")],
    ["bukan Error", "teks"],
  ])("%s → null (gagal tertutup, HARGA_TIDAK_TERSEDIA)", async (_n, galat) => {
    expect((await portGagal(galat)).harga).toBeNull();
  });

  it("galat sementara tidak di-cache: panggilan berikutnya menyusun ulang dan berhasil", async () => {
    const { data } = dataDari([produkSederhana(1)]);
    let gagal = true;
    let muat = 0;
    const p = buatPortHargaCutoff({
      repo: {
        muatData: () => {
          muat++;
          return gagal ? Promise.reject(galatPg("40P01")) : Promise.resolve(data);
        },
        idGudang: () => Promise.resolve(GUDANG),
        petaZonaGudang: () => Promise.resolve({ versi: "1", peta: new Map<string, string>() }),
        versiLokasi: () => Promise.resolve("1"),
      },
      snapshot: { stok: () => Promise.resolve([]), modal: () => Promise.resolve([]) },
      versi: { versiPerSku: () => Promise.resolve(new Map([[uid(2001), "v1"]])) },
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
    });
    const m = { gudangId: GUDANG, satuanJualIds: [uid(3001)], sekarang: SEKARANG };
    expect((await p(m)).harga).toBe("SEMENTARA");
    gagal = false;
    const r = await p(m);
    expect(muat).toBe(2);
    expect(petaHarga(r)?.has(uid(3001))).toBe(true);
  });
});
