// Uji murni J-04 (K-39, N-06, CK-12, GR-04, O-08, N-07). Data fiktif.
import { describe, expect, it } from "vitest";
import { GalatCheckout, type PesertaCheckout } from "../checkout/tipe.js";
import { cekSebelumBatasTerbit } from "./aturan.js";
import {
  alihkanKeDropPoint,
  bacaMenitPerlindunganSiap,
  batasTerbit,
  faseTerbitOtomatis,
  kelasGalatCheckoutOtomatis,
  kunciJobTerbitOtomatis,
  kunciWaDikeluarkanBelumSiap,
  kunciWaKirimDialihkan,
  kunciWaPeringatanKeluar,
  pesertaSetelahBatas,
  pilihDropPointPengalihan,
  rencanaBatasTerbit,
  sidikRencanaBatas,
  terlindungCk12,
  type PesertaBatasTerbit,
} from "./terbit-otomatis.js";

const MENIT = 60_000;
const cutOff = new Date("2027-01-10T05:00:00Z");
const batas = batasTerbit(cutOff, 60);

const p = (
  id: string,
  o: Partial<PesertaBatasTerbit> & { readonly akunId?: string } = {},
): PesertaBatasTerbit => ({
  pesertaId: id,
  akunId: o.akunId ?? `akun-${id}`,
  peran: "ANGGOTA",
  bergabungPada: new Date(`2027-01-09T0${id.slice(-1)}:00:00Z`),
  akunAktif: true,
  berbarang: true,
  siap: true,
  siapDicabutPada: null,
  siapDicabutOlehAkunId: null,
  ...o,
});

describe("batas & fase J-04", () => {
  it("batas = cut-off − TTL; fase per menit (K-39: peringatan 5 menit)", () => {
    expect(batas.toISOString()).toBe("2027-01-10T04:00:00.000Z");
    const f = (menitSebelumBatas: number) =>
      faseTerbitOtomatis(new Date(batas.getTime() - menitSebelumBatas * MENIT), cutOff, 60);
    expect(f(6)).toBe("BELUM");
    expect(f(5)).toBe("PERINGATAN");
    expect(f(0.01)).toBe("PERINGATAN");
    expect(f(0)).toBe("BATAS");
    expect(f(-59.99)).toBe("BATAS");
    expect(f(-60)).toBe("LEWAT_CUTOFF");
  });

  it("guard API: setelah batas perubahan ditolak; TTL kosong = tanpa guard", () => {
    expect(() => {
      cekSebelumBatasTerbit(cutOff, 60, new Date(batas.getTime() - 1));
    }).not.toThrow();
    expect(() => {
      cekSebelumBatasTerbit(cutOff, 60, batas);
    }).toThrow(expect.objectContaining({ kode: "MELEWATI_BATAS_TERBIT" }) as Error);
    expect(() => {
      cekSebelumBatasTerbit(cutOff, null, batas);
    }).not.toThrow();
  });
});

describe("CK-12 perlindungan Siap", () => {
  const dicabut = (menitSebelumBatas: number, oleh: string | null, akunId = "akun-x") => ({
    akunId,
    siap: false,
    siapDicabutPada: new Date(batas.getTime() - menitSebelumBatas * MENIT),
    siapDicabutOlehAkunId: oleh,
  });

  it("N kosong (gagal tertutup) → dicabut orang lain/sistem selalu dilindungi; dicabut sendiri tidak", () => {
    expect(terlindungCk12(dicabut(600, "akun-lain"), batas, null)).toBe(true);
    expect(terlindungCk12(dicabut(600, null), batas, null)).toBe(true);
    expect(terlindungCk12(dicabut(1, "akun-x"), batas, null)).toBe(false);
    // Belum pernah Siap / masih Siap → tidak relevan.
    expect(
      terlindungCk12(
        { akunId: "a", siap: false, siapDicabutPada: null, siapDicabutOlehAkunId: null },
        batas,
        null,
      ),
    ).toBe(false);
  });

  it("N diisi → hanya pencabutan dalam N menit terakhir sebelum batas", () => {
    expect(terlindungCk12(dicabut(10, "akun-lain"), batas, 10)).toBe(true);
    expect(terlindungCk12(dicabut(10.01, "akun-lain"), batas, 10)).toBe(false);
  });

  it("nilai konfigurasi rusak/kosong → null (perlindungan penuh)", () => {
    expect(bacaMenitPerlindunganSiap(null)).toBeNull();
    expect(bacaMenitPerlindunganSiap("10")).toBeNull();
    expect(bacaMenitPerlindunganSiap(-1)).toBeNull();
    expect(bacaMenitPerlindunganSiap(1.5)).toBeNull();
    expect(bacaMenitPerlindunganSiap(0)).toBe(0);
    expect(bacaMenitPerlindunganSiap(15)).toBe(15);
  });
});

