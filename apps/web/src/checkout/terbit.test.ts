// Alur terbit/persetujuan ulang checkout (T-033c putaran 1). Data FIKTIF.
import { describe, expect, it } from "vitest";
import { bayarSemuaContoh, pratinjauContoh } from "./contoh.test-util";
import { aksiAnggota, statusTerbit } from "./logika";
import {
  dataHostSegar,
  keadaanKartuBerubah,
  konfirmasiBerlaku,
  modelCta,
  NiatTerbit,
  PILIHAN_HOST_AWAL,
  reduksiPilihanHost,
  siapkanTerbit,
  tanganiGalatAksi,
} from "./terbit";

/** Sumber acak berurutan: tiap panggilan menghasilkan byte berbeda → kunci berbeda. */
function acakBerurut() {
  let n = 0;
  return (k: number) => new Uint8Array(k).fill(++n);
}

const galat = (status: number, kode: string, rincian: Record<string, unknown> | null = null) => ({
  status,
  kode,
  pesan: `pesan ${kode}`,
  cobaLagiDetik: null,
  rincian,
});

describe("NiatTerbit + siapkanTerbit + tanganiGalatAksi (kunci idempotensi)", () => {
  it("kunci SAMA dipakai ulang setelah galat jaringan dan 409, lalu BARU setelah sukses", () => {
    const niat = new NiatTerbit(acakBerurut());
    const a = siapkanTerbit(niat, "HOST", false, 63_333);
    expect(a.jenis).toBe("KIRIM");
    const k1 = a.jenis === "KIRIM" ? a.body.kunciIdempotensi : "";

    // Jaringan putus: pesan coba lagi, kunci tetap.
    const jar = tanganiGalatAksi(galat(0, "JARINGAN"), "TERBIT", 63_333, 1_000);
    expect(jar).toMatchObject({ jenis: "PESAN", pesan: { aksi: "COBA_LAGI" } });
    const b = siapkanTerbit(niat, "HOST", false, 63_333);
    expect(b.jenis === "KIRIM" && b.body.kunciIdempotensi).toBe(k1);

    // 409 total berubah: kartu persetujuan ulang; setuju dengan total baru memakai kunci yang sama.
    const ub = tanganiGalatAksi(
      galat(409, "CHECKOUT_BERUBAH", { totalTerbaruRp: 64_444 }),
      "TERBIT",
      63_333,
      2_000,
    );
    expect(ub).toEqual({
      jenis: "BERUBAH",
      segarkan: true,
      berubah: { aksi: "TERBIT", dilihatRp: 63_333, terbaruRp: 64_444, padaMs: 2_000 },
    });
    const c = siapkanTerbit(niat, "HOST", false, 64_444);
    expect(c).toEqual({
      jenis: "KIRIM",
      dilihatRp: 64_444,
      body: {
        caraBayar: "HOST",
        pakaiSaldo: false,
        kunciIdempotensi: k1,
        totalDisetujuiRp: 64_444,
      },
    });

    // Sukses → niat selesai → kunci baru untuk niat berikutnya.
    niat.selesai();
    const d = siapkanTerbit(niat, "SENDIRI", false, null);
    expect(d.jenis === "KIRIM" && d.body.kunciIdempotensi).not.toBe(k1);
    expect(d.jenis === "KIRIM" && d.body.kunciIdempotensi).toMatch(/^web:[0-9a-f]{24}$/);
  });

  it("total wajib tapi kosong → galat muat ulang, tanpa POST", () => {
    const h = siapkanTerbit(new NiatTerbit(acakBerurut()), "HOST", false, null);
    expect(h).toMatchObject({ jenis: "GALAT", pesan: { aksi: "MUAT_ULANG" } });
  });

  it("galat lain: TAGIHAN_SUDAH_TERBIT menyegarkan; 409 tanpa total dilihat → pesan", () => {
    expect(tanganiGalatAksi(galat(409, "TAGIHAN_SUDAH_TERBIT"), "TERBIT", 1, 0)).toMatchObject({
      jenis: "PESAN",
      segarkan: true,
    });
    expect(tanganiGalatAksi(galat(409, "CHECKOUT_BERUBAH"), "TERBIT", null, 0)).toMatchObject({
      jenis: "PESAN",
      segarkan: false,
    });
  });
});

