import { describe, expect, it } from "vitest";
import { KATALOG_TEMPLATE_WA } from "../notifikasi/templat.js";
import {
  grupSelesaiKirim,
  himpunanPaketSama,
  kedaluwarsaWaPaket,
  kodePaket,
  kunciWaPaket,
  perluAlertPicking,
  slotSiapDaftarAntar,
  STATUS_PAKET,
  statusBerikutPaket,
  susunDaftarAntar,
  transisiPaket,
  waPaketKritis,
  type PaketMuatan,
} from "./index.js";

const JAM = 3_600_000;

describe("transisiPaket (status kirim hanya maju)", () => {
  it("antar rumah: DIKEMAS → DIKIRIM → DITERIMA dengan WA-12 / WA-14", () => {
    const a = transisiPaket("ANTAR_RUMAH", "DIKEMAS", "DIKIRIM");
    expect(a).toEqual({
      ok: true,
      transisi: {
        dari: "DIKEMAS",
        ke: "DIKIRIM",
        pesertaDari: "DIPROSES",
        pesertaKe: "DIKIRIM",
        template: "pesanan_diantar",
        butuhTotp: false,
        antarGagal: false,
      },
    });
    const b = transisiPaket("ANTAR_RUMAH", "DIKIRIM", "DITERIMA");
    expect(b.ok && b.transisi.template).toBe("pesanan_diterima");
  });

  it("antar gagal (O-11): DIKIRIM → SIAP_DIAMBIL memakai WA-13c", () => {
    const t = transisiPaket("ANTAR_RUMAH", "DIKIRIM", "SIAP_DIAMBIL");
    expect(t.ok && t.transisi).toMatchObject({ template: "pesanan_antar_gagal", antarGagal: true });
  });

  it("drop point: DIKEMAS → SIAP_DIAMBIL (WA-13) → DITERIMA", () => {
    const t = transisiPaket("DROP_POINT", "DIKEMAS", "SIAP_DIAMBIL");
    expect(t.ok && t.transisi).toMatchObject({
      template: "pesanan_siap_diambil",
      pesertaKe: "SIAP_DIAMBIL",
    });
    expect(transisiPaket("DROP_POINT", "SIAP_DIAMBIL", "DITERIMA").ok).toBe(true);
  });

  it("semua pasangan mundur, lompat, sama, atau salah cara kirim ditolak", () => {
    const sah = new Set([
      "ANTAR_RUMAH:DIKEMAS:DIKIRIM",
      "ANTAR_RUMAH:DIKIRIM:DITERIMA",
      "ANTAR_RUMAH:DIKIRIM:SIAP_DIAMBIL",
      "ANTAR_RUMAH:SIAP_DIAMBIL:DITERIMA",
      "DROP_POINT:DIKEMAS:SIAP_DIAMBIL",
      "DROP_POINT:SIAP_DIAMBIL:DITERIMA",
      "ANTAR_RUMAH:SIAP_DIAMBIL:TIDAK_DIAMBIL",
      "DROP_POINT:SIAP_DIAMBIL:TIDAK_DIAMBIL",
    ]);
    const urutan = (s: string) => STATUS_PAKET.indexOf(s as (typeof STATUS_PAKET)[number]);
    for (const cara of ["ANTAR_RUMAH", "DROP_POINT"]) {
      for (const dari of STATUS_PAKET) {
        for (const ke of STATUS_PAKET) {
          const t = transisiPaket(cara, dari, ke);
          const kunci = `${cara}:${dari}:${ke}`;
          expect(t.ok, kunci).toBe(sah.has(kunci));
          // Tidak ada transisi sah yang mundur.
          if (t.ok) expect(urutan(ke)).toBeGreaterThan(urutan(dari));
          if (dari === ke) expect(t).toEqual({ ok: false, kode: "STATUS_SAMA" });
        }
      }
    }
    expect(transisiPaket("DROP_POINT", "DITERIMA", "DIKEMAS")).toEqual({
      ok: false,
      kode: "TRANSISI_TIDAK_DIIZINKAN",
    });
    expect(transisiPaket("KURIR", "DIKEMAS", "DIKIRIM").ok).toBe(false);
    expect(transisiPaket("DROP_POINT", "DIKEMAS", "HILANG")).toEqual({
      ok: false,
      kode: "STATUS_TIDAK_DIKENAL",
    });
  });

  it("statusBerikutPaket untuk tombol panel", () => {
    expect(statusBerikutPaket("ANTAR_RUMAH", "DIKIRIM")).toEqual(["DITERIMA", "SIAP_DIAMBIL"]);
    expect(statusBerikutPaket("DROP_POINT", "SIAP_DIAMBIL")).toEqual(["DITERIMA", "TIDAK_DIAMBIL"]);
    expect(statusBerikutPaket("ANTAR_RUMAH", "TIDAK_DIAMBIL")).toEqual([]);
    expect(statusBerikutPaket("DROP_POINT", "DIKEMAS")).toEqual(["SIAP_DIAMBIL"]);
    expect(statusBerikutPaket("DROP_POINT", "DITERIMA")).toEqual([]);
    expect(statusBerikutPaket("?", "DIKEMAS")).toEqual([]);
  });

  it("template WA paket ada di katalog T-035 dan sifat kritis sama", () => {
    for (const t of [
      "pesanan_diantar",
      "pesanan_siap_diambil",
      "pesanan_antar_gagal",
      "pesanan_diterima",
    ] as const) {
      expect(KATALOG_TEMPLATE_WA[t].kritis).toBe(waPaketKritis(t));
    }
  });

  it("kunci WA & kode paket", () => {
    expect(kunciWaPaket("pesanan_diantar", "P-ID", "A-ID")).toBe(
      "wa:pesanan_diantar:paket:p-id:a-id",
    );
    expect(kodePaket("AB12CD", 3)).toBe("AB12CD-3");
  });

  it("kedaluwarsa WA: 12 = akhir slot (atau +1 jam bila sudah lewat), lainnya +72 jam", () => {
    const s = new Date("2030-01-01T05:00:00Z");
    const akhir = new Date("2030-01-01T08:00:00Z");
    expect(kedaluwarsaWaPaket("pesanan_diantar", akhir, s)).toEqual(akhir);
    expect(kedaluwarsaWaPaket("pesanan_diantar", s, akhir).getTime()).toBe(akhir.getTime() + JAM);
    expect(kedaluwarsaWaPaket("pesanan_diterima", akhir, s).getTime()).toBe(s.getTime() + 72 * JAM);
  });
});

