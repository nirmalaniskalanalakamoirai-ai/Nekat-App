// Tes unit + properti penyusunan tagihan grup (T-033b). SEMUA ANGKA FIKTIF untuk uji (bukan harga, modal,
// margin, biaya admin, tarif, β, atau minimum belanja NEKAT; keputusan #6). β uji hanya contoh bentuk K-16.
import { keRupiah } from "@nekat/shared";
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
import type { AturanDiskon, AturanGratisOngkir } from "../promo/tipe.js";
import {
  bolehDebitSaldoAnggota,
  cekBolehTerbit,
  cekBolehTerbitOtomatis,
  rangkumMuatanGrup,
  sidikIsiCheckout,
  type MasukanCekTerbit,
  sidikCheckout,
  susunTagihanGrup,
} from "./susun.js";
import {
  GalatCheckout,
  type KodeGalatCheckout,
  type MasukanSusunTagihan,
  type PesertaCheckout,
  type RencanaTagihan,
} from "./tipe.js";

// Produk 1–3: Satuan 1.200 / Belanja Bareng 1.100, modal 1.000 (fiktif). Produk 4: tanpa Mitra (K-27).
// Produk 5: kena PPN (φ fiktif 111/100), Satuan 1.300 / Mitra 1.250. Produk 6: MOQ grosir 10.
const PHI_UJI = { pembilang: 111, penyebut: 100 };
const KH: KonfigurasiHarga = { ...KONFIGURASI_HARGA_BAWAAN, ppnFaktor: PHI_UJI };
const snapshot = susunKatalog(
  masukan(
    [
      produkSederhana(1),
      produkSederhana(2),
      produkSederhana(3),
      ubahSatuan(produkSederhana(4), { mitraRp: null }),
      ubahSatuan(produkSederhana(5, { bebasPpn: false }), { satuanRp: 1_300, mitraRp: 1_250 }),
      ubahSatuan(produkSederhana(6), { moq: 10 }),
    ],
    KH,
  ),
);
const SP = snapshot.satuanPerId;
const sj = (n: number) => uid(3000 + n);
const pid = (n: number) => uid(9000 + n);
const akun = (n: number) => uid(8000 + n);
const HOST = akun(1);

const peserta = (n: number, baris: [number, number][], ubah: Partial<PesertaCheckout> = {}) =>
  ({
    pesertaId: pid(n),
    akunId: akun(n),
    peran: n === 1 ? "HOST" : "ANGGOTA",
    bergabungPada: new Date(SEKARANG.getTime() + n * 1000),
    levelAkun: "SATUAN",
    caraKirim: "DROP_POINT",
    tujuanId: uid(7000 + n),
    siap: true,
    pakaiSaldo: false,
    totalDisetujuiRp: null,
    baris: baris.map(([s, qty]) => ({ satuanJualId: sj(s), qty })),
    ...ubah,
  }) satisfies PesertaCheckout;

const tigaPeserta = (): PesertaCheckout[] => [
  peserta(1, [[1, 2]]),
  peserta(2, [[2, 1]]),
  peserta(3, [
    [3, 3],
    [4, 1],
  ]),
];

function masukanUji(ubah: Partial<MasukanSusunTagihan> = {}): MasukanSusunTagihan {
  return {
    grup: { id: uid(6000), zonaId: uid(6001), minAkun: 3, hostAkunId: HOST },
    peserta: tigaPeserta(),
    satuan: SP,
    konfig: {
      minTotalRp: keRupiah(5_000),
      biayaAdminRp: null,
      harga: KH,
      promo: { batasBawahBp: null },
      batasUsiaModalMenit: null,
    },
    promo: { diskon: [], gratisOngkir: [], pemakaianAkun: new Map(), dikecualikan: new Set() },
    ongkirGrupRp: 0,
    sekarang: SEKARANG,
    ...ubah,
  };
}

function rencana(m: MasukanSusunTagihan): RencanaTagihan {
  const h = susunTagihanGrup(m);
  if (!h.ok) throw new Error(`tidak diharapkan gagal: ${h.galat.kode}`);
  return h.rencana;
}

function kodeGagal(m: MasukanSusunTagihan): KodeGalatCheckout | "OK" {
  const h = susunTagihanGrup(m);
  return h.ok ? "OK" : h.galat.kode;
}

