// Tes unit cut-off grup (T-023). SEMUA ANGKA FIKTIF (bukan harga/margin/modal NEKAT; keputusan #6):
// nilai rupiah di sini hanya data uji agar rumus engine-harga §5.4–§5.5 bisa diperiksa.
import { describe, expect, it } from "vitest";
import {
  alokasiFifo,
  evaluasiBatalDitahan,
  evaluasiCutoff,
  evaluasiLepasTahan,
  kunciJobCutoff,
  kunciKonfirmasiStokCutoff,
  kunciPenanggunganOngkir,
  kunciPickingCutoff,
  kunciWaCutoff,
  putaranKonfirmasi,
  type BarisCutoff,
  type DataGrupCutoff,
  type EksternalCutoff,
  type HargaCutoffSatuan,
  type InvoiceCutoff,
  type KeputusanCutoff,
  type PesertaCutoff,
} from "./cutoff.js";

let urut = 0;
/** UUID uji yang terurut menurut waktu pembuatan (deterministik). */
const id = () => {
  urut++;
  return `00000000-0000-4000-8000-${urut.toString(16).padStart(12, "0")}`;
};

const GRUP = "0000000a-0000-4000-8000-000000000001";
const SJ = "0000000b-0000-4000-8000-000000000001";
const SJ2 = "0000000b-0000-4000-8000-000000000002";
const SKU = "0000000c-0000-4000-8000-000000000001";
const SKU2 = "0000000c-0000-4000-8000-000000000002";
const T0 = new Date("2030-01-01T00:00:00Z");
const menit = (m: number) => new Date(T0.getTime() + m * 60_000);

interface Anggota {
  peserta: PesertaCutoff;
  invoice: InvoiceCutoff;
  baris: BarisCutoff[];
}

/** Satu anggota bayar sendiri, LUNAS, dengan satu baris barang + opsional biaya admin & ongkir. */
function anggota(o: {
  qty?: number;
  harga?: number;
  potongan?: number;
  subsidi?: number;
  admin?: number;
  ongkir?: number;
  lunasMenit?: number;
  status?: string;
  satuanJualId?: string;
  skuId?: string;
  isi?: number;
  bebasPpn?: boolean;
  level?: string;
}): Anggota {
  const akunId = id();
  const pesertaId = id();
  const invoiceId = id();
  const qty = o.qty ?? 1;
  const harga = o.harga ?? 1_000;
  const potongan = o.potongan ?? 0;
  const subsidi = o.subsidi ?? 0;
  const baris: BarisCutoff[] = [
    {
      id: id(),
      invoiceId,
      pesertaId,
      jenis: "BARANG",
      satuanJualId: o.satuanJualId ?? SJ,
      skuId: o.skuId ?? SKU,
      isiSatuanDasar: o.isi ?? 1,
      qty,
      levelHarga: o.level ?? "MITRA_GROSIR",
      hargaDibayarRp: harga,
      potonganBarisRp: potongan,
      subsidiOngkirBarisRp: subsidi,
      bebasPpn: o.bebasPpn ?? true,
      nilaiRp: harga * qty,
      dibatalkan: false,
    },
  ];
  const nonBarang = (jenis: string, nilai: number): BarisCutoff => ({
    id: id(),
    invoiceId,
    pesertaId,
    jenis,
    satuanJualId: null,
    skuId: null,
    isiSatuanDasar: null,
    qty: 1,
    levelHarga: null,
    hargaDibayarRp: null,
    potonganBarisRp: 0,
    subsidiOngkirBarisRp: 0,
    bebasPpn: null,
    nilaiRp: nilai,
    dibatalkan: false,
  });
  if (potongan > 0) baris.push(nonBarang("DISKON", -potongan));
  if (o.admin) baris.push(nonBarang("BIAYA_ADMIN", o.admin));
  if (o.ongkir) baris.push(nonBarang("ONGKIR", o.ongkir));
  if (subsidi > 0) baris.push(nonBarang("SUBSIDI_ONGKIR", -subsidi));
  const total = baris.reduce((s, b) => s + b.nilaiRp, 0);
  const status = o.status ?? "LUNAS";
  return {
    peserta: {
      id: pesertaId,
      akunId,
      status,
      invoiceId,
      caraKirim: "DROP_POINT",
      dropPointId: null,
      berbarang: true,
    },
    invoice: {
      id: invoiceId,
      status:
        status === "LUNAS" ? "LUNAS" : status === "DIKELUARKAN" ? "KEDALUWARSA" : "DITERBITKAN",
      pembayarAkunId: akunId,
      totalRp: total,
      lunasPada: status === "LUNAS" ? menit(o.lunasMenit ?? 0) : null,
      sudahKembaliRp: 0,
    },
    baris,
  };
}

function grup(xs: readonly Anggota[], over: Partial<DataGrupCutoff> = {}): DataGrupCutoff {
  return {
    grupId: GRUP,
    status: "TAGIHAN_TERBIT",
    minAkun: 3,
    tagihanDiterbitkan: true,
    invoice: xs.map((x) => x.invoice),
    peserta: xs.map((x) => x.peserta),
    baris: xs.flatMap((x) => x.baris),
    akunAktif: new Set(xs.map((x) => x.peserta.akunId)),
    ...over,
  };
}

const hargaCutoff = (modal: number | null, mitra: number | null, satuan?: number) =>
  ({ modalRp: modal, hargaPerLevel: { MITRA_GROSIR: mitra, SATUAN: satuan ?? null } }) as const;

function eks(o: {
  stok?: number | null;
  stok2?: number;
  harga?: HargaCutoffSatuan | null;
  harga2?: HargaCutoffSatuan;
  ppn?: { pembilang: number; penyebut: number } | null;
}): EksternalCutoff {
  return {
    stok:
      o.stok === null
        ? null
        : new Map([
            [SKU, o.stok ?? 1_000_000],
            [SKU2, o.stok2 ?? 1_000_000],
          ]),
    harga:
      o.harga === null
        ? null
        : new Map([
            [SJ, o.harga ?? hargaCutoff(500, 1_000)],
            [SJ2, o.harga2 ?? hargaCutoff(500, 1_000)],
          ]),
    ppnFaktor: o.ppn ?? null,
  };
}

