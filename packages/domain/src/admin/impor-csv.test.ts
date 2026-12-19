// Tes unit pembaca CSV impor produk (T-038): RFC 4180, BOM, pemisah, batas, injeksi formula, fuzz berkas rusak.
// SEMUA DATA FIKTIF (bukan harga/margin produk).
import { describe, expect, it } from "vitest";

// Domain dikompilasi tanpa lib DOM/Node; TextEncoder tersedia global di Node & peramban.
declare const TextEncoder: new () => { encode(s: string): Uint8Array };
import {
  AWALAN_CONTOH,
  BATAS_IMPOR,
  bacaBerkasImpor,
  deteksiPemisah,
  KOLOM_IMPOR,
  selBerformula,
  templateCsvImpor,
  uraiBarisImpor,
  uraiCsv,
  uraiModal,
  uraiSelHarga,
  type HasilBacaBerkas,
} from "./impor-csv.js";

const enc = new TextEncoder();
const b = (s: string) => enc.encode(s);
const JUDUL = "sku_sumber,kode_satuan,nama,harga_individu";

function ok(h: HasilBacaBerkas) {
  if (!h.ok) throw new Error(`berkas ditolak: ${JSON.stringify(h.galat)}`);
  return h;
}
function kodeBerkas(h: HasilBacaBerkas): string[] {
  return h.ok ? [] : h.galat.map((g) => g.kode);
}

