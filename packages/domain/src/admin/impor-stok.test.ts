// TC-MG-030 (T-079, spec T-077 §6.4): pengurai & perencana impor CSV stok per gudang. SEMUA ANGKA FIKTIF.
import { describe, expect, it } from "vitest";
import {
  bacaBerkasImporStok,
  kunciStok,
  rencanakanImporStok,
  templateCsvImporStok,
  uraiBarisImporStok,
  type KonteksRencanaImporStok,
} from "./impor-stok.js";

// Domain dikompilasi tanpa lib DOM/Node; TextEncoder tersedia global di Node & peramban.
declare const TextEncoder: new () => { encode(s: string): Uint8Array };
const enc = (t: string) => new TextEncoder().encode(t);
const GA = "0190c000-0000-7000-8000-00000000000a";
const GB = "0190c000-0000-7000-8000-00000000000b";
const GN = "0190c000-0000-7000-8000-00000000000c";
const S1 = "0190d000-0000-7000-8000-000000000001";
const S2 = "0190d000-0000-7000-8000-000000000002";

function baca(teks: string) {
  const h = bacaBerkasImporStok(enc(teks));
  if (!h.ok) throw new Error(JSON.stringify(h.galat));
  return h.baris.map(uraiBarisImporStok);
}

const konteks = (o: Partial<KonteksRencanaImporStok> = {}): KonteksRencanaImporStok => ({
  gudang: [
    { id: GA, kode: "g-a", aktif: true, berjalan: false },
    { id: GB, kode: "g-b", aktif: true, berjalan: false },
    { id: GN, kode: "g-n", aktif: false, berjalan: false },
  ],
  cakupan: null,
  skuAda: new Map([
    ["SKU-1", S1],
    ["SKU-2", S2],
  ]),
  stok: new Map([
    [kunciStok(GA, S1), { tersedia: 10, terikat: 4 }],
    [kunciStok(GB, S1), { tersedia: 0, terikat: 0 }],
  ]),
  ...o,
});

const kode = (r: ReturnType<typeof rencanakanImporStok>, i: number) =>
  r.baris[i]?.galat.map((g) => g.kode) ?? [];

describe("TC-MG-030 impor stok: pengurai", () => {
  it("formula & angka tidak sah ditolak per baris; negatif = ANGKA_NEGATIF", () => {
    const b = baca(
      "sku_sumber,kode_gudang,tersedia\n=CMD(),g-a,1\nsku-1,g-a,-3\nsku-1,g-a,1.000\nsku-1,g-a,abc\nsku-1,g-a,\n",
    );
    expect(b[0]?.galat.map((g) => g.kode)).toContain("SEL_FORMULA");
    expect(b[1]?.galat.map((g) => g.kode)).toEqual(["ANGKA_NEGATIF"]);
    expect(b[2]?.galat.map((g) => g.kode)).toEqual(["ANGKA_TIDAK_SAH"]);
    expect(b[3]?.galat.map((g) => g.kode)).toEqual(["ANGKA_TIDAK_SAH"]);
    expect(b[4]?.galat.map((g) => g.kode)).toEqual(["WAJIB_DIISI"]);
  });

  it("kolom wajib judul: sku_sumber & tersedia; kolom tak dikenal ditolak (pembaca T-038 yang sama)", () => {
    const h = bacaBerkasImporStok(enc("sku_sumber,kode_gudang\nsku-1,g-a\n"));
    expect(h.ok).toBe(false);
    const h2 = bacaBerkasImporStok(enc("sku_sumber,tersedia,harga\nsku-1,1,2\n"));
    expect(h2.ok).toBe(false);
  });

  it("baris contoh template selalu ditolak", () => {
    const h = bacaBerkasImporStok(enc(templateCsvImporStok(";")));
    expect(h.ok && h.pemisah).toBe(";");
    if (!h.ok) return;
    const b = h.baris.map(uraiBarisImporStok);
    expect(b.every((x) => x.galat.some((g) => g.kode === "BARIS_CONTOH"))).toBe(true);
  });
});

