// Tes unit pesanan individu "Beli sendiri" (T-051, F-27). SEMUA ANGKA FIKTIF (bukan harga/modal/ongkir NEKAT).
import { describe, expect, it } from "vitest";
import { KONFIGURASI_HARGA_BAWAAN } from "../harga/hitung.js";
import type { KonfigurasiHarga } from "../harga/tipe.js";
import {
  masukan,
  produkSederhana,
  SEKARANG,
  ubahSatuan,
  uid,
} from "../katalog/fixture.test-util.js";
import { susunKatalog } from "../katalog/susun.js";
import {
  cekSlotIndividu,
  kunciCodDiterbitkan,
  MAKS_BARIS_PESANAN_INDIVIDU,
  normalkanBarisIndividu,
  sidikPermintaanIndividu,
  susunTagihanIndividu,
  type MasukanCekSlotIndividu,
  type MasukanSusunIndividu,
  type PermintaanPesananIndividu,
} from "./individu.js";
import { GalatCheckout } from "./tipe.js";

// Produk 1: Satuan 1.200 / Mitra 1.100, modal 1.000. Produk 2: sel SATUAN kosong (tidak bisa dibeli
// sendiri). Produk 3: MOQ Mitra 10. Produk 4: kena PPN (φ fiktif 111/100). Produk 5: harga SATUAN ≤ modal.
const PHI = { pembilang: 111, penyebut: 100 };
const KH: KonfigurasiHarga = { ...KONFIGURASI_HARGA_BAWAAN, ppnFaktor: PHI };
const SP = susunKatalog(
  masukan(
    [
      produkSederhana(1),
      ubahSatuan(produkSederhana(2), { satuanRp: null }),
      ubahSatuan(produkSederhana(3), { moq: 10 }),
      ubahSatuan(produkSederhana(4, { bebasPpn: false }), { satuanRp: 1_300, mitraRp: 1_250 }),
      ubahSatuan(produkSederhana(5), { satuanRp: 1_000, mitraRp: 900 }),
    ],
    KH,
  ),
).satuanPerId;
const sj = (n: number) => uid(3000 + n);

const m = (ubah: Partial<MasukanSusunIndividu> = {}): MasukanSusunIndividu => ({
  baris: [{ satuanJualId: sj(1), qty: 2 }],
  satuan: SP,
  konfig: { harga: KH, batasUsiaModalMenit: null },
  caraKirim: "DROP_POINT",
  ongkirRp: 0,
  sekarang: SEKARANG,
  ...ubah,
});

const kode = (x: MasukanSusunIndividu) => {
  const h = susunTagihanIndividu(x);
  return h.ok ? "OK" : h.galat.kode;
};

describe("susunTagihanIndividu (F-27)", () => {
  it("harga SATUAN dari engine yang sama dengan kartu; tanpa promo & biaya admin; total konsisten", () => {
    const h = susunTagihanIndividu(m());
    expect(h.ok).toBe(true);
    if (!h.ok) return;
    const r = h.rencana;
    expect(r.baris).toHaveLength(1);
    expect(r.baris[0]).toMatchObject({
      jenisHarga: "SATUAN",
      levelHarga: "SATUAN",
      hargaRp: 1_200,
      modalRp: 1_000,
      nilaiRp: 2_400,
      potonganRp: 0,
      subsidiOngkirRp: 0,
    });
    expect(r).toMatchObject({
      subtotalBarangRp: 2_400,
      potonganRp: 0,
      biayaAdminRp: 0,
      ongkirRp: 0,
      subsidiOngkirRp: 0,
      totalRp: 2_400,
      statusPpn: "BEBAS_PPN",
    });
  });

  it("antar rumah: ongkir masuk total (subtotal + ongkir)", () => {
    const h = susunTagihanIndividu(m({ caraKirim: "ANTAR_RUMAH", ongkirRp: 7_000 }));
    expect(h.ok && h.rencana.totalRp).toBe(9_400);
  });

  it("tidak pernah memakai harga grup walau qty besar; MOQ Mitra mengikuti engine (GROSIR_MOQ, P-05)", () => {
    const h = susunTagihanIndividu(
      m({
        baris: [
          { satuanJualId: sj(1), qty: 50 },
          { satuanJualId: sj(3), qty: 10 },
        ],
      }),
    );
    expect(h.ok).toBe(true);
    if (!h.ok) return;
    const [a, b] = h.rencana.baris;
    expect(a?.jenisHarga).toBe("SATUAN");
    expect(b).toMatchObject({
      jenisHarga: "GROSIR_MOQ",
      levelHarga: "MITRA_GROSIR",
      hargaRp: 1_100,
    });
  });

  it("sel SATUAN kosong → PRODUK_TIDAK_TAYANG (tidak bisa dibeli sendiri, gagal tertutup)", () => {
    const h = susunTagihanIndividu(m({ baris: [{ satuanJualId: sj(2), qty: 1 }] }));
    expect(h.ok).toBe(false);
    if (h.ok) return;
    expect(h.galat.kode).toBe("PRODUK_TIDAK_TAYANG");
    expect(h.galat.rincian.satuanJualIds).toEqual([sj(2)]);
    expect(kode(m({ baris: [{ satuanJualId: uid(99_999), qty: 1 }] }))).toBe("PRODUK_TIDAK_TAYANG");
  });

  it("harga ≤ modal tidak pernah lolos", () => {
    expect(kode(m({ baris: [{ satuanJualId: sj(5), qty: 1 }] }))).not.toBe("OK");
  });

  it("produk kena PPN: lantai modal tanpa PPN tetap dicek; status PPN menunggu konsultan", () => {
    const h = susunTagihanIndividu(m({ baris: [{ satuanJualId: sj(4), qty: 1 }] }));
    expect(h.ok && h.rencana.statusPpn).toBe("MENUNGGU_KONSULTAN");
  });

  it("baris tidak valid → PESANAN_TIDAK_VALID; drop point dengan ongkir / ongkir negatif → NOMINAL_TIDAK_VALID", () => {
    expect(kode(m({ baris: [] }))).toBe("PESANAN_TIDAK_VALID");
    expect(kode(m({ baris: [{ satuanJualId: sj(1), qty: 0 }] }))).toBe("PESANAN_TIDAK_VALID");
    expect(kode(m({ baris: [{ satuanJualId: sj(1), qty: 1.5 }] }))).toBe("PESANAN_TIDAK_VALID");
    expect(
      kode(
        m({
          baris: [
            { satuanJualId: sj(1), qty: 1 },
            { satuanJualId: sj(1), qty: 2 },
          ],
        }),
      ),
    ).toBe("PESANAN_TIDAK_VALID");
    const banyak = Array.from({ length: MAKS_BARIS_PESANAN_INDIVIDU + 1 }, (_, i) => ({
      satuanJualId: uid(50_000 + i),
      qty: 1,
    }));
    expect(kode(m({ baris: banyak }))).toBe("PESANAN_TIDAK_VALID");
    expect(kode(m({ ongkirRp: 1 }))).toBe("NOMINAL_TIDAK_VALID");
    expect(kode(m({ caraKirim: "ANTAR_RUMAH", ongkirRp: -1 }))).toBe("NOMINAL_TIDAK_VALID");
  });

  it("deterministik: urutan baris masukan tidak mengubah hasil", () => {
    const a = susunTagihanIndividu(
      m({
        baris: [
          { satuanJualId: sj(3), qty: 1 },
          { satuanJualId: sj(1), qty: 1 },
        ],
      }),
    );
    const b = susunTagihanIndividu(
      m({
        baris: [
          { satuanJualId: sj(1), qty: 1 },
          { satuanJualId: sj(3), qty: 1 },
        ],
      }),
    );
    expect(a).toEqual(b);
    expect(normalkanBarisIndividu([{ satuanJualId: sj(3), qty: 1 }])).toEqual([
      { satuanJualId: sj(3), qty: 1 },
    ]);
  });
});

