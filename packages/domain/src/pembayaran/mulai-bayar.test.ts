// Unit tes aturan & use case mulaiBayar dengan repo memori + gateway tiruan (tanpa DB/HTTP).
import { keRupiah } from "@nekat/shared";
import { describe, expect, it } from "vitest";
import { cekBolehBayar, GalatBayar, kunciBayar, keteranganTagihan } from "./aturan.js";
import { instruksiTerpercaya, LayananBayar, statusCocok } from "./mulai-bayar.js";
import {
  GalatGateway,
  type HasilCekStatus,
  type PaymentGateway,
  type PembayaranTersimpan,
  type RepoPembayaran,
  type TagihanUntukBayar,
} from "./port.js";

const SEKARANG = new Date("2026-11-27T09:30:00Z");
const tagihan = (o: Partial<TagihanUntukBayar> = {}): TagihanUntukBayar => ({
  id: "inv-1",
  nomor: "INV-1",
  status: "DITERBITKAN",
  totalRp: keRupiah(100),
  saldoDipakaiRp: keRupiah(0),
  sisaBayarRp: keRupiah(100),
  kedaluwarsaPada: new Date("2026-11-27T10:00:00Z"),
  gabungan: false,
  jenis: "GRUP",
  ...o,
});

function kodeGalat(f: () => unknown): string {
  try {
    f();
  } catch (e) {
    if (e instanceof GalatBayar) return e.kode;
    throw e;
  }
  return "TIDAK_GAGAL";
}

describe("cekBolehBayar", () => {
  const cek = (t: TagihanUntukBayar, m: string, k: string | null, s = SEKARANG) =>
    kodeGalat(() => {
      cekBolehBayar(t, m, k, s, ["BNI"]);
    });
  it("status, kedaluwarsa, sisa bayar", () => {
    expect(cek(tagihan(), "QRIS", null)).toBe("TIDAK_GAGAL");
    expect(cek(tagihan({ status: "LUNAS" }), "QRIS", null)).toBe("SUDAH_LUNAS");
    expect(cek(tagihan({ status: "KEDALUWARSA" }), "QRIS", null)).toBe("TAGIHAN_TIDAK_AKTIF");
    expect(cek(tagihan({ status: "DIGANTI" }), "QRIS", null)).toBe("TAGIHAN_TIDAK_AKTIF");
    expect(cek(tagihan(), "QRIS", null, new Date("2026-11-27T10:00:00Z"))).toBe(
      "TAGIHAN_KEDALUWARSA",
    );
    expect(cek(tagihan({ sisaBayarRp: keRupiah(0) }), "QRIS", null)).toBe("SUDAH_LUNAS");
  });
  it("K-36: grup hanya QRIS/VA; VA wajib bank terdaftar; QRIS tanpa bank", () => {
    expect(cek(tagihan(), "EWALLET", null)).toBe("METODE_TIDAK_DIIZINKAN");
    expect(cek(tagihan(), "VA", null)).toBe("KANAL_TIDAK_VALID");
    expect(cek(tagihan(), "VA", "BCA")).toBe("KANAL_TIDAK_VALID");
    expect(cek(tagihan(), "VA", "BNI")).toBe("TIDAK_GAGAL");
    expect(cek(tagihan(), "QRIS", "BNI")).toBe("KANAL_TIDAK_VALID");
  });
  it("kunci idempotensi & keterangan tanpa PII", () => {
    expect(kunciBayar("inv-1", 2)).toBe("bayar:inv-1:2");
    expect(() => kunciBayar("inv-1", 0)).toThrow();
    expect(keteranganTagihan("INV-9")).toBe("Tagihan NEKAT INV-9");
  });
});