describe("tidak diambil (F-28, PK-13)", () => {
  it("SIAP_DIAMBIL → TIDAK_DIAMBIL: peserta DITERIMA (dianggap diterima), tanpa WA, wajib TOTP", () => {
    for (const cara of ["DROP_POINT", "ANTAR_RUMAH"]) {
      const t = transisiPaket(cara, "SIAP_DIAMBIL", "TIDAK_DIAMBIL");
      expect(t.ok && t.transisi).toEqual({
        dari: "SIAP_DIAMBIL",
        ke: "TIDAK_DIAMBIL",
        pesertaDari: "SIAP_DIAMBIL",
        pesertaKe: "DITERIMA",
        template: null,
        butuhTotp: true,
        antarGagal: false,
      });
    }
    // Hanya dari drop point: paket yang masih dikemas / sedang diantar tidak bisa "tidak diambil".
    expect(transisiPaket("ANTAR_RUMAH", "DIKIRIM", "TIDAK_DIAMBIL").ok).toBe(false);
    expect(transisiPaket("DROP_POINT", "DIKEMAS", "TIDAK_DIAMBIL").ok).toBe(false);
    expect(transisiPaket("DROP_POINT", "TIDAK_DIAMBIL", "DITERIMA").ok).toBe(false);
    // Transisi lain tidak butuh TOTP.
    const d = transisiPaket("DROP_POINT", "SIAP_DIAMBIL", "DITERIMA");
    expect(d.ok && d.transisi.butuhTotp).toBe(false);
  });

  it("G13: TIDAK_DIAMBIL dihitung status akhir", () => {
    expect(grupSelesaiKirim(["DITERIMA", "TIDAK_DIAMBIL"], ["DITERIMA", "DITERIMA"])).toBe(true);
    expect(grupSelesaiKirim(["TIDAK_DIAMBIL", "SIAP_DIAMBIL"], ["DITERIMA", "SIAP_DIAMBIL"])).toBe(
      false,
    );
  });
});

