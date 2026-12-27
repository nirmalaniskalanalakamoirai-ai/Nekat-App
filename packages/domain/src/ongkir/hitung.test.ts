// Tes kalkulator ongkir (T-031). Angka tarif/kapasitas di sini FIKTIF untuk uji, bukan usulan bisnis.
// Kasus uji flow: docs/flow/ongkir-slot.md §11 (TC-OS-01..07, 11, 13–15, 17, 39).
import { describe, expect, it } from "vitest";
import {
  armadaTerkecilCukup,
  bagiOngkir,
  hitungOngkir,
  hitungOngkirUnit,
  jarakGarisLurusMeter,
  siapkanKandidat,
  tentukanPenerimaSisa,
  terapkanOngkirMinimum,
  type HasilOngkir,
  type KonfigArmada,
} from "../index.js";

const arm = (
  kode: string,
  kapasitasGram: number | null,
  dasarRp: number | null,
  perKgRp: number | null,
  perKmRp: number | null,
  aktif = true,
): KonfigArmada => ({ kode, aktif, kapasitasGram, tarif: { dasarRp, perKgRp, perKmRp } });

// Simbolik: K_motor < K_tossa < K_pickup.
const MOTOR = arm("MOTOR", 20_000, 5_000, 1_000, 2_000);
const TOSSA = arm("TOSSA", 300_000, 20_000, 500, 4_000);
const PICKUP = arm("PICKUP", 1_000_000, 50_000, 300, 6_000);
const SEMUA = [PICKUP, MOTOR, TOSSA];

function antar(beratGram: number, jarakMeter: number, armada = SEMUA, unitTerberat?: number) {
  return hitungOngkir({
    caraKirim: "ANTAR_RUMAH",
    beratGram,
    beratUnitTerberatGram: unitTerberat ?? Math.min(beratGram, 1_000),
    jarakMeter,
    armada,
  });
}

function sukses(h: HasilOngkir) {
  if (!h.ok || h.caraKirim !== "ANTAR_RUMAH") throw new Error(`gagal: ${JSON.stringify(h)}`);
  return h;
}

