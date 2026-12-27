// Tes unit aturan murni panel admin grup & pesanan (T-039). Tanpa angka bisnis.
import { describe, expect, it } from "vitest";
import {
  awalSlotWib,
  barisCsv,
  batasTahanGrup,
  cekSlotTujuan,
  halanganBatalSlot,
  labelPeserta,
  samarkanHp,
  selCsv,
  tindakanTinjauan,
} from "./admin-grup.js";

describe("T-039 aturan admin grup", () => {
  it("halangan batal slot: hanya HARGA_TERKUNCI dipindah; DITAHAN/DIPROSES/pra-cut-off menghalangi", () => {
    expect(halanganBatalSlot([])).toBeNull();
    expect(halanganBatalSlot(["HARGA_TERKUNCI", "BATAL", "SELESAI", "GAGAL"])).toBeNull();
    expect(halanganBatalSlot(["HARGA_TERKUNCI", "DITAHAN"])).toBe("ADA_GRUP_DITAHAN");
    expect(halanganBatalSlot(["DIPROSES"])).toBe("ADA_GRUP_DIPROSES");
    for (const s of ["DIBUKA", "AKTIF", "TAGIHAN_TERBIT"]) {
      expect(halanganBatalSlot(["HARGA_TERKUNCI", s])).toBe("SLOT_BELUM_CUTOFF");
    }
    for (const s of ["CUT_OFF", "LANJUT_SATUAN", "X"]) {
      expect(halanganBatalSlot([s])).toBe("ADA_GRUP_STATUS_LAIN");
    }
  });

  it("slot tujuan: zona sama, DIBUKA, belum dimulai, bukan slot asal", () => {
    const kini = new Date("2030-01-01T00:00:00Z");
    const asal = { id: "a", zonaId: "z", status: "DITUTUP", mulaiPada: kini };
    const ok = {
      id: "b",
      zonaId: "z",
      status: "DIBUKA",
      mulaiPada: new Date("2030-01-02T00:00:00Z"),
      cutOffPada: new Date("2030-01-01T12:00:00Z"),
    };
    expect(cekSlotTujuan(asal, ok, kini)).toBeNull();
    expect(cekSlotTujuan(asal, { ...ok, id: "a" }, kini)).toBe("SLOT_TUJUAN_SAMA");
    expect(cekSlotTujuan(asal, { ...ok, zonaId: "y" }, kini)).toBe("SLOT_TUJUAN_BEDA_ZONA");
    expect(cekSlotTujuan(asal, { ...ok, status: "DITUTUP" }, kini)).toBe(
      "SLOT_TUJUAN_TIDAK_DIBUKA",
    );
    expect(cekSlotTujuan(asal, { ...ok, mulaiPada: kini }, kini)).toBe("SLOT_TUJUAN_SUDAH_LEWAT");
  });

  it("BT-02: slot tujuan yang cut-off-nya sudah lewat (atau tidak diketahui) ditolak", () => {
    const kini = new Date("2030-01-01T00:00:00Z");
    const asal = { id: "a", zonaId: "z", status: "DITUTUP", mulaiPada: kini };
    const ok = {
      id: "b",
      zonaId: "z",
      status: "DIBUKA",
      mulaiPada: new Date("2030-01-02T00:00:00Z"),
    };
    expect(cekSlotTujuan(asal, { ...ok, cutOffPada: kini }, kini)).toBe("SLOT_TUJUAN_LEWAT_CUTOFF");
    expect(cekSlotTujuan(asal, { ...ok, cutOffPada: new Date("2029-12-31T23:59:59Z") }, kini)).toBe(
      "SLOT_TUJUAN_LEWAT_CUTOFF",
    );
    expect(cekSlotTujuan(asal, ok, kini)).toBe("SLOT_TUJUAN_LEWAT_CUTOFF");
    expect(cekSlotTujuan(asal, { ...ok, cutOffPada: new Date(Number.NaN) }, kini)).toBe(
      "SLOT_TUJUAN_LEWAT_CUTOFF",
    );
    expect(
      cekSlotTujuan(asal, { ...ok, cutOffPada: new Date("2030-01-01T00:00:01Z") }, kini),
    ).toBeNull();
  });

  it("awal slot WIB & batas tahan F-13 (menit siap picking kosong → awal slot)", () => {
    const m = awalSlotWib("2030-02-10", "09:00");
    expect(m?.toISOString()).toBe("2030-02-10T02:00:00.000Z");
    expect(awalSlotWib("10-02-2030", "09:00")).toBeNull();
    expect(awalSlotWib("2030-02-10", "9")).toBeNull();
    if (!m) throw new Error("format");
    expect(batasTahanGrup(m, null).toISOString()).toBe("2030-02-10T02:00:00.000Z");
    expect(batasTahanGrup(m, 120).toISOString()).toBe("2030-02-10T00:00:00.000Z");
    expect(batasTahanGrup(m, -5).toISOString()).toBe("2030-02-10T02:00:00.000Z");
  });

  it("HP tersamar & label peserta tanpa PII", () => {
    expect(samarkanHp("+6281234567890")).toBe("+62812*****890");
    expect(samarkanHp("+62812345678")).toBe("+62812***678");
    expect(samarkanHp("0812")).toBeNull();
    expect(samarkanHp(null)).toBeNull();
    expect(labelPeserta(1, true)).toBe("Host (Anggota 1)");
    expect(labelPeserta(3, false)).toBe("Anggota 3");
  });

  it("CSV aman: kutip, CRLF, dan injeksi formula dinetralkan", () => {
    expect(selCsv("biasa")).toBe("biasa");
    // Excel id-ID memecah sel tanpa kutip di `;` (audit T-040, CWE-1236).
    expect(selCsv("Budi;=1+1")).toBe('"Budi;=1+1"');
    expect(selCsv("Jl. A;=2+3")).toBe('"Jl. A;=2+3"');
    expect(selCsv("a\tb")).toBe('"a\tb"');
    expect(selCsv('a,"b"')).toBe('"a,""b"""');
    expect(selCsv("=HYPERLINK(1)")).toBe(`"'=HYPERLINK(1)"`);
    expect(selCsv("+62")).toBe(`"'+62"`);
    expect(selCsv("@x")).toBe(`"'@x"`);
    expect(selCsv(-5)).toBe("-5");
    expect(selCsv("  =1+1")).toBe(`"'  =1+1"`);
    expect(selCsv("\n=1")).toBe(`"'\n=1"`);
    expect(selCsv("＝SUM(A1)")).toBe(`"'＝SUM(A1)"`);
    expect(selCsv(null)).toBe("");
    expect(barisCsv(["a", 1, null])).toBe("a,1,\r\n");
  });

  it("tindakan tinjauan hanya yang ditetapkan dokumen", () => {
    expect(tindakanTinjauan("GRUP_DITAHAN", "TERBUKA", "DITAHAN").tindakan).toEqual([
      "LEPAS_TAHAN",
      "BATALKAN_GRUP",
    ]);
    expect(tindakanTinjauan("GRUP_DITAHAN", "TERBUKA", "BATAL").tindakan).toEqual([
      "TUTUP_CATATAN",
    ]);
    expect(tindakanTinjauan("GRUP_DITAHAN", "SELESAI", "DITAHAN").tindakan).toEqual([]);
    for (const j of ["PEMBAYARAN_YATIM", "MODAL_PECAHAN"]) {
      const t = tindakanTinjauan(j, "TERBUKA", null);
      expect(t.tindakan).toEqual([]);
      expect(t.menunggu).not.toBeNull();
    }
    // T-065 (TT-04/AG-02/AG-03): tindakan uang four-eyes.
    expect(tindakanTinjauan("NOMINAL_TIDAK_COCOK", "TERBUKA", null)).toEqual({
      tindakan: ["TUTUP_TAGIHAN"],
      menunggu: null,
    });
    expect(tindakanTinjauan("DANA_DITAHAN", "TERBUKA", null)).toEqual({
      tindakan: ["LEPAS_DANA"],
      menunggu: null,
    });
    expect(tindakanTinjauan("DANA_DITAHAN", "SELESAI", null).tindakan).toEqual([]);
  });
});
