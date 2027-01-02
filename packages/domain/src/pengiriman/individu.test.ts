import { describe, expect, it } from "vitest";
import {
  bayarTunaiDaftarAntar,
  invoiceSiapDiproses,
  SIAP_DIPROSES,
  keputusanSiapIndividu,
  kirimSetelahPickingIndividu,
  kunciPickingIndividu,
  paketIndividuBolehDiubah,
  susunPickingIndividu,
  teksBayarTunai,
} from "./individu.js";

const INV = "0190f1a2-0000-7000-8000-00000000a001";
const GUDANG = "0190f1a2-0000-7000-8000-00000000b001";
const DP = "0190f1a2-0000-7000-8000-00000000c001";
const SKU_A = "0190f1a2-0000-7000-8000-00000000d001";
const SKU_B = "0190f1a2-0000-7000-8000-00000000d002";
const SLOT = { tanggal: "2030-01-03", mulai: "09:00", selesai: "12:00" };

describe("T-052c pesanan individu → picking", () => {
  it("kunci picking deterministik per invoice (huruf kecil), menolak bukan UUID", () => {
    expect(kunciPickingIndividu(INV.toUpperCase())).toBe(`picking:${INV}:v1`);
    expect(() => kunciPickingIndividu("bukan-uuid")).toThrow();
  });

  it("COD siap saat terbit; Xendit hanya setelah LUNAS; batal/kedaluwarsa/grup dilewati", () => {
    const k = (metodeBayar: string, statusInvoice: string, jenisPesanan = "INDIVIDU") =>
      keputusanSiapIndividu({ jenisPesanan, metodeBayar, statusInvoice });
    expect(k("COD", "DITERBITKAN")).toBe("SIAP");
    expect(k("COD", "LUNAS")).toBe("SIAP");
    expect(k("COD", "DIBATALKAN")).toBe("LEWATI");
    expect(k("XENDIT", "DITERBITKAN")).toBe("TUNGGU");
    expect(k("XENDIT", "LUNAS")).toBe("SIAP");
    expect(k("XENDIT", "KEDALUWARSA")).toBe("LEWATI");
    expect(k("XENDIT", "DIBATALKAN")).toBe("LEWATI");
    expect(k("XENDIT", "LUNAS", "GRUP")).toBe("LEWATI");
    expect(k("TUNAI_LAIN", "LUNAS")).toBe("LEWATI");
    expect(paketIndividuBolehDiubah({ metodeBayar: "COD", statusInvoice: "DIBATALKAN" })).toBe(
      false,
    );
    expect(paketIndividuBolehDiubah({ metodeBayar: "XENDIT", statusInvoice: "LUNAS" })).toBe(true);
  });

  it("picking individu ikut gelombang pasca cut-off slot; lunas setelah cut-off → segera", () => {
    const cutOff = new Date("2030-01-02T10:00:00Z");
    expect(kirimSetelahPickingIndividu(cutOff, new Date("2030-01-02T08:00:00Z"))).toEqual(cutOff);
    const telat = new Date("2030-01-02T11:00:00Z");
    expect(kirimSetelahPickingIndividu(cutOff, telat)).toEqual(telat);
  });

  it("susun permintaan: SKU sama dijumlah, urut SKU, anggota = invoice, lolos skema ketat tanpa PII", () => {
    const p = susunPickingIndividu({
      invoiceId: INV,
      gudangId: GUDANG,
      slot: SLOT,
      caraKirim: "DROP_POINT",
      dropPointId: DP,
      baris: [
        { skuId: SKU_B, qtySatuanDasar: 2 },
        { skuId: SKU_A, qtySatuanDasar: 3 },
        { skuId: SKU_B, qtySatuanDasar: 5 },
        { skuId: SKU_A, qtySatuanDasar: 0 },
      ],
    });
    expect(p).toEqual({
      grupId: INV,
      lokasiId: GUDANG,
      kunciIdempotensi: `picking:${INV}:v1`,
      slotKirim: SLOT,
      baris: [
        { anggotaId: INV, skuId: SKU_A, qty: 3, caraKirim: "DROP_POINT", dropPointId: DP },
        { anggotaId: INV, skuId: SKU_B, qty: 7, caraKirim: "DROP_POINT", dropPointId: DP },
      ],
    });
    // Antar rumah: drop point tidak ikut walau terisi.
    const r = susunPickingIndividu({
      invoiceId: INV,
      gudangId: GUDANG,
      slot: SLOT,
      caraKirim: "ANTAR_RUMAH",
      dropPointId: DP,
      baris: [{ skuId: SKU_A, qtySatuanDasar: 1 }],
    });
    expect(r?.baris[0]?.dropPointId).toBeNull();
  });

  it("tanpa unit → null; qty tidak sah → galat", () => {
    const dasar = {
      invoiceId: INV,
      gudangId: GUDANG,
      slot: SLOT,
      caraKirim: "ANTAR_RUMAH" as const,
      dropPointId: null,
    };
    expect(susunPickingIndividu({ ...dasar, baris: [] })).toBeNull();
    expect(susunPickingIndividu({ ...dasar, baris: [{ skuId: SKU_A, qtySatuanDasar: 0 }] })).toBe(
      null,
    );
    expect(() =>
      susunPickingIndividu({ ...dasar, baris: [{ skuId: SKU_A, qtySatuanDasar: -1 }] }),
    ).toThrow();
    expect(() =>
      susunPickingIndividu({ ...dasar, baris: [{ skuId: SKU_A, qtySatuanDasar: 1.5 }] }),
    ).toThrow();
  });

  it("bayar tunai hanya COD DITERBITKAN dengan sisa > 0 (hanya jumlah)", () => {
    const b = (
      metodeBayar: string | null,
      statusInvoice: string | null,
      sisaBayarRp: number | null,
    ) => bayarTunaiDaftarAntar({ metodeBayar, statusInvoice, sisaBayarRp });
    expect(b("COD", "DITERBITKAN", 125_000)).toBe(125_000);
    expect(b("COD", "LUNAS", 125_000)).toBeNull();
    expect(b("COD", "DIBATALKAN", 125_000)).toBeNull();
    expect(b("XENDIT", "LUNAS", 0)).toBeNull();
    expect(b(null, null, null)).toBeNull();
    expect(b("COD", "DITERBITKAN", 0)).toBeNull();
    expect(teksBayarTunai(125_000)).toBe("Bayar tunai Rp125.000");
    expect(teksBayarTunai(1_250_500)).toBe("Bayar tunai Rp1.250.500");
    expect(teksBayarTunai(500)).toBe("Bayar tunai Rp500");
  });
});

