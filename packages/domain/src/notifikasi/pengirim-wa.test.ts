// Unit pengirim outbox WA (T-035): katalog template (TC-NJ-27), sanitasi (TC-NJ-26), urutan evaluasi
// (opt-in, jam tenang TC-NJ-14/15, batas harian TC-NJ-16), backoff, susun parameter, dan penanganan galat
// per kelas (repo palsu di memori). Tanpa DB.
import { describe, expect, it } from "vitest";
import {
  akhirJamTenang,
  dalamJamTenang,
  evaluasiKirimWa,
  evaluasiKirimWaAdmin,
  formatAngkaWa,
  formatJamWibWa,
  jedaUlangWaMs,
  kirimBatchWa,
  KONFIG_PENGIRIM_WA_BAWAAN,
  sanitasiNamaGrupWa,
  susunParameterWa,
  type KonteksWa,
  type PenerimaWa,
  type PeristiwaPengirimWa,
  type PesanOutboxWa,
  type RepoPengirimWa,
} from "./pengirim-wa.js";
import {
  definisiTemplateWa,
  definisiTemplateWaPengirim,
  KATALOG_TEMPLATE_WA,
  KATALOG_TEMPLATE_WA_ADMIN,
  type DefinisiTemplateWa,
} from "./templat.js";
import {
  WaGalat,
  type HasilKirimWa,
  type PesanTemplate,
  type WhatsAppGateway,
} from "./whatsapp.js";

const K = KONFIG_PENGIRIM_WA_BAWAAN;
/** Jam WIB → instan UTC pada 3 Mar 2031. */
const wib = (jam: number, menit = 0) => new Date(Date.UTC(2031, 2, 3, jam - 7, menit));
const def = (kode: string): DefinisiTemplateWa => {
  const d = definisiTemplateWa(kode);
  if (!d) throw new Error(kode);
  return d;
};
const penerima = (p: Partial<PenerimaWa> = {}): PenerimaWa => ({
  status: "AKTIF",
  optin: true,
  waTidakTersedia: false,
  pengingatAjak: true,
  terkirimTidakKritisHariIni: 0,
  ...p,
});