describe("hitungOngkir — rumus & armada", () => {
  it("TC-OS-01: B ≤ K_motor → MOTOR; ongkir = T0 + B/1000×Tkg + J/1000×Tkm (eksak)", () => {
    const h = sukses(antar(4_000, 1_500));
    expect(h.muatan).toEqual([
      {
        armadaKode: "MOTOR",
        jumlahUnit: 1,
        beratGramPerUnit: 4_000,
        ongkirRpPerUnit: 5_000 + 4 * 1_000 + 1.5 * 2_000,
        sisaPecahanPer1000PerUnit: 0,
      },
    ]);
    expect(h.ongkirRp).toBe(12_000);
    expect(h.sisaPecahanPer1000).toBe(0n);
  });

  it("TC-OS-02: K_motor < B ≤ K_tossa → TOSSA; tepat di batas kapasitas masih armada itu", () => {
    expect(sukses(antar(20_000, 0)).muatan[0]?.armadaKode).toBe("MOTOR");
    expect(sukses(antar(20_001, 0)).muatan[0]?.armadaKode).toBe("TOSSA");
    expect(sukses(antar(300_000, 0)).muatan[0]?.armadaKode).toBe("TOSSA");
    expect(sukses(antar(300_001, 0)).muatan[0]?.armadaKode).toBe("PICKUP");
  });

  it("TC-OS-03: kapasitas sama → ongkir lebih kecil; seri → kode alfabet", () => {
    const a = arm("BETA", 50_000, 10_000, 100, 100);
    const b = arm("ALFA", 50_000, 9_000, 100, 100);
    expect(sukses(antar(1_000, 1_000, [a, b])).muatan[0]?.armadaKode).toBe("ALFA");
    const c = arm("ALFA", 50_000, 10_000, 100, 100);
    expect(sukses(antar(1_000, 1_000, [a, c])).muatan[0]?.armadaKode).toBe("ALFA");
  });

  it("TC-OS-04/05: B > Kmax dipecah: n × terbesar + terkecil yang cukup untuk sisa", () => {
    const h = sukses(antar(2_000_000 + 15_000, 2_000));
    expect(h.muatan.map((m) => [m.armadaKode, m.jumlahUnit, m.beratGramPerUnit])).toEqual([
      ["PICKUP", 2, 1_000_000],
      ["MOTOR", 1, 15_000],
    ]);
    const penuh = 50_000 + 1_000 * 300 + 2 * 6_000;
    const sisa = 5_000 + 15 * 1_000 + 2 * 2_000;
    expect(h.ongkirRp).toBe(2 * penuh + sisa);
    const tanpaSisa = sukses(antar(3_000_000, 2_000));
    expect(tanpaSisa.muatan).toHaveLength(1);
    expect(tanpaSisa.muatan[0]?.jumlahUnit).toBe(3);
  });

  it("TC-OS-06: satu unit barang > Kmax → ARMADA_TIDAK_CUKUP", () => {
    expect(antar(1_500_000, 0, SEMUA, 1_000_001)).toEqual({
      ok: false,
      kode: "ARMADA_TIDAK_CUKUP",
    });
    expect(antar(1_000_000, 0, SEMUA, 1_000_000).ok).toBe(true);
  });

  it("TC-OS-07 / H6: tanpa pembulatan ke ratusan; sisa < Rp1 dibuang & dicatat (O-01)", () => {
    // 1000×7 + 1×3 + 1×1 = 7004 → Rp7, sisa 4/1000.
    const h = sukses(antar(1, 1, [arm("MOTOR", 10, 7, 3, 1)], 1));
    expect(h.ongkirRp).toBe(7);
    expect(h.sisaPecahanPer1000).toBe(4n);
    // Tidak dibulatkan ke ratusan/ribuan: Rp12.345 tetap Rp12.345.
    const k = sukses(antar(1_000, 0, [arm("MOTOR", 10_000, 12_000, 345, 0)]));
    expect(k.ongkirRp).toBe(12_345);
  });

  it("jarak 0 dan tarif 0 sah (bukan 'kosong')", () => {
    expect(sukses(antar(1_000, 0, [arm("MOTOR", 10_000, 0, 0, 0)])).ongkirRp).toBe(0);
  });
});

