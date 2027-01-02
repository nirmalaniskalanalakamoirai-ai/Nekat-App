// T-087 unit ledger piutang (docs/spec/T-086-tempo.md §12.1 TMP-U-01…05). TMP-U-06 di pengiriman/individu.test.ts.
import { describe, expect, it } from "vitest";
import {
  GalatPiutang,
  hitungJatuhTempo,
  JENIS_JURNAL_PIUTANG,
  kunciKelebihanTempo,
  kunciPiutangBayar,
  kunciPiutangKurang,
  kunciPiutangTampung,
  kunciPiutangTerbit,
  rencanaPembayaran,
  rencanaPengurangan,
  validasiJurnal,
  type EntriRencana,
} from "./piutang.js";
import { keRupiah } from "@nekat/shared";

const e = (
  akunBuku: EntriRencana["akunBuku"],
  arah: "D" | "K",
  n: number,
  kunciLedgerSaldo?: string,
): EntriRencana => ({
  akunBuku,
  arah,
  jumlahRp: keRupiah(n),
  ...(kunciLedgerSaldo === undefined ? {} : { kunciLedgerSaldo }),
});

const kode = (f: () => unknown): string => {
  try {
    f();
  } catch (x) {
    if (x instanceof GalatPiutang) return x.kode;
    throw x;
  }
  return "LOLOS";
};

const UUID = "0190f1a2-0000-7000-8000-00000000a001";

