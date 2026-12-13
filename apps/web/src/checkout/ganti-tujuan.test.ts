// Ganti tempat ambil di checkout (T-033c putaran 2, WCAG 3.2.2). Data FIKTIF. Infrastruktur DOM tidak ada,
// jadi alur dites lewat reducer + fungsi keputusan yang dipakai halaman apa adanya: "PUT dikirim" =
// `tekanSimpanTujuan` menghasilkan "KIRIM" (halaman lalu memanggil `tujuanM.mutate(draf.kode)`).
import { describe, expect, it } from "vitest";
import { pratinjauContoh } from "./contoh.test-util";
import {
  DRAF_TUJUAN_AWAL,
  modelTujuan,
  reduksiDrafTujuan,
  risikoGantiTujuan,
  tekanSimpanTujuan,
  teksKonfirmasiTujuan,
  tujuanBelumDisimpan,
  type DrafTujuan,
} from "./ganti-tujuan";

const SERVER = "dp-a-pusat";

/** Simulasi halaman: aksi pengguna → draf + daftar PUT yang terkirim. */
function simulasi(risiko: ReturnType<typeof risikoGantiTujuan>) {
  let d: DrafTujuan = DRAF_TUJUAN_AWAL;
  const put: string[] = [];
  const kirim = () => {
    if (d.kode !== null) put.push(d.kode);
  };
  return {
    pilih: (kode: string) => {
      d = reduksiDrafTujuan(d, { jenis: "PILIH", kode });
    },
    simpan: () => {
      const h = tekanSimpanTujuan(d, SERVER, risiko);
      if (h === "KONFIRMASI") d = reduksiDrafTujuan(d, { jenis: "MINTA_KONFIRMASI" });
      else if (h === "KIRIM") kirim();
      return h;
    },
    ya: () => {
      d = reduksiDrafTujuan(d, { jenis: "TUTUP_KONFIRMASI" });
      kirim();
    },
    batalKonfirmasi: () => {
      d = reduksiDrafTujuan(d, { jenis: "TUTUP_KONFIRMASI" });
    },
    get draf() {
      return d;
    },
    put,
  };
}

describe("ganti tempat ambil: memilih ≠ menyimpan", () => {
  it("memilih opsi (klik / tombol panah / pembaca layar) saja TIDAK mengirim PUT", () => {
    const s = simulasi(null);
    s.pilih("dp-a-2");
    s.pilih(SERVER);
    s.pilih("dp-a-2");
    expect(s.put).toEqual([]);
    expect(s.draf).toEqual({ kode: "dp-a-2", konfirmasi: false });
    expect(tujuanBelumDisimpan(s.draf, SERVER)).toBe(true);
  });

  it("tekan Simpan baru mengirim PUT (tanpa ada yang Siap → tanpa konfirmasi)", () => {
    const s = simulasi(null);
    s.pilih("dp-a-2");
    expect(s.simpan()).toBe("KIRIM");
    expect(s.put).toEqual(["dp-a-2"]);
  });

  it("Simpan tanpa perubahan (draf = server) tidak mengirim apa pun", () => {
    const s = simulasi({ saya: true, lain: 2 });
    expect(s.simpan()).toBe("ABAIKAN");
    s.pilih(SERVER);
    expect(s.simpan()).toBe("ABAIKAN");
    expect(s.put).toEqual([]);
  });

  it("ada yang Siap → konfirmasi dulu; Batal tidak mengirim; Ya mengirim sekali", () => {
    const s = simulasi({ saya: false, lain: 2 });
    s.pilih("dp-a-2");
    expect(s.simpan()).toBe("KONFIRMASI");
    expect(s.draf.konfirmasi).toBe(true);
    expect(s.put).toEqual([]);
    s.batalKonfirmasi();
    expect(s.draf).toEqual({ kode: "dp-a-2", konfirmasi: false });
    expect(s.put).toEqual([]);
    s.simpan();
    s.ya();
    expect(s.put).toEqual(["dp-a-2"]);
    expect(s.draf.konfirmasi).toBe(false);
  });

  it("memilih opsi lain menutup konfirmasi; SELESAI kembali mengikuti server", () => {
    let d = reduksiDrafTujuan(DRAF_TUJUAN_AWAL, { jenis: "PILIH", kode: "dp-a-2" });
    d = reduksiDrafTujuan(d, { jenis: "MINTA_KONFIRMASI" });
    expect(reduksiDrafTujuan(d, { jenis: "PILIH", kode: "dp-a-2" })).toBe(d);
    expect(reduksiDrafTujuan(d, { jenis: "PILIH", kode: "dp-a-3" })).toEqual({
      kode: "dp-a-3",
      konfirmasi: false,
    });
    expect(reduksiDrafTujuan(d, { jenis: "SELESAI" })).toEqual(DRAF_TUJUAN_AWAL);
    // Tanpa draf, konfirmasi tidak bisa dibuka.
    expect(reduksiDrafTujuan(DRAF_TUJUAN_AWAL, { jenis: "MINTA_KONFIRMASI" })).toBe(
      DRAF_TUJUAN_AWAL,
    );
  });
});