describe("hitungOngkir — drop point & gagal tertutup", () => {
  it("ambil di drop point → ongkir 0 tanpa membaca tarif (keputusan §4)", () => {
    expect(hitungOngkir({ caraKirim: "DROP_POINT" })).toEqual({
      ok: true,
      caraKirim: "DROP_POINT",
      ongkirRp: 0,
      muatan: [],
    });
  });

  it("TC-OS-11: field kosong pada armada aktif → ONGKIR_TIDAK_TERSEDIA (tanpa angka bawaan)", () => {
    for (const kosong of [
      arm("MOTOR", null, 1, 1, 1),
      arm("MOTOR", 10_000, null, 1, 1),
      arm("MOTOR", 10_000, 1, null, 1),
      arm("MOTOR", 10_000, 1, 1, null),
      { kode: "MOTOR", aktif: true, kapasitasGram: 10_000, tarif: null },
    ]) {
      expect(antar(1_000, 100, [kosong, TOSSA])).toEqual({
        ok: false,
        kode: "ONGKIR_TIDAK_TERSEDIA",
      });
    }
  });

  it("armada nonaktif diabaikan; semua nonaktif / daftar kosong → ARMADA_KOSONG", () => {
    const nonaktifKosong = arm("MOTOR", null, null, null, null, false);
    expect(sukses(antar(1_000, 0, [nonaktifKosong, TOSSA])).muatan[0]?.armadaKode).toBe("TOSSA");
    expect(antar(1_000, 0, [nonaktifKosong])).toEqual({ ok: false, kode: "ARMADA_KOSONG" });
    expect(antar(1_000, 0, [])).toEqual({ ok: false, kode: "ARMADA_KOSONG" });
  });

  it("angka tersimpan tidak valid → TARIF_TIDAK_VALID", () => {
    for (const rusak of [
      arm("MOTOR", 10_000, -1, 1, 1),
      arm("MOTOR", 10_000, 1, 1.5, 1),
      arm("MOTOR", 0, 1, 1, 1),
      arm("MOTOR", 10_000, 1, 1, Number.MAX_SAFE_INTEGER + 1),
      arm("MOTOR", Number.NaN, 1, 1, 1),
    ]) {
      expect(antar(1_000, 0, [rusak])).toEqual({ ok: false, kode: "TARIF_TIDAK_VALID" });
    }
    expect(antar(1_000, 0, [MOTOR, MOTOR])).toEqual({ ok: false, kode: "TARIF_TIDAK_VALID" });
  });

  it("berat 0 → BERAT_BELUM_DIISI; input bukan integer aman → INPUT_TIDAK_VALID", () => {
    expect(antar(0, 0, SEMUA, 0)).toEqual({ ok: false, kode: "BERAT_BELUM_DIISI" });
    expect(antar(1_000, -1)).toEqual({ ok: false, kode: "INPUT_TIDAK_VALID" });
    expect(antar(1_000.5, 1)).toEqual({ ok: false, kode: "INPUT_TIDAK_VALID" });
    expect(antar(1_000, 1, SEMUA, 2_000)).toEqual({ ok: false, kode: "INPUT_TIDAK_VALID" });
    expect(antar(Number.MAX_SAFE_INTEGER + 1, 1)).toEqual({
      ok: false,
      kode: "INPUT_TIDAK_VALID",
    });
  });

  it("hasil melewati bilangan bulat aman → ONGKIR_TERLALU_BESAR (tidak overflow diam-diam)", () => {
    const mahal = arm("MOTOR", 10, 0, Number.MAX_SAFE_INTEGER, 0);
    expect(antar(Number.MAX_SAFE_INTEGER, 0, [mahal], 1)).toEqual({
      ok: false,
      kode: "ONGKIR_TERLALU_BESAR",
    });
  });

  it("berat sangat besar tidak membuat larik unit raksasa (muatan dikelompokkan)", () => {
    const h = sukses(antar(Number.MAX_SAFE_INTEGER, 0, [arm("MOTOR", 7, 0, 0, 0)], 1));
    expect(h.muatan.length).toBeLessThanOrEqual(2);
    expect(h.muatan[0]?.jumlahUnit).toBe(Math.floor(Number.MAX_SAFE_INTEGER / 7));
  });
});

describe("hitungOngkirUnit, siapkanKandidat, armadaTerkecilCukup", () => {
  it("BigInt eksak: B×Tkg > 2^53 tidak kehilangan presisi", () => {
    const r = hitungOngkirUnit(9_000_000_000, 0, {
      dasarRp: 0,
      perKgRp: 1_000_000_001,
      perKmRp: 0,
    });
    expect(r.ongkirRp).toBe((9_000_000_000n * 1_000_000_001n) / 1000n);
    expect(r.sisaPecahanPer1000).toBe(0n);
  });

  it("siapkanKandidat meneruskan hanya armada aktif lengkap", () => {
    const s = siapkanKandidat([MOTOR, arm("X", null, null, null, null, false)]);
    expect(s.ok && s.kandidat.map((k) => k.kode)).toEqual(["MOTOR"]);
  });

  it("armadaTerkecilCukup null bila tidak ada yang cukup", () => {
    const s = siapkanKandidat([MOTOR]);
    if (!s.ok) throw new Error("x");
    expect(armadaTerkecilCukup(20_001, 0, s.kandidat)).toBeNull();
  });
});

// ---- Properti (PRNG berbenih, deterministik) ----