describe("rencanaBatasTerbit (K-39 + N-06 + GR-04)", () => {
  it("belum Siap dikeluarkan; Siap, tanpa barang, akun beku, dan CK-12 tidak", () => {
    const r = rencanaBatasTerbit(
      [
        p("p1", { peran: "HOST" }),
        p("p2"),
        p("p3", { siap: false }),
        p("p4", { siap: false, berbarang: false }),
        p("p5", { siap: false, akunAktif: false }),
        p("p6", {
          siap: false,
          siapDicabutPada: new Date(batas.getTime() - MENIT),
          siapDicabutOlehAkunId: "akun-p2",
        }),
      ],
      batas,
      null,
    );
    expect(r.jenis).toBe("LANJUT");
    if (r.jenis !== "LANJUT") return;
    expect(r.dikeluarkan.map((x) => x.pesertaId)).toEqual(["p3"]);
    expect(r.terlindung).toEqual(["p6"]);
    expect(r.hostBaru).toBeNull();
  });

  it("N-06: host berbarang belum Siap dikeluarkan; peran ke peserta sisa paling awal ber-akun AKTIF", () => {
    const r = rencanaBatasTerbit(
      [p("p1", { peran: "HOST", siap: false }), p("p2", { akunAktif: false }), p("p3"), p("p4")],
      batas,
      null,
    );
    expect(r.jenis).toBe("LANJUT");
    if (r.jenis !== "LANJUT") return;
    expect(r.dikeluarkan.map((x) => x.pesertaId)).toEqual(["p1"]);
    expect(r.hostBaru?.pesertaId).toBe("p3");
  });

  it("host tanpa barang / dilindungi CK-12 tetap host", () => {
    const r = rencanaBatasTerbit(
      [p("p1", { peran: "HOST", siap: false, berbarang: false }), p("p2"), p("p3")],
      batas,
      null,
    );
    expect(r.jenis === "LANJUT" && r.hostBaru === null && r.dikeluarkan.length === 0).toBe(true);
  });

  it("GR-04: host dikeluarkan dan sisa hanya akun beku → BATAL TIDAK_ADA_HOST_AKTIF", () => {
    const r = rencanaBatasTerbit(
      [p("p1", { peran: "HOST", siap: false }), p("p2", { akunAktif: false })],
      batas,
      null,
    );
    expect(r).toMatchObject({ jenis: "BATAL", alasan: "TIDAK_ADA_HOST_AKTIF" });
    expect(r.dikeluarkan.map((x) => x.pesertaId)).toEqual(["p1"]);
  });

  it("semua dikeluarkan → BATAL TAGIHAN_TIDAK_TERBIT", () => {
    const r = rencanaBatasTerbit(
      [p("p1", { peran: "HOST", siap: false }), p("p2", { siap: false })],
      batas,
      null,
    );
    expect(r).toMatchObject({ jenis: "BATAL", alasan: "TAGIHAN_TIDAK_TERBIT" });
  });

  it("deterministik terhadap urutan masukan (sidik sama)", () => {
    const xs = [p("p2", { siap: false }), p("p1", { peran: "HOST" }), p("p3")];
    const a = rencanaBatasTerbit(xs, batas, null);
    const b = rencanaBatasTerbit([...xs].reverse(), batas, null);
    expect(sidikRencanaBatas(a)).toBe(sidikRencanaBatas(b));
    // Keputusan berbeda (CK-12 N berubah: yang dilindungi kini dikeluarkan) → sidik berbeda.
    const ys = [
      ...xs,
      p("p4", {
        siap: false,
        siapDicabutPada: new Date(batas.getTime() - 30 * MENIT),
        siapDicabutOlehAkunId: "akun-p3",
      }),
    ];
    expect(sidikRencanaBatas(rencanaBatasTerbit(ys, batas, null))).not.toBe(
      sidikRencanaBatas(rencanaBatasTerbit(ys, batas, 10)),
    );
  });
});