/** Repo memori sederhana: satu invoice, aturan sama dengan repo DB (tanpa kunci nyata). */
function repoMemori(t = tagihan()) {
  const baris: PembayaranTersimpan[] = [];
  const repo: RepoPembayaran = {
    siapkan(i) {
      cekBolehBayar(t, i.metode, i.kanal, i.sekarang, i.kanalVaDiizinkan);
      const hidup = baris.find((b) => b.status === "MENUNGGU");
      if (hidup) {
        return Promise.resolve(
          hidup.metode === i.metode && hidup.kanal === i.kanal
            ? { jenis: "ADA" as const, tagihan: t, pembayaran: hidup }
            : { jenis: "GANTI" as const, tagihan: t, lama: hidup },
        );
      }
      const p: PembayaranTersimpan = {
        id: `p-${String(baris.length + 1)}`,
        invoiceId: t.id,
        metode: i.metode,
        kanal: i.kanal,
        jumlahRp: t.sisaBayarRp,
        status: "MENUNGGU",
        xenditRef: null,
        instruksi: null,
        kedaluwarsaPada: t.kedaluwarsaPada,
        kunciIdempotensi: kunciBayar(t.id, baris.length + 1),
        alasanGagal: null,
      };
      baris.push(p);
      return Promise.resolve({ jenis: "BARU" as const, tagihan: t, pembayaran: p });
    },
    simpanHasilBuat(id, h) {
      const i = baris.findIndex((b) => b.id === id && b.status === "MENUNGGU");
      const lama = baris[i];
      if (!lama) return Promise.resolve(null);
      const baru = { ...lama, xenditRef: h.xenditRef, instruksi: h.instruksi };
      baris[i] = baru;
      return Promise.resolve(baru);
    },
    tandaiGagal(id, alasan) {
      const i = baris.findIndex((b) => b.id === id && b.status === "MENUNGGU");
      const lama = baris[i];
      if (lama) baris[i] = { ...lama, status: "GAGAL", alasanGagal: alasan };
      return Promise.resolve(lama !== undefined);
    },
    tutupUntukGanti(id) {
      const i = baris.findIndex((b) => b.id === id && b.status === "MENUNGGU");
      const lama = baris[i];
      if (lama) baris[i] = { ...lama, status: "KEDALUWARSA" };
      return Promise.resolve(lama !== undefined);
    },
    baca() {
      return Promise.resolve({ tagihan: t, pembayaran: baris.at(-1) ?? null });
    },
  };
  return { repo, baris };
}

function gatewayTiruan(
  o: { buat?: () => Promise<void>; cek?: () => Promise<HasilCekStatus> } = {},
) {
  const hitung = { buat: 0, cek: 0, batal: 0 };
  const dibatalkan: string[] = [];
  const gw: PaymentGateway = {
    nama: "palsu",
    mode: "test",
    kanalVa: ["BNI"],
    async buatPembayaran(p) {
      hitung.buat++;
      await (o.buat?.() ?? Promise.resolve());
      return {
        xenditRef: `ref-${p.pembayaranId}`,
        instruksi:
          p.metode === "VA"
            ? { jenis: "VA", bank: "LAIN", nomorVa: "88081234", namaPenerima: "Nama Dari Gateway" }
            : { jenis: "QRIS", qrString: "QR" },
        kedaluwarsaPada: p.kedaluwarsaPada,
      };
    },
    async cekStatus() {
      hitung.cek++;
      return o.cek ? o.cek() : { ditemukan: false, pasti: true };
    },
    batalkan(r) {
      hitung.batal++;
      dibatalkan.push(r.xenditRef);
      return Promise.resolve();
    },
    kedaluwarsakan() {
      return Promise.resolve();
    },
  };
  return { gw, hitung, dibatalkan };
}

const input = { invoiceId: "inv-1", akunId: "akun-1", metode: "QRIS" as const, kanal: null };