const diskon = (ubah: Partial<AturanDiskon> = {}): AturanDiskon => ({
  id: "d-1",
  nama: "Uji",
  labelTampil: null,
  jenis: "PERSEN",
  nilaiBp: 500,
  nilaiRp: null,
  cakupanJenis: "SEMUA",
  cakupanIds: [],
  level: null,
  minimalBelanjaRp: null,
  berlakuMulai: new Date(SEKARANG.getTime() - 86_400_000),
  berlakuSampai: new Date(SEKARANG.getTime() + 86_400_000),
  kuota: null,
  terpakai: 0,
  maksPerAkun: null,
  aktif: true,
  ...ubah,
});

const gratisOngkir = (ubah: Partial<AturanGratisOngkir> = {}): AturanGratisOngkir => ({
  id: "g-1",
  nama: "Uji ongkir",
  minimalBelanjaRp: null,
  zonaId: null,
  level: null,
  berlakuMulai: new Date(SEKARANG.getTime() - 86_400_000),
  berlakuSampai: new Date(SEKARANG.getTime() + 86_400_000),
  subsidiJenis: "PENUH",
  subsidiMaksRp: null,
  kuota: null,
  terpakai: 0,
  maksPerAkun: null,
  aktif: true,
  ...ubah,
});

describe("susunTagihanGrup — snapshot harga & syarat", () => {
  it("syarat terpenuhi → Harga Belanja Bareng walau 1 pcs (K-09/K-14); K-27 tetap harga satuan", () => {
    const r = rencana(masukanUji());
    expect(r.jenisHargaGrup).toBe("GRUP");
    expect(r.peserta.map((p) => p.pesertaId)).toEqual([pid(1), pid(2), pid(3)]);
    const p3 = r.peserta[2];
    expect(p3?.baris.map((b) => [b.jenisHarga, b.levelHarga, b.hargaRp, b.modalRp])).toEqual([
      ["GRUP", "MITRA_GROSIR", 1_100, 1_000],
      ["SATUAN", "SATUAN", 1_200, 1_000],
    ]);
    expect(p3?.subtotalBarangRp).toBe(3 * 1_100 + 1_200);
    expect(p3?.totalRp).toBe(3 * 1_100 + 1_200);
    expect(r.gabungan.totalRp).toBe(2 * 1_100 + 1_100 + 3 * 1_100 + 1_200);
    expect(p3?.baris[0]?.kanonikVersi).toContain(sj(3));
  });

  it("total < minimum (K-18) → harga satuan; minimum kosong → tidak pernah GRUP", () => {
    expect(
      rencana(masukanUji({ konfig: { ...masukanUji().konfig, minTotalRp: keRupiah(1_000_000) } }))
        .jenisHargaGrup,
    ).toBe("SATUAN");
    const r = rencana(masukanUji({ konfig: { ...masukanUji().konfig, minTotalRp: null } }));
    expect(r.jenisHargaGrup).toBe("SATUAN");
    expect(r.peserta[0]?.baris[0]?.hargaRp).toBe(1_200);
  });

  it("MOQ grosir tetap Mitra walau SATUAN (P-05)", () => {
    const r = rencana(
      masukanUji({
        konfig: { ...masukanUji().konfig, minTotalRp: null },
        peserta: [peserta(1, [[6, 10]]), peserta(2, [[2, 1]]), peserta(3, [[3, 1]])],
      }),
    );
    expect(r.peserta[0]?.baris[0]?.jenisHarga).toBe("GROSIR_MOQ");
  });

  it("TC-GO-03: kurang akun berbarang → KURANG_AKUN; peserta tanpa barang tidak ditagih", () => {
    expect(
      kodeGagal(
        masukanUji({ peserta: [peserta(1, [[1, 1]]), peserta(2, [[2, 1]]), peserta(3, [])] }),
      ),
    ).toBe("KURANG_AKUN");
    const r = rencana(masukanUji({ peserta: [...tigaPeserta(), peserta(4, [])] }));
    expect(r.tanpaBarang).toEqual([pid(4)]);
    expect(r.peserta).toHaveLength(3);
  });

  it("satuan tidak tayang → PRODUK_TIDAK_TAYANG dengan daftar lengkap", () => {
    const h = susunTagihanGrup(
      masukanUji({
        peserta: [peserta(1, [[99, 1]]), peserta(2, [[98, 1]]), peserta(3, [[1, 1]])],
      }),
    );
    expect(h.ok).toBe(false);
    if (!h.ok) {
      expect(h.galat.kode).toBe("PRODUK_TIDAK_TAYANG");
      expect(h.galat.rincian.satuanJualIds).toEqual([sj(98), sj(99)]);
    }
  });

  it("cara kirim belum dipilih → TUJUAN_BELUM_DIPILIH", () => {
    expect(
      kodeGagal(
        masukanUji({
          peserta: [
            peserta(1, [[1, 1]]),
            peserta(2, [[2, 1]], { caraKirim: null }),
            peserta(3, [[3, 1]]),
          ],
        }),
      ),
    ).toBe("TUJUAN_BELUM_DIPILIH");
  });

  it("produk kena PPN: φ dari konfigurasi; rincian PPN menunggu konsultan (CK-06)", () => {
    const r = rencana(masukanUji({ peserta: [peserta(1, [[5, 1]]), ...tigaPeserta().slice(1)] }));
    const b = r.peserta[0]?.baris[0];
    expect(b?.phi).toEqual(PHI_UJI);
    expect(b?.bebasPpn).toBe(false);
    expect(r.peserta[0]?.statusPpn).toBe("MENUNGGU_KONSULTAN");
    expect(r.peserta[1]?.statusPpn).toBe("BEBAS_PPN");
  });

  it("P-10: modal lebih tua dari batas → STOK_SEDANG_DICEK (penerbitan ditahan, H14)", () => {
    // Waktu data modal fixture = SEKARANG − 60 menit.
    expect(
      kodeGagal(masukanUji({ konfig: { ...masukanUji().konfig, batasUsiaModalMenit: 15 } })),
    ).toBe("STOK_SEDANG_DICEK");
    expect(
      kodeGagal(masukanUji({ konfig: { ...masukanUji().konfig, batasUsiaModalMenit: 120 } })),
    ).toBe("OK");
  });

  it("nilai melewati bilangan bulat aman → NOMINAL_TIDAK_VALID (bukan dipotong)", () => {
    expect(
      kodeGagal(
        masukanUji({
          peserta: [
            peserta(1, [[1, Number.MAX_SAFE_INTEGER]]),
            peserta(2, [[2, 1]]),
            peserta(3, [[3, 1]]),
          ],
        }),
      ),
    ).toBe("NOMINAL_TIDAK_VALID");
  });
});

