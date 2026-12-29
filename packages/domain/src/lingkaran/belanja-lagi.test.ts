// Uji unit T-075b (docs/spec/T-074-lingkaran-belanja.md v0.3 §15.1, kolom 075b): LB-U-04, 05, 06, 09, 13.
// SEMUA DATA FIKTIF. Konfigurasi menit = angka uji (bukan keputusan bisnis).
import { describe, expect, it } from "vitest";
import { GalatGrup } from "../grup/tipe.js";
import type { KonfigurasiGrup } from "../grup/tipe.js";
import {
  golongkanAnggota,
  kandidatSlotSah,
  slotLolosWaktu,
  grupUlangIdempoten,
  keadaanUndangan,
  pilihSlotBelanjaLagi,
  ringkasUndangan,
  slotPenuh,
  zonaAcuan,
  type KandidatSlotBelanjaLagi,
  type UndanganUntukKeadaan,
} from "./belanja-lagi.js";
import { GalatLingkaran } from "./tipe.js";

const KONFIG: KonfigurasiGrup = {
  minAkun: 3,
  minTotalRp: null,
  ttlMenit: 60,
  minMenitGrupBaru: null,
};
const SEKARANG = new Date("2031-01-01T00:00:00Z");
const jam = (n: number) => new Date(SEKARANG.getTime() + n * 3_600_000);

const kodeGalat = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    if (e instanceof GalatGrup || e instanceof GalatLingkaran) return e.kode;
    throw e;
  }
  return "TANPA_GALAT";
};

describe("LB-U-04 penggolongan anggota §6.3.1 + keluaran pemilik", () => {
  const dasar = { akunAktif: true, zonaAcuan: "z1", zonaGrup: "z1", punyaGrupDiSlot: false };

  it.each([
    ["AKTIF, zona sama, tanpa grup di slot", dasar, "DIUNDANG"],
    ["zona acuan lain", { ...dasar, zonaAcuan: "z2" }, "BEDA_ZONA"],
    ["akun dibekukan (zona sama)", { ...dasar, akunAktif: false }, "BELUM_BISA"],
    [
      "akun dibekukan di zona lain → tetap BELUM_BISA",
      { ...dasar, akunAktif: false, zonaAcuan: "z2" },
      "BELUM_BISA",
    ],
    ["sudah punya grup hidup di slot (U-03)", { ...dasar, punyaGrupDiSlot: true }, "BELUM_BISA"],
    ["zona acuan tidak diketahui", { ...dasar, zonaAcuan: null }, "BELUM_BISA"],
    [
      "zona lain + punya grup di slot → BEDA_ZONA",
      { ...dasar, zonaAcuan: "z2", punyaGrupDiSlot: true },
      "BEDA_ZONA",
    ],
  ] as const)("%s → %s", (_n, m, harapan) => {
    expect(golongkanAnggota(m)).toBe(harapan);
  });

  it("samaran HANYA untuk DIUNDANG; BEDA_ZONA & BELUM_BISA hanya jumlah (tanpa samaran)", () => {
    const r = ringkasUndangan([
      { golongan: "DIUNDANG", samaran: "A***" },
      { golongan: "BEDA_ZONA", samaran: "B***" },
      { golongan: "BELUM_BISA", samaran: "C***" },
      { golongan: "BELUM_BISA", samaran: "D***" },
      { golongan: "DIUNDANG", samaran: "E***" },
    ]);
    expect(r).toEqual({ diundang: ["A***", "E***"], bedaZona: 1, belumBisa: 2 });
    expect(JSON.stringify(r)).not.toMatch(/B\*\*\*|C\*\*\*|D\*\*\*/);
    expect(ringkasUndangan([])).toEqual({ diundang: [], bedaZona: 0, belumBisa: 0 });
  });
});

describe("LB-U-05 zona acuan (keikutsertaan terakhir: grup vs pesanan individu)", () => {
  it("peserta grup lebih baru dari pesanan individu → zona grup", () => {
    expect(
      zonaAcuan([
        { zonaId: "grup", waktu: jam(2), id: "0190-a" },
        { zonaId: "individu", waktu: jam(1), id: "0190-b" },
      ]),
    ).toBe("grup");
  });
  it("pesanan individu lebih baru → zona pesanan individu", () => {
    expect(
      zonaAcuan([
        { zonaId: "grup", waktu: jam(1), id: "0190-z" },
        { zonaId: "individu", waktu: jam(3), id: "0190-a" },
      ]),
    ).toBe("individu");
  });
  it("seri waktu → id terbesar (urutan masukan tidak berpengaruh)", () => {
    const a = { zonaId: "kecil", waktu: jam(1), id: "0190-0001" };
    const b = { zonaId: "besar", waktu: jam(1), id: "0190-0009" };
    expect(zonaAcuan([a, b])).toBe("besar");
    expect(zonaAcuan([b, a])).toBe("besar");
  });
  it("tanpa riwayat → null (zona tidak diketahui)", () => {
    expect(zonaAcuan([])).toBeNull();
  });
});