/** PRNG berbenih (mulberry32) agar fuzz deterministik. */
function prng(benih: number) {
  let a = benih >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("pembaca berkas", () => {
  it("UTF-8 tanpa BOM dan dengan BOM menghasilkan baris sama; BOM dicatat", () => {
    const isi = `${JUDUL}\r\nAB-1,PCS_1,Gula Pasir,\r\n`;
    const a = ok(bacaBerkasImpor(b(isi)));
    const c = ok(bacaBerkasImpor(b(`\uFEFF${isi}`)));
    expect(a.adaBom).toBe(false);
    expect(c.adaBom).toBe(true);
    expect(c.baris).toEqual(a.baris);
    expect(a.baris[0]?.sel).toEqual({
      sku_sumber: "AB-1",
      kode_satuan: "PCS_1",
      nama: "Gula Pasir",
      harga_individu: "",
    });
  });

  it("pemisah ; (Excel id-ID) dan , dideteksi; persen berkoma tidak memecah sel", () => {
    const h = ok(bacaBerkasImpor(b("sku_sumber;kode_satuan;harga_individu\nAB-1;PCS_1;12,5%\n")));
    expect(h.pemisah).toBe(";");
    expect(h.baris[0]?.sel.harga_individu).toBe("12,5%");
    expect(deteksiPemisah('a,b,"c;d;e"\n')).toBe(",");
    expect(deteksiPemisah("a\n")).toBeNull();
    expect(kodeBerkas(bacaBerkasImpor(b("sku_sumber\nX\n")))).toEqual(["PEMISAH_TIDAK_DIKENALI"]);
  });

  it("kutip RFC 4180: pemisah & kutip ganda di dalam sel; baris baru di sel ditolak per baris", () => {
    const h = ok(
      bacaBerkasImpor(
        b(`${JUDUL}\nAB-1,PCS_1,"Gula, ""Manis"" 1kg",\nAB-2,PCS_1,"baris\nbaru",\n`),
      ),
    );
    expect(h.baris[0]?.sel.nama).toBe('Gula, "Manis" 1kg');
    expect(h.baris[0]?.galat).toEqual([]);
    expect(h.baris[1]?.nomor).toBe(3);
    expect(h.baris[1]?.galat.map((g) => g.kode)).toEqual(["SEL_KARAKTER_KONTROL"]);
  });

  it("kutip rusak menolak SELURUH berkas (tidak ditebak)", () => {
    expect(kodeBerkas(bacaBerkasImpor(b(`${JUDUL}\nAB-1,PCS_1,Gu"la,\n`)))).toEqual([
      "KUTIP_TIDAK_SAH",
    ]);
    expect(kodeBerkas(bacaBerkasImpor(b(`${JUDUL}\nAB-1,PCS_1,"Gula"x,\n`)))).toEqual([
      "KUTIP_TIDAK_SAH",
    ]);
    expect(kodeBerkas(bacaBerkasImpor(b(`${JUDUL}\nAB-1,PCS_1,"Gula,\n`)))).toEqual([
      "KUTIP_TIDAK_DITUTUP",
    ]);
  });

  it("bukan UTF-8 / biner / kosong / terlalu besar ditolak", () => {
    expect(kodeBerkas(bacaBerkasImpor(new Uint8Array([0x73, 0x6b, 0xff, 0x2c, 0x0a])))).toEqual([
      "BERKAS_BUKAN_UTF8",
    ]);
    expect(kodeBerkas(bacaBerkasImpor(new Uint8Array([0x61, 0x00, 0x2c])))).toEqual([
      "BERKAS_BINER",
    ]);
    expect(kodeBerkas(bacaBerkasImpor(new Uint8Array()))).toEqual(["BERKAS_KOSONG"]);
    expect(kodeBerkas(bacaBerkasImpor(b("\uFEFF \r\n")))).toEqual(["BERKAS_KOSONG"]);
    expect(
      kodeBerkas(bacaBerkasImpor(new Uint8Array(BATAS_IMPOR.maksByte + 1).fill(0x61))),
    ).toEqual(["BERKAS_TERLALU_BESAR"]);
    expect(kodeBerkas(bacaBerkasImpor(b(`${JUDUL}\n`)))).toEqual(["TANPA_BARIS_DATA"]);
  });

  it("judul: kolom tak dikenal, ganda, wajib hilang; judul dinormalisasi (spasi/huruf besar)", () => {
    expect(
      kodeBerkas(bacaBerkasImpor(b("sku_sumber,kode_satuan,harga_indivdu\nA,PCS_1,\n"))),
    ).toEqual(["JUDUL_TIDAK_DIKENAL"]);
    expect(
      kodeBerkas(bacaBerkasImpor(b("sku_sumber,kode_satuan,nama,nama\nA,PCS_1,x,y\n"))),
    ).toEqual(["JUDUL_GANDA"]);
    expect(kodeBerkas(bacaBerkasImpor(b("sku_sumber,nama\nA,x\n")))).toEqual([
      "JUDUL_WAJIB_KOSONG",
    ]);
    const h = ok(bacaBerkasImpor(b(" SKU Sumber ,Kode-Satuan\nA,PCS_1\n")));
    expect(h.kolom).toEqual(["sku_sumber", "kode_satuan"]);
  });

  it("jumlah kolom salah = galat baris; sel kosong berlebih di akhir ditoleransi; baris kosong dilewati", () => {
    const h = ok(bacaBerkasImpor(b(`${JUDUL}\nA,PCS_1\n\n,,,\nB,PCS_1,x,,,\nC,PCS_1,x,,9\n`)));
    expect(h.baris.map((x) => [x.nomor, x.galat.map((g) => g.kode)])).toEqual([
      [2, ["JUMLAH_KOLOM_SALAH"]],
      [5, []],
      [6, ["JUMLAH_KOLOM_SALAH"]],
    ]);
  });

  it("batas baris: tepat maksimum diterima, lebih ditolak", () => {
    const baris = (n: number) =>
      `${JUDUL}\n${Array.from({ length: n }, (_, i) => `S-${String(i)},PCS_1,Nama ${String(i)},`).join("\n")}\n`;
    const h = ok(bacaBerkasImpor(b(baris(BATAS_IMPOR.maksBaris))));
    expect(h.baris).toHaveLength(BATAS_IMPOR.maksBaris);
    expect(kodeBerkas(bacaBerkasImpor(b(baris(BATAS_IMPOR.maksBaris + 1))))).toEqual([
      "BARIS_TERLALU_BANYAK",
    ]);
  });

  it("sel terlalu panjang ditolak per baris", () => {
    const h = ok(
      bacaBerkasImpor(b(`${JUDUL}\nA,PCS_1,${"x".repeat(BATAS_IMPOR.maksPanjangSel + 1)},\n`)),
    );
    expect(h.baris[0]?.galat.map((g) => g.kode)).toEqual(["SEL_TERLALU_PANJANG"]);
  });
});

describe("injeksi formula (CWE-1236) DITOLAK saat membaca", () => {
  const payload = [
    "=1+1",
    "+cmd|' /C calc'!A0",
    "-2+3+cmd|' /C calc'!A0",
    "@SUM(A1)",
    '  =HYPERLINK("x")',
    "\u3000=1",
    "\u00A0@x",
    "＝1+1",
    "＋1",
    "－1+1",
    "＠x",
    "\t=1",
  ];
  it.each(payload)("sel %j → SEL_FORMULA, nilai tidak dipakai", (p) => {
    expect(selBerformula(p)).toBe(true);
    const h = ok(bacaBerkasImpor(b(`${JUDUL}\nA,PCS_1,"${p.replace(/"/g, '""')}",\n`)));
    const r = h.baris[0];
    expect(r?.galat.map((g) => [g.kolom, g.kode])).toEqual([["nama", "SEL_FORMULA"]]);
    expect(r?.sel.nama).toBeUndefined();
  });

  it("formula di kolom kunci/harga juga ditolak; angka negatif polos dilaporkan sebagai galat angka", () => {
    const h = ok(
      bacaBerkasImpor(b(`${JUDUL}\n=A1,PCS_1,x,-10%\nB,PCS_1,x,=1+1\nC,PCS_1,x,-Rp1.000\n`)),
    );
    expect(h.baris[0]?.galat.map((g) => g.kode)).toEqual(["SEL_FORMULA"]);
    expect(h.baris[1]?.galat.map((g) => [g.kolom, g.kode])).toEqual([
      ["harga_individu", "SEL_FORMULA"],
    ]);
    expect(h.baris[2]?.galat).toEqual([]);
    const r = uraiBarisImpor(h.baris[2] ?? { nomor: 0, sel: {}, galat: [] });
    expect(r.galat.map((g) => g.kode)).toEqual(["MARGIN_NEGATIF"]);
    const r0 = uraiBarisImpor(h.baris[0] ?? { nomor: 0, sel: {}, galat: [] });
    expect(r0.galat.map((g) => g.kode)).toContain("MARGIN_NEGATIF");
  });

  it("teks biasa dengan tanda di tengah tidak dianggap formula", () => {
    for (const t of ["Gula 1+1", "Sabun A-B", "x@y", "12,5%", "Rp1.500"]) {
      expect(selBerformula(t)).toBe(false);
    }
  });
});

describe("pengurai nilai", () => {
  it("sel harga (TC-HE-40): format persen & rupiah, polos ditolak, tanpa pembulatan", () => {
    expect(uraiSelHarga("12,5%", "SATUAN")).toEqual({
      ok: true,
      nilai: { mode: "PERSEN", persen: "12,50" },
    });
    expect(uraiSelHarga("12.5 %", "SATUAN")).toMatchObject({ ok: true });
    expect(uraiSelHarga("12,345%", "SATUAN")).toMatchObject({ ok: false, kode: "FORMAT_PERSEN" });
    expect(uraiSelHarga("Rp1.500", "SATUAN")).toEqual({
      ok: true,
      nilai: { mode: "RUPIAH", rupiah: 1500 },
    });
    expect(uraiSelHarga("rp 1500", "SATUAN")).toMatchObject({ ok: true });
    expect(uraiSelHarga("Rp1,5", "SATUAN")).toMatchObject({ ok: false, kode: "FORMAT_HARGA" });
    expect(uraiSelHarga("Rp1.50", "SATUAN")).toMatchObject({ ok: false, kode: "FORMAT_HARGA" });
    expect(uraiSelHarga("12.5", "SATUAN")).toMatchObject({ ok: false, kode: "FORMAT_HARGA" });
    expect(uraiSelHarga("1500", "SATUAN")).toMatchObject({ ok: false, kode: "FORMAT_HARGA" });
    expect(uraiSelHarga("Rp0", "SATUAN")).toMatchObject({ ok: false, kode: "FORMAT_HARGA" });
    expect(uraiSelHarga("-5%", "MITRA_GROSIR")).toMatchObject({
      ok: false,
      kode: "MARGIN_NEGATIF",
    });
    expect(uraiSelHarga("Rp99999999999999999", "SATUAN")).toMatchObject({
      ok: false,
      kode: "ANGKA_OVERFLOW",
    });
  });

  it("modal: rupiah bulat, pecahan ditolak (K-01), 0/negatif ditolak", () => {
    expect(uraiModal("15000")).toEqual({ ok: true, nilai: 15000 });
    expect(uraiModal("Rp15.000")).toEqual({ ok: true, nilai: 15000 });
    expect(uraiModal("15.000,50")).toMatchObject({ ok: false, kode: "MODAL_PECAHAN" });
    expect(uraiModal("0")).toMatchObject({ ok: false, kode: "MODAL_TIDAK_VALID" });
    expect(uraiModal("-1")).toMatchObject({ ok: false, kode: "MODAL_TIDAK_VALID" });
    expect(uraiModal("15rb")).toMatchObject({ ok: false, kode: "FORMAT_MODAL" });
  });

  it("baris: kosong = KOSONG (P-11), HAPUS = kosongkan, kunci wajib, satuan kanonik, ya/tidak", () => {
    const h = ok(
      bacaBerkasImpor(
        b(
          `${KOLOM_IMPOR.join(",")}\nab-1,pcs_1,,,,,,HAPUS,,,HAPUS,,hapus,,ya,TIDAK\n,BOTOL,,,,x,0,,,2027-02-30,,,,,mungkin,\n`,
        ),
      ),
    );
    const [r1, r2] = h.baris.map(uraiBarisImpor);
    expect(r1?.galat).toEqual([]);
    expect(r1?.skuSumber).toBe("ab-1");
    expect(r1?.kodeSatuan).toBe("PCS_1");
    expect(r1?.modal).toEqual({ jenis: "HAPUS" });
    expect(r1?.harga.SATUAN).toEqual({ jenis: "HAPUS" });
    expect(r1?.harga.MITRA_GROSIR).toEqual({ jenis: "KOSONG" });
    expect(r1?.moqGrosir).toEqual({ jenis: "HAPUS" });
    expect(r1?.bebasPpn).toBe(true);
    expect(r1?.aktif).toBe(false);
    expect(r2?.galat.map((g) => [g.kolom, g.kode])).toEqual([
      ["sku_sumber", "WAJIB_DIISI"],
      ["kode_satuan", "SATUAN_TIDAK_VALID"],
      ["isi", "FORMAT_ANGKA"],
      ["berat_gram", "FORMAT_ANGKA"],
      ["kedaluwarsa_timpaan", "FORMAT_TANGGAL"],
      ["bebas_ppn", "FORMAT_YA_TIDAK"],
    ]);
  });
});

describe("template", () => {
  it("template: BOM + CRLF, semua kolom, contoh FIKTIF tanpa modal/harga/MOQ, selalu ditolak saat impor", () => {
    const t = templateCsvImpor();
    expect(t.startsWith("\uFEFF")).toBe(true);
    expect(t).toContain("\r\n");
    const h = ok(bacaBerkasImpor(b(t)));
    expect(h.kolom).toEqual(KOLOM_IMPOR);
    for (const r of h.baris) {
      expect(r.sel.sku_sumber?.startsWith(AWALAN_CONTOH)).toBe(true);
      for (const k of [
        "modal",
        "harga_individu",
        "harga_mitra_grosir",
        "harga_franchise",
        "moq_grosir",
      ] as const) {
        expect(r.sel[k]).toBe("");
      }
      expect(uraiBarisImpor(r).galat.map((g) => g.kode)).toEqual(["BARIS_CONTOH"]);
    }
  });
});

describe("fuzz berkas rusak (PRNG berbenih)", () => {
  const huruf = [
    '"',
    ",",
    ";",
    "\n",
    "\r",
    "=",
    "+",
    "-",
    "@",
    "a",
    "1",
    " ",
    "%",
    "\uFEFF",
    "Rp",
    "\u0000",
    "é",
    "\uFF1D",
  ];
  it("3.000 berkas acak: tidak pernah melempar, hasil selalu terstruktur, tidak ada sel berformula lolos", () => {
    const r = prng(38);
    for (let i = 0; i < 3_000; i++) {
      let s = r() < 0.5 ? `${JUDUL}\n` : "";
      const n = Math.floor(r() * 200);
      for (let j = 0; j < n; j++) s += huruf[Math.floor(r() * huruf.length)] ?? "";
      let bytes = b(s);
      if (r() < 0.1) {
        bytes = new Uint8Array(
          Array.from({ length: Math.floor(r() * 64) }, () => Math.floor(r() * 256)),
        );
      }
      const h = bacaBerkasImpor(bytes);
      if (!h.ok) {
        expect(h.galat.length).toBeGreaterThan(0);
        continue;
      }
      for (const row of h.baris) {
        for (const v of Object.values(row.sel)) expect(selBerformula(v)).toBe(false);
        const u = uraiBarisImpor(row);
        expect(Array.isArray(u.galat)).toBe(true);
      }
    }
  });

  it("mutasi acak berkas sah (sisip/hapus/tukar byte) tidak pernah melempar", () => {
    const r = prng(1038);
    const dasar = b(templateCsvImpor());
    for (let i = 0; i < 2_000; i++) {
      const a = [...dasar];
      const m = 1 + Math.floor(r() * 8);
      for (let j = 0; j < m; j++) {
        const pos = Math.floor(r() * a.length);
        const op = r();
        if (op < 0.33) a.splice(pos, 1);
        else if (op < 0.66) a.splice(pos, 0, Math.floor(r() * 256));
        else a[pos] = [0x22, 0x2c, 0x3b, 0x0a, 0x3d][Math.floor(r() * 5)] ?? 0;
      }
      expect(() => {
        const h = bacaBerkasImpor(new Uint8Array(a));
        if (h.ok) h.baris.forEach(uraiBarisImpor);
      }).not.toThrow();
    }
  });

  it("uraiCsv: jumlah sel konsisten untuk CSV yang ditulis ulang dengan kutip", () => {
    const r = prng(7);
    for (let i = 0; i < 500; i++) {
      const sel = Array.from({ length: 4 }, () =>
        Array.from(
          { length: Math.floor(r() * 6) },
          () => ['"', ",", "x", "\n", " "][Math.floor(r() * 5)],
        ).join(""),
      );
      const teks = `${sel.map((x) => `"${x.replace(/"/g, '""')}"`).join(",")}\r\n`;
      const u = uraiCsv(teks, ",", 10);
      // Rekaman yang semua selnya kosong/spasi = baris kosong → tidak dihitung (tidak ada rekaman).
      const kosong = sel.every((x) => x.trim() === "");
      expect(u.ok && u.rekaman[0]?.sel).toEqual(kosong ? undefined : sel);
    }
  });
});