describe("susunTagihanGrup — ongkir, biaya admin", () => {
  it("ongkir grup dibagi rata ke peserta antar rumah; sisa ke host (K-25/K-44)", () => {
    const r = rencana(
      masukanUji({
        peserta: [
          peserta(1, [[1, 1]], { caraKirim: "ANTAR_RUMAH" }),
          peserta(2, [[2, 1]], { caraKirim: "ANTAR_RUMAH" }),
          peserta(3, [[3, 1]]),
        ],
        ongkirGrupRp: 10_001,
      }),
    );
    expect(r.peserta.map((p) => p.ongkirRp)).toEqual([5_001, 5_000, 0]);
    expect(r.ongkir.penerimaSisaPesertaId).toBe(pid(1));
    expect(r.gabungan.ongkirRp).toBe(10_001);
  });

  it("host ambil di drop point → sisa ke peserta antar paling awal (O-04)", () => {
    const r = rencana(
      masukanUji({
        peserta: [
          peserta(1, [[1, 1]]),
          peserta(2, [[2, 1]], { caraKirim: "ANTAR_RUMAH" }),
          peserta(3, [[3, 1]], { caraKirim: "ANTAR_RUMAH" }),
        ],
        ongkirGrupRp: 7,
      }),
    );
    expect(r.peserta.map((p) => p.ongkirRp)).toEqual([0, 4, 3]);
  });

  it("ongkir tanpa peserta antar → galat (data ongkir tidak konsisten)", () => {
    expect(kodeGagal(masukanUji({ ongkirGrupRp: 5 }))).toBe("ONGKIR_TIDAK_TERSEDIA");
  });

  it("TC-GO-39: biaya admin per akun peserta berbarang (K-06/K-26); kosong = tidak ditagih", () => {
    const r = rencana(
      masukanUji({ konfig: { ...masukanUji().konfig, biayaAdminRp: keRupiah(500) } }),
    );
    expect(r.peserta.every((p) => p.biayaAdminRp === 500)).toBe(true);
    expect(r.gabungan.biayaAdminRp).toBe(1_500);
    expect(rencana(masukanUji()).gabungan.biayaAdminRp).toBe(0);
  });
});