describe("LB-U-06 pemilihan slot WF-3 langkah 7", () => {
  const slot = (id: string, cutOffJam: number, status = "DIBUKA") => ({
    id,
    zonaId: "z1",
    status,
    cutOffPada: jam(cutOffJam),
  });
  const k = (
    id: string,
    cutOffJam: number,
    o: Partial<Omit<KandidatSlotBelanjaLagi, "slot">> & { status?: string } = {},
  ): KandidatSlotBelanjaLagi => ({
    slot: slot(id, cutOffJam, o.status),
    penuh: o.penuh ?? false,
    pemilikPunyaGrup: o.pemilikPunyaGrup ?? false,
    jumlahUlang: o.jumlahUlang ?? 0,
  });
  const pilih = (kandidat: KandidatSlotBelanjaLagi[], slotKirimId: string | null = null) =>
    pilihSlotBelanjaLagi(kandidat, {
      slotKirimId,
      sekarang: SEKARANG,
      konfig: KONFIG,
      maksUlangPerSlot: 2,
    });

  it("urut cut-off (bukan urutan masukan), seri cut-off → id", () => {
    expect(pilih([k("s-c", 30), k("s-b", 10), k("s-a", 20)])).toBe("s-b");
    expect(pilih([k("s-z", 10), k("s-y", 10)])).toBe("s-y");
  });

  it("lewati tertutup / terlalu dekat cut-off / penuh / U-03 / batas ULANG (BATAL ikut dihitung pemanggil)", () => {
    expect(
      pilih([
        k("s1", 5, { status: "DITUTUP" }),
        k("s2", 0.5), // < TTL 60 menit → terlalu dekat cut-off
        k("s3", 6, { penuh: true }),
        k("s4", 7, { pemilikPunyaGrup: true }),
        k("s5", 8, { jumlahUlang: 2 }),
        k("s6", 9, { jumlahUlang: 1 }),
      ]),
    ).toBe("s6");
  });

  it("tanpa kandidat sah → TIDAK_ADA_SLOT", () => {
    expect(kodeGalat(() => pilih([]))).toBe("TIDAK_ADA_SLOT");
    expect(
      kodeGalat(() => pilih([k("s1", 5, { penuh: true }), k("s2", 6, { jumlahUlang: 5 })])),
    ).toBe("TIDAK_ADA_SLOT");
  });

  it("slot dipilih: galat pertama yang dilanggar (H-B07)", () => {
    expect(pilih([k("s1", 5), k("s2", 9)], "s2")).toBe("s2");
    expect(kodeGalat(() => pilih([k("s1", 5)], "s-lain"))).toBe("SLOT_TIDAK_DITEMUKAN");
    expect(kodeGalat(() => pilih([k("s1", 5, { status: "DITUTUP" })], "s1"))).toBe("SLOT_DITUTUP");
    expect(kodeGalat(() => pilih([k("s1", -1)], "s1"))).toBe("SLOT_DITUTUP");
    expect(kodeGalat(() => pilih([k("s1", 0.5)], "s1"))).toBe("SLOT_TERLALU_DEKAT_CUTOFF");
    expect(kodeGalat(() => pilih([k("s1", 5, { penuh: true })], "s1"))).toBe("SLOT_PENUH");
    expect(kodeGalat(() => pilih([k("s1", 5, { pemilikPunyaGrup: true })], "s1"))).toBe(
      "SUDAH_PUNYA_GRUP_DI_SLOT",
    );
    expect(kodeGalat(() => pilih([k("s1", 5, { jumlahUlang: 2 })], "s1"))).toBe("BATAS_ULANG_SLOT");
  });

  it("evaluasi lazy repo (slotLolosWaktu + kandidatSlotSah) sama dengan pilihSlotBelanjaLagi", () => {
    const daftar = [
      k("s1", 5, { status: "DITUTUP" }),
      k("s2", 0.5),
      k("s3", 6, { penuh: true }),
      k("s4", 7, { pemilikPunyaGrup: true }),
      k("s5", 8, { jumlahUlang: 2 }),
      k("s6", 9),
    ];
    const opsi = { sekarang: SEKARANG, konfig: KONFIG, maksUlangPerSlot: 2 };
    const lazy = daftar.find(
      (x) => slotLolosWaktu(x.slot, SEKARANG, KONFIG) && kandidatSlotSah(x, opsi),
    );
    expect(lazy?.slot.id).toBe(pilih(daftar));
    expect(daftar.map((x) => slotLolosWaktu(x.slot, SEKARANG, KONFIG))).toEqual([
      false,
      false,
      true,
      true,
      true,
      true,
    ]);
  });

  it("slotPenuh (CD-06 untuk grup baru tanpa barang): tanpa batas / sisa / tepat penuh / lewat / rusak", () => {
    expect(slotPenuh(null, 10_000)).toBe(false);
    expect(slotPenuh(1000, 999)).toBe(false);
    expect(slotPenuh(1000, 1000)).toBe(true);
    expect(slotPenuh(1000, 1500)).toBe(true);
    expect(slotPenuh(0, 0)).toBe(true);
    expect(slotPenuh(Number.NaN, 0)).toBe(true);
    expect(slotPenuh(1000, -1)).toBe(true);
  });
});