describe("TMP-U-01 matriks pasangan", () => {
  const sah: Record<string, EntriRencana[][]> = {
    TERBIT: [[e("PIUTANG_TEMPO", "D", 100), e("PENJUALAN_TEMPO", "K", 100)]],
    BAYAR_GATEWAY: [
      [e("KLIRING_GATEWAY", "D", 100), e("PIUTANG_TEMPO", "K", 100)],
      [
        e("KLIRING_GATEWAY", "D", 100),
        e("PIUTANG_TEMPO", "K", 60),
        e("SALDO_PELANGGAN", "K", 40, "k"),
      ],
      [e("KLIRING_GATEWAY", "D", 100), e("TAMPUNGAN_TINJAUAN", "K", 100)],
    ],
    TAMPUNG: [[e("KLIRING_GATEWAY", "D", 50), e("TAMPUNGAN_TINJAUAN", "K", 50)]],
    PENGURANGAN: [
      [e("PENGURANGAN_PENJUALAN", "D", 30), e("PIUTANG_TEMPO", "K", 30)],
      [
        e("PENGURANGAN_PENJUALAN", "D", 30),
        e("PIUTANG_TEMPO", "K", 10),
        e("TAMPUNGAN_TINJAUAN", "K", 20),
      ],
    ],
    BAYAR_SALDO: [[e("SALDO_PELANGGAN", "D", 10, "d"), e("PIUTANG_TEMPO", "K", 10)]],
    HAPUS_BUKU: [[e("BEBAN_HAPUS_BUKU", "D", 10), e("PIUTANG_TEMPO", "K", 10)]],
    LEPAS_TAMPUNGAN: [
      [
        e("TAMPUNGAN_TINJAUAN", "D", 10),
        e("PIUTANG_TEMPO", "K", 4),
        e("SALDO_PELANGGAN", "K", 6, "k"),
      ],
      [e("TAMPUNGAN_TINJAUAN", "D", 10), e("PEMULIHAN_HAPUS_BUKU", "K", 10)],
    ],
  };

  it("semua jenis §2.2 punya contoh sah yang lolos", () => {
    expect(Object.keys(sah).sort()).toEqual([...JENIS_JURNAL_PIUTANG].sort());
    for (const [jenis, daftar] of Object.entries(sah)) {
      for (const entri of daftar)
        expect(
          kode(() => {
            validasiJurnal(jenis, entri);
          }),
        ).toBe("LOLOS");
    }
  });

  it.each([
    ["TERBIT", [e("KLIRING_GATEWAY", "D", 1), e("PENJUALAN_TEMPO", "K", 1)]],
    ["TERBIT", [e("PIUTANG_TEMPO", "D", 1), e("SALDO_PELANGGAN", "K", 1, "k")]],
    [
      "BAYAR_GATEWAY",
      [
        e("KLIRING_GATEWAY", "D", 3),
        e("SALDO_PELANGGAN", "K", 1, "k"),
        e("TAMPUNGAN_TINJAUAN", "K", 2),
      ],
    ],
    ["BAYAR_GATEWAY", [e("KLIRING_GATEWAY", "D", 2), e("PENJUALAN_TEMPO", "K", 2)]],
    ["TAMPUNG", [e("KLIRING_GATEWAY", "D", 2), e("PIUTANG_TEMPO", "K", 2)]],
    ["PENGURANGAN", [e("PENGURANGAN_PENJUALAN", "D", 1), e("KLIRING_GATEWAY", "K", 1)]],
    ["PENGURANGAN", [e("PENGURANGAN_PENJUALAN", "D", 1)]],
    [
      "TERBIT",
      [e("PIUTANG_TEMPO", "D", 1), e("PIUTANG_TEMPO", "D", 1), e("PENJUALAN_TEMPO", "K", 2)],
    ],
    ["BAYAR_GATEWAY", [e("KLIRING_GATEWAY", "D", 2), e("SALDO_PELANGGAN", "K", 2)]], // tanpa kunci ledger
    [
      "BAYAR_GATEWAY",
      [e("KLIRING_GATEWAY", "D", 2), e("PIUTANG_TEMPO", "K", 1), e("PIUTANG_TEMPO", "K", 1)],
    ],
    ["KOREKSI_BEBAS", [e("PIUTANG_TEMPO", "D", 1), e("PENJUALAN_TEMPO", "K", 1)]],
  ])("%s dengan pasangan lain → PASANGAN_TIDAK_SAH", (jenis, entri) => {
    expect(
      kode(() => {
        validasiJurnal(jenis, entri);
      }),
    ).toBe("PASANGAN_TIDAK_SAH");
  });

  it("tidak seimbang → TIDAK_SEIMBANG; nominal ≤ 0 / pecahan → NOMINAL_TIDAK_VALID", () => {
    expect(
      kode(() => {
        validasiJurnal("TERBIT", [e("PIUTANG_TEMPO", "D", 2), e("PENJUALAN_TEMPO", "K", 1)]);
      }),
    ).toBe("TIDAK_SEIMBANG");
    const nol = { akunBuku: "PIUTANG_TEMPO", arah: "D", jumlahRp: 0 } as unknown as EntriRencana;
    expect(
      kode(() => {
        validasiJurnal("TERBIT", [nol, e("PENJUALAN_TEMPO", "K", 1)]);
      }),
    ).toBe("NOMINAL_TIDAK_VALID");
    const pecahan = {
      akunBuku: "PIUTANG_TEMPO",
      arah: "D",
      jumlahRp: 1.5,
    } as unknown as EntriRencana;
    expect(
      kode(() => {
        validasiJurnal("TERBIT", [pecahan, e("PENJUALAN_TEMPO", "K", 1)]);
      }),
    ).toBe("NOMINAL_TIDAK_VALID");
  });
});

describe("TMP-U-02 rencanaPembayaran", () => {
  it.each([
    [100, 60, true, [60, 0, 0]],
    [100, 100, true, [100, 0, 0]],
    [100, 130, true, [100, 30, 0]],
    [100, 130, false, [100, 0, 30]],
    [0, 50, true, [0, 50, 0]],
    [0, 50, false, [0, 0, 50]],
  ] as const)("sisa %d, bayar %d, aktif %s", (sisa, c, aktif, [p, s, t]) => {
    const r = rencanaPembayaran(sisa, c, aktif);
    expect([r.kePiutang, r.keSaldo, r.keTampungan]).toEqual([p, s, t]);
    expect(r.kePiutang + r.keSaldo + r.keTampungan).toBe(c);
  });

  it("nominal negatif / nol ditolak", () => {
    expect(kode(() => rencanaPembayaran(-1, 10, true))).toBe("NOMINAL_TIDAK_VALID");
    expect(kode(() => rencanaPembayaran(10, 0, true))).toBe("NOMINAL_TIDAK_VALID");
  });
});