describe("grupSelesaiKirim (G13)", () => {
  it("semua paket DITERIMA dan tidak ada peserta di tahap kirim", () => {
    expect(grupSelesaiKirim(["DITERIMA", "DITERIMA"], ["DITERIMA", "DIREFUND", "DITERIMA"])).toBe(
      true,
    );
    expect(grupSelesaiKirim(["DITERIMA", "SIAP_DIAMBIL"], ["DITERIMA", "SIAP_DIAMBIL"])).toBe(
      false,
    );
    expect(grupSelesaiKirim(["DITERIMA"], ["DITERIMA", "TERKUNCI"])).toBe(false);
    expect(grupSelesaiKirim([], ["DIREFUND"])).toBe(false);
  });
});

const p = (
  id: string,
  berat: number,
  cara: "ANTAR_RUMAH" | "DROP_POINT" = "ANTAR_RUMAH",
  dp: string | null = null,
): PaketMuatan => ({
  paketId: id,
  kode: `K-${id}`,
  caraKirim: cara,
  dropPointId: cara === "DROP_POINT" ? (dp ?? "dp1") : null,
  beratGram: berat,
  beratTidakLengkap: berat === 0,
});

describe("susunDaftarAntar (first-fit-decreasing, armada terkecil yang cukup)", () => {
  const armada = [
    { kode: "PICKUP", kapasitasGram: 1000 },
    { kode: "MOTOR", kapasitasGram: 100 },
    { kode: "TOSSA", kapasitasGram: 400 },
  ];

  it("muatan kecil → satu unit diperkecil ke armada terkecil yang cukup", () => {
    const u = susunDaftarAntar([p("a", 30), p("b", 50)], armada);
    expect(u.unit).toEqual([
      {
        unitKe: 1,
        armadaKode: "MOTOR",
        kapasitasGram: 100,
        muatanGram: 80,
        stop: [
          { paketId: "a", urutan: 1 },
          { paketId: "b", urutan: 2 },
        ],
      },
    ]);
    expect(u.tanpaArmada).toEqual([]);
  });

  it("melebihi armada terbesar → beberapa unit; paket tidak dibelah; Σ muatan = Σ berat", () => {
    const paket = [p("a", 700), p("b", 600), p("c", 300), p("d", 200), p("e", 150)];
    const u = susunDaftarAntar(paket, armada);
    const semua = u.unit.flatMap((x) => x.stop.map((s) => s.paketId)).sort();
    expect(semua).toEqual(["a", "b", "c", "d", "e"]);
    expect(u.unit.reduce((s, x) => s + x.muatanGram, 0)).toBe(1950);
    for (const x of u.unit) expect(x.muatanGram).toBeLessThanOrEqual(x.kapasitasGram);
    // FFD: 700+300 | 600+200+150 → dua unit PICKUP.
    expect(u.unit.map((x) => [x.armadaKode, x.muatanGram])).toEqual([
      ["PICKUP", 1000],
      ["PICKUP", 950],
    ]);
  });

  it("paket lebih berat dari armada terbesar → tanpa armada (ARMADA_TIDAK_CUKUP)", () => {
    const u = susunDaftarAntar([p("a", 1001), p("b", 10)], armada);
    expect(u.tanpaArmada).toEqual([{ paketId: "a", alasan: "ARMADA_TIDAK_CUKUP" }]);
    expect(u.unit).toHaveLength(1);
  });

  it("tanpa armada aktif berkapasitas → semua ARMADA_KOSONG", () => {
    const u = susunDaftarAntar(
      [p("a", 1), p("b", 2, "DROP_POINT")],
      [{ kode: "X", kapasitasGram: 0 }],
    );
    expect(u.unit).toEqual([]);
    expect(u.tanpaArmada.map((t) => t.alasan)).toEqual(["ARMADA_KOSONG", "ARMADA_KOSONG"]);
  });

  it("urutan sederhana: serah drop point dulu (dikelompokkan), lalu antar rumah; ringkasan tanpa PII", () => {
    const u = susunDaftarAntar(
      [
        p("r2", 5),
        p("x", 5, "DROP_POINT", "dp2"),
        p("r1", 5),
        p("y", 5, "DROP_POINT", "dp1"),
        p("z", 0),
      ],
      armada,
    );
    expect(u.unit[0]?.stop.map((s) => s.paketId)).toEqual(["y", "x", "r1", "r2", "z"]);
    expect(u).toMatchObject({
      totalBeratGram: 20,
      jumlahStopAntar: 3,
      jumlahPaketDropPoint: 2,
      jumlahDropPoint: 2,
      beratTidakLengkap: true,
    });
  });

  it("deterministik & menolak berat tidak valid", () => {
    const paket = [p("a", 300), p("b", 300), p("c", 300), p("d", 300)];
    expect(susunDaftarAntar(paket, armada)).toEqual(susunDaftarAntar([...paket].reverse(), armada));
    expect(() => susunDaftarAntar([p("a", -1)], armada)).toThrow(RangeError);
    expect(() => susunDaftarAntar([p("a", 1.5)], armada)).toThrow(RangeError);
  });

  it("himpunanPaketSama mengabaikan urutan", () => {
    expect(himpunanPaketSama(["a", "b"], ["b", "a"])).toBe(true);
    expect(himpunanPaketSama(["a", "b"], ["a", "b", "c"])).toBe(false);
    expect(himpunanPaketSama(["a", "a"], ["a", "b"])).toBe(false);
  });
});