function kunci(k: KeputusanCutoff) {
  if (k.jenis !== "KUNCI_HARGA") throw new Error(`diharapkan KUNCI_HARGA, ternyata ${k.jenis}`);
  return k.hasil;
}

const tiga = (o: Parameters<typeof anggota>[0] = {}) => [anggota(o), anggota(o), anggota(o)];

describe("evaluasiCutoff — status & syarat", () => {
  it("grup DIBUKA/AKTIF tanpa tagihan → BATAL_TANPA_TAGIHAN; WA hanya ke akun berbarang", () => {
    const xs = tiga();
    const tanpaBarang = { ...anggota({}).peserta, status: "AKTIF", berbarang: false };
    for (const status of ["DIBUKA", "AKTIF"]) {
      const k = evaluasiCutoff(
        grup(xs, {
          status,
          tagihanDiterbitkan: false,
          peserta: [...xs.map((x) => ({ ...x.peserta, status: "AKTIF" })), tanpaBarang],
        }),
      );
      expect(k.jenis).toBe("BATAL_TANPA_TAGIHAN");
      if (k.jenis !== "BATAL_TANPA_TAGIHAN") return;
      expect(k.pesertaDibatalkan).toHaveLength(4);
      expect(k.pesan.map((p) => p.akunId).sort()).toEqual(xs.map((x) => x.peserta.akunId).sort());
      expect(k.pesan.every((p) => p.template === "grup_batal" && p.nominalRp === 0)).toBe(true);
    }
  });

  it("status lain (HARGA_TERKUNCI, DITAHAN, BATAL, CUT_OFF) → DILEWATI", () => {
    for (const status of ["HARGA_TERKUNCI", "DITAHAN", "BATAL", "CUT_OFF", "SELESAI"]) {
      expect(evaluasiCutoff(grup(tiga(), { status })).jenis).toBe("DILEWATI");
    }
  });

  it("tagihan masih DITERBITKAN atau peserta MENUNGGU_BAYAR → MENUNGGU_TAGIHAN (tunggu J-01)", () => {
    const xs = [...tiga(), anggota({ status: "MENUNGGU_BAYAR" })];
    expect(evaluasiCutoff(grup(xs)).jenis).toBe("MENUNGGU_TAGIHAN");
    const ys = tiga();
    const p0 = ys[0];
    if (!p0) throw new Error("fixture");
    p0.peserta = { ...p0.peserta, status: "MENUNGGU_BAYAR" };
    p0.invoice = { ...p0.invoice, status: "KEDALUWARSA", lunasPada: null };
    expect(evaluasiCutoff(grup(ys)).jenis).toBe("MENUNGGU_TAGIHAN");
  });

  it("peserta LUNAS dengan invoice tidak LUNAS → DITAHAN DATA_TIDAK_KONSISTEN", () => {
    const xs = tiga();
    const x = xs[0];
    if (!x) throw new Error("fixture");
    x.invoice = { ...x.invoice, status: "KEDALUWARSA" };
    const k = evaluasiCutoff(grup(xs));
    expect(k).toMatchObject({ jenis: "DITAHAN", alasan: "DATA_TIDAK_KONSISTEN" });
  });
});

describe("evaluasiCutoff — T-069 grup lanjut harga satuan (K-11 / CO-01)", () => {
  it("akun lunas < minAkun TIDAK dibatalkan (G4 dilewati) → lanjut kunci harga", () => {
    const xs = [anggota({}), anggota({ status: "DIKELUARKAN" })];
    expect(evaluasiCutoff(grup(xs)).jenis).toBe("BATAL_KURANG_AKUN_LUNAS");
    expect(evaluasiCutoff(grup(xs, { lanjutSatuan: true })).jenis).toBe("BUTUH_EKSTERNAL");
  });

  it("tanpa akun lunas sama sekali → tetap BATAL", () => {
    const xs = [anggota({ status: "DIKELUARKAN" })];
    expect(evaluasiCutoff(grup(xs, { lanjutSatuan: true })).jenis).toBe("BATAL_KURANG_AKUN_LUNAS");
  });
});