describe("susunTagihanGrup — promo T-032", () => {
  const dgnPromo = (ubah: Partial<MasukanSusunTagihan["promo"]>, beta: number | null = 500) =>
    masukanUji({
      konfig: { ...masukanUji().konfig, promo: { batasBawahBp: beta } },
      promo: { ...masukanUji().promo, ...ubah },
    });

  it("diskon dibatasi pagar β per baris; tidak pernah di bawah modal × (1+β)", () => {
    const r = rencana(dgnPromo({ diskon: [diskon({ nilaiBp: 9_000 })] }));
    for (const p of r.peserta) {
      for (const b of p.baris) {
        const bersih = b.nilaiRp - b.potonganRp - b.subsidiOngkirRp;
        expect(bersih * b.phi.penyebut * 10_000).toBeGreaterThanOrEqual(
          b.modalRp * b.qty * b.phi.pembilang * 10_500,
        );
      }
    }
    expect(r.peserta[0]?.diskonAturanId).toBe("d-1");
    expect(r.peserta[0]?.peringatanAdmin.some((x) => x.kode === "PROMO_DIBATASI")).toBe(true);
  });

  it("β kosong → tanpa promo (DS-06)", () => {
    const r = rencana(dgnPromo({ diskon: [diskon()] }, null));
    expect(r.gabungan.potonganRp).toBe(0);
  });

  it("aturan dikecualikan untuk akun itu saja (reservasi gagal → hitung ulang)", () => {
    const r = rencana(
      dgnPromo({ diskon: [diskon({ nilaiBp: 100 })], dikecualikan: new Set([`${akun(2)}:d-1`]) }),
    );
    expect(r.peserta.map((p) => p.diskonAturanId)).toEqual(["d-1", null, "d-1"]);
  });

  it("level akun tak dikenal → tanpa promo", () => {
    const r = rencana(dgnPromo({ diskon: [diskon({ nilaiBp: 100 })] }));
    const tanpa = rencana({
      ...dgnPromo({ diskon: [diskon({ nilaiBp: 100 })] }),
      peserta: [peserta(1, [[1, 2]], { levelAkun: null }), ...tigaPeserta().slice(1)],
    });
    expect(r.peserta[0]?.potonganRp).toBeGreaterThan(0);
    expect(tanpa.peserta[0]?.potonganRp).toBe(0);
  });

  it("gratis ongkir: subsidi dibagi ke baris (P-20), total ongkir peserta − subsidi", () => {
    const r = rencana(
      masukanUji({
        konfig: { ...masukanUji().konfig, promo: { batasBawahBp: 0 } },
        promo: {
          ...masukanUji().promo,
          gratisOngkir: [gratisOngkir({ subsidiJenis: "MAKS", subsidiMaksRp: 50 })],
        },
        peserta: [
          peserta(1, [[1, 2]], { caraKirim: "ANTAR_RUMAH" }),
          peserta(2, [[2, 1]]),
          peserta(3, [[3, 1]]),
        ],
        ongkirGrupRp: 80,
      }),
    );
    const p1 = r.peserta[0];
    expect(p1?.gratisOngkir.status).toBe("BERLAKU");
    expect(p1?.subsidiOngkirRp).toBe(50);
    // Total grup 4 × 1.100 < minimum uji 5.000 → harga satuan (K-18).
    expect(p1?.totalRp).toBe(2 * 1_200 + 80 - 50);
    expect(r.peserta[1]?.gratisOngkir.status).toBe("TIDAK_BERLAKU");
  });

  it("gratis ongkir gagal pagar → TIDAK_MEMENUHI_SYARAT + jalan keluar (P-27), ongkir normal", () => {
    const r = rencana(
      masukanUji({
        konfig: { ...masukanUji().konfig, promo: { batasBawahBp: 500 } },
        promo: { ...masukanUji().promo, gratisOngkir: [gratisOngkir()] },
        peserta: [
          peserta(1, [[1, 1]], { caraKirim: "ANTAR_RUMAH" }),
          peserta(2, [[2, 1]]),
          peserta(3, [[3, 1]]),
        ],
        ongkirGrupRp: 5_000,
      }),
    );
    expect(r.peserta[0]?.gratisOngkir.status).toBe("TIDAK_MEMENUHI_SYARAT");
    expect(r.peserta[0]?.gratisOngkir.jalanKeluar).toContain("AMBIL_DI_DROP_POINT");
    expect(r.peserta[0]?.totalRp).toBe(1_200 + 5_000);
  });

  it("nilai aturan di luar integer aman → NOMINAL_TIDAK_VALID, bukan lempar", () => {
    const m = dgnPromo({
      gratisOngkir: [gratisOngkir({ subsidiJenis: "MAKS", subsidiMaksRp: 2 ** 60 })],
    });
    expect(["OK", "NOMINAL_TIDAK_VALID"]).toContain(kodeGagal(m));
  });
});

