// Unit status pesanan (T-035, T-007 H-11): kode status, kelompok tab, garis waktu.
import { describe, expect, it } from "vitest";
import { statusPesanan, type MasukanStatusPesanan } from "./status.js";

const T = new Date("2031-03-03T03:00:00Z");
const m = (p: Partial<MasukanStatusPesanan>): MasukanStatusPesanan => ({
  statusGrup: "DIBUKA",
  statusPeserta: "AKTIF",
  caraKirim: "DROP_POINT",
  statusTagihan: null,
  sayaPembayar: false,
  waktu: { grupDibuat: T, tagihanTerbit: null, lunas: null, berhenti: null },
  ...p,
});

describe("statusPesanan", () => {
  it("BS-02: A8 saat grup tetap jalan → TIDAK_KEBAGIAN_STOK (tab Batal), bukan BATAL; grup BATAL tetap BATAL", () => {
    for (const p of ["DIREFUND", "DANA_DITAHAN"]) {
      const s = statusPesanan(
        m({
          statusGrup: "HARGA_TERKUNCI",
          statusPeserta: p,
          statusTagihan: "LUNAS",
          tidakKebagianStok: true,
          waktu: { grupDibuat: T, tagihanTerbit: T, lunas: T, berhenti: null },
        }),
      );
      expect([s.status, s.kelompok]).toEqual(["TIDAK_KEBAGIAN_STOK", "BATAL"]);
      expect(s.langkah.at(-1)?.kode).toBe("BERHENTI");
      expect(s.langkah.find((l) => l.kode === "DIKUNCI")?.keadaan).toBe("selesai");
    }
    expect(
      statusPesanan(m({ statusGrup: "BATAL", statusPeserta: "DIREFUND", tidakKebagianStok: true }))
        .status,
    ).toBe("BATAL");
    // DIREFUND tanpa A8 (mis. minta batal T-067) tetap BATAL.
    expect(statusPesanan(m({ statusGrup: "DIPROSES", statusPeserta: "DIREFUND" })).status).toBe(
      "BATAL",
    );
  });

  it("tahap grup → kode & kelompok", () => {
    const kasus: [Partial<MasukanStatusPesanan>, string, string][] = [
      [{}, "MENGUMPULKAN", "BERJALAN"],
      [
        { statusGrup: "TAGIHAN_TERBIT", statusTagihan: "DITERBITKAN", sayaPembayar: true },
        "MENUNGGU_BAYAR",
        "BERJALAN",
      ],
      [{ statusGrup: "TAGIHAN_TERBIT", statusTagihan: "DITERBITKAN" }, "MENUNGGU_HOST", "BERJALAN"],
      [
        { statusGrup: "TAGIHAN_TERBIT", statusPeserta: "LUNAS", statusTagihan: "LUNAS" },
        "LUNAS",
        "BERJALAN",
      ],
      [{ statusGrup: "DITAHAN", statusPeserta: "LUNAS" }, "DIPERIKSA", "BERJALAN"],
      [{ statusGrup: "HARGA_TERKUNCI", statusPeserta: "TERKUNCI" }, "DIKUNCI", "BERJALAN"],
      [{ statusGrup: "GAGAL" }, "GRUP_GAGAL", "BERJALAN"],
      [{ statusGrup: "DIPROSES", statusPeserta: "SIAP_DIAMBIL" }, "SIAP_DIAMBIL", "BERJALAN"],
      [{ statusGrup: "DIPROSES", statusPeserta: "DITERIMA" }, "DITERIMA", "SELESAI"],
      [{ statusGrup: "DIPROSES", statusPeserta: "TIDAK_DIAMBIL" }, "TIDAK_DITERIMA", "SELESAI"],
      [{ statusGrup: "TAGIHAN_TERBIT", statusPeserta: "DIKELUARKAN" }, "DIKELUARKAN", "BATAL"],
      [{ statusGrup: "BATAL", statusPeserta: "LUNAS" }, "BATAL", "BATAL"],
    ];
    for (const [masukan, kode, kelompok] of kasus) {
      const s = statusPesanan(m(masukan));
      expect([s.status, s.kelompok], kode).toEqual([kode, kelompok]);
    }
  });

  it("garis waktu jalur normal: langkah aktif tunggal; antar rumah memakai DIANTAR", () => {
    const s = statusPesanan(
      m({
        statusGrup: "TAGIHAN_TERBIT",
        statusTagihan: "DITERBITKAN",
        sayaPembayar: true,
        caraKirim: "ANTAR_RUMAH",
        waktu: { grupDibuat: T, tagihanTerbit: T, lunas: null, berhenti: null },
      }),
    );
    expect(s.langkah.map((l) => [l.kode, l.keadaan])).toEqual([
      ["GRUP_DIBUAT", "selesai"],
      ["TAGIHAN_TERBIT", "selesai"],
      ["DIBAYAR", "aktif"],
      ["DIKUNCI", "belum"],
      ["DISIAPKAN", "belum"],
      ["DIANTAR", "belum"],
      ["DITERIMA", "belum"],
    ]);
    expect(s.langkah[1]?.waktu).toBe(T.toISOString());
  });

  it("status berhenti: langkah yang tercapai + BERHENTI; diterima → semua selesai", () => {
    const k = statusPesanan(
      m({
        statusGrup: "TAGIHAN_TERBIT",
        statusPeserta: "DIKELUARKAN",
        statusTagihan: "KEDALUWARSA",
        waktu: { grupDibuat: T, tagihanTerbit: T, lunas: null, berhenti: T },
      }),
    );
    expect(k.langkah.map((l) => [l.kode, l.keadaan])).toEqual([
      ["GRUP_DIBUAT", "selesai"],
      ["TAGIHAN_TERBIT", "selesai"],
      ["BERHENTI", "berhenti"],
    ]);
    const d = statusPesanan(m({ statusGrup: "SELESAI", statusPeserta: "DITERIMA" }));
    expect(d.langkah.every((l) => l.keadaan === "selesai")).toBe(true);
  });
});