describe("evaluasiCutoff — grup gagal (akun lunas < minAkun)", () => {
  it("2 akun lunas + 1 dikeluarkan → BATAL; refund = seluruh dana (barang + biaya admin + ongkir − subsidi)", () => {
    const a = anggota({ qty: 2, harga: 1_000, admin: 300, ongkir: 400, subsidi: 100 });
    const b = anggota({ qty: 1, harga: 1_500, potongan: 200 });
    const c = anggota({ status: "DIKELUARKAN" });
    const k = evaluasiCutoff(grup([a, b, c]));
    expect(k.jenis).toBe("BATAL_KURANG_AKUN_LUNAS");
    if (k.jenis !== "BATAL_KURANG_AKUN_LUNAS") return;
    expect(k.akunLunas).toBe(2);
    expect(k.refund).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ pesertaId: a.peserta.id, jumlahRp: a.invoice.totalRp }),
        expect.objectContaining({ pesertaId: b.peserta.id, jumlahRp: b.invoice.totalRp }),
      ]),
    );
    expect(a.invoice.totalRp).toBe(2_000 + 300 + 400 - 100);
    expect(b.invoice.totalRp).toBe(1_500 - 200);
    // Akun yang dikeluarkan (berbarang, tanpa dana) mendapat WA-08b.
    expect(k.pesanTanpaDana).toEqual([
      { akunId: c.peserta.akunId, template: "grup_batal", nominalRp: 0 },
    ]);
  });

  it("refund dikurangi dana yang sudah kembali; jumlah tidak cocok → DITAHAN (tidak menebak)", () => {
    const xs = [anggota({ qty: 2 }), anggota({})];
    const x0 = xs[0];
    if (!x0) throw new Error("fixture");
    x0.invoice = { ...x0.invoice, sudahKembaliRp: 1 };
    expect(evaluasiCutoff(grup(xs))).toMatchObject({
      jenis: "DITAHAN",
      alasan: "DATA_TIDAK_KONSISTEN",
    });
  });

  it("invoice yang semua pesertanya DANA_DITAHAN dikecualikan dari cek dana (TC-GO-48) → BATAL, bukan DITAHAN", () => {
    const xs = [anggota({}), anggota({}), anggota({})];
    const x2 = xs[2];
    if (!x2) throw new Error("fixture");
    x2.peserta = { ...x2.peserta, status: "DANA_DITAHAN" };
    const k = evaluasiCutoff(grup(xs));
    expect(k.jenis).toBe("BATAL_KURANG_AKUN_LUNAS");
    if (k.jenis === "BATAL_KURANG_AKUN_LUNAS") {
      expect(k.refund.map((r) => r.pesertaId).sort()).toEqual(
        [xs[0]?.peserta.id, xs[1]?.peserta.id].sort(),
      );
    }
  });

  it("akun dibekukan tidak dihitung (B-13.2): 3 lunas, 1 beku → BATAL dengan refund ke ketiganya", () => {
    const xs = tiga();
    const beku = xs[2]?.peserta.akunId ?? "";
    const k = evaluasiCutoff(
      grup(xs, { akunAktif: new Set(xs.map((x) => x.peserta.akunId).filter((a) => a !== beku)) }),
    );
    expect(k.jenis).toBe("BATAL_KURANG_AKUN_LUNAS");
    if (k.jenis === "BATAL_KURANG_AKUN_LUNAS") expect(k.refund).toHaveLength(3);
  });

  it("CO-05: ≥ minAkun aktif, satu peserta beku → grup TETAP dikunci; kredit peserta beku ditahan, tanpa WA", () => {
    const xs = [...tiga({ harga: 1_000 }), anggota({ harga: 1_000 })];
    const beku = xs[3]?.peserta.akunId ?? "";
    const k = evaluasiCutoff(
      grup(xs, { akunAktif: new Set(xs.map((x) => x.peserta.akunId).filter((a) => a !== beku)) }),
      eks({ harga: hargaCutoff(500, 900) }),
    );
    const h = kunci(k);
    expect(h.akunLunas).toBe(3);
    const pb = h.peserta.find((p) => p.akunId === beku);
    expect(pb).toMatchObject({
      akunTidakAktif: true,
      danaDitahan: true,
      kreditTertahanRp: 100,
      selisihRp: 100,
      statusBaru: "TERKUNCI",
    });
    for (const p of h.peserta.filter((x) => x.akunId !== beku)) {
      expect(p).toMatchObject({ akunTidakAktif: false, danaDitahan: false, kreditTertahanRp: 0 });
    }
    // F-10: barang peserta beku tetap dipicking.
    expect(h.picking.some((x) => x.pesertaId === pb?.id)).toBe(true);
    // Akun beku tidak menerima WA; yang lain WA-07b dengan kreditnya sendiri.
    expect(h.pesan.map((x) => x.akunId)).not.toContain(beku);
    expect(h.pesan).toHaveLength(3);
    expect(h.pesan.every((x) => x.template === "grup_dikunci_poin" && x.nominalRp === 100)).toBe(
      true,
    );
  });

  it("CO-05: peserta aktif tetapi PEMBAYAR (host) beku → kredit ditahan; anggota tetap WA-07", () => {
    const xs = tiga({ qty: 1 });
    const host = xs[0];
    if (!host) throw new Error("uji");
    const gabungan: InvoiceCutoff = {
      ...host.invoice,
      totalRp: 3_000,
      pembayarAkunId: host.peserta.akunId,
    };
    const d = grup(xs, {
      invoice: [gabungan],
      peserta: xs.map((x) => ({ ...x.peserta, invoiceId: gabungan.id })),
      baris: xs.flatMap((x) => x.baris.map((b) => ({ ...b, invoiceId: gabungan.id }))),
    });
    const anggotaAkun = [xs[1]?.peserta.akunId ?? "", xs[2]?.peserta.akunId ?? ""];
    const lain = anggota({});
    const k = evaluasiCutoff(
      {
        ...d,
        invoice: [...d.invoice, lain.invoice],
        peserta: [...d.peserta, lain.peserta],
        baris: [...d.baris, ...lain.baris],
        akunAktif: new Set([...anggotaAkun, lain.peserta.akunId]),
      },
      eks({ harga: hargaCutoff(500, 900) }),
    );
    const h = kunci(k);
    const milikHost = h.peserta.filter((p) => p.invoiceId === gabungan.id);
    expect(milikHost).toHaveLength(3);
    for (const p of milikHost)
      expect(p).toMatchObject({ danaDitahan: true, kreditTertahanRp: 100 });
    expect(h.pesan.map((x) => x.akunId)).not.toContain(host.peserta.akunId);
    for (const a of anggotaAkun) {
      expect(h.pesan.find((x) => x.akunId === a)).toMatchObject({ template: "grup_dikunci" });
    }
  });

  it("CO-05: peserta beku tanpa kredit (harga tidak turun) → tidak ditahan, status TERKUNCI", () => {
    const xs = [...tiga(), anggota({})];
    const beku = xs[3]?.peserta.akunId ?? "";
    const h = kunci(
      evaluasiCutoff(
        grup(xs, { akunAktif: new Set(xs.map((x) => x.peserta.akunId).filter((a) => a !== beku)) }),
        eks({}),
      ),
    );
    expect(h.peserta.find((p) => p.akunId === beku)).toMatchObject({
      akunTidakAktif: true,
      danaDitahan: false,
      kreditTertahanRp: 0,
      statusBaru: "TERKUNCI",
    });
  });

  it("CO-05: A8 + akun beku → statusBaru DANA_DITAHAN dengan seluruh kredit (barang+ongkir+admin)", () => {
    const a8 = anggota({ qty: 2, admin: 300, ongkir: 500, subsidi: 100, lunasMenit: 10 });
    const xs = [...tiga({ qty: 1, lunasMenit: 0 }), a8];
    const h = kunci(
      evaluasiCutoff(
        grup(xs, {
          akunAktif: new Set(
            xs.map((x) => x.peserta.akunId).filter((a) => a !== a8.peserta.akunId),
          ),
        }),
        eks({ stok: 3 }),
      ),
    );
    expect(h.peserta.find((p) => p.id === a8.peserta.id)).toMatchObject({
      statusBaru: "DANA_DITAHAN",
      danaDitahan: true,
      kreditTertahanRp: 2_000 + 400 + 300,
    });
    // O-13: ongkir bruto A8 dicatat sebagai penanggungan ALOKASI_PARSIAL.
    expect(h.penanggunganOngkir).toEqual([
      { alasan: "ALOKASI_PARSIAL", pesertaId: a8.peserta.id, nilaiRp: 500 },
    ]);
  });

  it("review T-070: A8 ditahan (akun peserta beku) di tagihan pembayar AKTIF → pembayar WA-11, bukan WA-07", () => {
    const a8 = anggota({ qty: 2, lunasMenit: 10 });
    const xs = [...tiga({ qty: 1, lunasMenit: 0 }), a8];
    const host = xs[0];
    if (!host) throw new Error("uji");
    const inv: InvoiceCutoff = { ...a8.invoice, pembayarAkunId: host.peserta.akunId };
    const d = grup(xs, {
      invoice: xs.map((x) => (x === a8 ? inv : x.invoice)),
      akunAktif: new Set(xs.map((x) => x.peserta.akunId).filter((a) => a !== a8.peserta.akunId)),
    });
    const h = kunci(evaluasiCutoff(d, eks({ stok: 3 })));
    expect(h.peserta.find((p) => p.id === a8.peserta.id)).toMatchObject({
      statusBaru: "DANA_DITAHAN",
      danaDitahan: true,
    });
    // Kredit ditahan tidak disebut sebagai poin masuk, tetapi template mengikuti alokasi (sebagian tidak tersedia).
    expect(h.pesan.find((x) => x.akunId === host.peserta.akunId)).toMatchObject({
      template: "alokasi_parsial",
      nominalRp: 0,
    });
    expect(h.pesan.map((x) => x.akunId)).not.toContain(a8.peserta.akunId);
  });
});