describe("LayananBayar", () => {
  it("gateway belum dikonfigurasi → GATEWAY_TIDAK_AKTIF (fail closed)", async () => {
    const l = new LayananBayar({ repo: repoMemori().repo, gateway: null, namaMerchant: "PT Uji" });
    await expect(l.mulaiBayar(input)).rejects.toMatchObject({ kode: "GATEWAY_TIDAK_AKTIF" });
  });

  it("single-flight: POST bersamaan di satu proses → satu panggilan buat", async () => {
    const { repo, baris } = repoMemori();
    let lepas: () => void = () => undefined;
    const tahan = new Promise<void>((s) => {
      lepas = s;
    });
    const { gw, hitung } = gatewayTiruan({ buat: () => tahan });
    const l = new LayananBayar({ repo, gateway: gw, namaMerchant: "PT Uji", jam: () => SEKARANG });
    const a = l.mulaiBayar(input);
    await Promise.resolve();
    const b = l.mulaiBayar(input);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    lepas();
    const [ha, hb] = await Promise.all([a, b]);
    expect(hitung.buat).toBe(1);
    expect(ha.pembayaran.instruksi).toEqual(hb.pembayaran.instruksi);
    expect(baris).toHaveLength(1);
  });

  it("upaya lama EXPIRED di gateway padahal invoice hidup → ditutup, upaya baru n+1", async () => {
    const { repo, baris } = repoMemori();
    let pertama = true;
    const { gw } = gatewayTiruan({
      buat: () => {
        if (pertama) {
          pertama = false;
          return Promise.reject(new GalatGateway("TIMEOUT", "uji"));
        }
        return Promise.resolve();
      },
      cek: () =>
        Promise.resolve({
          ditemukan: true,
          statusNormal: "EXPIRED",
          jumlahRp: 100,
          mataUang: "IDR",
          externalId: "p-1",
          metode: "QRIS",
          kanal: null,
          paidAt: null,
          xenditRef: "ref-x",
          instruksi: null,
        }),
    });
    const l = new LayananBayar({ repo, gateway: gw, namaMerchant: "PT Uji", jam: () => SEKARANG });
    expect((await l.mulaiBayar(input)).hasil).toBe("MENYIAPKAN");
    const h = await l.mulaiBayar(input);
    expect(h.hasil).toBe("OK");
    expect(baris.map((b) => [b.status, b.kunciIdempotensi])).toEqual([
      ["KEDALUWARSA", "bayar:inv-1:1"],
      ["MENUNGGU", "bayar:inv-1:2"],
    ]);
  });

  it("DITOLAK (validasi lain) → GAGAL DITOLAK_GATEWAY; galat non-gateway diteruskan", async () => {
    const { repo, baris } = repoMemori();
    const { gw } = gatewayTiruan({
      buat: () => Promise.reject(new GalatGateway("DITOLAK", "uji")),
    });
    const l = new LayananBayar({ repo, gateway: gw, namaMerchant: "PT Uji", jam: () => SEKARANG });
    const h = await l.mulaiBayar(input);
    expect(h.hasil).toBe("METODE_GAGAL");
    expect(baris[0]).toMatchObject({ status: "GAGAL", alasanGagal: "DITOLAK_GATEWAY" });

    const r2 = repoMemori();
    const { gw: gw2 } = gatewayTiruan({ buat: () => Promise.reject(new Error("bug")) });
    const l2 = new LayananBayar({
      repo: r2.repo,
      gateway: gw2,
      namaMerchant: "PT Uji",
      jam: () => SEKARANG,
    });
    await expect(l2.mulaiBayar(input)).rejects.toThrow("bug");
  });

  it("log peristiwa yang gagal tidak menggagalkan alur", async () => {
    const { gw } = gatewayTiruan();
    const l = new LayananBayar({
      repo: repoMemori().repo,
      gateway: gw,
      namaMerchant: "PT Uji",
      jam: () => SEKARANG,
      catat: () => {
        throw new Error("log mati");
      },
    });
    expect((await l.mulaiBayar(input)).hasil).toBe("OK");
  });

  it("ganti metode menunggu pembuatan upaya lama yang masih berjalan, lalu membatalkan dengan ref-nya (item 5)", async () => {
    const { repo, baris } = repoMemori();
    let lepas: () => void = () => undefined;
    const tahan = new Promise<void>((s) => {
      lepas = s;
    });
    let pertama = true;
    const { gw, dibatalkan } = gatewayTiruan({
      buat: () => {
        if (pertama) {
          pertama = false;
          return tahan;
        }
        return Promise.resolve();
      },
    });
    const l = new LayananBayar({ repo, gateway: gw, namaMerchant: "PT Uji", jam: () => SEKARANG });
    const a = l.mulaiBayar(input);
    for (let i = 0; i < 5; i++) await Promise.resolve();
    const b = l.mulaiBayar({ ...input, metode: "VA", kanal: "BNI" });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    lepas();
    const [ha, hb] = await Promise.all([a, b]);
    expect(ha.hasil).toBe("OK");
    expect(hb.hasil).toBe("OK");
    expect(dibatalkan).toEqual(["ref-p-1"]);
    expect(baris.map((x) => x.status)).toEqual(["KEDALUWARSA", "MENUNGGU"]);
    // Instruksi VA dibangun dari kanal baris + nama merchant, bukan dari gateway.
    expect(hb.pembayaran.instruksi).toEqual({
      jenis: "VA",
      bank: "BNI",
      nomorVa: "88081234",
      namaPenerima: "PT Uji",
    });
  });

  it("baris ditutup jalur lain saat buat berjalan → tagihan gateway yatim dibatalkan (item 5)", async () => {
    const { repo } = repoMemori();
    const { gw, dibatalkan } = gatewayTiruan({
      buat: async () => {
        await repo.tutupUntukGanti("p-1");
      },
    });
    const peristiwa: string[] = [];
    const l = new LayananBayar({
      repo,
      gateway: gw,
      namaMerchant: "PT Uji",
      jam: () => SEKARANG,
      catat: (p) => peristiwa.push(p.jenis),
    });
    const h = await l.mulaiBayar(input);
    expect(h.hasil).toBe("MENYIAPKAN");
    expect(dibatalkan).toEqual(["ref-p-1"]);
    expect(peristiwa).toContain("TAGIHAN_YATIM_DIBATALKAN");
  });

  it("T-030 X-05: gateway sudah PAID → SEDANG_DIPERIKSA + jadwalkan cek durable (gagal jadwal tidak menggagalkan)", async () => {
    const { repo } = repoMemori();
    let pertama = true;
    const { gw } = gatewayTiruan({
      buat: () => {
        if (pertama) {
          pertama = false;
          return Promise.reject(new GalatGateway("TIMEOUT", "uji"));
        }
        return Promise.resolve();
      },
      cek: () =>
        Promise.resolve({
          ditemukan: true,
          statusNormal: "PAID",
          jumlahRp: 100,
          mataUang: "IDR",
          externalId: "p-1",
          metode: "QRIS",
          kanal: null,
          paidAt: SEKARANG,
          xenditRef: "ref-x",
          instruksi: null,
        }),
    });
    const cek: string[] = [];
    const l = new LayananBayar({
      repo,
      gateway: gw,
      namaMerchant: "PT Uji",
      jam: () => SEKARANG,
      jadwalkanCek: (id) => {
        cek.push(id);
        return Promise.reject(new Error("db mati"));
      },
    });
    await l.mulaiBayar(input);
    expect((await l.mulaiBayar(input)).hasil).toBe("SEDANG_DIPERIKSA");
    expect(cek).toEqual(["p-1"]);
  });

  it("T-030 X-05: batal best-effort gagal → dicatat untuk rekonsiliasi", async () => {
    const { repo } = repoMemori();
    const { gw } = gatewayTiruan({
      buat: async () => {
        await repo.tutupUntukGanti("p-1");
      },
    });
    gw.batalkan = () => Promise.reject(new GalatGateway("TIMEOUT", "uji"));
    const dicatat: string[] = [];
    const l = new LayananBayar({
      repo,
      gateway: gw,
      namaMerchant: "PT Uji",
      jam: () => SEKARANG,
      catatPembatalanGagal: (id, ref) => {
        dicatat.push(`${id}/${ref}`);
        return Promise.resolve();
      },
    });
    expect((await l.mulaiBayar(input)).hasil).toBe("MENYIAPKAN");
    expect(dicatat).toEqual(["p-1/ref-p-1"]);
  });

  it("upaya lama FAILED di gateway → GAGAL (GAGAL_GATEWAY), bukan KEDALUWARSA (item 8)", async () => {
    const { repo, baris } = repoMemori();
    let pertama = true;
    const { gw } = gatewayTiruan({
      buat: () => {
        if (pertama) {
          pertama = false;
          return Promise.reject(new GalatGateway("TIMEOUT", "uji"));
        }
        return Promise.resolve();
      },
      cek: () =>
        Promise.resolve({
          ditemukan: true,
          statusNormal: "FAILED",
          jumlahRp: 100,
          mataUang: "IDR",
          externalId: "p-1",
          metode: "QRIS",
          kanal: null,
          paidAt: null,
          xenditRef: "ref-x",
          instruksi: null,
        }),
    });
    const l = new LayananBayar({ repo, gateway: gw, namaMerchant: "PT Uji", jam: () => SEKARANG });
    await l.mulaiBayar(input);
    expect((await l.mulaiBayar(input)).hasil).toBe("OK");
    expect(baris[0]).toMatchObject({ status: "GAGAL", alasanGagal: "GAGAL_GATEWAY" });
  });
});