describe("cekBolehTerbit (K-22, A-04)", () => {
  const dasar: MasukanCekTerbit = {
    akunSesiId: HOST,
    hostAkunId: HOST,
    statusGrup: "AKTIF",
    statusSlot: "DIBUKA",
    cutOffPada: new Date(SEKARANG.getTime() + 120 * 60_000),
    ttlMenit: 60,
    sekarang: SEKARANG,
    peserta: tigaPeserta(),
  };
  const kode = (ubah: Partial<MasukanCekTerbit>) => {
    try {
      cekBolehTerbit({ ...dasar, ...ubah });
      return "OK";
    } catch (e) {
      if (e instanceof GalatCheckout) return e.kode;
      throw e;
    }
  };
  it("guard dasar", () => {
    expect(kode({})).toBe("OK");
    expect(kode({ akunSesiId: akun(2) })).toBe("BUKAN_HOST");
    expect(kode({ statusGrup: "TAGIHAN_TERBIT" })).toBe("GRUP_TUTUP");
    expect(kode({ statusSlot: "DITUTUP" })).toBe("SLOT_DITUTUP");
    // TTL kosong → gagal tertutup (TT-02).
    expect(kode({ ttlMenit: null })).toBe("KONFIGURASI_BELUM_SIAP");
    // A-04: sekarang + TTL > cut-off.
    expect(kode({ cutOffPada: new Date(SEKARANG.getTime() + 59 * 60_000) })).toBe(
      "MELEWATI_BATAS_TERBIT",
    );
  });
  it("anggota berbarang belum Siap; host & anggota tanpa barang tidak wajib", () => {
    expect(
      kode({
        peserta: [
          peserta(1, [[1, 1]], { siap: false }),
          peserta(2, [[2, 1]]),
          peserta(3, [[3, 1]], { siap: false }),
          peserta(4, [], { siap: false }),
        ],
      }),
    ).toBe("ANGGOTA_BELUM_SIAP");
    expect(
      kode({
        peserta: [
          peserta(1, [[1, 1]], { siap: false }),
          peserta(2, [[2, 1]]),
          peserta(4, [], { siap: false }),
        ],
      }),
    ).toBe("OK");
  });
});

describe("T-069 terbit otomatis (K-11 lanjut harga satuan, N-07)", () => {
  it("hargaSatuanPaksa: kurang akun tidak melempar KURANG_AKUN dan harga grup tidak pernah berlaku", () => {
    const dua = [peserta(1, [[1, 2]]), peserta(2, [[2, 1]])];
    expect(kodeGagal(masukanUji({ peserta: dua }))).toBe("KURANG_AKUN");
    const r = rencana(masukanUji({ peserta: dua, hargaSatuanPaksa: true }));
    expect(r.jenisHargaGrup).toBe("SATUAN");
    expect(r.peserta[0]?.baris[0]?.hargaRp).toBe(1_200);
    expect(r.peserta[0]?.baris[0]?.levelHarga).toBe("SATUAN");
    // Syarat terpenuhi pun tetap harga satuan bila dipaksa (grup lanjut satuan, K-11).
    expect(rencana(masukanUji({ hargaSatuanPaksa: true })).jenisHargaGrup).toBe("SATUAN");
  });

  it("cekBolehTerbitOtomatis: tanpa syarat host/Siap; sebelum cut-off; TTL wajib", () => {
    const k = (ubah: Partial<Parameters<typeof cekBolehTerbitOtomatis>[0]>) => {
      try {
        cekBolehTerbitOtomatis({
          statusGrup: "DIBUKA",
          statusSlot: "DIBUKA",
          cutOffPada: new Date(SEKARANG.getTime() + 60_000),
          ttlMenit: 60,
          sekarang: SEKARANG,
          ...ubah,
        });
        return "OK";
      } catch (e) {
        if (e instanceof GalatCheckout) return e.kode;
        throw e;
      }
    };
    // Lewat batas A-04 (sekarang + TTL > cut-off) tetap boleh: kedaluwarsa = cut-off (N-07).
    expect(k({})).toBe("OK");
    expect(k({ cutOffPada: SEKARANG })).toBe("MELEWATI_BATAS_TERBIT");
    expect(k({ statusGrup: "TAGIHAN_TERBIT" })).toBe("GRUP_TUTUP");
    expect(k({ statusSlot: "DITUTUP" })).toBe("SLOT_DITUTUP");
    expect(k({ ttlMenit: null })).toBe("KONFIGURASI_BELUM_SIAP");
  });
});

