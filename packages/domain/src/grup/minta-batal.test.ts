// Unit T-067 (AG-09): halangan minta batal & dana peserta tersisa. SEMUA ANGKA FIKTIF.
import { describe, expect, it } from "vitest";
import {
  danaPesertaTagihan,
  evaluasiMintaBatal,
  halanganMintaBatal,
  TEKS_HALANGAN_MINTA_BATAL,
  type DataMintaBatal,
} from "./minta-batal.js";

const SEKARANG = new Date("2030-01-03T00:00:00Z");
const CUTOFF = new Date("2030-01-05T00:00:00Z");

function data(o: Partial<DataMintaBatal> = {}): DataMintaBatal {
  return {
    pesertaId: "p1",
    statusPeserta: "TERKUNCI",
    danaDitahan: false,
    statusGrup: "HARGA_TERKUNCI",
    slot: { id: "s2", status: "DIBUKA", cutOffPada: CUTOFF },
    pindah: { slotAsalId: "s1", slotTujuanId: "s2" },
    invoice: { id: "i1", status: "LUNAS", totalRp: 1_700, pembayarAkunId: "a1" },
    baris: [
      { id: "b1", pesertaId: "p1", nilaiRp: 1_000 },
      { id: "b2", pesertaId: "p1", nilaiRp: 300 },
      { id: "b3", pesertaId: "p1", nilaiRp: 400 },
    ],
    kredit: [],
    pesertaTagihan: ["p1"],
    ...o,
  };
}

describe("halanganMintaBatal", () => {
  it("urutan halangan non-uang", () => {
    expect(halanganMintaBatal(data(), SEKARANG)).toBeNull();
    expect(halanganMintaBatal(data({ pindah: null }), SEKARANG)).toBe("TIDAK_DIPINDAH_SLOT");
    // Pindah lama ke slot lain (grup sudah dipindah lagi tanpa catatan) → bukan slot sekarang.
    expect(
      halanganMintaBatal(data({ pindah: { slotAsalId: "s0", slotTujuanId: "s9" } }), SEKARANG),
    ).toBe("TIDAK_DIPINDAH_SLOT");
    expect(halanganMintaBatal(data({ statusGrup: "BATAL" }), SEKARANG)).toBe("GRUP_TIDAK_AKTIF");
    expect(halanganMintaBatal(data({ statusGrup: "DIPROSES" }), SEKARANG)).toBe("SUDAH_DIPROSES");
    expect(halanganMintaBatal(data({ statusGrup: "SELESAI" }), SEKARANG)).toBe("SUDAH_DIPROSES");
    expect(halanganMintaBatal(data(), CUTOFF)).toBe("LEWAT_BATAS");
    expect(
      halanganMintaBatal(
        data({ slot: { id: "s2", status: "DITUTUP", cutOffPada: CUTOFF } }),
        SEKARANG,
      ),
    ).toBe("LEWAT_BATAS");
    expect(halanganMintaBatal(data({ statusPeserta: "DANA_DITAHAN" }), SEKARANG)).toBe(
      "PESERTA_TIDAK_TERKUNCI",
    );
    // T-070: peserta TERKUNCI yang kredit cut-off-nya ditahan tidak boleh minta batal (cegah bayar ganda).
    expect(halanganMintaBatal(data({ danaDitahan: true }), SEKARANG)).toBe("DANA_DITAHAN");
    expect(evaluasiMintaBatal(data({ danaDitahan: true }), SEKARANG)).toEqual({
      ok: false,
      halangan: "DANA_DITAHAN",
    });
  });

  it("setiap halangan punya teks Indonesia tanpa angka", () => {
    for (const t of Object.values(TEKS_HALANGAN_MINTA_BATAL)) {
      expect(t.length).toBeGreaterThan(10);
      expect(t).not.toMatch(/\d/);
    }
  });
});

