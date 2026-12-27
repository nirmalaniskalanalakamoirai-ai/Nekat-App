// Tes logika layar "Beli sendiri" (T-051). Angka = data uji.
import { describe, expect, it } from "vitest";
import type { PesananIndividu, PesananIndividuDetail, PratinjauIndividu, StatusCod } from "./api";
import {
  barisDariKeranjang,
  catatanCod,
  catatanStatusIndividu,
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
    // CD-10: masih ada pesanan COD terbuka → alasan ditampilkan ke akun layak.
    const terbuka = pratinjau({
      tersedia: false,
      kode: "COD_MASIH_ADA_TERBUKA",
      pesan: "masih ada pesanan bayar di tempat",
      batasRp: null,
    });
    expect(catatanCod(terbuka)).toBe("masih ada pesanan bayar di tempat");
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
  type Paket = NonNullable<PesananIndividuDetail["paket"]>;
  const paket = (x: Partial<Paket>): Paket => ({
    status: "DIKEMAS",
    dikemasPada: "2026-12-24T05:00:00.000Z",
    dikirimPada: null,
    siapDiambilPada: null,
    diterimaPada: null,
    tidakDiambilPada: null,
    ...x,
  });
  const dasar = {
    diterbitkanPada: "2026-12-24T03:00:00.000Z",
    lunasPada: null as string | null,
    caraKirim: "ANTAR_RUMAH" as "ANTAR_RUMAH" | "DROP_POINT",
    paket: null as PesananIndividuDetail["paket"],
  };
  const ringkas = (l: ReturnType<typeof langkahIndividu>) => l.map((x) => `${x.kode}:${x.keadaan}`);

  it("Xendit: menunggu bayar → lunas → dikemas → dikirim → diterima (waktu dari paket)", () => {
    expect(
      ringkas(langkahIndividu({ ...dasar, status: "DITERBITKAN", metodeBayar: "XENDIT" })),
    ).toEqual(["DIBUAT:selesai", "BAYAR:aktif", "DIKEMAS:belum", "KIRIM:belum", "DITERIMA:belum"]);
    const lunas = {
      ...dasar,
      status: "LUNAS",
      metodeBayar: "XENDIT" as const,
      lunasPada: "2026-12-24T03:10:00.000Z",
    };
    expect(ringkas(langkahIndividu(lunas))).toEqual([
      "DIBUAT:selesai",
      "BAYAR:selesai",
      "DIKEMAS:aktif",
      "KIRIM:belum",
      "DITERIMA:belum",
    ]);
    const dikirim = langkahIndividu({
      ...lunas,
      paket: paket({ status: "DIKIRIM", dikirimPada: "2026-12-25T02:00:00.000Z" }),
    });
    expect(ringkas(dikirim)).toEqual([
      "DIBUAT:selesai",
      "BAYAR:selesai",
      "DIKEMAS:selesai",
      "KIRIM:selesai",
      "DITERIMA:aktif",
    ]);
    expect(dikirim[3]).toMatchObject({
      label: "Dikirim ke alamatmu",
      waktu: "2026-12-25T02:00:00.000Z",
    });
    const diterima = langkahIndividu({
      ...lunas,
      paket: paket({
        status: "DITERIMA",
        dikirimPada: "2026-12-25T02:00:00.000Z",
        diterimaPada: "2026-12-25T03:00:00.000Z",
      }),
    });
    expect(diterima.every((l) => l.keadaan === "selesai")).toBe(true);
    expect(diterima[4]?.waktu).toBe("2026-12-25T03:00:00.000Z");
  });

  it("Xendit drop point: siap diambil → tidak diambil berhenti; kedaluwarsa berhenti di bayar", () => {
    const l = langkahIndividu({
      ...dasar,
      caraKirim: "DROP_POINT",
      status: "LUNAS",
      metodeBayar: "XENDIT",
      lunasPada: "2026-12-24T03:10:00.000Z",
      paket: paket({
        status: "TIDAK_DIAMBIL",
        siapDiambilPada: "2026-12-25T02:00:00.000Z",
        tidakDiambilPada: "2026-12-26T02:00:00.000Z",
      }),
    });
    expect(ringkas(l)).toEqual([
      "DIBUAT:selesai",
      "BAYAR:selesai",
      "DIKEMAS:selesai",
      "KIRIM:selesai",
      "DITERIMA:berhenti",
    ]);
    expect(l[3]?.label).toBe("Siap diambil di drop point");
    expect(l[4]?.label).toBe("Tidak diambil");
    expect(
      ringkas(langkahIndividu({ ...dasar, status: "KEDALUWARSA", metodeBayar: "XENDIT" })),
    ).toEqual(["DIBUAT:selesai", "BAYAR:berhenti"]);
  });

  it("COD: dikemas → dikirim → diterima & dibayar tunai; batal setelah kirim berhenti di diterima", () => {
    expect(
      ringkas(langkahIndividu({ ...dasar, status: "DITERBITKAN", metodeBayar: "COD" })),
    ).toEqual(["DIBUAT:selesai", "DIKEMAS:aktif", "KIRIM:belum", "DITERIMA:belum"]);
    const dikirim = paket({ status: "DIKIRIM", dikirimPada: "2026-12-25T02:00:00.000Z" });
    const lunas = langkahIndividu({
      ...dasar,
      status: "LUNAS",
      metodeBayar: "COD",
      lunasPada: "2026-12-25T04:00:00.000Z",
      paket: dikirim,
    });
    expect(ringkas(lunas)).toEqual([
      "DIBUAT:selesai",
      "DIKEMAS:selesai",
      "KIRIM:selesai",
      "DITERIMA:selesai",
    ]);
    expect(lunas[3]).toMatchObject({
      label: "Diterima & dibayar tunai",
      waktu: "2026-12-25T04:00:00.000Z",
    });
    expect(
      ringkas(
        langkahIndividu({ ...dasar, status: "DIBATALKAN", metodeBayar: "COD", paket: dikirim }),
      ),
    ).toEqual(["DIBUAT:selesai", "DIKEMAS:selesai", "KIRIM:selesai", "DITERIMA:berhenti"]);
    // COD lunas tanpa data paket (data lama): langkah sebelumnya selesai tanpa waktu, tidak ditebak.
    const lama = langkahIndividu({
      ...dasar,
      status: "LUNAS",
      metodeBayar: "COD",
      lunasPada: "2026-12-25T04:00:00.000Z",
    });
    expect(ringkas(lama)).toEqual([
      "DIBUAT:selesai",
      "DIKEMAS:selesai",
      "KIRIM:selesai",
      "DITERIMA:selesai",
    ]);
    expect(lama[1]?.waktu).toBeNull();
  });

  it("tautan detail memakai id invoice di jalur terpisah dari detail grup", () => {
    expect(linkDetailIndividu("abc/1")).toBe("/pesanan/sendiri/abc%2F1");
  });
});

