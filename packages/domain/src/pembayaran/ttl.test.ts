// Unit J-01 TTL tagihan (T-033a): konfigurasi gagal tertutup, keputusan awal, orkestrasi GET → konfirmasi →
// tutup → transaksi, alert. Repo & gateway palsu di memori. Angka = data uji, bukan angka bisnis.
import { describe, expect, it } from "vitest";
import type { HasilCek } from "./konfirmasi.js";
import {
  GalatGateway,
  type HasilCekStatus,
  type KodeGalatGateway,
  type StatusGateway,
} from "./port.js";
import {
  alertCutoffTertahan,
  bacaKonfigurasiTtl,
  jamWibAlert,
  jendelaSejak,
  kunciJobTtl,
  kunciWaKedaluwarsa,
  LayananTtl,
  mulaiAlertTertahan,
  putuskanPraTtl,
  type GrupTertahan,
  type HasilKedaluwarsakan,
  type MasukanKedaluwarsakan,
  type PembayaranTtl,
  type PermintaanAlert,
  type RepoTtl,
  type RingkasanTtl,
} from "./ttl.js";

const INV = "11111111-1111-4111-8111-111111111111";
const GRUP = "22222222-2222-4222-8222-222222222222";
const P1 = "33333333-3333-4333-8333-333333333333";
const AKUN = "44444444-4444-4444-8444-444444444444";
const KEDALUWARSA = new Date("2031-01-01T00:00:00Z");
const SEKARANG = new Date("2031-01-01T00:10:00Z");
const KONF = { ttlMenit: 60, tenggangDetik: 30 };

const bayar = (o: Partial<PembayaranTtl> = {}): PembayaranTtl => ({
  id: P1,
  metode: "QRIS",
  kanal: null,
  jumlahRp: 900,
  status: "MENUNGGU",
  xenditRef: "pr-uji",
  ...o,
});

const ringkasan = (o: Partial<RingkasanTtl> = {}): RingkasanTtl => ({
  invoiceId: INV,
  grupId: GRUP,
  cod: false,
  status: "DITERBITKAN",
  kedaluwarsaPada: KEDALUWARSA,
  pembayaran: [bayar()],
  ...o,
});