describe("putaran 1 review (parser)", () => {
  it("rekaman kosong (,,,) tidak dihitung ke batas: 5.000 baris data berselang baris kosong diterima utuh", () => {
    const isi = Array.from(
      { length: BATAS_IMPOR.maksBaris },
      (_, i) => `S-${String(i)},PCS_1,N,\n,,,`,
    ).join("\n");
    const h = ok(bacaBerkasImpor(b(`${JUDUL}\n${isi}\n`)));
    expect(h.baris).toHaveLength(BATAS_IMPOR.maksBaris);
    expect(h.baris.at(-1)?.sel.sku_sumber).toBe(`S-${String(BATAS_IMPOR.maksBaris - 1)}`);
    const lebih = `${isi}\nS-X,PCS_1,N,\n`;
    expect(kodeBerkas(bacaBerkasImpor(b(`${JUDUL}\n${lebih}`)))).toEqual(["BARIS_TERLALU_BANYAK"]);
  });

  it.each(["Gula\u2028Pasir", "Gula\u2029", "\u202EasraP aluG", "Gula\u2066x\u2069", "Gula\u200F"])(
    "karakter bidi/pemisah baris Unicode %j di nama ditolak",
    (nama) => {
      const h = ok(bacaBerkasImpor(b(`${JUDUL}\nA,PCS_1,${nama},\n`)));
      expect(h.baris[0]?.galat.map((g) => [g.kolom, g.kode])).toEqual([
        ["nama", "SEL_KARAKTER_KONTROL"],
      ]);
    },
  );

  it("template pemisah ; (Excel id-ID) terbaca sama dengan versi koma", () => {
    const a = ok(bacaBerkasImpor(b(templateCsvImpor(","))));
    const c = ok(bacaBerkasImpor(b(templateCsvImpor(";"))));
    expect(c.pemisah).toBe(";");
    expect(c.baris).toEqual(a.baris);
  });

  it('baris kosong BERKUTIP (,,"" dan "","","") juga tidak dihitung ke batas', () => {
    const kosong = Array.from({ length: 10 }, (_, i) => (i % 2 ? ',,""' : '"","","",""')).join(
      "\n",
    );
    const data = Array.from(
      { length: BATAS_IMPOR.maksBaris },
      (_, i) => `S-${String(i)},PCS_1,N,`,
    ).join("\n");
    const h = ok(bacaBerkasImpor(b(`${JUDUL}\n${kosong}\n${data}\n`)));
    expect(h.baris).toHaveLength(BATAS_IMPOR.maksBaris);
    expect(h.baris.at(-1)?.sel.sku_sumber).toBe(`S-${String(BATAS_IMPOR.maksBaris - 1)}`);
    expect(kodeBerkas(bacaBerkasImpor(b(`${JUDUL}\n${kosong}\n${data}\nS-X,PCS_1,N,\n`)))).toEqual([
      "BARIS_TERLALU_BANYAK",
    ]);
  });
});