describe("TMP-U-06 (T-087) keputusanSiapIndividu × tabel SIAP_DIPROSES", () => {
  const METODE = ["COD", "XENDIT", "TEMPO", "LAIN"] as const;
  const STATUS = ["DITERBITKAN", "LUNAS", "KEDALUWARSA", "DIBATALKAN", "DIGANTI", "TEMPO"] as const;

  it("setiap metode × status: SIAP ⇔ tabel; XENDIT DITERBITKAN = TUNGGU; selain itu LEWATI", () => {
    expect(SIAP_DIPROSES).toEqual({
      COD: ["DITERBITKAN", "LUNAS"],
      XENDIT: ["LUNAS"],
      TEMPO: ["TEMPO", "LUNAS"],
    });
    for (const m of METODE) {
      for (const s of STATUS) {
        const k = keputusanSiapIndividu({
          jenisPesanan: "INDIVIDU",
          metodeBayar: m,
          statusInvoice: s,
        });
        const siap = invoiceSiapDiproses(m, s);
        expect(k === "SIAP").toBe(siap);
        if (!siap) expect(k).toBe(m === "XENDIT" && s === "DITERBITKAN" ? "TUNGGU" : "LEWATI");
        expect(
          keputusanSiapIndividu({
            jenisPesanan: "INDIVIDU",
            metodeBayar: m,
            statusInvoice: s,
            dibatalkan: true,
          }),
        ).toBe("LEWATI");
      }
    }
    expect(invoiceSiapDiproses("toString", "LUNAS")).toBe(false);
  });
});