describe("konfigurasi & keputusan awal", () => {
  it("konfigurasi kosong / rusak → null (gagal tertutup); tenggang 0 sah", () => {
    expect(bacaKonfigurasiTtl({ ttlMenit: 60, tenggangDetik: 30 })).toEqual(KONF);
    expect(bacaKonfigurasiTtl({ ttlMenit: 60, tenggangDetik: 0 })).toEqual({
      ttlMenit: 60,
      tenggangDetik: 0,
    });
    for (const nilai of [
      { ttlMenit: null, tenggangDetik: 30 },
      { ttlMenit: undefined, tenggangDetik: 30 },
      { ttlMenit: 60, tenggangDetik: null },
      { ttlMenit: "60", tenggangDetik: 30 },
      { ttlMenit: 60, tenggangDetik: "30" },
      { ttlMenit: 0, tenggangDetik: 30 },
      { ttlMenit: 60.5, tenggangDetik: 30 },
      { ttlMenit: 60, tenggangDetik: -1 },
      { ttlMenit: 60, tenggangDetik: 3_601 },
      { ttlMenit: 1_441, tenggangDetik: 30 },
    ]) {
      expect(bacaKonfigurasiTtl(nilai)).toBeNull();
    }
  });

  it("putuskanPraTtl: bukan DITERBITKAN, sebelum batas, nominal beda, periksa", () => {
    expect(putuskanPraTtl(null, SEKARANG, KONF)).toEqual({
      jenis: "DILEWATI",
      status: "TIDAK_ADA",
    });
    expect(putuskanPraTtl(ringkasan({ status: "LUNAS" }), SEKARANG, KONF)).toEqual({
      jenis: "DILEWATI",
      status: "LUNAS",
    });
    // T-051 §7 langkah 1: invoice COD tidak pernah disentuh job TTL, walau sudah lewat batas.
    expect(putuskanPraTtl(ringkasan({ cod: true, grupId: null }), new Date(9e15), KONF)).toEqual({
      jenis: "DILEWATI",
      status: "COD",
    });
    const tepat = new Date(KEDALUWARSA.getTime() + 29_999);
    expect(putuskanPraTtl(ringkasan(), tepat, KONF).jenis).toBe("BELUM_WAKTUNYA");
    expect(putuskanPraTtl(ringkasan(), new Date(KEDALUWARSA.getTime() + 30_000), KONF).jenis).toBe(
      "PERIKSA",
    );
    expect(
      putuskanPraTtl(
        ringkasan({ pembayaran: [bayar(), bayar({ id: "x", status: "NOMINAL_TIDAK_COCOK" })] }),
        SEKARANG,
        KONF,
      ),
    ).toEqual({ jenis: "TINJAUAN_NOMINAL" });
    const p = putuskanPraTtl(
      ringkasan({ pembayaran: [bayar(), bayar({ id: "k", status: "KEDALUWARSA" })] }),
      SEKARANG,
      KONF,
    );
    expect(p).toEqual({ jenis: "PERIKSA", menunggu: [bayar()] });
  });

  it("kunci & jendela", () => {
    expect(kunciJobTtl(INV.toUpperCase())).toBe(`ttl:${INV}`);
    expect(() => kunciJobTtl("bukan-uuid")).toThrow();
    expect(kunciWaKedaluwarsa(INV, AKUN)).toBe(`wa:tagihan_kedaluwarsa:invoice:${INV}:${AKUN}`);
    expect(jamWibAlert(new Date("2031-01-01T17:30:00Z"))).toBe("2031-01-02T00+07");
    const mulai = mulaiAlertTertahan(KEDALUWARSA, 30, 5);
    expect(mulai.toISOString()).toBe("2031-01-01T00:05:30.000Z");
    expect(jendelaSejak(mulai, new Date(mulai.getTime() - 1), 60)).toBeNull();
    expect(jendelaSejak(mulai, mulai, 60)).toBe("w0");
    expect(jendelaSejak(mulai, new Date(mulai.getTime() + 59 * 60_000), 60)).toBe("w0");
    expect(jendelaSejak(mulai, new Date(mulai.getTime() + 60 * 60_000), 60)).toBe("w1");
  });
});

// ---- Orkestrasi dengan palsu ----

class RepoPalsu implements RepoTtl {
  konf: { ttlMenit: unknown; tenggangDetik: unknown } = { ttlMenit: 60, tenggangDetik: 30 };
  r: RingkasanTtl | null = ringkasan();
  lease = true;
  akhir: string[] = [];
  masukan: MasukanKedaluwarsakan[] = [];
  hasilTx: HasilKedaluwarsakan[] = [];
  tertahan: GrupTertahan[] = [];

  konfigurasi() {
    return Promise.resolve(this.konf);
  }
  sapuJatuhTempo() {
    return Promise.resolve([{ invoiceId: INV, kedaluwarsaPada: KEDALUWARSA }]);
  }
  ringkasan() {
    return Promise.resolve(this.r);
  }
  pemegang: string[] = [];
  ambilLease(_k: string, pemegang: string) {
    this.pemegang.push(pemegang);
    return Promise.resolve(this.lease ? { cursor: null } : null);
  }
  akhiriLease(_k: string, pemegang: string, _s: Date, hasil: "SELESAI" | "LEPAS") {
    this.pemegang.push(pemegang);
    this.akhir.push(hasil);
    return Promise.resolve();
  }
  kedaluwarsakan(m: MasukanKedaluwarsakan): Promise<HasilKedaluwarsakan> {
    this.masukan.push(m);
    return Promise.resolve(
      this.hasilTx.shift() ?? {
        jenis: "KEDALUWARSA",
        grupId: GRUP,
        saldoBalikRp: 0,
        saldoBalikDitahan: false,
        pesertaDikeluarkan: 1,
        grup: { jenis: "MENUNGGU_CUTOFF" },
      },
    );
  }
  grupTertahan() {
    return Promise.resolve(this.tertahan);
  }
}