function mulberry32(benih: number) {
  let a = benih >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("properti hitungOngkir", () => {
  const acak = mulberry32(31_031);
  const int = (maks: number) => Math.floor(acak() * (maks + 1));

  it("invarian: muatan menutup berat tepat, tiap unit ≤ kapasitas, total = Σ unit, eksak per 1000", () => {
    for (let i = 0; i < 2_000; i++) {
      const jumlah = 1 + int(4);
      const armada: KonfigArmada[] = Array.from({ length: jumlah }, (_, j) =>
        arm(`A${String(j)}`, 1 + int(500_000), int(100_000), int(10_000), int(10_000)),
      );
      const kMaks = Math.max(...armada.map((a) => a.kapasitasGram ?? 0));
      const berat = 1 + int(5 * kMaks);
      const unitTerberat = 1 + int(Math.min(berat, kMaks) - 1);
      const jarak = int(10_000);
      const h = antar(berat, jarak, armada, unitTerberat);
      const s = sukses(h);
      const kapasitas = new Map(armada.map((a) => [a.kode, a]));
      let beratTotal = 0;
      let ongkirTotal = 0n;
      let sisaTotal = 0n;
      for (const m of s.muatan) {
        const a = kapasitas.get(m.armadaKode);
        expect(a).toBeDefined();
        expect(m.beratGramPerUnit).toBeLessThanOrEqual(a?.kapasitasGram ?? -1);
        beratTotal += m.jumlahUnit * m.beratGramPerUnit;
        const t = a?.tarif;
        const pembilang =
          1000n * BigInt(t?.dasarRp ?? 0) +
          BigInt(m.beratGramPerUnit) * BigInt(t?.perKgRp ?? 0) +
          BigInt(jarak) * BigInt(t?.perKmRp ?? 0);
        expect(1000n * BigInt(m.ongkirRpPerUnit) + BigInt(m.sisaPecahanPer1000PerUnit)).toBe(
          pembilang,
        );
        expect(m.sisaPecahanPer1000PerUnit).toBeLessThan(1000);
        ongkirTotal += BigInt(m.jumlahUnit) * BigInt(m.ongkirRpPerUnit);
        sisaTotal += BigInt(m.jumlahUnit) * BigInt(m.sisaPecahanPer1000PerUnit);
      }
      expect(beratTotal).toBe(berat);
      expect(BigInt(s.ongkirRp)).toBe(ongkirTotal);
      expect(s.sisaPecahanPer1000).toBe(sisaTotal);
      // Satu armada cukup → tepat satu unit dan tidak ada armada lebih kecil yang juga cukup.
      if (berat <= kMaks) {
        expect(s.muatan).toHaveLength(1);
        const dipilih = kapasitas.get(s.muatan[0]?.armadaKode ?? "")?.kapasitasGram ?? 0;
        for (const a of armada) {
          if ((a.kapasitasGram ?? 0) >= berat) {
            expect(a.kapasitasGram ?? 0).toBeGreaterThanOrEqual(dipilih);
          }
        }
      }
    }
  });

  it("deterministik: urutan daftar armada tidak mengubah hasil", () => {
    for (let i = 0; i < 500; i++) {
      const armada = Array.from({ length: 3 }, (_, j) =>
        arm(`K${String(j)}`, 1 + int(3) * 10_000, int(50), int(50), int(50)),
      );
      const berat = 1 + int(60_000);
      const jarak = int(5_000);
      const a = antar(berat, jarak, armada, 1);
      const b = antar(berat, jarak, [...armada].reverse(), 1);
      expect(a.ok).toBe(true);
      expect(b).toEqual(a);
    }
  });

  it("bagiOngkir: Σ bagian = ongkir, selisih antar peserta < n, sisa ke penerima", () => {
    for (let i = 0; i < 1_000; i++) {
      const n = 1 + int(9);
      const peserta = Array.from({ length: n }, (_, j) => `p${String(j)}`);
      const ongkir = int(1_000_000);
      const penerima = peserta[int(n - 1)] ?? null;
      const h = bagiOngkir(ongkir, peserta, penerima);
      if (!h.ok) throw new Error("gagal");
      const nilai = [...h.bagian.values()];
      expect(nilai.reduce((s, v) => s + v, 0)).toBe(ongkir);
      const q = Math.floor(ongkir / n);
      for (const [p, v] of h.bagian) expect(v).toBe(p === penerima ? ongkir - q * (n - 1) : q);
      expect(Math.max(...nilai) - Math.min(...nilai)).toBeLessThan(n);
    }
  });
});

describe("bagiOngkir & tentukanPenerimaSisa", () => {
  it("TC-OS-13/14: 3q dibagi sama; 3q+2 → penerima sisa dapat q+2", () => {
    const a = bagiOngkir(9_000, ["h", "b", "c"], "h");
    expect(a.ok && [...a.bagian.entries()]).toEqual([
      ["h", 3_000],
      ["b", 3_000],
      ["c", 3_000],
    ]);
    const b = bagiOngkir(9_002, ["h", "b", "c"], "h");
    expect(b.ok && b.bagian.get("h")).toBe(3_002);
  });

  it("TC-OS-17/39: peserta kosong → Map kosong; penerima di luar daftar / duplikat → galat", () => {
    const k = bagiOngkir(5_000, [], null);
    expect(k.ok && k.bagian.size).toBe(0);
    expect(bagiOngkir(5_000, ["a"], "x")).toEqual({
      ok: false,
      kode: "PENERIMA_SISA_TIDAK_VALID",
    });
    expect(bagiOngkir(5_000, ["a"], null)).toEqual({
      ok: false,
      kode: "PENERIMA_SISA_TIDAK_VALID",
    });
    expect(bagiOngkir(5_000, ["a", "a"], "a")).toEqual({ ok: false, kode: "INPUT_TIDAK_VALID" });
    expect(bagiOngkir(-1, ["a"], "a")).toEqual({ ok: false, kode: "INPUT_TIDAK_VALID" });
  });

  it("TC-OS-15: host antar → host; host drop point → antar paling awal; seri → id terkecil", () => {
    const t = (iso: string) => new Date(iso);
    const daftar = [
      { pesertaId: "c", bergabungPada: t("2026-12-01T02:00:00Z") },
      { pesertaId: "b", bergabungPada: t("2026-12-01T01:00:00Z") },
      { pesertaId: "a", bergabungPada: t("2026-12-01T01:00:00Z") },
    ];
    expect(tentukanPenerimaSisa("c", daftar)).toBe("c");
    expect(tentukanPenerimaSisa("host", daftar)).toBe("a");
    expect(tentukanPenerimaSisa("host", [])).toBeNull();
  });
});

describe("jarakGarisLurusMeter", () => {
  it("meter integer; titik sama = 0; koordinat rusak → galat", () => {
    const a = { lat: -6.2, lng: 106.6 };
    expect(jarakGarisLurusMeter(a, a)).toBe(0);
    const d = jarakGarisLurusMeter(a, { lat: -6.21, lng: 106.6 });
    expect(Number.isInteger(d)).toBe(true);
    expect(d).toBeGreaterThan(1_100);
    expect(d).toBeLessThan(1_115);
    expect(() => jarakGarisLurusMeter(a, { lat: Number.NaN, lng: 0 })).toThrow(RangeError);
  });
});

describe("terapkanOngkirMinimum (AL-02)", () => {
  it("kosong → ONGKIR_MINIMUM_KOSONG (gagal tertutup); 0 = tanpa batas bawah", () => {
    expect(terapkanOngkirMinimum(7_000, null)).toEqual({
      ok: false,
      kode: "ONGKIR_MINIMUM_KOSONG",
    });
    expect(terapkanOngkirMinimum(7_000, 0)).toEqual({ ok: true, ongkirRp: 7_000, tambahanRp: 0 });
  });
  it("di bawah minimum dinaikkan; di atas tetap", () => {
    expect(terapkanOngkirMinimum(3_000, 5_000)).toEqual({
      ok: true,
      ongkirRp: 5_000,
      tambahanRp: 2_000,
    });
    expect(terapkanOngkirMinimum(9_000, 5_000)).toEqual({
      ok: true,
      ongkirRp: 9_000,
      tambahanRp: 0,
    });
  });
  it("angka rusak → galat", () => {
    expect(terapkanOngkirMinimum(1, -1)).toEqual({ ok: false, kode: "TARIF_TIDAK_VALID" });
    expect(terapkanOngkirMinimum(1, 1.5)).toEqual({ ok: false, kode: "TARIF_TIDAK_VALID" });
    expect(terapkanOngkirMinimum(-1, 1)).toEqual({ ok: false, kode: "INPUT_TIDAK_VALID" });
  });
});