describe("CK-11: persetujuan Siap vs nominal", () => {
  it("saldo hanya didebit bila memilih & total terbit ≤ total disetujui", () => {
    const p = (u: Partial<PesertaCheckout>) => peserta(2, [[2, 1]], u);
    expect(bolehDebitSaldoAnggota(p({ pakaiSaldo: true, totalDisetujuiRp: 1_100 }), 1_100)).toBe(
      true,
    );
    expect(bolehDebitSaldoAnggota(p({ pakaiSaldo: true, totalDisetujuiRp: 1_100 }), 1_200)).toBe(
      false,
    );
    expect(bolehDebitSaldoAnggota(p({ pakaiSaldo: true, totalDisetujuiRp: null }), 1)).toBe(false);
    expect(bolehDebitSaldoAnggota(p({ pakaiSaldo: false, totalDisetujuiRp: 9_999 }), 1)).toBe(
      false,
    );
  });

  it("sidik isi tidak terpengaruh Siap/saldo/total disetujui, tetapi terpengaruh qty & tujuan", () => {
    const a = sidikIsiCheckout(tigaPeserta());
    const ganti = (u: Partial<PesertaCheckout>) =>
      sidikIsiCheckout([
        peserta(1, [[1, 2]]),
        peserta(2, [[2, 1]], u),
        peserta(3, [
          [3, 3],
          [4, 1],
        ]),
      ]);
    expect(ganti({ siap: false, pakaiSaldo: true, totalDisetujuiRp: 5 })).toBe(a);
    expect(ganti({ tujuanId: uid(1) })).not.toBe(a);
    expect(ganti({ baris: [{ satuanJualId: sj(2), qty: 3 }] })).not.toBe(a);
  });
});

describe("sidikCheckout & rangkumMuatanGrup", () => {
  it("sidik berubah bila qty/tujuan/siap/saldo berubah; urutan masukan tidak berpengaruh", () => {
    const a = sidikCheckout(tigaPeserta());
    expect(sidikCheckout([...tigaPeserta()].reverse())).toBe(a);
    const ubah = (u: Partial<PesertaCheckout>) =>
      sidikCheckout([
        peserta(1, [[1, 2]]),
        peserta(2, [[2, 1]], u),
        peserta(3, [
          [3, 3],
          [4, 1],
        ]),
      ]);
    expect(ubah({})).toBe(a);
    for (const u of [
      { baris: [{ satuanJualId: sj(2), qty: 2 }] },
      { tujuanId: uid(1) },
      { siap: false },
      { pakaiSaldo: true },
      { caraKirim: "ANTAR_RUMAH" as const },
      { totalDisetujuiRp: 1 },
    ]) {
      expect(ubah(u)).not.toBe(a);
    }
  });

  it("muatan grup: Σ berat, terberat maks, jarak terjauh (CK-02)", () => {
    expect(
      rangkumMuatanGrup([
        { pesertaId: "a", beratGram: 1_000, beratUnitTerberatGram: 500, jarakMeter: 300 },
        { pesertaId: "b", beratGram: 2_000, beratUnitTerberatGram: 900, jarakMeter: 1_200 },
      ]),
    ).toEqual({ beratGram: 3_000, beratUnitTerberatGram: 900, jarakMeter: 1_200 });
    expect(rangkumMuatanGrup([])).toBeNull();
    expect(
      rangkumMuatanGrup([
        { pesertaId: "a", beratGram: -1, beratUnitTerberatGram: 0, jarakMeter: 0 },
      ]),
    ).toBeNull();
  });
});

// ---- Properti uang (PRNG berbenih, deterministik) ----