const STATUS_DASAR: StatusGateway = {
  ditemukan: true,
  statusNormal: "MENUNGGU",
  jumlahRp: 900,
  mataUang: "IDR",
  externalId: P1,
  metode: "QRIS",
  kanal: null,
  paidAt: null,
  xenditRef: "pr-uji",
  instruksi: null,
};

class GatewayPalsu {
  status: HasilCekStatus = STATUS_DASAR;
  gagalGet: KodeGalatGateway | null = null;
  gagalTutup: KodeGalatGateway | null = null;
  ditutup: string[] = [];
  cekStatus(): Promise<HasilCekStatus> {
    if (this.gagalGet) return Promise.reject(new GalatGateway(this.gagalGet, "uji"));
    return Promise.resolve(this.status);
  }
  kedaluwarsakan(r: { pembayaranId: string; xenditRef: string }): Promise<void> {
    if (this.gagalTutup) return Promise.reject(new GalatGateway(this.gagalTutup, "uji"));
    this.ditutup.push(`${r.pembayaranId}|${r.xenditRef}`);
    return Promise.resolve();
  }
}

function siapkan(jam = SEKARANG) {
  const repo = new RepoPalsu();
  const gw = new GatewayPalsu();
  const dicek: string[] = [];
  const alert: PermintaanAlert[] = [];
  let hasilCek: HasilCek = { hasil: "DIPROSES", aksi: "LUNAS" };
  const layanan = new LayananTtl({
    repo,
    gateway: gw,
    konfirmasi: {
      cek: (id) => {
        dicek.push(id);
        return Promise.resolve(hasilCek);
      },
    },
    alert: (a) => {
      alert.push(a);
      return Promise.resolve(true);
    },
    pemegang: "uji",
    jam: () => jam,
  });
  return {
    repo,
    gw,
    dicek,
    alert,
    layanan,
    setCek: (h: HasilCek) => {
      hasilCek = h;
    },
  };
}