describe("TC-MG-030 impor stok: rencana", () => {
  it("kode kosong + 1 gudang (aktif + nonaktif berjalan) → gudang itu", () => {
    const k = konteks({
      gudang: [
        { id: GA, kode: "g-a", aktif: true, berjalan: false },
        { id: GN, kode: "g-n", aktif: false, berjalan: false },
      ],
    });
    const r = rencanakanImporStok(baca("sku_sumber,tersedia\nsku-1,12\n"), k);
    expect(r.baris[0]).toMatchObject({ aksi: "UBAH", gudangId: GA, kodeGudang: "g-a" });
    expect(r.bisaDiterapkan).toBe(true);
  });

  it("kode kosong + 2 gudang → KODE_GUDANG_WAJIB (nonaktif berjalan ikut dihitung)", () => {
    const r = rencanakanImporStok(baca("sku_sumber,kode_gudang,tersedia\nsku-1,,12\n"), konteks());
    expect(kode(r, 0)).toEqual(["KODE_GUDANG_WAJIB"]);
    const k = konteks({
      gudang: [
        { id: GA, kode: "g-a", aktif: true, berjalan: false },
        { id: GN, kode: "g-n", aktif: false, berjalan: true },
      ],
    });
    expect(kode(rencanakanImporStok(baca("sku_sumber,tersedia\nsku-1,12\n"), k), 0)).toEqual([
      "KODE_GUDANG_WAJIB",
    ]);
  });

  it("gudang tak dikenal = di luar cakupan: galat & pesan IDENTIK", () => {
    const tak = rencanakanImporStok(
      baca("sku_sumber,kode_gudang,tersedia\nsku-1,g-acak,1\n"),
      konteks({ cakupan: [GA] }),
    );
    const luar = rencanakanImporStok(
      baca("sku_sumber,kode_gudang,tersedia\nsku-1,g-b,1\n"),
      konteks({ cakupan: [GA] }),
    );
    expect(luar.baris[0]?.galat).toEqual(tak.baris[0]?.galat);
    expect(kode(luar, 0)).toEqual(["GUDANG_TIDAK_DIKENAL"]);
    expect(luar.baris[0]?.terikat).toBeNull();
    // Kode kosong: hanya gudang DALAM cakupan dihitung (CWE-203) — gudang luar cakupan tidak mengubah hasil.
    const satu = konteks({
      gudang: [{ id: GB, kode: "g-b", aktif: true, berjalan: false }],
      cakupan: [GA],
    });
    const nol = konteks({ gudang: [], cakupan: [GA] });
    const kosong = baca("sku_sumber,tersedia\nsku-1,1\n");
    expect(kode(rencanakanImporStok(kosong, satu), 0)).toEqual(["KODE_GUDANG_WAJIB"]);
    expect(rencanakanImporStok(kosong, satu).baris[0]?.galat).toEqual(
      rencanakanImporStok(kosong, nol).baris[0]?.galat,
    );
    // TERBATAS dengan satu gudang cakupan di antara banyak gudang → gudang cakupan itu.
    const banyak = konteks({ cakupan: [GB] });
    expect(rencanakanImporStok(kosong, banyak).baris[0]).toMatchObject({
      gudangId: GB,
      aksi: "UBAH",
    });
  });

  it("gudang nonaktif boleh disebut eksplisit; kode tidak peka huruf besar", () => {
    const r = rencanakanImporStok(
      baca("sku_sumber,kode_gudang,tersedia\nsku-2,G-N,3\n"),
      konteks(),
    );
    expect(r.baris[0]).toMatchObject({ aksi: "BARU", gudangId: GN, tersediaLama: null });
  });

  it("pasangan (sku, gudang) ganda → BARIS_GANDA di semua kemunculan; berkas tidak bisa diterapkan (atomik)", () => {
    const r = rencanakanImporStok(
      baca("sku_sumber,kode_gudang,tersedia\nsku-1,g-a,1\nSKU-1,g-a,2\nsku-2,g-a,5\n"),
      konteks(),
    );
    expect(kode(r, 0)).toEqual(["BARIS_GANDA"]);
    expect(kode(r, 1)).toEqual(["BARIS_GANDA"]);
    expect(r.baris[2]?.aksi).toBe("BARU");
    expect(r.bisaDiterapkan).toBe(false);
  });

  it("pindah A → B (dua baris): BARU/UBAH, urut (gudang, sku); di bawah terikat → peringatan & konfirmasi", () => {
    const r = rencanakanImporStok(
      baca("sku_sumber,kode_gudang,tersedia\nsku-1,g-b,7\nsku-1,g-a,3\n"),
      konteks(),
    );
    expect(r.perubahan.map((p) => [p.gudangId, p.tersediaLama, p.tersediaBaru])).toEqual([
      [GA, 10, 3],
      [GB, 0, 7],
    ]);
    expect(r.baris[1]).toMatchObject({ terikat: 4, diBawahTerikat: true });
    expect(r.perluKonfirmasi).toBe(true);
    expect(r.ringkas).toMatchObject({ ubah: 2, diBawahTerikat: 1, galat: 0 });
    expect(r.perGudang.map((g) => g.kode)).toEqual(["g-a", "g-b"]);
  });

  it("TETAP tanpa perubahan → tidak bisa diterapkan; SKU tak dikenal & tersedia_sebelum beda → galat", () => {
    const t = rencanakanImporStok(
      baca("sku_sumber,kode_gudang,tersedia\nsku-1,g-a,10\n"),
      konteks(),
    );
    expect(t.baris[0]?.aksi).toBe("TETAP");
    expect(t.bisaDiterapkan).toBe(false);
    const g = rencanakanImporStok(
      baca(
        "sku_sumber,kode_gudang,tersedia,tersedia_sebelum\nsku-9,g-a,1,\nsku-1,g-a,11,9\nsku-2,g-b,1,0\n",
      ),
      konteks(),
    );
    expect(kode(g, 0)).toEqual(["SKU_TIDAK_DIKENAL"]);
    expect(kode(g, 1)).toEqual(["TERSEDIA_SEBELUM_BEDA"]);
    // Baris stok belum ada dibandingkan sebagai 0.
    expect(g.baris[2]?.aksi).toBe("BARU");
  });

  it("tanda berubah bila stok tersimpan berubah", () => {
    const b = baca("sku_sumber,kode_gudang,tersedia\nsku-1,g-a,12\n");
    const a = rencanakanImporStok(b, konteks());
    const c = rencanakanImporStok(
      b,
      konteks({ stok: new Map([[kunciStok(GA, S1), { tersedia: 11, terikat: 4 }]]) }),
    );
    expect(a.tanda).not.toBe(c.tanda);
    expect(rencanakanImporStok(b, konteks()).tanda).toBe(a.tanda);
  });
});