describe("reduksiPilihanHost: konfirmasi direset saat pilihan berubah", () => {
  const konf = reduksiPilihanHost(PILIHAN_HOST_AWAL, {
    jenis: "MINTA_KONFIRMASI",
    totalRp: 63_333,
  });

  it("ganti cara bayar → konfirmasi batal + waktu ganti mode dicatat", () => {
    expect(konf.konfirmasi).toEqual({ totalRp: 63_333 });
    const s = reduksiPilihanHost(konf, { jenis: "CARA_BAYAR", nilai: "HOST", padaMs: 7 });
    expect(s).toMatchObject({ caraBayar: "HOST", konfirmasi: null, modeDigantiPada: 7 });
    // Memilih cara yang sama tidak mengubah apa pun.
    expect(reduksiPilihanHost(konf, { jenis: "CARA_BAYAR", nilai: "SENDIRI", padaMs: 9 })).toBe(
      konf,
    );
  });

  it("ubah saldo → konfirmasi batal; selesai → ikuti server lagi", () => {
    const s = reduksiPilihanHost(konf, { jenis: "SALDO", nilai: true });
    expect(s).toMatchObject({ pakaiSaldo: true, konfirmasi: null });
    expect(reduksiPilihanHost(s, { jenis: "SELESAI" })).toMatchObject({
      pakaiSaldo: null,
      konfirmasi: null,
    });
    expect(reduksiPilihanHost(konf, { jenis: "BATAL_KONFIRMASI" }).konfirmasi).toBeNull();
  });

  it("dataHostSegar: data ?mode=HOST lebih tua dari ganti mode tidak dipakai", () => {
    expect(dataHostSegar("lama", 5, 7)).toBeUndefined();
    expect(dataHostSegar("baru", 8, 7)).toBe("baru");
    expect(dataHostSegar<string>(undefined, 8, 7)).toBeUndefined();
  });
});

describe("keadaanKartuBerubah", () => {
  const b = { aksi: "SIAP" as const, dilihatRp: 21_111, terbaruRp: 23_333, padaMs: 100 };

  it("memuat → MEMUAT; data lebih tua dari 409 → terbaruRp; data baru → total pratinjau", () => {
    expect(keadaanKartuBerubah(b, { memuat: true, totalSekarang: 1, dataPada: 200 }).jenis).toBe(
      "MEMUAT",
    );
    expect(keadaanKartuBerubah(b, { memuat: false, totalSekarang: 21_111, dataPada: 50 })).toEqual({
      jenis: "SIAP",
      totalRp: 23_333,
    });
    expect(keadaanKartuBerubah(b, { memuat: false, totalSekarang: 24_444, dataPada: 200 })).toEqual(
      { jenis: "SIAP", totalRp: 24_444 },
    );
  });

  it("setelah dimuat total tetap null (masalah / HOST tanpa bayarSemua) → TUTUP", () => {
    expect(keadaanKartuBerubah(b, { memuat: false, totalSekarang: null, dataPada: 200 })).toEqual({
      jenis: "TUTUP",
    });
    // 409 tanpa totalTerbaruRp dan data belum segar: tunggu (tidak menutup sebelum data baru tiba).
    expect(
      keadaanKartuBerubah(
        { ...b, terbaruRp: null },
        { memuat: false, totalSekarang: 1, dataPada: 50 },
      ),
    ).toEqual({ jenis: "MEMUAT" });
  });
});