describe("risikoGantiTujuan + teks konfirmasi", () => {
  // Contoh: 3 akun berbarang (host berbarang), 1 anggota belum Siap.
  const host = (o: Parameters<typeof pratinjauContoh>[0] = {}) => {
    const p = pratinjauContoh(o);
    return { ...p, grup: { ...p.grup, peranSaya: "HOST" as const } };
  };

  it("host: jumlah anggota lain yang Siap pasti (A − host berbarang − belum Siap)", () => {
    expect(risikoGantiTujuan(host())).toEqual({ saya: false, lain: 1 });
    expect(teksKonfirmasiTujuan({ saya: false, lain: 1 })).toBe(
      "Mengganti tempat ambil membatalkan tanda Siap 1 anggota. Lanjutkan?",
    );
    // Host tanpa barang: 3 anggota non-host berbarang, 1 belum Siap → 2 Siap.
    expect(risikoGantiTujuan(host({ tagihanSaya: null }))).toEqual({ saya: false, lain: 2 });
    // Semua belum Siap → tanpa konfirmasi.
    expect(
      risikoGantiTujuan(
        host({ siap: { saya: false, pakaiSaldo: false, belumSiap: 2, totalDisetujuiRp: null } }),
      ),
    ).toBeNull();
  });

  it("anggota: diri sendiri Siap → konfirmasi; jumlah anggota lain tidak pasti → teks tanpa angka", () => {
    const sayaSiap = pratinjauContoh({
      siap: { saya: true, pakaiSaldo: false, belumSiap: 1, totalDisetujuiRp: 21_111 },
    });
    // A=3, B=1, saya=1 → paling banyak 1 anggota lain (bila host tidak berbarang) → tidak pasti.
    const r = risikoGantiTujuan(sayaSiap);
    expect(r).toEqual({ saya: true, lain: null });
    expect(teksKonfirmasiTujuan(r ?? { saya: false, lain: 0 })).toBe(
      "Mengganti tempat ambil membatalkan tanda Siap kamu dan anggota lain yang sudah Siap. Lanjutkan?",
    );
    // Hanya diri sendiri yang berbarang (A=1, B=0) → anggota lain yang Siap pasti 0.
    const sendiri = pratinjauContoh({
      siap: { saya: true, pakaiSaldo: false, belumSiap: 0, totalDisetujuiRp: 21_111 },
      syarat: { akunBerbarang: 1, minAkun: 3, totalGrup: 1, minTotal: null, terpenuhi: false },
    });
    expect(risikoGantiTujuan(sendiri)).toEqual({ saya: true, lain: 0 });
    expect(teksKonfirmasiTujuan({ saya: true, lain: 0 })).toBe(
      "Mengganti tempat ambil membatalkan tanda Siap kamu. Lanjutkan?",
    );
    expect(teksKonfirmasiTujuan({ saya: true, lain: 2 })).toBe(
      "Mengganti tempat ambil membatalkan tanda Siap kamu dan 2 anggota lain. Lanjutkan?",
    );
  });

  it("anggota belum Siap & tidak mungkin ada yang Siap → tanpa konfirmasi; tanpa syarat → anggap mungkin", () => {
    // A=3, B=3 (semua non-host belum Siap) → lain paling banyak 0.
    expect(
      risikoGantiTujuan(
        pratinjauContoh({
          siap: { saya: false, pakaiSaldo: false, belumSiap: 3, totalDisetujuiRp: null },
        }),
      ),
    ).toBeNull();
    // A=3, B=1 → mungkin ada yang Siap.
    expect(risikoGantiTujuan(pratinjauContoh())).toEqual({ saya: false, lain: null });
    expect(risikoGantiTujuan(pratinjauContoh({ syarat: null }))).toEqual({
      saya: false,
      lain: null,
    });
    expect(teksKonfirmasiTujuan({ saya: false, lain: null })).toBe(
      "Mengganti tempat ambil membatalkan tanda Siap anggota yang sudah Siap. Lanjutkan?",
    );
  });
});

describe("modelTujuan", () => {
  const dasar = {
    draf: DRAF_TUJUAN_AWAL,
    kodeServer: SERVER,
    kodeDikirim: null,
    sibuk: false,
    online: true,
    risiko: { saya: false, lain: 1 },
  };

  it("tanpa perubahan: radio = server, tanpa tombol simpan", () => {
    expect(modelTujuan(dasar)).toEqual({
      terpilih: SERVER,
      belumDisimpan: false,
      simpan: null,
      konfirmasi: null,
    });
  });

  it("draf: radio = draf, tombol simpan aktif; offline → aria-disabled + alasan", () => {
    const draf = { kode: "dp-a-2", konfirmasi: false };
    expect(modelTujuan({ ...dasar, draf })).toMatchObject({
      terpilih: "dp-a-2",
      belumDisimpan: true,
      simpan: { aktif: true, alasan: null },
      konfirmasi: null,
    });
    expect(modelTujuan({ ...dasar, draf, online: false }).simpan).toEqual({
      aktif: false,
      alasan: "Sedang offline. Aksi checkout butuh sinyal.",
    });
  });

  it("konfirmasi tampil dengan jumlah anggota; selama PUT radio = kode yang dikirim, tombol tertahan", () => {
    const draf = { kode: "dp-a-2", konfirmasi: true };
    expect(modelTujuan({ ...dasar, draf }).konfirmasi).toBe(
      "Mengganti tempat ambil membatalkan tanda Siap 1 anggota. Lanjutkan?",
    );
    const kirim = modelTujuan({
      ...dasar,
      draf: { kode: "dp-a-2", konfirmasi: false },
      kodeDikirim: "dp-a-2",
      sibuk: true,
    });
    expect(kirim).toMatchObject({ terpilih: "dp-a-2", simpan: { aktif: false } });
  });
});