describe("evaluasiCutoff — kunci harga", () => {
  it("tanpa data luar → BUTUH_EKSTERNAL berisi kebutuhan stok per SKU (satuan dasar, terurut)", () => {
    const xs = [
      anggota({ qty: 2, isi: 12, skuId: SKU2, satuanJualId: SJ2 }),
      anggota({ qty: 3 }),
      anggota({ qty: 1, isi: 12, skuId: SKU2, satuanJualId: SJ2 }),
    ];
    const k = evaluasiCutoff(grup(xs));
    expect(k).toEqual({
      jenis: "BUTUH_EKSTERNAL",
      kebutuhanStok: [
        { skuId: SKU, qtySatuanDasar: 3 },
        { skuId: SKU2, qtySatuanDasar: 36 },
      ],
      satuanJualIds: [SJ, SJ2],
    });
    // Peta yang tidak memuat SKU yang dibutuhkan juga → BUTUH_EKSTERNAL (bukan DITAHAN).
    const kurang: EksternalCutoff = { ...eks({}), stok: new Map([[SKU, 10]]) };
    expect(evaluasiCutoff(grup(xs), kurang).jenis).toBe("BUTUH_EKSTERNAL");
  });

  it("stok gagal dikonfirmasi → DITAHAN STOK_TIDAK_TERKONFIRMASI; harga gagal → HARGA_TIDAK_TERSEDIA", () => {
    expect(evaluasiCutoff(grup(tiga()), eks({ stok: null }))).toMatchObject({
      jenis: "DITAHAN",
      alasan: "STOK_TIDAK_TERKONFIRMASI",
    });
    expect(evaluasiCutoff(grup(tiga()), eks({ harga: null }))).toMatchObject({
      jenis: "DITAHAN",
      alasan: "HARGA_TIDAK_TERSEDIA",
    });
    expect(evaluasiCutoff(grup(tiga()), eks({ harga: hargaCutoff(null, null) }))).toMatchObject({
      jenis: "DITAHAN",
      alasan: "HARGA_TIDAK_TERSEDIA",
    });
  });

  it("harga cut-off sama → F = D, tanpa kredit; WA-07 ke semua", () => {
    const h = kunci(
      evaluasiCutoff(grup(tiga({ qty: 2 })), eks({ harga: hargaCutoff(500, 1_000) })),
    );
    expect(h.akunLunas).toBe(3);
    expect(h.baris.every((b) => b.hargaFinalRp === 1_000 && b.selisihRp === 0)).toBe(true);
    expect(h.baris.every((b) => b.nilaiBersihFinalRp === 2_000 && b.modalCutoffRp === 500)).toBe(
      true,
    );
    expect(h.pesan.every((p) => p.template === "grup_dikunci" && p.nominalRp === 0)).toBe(true);
    expect(h.peserta.every((p) => p.statusBaru === "TERKUNCI")).toBe(true);
    expect(h.totalTeralokasi).toBe(6);
    expect(h.totalLunasRp).toBe(6_000n);
    expect(h.picking).toHaveLength(3);
  });

  it("tier/harga turun (H_c < D) → F = H_c, selisih (D − F) × a ke pembayar; WA-07b", () => {
    const h = kunci(evaluasiCutoff(grup(tiga({ qty: 3 })), eks({ harga: hargaCutoff(500, 900) })));
    for (const b of h.baris) {
      expect(b).toMatchObject({ hargaFinalRp: 900, selisihRp: 300, refundAlokasiRp: 0 });
      expect(b.nilaiBersihFinalRp).toBe(2_700);
    }
    expect(h.peserta.every((p) => p.selisihRp === 300)).toBe(true);
    expect(h.pesan.every((p) => p.template === "grup_dikunci_poin" && p.nominalRp === 300)).toBe(
      true,
    );
  });

  it("harga cut-off naik (H_c > D) → F = D, tidak ada tagihan tambahan (P-19, PG-7)", () => {
    const h = kunci(evaluasiCutoff(grup(tiga()), eks({ harga: hargaCutoff(500, 1_200) })));
    expect(h.baris.every((b) => b.hargaFinalRp === 1_000 && b.selisihRp === 0)).toBe(true);
  });

  it("sel harga cut-off tidak valid → F = D + tanda peringatan", () => {
    const h = kunci(evaluasiCutoff(grup(tiga()), eks({ harga: hargaCutoff(500, null) })));
    expect(h.baris.every((b) => b.hargaFinalRp === 1_000 && b.hargaCutoffTidakValid)).toBe(true);
  });

  it("modal cut-off > D atau = D (margin 0) → DITAHAN DI_BAWAH_MODAL, tanpa kredit (P-09, P-16)", () => {
    expect(evaluasiCutoff(grup(tiga()), eks({ harga: hargaCutoff(1_001, 1_200) }))).toMatchObject({
      jenis: "DITAHAN",
      alasan: "DI_BAWAH_MODAL",
    });
    expect(evaluasiCutoff(grup(tiga()), eks({ harga: hargaCutoff(1_000, 1_200) }))).toMatchObject({
      jenis: "DITAHAN",
      alasan: "DI_BAWAH_MODAL",
    });
  });

  it("nilai bersih setelah diskon < modal cut-off → DITAHAN (P-26, PG-4)", () => {
    // D × q − P = 2 000 − 500 = 1 500 < Mc × q = 800 × 2.
    const xs = tiga({ qty: 2, potongan: 500 });
    expect(evaluasiCutoff(grup(xs), eks({ harga: hargaCutoff(800, 900) }))).toMatchObject({
      jenis: "DITAHAN",
      alasan: "DI_BAWAH_MODAL",
    });
  });

  it("kredit dibatasi pagar modal (P-23): T' = max(T, L), sisanya tercatat ditahanPagar", () => {
    // D=1 000, q=2, P=300 → B=1 700. H_c=800 → T = 1 600 − 300 = 1 300. Mc=700 → L = 1 400.
    // T' = 1 400, selisih = 1 700 − 1 400 = 300 (bukan 400), ditahan 100.
    const h = kunci(
      evaluasiCutoff(grup(tiga({ qty: 2, potongan: 300 })), eks({ harga: hargaCutoff(700, 800) })),
    );
    for (const b of h.baris) {
      expect(b).toMatchObject({
        hargaFinalRp: 800,
        nilaiBersihFinalRp: 1_400,
        selisihRp: 300,
        ditahanPagarRp: 100,
      });
    }
  });

  it("subsidi ongkir baris ikut lantai nilai bersih (CHECK DB): L = S + Mc × a", () => {
    // D=1 000, q=1, S=200, Mc=700 → lolos (1 000 − 200 ≥ 700). H_c=750 → T=750, L=900 → T'=900.
    const h = kunci(
      evaluasiCutoff(
        grup(tiga({ subsidi: 200, ongkir: 500 })),
        eks({ harga: hargaCutoff(700, 750) }),
      ),
    );
    for (const b of h.baris) expect(b).toMatchObject({ nilaiBersihFinalRp: 900, selisihRp: 100 });
  });

  it("PPN: produk kena PPN tanpa φ → DITAHAN; dengan φ pagar memakai nilai tanpa PPN (≥ₚ)", () => {
    const xs = tiga({ bebasPpn: false });
    expect(evaluasiCutoff(grup(xs), eks({ harga: hargaCutoff(900, 950) }))).toMatchObject({
      jenis: "DITAHAN",
      alasan: "PPN_BELUM_DIKONFIGURASI",
    });
    // φ = 11/10: F = 950 → tanpa PPN 950 × 10 = 9 500 ≤ 900 × 11 = 9 900 → di bawah modal.
    expect(
      evaluasiCutoff(
        grup(xs),
        eks({ harga: hargaCutoff(900, 950), ppn: { pembilang: 11, penyebut: 10 } }),
      ),
    ).toMatchObject({ jenis: "DITAHAN", alasan: "DI_BAWAH_MODAL" });
    // Mc=800: F=950 → 9 500 > 8 800 lolos; L = ⌈800 × 11 / 10⌉ = 880 ≤ T=950.
    const h = kunci(
      evaluasiCutoff(
        grup(xs),
        eks({ harga: hargaCutoff(800, 950), ppn: { pembilang: 11, penyebut: 10 } }),
      ),
    );
    expect(h.baris.every((b) => b.hargaFinalRp === 950 && b.selisihRp === 50)).toBe(true);
    // φ rusak → diperlakukan belum dikonfigurasi (gagal tertutup).
    expect(
      evaluasiCutoff(
        grup(xs),
        eks({ harga: hargaCutoff(800, 950), ppn: { pembilang: 9, penyebut: 10 } }),
      ),
    ).toMatchObject({ jenis: "DITAHAN", alasan: "PPN_BELUM_DIKONFIGURASI" });
  });

  it("stok kurang → alokasi FIFO waktu bayar (F-09), refund unit tak teralokasi, WA-11", () => {
    const awal = anggota({ qty: 3, lunasMenit: -30 });
    const tengah = anggota({ qty: 3, lunasMenit: -20 });
    const akhir = anggota({ qty: 3, lunasMenit: -10 });
    // Urutan masukan sengaja diacak: FIFO memakai lunas_pada, bukan urutan baris.
    const h = kunci(
      evaluasiCutoff(grup([akhir, awal, tengah]), eks({ stok: 5, harga: hargaCutoff(500, 1_000) })),
    );
    const per = (a: Anggota) => h.baris.find((b) => b.pesertaId === a.peserta.id);
    expect(per(awal)?.qtyTeralokasi).toBe(3);
    expect(per(tengah)).toMatchObject({ qtyTeralokasi: 2, refundAlokasiRp: 1_000 });
    expect(per(akhir)).toMatchObject({
      qtyTeralokasi: 0,
      hargaFinalRp: null,
      nilaiBersihFinalRp: 0,
      refundAlokasiRp: 3_000,
    });
    const pAkhir = h.peserta.find((p) => p.id === akhir.peserta.id);
    expect(pAkhir).toMatchObject({ statusBaru: "DIREFUND", refundAlokasiRp: 3_000 });
    const tpl = new Map(h.pesan.map((p) => [p.akunId, p]));
    expect(tpl.get(awal.peserta.akunId)?.template).toBe("grup_dikunci");
    expect(tpl.get(tengah.peserta.akunId)).toMatchObject({
      template: "alokasi_parsial",
      nominalRp: 1_000,
    });
    expect(tpl.get(akhir.peserta.akunId)?.template).toBe("alokasi_parsial");
    expect(h.totalTeralokasi).toBe(5);
  });

  it("A8 (semua baris a = 0): barang + ongkir bersih + biaya admin kembali (CO-04)", () => {
    const xs = tiga({ qty: 2, admin: 300, ongkir: 500, subsidi: 100 });
    const h = kunci(evaluasiCutoff(grup(xs), eks({ stok: 0, harga: null })));
    for (const p of h.peserta) {
      expect(p).toMatchObject({
        statusBaru: "DIREFUND",
        refundAlokasiRp: 2_000,
        refundOngkirRp: 400,
        refundBiayaAdminRp: 300,
        selisihRp: 0,
      });
    }
    // WA-11 memuat seluruh kredit peserta (barang + ongkir bersih + biaya admin).
    for (const p of h.pesan) expect(p).toMatchObject({ nominalRp: 2_700 });
    expect(h.totalTeralokasi).toBe(0);
    expect(h.picking).toHaveLength(0);
  });

  it("O-13/PK-14: penanggungan ongkir — subsidi peserta dikirim, peserta dikeluarkan; tidak menahan grup", () => {
    const xs = tiga({ qty: 1, ongkir: 600, subsidi: 200 });
    const keluar = anggota({ ongkir: 600, status: "DIKELUARKAN" });
    const h = kunci(
      evaluasiCutoff(
        grup([...xs, keluar], { akunAktif: new Set(xs.map((x) => x.peserta.akunId)) }),
        eks({}),
      ),
    );
    const per = (alasan: string) => h.penanggunganOngkir.filter((t) => t.alasan === alasan);
    expect(per("GRATIS_ONGKIR").map((t) => t.nilaiRp)).toEqual([200, 200, 200]);
    expect(per("PESERTA_DIKELUARKAN")).toEqual([
      { alasan: "PESERTA_DIKELUARKAN", pesertaId: keluar.peserta.id, nilaiRp: 600 },
    ]);
    expect(per("ALOKASI_PARSIAL")).toHaveLength(0);
    // Urutan deterministik (alasan, peserta).
    const kunciUrut = h.penanggunganOngkir.map((t) => `${t.alasan}:${t.pesertaId}`);
    expect(kunciUrut).toEqual([...kunciUrut].sort());
  });

  it("kunciPenanggunganOngkir: tanggung:{grup}:{alasan}:{peserta atau -}", () => {
    const p = id();
    expect(kunciPenanggunganOngkir(GRUP, "GRATIS_ONGKIR", p)).toBe(
      `tanggung:${GRUP}:GRATIS_ONGKIR:${p}`,
    );
    expect(kunciPenanggunganOngkir(GRUP.toUpperCase(), "PECAHAN_DIBUANG", null)).toBe(
      `tanggung:${GRUP}:PECAHAN_DIBUANG:-`,
    );
    expect(() => kunciPenanggunganOngkir("bukan-uuid", "GRATIS_ONGKIR", null)).toThrow();
  });

  it("CO-04: bukan A8 (sebagian teralokasi) → biaya admin tidak dikembalikan", () => {
    const xs = tiga({ qty: 2, admin: 300 });
    const h = kunci(evaluasiCutoff(grup(xs), eks({ stok: 5 })));
    for (const p of h.peserta) expect(p.refundBiayaAdminRp).toBe(0);
  });

  it("satuan isi > 1: alokasi unit utuh (⌊sisa / isi⌋) dan picking dalam satuan dasar", () => {
    const a = anggota({ qty: 2, isi: 12, satuanJualId: SJ2, skuId: SKU2, lunasMenit: -2 });
    const b = anggota({ qty: 1, isi: 12, satuanJualId: SJ2, skuId: SKU2, lunasMenit: -1 });
    const c = anggota({ qty: 1 });
    const h = kunci(evaluasiCutoff(grup([a, b, c]), eks({ stok2: 30 })));
    expect(h.baris.find((x) => x.pesertaId === a.peserta.id)?.qtyTeralokasi).toBe(2);
    expect(h.baris.find((x) => x.pesertaId === b.peserta.id)?.qtyTeralokasi).toBe(0);
    expect(h.picking.find((p) => p.pesertaId === a.peserta.id)).toMatchObject({
      skuId: SKU2,
      qty: 24,
    });
  });

  it("host bayar semua (satu invoice gabungan): kredit & WA-07b ke host, anggota WA-07", () => {
    const xs = tiga({ qty: 1 });
    const host = xs[0];
    if (!host) throw new Error("fixture");
    const invoiceId = host.invoice.id;
    const baris = xs.flatMap((x) => x.baris.map((b) => ({ ...b, invoiceId })));
    const total = baris.reduce((s, b) => s + b.nilaiRp, 0);
    const d = grup(xs, {
      invoice: [{ ...host.invoice, totalRp: total }],
      peserta: xs.map((x) => ({ ...x.peserta, invoiceId })),
      baris,
    });
    const h = kunci(evaluasiCutoff(d, eks({ harga: hargaCutoff(500, 900) })));
    expect(h.peserta.every((p) => p.pembayarAkunId === host.peserta.akunId)).toBe(true);
    const tpl = new Map(h.pesan.map((p) => [p.akunId, p]));
    expect(tpl.get(host.peserta.akunId)).toMatchObject({
      template: "grup_dikunci_poin",
      nominalRp: 300,
    });
    expect(tpl.get(xs[1]?.peserta.akunId ?? "")?.template).toBe("grup_dikunci");
  });

  it("angka di atas batas aman → DITAHAN DATA_TIDAK_KONSISTEN (BigInt, tidak dipotong diam-diam)", () => {
    const besar = Math.floor(Number.MAX_SAFE_INTEGER / 2);
    const xs = tiga({ qty: 3, harga: besar });
    const k = evaluasiCutoff(grup(xs), eks({ harga: hargaCutoff(1, besar) }));
    expect(k).toMatchObject({ jenis: "DITAHAN", alasan: "DATA_TIDAK_KONSISTEN" });
  });

  it("Σ kredit melebihi sisa dana invoice → DITAHAN (pagar dana sama dengan ledger T-021)", () => {
    const xs = tiga({ qty: 2 });
    const x0 = xs[0];
    if (!x0) throw new Error("fixture");
    x0.invoice = { ...x0.invoice, sudahKembaliRp: x0.invoice.totalRp };
    expect(evaluasiCutoff(grup(xs), eks({ stok: 0 }))).toMatchObject({
      jenis: "DITAHAN",
      alasan: "DATA_TIDAK_KONSISTEN",
    });
  });
});