describe("evaluasiMintaBatal", () => {
  it("dana penuh (barang + biaya admin + ongkir) ke pembayar, kunci memakai slot yang dibatalkan", () => {
    expect(evaluasiMintaBatal(data(), SEKARANG)).toEqual({
      ok: true,
      jumlahRp: 1_700,
      slotBatalId: "s1",
      invoiceId: "i1",
      pembayarAkunId: "a1",
    });
  });

  it("kredit sebelumnya (ALOKASI per baris, SELISIH per peserta) dikurangkan", () => {
    const e = evaluasiMintaBatal(
      data({
        kredit: [
          { jenis: "REFUND", referensiJenis: "BARIS_INVOICE", referensiId: "b1", jumlahRp: 200 },
          {
            jenis: "SELISIH_HARGA",
            referensiJenis: "PESERTA_GRUP",
            referensiId: "p1",
            jumlahRp: 50,
          },
        ],
      }),
      SEKARANG,
    );
    expect(e).toMatchObject({ ok: true, jumlahRp: 1_450 });
  });

  it("tagihan tidak lunas / tanpa tagihan → TAGIHAN_TIDAK_LUNAS", () => {
    expect(evaluasiMintaBatal(data({ invoice: null }), SEKARANG)).toEqual({
      ok: false,
      halangan: "TAGIHAN_TIDAK_LUNAS",
    });
    expect(
      evaluasiMintaBatal(
        data({
          invoice: { id: "i1", status: "DITERBITKAN", totalRp: 1_700, pembayarAkunId: "a1" },
        }),
        SEKARANG,
      ),
    ).toMatchObject({ ok: false, halangan: "TAGIHAN_TIDAK_LUNAS" });
  });

  it("data tidak konsisten → tidak menebak (Σ baris ≠ total, kredit tanpa pemilik, dana negatif)", () => {
    const tolak = { ok: false, halangan: "DATA_TIDAK_KONSISTEN" };
    expect(
      evaluasiMintaBatal(
        data({ invoice: { id: "i1", status: "LUNAS", totalRp: 1_600, pembayarAkunId: "a1" } }),
        SEKARANG,
      ),
    ).toEqual(tolak);
    expect(
      evaluasiMintaBatal(
        data({
          kredit: [{ jenis: "REFUND", referensiJenis: "KELUHAN", referensiId: "k1", jumlahRp: 1 }],
        }),
        SEKARANG,
      ),
    ).toEqual(tolak);
    expect(
      evaluasiMintaBatal(
        data({
          kredit: [
            {
              jenis: "REFUND",
              referensiJenis: "BARIS_INVOICE",
              referensiId: "b1",
              jumlahRp: 1_800,
            },
          ],
        }),
        SEKARANG,
      ),
    ).toEqual(tolak);
    expect(evaluasiMintaBatal(data({ pesertaTagihan: ["p9"] }), SEKARANG)).toEqual(tolak);
    expect(
      evaluasiMintaBatal(data({ baris: [{ id: "b1", pesertaId: "p1", nilaiRp: 1.5 }] }), SEKARANG),
    ).toEqual(tolak);
  });
});

describe("danaPesertaTagihan (tagihan gabungan mode HOST)", () => {
  it("dana per peserta terpisah; Σ dana = total − kredit", () => {
    const d = danaPesertaTagihan(
      3_000,
      [
        { id: "x1", pesertaId: "host", nilaiRp: 1_000 },
        { id: "x2", pesertaId: "b", nilaiRp: 1_200 },
        { id: "x3", pesertaId: "b", nilaiRp: 300 },
        { id: "x4", pesertaId: "c", nilaiRp: 500 },
      ],
      [
        { jenis: "REFUND_ONGKIR", referensiJenis: "PESERTA_GRUP", referensiId: "b", jumlahRp: 300 },
        // Jenis lain (mis. SALDO_BALIK/BAYAR_TERLAMBAT) bukan dana tagihan → diabaikan.
        { jenis: "BAYAR_TERLAMBAT", referensiJenis: "PEMBAYARAN", referensiId: "y", jumlahRp: 9 },
      ],
      ["host", "b", "c"],
    );
    expect(d && Object.fromEntries(d)).toEqual({ host: 1_000, b: 1_200, c: 500 });
  });

  it("properti: dana tidak pernah melebihi Σ nilai baris peserta dan tidak negatif (200 kasus)", () => {
    let seed = 7;
    const acak = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };
    for (let k = 0; k < 200; k++) {
      const peserta = ["p1", "p2", "p3"].slice(0, 1 + acak(3));
      const baris = peserta.flatMap((p, i) =>
        Array.from({ length: 1 + acak(3) }, (_, j) => ({
          id: `${p}-${String(j)}`,
          pesertaId: p,
          nilaiRp: acak(5_000) + (i === 0 && j === 0 ? 1 : 0),
        })),
      );
      const total = baris.reduce((s, b) => s + b.nilaiRp, 0);
      const kredit = baris
        .filter(() => acak(2) === 0)
        .map((b) => ({
          jenis: "REFUND",
          referensiJenis: "BARIS_INVOICE",
          referensiId: b.id,
          jumlahRp: 1 + acak(Math.max(1, b.nilaiRp)),
        }));
      const d = danaPesertaTagihan(total, baris, kredit, peserta);
      if (d === null) continue;
      let sisa = 0;
      for (const p of peserta) {
        const nilai = baris.filter((b) => b.pesertaId === p).reduce((s, b) => s + b.nilaiRp, 0);
        const v = d.get(p) ?? 0;
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(nilai);
        sisa += v;
      }
      expect(sisa).toBe(total - kredit.reduce((s, x) => s + x.jumlahRp, 0));
    }
  });
});