describe("aturan picking pasca cut-off", () => {
  const mulai = new Date("2030-01-02T02:00:00Z");

  it("alert PICKING_BELUM_TERKIRIM: GAGAL selalu; MENUNGGU hanya bila menit siap picking terisi & tercapai", () => {
    const dasar = { mulaiSlot: mulai, sekarang: new Date(mulai.getTime() - 2 * JAM) };
    expect(perluAlertPicking({ ...dasar, statusOutbox: "TERKIRIM", menitSiapPicking: 0 })).toBe(
      false,
    );
    expect(perluAlertPicking({ ...dasar, statusOutbox: "GAGAL", menitSiapPicking: null })).toBe(
      true,
    );
    expect(perluAlertPicking({ ...dasar, statusOutbox: "MENUNGGU", menitSiapPicking: null })).toBe(
      false,
    );
    expect(perluAlertPicking({ ...dasar, statusOutbox: "MENUNGGU", menitSiapPicking: 120 })).toBe(
      true,
    );
    expect(perluAlertPicking({ ...dasar, statusOutbox: "MENUNGGU", menitSiapPicking: 60 })).toBe(
      false,
    );
  });

  it("daftar antar: slot DITUTUP + paket berubah; tunggu picking yang masih diulang sampai waktu siap", () => {
    const o = {
      statusSlot: "DITUTUP",
      adaPaket: true,
      himpunanBerubah: true,
      pickingMenunggu: 0,
      mulaiSlot: mulai,
      menitSiapPicking: null,
      sekarang: new Date(mulai.getTime() - 5 * JAM),
    };
    expect(slotSiapDaftarAntar(o)).toBe(true);
    expect(slotSiapDaftarAntar({ ...o, statusSlot: "DIBUKA" })).toBe(false);
    expect(slotSiapDaftarAntar({ ...o, himpunanBerubah: false })).toBe(false);
    expect(slotSiapDaftarAntar({ ...o, pickingMenunggu: 1 })).toBe(false);
    expect(slotSiapDaftarAntar({ ...o, pickingMenunggu: 1, sekarang: mulai })).toBe(true);
    expect(slotSiapDaftarAntar({ ...o, pickingMenunggu: 1, menitSiapPicking: 300 })).toBe(true);
  });
});