describe("invarian uang (properti, data acak deterministik)", () => {
  it("per baris: refund + selisih + T' = B; T' ≥ₚ lantai; Mc < F ≤ D; kredit ≥ 0", () => {
    let benih = 12345;
    const acak = (n: number) => {
      benih = (benih * 1_103_515_245 + 12_345) % 2_147_483_648;
      return benih % n;
    };
    let diperiksa = 0;
    for (let i = 0; i < 400; i++) {
      const D = 100 + acak(5_000);
      const q = 1 + acak(20);
      const P = acak(Math.floor((D * q) / 3));
      const S = acak(50);
      const Mc = 1 + acak(D);
      const Hc = 1 + acak(D * 2);
      const stok = acak(3 * q * 3);
      const xs = tiga({ qty: q, harga: D, potongan: P, subsidi: S, ongkir: S + acak(100) });
      const k = evaluasiCutoff(grup(xs), eks({ stok, harga: hargaCutoff(Mc, Hc) }));
      if (k.jenis === "DITAHAN") {
        expect(k.alasan).toBe("DI_BAWAH_MODAL");
        continue;
      }
      const h = kunci(k);
      for (const b of h.baris) {
        const B = D * b.qtyPesan - P;
        const tp = b.nilaiBersihFinalRp ?? 0;
        expect(b.refundAlokasiRp + b.selisihRp + tp).toBe(B);
        expect(b.refundAlokasiRp).toBeGreaterThanOrEqual(0);
        expect(b.selisihRp).toBeGreaterThanOrEqual(0);
        if (b.qtyTeralokasi > 0) {
          expect(b.hargaFinalRp).not.toBeNull();
          expect(b.hargaFinalRp ?? 0).toBeLessThanOrEqual(D);
          expect(b.hargaFinalRp ?? 0).toBeGreaterThan(Mc);
          expect(tp).toBeGreaterThanOrEqual(Mc * b.qtyTeralokasi + S);
        }
        diperiksa++;
      }
    }
    expect(diperiksa).toBeGreaterThan(300);
  });
});

