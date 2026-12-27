// Teks H-11 (T-035): status per kode mengikuti T-007, tanggal/jam slot WIB, label garis waktu.
import { KODE_STATUS_PESANAN } from "@nekat/shared";
import { describe, expect, it } from "vitest";
import { jamSlot, labelLangkah, nadaStatus, tanggalSlot, teksStatus } from "./teks";

const K = { kedaluwarsaPada: "2031-03-03T03:50:00Z", cutOffPada: "2031-03-03T05:00:00Z" };

describe("teks pesanan", () => {
  it("setiap kode status punya teks; contoh teks T-007", () => {
    for (const s of KODE_STATUS_PESANAN) expect(teksStatus(s, K).length).toBeGreaterThan(3);
    expect(teksStatus("MENUNGGU_BAYAR", K)).toBe("Bayar sebelum 10.50 WIB");
    expect(teksStatus("LUNAS", K)).toBe("Sudah dibayar · grup tutup 12.00 WIB");
    expect(teksStatus("BATAL", { ...K, kreditSaldoRp: 45000 })).toBe(
      "Grup batal · Rp45.000 masuk Poin NEKAT",
    );
    // BS-02: tidak kebagian stok sama sekali saat grup tetap jalan — bukan "Grup batal".
    expect(teksStatus("TIDAK_KEBAGIAN_STOK", { ...K, kreditSaldoRp: 45000 })).toBe(
      "Tidak kebagian stok · Rp45.000 masuk Poin NEKAT",
    );
    expect(labelLangkah("BERHENTI", "TIDAK_KEBAGIAN_STOK")).toBe("Tidak kebagian stok");
    expect(nadaStatus("TIDAK_KEBAGIAN_STOK")).toBe("danger");
    expect(teksStatus("SIAP_DIAMBIL", { ...K, namaDropPoint: "Warung Bu Sari" })).toBe(
      "Siap diambil di Warung Bu Sari",
    );
  });

  it("slot & garis waktu", () => {
    expect(tanggalSlot("2031-03-04")).toBe("Sel, 4 Mar");
    expect(jamSlot("09:00", "12:00")).toBe("09.00–12.00");
    expect(labelLangkah("BERHENTI", "DIKELUARKAN")).toBe("Dikeluarkan dari grup");
    expect(nadaStatus("MENUNGGU_BAYAR")).toBe("warning");
  });
});
