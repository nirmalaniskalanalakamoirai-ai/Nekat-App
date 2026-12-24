// Tes logika layar "Beli sendiri" (T-051). Angka = data uji.
import { describe, expect, it } from "vitest";
import type { PesananIndividu, PratinjauIndividu, StatusCod } from "./api";
import {
  barisDariKeranjang,
  catatanCod,
  kunciBaru,
  kunciPerluDiganti,
  langkahIndividu,
  linkDetailIndividu,
  metodeSah,
  namaBarangBermasalah,
  sisaKeranjang,
  teksStatusIndividu,
  opsiMetode,
  tujuanSetelahTerbit,
} from "./logika";

const rp = (n: number) => `Rp${String(n)}`;
const pratinjau = (cod: StatusCod, xendit = true): PratinjauIndividu => ({
  tujuan: { caraKirim: "DROP_POINT", label: "DP" },
  rincian: null,
  masalah: null,
  saldo: { tersediaRp: 0 },
  slot: [],
  metode: { xendit: { tersedia: xendit }, cod },
});
const COD_TIDAK_LAYAK: StatusCod = {
  tersedia: false,
  kode: "COD_TIDAK_LAYAK",
  pesan: "Bayar di tempat belum tersedia untuk akunmu.",
  batasRp: null,
};

describe("opsi cara bayar", () => {
  it("COD hanya tampil bila server menyatakan tersedia; akun belum layak tanpa teks COD apa pun", () => {
    expect(opsiMetode(pratinjau(COD_TIDAK_LAYAK), rp).map((o) => o.metode)).toEqual(["XENDIT"]);
    expect(catatanCod(pratinjau(COD_TIDAK_LAYAK))).toBeNull();
    expect(
      catatanCod(
        pratinjau({ tersedia: false, kode: "COD_BELUM_DIKONFIGURASI", pesan: "x", batasRp: null }),
      ),
    ).toBeNull();
    const layak = pratinjau({ tersedia: true, kode: null, pesan: null, batasRp: 500_000 });
    const o = opsiMetode(layak, rp);
    expect(o.map((x) => x.metode)).toEqual(["XENDIT", "COD"]);
    expect(o[1]?.keterangan).toContain("Rp500000");
  });
  it("akun layak tetapi pesanan tidak bisa COD → catatan alasan; Xendit mati → tanpa opsi Xendit", () => {
    const dp = pratinjau({
      tersedia: false,
      kode: "COD_HANYA_ANTAR_RUMAH",
      pesan: "hanya antar rumah",
      batasRp: null,
    });
    expect(catatanCod(dp)).toBe("hanya antar rumah");
    expect(opsiMetode(pratinjau(COD_TIDAK_LAYAK, false), rp)).toEqual([]);
  });
  it("metode terpilih dipertahankan bila masih sah", () => {
    const o = opsiMetode(pratinjau({ tersedia: true, kode: null, pesan: null, batasRp: 1 }), rp);
    expect(metodeSah("COD", o)).toBe("COD");
    expect(metodeSah(null, o)).toBe("XENDIT");
    expect(metodeSah("COD", o.slice(0, 1))).toBe("XENDIT");
    expect(metodeSah("XENDIT", [])).toBeNull();
  });
});

describe("pembantu", () => {
  it("baris dari keranjang: qty bulat positif saja", () => {
    const item = (id: string, qty: number) => ({
      idSatuanJual: id,
      idProduk: "p",
      nama: "n",
      kodeSatuan: "PCS_1" as const,
      isi: 1,
      qty,
    });
    expect(barisDariKeranjang([item("a", 2), item("b", 0), item("c", 1.5)])).toEqual([
      { satuanJualId: "a", qty: 2 },
    ]);
  });
  it("kunci idempotensi memenuhi pola server", () => {
    expect(kunciBaru(() => "0190f1a2-0000-7000-8000-00000000a0a4")).toMatch(
      /^[A-Za-z0-9_:-]{8,100}$/,
    );
    expect(kunciBaru()).not.toBe(kunciBaru());
  });
  it("setelah terbit: XENDIT terbuka → halaman tagihan; COD / lunas → tetap di layar", () => {
    const p = (metodeBayar: "XENDIT" | "COD", status: string) =>
      ({ invoiceId: "inv/1", metodeBayar, status }) as unknown as PesananIndividu;
    expect(tujuanSetelahTerbit(p("XENDIT", "DITERBITKAN"))).toBe("/tagihan/inv%2F1");
    expect(tujuanSetelahTerbit(p("XENDIT", "LUNAS"))).toBeNull();
    expect(tujuanSetelahTerbit(p("COD", "DITERBITKAN"))).toBeNull();
  });
});