describe("alokasiFifo & kunci", () => {
  it("unit utuh, stok negatif/rusak = 0", () => {
    const b = (bid: string, qty: number, isi: number) => ({
      id: bid,
      skuId: SKU,
      qty,
      isiSatuanDasar: isi,
    });
    expect(
      Object.fromEntries(
        alokasiFifo([b("1", 2, 5), b("2", 3, 1), b("3", 1, 1)], new Map([[SKU, 12]])),
      ),
    ).toEqual({ "1": 2, "2": 2, "3": 0 });
    expect(Object.fromEntries(alokasiFifo([b("1", 2, 1)], new Map([[SKU, -5]])))).toEqual({
      "1": 0,
    });
  });

  it("kunci kanonik huruf kecil; WA 07/07b/11 berbagi satu kunci, 08/08b berbagi satu kunci", () => {
    const slot = "0000000D-0000-4000-8000-000000000001";
    expect(kunciJobCutoff(slot)).toBe(`cutoff:${slot.toLowerCase()}`);
    const akun = "0000000e-0000-4000-8000-000000000001";
    const k = (t: Parameters<typeof kunciWaCutoff>[0]) => kunciWaCutoff(t, GRUP, akun);
    expect(k("grup_dikunci")).toBe(`wa:grup_dikunci:grup:${GRUP}:${akun}`);
    expect(k("grup_dikunci_poin")).toBe(k("grup_dikunci"));
    expect(k("alokasi_parsial")).toBe(k("grup_dikunci"));
    expect(k("grup_batal_dana")).toBe(k("grup_batal"));
    expect(k("grup_ditahan")).toBe(`wa:grup_ditahan:grup:${GRUP}:${akun}`);
    expect(kunciPickingCutoff(GRUP)).toBe(`picking:${GRUP}:v1`);
    const keb = [
      { skuId: SKU2, qtySatuanDasar: 1 },
      { skuId: SKU, qtySatuanDasar: 1 },
    ];
    expect(kunciKonfirmasiStokCutoff(GRUP, keb, SKU)).toBe(`konfirmasi:${GRUP}:v1`);
    expect(kunciKonfirmasiStokCutoff(GRUP, keb, SKU2)).toBe(`konfirmasi:${GRUP}:v2`);
    // Versi berganti tiap menit sejak cut-off (putaran): replay lama tidak dipakai ulang.
    const t0 = new Date("2030-01-01T00:00:00Z");
    expect(putaranKonfirmasi(t0, new Date("2030-01-01T01:00:59Z"))).toBe(60);
    expect(putaranKonfirmasi(t0, new Date("2029-12-31T00:00:00Z"))).toBe(0);
    expect(kunciKonfirmasiStokCutoff(GRUP, keb, SKU2, 60)).toBe(`konfirmasi:${GRUP}:v60002`);
    expect(() => kunciKonfirmasiStokCutoff(GRUP, keb, SKU2, 1_000_000)).toThrow();
    expect(() => kunciJobCutoff("bukan-uuid")).toThrow();
  });
});