describe("LayananTtl.proses", () => {
  it("menunggu di gateway → tutup QR/VA → transaksi dengan pembayaran yang sudah diperiksa → lease SELESAI", async () => {
    const s = siapkan();
    const h = await s.layanan.proses(INV);
    expect(h.hasil).toBe("KEDALUWARSA");
    expect(s.gw.ditutup).toEqual([`${P1}|pr-uji`]);
    expect(s.repo.masukan).toEqual([
      { invoiceId: INV, sekarang: SEKARANG, tenggangDetik: 30, diperiksa: [P1], gagalDitutup: [] },
    ]);
    expect(s.repo.akhir).toEqual(["SELESAI"]);
  });

  it("konfigurasi kosong → tidak ada GET/transaksi + alert TTL_KONFIGURASI", async () => {
    const s = siapkan();
    s.repo.konf = { ttlMenit: null, tenggangDetik: 30 };
    expect(await s.layanan.proses(INV)).toEqual({ hasil: "KONFIGURASI_KOSONG" });
    expect(await s.layanan.sapu(() => Promise.reject(new Error("tidak boleh")))).toBe(0);
    expect(s.repo.masukan).toEqual([]);
    expect(s.alert.map((a) => a.kode)).toEqual(["TTL_KONFIGURASI", "TTL_KONFIGURASI"]);
  });

  it("lease tidak didapat → tanpa efek", async () => {
    const s = siapkan();
    s.repo.lease = false;
    expect(await s.layanan.proses(INV)).toEqual({ hasil: "LEASE_TIDAK_DIDAPAT" });
    expect(s.repo.masukan).toEqual([]);
    expect(s.repo.akhir).toEqual([]);
  });

  it("GET gagal → galat dilempar, lease dilepas, tanpa transaksi; alert hanya bila sudah lama", async () => {
    const baru = siapkan(new Date(KEDALUWARSA.getTime() + 60_000));
    baru.gw.gagalGet = "TIMEOUT";
    await expect(baru.layanan.proses(INV)).rejects.toThrow(GalatGateway);
    expect(baru.repo.masukan).toEqual([]);
    expect(baru.repo.akhir).toEqual(["LEPAS"]);
    expect(baru.alert).toEqual([]);

    const lama = siapkan(new Date(KEDALUWARSA.getTime() + 30_000 + 5 * 60_000));
    lama.gw.gagalGet = "GATEWAY_5XX";
    await expect(lama.layanan.proses(INV)).rejects.toThrow(GalatGateway);
    expect(lama.alert).toMatchObject([
      { kode: "TTL_XENDIT", refJenis: "invoice", ref: INV, data: { kodeGalat: "GATEWAY_5XX" } },
    ]);
  });

  it("GET final (PAID) → jalur konfirmasi T-030 lalu baca ulang; invoice LUNAS → LUNAS_LEWAT_GET", async () => {
    const s = siapkan();
    s.gw.status = { ...STATUS_DASAR, statusNormal: "PAID", paidAt: KEDALUWARSA };
    const asli = s.repo.ringkasan.bind(s.repo);
    let n = 0;
    s.repo.ringkasan = () => {
      n++;
      if (n > 1) s.repo.r = ringkasan({ status: "LUNAS" });
      return asli();
    };
    expect(await s.layanan.proses(INV)).toEqual({ hasil: "LUNAS_LEWAT_GET", status: "LUNAS" });
    expect(s.dicek).toEqual([P1]);
    expect(s.gw.ditutup).toEqual([]);
    expect(s.repo.masukan).toEqual([]);
    expect(s.repo.akhir).toEqual(["SELESAI"]);
  });

  it('GET "tidak ada" PASTI → aman dikedaluwarsakan tanpa tutup, tetap outbox tutup berbasis reference_id', async () => {
    const s = siapkan();
    s.gw.status = { ditemukan: false, pasti: true };
    expect((await s.layanan.proses(INV)).hasil).toBe("KEDALUWARSA");
    expect(s.gw.ditutup).toEqual([]);
    expect(s.repo.masukan[0]?.diperiksa).toEqual([P1]);
    expect(s.repo.masukan[0]?.gagalDitutup).toEqual([{ pembayaranId: P1, xenditRef: null }]);
  });

  it('GET "tidak ada" TIDAK pasti (404 / pencarian tak tersedia) → galat sementara, tanpa transaksi, alert bila lama (R1 P6a)', async () => {
    const baru = siapkan(new Date(KEDALUWARSA.getTime() + 60_000));
    baru.gw.status = { ditemukan: false, pasti: false };
    await expect(baru.layanan.proses(INV)).rejects.toThrow(GalatGateway);
    expect(baru.repo.masukan).toEqual([]);
    expect(baru.repo.akhir).toEqual(["LEPAS"]);
    expect(baru.alert).toEqual([]);
    const lama = siapkan(new Date(KEDALUWARSA.getTime() + 30_000 + 5 * 60_000));
    lama.gw.status = { ditemukan: false, pasti: false };
    await expect(lama.layanan.proses(INV)).rejects.toThrow(GalatGateway);
    expect(lama.repo.masukan).toEqual([]);
    expect(lama.alert).toMatchObject([{ kode: "TTL_XENDIT", ref: INV }]);
  });

  it("anggaran waktu gateway habis → berhenti sebelum panggilan berikutnya (PERLU_ULANG), tanpa transaksi", async () => {
    const repo = new RepoPalsu();
    const gw = new GatewayPalsu();
    let ms = 0;
    const layanan = new LayananTtl({
      repo,
      gateway: {
        cekStatus: () => {
          ms += 70_000;
          return gw.cekStatus();
        },
        kedaluwarsakan: (r) => gw.kedaluwarsakan(r),
      },
      konfirmasi: { cek: () => Promise.resolve({ hasil: "TIDAK_ADA" }) },
      alert: () => Promise.resolve(true),
      pemegang: "uji",
      jam: () => SEKARANG,
      jamMs: () => ms,
      anggaranMs: 60_000,
    });
    expect(await layanan.proses(INV)).toEqual({ hasil: "PERLU_ULANG" });
    expect(gw.ditutup).toEqual([]);
    expect(repo.masukan).toEqual([]);
    expect(repo.akhir).toEqual(["LEPAS"]);
  });

  it("log level alert hanya bila pencatat menyatakan baru: 10 sapuan konfigurasi kosong → 1 alert", async () => {
    const repo = new RepoPalsu();
    repo.konf = { ttlMenit: null, tenggangDetik: 30 };
    const sudah = new Set<string>();
    const log: { alert: boolean | undefined }[] = [];
    const layanan = new LayananTtl({
      repo,
      gateway: new GatewayPalsu(),
      konfirmasi: { cek: () => Promise.resolve({ hasil: "TIDAK_ADA" }) },
      alert: (a) => {
        const k = `${a.kode}|${a.ref}|${a.jendela}`;
        const baru = !sudah.has(k);
        sudah.add(k);
        return Promise.resolve(baru);
      },
      pemegang: "uji",
      jam: () => SEKARANG,
      catat: (p) => log.push({ alert: p.alert }),
    });
    for (let i = 0; i < 10; i++) await layanan.sapu(() => Promise.resolve());
    expect(log).toHaveLength(10);
    expect(log.filter((p) => p.alert === true)).toHaveLength(1);
  });

  it("tutup gagal sementara → lanjut + outbox; TIDAK_AKTIF → baca ulang (tanpa transaksi bila tetap begitu)", async () => {
    const s = siapkan();
    s.gw.gagalTutup = "GATEWAY_5XX";
    expect((await s.layanan.proses(INV)).hasil).toBe("KEDALUWARSA");
    expect(s.repo.masukan[0]?.gagalDitutup).toEqual([{ pembayaranId: P1, xenditRef: "pr-uji" }]);

    const t = siapkan();
    t.gw.gagalTutup = "TIDAK_AKTIF";
    expect(await t.layanan.proses(INV)).toEqual({ hasil: "PERLU_ULANG" });
    expect(t.repo.masukan).toEqual([]);
    expect(t.repo.akhir).toEqual(["LEPAS"]);
  });

  it("xendit_ref NULL di DB → tutup memakai ref hasil GET", async () => {
    const s = siapkan();
    s.repo.r = ringkasan({ pembayaran: [bayar({ xenditRef: null })] });
    s.gw.status = { ...STATUS_DASAR, xenditRef: "pr-dari-get" };
    await s.layanan.proses(INV);
    expect(s.gw.ditutup).toEqual([`${P1}|pr-dari-get`]);
  });

  it("transaksi PERLU_ULANG berulang → berhenti setelah batas putaran, lease dilepas", async () => {
    const s = siapkan();
    s.repo.hasilTx = [{ jenis: "PERLU_ULANG" }, { jenis: "PERLU_ULANG" }, { jenis: "PERLU_ULANG" }];
    expect(await s.layanan.proses(INV)).toEqual({ hasil: "PERLU_ULANG" });
    expect(s.repo.masukan).toHaveLength(3);
    expect(s.repo.akhir).toEqual(["LEPAS"]);
  });

  it("nominal tidak cocok / belum waktunya / bukan DITERBITKAN", async () => {
    const a = siapkan();
    a.repo.r = ringkasan({ pembayaran: [bayar({ status: "NOMINAL_TIDAK_COCOK" })] });
    expect(await a.layanan.proses(INV)).toEqual({ hasil: "TINJAUAN_NOMINAL" });
    expect(a.repo.akhir).toEqual(["LEPAS"]);
    const b = siapkan(KEDALUWARSA);
    expect(await b.layanan.proses(INV)).toEqual({ hasil: "BELUM_WAKTUNYA" });
    const c = siapkan();
    c.repo.r = ringkasan({ status: "KEDALUWARSA" });
    expect(await c.layanan.proses(INV)).toEqual({ hasil: "DILEWATI", status: "KEDALUWARSA" });
    expect(c.repo.akhir).toEqual(["SELESAI"]);
  });

  it("R2: tagihan menjadi LUNAS oleh jalur lain (bukan konfirmasi J-01) → label DILEWATI, bukan LUNAS_LEWAT_GET", async () => {
    const s = siapkan();
    s.repo.hasilTx = [{ jenis: "PERLU_ULANG" }];
    const asli = s.repo.ringkasan.bind(s.repo);
    let n = 0;
    s.repo.ringkasan = () => {
      n++;
      if (n > 1) s.repo.r = ringkasan({ status: "LUNAS" });
      return asli();
    };
    expect(await s.layanan.proses(INV)).toEqual({ hasil: "DILEWATI", status: "LUNAS" });
    expect(s.dicek).toEqual([]);
  });

  it("R2: jumlah_rp di luar batas aman → tanpa GET/transaksi, alert TTL_DATA_TIDAK_KONSISTEN sekali per tagihan", async () => {
    const s = siapkan();
    s.repo.r = ringkasan({ pembayaran: [bayar({ jumlahRp: Number.NaN })] });
    expect(await s.layanan.proses(INV)).toEqual({ hasil: "DATA_TIDAK_KONSISTEN" });
    expect(s.gw.ditutup).toEqual([]);
    expect(s.repo.masukan).toEqual([]);
    expect(s.repo.akhir).toEqual(["LEPAS"]);
    expect(s.alert).toMatchObject([
      { kode: "TTL_DATA_TIDAK_KONSISTEN", refJenis: "invoice", ref: INV, jendela: "sekali" },
    ]);
  });

  it("R2: akhiriLease gagal tidak menutupi hasil; dicatat TTL_LEASE_GAGAL", async () => {
    const s = siapkan();
    const log: string[] = [];
    const layanan = new LayananTtl({
      repo: Object.assign(s.repo, {
        akhiriLease: () => Promise.reject(new Error("putus")),
      }),
      gateway: s.gw,
      konfirmasi: { cek: () => Promise.resolve({ hasil: "TIDAK_ADA" }) },
      alert: () => Promise.resolve(true),
      pemegang: "uji",
      jam: () => SEKARANG,
      catat: (p) => log.push(p.kode),
    });
    expect((await layanan.proses(INV)).hasil).toBe("KEDALUWARSA");
    expect(log).toContain("TTL_LEASE_GAGAL");
  });

  it("R3: status gateway LAINNYA (AUTHORIZED/PENDING) → galat, tanpa tutup/transaksi, alert bila lama", async () => {
    const s = siapkan();
    s.gw.status = { ...STATUS_DASAR, statusNormal: "LAINNYA" };
    await expect(s.layanan.proses(INV)).rejects.toThrow(GalatGateway);
    expect(s.gw.ditutup).toEqual([]);
    expect(s.repo.masukan).toEqual([]);
    expect(s.repo.akhir).toEqual(["LEPAS"]);
    expect(s.alert).toMatchObject([{ kode: "TTL_XENDIT", ref: INV }]);
  });

  it("R3: MENUNGGU tetapi external_id gateway tidak cocok → galat, tanpa tutup/transaksi", async () => {
    const s = siapkan();
    s.gw.status = { ...STATUS_DASAR, externalId: "99999999-9999-4999-8999-999999999999" };
    await expect(s.layanan.proses(INV)).rejects.toThrow(GalatGateway);
    expect(s.gw.ditutup).toEqual([]);
    expect(s.repo.masukan).toEqual([]);
  });

  it("R3: tutup terus TIDAK_AKTIF padahal GET menunggu → PERLU_ULANG + alert TTL_XENDIT (bukan loop senyap)", async () => {
    const s = siapkan();
    s.gw.gagalTutup = "TIDAK_AKTIF";
    expect(await s.layanan.proses(INV)).toEqual({ hasil: "PERLU_ULANG" });
    expect(s.alert).toMatchObject([
      { kode: "TTL_XENDIT", ref: INV, data: { kodeGalat: "TIDAK_AKTIF_BERULANG" } },
    ]);
  });

  it("R3: lock_timeout habis (KUNCI_SIBUK) → PERLU_ULANG tanpa mengulang transaksi", async () => {
    const s = siapkan();
    s.repo.hasilTx = [{ jenis: "KUNCI_SIBUK" }];
    expect(await s.layanan.proses(INV)).toEqual({ hasil: "PERLU_ULANG" });
    expect(s.repo.masukan).toHaveLength(1);
    expect(s.repo.akhir).toEqual(["LEPAS"]);
  });

  it("R3: evaluasi grup gagal di savepoint → alert TTL_EVALUASI_GRUP_GAGAL (agregat)", async () => {
    const s = siapkan();
    s.repo.hasilTx = [
      {
        jenis: "KEDALUWARSA",
        grupId: GRUP,
        saldoBalikRp: 0,
        saldoBalikDitahan: false,
        pesertaDikeluarkan: 1,
        grup: { jenis: "GAGAL", kelas: "GalatSaldo" },
      },
    ];
    expect((await s.layanan.proses(INV)).hasil).toBe("KEDALUWARSA");
    expect(s.alert).toMatchObject([
      {
        kode: "TTL_EVALUASI_GRUP_GAGAL",
        refJenis: "grup",
        ref: GRUP,
        data: { kelas: "GalatSaldo" },
      },
    ]);
    expect(s.alert[0]?.jendelaAgregat).toBeDefined();
  });

  it("R3: pemegang lease = pemegang proses + id job pg-boss", async () => {
    const s = siapkan();
    await s.layanan.proses(INV, "job-42");
    expect(s.repo.pemegang).toEqual(["uji:job-42", "uji:job-42"]);
    const t = siapkan();
    await t.layanan.proses(INV);
    expect(t.repo.pemegang).toEqual(["uji", "uji"]);
  });

  it("R3: anggaran waktu ikut menahan konfirmasi.cek (tanpa cek bila habis)", async () => {
    const repo = new RepoPalsu();
    const gw = new GatewayPalsu();
    gw.status = { ...STATUS_DASAR, statusNormal: "PAID", paidAt: KEDALUWARSA };
    let ms = 0;
    let dicek = 0;
    const layanan = new LayananTtl({
      repo,
      gateway: {
        cekStatus: () => {
          ms += 70_000;
          return gw.cekStatus();
        },
        kedaluwarsakan: (r) => gw.kedaluwarsakan(r),
      },
      konfirmasi: {
        cek: () => {
          dicek++;
          return Promise.resolve({ hasil: "TIDAK_ADA" });
        },
      },
      alert: () => Promise.resolve(true),
      pemegang: "uji",
      jam: () => SEKARANG,
      jamMs: () => ms,
      anggaranMs: 60_000,
    });
    expect(await layanan.proses(INV)).toEqual({ hasil: "PERLU_ULANG" });
    expect(dicek).toBe(0);
  });

  it("R3: GET dan TTL_DATA_TIDAK_KONSISTEN & TTL_XENDIT memakai mode agregat (jendelaAgregat)", async () => {
    const s = siapkan(new Date(KEDALUWARSA.getTime() + 30_000 + 5 * 60_000));
    s.gw.gagalGet = "TIMEOUT";
    await expect(s.layanan.proses(INV)).rejects.toThrow(GalatGateway);
    expect(s.alert[0]?.jendelaAgregat).toBe(s.alert[0]?.jendela);
  });

  it("sapu mengirim tagihan jatuh tempo", async () => {
    const s = siapkan();
    const kirim: string[] = [];
    expect(
      await s.layanan.sapu((i) => {
        kirim.push(i);
        return Promise.resolve();
      }),
    ).toBe(1);
    expect(kirim).toEqual([INV]);
  });
});