describe("putaran 1: kunci, keranjang, teks", () => {
  const item = (id: string, nama: string) => ({
    idSatuanJual: id,
    idProduk: "p",
    nama,
    kodeSatuan: "PCS_1" as const,
    isi: 1,
    qty: 1,
  });
  it("kunci hanya diganti setelah penolakan pasti (4xx), bukan jaringan/5xx/429/408", () => {
    for (const s of [400, 403, 409, 422]) expect(kunciPerluDiganti(s)).toBe(true);
    for (const s of [0, 408, 429, 500, 502, 503]) expect(kunciPerluDiganti(s)).toBe(false);
  });
  it("barang yang dipesan keluar dari keranjang; nama barang bermasalah dari keranjang", () => {
    const k = { versi: 1, item: [item("a", "Gula"), item("b", "Minyak")] };
    expect(
      sisaKeranjang(k, [{ satuanJualId: "a", qty: 1 }]).item.map((i) => i.idSatuanJual),
    ).toEqual(["b"]);
    expect(namaBarangBermasalah(["b", "x"], k.item)).toBe("Minyak");
    expect(namaBarangBermasalah([], k.item)).toBeNull();
  });
  it("status individu tanpa kata grup", () => {
    expect(teksStatusIndividu({ status: "DITERBITKAN", metodeBayar: "COD" })).toMatch(/tunai/);
    expect(teksStatusIndividu({ status: "DITERBITKAN", metodeBayar: "XENDIT" })).toMatch(
      /pembayaran/,
    );
    expect(teksStatusIndividu({ status: "LUNAS", metodeBayar: "XENDIT" })).not.toMatch(/grup/i);
  });
});

describe("garis waktu detail pesanan individu (T-053a)", () => {
  const dasar = {
    diterbitkanPada: "2026-12-24T03:00:00.000Z",
    lunasPada: null as string | null,
    caraKirim: "ANTAR_RUMAH" as const,
  };
  const ringkas = (l: ReturnType<typeof langkahIndividu>) => l.map((x) => `${x.kode}:${x.keadaan}`);

  it("Xendit: menunggu bayar → lunas (kirim aktif, diterima belum); kedaluwarsa berhenti", () => {
    expect(
      ringkas(langkahIndividu({ ...dasar, status: "DITERBITKAN", metodeBayar: "XENDIT" })),
    ).toEqual(["DIBUAT:selesai", "BAYAR:aktif", "KIRIM:belum", "DITERIMA:belum"]);
    const lunas = langkahIndividu({
      ...dasar,
      caraKirim: "DROP_POINT",
      status: "LUNAS",
      metodeBayar: "XENDIT",
      lunasPada: "2026-12-24T03:10:00.000Z",
    });
    expect(ringkas(lunas)).toEqual([
      "DIBUAT:selesai",
      "BAYAR:selesai",
      "KIRIM:aktif",
      "DITERIMA:belum",
    ]);
    expect(lunas[1]?.waktu).toBe("2026-12-24T03:10:00.000Z");
    expect(lunas[2]?.label).toBe("Diambil di drop point");
    expect(
      ringkas(langkahIndividu({ ...dasar, status: "KEDALUWARSA", metodeBayar: "XENDIT" })),
    ).toEqual(["DIBUAT:selesai", "BAYAR:berhenti"]);
  });

  it("COD: diantar aktif → LUNAS = diterima & dibayar tunai; dibatalkan berhenti; tanpa langkah tebakan", () => {
    expect(
      ringkas(langkahIndividu({ ...dasar, status: "DITERBITKAN", metodeBayar: "COD" })),
    ).toEqual(["DIBUAT:selesai", "KIRIM:aktif", "DITERIMA:belum"]);
    const lunas = langkahIndividu({
      ...dasar,
      status: "LUNAS",
      metodeBayar: "COD",
      lunasPada: "2026-12-25T04:00:00.000Z",
    });
    expect(ringkas(lunas)).toEqual(["DIBUAT:selesai", "KIRIM:selesai", "DITERIMA:selesai"]);
    expect(lunas[2]).toMatchObject({
      label: "Diterima & dibayar tunai",
      waktu: "2026-12-25T04:00:00.000Z",
    });
    expect(
      ringkas(langkahIndividu({ ...dasar, status: "DIBATALKAN", metodeBayar: "COD" })),
    ).toEqual(["DIBUAT:selesai", "KIRIM:berhenti"]);
  });

  it("tautan detail memakai id invoice di jalur terpisah dari detail grup", () => {
    expect(linkDetailIndividu("abc/1")).toBe("/pesanan/sendiri/abc%2F1");
  });
});