describe("W5: statusCocok & instruksiTerpercaya", () => {
  const p: PembayaranTersimpan = {
    id: "p-1",
    invoiceId: "inv-1",
    metode: "VA",
    kanal: "BNI",
    jumlahRp: keRupiah(100),
    status: "MENUNGGU",
    xenditRef: null,
    instruksi: null,
    kedaluwarsaPada: new Date("2026-11-27T10:00:00Z"),
    kunciIdempotensi: "bayar:inv-1:1",
    alasanGagal: null,
  };
  const s = {
    ditemukan: true as const,
    statusNormal: "MENUNGGU" as const,
    jumlahRp: 100,
    mataUang: "IDR",
    externalId: "p-1",
    metode: "VA" as const,
    kanal: "BNI",
    paidAt: null,
    xenditRef: "ref",
    instruksi: null,
  };
  it("semua bidang harus cocok", () => {
    expect(statusCocok(p, s)).toBe(true);
    expect(statusCocok(p, { ...s, jumlahRp: 1 })).toBe(false);
    expect(statusCocok(p, { ...s, mataUang: "USD" })).toBe(false);
    expect(statusCocok(p, { ...s, externalId: "p-2" })).toBe(false);
    expect(statusCocok(p, { ...s, metode: "QRIS", kanal: null })).toBe(false);
    expect(statusCocok(p, { ...s, kanal: "BRI" })).toBe(false);
    expect(statusCocok(p, { ...s, metode: null })).toBe(false);
  });
  it("jenis instruksi harus sama dengan metode; nomor VA harus angka", () => {
    expect(instruksiTerpercaya(p, { jenis: "QRIS", qrString: "x" }, "PT Uji")).toBeNull();
    expect(
      instruksiTerpercaya(
        p,
        { jenis: "VA", bank: "X", nomorVa: "12ab", namaPenerima: "x" },
        "PT Uji",
      ),
    ).toBeNull();
    expect(
      instruksiTerpercaya(
        p,
        { jenis: "VA", bank: "X", nomorVa: "123456", namaPenerima: "x" },
        "PT Uji",
      ),
    ).toEqual({ jenis: "VA", bank: "BNI", nomorVa: "123456", namaPenerima: "PT Uji" });
  });
});