// ---- T-039: jalan keluar grup DITAHAN ----

describe("T-039 evaluasiLepasTahan (G7) & evaluasiBatalDitahan (G8)", () => {
  const ditahan = (xs: readonly Anggota[], over: Partial<DataGrupCutoff> = {}) =>
    grup(xs, { status: "DITAHAN", ...over });

  it("G7: hanya untuk DITAHAN; aturan = evaluasiCutoff (tanpa override di bawah modal)", () => {
    const xs = [anggota({}), anggota({}), anggota({})];
    expect(evaluasiLepasTahan(grup(xs)).jenis).toBe("DILEWATI");
    expect(evaluasiLepasTahan(ditahan(xs)).jenis).toBe("BUTUH_EKSTERNAL");
    // Modal masih di atas harga dibayar → tetap DITAHAN DI_BAWAH_MODAL.
    const k1 = evaluasiLepasTahan(ditahan(xs), eks({ harga: hargaCutoff(1_500, 1_000) }));
    expect(k1).toMatchObject({ jenis: "DITAHAN", alasan: "DI_BAWAH_MODAL" });
    // Modal dikoreksi → kunci harga, hasil identik dengan cut-off normal.
    const e = eks({ harga: hargaCutoff(500, 900) });
    const k2 = evaluasiLepasTahan(ditahan(xs), e);
    expect(k2.jenis).toBe("KUNCI_HARGA");
    expect(k2).toEqual(evaluasiCutoff(grup(xs), e));
  });

  it("G8: refund = seluruh bagian peserta lunas (barang, diskon, biaya admin, ongkir, subsidi) ke pembayar", () => {
    const a = anggota({ qty: 2, admin: 300, ongkir: 400, potongan: 100, subsidi: 50 });
    const b = anggota({});
    const c = anggota({ status: "DIKELUARKAN" });
    const k = evaluasiBatalDitahan(ditahan([a, b, c]));
    if (k.jenis !== "BATAL") throw new Error(k.jenis);
    expect(k.akunLunas).toBe(2);
    expect(k.refund.map((r) => [r.pesertaId, r.pembayarAkunId, r.jumlahRp])).toEqual(
      [
        [a.peserta.id, a.peserta.akunId, 2_000 - 100 + 300 + 400 - 50],
        [b.peserta.id, b.peserta.akunId, 1_000],
      ].sort((x, y) => (String(x[0]) < String(y[0]) ? -1 : 1)),
    );
    // Akun DIKELUARKAN tanpa dana menerima WA-08b, tidak ada refund.
    expect(k.pesanTanpaDana.map((p) => p.akunId)).toEqual([c.peserta.akunId]);
  });

  it("G8: Σ refund per invoice wajib = dana tersisa; selisih (sudah kembali sebagian) → DATA_TIDAK_KONSISTEN", () => {
    const a = anggota({});
    const sebagian: Anggota = { ...a, invoice: { ...a.invoice, sudahKembaliRp: 300 } };
    expect(evaluasiBatalDitahan(ditahan([sebagian, anggota({}), anggota({})])).jenis).toBe(
      "DATA_TIDAK_KONSISTEN",
    );
    // Tagihan masih terbuka / angka di luar batas aman / status peserta tak dikenal → tidak menebak.
    const terbuka = anggota({ status: "MENUNGGU_BAYAR" });
    expect(evaluasiBatalDitahan(ditahan([terbuka, anggota({})])).jenis).toBe(
      "DATA_TIDAK_KONSISTEN",
    );
    const besar: Anggota = {
      ...a,
      invoice: { ...a.invoice, totalRp: Number.MAX_SAFE_INTEGER + 2 },
    };
    expect(evaluasiBatalDitahan(ditahan([besar])).jenis).toBe("DATA_TIDAK_KONSISTEN");
    expect(evaluasiBatalDitahan(grup([a])).jenis).toBe("DILEWATI");
    expect(evaluasiBatalDitahan(ditahan([a], { tagihanDiterbitkan: false })).jenis).toBe(
      "DATA_TIDAK_KONSISTEN",
    );
  });

  it("properti G8: 300 grup acak → Σ refund = Σ (total − sudah kembali) invoice LUNAS, semua ≥ 0", () => {
    let benih = 39;
    const acak = (n: number) => {
      benih = (benih * 1_103_515_245 + 12_345) % 2_147_483_648;
      return benih % n;
    };
    for (let i = 0; i < 300; i++) {
      const xs = Array.from({ length: 1 + acak(5) }, () =>
        anggota({
          qty: 1 + acak(5),
          harga: 1 + acak(5_000),
          admin: acak(3) === 0 ? 0 : acak(500),
          ongkir: acak(2) === 0 ? 0 : acak(900),
          status: acak(4) === 0 ? "DIKELUARKAN" : "LUNAS",
        }),
      );
      const k = evaluasiBatalDitahan(ditahan(xs));
      if (k.jenis !== "BATAL") throw new Error(k.jenis);
      const dana = xs
        .filter((x) => x.invoice.status === "LUNAS")
        .reduce((s, x) => s + x.invoice.totalRp - x.invoice.sudahKembaliRp, 0);
      expect(k.refund.reduce((s, r) => s + r.jumlahRp, 0)).toBe(dana);
      expect(k.refund.every((r) => r.jumlahRp >= 0)).toBe(true);
    }
  });
});