describe("alertCutoffTertahan", () => {
  it("alert hanya untuk grup yang sudah lewat batas; jendela dihitung dari cut-off + tenggang + batas", async () => {
    const repo = new RepoPalsu();
    const cutOff = new Date("2031-01-01T00:00:00Z");
    repo.tertahan = [
      {
        grupId: GRUP,
        status: "TAGIHAN_TERBIT",
        alasan: "MENUNGGU_TAGIHAN",
        alasanTahan: null,
        cutOffPada: cutOff,
      },
    ];
    const alert: PermintaanAlert[] = [];
    const jalan = (jam: Date) =>
      alertCutoffTertahan({
        repo,
        alert: (a) => {
          const baru = !alert.some((x) => x.ref === a.ref && x.jendela === a.jendela);
          if (baru) alert.push(a);
          return Promise.resolve(baru);
        },
        opsi: { batasMenit: 5, jendelaMenit: 60 },
        jam: () => jam,
      });
    expect(await jalan(new Date("2031-01-01T00:05:29Z"))).toEqual({ diperiksa: 1, dikirim: 0 });
    expect(await jalan(new Date("2031-01-01T00:05:30Z"))).toEqual({ diperiksa: 1, dikirim: 1 });
    expect(await jalan(new Date("2031-01-01T00:50:00Z"))).toEqual({ diperiksa: 1, dikirim: 0 });
    expect(await jalan(new Date("2031-01-01T01:05:30Z"))).toEqual({ diperiksa: 1, dikirim: 1 });
    expect(alert.map((a) => a.jendela)).toEqual(["w0", "w1"]);
    expect(alert[0]).toMatchObject({
      kode: "CUTOFF_TERTAHAN",
      refJenis: "grup",
      data: { status: "TAGIHAN_TERBIT", alasan: "MENUNGGU_TAGIHAN", alasanTahan: null },
    });
  });

  it("konfigurasi tenggang kosong → dianggap 0 (alert lebih awal, arah aman)", async () => {
    const repo = new RepoPalsu();
    repo.konf = { ttlMenit: null, tenggangDetik: null };
    repo.tertahan = [
      {
        grupId: GRUP,
        status: "DITAHAN",
        alasan: "DITAHAN",
        alasanTahan: "HARGA_TIDAK_TERSEDIA",
        cutOffPada: new Date("2031-01-01T00:00:00Z"),
      },
    ];
    const alert: PermintaanAlert[] = [];
    const r = await alertCutoffTertahan({
      repo,
      alert: (a) => {
        alert.push(a);
        return Promise.resolve(true);
      },
      opsi: { batasMenit: 5, jendelaMenit: 60 },
      jam: () => new Date("2031-01-01T00:05:00Z"),
    });
    expect(r).toEqual({ diperiksa: 1, dikirim: 1 });
    // T-059: alasan tahan ikut di data alert.
    expect(alert[0]?.data).toEqual({
      status: "DITAHAN",
      alasan: "DITAHAN",
      alasanTahan: "HARGA_TIDAK_TERSEDIA",
    });
  });
});
