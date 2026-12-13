// Unit pemilih pengingat J-03 (T-035, T-010 §4.3): jendela, penerima "terhitung" (F-17), kunci periode WIB.
import { describe, expect, it } from "vitest";
import {
  kunciWaGrupKurang,
  periodeHarianWib,
  pilihPengingatGrup,
  type GrupPengingat,
} from "./pengingat-wa.js";

const MENIT = 60_000;
const G = "11111111-1111-4111-8111-111111111111";
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const BATAS = new Date("2031-03-03T06:00:00Z"); // 13.00 WIB

const grup = (p: Partial<GrupPengingat> = {}): GrupPengingat => ({
  id: G,
  hostAkunId: A,
  batasTerbit: BATAS,
  anggota: [
    { akunId: A, berbarang: true, siap: true },
    { akunId: B, berbarang: true, siap: false },
    { akunId: C, berbarang: false, siap: false },
  ],
  kurangAkun: 1,
  kurangRp: 50_000,
  ...p,
});
const sebelum = (m: number) => new Date(BATAS.getTime() - m * MENIT);

describe("pilihPengingatGrup (J-03)", () => {
  it("sapu di luar jendela 180 menit → tidak ada; di dalam → WA-05 hanya ke akun berbarang", () => {
    expect(pilihPengingatGrup(grup(), sebelum(200), "sapu")).toEqual([]);
    const p = pilihPengingatGrup(grup(), sebelum(100), "sapu");
    expect(p.map((x) => [x.template, x.akunId])).toEqual([
      ["grup_kurang_akun", A],
      ["grup_kurang_akun", B],
    ]);
    expect(p[0]?.kunci).toBe(kunciWaGrupKurang(G, A, "20310303"));
    expect(p[0]?.parameter).toMatchObject({ kurangAkun: 1, batasPada: BATAS.toISOString() });
    expect(p[0]?.basiPada).toEqual(BATAS);
  });

  it("harian: semua grup sebelum batas; akun cukup tapi total kurang → WA-05b; minimum kosong → tidak ada", () => {
    expect(pilihPengingatGrup(grup(), sebelum(600), "harian")).toHaveLength(2);
    const b = pilihPengingatGrup(grup({ kurangAkun: 0 }), sebelum(600), "harian");
    expect(b.every((x) => x.template === "grup_kurang_total")).toBe(true);
    expect(b[0]?.parameter).toMatchObject({ kurangRp: 50_000 });
    expect(
      pilihPengingatGrup(grup({ kurangAkun: 0, kurangRp: null }), sebelum(600), "harian"),
    ).toEqual([]);
    expect(
      pilihPengingatGrup(grup({ kurangAkun: 0, kurangRp: 0 }), sebelum(600), "harian"),
    ).toEqual([]);
  });

  it("WA-05 dan WA-05b berbagi satu kunci per hari WIB (TC-NJ-39)", () => {
    const k1 = pilihPengingatGrup(grup(), sebelum(100), "sapu")[0]?.kunci;
    const k2 = pilihPengingatGrup(grup({ kurangAkun: 0 }), sebelum(90), "sapu")[0]?.kunci;
    expect(k1).toBe(k2);
  });

  it("batas − 30: WA-06 ke berbarang belum Siap (kritis, basi batas − 5); semua Siap → WA-06b ke host", () => {
    const p = pilihPengingatGrup(grup({ kurangAkun: 0, kurangRp: 0 }), sebelum(20), "sapu");
    expect(p.map((x) => [x.template, x.akunId, x.kritis])).toEqual([
      ["grup_pengingat_siap", B, true],
    ]);
    expect(p[0]?.basiPada).toEqual(sebelum(5));
    const siap = grup({
      kurangAkun: 0,
      kurangRp: 0,
      anggota: [
        { akunId: A, berbarang: true, siap: true },
        { akunId: B, berbarang: true, siap: true },
      ],
    });
    expect(
      pilihPengingatGrup(siap, sebelum(20), "sapu").map((x) => [x.template, x.akunId]),
    ).toEqual([["grup_pengingat_terbit", A]]);
    // Harian tidak mengirim WA-06/06b; lewat batas tidak ada pesan.
    expect(pilihPengingatGrup(siap, sebelum(20), "harian")).toEqual([]);
    expect(pilihPengingatGrup(grup(), BATAS, "sapu")).toEqual([]);
    // Lewat basi WA-06 (batas − 5): tidak menulis WA-06 lagi.
    expect(
      pilihPengingatGrup(grup({ kurangAkun: 0, kurangRp: 0 }), sebelum(4), "sapu").filter(
        (x) => x.template === "grup_pengingat_siap",
      ),
    ).toEqual([]);
  });

  it("periode WIB: 23.30 WIB dan 00.30 WIB berbeda hari", () => {
    expect(periodeHarianWib(new Date("2031-03-03T16:30:00Z"))).toBe("20310303");
    expect(periodeHarianWib(new Date("2031-03-03T17:30:00Z"))).toBe("20310304");
    expect(() => kunciWaGrupKurang("x", A, "20310303")).toThrow();
  });
});