describe("TMP-U-03 rencanaPengurangan (properti acak 10.000 kasus)", () => {
  it("kePiutang + kembali + ditahan = R; kembali ≤ P − D; semua ≥ 0", () => {
    let benih = 20261230;
    const acak = (maks: number) => {
      benih = (benih * 1103515245 + 12345) % 2147483648;
      return benih % (maks + 1);
    };
    for (let i = 0; i < 10_000; i++) {
      const pokok = 1 + acak(1_000_000);
      const o = acak(pokok);
      const p = acak(pokok);
      const d = acak(p);
      const r = 1 + acak(pokok);
      const aktif = acak(1) === 1;
      const h = rencanaPengurangan(o, p, d, r, aktif);
      const kembali = h.keSaldo + h.keTampungan;
      expect(h.kePiutang + kembali + h.ditahan).toBe(r);
      expect(kembali).toBeLessThanOrEqual(p - d);
      expect(h.kePiutang).toBe(Math.min(r, o));
      for (const x of [h.kePiutang, h.keSaldo, h.keTampungan, h.ditahan]) {
        expect(x).toBeGreaterThanOrEqual(0);
      }
      if (aktif) expect(h.keTampungan).toBe(0);
      else expect(h.keSaldo).toBe(0);
    }
  });
});

describe("TMP-U-04 hitungJatuhTempo", () => {
  const wib = (s: string) => new Date(`${s}+07:00`);
  it.each([
    ["2026-12-30T23:59:00", 7, "2027-01-07T00:00:00"],
    ["2026-12-31T00:00:00", 7, "2027-01-08T00:00:00"],
    ["2026-01-31T00:30:00", 1, "2026-02-02T00:00:00"],
    ["2028-02-28T12:00:00", 1, "2028-03-01T00:00:00"],
    ["2026-12-01T08:00:00", 31, "2027-01-02T00:00:00"],
  ])("terbit %s WIB + %d hari → %s WIB (eksklusif)", (terbit, n, jatuh) => {
    expect(hitungJatuhTempo(wib(terbit), n).toISOString()).toBe(wib(jatuh).toISOString());
  });

  it("jangka 0 / negatif / pecahan → TEMPO_ANGKA_BELUM_DIATUR", () => {
    for (const n of [0, -3, 1.5, 10_000]) {
      expect(kode(() => hitungJatuhTempo(new Date(), n))).toBe("TEMPO_ANGKA_BELUM_DIATUR");
    }
  });
});

describe("TMP-U-05 penurun kunci", () => {
  it("deterministik & kanonik (huruf kecil), tanpa nomor urut; bukan UUID ditolak", () => {
    const U = UUID.toUpperCase();
    expect(kunciPiutangTerbit(U)).toBe(`piutang-terbit:${UUID}`);
    expect(kunciPiutangBayar(U)).toBe(`piutang-bayar:${UUID}`);
    expect(kunciPiutangTampung(UUID)).toBe(`piutang-tampung:${UUID}`);
    expect(kunciKelebihanTempo(U)).toBe(`kelebihan-tempo:${UUID}`);
    expect(kunciPiutangKurang({ jenis: "REFUND", alasan: "STOK_HABIS", barisInvoiceId: U })).toBe(
      `piutang-kurang:refund:${UUID}:STOK_HABIS`,
    );
    expect(
      kunciPiutangKurang({
        jenis: "REFUND",
        alasan: "ALOKASI",
        barisInvoiceId: UUID,
        jobCutoffId: `cutoff:${U}`,
      }),
    ).toBe(`piutang-kurang:refund:${UUID}:ALOKASI:cutoff:${UUID}`);
    expect(kunciPiutangTerbit(UUID)).toBe(kunciPiutangTerbit(UUID));
    expect(() => kunciPiutangTerbit("1")).toThrow();
  });
});