describe("modelCta (konfirmasi terbit di dalam bilah CTA)", () => {
  const p = pratinjauContoh();
  const host = {
    ...p,
    grup: { ...p.grup, peranSaya: "HOST" as const },
    siap: { saya: false, pakaiSaldo: false, belumSiap: 0, totalDisetujuiRp: null },
  };
  const pHost = { ...host, bayarSemua: bayarSemuaContoh() };

  it("host: tombol → konfirmasi berisi total yang dibayar", () => {
    const st = statusTerbit(host, pHost, "HOST", false);
    const dasar = { host: true, st, aksi: aksiAnggota(host), online: true };
    expect(modelCta({ ...dasar, konfirmasi: null })).toMatchObject({
      jenis: "TOMBOL",
      label: "Terbitkan tagihan · Rp63.333",
      aktif: true,
      aksi: "MINTA_KONFIRMASI",
    });
    expect(modelCta({ ...dasar, konfirmasi: { totalRp: 63_333 } })).toEqual({
      jenis: "KONFIRMASI",
      judul: "Terbitkan tagihan sekarang?",
      labelYa: "Ya, terbitkan · Rp63.333",
      totalRp: 63_333,
    });
  });

  it("host tidak boleh terbit: konfirmasi tidak tampil, alasan terbaca; offline → alasan offline", () => {
    const st = statusTerbit(pratinjauContoh({ grup: host.grup }), undefined, "SENDIRI", false);
    const m = modelCta({
      host: true,
      st,
      aksi: aksiAnggota(host),
      konfirmasi: { totalRp: null },
      online: true,
    });
    expect(m).toMatchObject({
      jenis: "TOMBOL",
      aktif: false,
      alasan: "Menunggu 1 anggota menekan Siap.",
    });
    const off = modelCta({
      host: true,
      st: statusTerbit(host, undefined, "SENDIRI", false),
      aksi: aksiAnggota(host),
      konfirmasi: null,
      online: false,
    });
    expect(off).toMatchObject({
      aktif: false,
      alasan: "Sedang offline. Aksi checkout butuh sinyal.",
    });
  });

  it("anggota: Siap dengan total server; tanpa aksi Siap → tanpa bilah", () => {
    const st = statusTerbit(p, undefined, "SENDIRI", false);
    expect(
      modelCta({ host: false, st, aksi: aksiAnggota(p), konfirmasi: null, online: true }),
    ).toMatchObject({ jenis: "TOMBOL", label: "Siap · Rp21.111", aksi: "SIAP", totalRp: 21_111 });
    const siap = pratinjauContoh({
      siap: { saya: true, pakaiSaldo: false, belumSiap: 0, totalDisetujuiRp: 21_111 },
    });
    expect(
      modelCta({ host: false, st, aksi: aksiAnggota(siap), konfirmasi: null, online: true }),
    ).toBeNull();
  });

  it("konfirmasi terikat total: total berubah karena polling → bukan KONFIRMASI lagi (putaran 2)", () => {
    const st = statusTerbit(host, pHost, "HOST", false);
    const k = { totalRp: 63_333 };
    expect(konfirmasiBerlaku(k, st)).toBe(true);
    // Polling: total gabungan naik → konfirmasi lama tidak berlaku, bilah kembali ke tombol baru.
    const pHostBaru = { ...pHost, bayarSemua: { ...bayarSemuaContoh(), totalRp: 64_444 } };
    const stBaru = statusTerbit(host, pHostBaru, "HOST", false);
    expect(konfirmasiBerlaku(k, stBaru)).toBe(false);
    const dasar = { host: true, aksi: aksiAnggota(host), online: true };
    expect(modelCta({ ...dasar, st: stBaru, konfirmasi: k })).toMatchObject({
      jenis: "TOMBOL",
      label: "Terbitkan tagihan · Rp64.444",
      totalRp: 64_444,
    });
    // Menekan Terbitkan lagi menyimpan total BARU.
    const s = reduksiPilihanHost(PILIHAN_HOST_AWAL, { jenis: "MINTA_KONFIRMASI", totalRp: 64_444 });
    expect(konfirmasiBerlaku(s.konfirmasi, stBaru)).toBe(true);
    expect(konfirmasiBerlaku(null, stBaru)).toBe(false);
  });

  it("konfirmasi batal bila status jadi tidak boleh (anggota batal Siap lewat polling)", () => {
    const k = { totalRp: 63_333 };
    const belum = { ...host, siap: { ...host.siap, belumSiap: 1 } };
    const st = statusTerbit(belum, pHost, "HOST", false);
    expect(st.boleh).toBe(false);
    expect(konfirmasiBerlaku(k, st)).toBe(false);
    expect(
      modelCta({ host: true, st, aksi: aksiAnggota(belum), konfirmasi: k, online: true }),
    ).toMatchObject({ jenis: "TOMBOL", aktif: false, alasan: "Menunggu 1 anggota menekan Siap." });
  });

  it("SENDIRI tanpa saldo: tombol & konfirmasi tanpa nominal (CK-14); pakai saldo → dengan nominal", () => {
    const st = statusTerbit(host, undefined, "SENDIRI", false);
    expect(st).toEqual({ boleh: true, totalRp: null });
    const dasar = { host: true, st, aksi: aksiAnggota(host), online: true };
    expect(modelCta({ ...dasar, konfirmasi: null })).toMatchObject({
      label: "Terbitkan tagihan",
      totalRp: null,
    });
    expect(modelCta({ ...dasar, konfirmasi: { totalRp: null } })).toMatchObject({
      jenis: "KONFIRMASI",
      labelYa: "Ya, terbitkan",
    });
    const stSaldo = statusTerbit(host, undefined, "SENDIRI", true);
    expect(modelCta({ ...dasar, st: stSaldo, konfirmasi: null })).toMatchObject({
      label: "Terbitkan tagihan · Rp21.111",
      totalRp: 21_111,
    });
  });

  it("tempat ambil belum disimpan → Siap / terbit ditahan dengan alasan terbaca", () => {
    const stAnggota = statusTerbit(p, undefined, "SENDIRI", false);
    expect(
      modelCta({
        host: false,
        st: stAnggota,
        aksi: aksiAnggota(p),
        konfirmasi: null,
        online: true,
        tujuanBelumDisimpan: true,
      }),
    ).toMatchObject({ aktif: false, alasan: "Simpan tempat ambil dulu sebelum lanjut." });
    const st = statusTerbit(host, pHost, "HOST", false);
    expect(
      modelCta({
        host: true,
        st,
        aksi: aksiAnggota(host),
        konfirmasi: { totalRp: 63_333 },
        online: true,
        tujuanBelumDisimpan: true,
      }),
    ).toMatchObject({ jenis: "TOMBOL", aktif: false });
  });
});