describe("LB-U-09 keadaan undangan saat dibaca", () => {
  const u = (o: Partial<UndanganUntukKeadaan> = {}): UndanganUntukKeadaan => ({
    status: "TERKIRIM",
    grupStatus: "DIBUKA",
    tagihanTerbit: false,
    cutOffPada: jam(10),
    sudahPeserta: false,
    punyaGrupLainDiSlot: false,
    ...o,
  });
  const keadaan = (o: Partial<UndanganUntukKeadaan> = {}, sekarang = SEKARANG) =>
    keadaanUndangan(u(o), sekarang, KONFIG);

  it("BARU (DIBUKA / AKTIF, sebelum batasGabung)", () => {
    expect(keadaan()).toBe("BARU");
    expect(keadaan({ grupStatus: "AKTIF" })).toBe("BARU");
  });
  it("KEDALUWARSA: tagihan terbit / BATAL / bukan pengumpulan / lewat batasGabung (TTL sebelum cut-off)", () => {
    expect(keadaan({ tagihanTerbit: true })).toBe("KEDALUWARSA");
    expect(keadaan({ grupStatus: "BATAL" })).toBe("KEDALUWARSA");
    expect(keadaan({ grupStatus: "TAGIHAN_TERBIT" })).toBe("KEDALUWARSA");
    expect(keadaan({ cutOffPada: jam(0.5) })).toBe("KEDALUWARSA");
    expect(keadaan({}, jam(9))).toBe("KEDALUWARSA");
    expect(keadaan({}, new Date(jam(9).getTime() - 1))).toBe("BARU");
  });
  it("BENTROK_SLOT: ikut grup lain di slot yang sama (U-03)", () => {
    expect(keadaan({ punyaGrupLainDiSlot: true })).toBe("BENTROK_SLOT");
    // Kedaluwarsa didahulukan atas bentrok.
    expect(keadaan({ punyaGrupLainDiSlot: true, grupStatus: "BATAL" })).toBe("KEDALUWARSA");
  });
  it("DITERIMA: status DITERIMA atau sudah peserta grup itu (meski grup sudah lewat)", () => {
    expect(keadaan({ status: "DITERIMA", grupStatus: "SELESAI" })).toBe("DITERIMA");
    expect(keadaan({ sudahPeserta: true })).toBe("DITERIMA");
  });
  it("DITOLAK / DIBATALKAN → tidak ditampilkan (null)", () => {
    expect(keadaan({ status: "DITOLAK" })).toBeNull();
    expect(keadaan({ status: "DIBATALKAN", sudahPeserta: true })).toBeNull();
  });
});

describe("LB-U-13 cek idempotensi WF-3 (langkah 3)", () => {
  const PEMILIK = "akun-pemilik";
  const g = (o: Partial<Parameters<typeof grupUlangIdempoten>[0][number]> = {}) => ({
    grupId: "g-1",
    status: "DIBUKA",
    tagihanTerbit: false,
    hostHidupAkunId: PEMILIK,
    ...o,
  });

  it("grup ULANG masih mengumpulkan (slot mana pun) dengan host hidup = pemanggil → SUDAH_ADA", () => {
    expect(grupUlangIdempoten([g()], PEMILIK)).toBe("g-1");
    expect(grupUlangIdempoten([g({ status: "AKTIF", grupId: "g-2" })], PEMILIK)).toBe("g-2");
  });
  it("grup BATAL / tagihan terbit / status lain → bukan", () => {
    expect(grupUlangIdempoten([g({ status: "BATAL" })], PEMILIK)).toBeNull();
    expect(grupUlangIdempoten([g({ tagihanTerbit: true })], PEMILIK)).toBeNull();
    expect(grupUlangIdempoten([g({ status: "HARGA_TERKUNCI" })], PEMILIK)).toBeNull();
  });
  it("host sudah pindah (K-33) / tanpa host hidup → bukan", () => {
    expect(grupUlangIdempoten([g({ hostHidupAkunId: "akun-lain" })], PEMILIK)).toBeNull();
    expect(grupUlangIdempoten([g({ hostHidupAkunId: null })], PEMILIK)).toBeNull();
  });
  it("kosong → null; lebih dari satu cocok → id terbesar (terbaru)", () => {
    expect(grupUlangIdempoten([], PEMILIK)).toBeNull();
    expect(grupUlangIdempoten([g({ grupId: "g-9" }), g({ grupId: "g-3" })], PEMILIK)).toBe("g-9");
  });
});