describe("katalog template (TC-NJ-27)", () => {
  // Kode WA T-010 §1.3–§1.5 yang wajib ada di katalog pengirim.
  const WAJIB = [
    "WA-05",
    "WA-05b",
    "WA-06",
    "WA-06b",
    "WA-06c",
    "WA-06d",
    "WA-08c",
    "WA-04",
    "WA-04b",
    "WA-04c",
    "WA-03a",
    "WA-03",
    "WA-03s",
    "WA-02",
    "WA-15",
    "WA-03b",
    "WA-07",
    "WA-07b",
    "WA-11",
    "WA-09",
    "WA-08",
    "WA-08b",
    "WA-16",
    // T-068 (O-09): host memindah jadwal sebelum tagihan terbit (menunggu Meta)
    "WA-16b",
    "WA-12",
    "WA-13",
    "WA-13c",
    "WA-14",
    // T-042 (J-11 COD, CD-04)
    "WA-20",
    "WA-21",
    // T-053a pesanan individu (T-010 §1.4 catatan `individu_*`; menunggu persetujuan Meta)
    "WA-02i",
    "WA-03i",
    "WA-03si",
    "WA-04i",
    // T-061 (K-47): bayar terlambat pesanan individu
    "WA-15i",
    // T-063: jadwal ulang antar COD (IND-04), slot batal berisi pesanan individu (IND-08)
    "WA-16i",
    "WA-16bi",
    "WA-16di",
  ];
  const semua: DefinisiTemplateWa[] = Object.values(KATALOG_TEMPLATE_WA);

  it("setiap kode WA §1.3–§1.5 punya entri unik, nama `_v1`, kategori UTILITY", () => {
    expect(semua.map((d) => d.kodeWa).sort()).toEqual([...WAJIB].sort());
    expect(new Set(semua.map((d) => d.nama)).size).toBe(semua.length);
    for (const d of semua) {
      expect(d.nama).toMatch(/^[a-z_]+_v1$/);
      expect(d.kategori).toBe("UTILITY");
    }
  });

  it("jumlah parameter = jumlah {{n}} berurutan; variabel tidak di awal/akhir & tidak berdampingan", () => {
    for (const d of semua) {
      const nomor = [...d.teks.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
      expect(nomor, d.kodeWa).toEqual(d.parameter.map((_, i) => i + 1));
      expect(d.teks.trimStart().startsWith("{{"), d.kodeWa).toBe(false);
      expect(d.teks.trimEnd().endsWith("}}"), d.kodeWa).toBe(false);
      expect(/\}\}\s*\{\{/.test(d.teks), d.kodeWa).toBe(false);
    }
  });

  it("kolom kritis sesuai T-010 (contoh: WA-05/07/09/11/14 tidak kritis; WA-03/04/06 kritis)", () => {
    expect(def("grup_kurang_akun").kritis).toBe(false);
    expect(def("grup_dikunci").kritis).toBe(false);
    expect(def("grup_ditahan").kritis).toBe(false);
    expect(def("pesanan_diterima").kritis).toBe(false);
    expect(def("tagihan_kedaluwarsa").kritis).toBe(true);
    expect(def("tagihan_terbit").kritis).toBe(true);
    expect(def("grup_pengingat_siap").kritis).toBe(true);
    expect(definisiTemplateWa("toString")).toBeNull();
  });
});

describe("sanitasi & format", () => {
  it("nama grup berisi link/nomor → Belanja Bareng (TC-NJ-26); dipotong 30; baris baru dibuang", () => {
    expect(sanitasiNamaGrupWa("Promo wa.me/62812345678")).toBe("Belanja Bareng");
    expect(sanitasiNamaGrupWa("Hub 0812 3456 789")).toBe("Belanja Bareng");
    expect(sanitasiNamaGrupWa("https://contoh")).toBe("Belanja Bareng");
    expect(sanitasiNamaGrupWa(null)).toBe("Belanja Bareng");
    expect(sanitasiNamaGrupWa("  RT 05\nMawar\t")).toBe("RT 05 Mawar");
    expect(sanitasiNamaGrupWa("a".repeat(40))).toHaveLength(30);
  });

  it("jam & angka", () => {
    expect(formatJamWibWa(wib(14, 5))).toBe("14.05");
    expect(formatAngkaWa(1250000)).toBe("1.250.000");
    expect(formatAngkaWa(999)).toBe("999");
  });
});

describe("evaluasi kirim (T-010 §2.2)", () => {
  const p = (basi: Date | null) => ({ kedaluwarsaPesan: basi });

  it("penerima tidak aktif / tanpa opt-in / pengingat ajak mati / nomor tidak WA / basi", () => {
    const sekarang = wib(10);
    const besok = wib(23);
    expect(evaluasiKirimWa(p(besok), def("grup_dikunci"), null, sekarang, K)).toEqual({
      jenis: "TIDAK_DIKIRIM",
      alasan: "PENERIMA_TIDAK_AKTIF",
    });
    expect(
      evaluasiKirimWa(p(besok), def("tagihan_terbit"), penerima({ optin: false }), sekarang, K),
    ).toMatchObject({ alasan: "TANPA_OPTIN" });
    expect(
      evaluasiKirimWa(
        p(besok),
        def("grup_kurang_total"),
        penerima({ pengingatAjak: false }),
        sekarang,
        K,
      ),
    ).toMatchObject({ alasan: "OPT_OUT" });
    // Toggle "ajak teman" tidak mematikan template kritis/transaksi.
    expect(
      evaluasiKirimWa(
        p(besok),
        def("tagihan_terbit"),
        penerima({ pengingatAjak: false }),
        sekarang,
        K,
      ),
    ).toEqual({ jenis: "KIRIM" });
    expect(
      evaluasiKirimWa(
        p(besok),
        def("tagihan_terbit"),
        penerima({ waTidakTersedia: true }),
        sekarang,
        K,
      ),
    ).toMatchObject({ alasan: "NOMOR_TIDAK_WA" });
    expect(
      evaluasiKirimWa(p(wib(9)), def("tagihan_terbit"), penerima(), sekarang, K),
    ).toMatchObject({
      alasan: "BASI",
    });
  });

  it("jam tenang: tidak kritis 22.00 → tunda ke 07.00; basi 06.30 → JAM_TENANG_BASI (TC-NJ-14)", () => {
    const malam = wib(22);
    const pagi = new Date(malam.getTime() + 9 * 3_600_000); // 07.00 WIB besok
    expect(evaluasiKirimWa(p(null), def("grup_dikunci"), penerima(), malam, K)).toEqual({
      jenis: "TUNDA",
      kirimSetelah: pagi,
    });
    const basi = new Date(malam.getTime() + 8.5 * 3_600_000); // 06.30 WIB
    expect(evaluasiKirimWa(p(basi), def("grup_kurang_akun"), penerima(), malam, K)).toMatchObject({
      alasan: "JAM_TENANG_BASI",
    });
  });

  it("kritis 06.55 WIB tetap terkirim (TC-NJ-15); batas harian hanya untuk tidak kritis (TC-NJ-16)", () => {
    expect(
      evaluasiKirimWa(p(null), def("grup_peringatan_keluar"), penerima(), wib(6, 55), K),
    ).toEqual({
      jenis: "KIRIM",
    });
    const penuh = penerima({ terkirimTidakKritisHariIni: 6 });
    expect(evaluasiKirimWa(p(null), def("grup_dikunci"), penuh, wib(10), K)).toMatchObject({
      alasan: "BATAS_HARIAN",
    });
    expect(evaluasiKirimWa(p(null), def("tagihan_terbit"), penuh, wib(10), K)).toEqual({
      jenis: "KIRIM",
    });
  });

  it("jam tenang lintas tengah malam", () => {
    expect(dalamJamTenang(wib(21), K)).toBe(true);
    expect(dalamJamTenang(wib(6, 59), K)).toBe(true);
    expect(dalamJamTenang(wib(7), K)).toBe(false);
    expect(akhirJamTenang(wib(3), 7)).toEqual(wib(7));
  });
});

describe("backoff SEMENTARA", () => {
  it("15 dtk × 2^(n−1), maks 10 menit, jitter ±20%", () => {
    expect(jedaUlangWaMs(1, 0.5)).toBe(15_000);
    expect(jedaUlangWaMs(3, 0.5)).toBe(60_000);
    expect(jedaUlangWaMs(20, 0.5)).toBe(600_000);
    expect(jedaUlangWaMs(1, 0)).toBe(12_000);
    expect(jedaUlangWaMs(1, 1)).toBe(18_000);
  });
});

const KONTEKS: KonteksWa = {
  namaGrup: null,
  kodeGrup: "ABC234",
  pesertaId: "11111111-1111-4111-8111-111111111111",
  kedaluwarsaTagihan: wib(11, 30),
  cutOffPada: wib(12),
  batasTerbit: wib(11),
  slotMulai: new Date(Date.UTC(2031, 2, 4, 2)),
  batasTahan: null,
  jadwalBaru: null,
  namaDropPoint: "Warung Bu Sari",
  namaProduk: null,
};

describe("susun parameter", () => {
  it("WA-04 / WA-08 / WA-09 / WA-13 dari konteks & payload", () => {
    expect(susunParameterWa(def("tagihan_terbit"), {}, KONTEKS)).toEqual({
      ok: true,
      parameterBody: ["Belanja Bareng", "11.30"],
      parameterTombolUrl: KONTEKS.pesertaId,
    });
    expect(
      susunParameterWa(
        def("grup_batal_dana"),
        { alasan: "TAGIHAN_TIDAK_TERBIT", nominalRp: 45000 },
        KONTEKS,
      ),
    ).toMatchObject({
      parameterBody: ["Belanja Bareng", "tagihan tidak terbit sampai batas waktu", "45.000"],
    });
    expect(susunParameterWa(def("grup_ditahan"), {}, KONTEKS)).toMatchObject({
      parameterBody: ["Belanja Bareng", "4 Mar pukul 09.00"],
    });
    expect(susunParameterWa(def("pesanan_siap_diambil"), {}, KONTEKS)).toMatchObject({
      parameterBody: ["Belanja Bareng", "Warung Bu Sari"],
    });
    expect(susunParameterWa(def("grup_kurang_akun"), { kurangAkun: 2 }, KONTEKS)).toMatchObject({
      parameterBody: ["Belanja Bareng", "2", "11.00"],
      parameterTombolUrl: "ABC234",
    });
  });

  it("alasan di luar daftar tetap / nominal kosong / tombol tanpa id → tidak dikirim", () => {
    expect(susunParameterWa(def("grup_batal"), { alasan: "teks bebas" }, KONTEKS)).toMatchObject({
      ok: false,
      parameter: "alasan",
    });
    expect(susunParameterWa(def("pembayaran_diterima"), { nominalRp: 0 }, KONTEKS)).toMatchObject({
      ok: false,
      parameter: "nominalRp",
    });
    expect(
      susunParameterWa(def("tagihan_dibayar_host"), {}, { ...KONTEKS, pesertaId: null }),
    ).toMatchObject({ ok: false, parameter: "tombol" });
  });

  it("T-053a individu: jadwal slot dari konteks, nominal milik penerima, tanpa grup & tanpa tombol", () => {
    const jadwal = {
      mulai: new Date(Date.UTC(2031, 2, 4, 2)), // 4 Mar 09.00 WIB
      selesai: new Date(Date.UTC(2031, 2, 4, 5)), // 12.00 WIB
    };
    const k: KonteksWa = { ...KONTEKS, kodeGrup: null, pesertaId: null, jadwalKirim: jadwal };
    expect(susunParameterWa(def("individu_cod_diterbitkan"), { nominalRp: 125000 }, k)).toEqual({
      ok: true,
      parameterBody: ["125.000", "4 Mar pukul 09.00–12.00"],
    });
    expect(susunParameterWa(def("individu_pembayaran_diterima"), { nominalRp: 30000 }, k)).toEqual({
      ok: true,
      parameterBody: ["30.000", "4 Mar pukul 09.00–12.00"],
    });
    expect(susunParameterWa(def("individu_tagihan_kedaluwarsa"), {}, k)).toEqual({
      ok: true,
      parameterBody: [],
    });
    expect(
      susunParameterWa(def("individu_tagihan_kedaluwarsa_poin"), { nominalRp: 5000 }, k),
    ).toEqual({ ok: true, parameterBody: ["5.000"] });
    // T-061 (K-47): WA-15i hanya nominal milik penerima.
    expect(
      susunParameterWa(def("individu_pembayaran_terlambat"), { nominalRp: 27000 }, KONTEKS),
    ).toEqual({ ok: true, parameterBody: ["27.000"] });
    // Tanpa jadwal (invoice grup / data hilang) atau nominal 0 → tidak dikirim (tanpa tebakan).
    expect(
      susunParameterWa(def("individu_cod_diterbitkan"), { nominalRp: 125000 }, KONTEKS),
    ).toMatchObject({ ok: false, parameter: "jadwalKirim" });
    expect(
      susunParameterWa(def("individu_tagihan_kedaluwarsa_poin"), { nominalRp: 0 }, k),
    ).toMatchObject({ ok: false, parameter: "poin" });
    for (const kode of [
      "individu_pembayaran_diterima",
      "individu_pembayaran_terlambat",
      "individu_tagihan_kedaluwarsa",
      "individu_tagihan_kedaluwarsa_poin",
      "individu_cod_diterbitkan",
    ]) {
      expect(def(kode).kritis, kode).toBe(true);
      expect(def(kode).tombol, kode).toBeNull();
      expect(def(kode).teks, kode).not.toMatch(/grup/i);
    }
  });

  it("T-042 WA-20/21: tanggal WIB & alasan KPI dari daftar tetap; tanpa tombol; kode asing ditolak", () => {
    expect(susunParameterWa(def("cod_aktif"), { tanggal: "2026-12-21" }, KONTEKS)).toEqual({
      ok: true,
      parameterBody: ["21 Des 2026"],
    });
    expect(
      susunParameterWa(def("cod_dicabut_kpi"), { alasanKpi: "PENOLAKAN_MELEBIHI" }, KONTEKS),
    ).toEqual({ ok: true, parameterBody: ["ada penolakan saat diantar"] });
    // Lebih dari satu syarat gagal → alasan pertama + "dan syarat lain" (T-010 daftar tetap WA-21).
    expect(
      susunParameterWa(
        def("cod_dicabut_kpi"),
        { alasanKpi: "PESANAN_SELESAI_KURANG", alasanLain: true },
        KONTEKS,
      ),
    ).toEqual({ ok: true, parameterBody: ["pesanan selesai kurang dari syarat dan syarat lain"] });
    expect(
      susunParameterWa(def("cod_dicabut_kpi"), { alasanKpi: "TINGKAT_SUKSES_KURANG" }, KONTEKS),
    ).toEqual({ ok: true, parameterBody: ["tingkat sukses di bawah syarat"] });
    expect(
      susunParameterWa(
        def("cod_dicabut_kpi"),
        { alasanKpi: "BATAL_SETELAH_KIRIM_MELEBIHI", alasanLain: "ya" },
        KONTEKS,
      ),
    ).toEqual({ ok: true, parameterBody: ["ada pembatalan setelah dikirim"] });
    expect(
      susunParameterWa(def("cod_dicabut_kpi"), { alasanKpi: "toString" }, KONTEKS),
    ).toMatchObject({ ok: false, parameter: "alasanKpiCod" });
    expect(susunParameterWa(def("cod_aktif"), { tanggal: "21/12/2026" }, KONTEKS)).toMatchObject({
      ok: false,
      parameter: "tanggalCod",
    });
    expect(def("cod_aktif").kritis).toBe(false);
    expect(def("cod_dicabut_kpi").kritis).toBe(false);
  });
});

// ---------------------------------------------------------------- orkestrasi dengan repo palsu

class RepoPalsu implements RepoPengirimWa {
  pesan: PesanOutboxWa[] = [];
  jedaAktif = { semua: false, template: new Set<string>() };
  readonly hasil = new Map<string, string>();
  readonly dilepas: string[] = [];
  readonly nomorUji = "+6281299990000";
  readonly nomorAdminUji = "+6281299990030";
  statusAdmin: string | null = "AKTIF";
  jeda() {
    return Promise.resolve(this.jedaAktif);
  }
  pasangJeda(cakupan: string) {
    if (cakupan === "SEMUA") this.jedaAktif.semua = true;
    else this.jedaAktif.template.add(cakupan.slice(9));
    return Promise.resolve();
  }
  klaim() {
    const p = this.pesan;
    this.pesan = [];
    return Promise.resolve(p);
  }
  lepas(id: string) {
    this.dilepas.push(id);
    return Promise.resolve();
  }
  penerima() {
    return Promise.resolve(penerima());
  }
  konteks() {
    return Promise.resolve(KONTEKS);
  }
  nomor() {
    return Promise.resolve(this.nomorUji);
  }
  penerimaAdmin() {
    return Promise.resolve(this.statusAdmin === null ? null : { status: this.statusAdmin });
  }
  nomorAdmin() {
    return Promise.resolve(this.nomorAdminUji);
  }
  tidakDikirim(p: PesanOutboxWa, _x: string, alasan: string) {
    this.hasil.set(p.id, `KEDALUWARSA:${alasan}`);
    return Promise.resolve();
  }
  tunda(p: PesanOutboxWa) {
    this.hasil.set(p.id, "TUNDA");
    return Promise.resolve();
  }
  readonly akunMulaiKirim: (string | null)[] = [];
  mulaiKirim(p: PesanOutboxWa) {
    this.akunMulaiKirim.push(p.akunId);
    return Promise.resolve("LANJUT" as const);
  }
  selesaiKirim(p: PesanOutboxWa) {
    this.hasil.set(p.id, "TERKIRIM");
    return Promise.resolve();
  }
  gagal(
    p: PesanOutboxWa,
    _x: string,
    o: { kode: string; ulangPada: Date | null; alasan?: string; tandaiNomorTidakWa?: boolean },
  ) {
    this.hasil.set(
      p.id,
      `${o.ulangPada ? "ULANG" : o.alasan ? "KEDALUWARSA" : "GAGAL"}:${o.kode}${o.tandaiNomorTidakWa ? ":TANDAI" : ""}`,
    );
    return Promise.resolve();
  }
}

const pesanUji = (id: string, template = "tagihan_terbit"): PesanOutboxWa => ({
  id,
  kunci: `wa:${template}:invoice:${id}`,
  akunId: "22222222-2222-4222-8222-222222222222",
  template,
  percobaan: 0,
  kedaluwarsaPesan: wib(23),
  parameter: {},
  ref: null,
});

class GatewayGalat implements WhatsAppGateway {
  readonly mode = "log" as const;
  readonly galat = new Map<string, Error>();
  readonly dikirim: PesanTemplate[] = [];
  kirimOtp(): Promise<HasilKirimWa> {
    return Promise.reject(new Error("tidak dipakai"));
  }
  kirimTemplate(p: PesanTemplate): Promise<HasilKirimWa> {
    const g = this.galat.get(p.kunciIdempotensi);
    if (g) return Promise.reject(g);
    this.dikirim.push(p);
    return Promise.resolve({ idPesanPenyedia: "log.1" });
  }
}

describe("kirimBatchWa: penanganan galat per kelas", () => {
  const jalan = async (repo: RepoPalsu, gw: GatewayGalat, catat: PeristiwaPengirimWa[] = []) =>
    kirimBatchWa({
      repo,
      gateway: gw,
      pemegang: "uji",
      jam: () => wib(10),
      tidur: () => Promise.resolve(),
      acak: () => 0.5,
      catat: (x) => catat.push(x),
    });

  it("5xx → ULANG; timeout → GAGAL tanpa ulang; 429 → ULANG; PENERIMA → tandai; sandbox → KEDALUWARSA", async () => {
    const repo = new RepoPalsu();
    const gw = new GatewayGalat();
    const ids = ["a", "b", "c", "d", "e", "f"];
    repo.pesan = ids.map((i) => pesanUji(i));
    gw.galat.set("wa:tagihan_terbit:invoice:a", new WaGalat("SEMENTARA", { statusHttp: 502 }));
    gw.galat.set(
      "wa:tagihan_terbit:invoice:b",
      new WaGalat("SEMENTARA", { kodePenyedia: "TIMEOUT" }),
    );
    gw.galat.set(
      "wa:tagihan_terbit:invoice:c",
      new WaGalat("BATAS", { statusHttp: 429, tundaDetik: 30 }),
    );
    gw.galat.set(
      "wa:tagihan_terbit:invoice:d",
      new WaGalat("PENERIMA", { statusHttp: 400, kodePenyedia: "131026" }),
    );
    gw.galat.set(
      "wa:tagihan_terbit:invoice:e",
      new WaGalat("PENERIMA", { kodePenyedia: "DIBLOKIR_SANDBOX" }),
    );
    gw.galat.set("wa:tagihan_terbit:invoice:f", new Error("bug adapter"));
    const h = await jalan(repo, gw);
    expect(repo.hasil.get("a")).toBe("ULANG:SEMENTARA");
    expect(repo.hasil.get("b")).toBe("GAGAL:HASIL_TIDAK_DIKETAHUI");
    expect(repo.hasil.get("c")).toBe("ULANG:BATAS");
    expect(repo.hasil.get("d")).toBe("GAGAL:PENERIMA:TANDAI");
    expect(repo.hasil.get("e")).toBe("KEDALUWARSA:DIBLOKIR_SANDBOX");
    expect(repo.hasil.get("f")).toBe("GAGAL:GALAT_INTERNAL");
    expect(h).toMatchObject({ diklaim: 6, terkirim: 0, diulang: 2 });
  });

  it("percobaan ke-8 SEMENTARA → GAGAL final", async () => {
    const repo = new RepoPalsu();
    const gw = new GatewayGalat();
    repo.pesan = [{ ...pesanUji("x"), percobaan: 7 }];
    gw.galat.set("wa:tagihan_terbit:invoice:x", new WaGalat("SEMENTARA", { statusHttp: 500 }));
    await jalan(repo, gw);
    expect(repo.hasil.get("x")).toBe("GAGAL:SEMENTARA_HABIS");
  });

  it("TEMPLATE → template dijeda (pesan template sama berikutnya ditunda, lainnya tetap jalan) + alert", async () => {
    const repo = new RepoPalsu();
    const gw = new GatewayGalat();
    repo.pesan = [pesanUji("t1"), pesanUji("t2"), pesanUji("lain", "tagihan_dibayar_host")];
    gw.galat.set("wa:tagihan_terbit:invoice:t1", new WaGalat("TEMPLATE", { statusHttp: 400 }));
    const catat: PeristiwaPengirimWa[] = [];
    await jalan(repo, gw, catat);
    expect(repo.hasil.get("t1")).toBe("GAGAL:TEMPLATE");
    expect(repo.hasil.get("t2")).toBe("TUNDA");
    expect(repo.hasil.get("lain")).toBe("TERKIRIM");
    expect(repo.jedaAktif.template.has("tagihan_terbit_v1")).toBe(true);
    expect(catat.find((c) => c.alert)?.alert).toBe("WA_TEMPLATE");
  });

  it("OTENTIKASI → semua kirim dijeda, sisa batch dilepas, putaran berikut tidak mengklaim (TC-NJ-09)", async () => {
    const repo = new RepoPalsu();
    const gw = new GatewayGalat();
    repo.pesan = [pesanUji("o1"), pesanUji("o2"), pesanUji("o3")];
    gw.galat.set(
      "wa:tagihan_terbit:invoice:o1",
      new WaGalat("OTENTIKASI", { statusHttp: 401, kodePenyedia: "190" }),
    );
    const catat: PeristiwaPengirimWa[] = [];
    const h = await jalan(repo, gw, catat);
    expect(h.dijeda).toBe(true);
    expect(repo.hasil.get("o1")).toBe("ULANG:OTENTIKASI");
    expect(repo.dilepas).toEqual(["o2", "o3"]);
    expect(catat.find((c) => c.alert)?.alert).toBe("WA_TOKEN");
    repo.pesan = [pesanUji("o4")];
    const h2 = await jalan(repo, gw);
    expect(h2).toMatchObject({ dijeda: true, diklaim: 0 });
  });

  it("template tak dikenal / parameter kurang → GAGAL tanpa panggilan; peristiwa tanpa nomor HP", async () => {
    const repo = new RepoPalsu();
    const gw = new GatewayGalat();
    repo.pesan = [pesanUji("u", "promo_rahasia"), pesanUji("v", "grup_batal"), pesanUji("w")];
    const catat: PeristiwaPengirimWa[] = [];
    await jalan(repo, gw, catat);
    expect(repo.hasil.get("u")).toBe("GAGAL:TEMPLATE_TIDAK_DIKENAL");
    expect(repo.hasil.get("v")).toBe("GAGAL:PARAMETER_TIDAK_LENGKAP");
    expect(repo.hasil.get("w")).toBe("TERKIRIM");
    expect(gw.dikirim).toHaveLength(1);
    expect(gw.dikirim[0]?.nomorE164).toBe(repo.nomorUji);
    const teks = JSON.stringify(catat);
    expect(teks).not.toContain("81299990000");
  });
});

// ---------------------------------------------------------------- T-041: template penerima admin (WA-30)

describe("WA-30 admin_laporan_harian (T-041)", () => {
  const ADMIN = "33333333-3333-4333-8333-333333333333";
  const pesanLaporan = (
    id: string,
    parameter: Record<string, unknown> = {
      tanggal: "2031-03-02",
      grupTutup: 4,
      pesanan: 0,
      butir: 2,
    },
    adminId: string | null = ADMIN,
  ): PesanOutboxWa => ({
    id,
    kunci: `wa:admin_laporan_harian:laporan:20310302:${adminId ?? "-"}`,
    akunId: null,
    adminId,
    template: "admin_laporan_harian",
    percobaan: 0,
    kedaluwarsaPesan: new Date(wib(6, 7).getTime() + 24 * 3_600_000),
    parameter,
    ref: { jenis: "laporan", id: "2031-03-02" },
  });
  const jalan = (repo: RepoPalsu, gw: GatewayGalat, jam = wib(10)) =>
    kirimBatchWa({
      repo,
      gateway: gw,
      pemegang: "uji",
      jam: () => jam,
      tidur: () => Promise.resolve(),
      acak: () => 0.5,
    });

  it("katalog admin: teks persis T-010 §1.6, 4 parameter berurutan, tidak kritis, tanpa tombol dinamis", () => {
    const d = KATALOG_TEMPLATE_WA_ADMIN.admin_laporan_harian;
    expect(d.kodeWa).toBe("WA-30");
    expect(d.nama).toBe("admin_laporan_harian_v1");
    expect(d.teks).toBe(
      "Laporan NEKAT tanggal {{1}} siap: {{2}} grup tutup, {{3}} pesanan, {{4}} butir perlu tindakan. Rincian di panel admin.",
    );
    const nomor = [...d.teks.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1]));
    expect(nomor).toEqual([1, 2, 3, 4]);
    expect(d.kritis).toBe(false);
    expect(d.tombol).toBeNull();
    // Tidak tercampur katalog pembeli; pengirim menemukan keduanya.
    expect(definisiTemplateWa("admin_laporan_harian")).toBeNull();
    expect(definisiTemplateWaPengirim("admin_laporan_harian")?.penerima).toBe("admin");
    expect(definisiTemplateWaPengirim("tagihan_terbit")?.kodeWa).toBe("WA-04");
  });

  it('susun: tanggal "2 Mar 2031", hitungan 0 sah, tanpa Rupiah; nominal di payload diabaikan', () => {
    const d = KATALOG_TEMPLATE_WA_ADMIN.admin_laporan_harian;
    const kosong = {} as KonteksWa;
    const h = susunParameterWa(
      d,
      { tanggal: "2031-03-02", grupTutup: 12, pesanan: 0, butir: 1250, totalRp: 999_000 },
      kosong,
    );
    expect(h).toEqual({
      ok: true,
      parameterBody: ["2 Mar 2031", "12", "0", "1.250"],
      parameterTombolUrl: undefined,
    });
    expect(JSON.stringify(h)).not.toContain("999");
    expect(
      susunParameterWa(d, { tanggal: "2031-02-30", grupTutup: 1, pesanan: 1, butir: 1 }, kosong),
    ).toMatchObject({ ok: false, parameter: "tanggalLaporan" });
    expect(
      susunParameterWa(d, { tanggal: "2031-03-02", grupTutup: -1, pesanan: 1, butir: 1 }, kosong),
    ).toMatchObject({ ok: false, parameter: "jumlahGrupTutup" });
    expect(
      susunParameterWa(d, { tanggal: "2031-03-02", grupTutup: 1, pesanan: 1.5, butir: 1 }, kosong),
    ).toMatchObject({ ok: false, parameter: "jumlahPesanan" });
  });

  it("evaluasi admin: AKTIF tanpa opt-in → KIRIM; NONAKTIF/tidak ada → TIDAK_DIKIRIM; jam tenang → TUNDA 07.00", () => {
    const d = KATALOG_TEMPLATE_WA_ADMIN.admin_laporan_harian;
    const basi = { kedaluwarsaPesan: new Date(wib(6, 7).getTime() + 24 * 3_600_000) };
    expect(evaluasiKirimWaAdmin(basi, d, { status: "AKTIF" }, wib(10), K)).toEqual({
      jenis: "KIRIM",
    });
    expect(evaluasiKirimWaAdmin(basi, d, { status: "NONAKTIF" }, wib(10), K)).toEqual({
      jenis: "TIDAK_DIKIRIM",
      alasan: "PENERIMA_TIDAK_AKTIF",
    });
    expect(evaluasiKirimWaAdmin(basi, d, null, wib(10), K)).toMatchObject({
      jenis: "TIDAK_DIKIRIM",
    });
    // 06.07 WIB (jadwal J-16, N-09) jatuh di jam tenang 21–07 → ditunda ke 07.00 WIB.
    expect(evaluasiKirimWaAdmin(basi, d, { status: "AKTIF" }, wib(6, 7), K)).toEqual({
      jenis: "TUNDA",
      kirimSetelah: wib(7),
    });
    expect(
      evaluasiKirimWaAdmin({ kedaluwarsaPesan: wib(6, 30) }, d, { status: "AKTIF" }, wib(6, 7), K),
    ).toEqual({ jenis: "TIDAK_DIKIRIM", alasan: "JAM_TENANG_BASI" });
    expect(
      evaluasiKirimWaAdmin({ kedaluwarsaPesan: wib(9) }, d, { status: "AKTIF" }, wib(9), K),
    ).toEqual({ jenis: "TIDAK_DIKIRIM", alasan: "BASI" });
  });

  it("kirimBatchWa: ke nomor ADMIN, parameter hitungan saja; admin nonaktif / adminId rusak → tidak dikirim", async () => {
    const repo = new RepoPalsu();
    const gw = new GatewayGalat();
    repo.pesan = [pesanLaporan("l1")];
    const h = await jalan(repo, gw);
    expect(h).toMatchObject({ diklaim: 1, terkirim: 1 });
    expect(repo.hasil.get("l1")).toBe("TERKIRIM");
    expect(gw.dikirim[0]).toMatchObject({
      nomorE164: repo.nomorAdminUji,
      namaTemplate: "admin_laporan_harian_v1",
      parameterBody: ["2 Mar 2031", "4", "0", "2"],
    });
    expect(gw.dikirim[0]?.parameterTombolUrl).toBeUndefined();

    repo.statusAdmin = "NONAKTIF";
    repo.pesan = [pesanLaporan("l2"), pesanLaporan("l3", undefined, "bukan-uuid")];
    await jalan(repo, gw);
    expect(repo.hasil.get("l2")).toBe("KEDALUWARSA:PENERIMA_TIDAK_AKTIF");
    expect(repo.hasil.get("l3")).toBe("KEDALUWARSA:PENERIMA_TIDAK_AKTIF");
    expect(gw.dikirim).toHaveLength(1);
  });

  it("akun_id di baris outbox diabaikan: mulaiKirim (pesan_wa) menerima akunId null", async () => {
    const repo = new RepoPalsu();
    const gw = new GatewayGalat();
    repo.pesan = [{ ...pesanLaporan("a1"), akunId: "22222222-2222-4222-8222-222222222222" }];
    await jalan(repo, gw);
    expect(repo.akunMulaiKirim).toEqual([null]);
    expect(gw.dikirim[0]?.nomorE164).toBe(repo.nomorAdminUji);
  });

  it("kirimBatchWa: 06.07 WIB → TUNDA; galat SEMENTARA → ULANG (jalur galat sama dengan pembeli)", async () => {
    const repo = new RepoPalsu();
    const gw = new GatewayGalat();
    repo.pesan = [pesanLaporan("p1")];
    await jalan(repo, gw, wib(6, 7));
    expect(repo.hasil.get("p1")).toBe("TUNDA");
    repo.pesan = [pesanLaporan("p2")];
    gw.galat.set(pesanLaporan("p2").kunci, new WaGalat("SEMENTARA", { statusHttp: 503 }));
    const h = await jalan(repo, gw);
    expect(repo.hasil.get("p2")).toBe("ULANG:SEMENTARA");
    expect(h.diulang).toBe(1);
  });
});