describe("T-063 status pesanan individu: jadwal ulang, slot batal, barang kembali", () => {
  it("slot batal: status & catatan (lunas → dana ke Poin NEKAT)", () => {
    expect(
      teksStatusIndividu({ status: "LUNAS", metodeBayar: "XENDIT", alasanBatal: "SLOT_BATAL" }),
    ).toBe("Dibatalkan · jadwal kirim dibatalkan");
    expect(
      catatanStatusIndividu({ status: "LUNAS", metodeBayar: "XENDIT", alasanBatal: "SLOT_BATAL" }),
    ).toMatch(/Poin NEKAT/);
    expect(
      catatanStatusIndividu({
        status: "DIBATALKAN",
        metodeBayar: "COD",
        alasanBatal: "SLOT_BATAL",
      }),
    ).toMatch(/memesan lagi/);
  });
  it("T-072 K-54: dibatalkan NEKAT (ADMIN_COD) → status Dibatalkan + catatan tanpa alasan internal", () => {
    const p = { status: "DIBATALKAN", metodeBayar: "COD", alasanBatal: "ADMIN_COD" } as const;
    expect(teksStatusIndividu(p)).toBe("Dibatalkan");
    expect(catatanStatusIndividu(p)).toMatch(/dibatalkan oleh NEKAT/);
  });
  it("jadwal ulang: catatan hanya saat masih menunggu", () => {
    expect(
      catatanStatusIndividu({ status: "DITERBITKAN", metodeBayar: "COD", jumlahJadwalUlang: 1 }),
    ).toMatch(/dijadwalkan ulang/);
    expect(
      catatanStatusIndividu({ status: "LUNAS", metodeBayar: "COD", jumlahJadwalUlang: 1 }),
    ).toBeNull();
  });
  it("garis waktu berhenti dengan alasan slot batal / barang kembali", () => {
    const dasar = {
      diterbitkanPada: "2026-12-24T03:00:00.000Z",
      lunasPada: "2026-12-24T03:10:00.000Z",
      caraKirim: "ANTAR_RUMAH" as const,
      paket: null,
    };
    const l = langkahIndividu({
      ...dasar,
      status: "LUNAS",
      metodeBayar: "XENDIT",
      alasanBatal: "SLOT_BATAL",
    });
    expect(l.at(-1)).toMatchObject({
      keadaan: "berhenti",
      label: "Dibatalkan karena jadwal kirim dibatalkan",
    });
    const k = langkahIndividu({
      ...dasar,
      status: "DIBATALKAN",
      metodeBayar: "COD",
      lunasPada: null,
      paket: {
        status: "KEMBALI",
        dikemasPada: "2026-12-24T05:00:00.000Z",
        dikirimPada: "2026-12-25T02:00:00.000Z",
        siapDiambilPada: null,
        diterimaPada: null,
        tidakDiambilPada: null,
        kembaliPada: "2026-12-25T06:00:00.000Z",
      },
    });
    expect(k.at(-1)).toMatchObject({
      keadaan: "berhenti",
      label: "Dibatalkan · barang dikembalikan ke gudang",
    });
  });
});