describe("cekSlotIndividu", () => {
  const cutOff = new Date(SEKARANG.getTime() + 3 * 3_600_000);
  const dasar: MasukanCekSlotIndividu = {
    metode: "XENDIT",
    statusSlot: "DIBUKA",
    cutOffPada: cutOff,
    zonaSlotId: uid(1),
    zonaTujuanId: uid(1),
    ttlMenit: 60,
    sekarang: SEKARANG,
  };
  const kodeSlot = (u: Partial<MasukanCekSlotIndividu>) => {
    try {
      cekSlotIndividu({ ...dasar, ...u });
      return "OK";
    } catch (e) {
      if (e instanceof GalatCheckout) return e.kode;
      throw e;
    }
  };

  it("zona beda / zona tidak aktif → SLOT_TIDAK_TERSEDIA; slot tutup → SLOT_DITUTUP", () => {
    expect(kodeSlot({})).toBe("OK");
    expect(kodeSlot({ zonaTujuanId: uid(2) })).toBe("SLOT_TIDAK_TERSEDIA");
    expect(kodeSlot({ zonaTujuanId: null })).toBe("SLOT_TIDAK_TERSEDIA");
    expect(kodeSlot({ statusSlot: "DITUTUP" })).toBe("SLOT_DITUTUP");
  });

  it("XENDIT: TTL kosong → KONFIGURASI_BELUM_SIAP; sekarang + TTL > cut-off → MELEWATI_BATAS_TERBIT", () => {
    expect(kodeSlot({ ttlMenit: null })).toBe("KONFIGURASI_BELUM_SIAP");
    expect(kodeSlot({ ttlMenit: 0 })).toBe("KONFIGURASI_BELUM_SIAP");
    expect(kodeSlot({ ttlMenit: 180 })).toBe("OK");
    expect(kodeSlot({ ttlMenit: 181 })).toBe("MELEWATI_BATAS_TERBIT");
  });

  it("COD: tanpa TTL; hanya sebelum cut-off", () => {
    expect(kodeSlot({ metode: "COD", ttlMenit: null })).toBe("OK");
    expect(kodeSlot({ metode: "COD", sekarang: cutOff })).toBe("MELEWATI_BATAS_TERBIT");
  });
});

describe("sidik & kunci", () => {
  const p: PermintaanPesananIndividu = {
    baris: [
      { satuanJualId: sj(2), qty: 1 },
      { satuanJualId: sj(1), qty: 3 },
    ],
    tujuan: { jenis: "ALAMAT", alamatId: uid(5) },
    slotId: uid(6),
    metode: "COD",
    pakaiSaldo: false,
  };
  it("sidik stabil terhadap urutan baris dan berubah bila isi berubah", () => {
    const balik = { ...p, baris: [...p.baris].reverse() };
    expect(sidikPermintaanIndividu(balik)).toBe(sidikPermintaanIndividu(p));
    expect(sidikPermintaanIndividu({ ...p, metode: "XENDIT" })).not.toBe(
      sidikPermintaanIndividu(p),
    );
    expect(sidikPermintaanIndividu({ ...p, pakaiSaldo: true })).not.toBe(
      sidikPermintaanIndividu(p),
    );
    expect(sidikPermintaanIndividu(p)).not.toContain("Rp");
  });
  it("kunci CodDiterbitkan", () => {
    expect(kunciCodDiterbitkan("abc")).toBe("cod-terbit:abc");
  });
});