function prng(benih: number) {
  let s = benih >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe("properti uang (1.500 kasus acak)", () => {
  it("total = Σ baris − diskon + biaya admin + ongkir − subsidi; tidak ada baris di bawah modal; Σ ongkir = ongkir grup", () => {
    const acak = prng(20261212);
    const int = (a: number, b: number) => a + Math.floor(acak() * (b - a + 1));
    for (let kasus = 0; kasus < 1_500; kasus++) {
      const n = int(3, 6);
      const ps: PesertaCheckout[] = [];
      for (let i = 1; i <= n; i++) {
        const jml = int(1, 4);
        const pilih = new Set<number>();
        while (pilih.size < jml) pilih.add(int(1, 6));
        ps.push(
          peserta(
            i,
            [...pilih].map((s) => [s, int(1, 40)] as [number, number]),
            {
              caraKirim: acak() < 0.5 ? "ANTAR_RUMAH" : "DROP_POINT",
            },
          ),
        );
      }
      const adaAntar = ps.some((p) => p.caraKirim === "ANTAR_RUMAH");
      const beta = acak() < 0.2 ? null : int(0, 2_000);
      const m = masukanUji({
        peserta: ps,
        ongkirGrupRp: adaAntar ? int(0, 200_000) : 0,
        konfig: {
          minTotalRp: acak() < 0.3 ? null : keRupiah(int(1_000, 200_000)),
          biayaAdminRp: acak() < 0.5 ? null : keRupiah(int(0, 5_000)),
          harga: KH,
          promo: { batasBawahBp: beta },
          batasUsiaModalMenit: null,
        },
        promo: {
          diskon:
            acak() < 0.6
              ? [
                  diskon({ id: "d-a", nilaiBp: int(1, 9_999) }),
                  diskon({ id: "d-b", jenis: "NOMINAL", nilaiBp: null, nilaiRp: int(1, 50_000) }),
                ]
              : [],
          gratisOngkir:
            acak() < 0.6
              ? [
                  gratisOngkir({ id: "g-a" }),
                  gratisOngkir({ id: "g-b", subsidiJenis: "MAKS", subsidiMaksRp: int(1, 30_000) }),
                ]
              : [],
          pemakaianAkun: new Map(),
          dikecualikan: new Set(),
        },
      });
      const r = rencana(m);
      let ongkir = 0;
      for (const p of r.peserta) {
        let sub = 0;
        let pot = 0;
        let subsidi = 0;
        for (const b of p.baris) {
          expect(b.nilaiRp).toBe(b.hargaRp * b.qty);
          const bersih = b.nilaiRp - b.potonganRp - b.subsidiOngkirRp;
          // Lantai keras tanpa PPN (K-28): bersih × φpen ≥ M × q × φpemb; harga per unit > modal.
          expect(bersih * b.phi.penyebut).toBeGreaterThanOrEqual(
            b.modalRp * b.qty * b.phi.pembilang,
          );
          expect(b.hargaRp * b.phi.penyebut).toBeGreaterThan(b.modalRp * b.phi.pembilang);
          if (b.potonganRp + b.subsidiOngkirRp > 0) {
            expect(beta).not.toBeNull();
            expect(bersih * b.phi.penyebut * 10_000).toBeGreaterThanOrEqual(
              b.modalRp * b.qty * b.phi.pembilang * (10_000 + (beta ?? 0)),
            );
          }
          sub += b.nilaiRp;
          pot += b.potonganRp;
          subsidi += b.subsidiOngkirRp;
        }
        expect(p.subtotalBarangRp).toBe(sub);
        expect(p.potonganRp).toBe(pot);
        expect(p.subsidiOngkirRp).toBe(subsidi);
        expect(p.subsidiOngkirRp).toBeLessThanOrEqual(p.ongkirRp);
        expect(p.totalRp).toBe(sub - pot + p.biayaAdminRp + p.ongkirRp - subsidi);
        expect(p.totalRp).toBeGreaterThanOrEqual(0);
        if (p.caraKirim === "DROP_POINT") expect(p.ongkirRp).toBe(0);
        ongkir += p.ongkirRp;
      }
      expect(ongkir).toBe(m.ongkirGrupRp);
      const g = r.gabungan;
      expect(g.totalRp).toBe(r.peserta.reduce((s, p) => s + p.totalRp, 0));
      expect(g.totalRp).toBe(
        g.subtotalBarangRp - g.potonganRp + g.biayaAdminRp + g.ongkirRp - g.subsidiOngkirRp,
      );
    }
  });
});