describe("peserta setelah batas & O-08", () => {
  const pc = (id: string, peran: "HOST" | "ANGGOTA", caraKirim: "ANTAR_RUMAH" | "DROP_POINT") =>
    ({
      pesertaId: id,
      akunId: `akun-${id}`,
      peran,
      bergabungPada: new Date(0),
      levelAkun: null,
      caraKirim,
      tujuanId: `t-${id}`,
      siap: true,
      pakaiSaldo: false,
      totalDisetujuiRp: null,
      baris: [{ satuanJualId: "sj", qty: 1 }],
    }) satisfies PesertaCheckout;

  it("host pengganti menjadi HOST, yang dikeluarkan hilang; pengalihan mengubah tujuan", () => {
    const r = rencanaBatasTerbit(
      [p("p1", { peran: "HOST", siap: false }), p("p2"), p("p3")],
      batas,
      null,
    );
    if (r.jenis !== "LANJUT") throw new Error("harus LANJUT");
    const sisa = pesertaSetelahBatas(
      [
        pc("p1", "HOST", "DROP_POINT"),
        pc("p2", "ANGGOTA", "ANTAR_RUMAH"),
        pc("p3", "ANGGOTA", "DROP_POINT"),
      ],
      r,
    );
    expect(sisa.map((x) => [x.pesertaId, x.peran])).toEqual([
      ["p2", "HOST"],
      ["p3", "ANGGOTA"],
    ]);
    const alih = alihkanKeDropPoint(sisa, new Map([["p2", "dp-9"]]));
    expect(alih[0]).toMatchObject({ caraKirim: "DROP_POINT", tujuanId: "dp-9" });
    expect(alih[1]).toBe(sisa[1]);
  });

  it("drop point pengganti: terdekat dari titik; tanpa titik → kode terkecil; kosong → null", () => {
    const k = [
      { id: "b", kode: "dp-b", titik: { lat: -6.3, lng: 106.8 } },
      { id: "a", kode: "dp-a", titik: { lat: -6.2, lng: 106.8 } },
      { id: "c", kode: "dp-0", titik: null },
    ];
    const jarak = (x: { lat: number }, y: { lat: number }) => Math.abs(x.lat - y.lat) * 1e5;
    expect(pilihDropPointPengalihan({ lat: -6.29, lng: 106.8 }, k, jarak)?.id).toBe("b");
    expect(pilihDropPointPengalihan(null, k, jarak)?.id).toBe("c");
    expect(pilihDropPointPengalihan(null, [], jarak)).toBeNull();
  });
});

describe("kelas galat N-07 & kunci", () => {
  it("SYARAT / SEMENTARA / SELESAI / PERMANEN", () => {
    const k = (kode: ConstructorParameters<typeof GalatCheckout>[0]) =>
      kelasGalatCheckoutOtomatis(new GalatCheckout(kode));
    expect(k("KURANG_AKUN")).toBe("SYARAT");
    expect(k("STOK_SEDANG_DICEK")).toBe("SEMENTARA");
    expect(k("CHECKOUT_BERUBAH")).toBe("SEMENTARA");
    expect(k("TAGIHAN_SUDAH_TERBIT")).toBe("SELESAI");
    expect(k("MELEWATI_BATAS_TERBIT")).toBe("SELESAI");
    expect(k("SLOT_PENUH")).toBe("PERMANEN");
    expect(k("STOK_KURANG")).toBe("PERMANEN");
  });

  it("kunci outbox & job_run deterministik (T-010 §2.1)", () => {
    expect(kunciWaPeringatanKeluar("g", "a")).toBe("wa:grup_peringatan_keluar:grup:g:a");
    expect(kunciWaDikeluarkanBelumSiap("g", "a")).toBe("wa:grup_dikeluarkan_belum_siap:grup:g:a");
    expect(kunciWaKirimDialihkan("i", "a")).toBe("wa:tagihan_kirim_dialihkan:invoice:i:a");
    expect(kunciJobTerbitOtomatis("g", "s")).toBe("terbit-otomatis:g:s");
  });
});
