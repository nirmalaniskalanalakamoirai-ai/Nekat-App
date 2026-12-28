// Unit: rencana sinkron config → DB (fungsi murni, tanpa database).
import { bacaKonfigLokasi, type KonfigLokasi } from "@nekat/shared";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  bacaMultiGudangAktif,
  rencanakanSinkronLokasi,
  ringkasPerGudang,
  teksPerubahanLokasi,
  type PemakaianAktifLokasi,
  type StatusLokasiDb,
} from "./sinkron-lokasi.js";

// Koordinat UJI fiktif (bukan lokasi asli, keputusan #3 belum diisi).
const konfig = (ubah: (k: KonfigLokasi) => void = () => undefined): KonfigLokasi => {
  const k: KonfigLokasi = bacaKonfigLokasi({
    versi: 1,
    uji: true,
    gudang: [{ kode: "g-uji", nama: "Gudang Uji", jenis: "PUSAT", lat: -6.2, lng: 106.6 }],
    zona: [
      {
        kode: "z-uji",
        namaKelurahan: "Kelurahan Uji",
        gudang: "g-uji",
        dropPoint: [
          { kode: "dp-a", nama: "DP A", lat: -6.2, lng: 106.6, radiusMeter: 2500 },
          {
            kode: "dp-b",
            nama: "DP B",
            alamatPublik: "Warung B",
            jamAmbil: "08.00–17.00",
            lat: -6.21,
            lng: 106.61,
            radiusMeter: 2000,
          },
        ],
      },
    ],
  });
  ubah(k);
  return k;
};

const KOSONG: StatusLokasiDb = { gudang: [], zona: [], dropPoint: [] };

/** Status DB yang persis sesuai `konfig()`. */
const sesuai = (): StatusLokasiDb => ({
  gudang: [{ id: "1", kode: "g-uji", nama: "Gudang Uji", jenis: "PUSAT", aktif: true }],
  zona: [
    {
      id: "2",
      kode: "z-uji",
      namaKelurahan: "Kelurahan Uji",
      gudang: "g-uji",
      dropPointPusat: "dp-a",
      aktif: true,
    },
  ],
  dropPoint: [
    {
      id: "3",
      kode: "dp-a",
      zona: "z-uji",
      gudang: "g-uji",
      nama: "DP A",
      alamatPublik: null,
      jamAmbil: null,
      aktif: true,
    },
    {
      id: "4",
      kode: "dp-b",
      zona: "z-uji",
      gudang: "g-uji",
      nama: "DP B",
      alamatPublik: "Warung B",
      jamAmbil: "08.00–17.00",
      aktif: true,
    },
  ],
});

describe("rencanakanSinkronLokasi", () => {
  it("DB kosong → TAMBAH semua, urut gudang → zona → drop point", () => {
    const r = rencanakanSinkronLokasi(konfig(), KOSONG);
    expect(r.konflik).toEqual([]);
    expect(r.langkah.map((l) => `${l.aksi} ${l.jenis} ${l.kode}`)).toEqual([
      "TAMBAH gudang g-uji",
      "TAMBAH zona z-uji",
      "TAMBAH drop_point dp-a",
      "TAMBAH drop_point dp-b",
    ]);
    expect(r.langkah[1]).toMatchObject({
      sesudah: { dropPointPusat: "dp-a", gudang: "g-uji", aktif: true },
    });
    // Koordinat & radius tidak pernah masuk ke DB (M7).
    expect(JSON.stringify(r.langkah)).not.toMatch(/lat|lng|radius/);
  });

  it("DB sudah sesuai → 0 langkah (idempoten)", () => {
    expect(rencanakanSinkronLokasi(konfig(), sesuai())).toEqual({
      langkah: [],
      konflik: [],
      konflikPemakaian: [],
      peringatan: [],
    });
  });

  it("UBAH hanya memuat kolom yang berubah", () => {
    const k = konfig((x) => {
      const dp = x.zona[0]?.dropPoint[1];
      if (dp) (dp as { nama: string }).nama = "DP B Baru";
    });
    const r = rencanakanSinkronLokasi(k, sesuai());
    expect(r.langkah).toEqual([
      {
        aksi: "UBAH",
        jenis: "drop_point",
        kode: "dp-b",
        sebelum: { nama: "DP B" },
        sesudah: { nama: "DP B Baru" },
      },
    ]);
  });

  it("drop point pusat = drop point pertama; urutan berubah → UBAH zona", () => {
    const k = konfig((x) => {
      x.zona[0]?.dropPoint.reverse();
    });
    const r = rencanakanSinkronLokasi(k, sesuai());
    expect(r.langkah).toEqual([
      {
        aksi: "UBAH",
        jenis: "zona",
        kode: "z-uji",
        sebelum: { dropPointPusat: "dp-a" },
        sesudah: { dropPointPusat: "dp-b" },
      },
    ]);
  });

  it("hilang dari config & masih aktif → LEPAS (drop point → zona → gudang); sudah nonaktif → dibiarkan", () => {
    const s = sesuai();
    const status: StatusLokasiDb = {
      gudang: [
        ...s.gudang,
        { id: "9", kode: "g-lama", nama: "Lama", jenis: "CABANG", aktif: true },
      ],
      zona: [
        ...s.zona,
        {
          id: "8",
          kode: "z-lama",
          namaKelurahan: "Lama",
          gudang: "g-lama",
          dropPointPusat: "dp-lama",
          aktif: true,
        },
        {
          id: "7",
          kode: "z-arsip",
          namaKelurahan: "Arsip",
          gudang: "g-uji",
          dropPointPusat: null,
          aktif: false,
        },
      ],
      dropPoint: [
        ...s.dropPoint,
        {
          id: "6",
          kode: "dp-lama",
          zona: "z-lama",
          gudang: "g-lama",
          nama: "Lama",
          alamatPublik: null,
          jamAmbil: null,
          aktif: true,
        },
      ],
    };
    const r = rencanakanSinkronLokasi(konfig(), status);
    expect(r.langkah.map((l) => `${l.aksi} ${l.jenis} ${l.kode}`)).toEqual([
      "LEPAS drop_point dp-lama",
      "LEPAS zona z-lama",
      "LEPAS gudang g-lama",
    ]);
  });

  it("entri nonaktif yang kembali ke config → diaktifkan lagi", () => {
    const s = sesuai();
    const status: StatusLokasiDb = {
      ...s,
      dropPoint: s.dropPoint.map((d) => (d.kode === "dp-b" ? { ...d, aktif: false } : d)),
    };
    const r = rencanakanSinkronLokasi(konfig(), status);
    expect(r.langkah).toEqual([
      {
        aksi: "UBAH",
        jenis: "drop_point",
        kode: "dp-b",
        sebelum: { aktif: false },
        sesudah: { aktif: true },
      },
    ]);
  });

  it("drop point pindah zona → konflik", () => {
    const k = konfig((x) => {
      const z = x.zona[0];
      if (!z) return;
      const [dpA, dpB] = z.dropPoint;
      if (!dpA || !dpB) return;
      x.zona = [
        { ...z, dropPoint: [dpA] },
        { kode: "z-dua", namaKelurahan: "Kelurahan Dua", gudang: "g-uji", dropPoint: [dpB] },
      ];
    });
    const r = rencanakanSinkronLokasi(k, sesuai());
    expect(r.konflik).toHaveLength(1);
    expect(r.konflik[0]).toMatch(/dp-b terdaftar di zona z-uji.*z-dua.*kode drop point baru/);
  });

  describe("pagar pemakaian aktif (Z-03, default sementara)", () => {
    const tanpaPemakaian = {
      zonaSlotDibuka: [],
      zonaGrupBelumFinal: [],
      dropPointPesertaHidup: [],
      gudangGrupBelumFinal: [],
    };
    // DB punya z-lama (+dp-lama, g-lama) yang sudah tidak ada di config.
    const denganLama = (pemakaian: PemakaianAktifLokasi): StatusLokasiDb => {
      const s = sesuai();
      return {
        pemakaian,
        gudang: [
          ...s.gudang,
          { id: "9", kode: "g-lama", nama: "Lama", jenis: "CABANG", aktif: true },
        ],
        zona: [
          ...s.zona,
          {
            id: "8",
            kode: "z-lama",
            namaKelurahan: "Lama",
            gudang: "g-lama",
            dropPointPusat: "dp-lama",
            aktif: true,
          },
        ],
        dropPoint: [
          ...s.dropPoint,
          {
            id: "6",
            kode: "dp-lama",
            zona: "z-lama",
            gudang: "g-lama",
            nama: "Lama",
            alamatPublik: null,
            jamAmbil: null,
            aktif: true,
          },
        ],
      };
    };

    it("tanpa pemakaian aktif → tidak ada konflik pemakaian", () => {
      expect(
        rencanakanSinkronLokasi(konfig(), denganLama(tanpaPemakaian)).konflikPemakaian,
      ).toEqual([]);
    });

    it("lepas zona/drop point/gudang yang masih dipakai → konflik pemakaian per entri", () => {
      const r = rencanakanSinkronLokasi(
        konfig(),
        denganLama({
          zonaSlotDibuka: ["z-lama"],
          zonaGrupBelumFinal: ["z-lama"],
          dropPointPesertaHidup: ["dp-lama"],
          gudangGrupBelumFinal: ["g-lama"],
        }),
      );
      expect(r.konflik).toEqual([]);
      expect(r.konflikPemakaian).toEqual([
        "drop point dp-lama dilepas saat masih dipilih peserta grup belum final",
        "zona z-lama dilepas saat masih ada slot kirim DIBUKA & grup belum final",
        "gudang g-lama dilepas saat masih menerima grup belum final",
      ]);
      // Langkah tetap dihitung (untuk pratinjau --kering).
      expect(r.langkah.filter((l) => l.aksi === "LEPAS")).toHaveLength(3);
    });

    it("pemakaian pada entri yang TIDAK dilepas tidak menimbulkan konflik", () => {
      const r = rencanakanSinkronLokasi(konfig(), {
        ...sesuai(),
        pemakaian: {
          zonaSlotDibuka: ["z-uji"],
          zonaGrupBelumFinal: ["z-uji"],
          dropPointPesertaHidup: ["dp-a"],
          gudangGrupBelumFinal: ["g-uji"],
        },
      });
      expect(r).toEqual({ langkah: [], konflik: [], konflikPemakaian: [], peringatan: [] });
    });

    it("zona pindah gudang saat slot DIBUKA → konflik; tanpa pemakaian → boleh", () => {
      const k = konfig((x) => {
        x.gudang.push({ kode: "g-dua", nama: "Cabang", jenis: "CABANG", lat: -6.3, lng: 106.7 });
        const z = x.zona[0];
        if (z) z.gudang = "g-dua";
      });
      const dipakai = rencanakanSinkronLokasi(k, {
        ...sesuai(),
        pemakaian: { ...tanpaPemakaian, zonaSlotDibuka: ["z-uji"] },
      });
      expect(dipakai.konflikPemakaian).toEqual([
        "zona z-uji pindah gudang g-uji → g-dua saat masih ada slot kirim DIBUKA",
      ]);
      expect(rencanakanSinkronLokasi(k, sesuai()).konflikPemakaian).toEqual([]);
    });
  });

  it("teksPerubahanLokasi: satu baris yang bisa dibaca manusia", () => {
    const [tambah] = rencanakanSinkronLokasi(konfig(), KOSONG).langkah;
    if (!tambah) throw new Error("tidak ada langkah");
    expect(teksPerubahanLokasi(tambah)).toBe(
      '+ gudang g-uji (nama="Gudang Uji", jenis="PUSAT", aktif=true)',
    );
    expect(
      teksPerubahanLokasi({
        aksi: "UBAH",
        jenis: "zona",
        kode: "z",
        sebelum: { aktif: false },
        sesudah: { aktif: true },
      }),
    ).toBe("~ zona z: aktif false → true");
    expect(
      teksPerubahanLokasi({ aksi: "LEPAS", jenis: "zona", kode: "z", hasil: "DINONAKTIFKAN" }),
    ).toBe("- zona z → DINONAKTIFKAN");
  });

  describe("T-078a", () => {
    const duaGudang = () =>
      konfig((x) => {
        x.gudang.push({ kode: "g-dua", nama: "Cabang", jenis: "CABANG", lat: -6.3, lng: 106.7 });
      });

    it("TC-MG-003: pagar K7 — MULTI_GUDANG_AKTIF bukan true + 2 gudang → konflik keras yang menyebut env; true → lolos", () => {
      const mati = rencanakanSinkronLokasi(duaGudang(), sesuai());
      expect(mati.konflik).toHaveLength(1);
      expect(mati.konflik[0]).toMatch(
        /2 gudang aktif.*MULTI_GUDANG_AKTIF bukan true.*tidak bisa --paksa/,
      );
      expect(
        rencanakanSinkronLokasi(duaGudang(), sesuai(), { multiGudangAktif: false }).konflik,
      ).toEqual(mati.konflik);
      expect(
        rencanakanSinkronLokasi(duaGudang(), sesuai(), { multiGudangAktif: true }).konflik,
      ).toEqual([]);
      // Satu gudang: tidak terpengaruh pagar (perilaku Fase 1).
      expect(rencanakanSinkronLokasi(konfig(), sesuai()).konflik).toEqual([]);
      expect(bacaMultiGudangAktif("true")).toBe(true);
      for (const v of [undefined, "", "false", "TRUE", "1", " true"]) {
        expect(bacaMultiGudangAktif(v)).toBe(false);
      }
    });

    it("TC-MG-004: pemakaian Z-03 menghitung pesanan individu berjalan & paket belum akhir", () => {
      const s = sesuai();
      const status: StatusLokasiDb = {
        ...s,
        gudang: [
          ...s.gudang,
          { id: "9", kode: "g-dua", nama: "Cabang", jenis: "CABANG", aktif: true },
        ],
        pemakaian: {
          zonaSlotDibuka: [],
          zonaGrupBelumFinal: [],
          dropPointPesertaHidup: [],
          gudangGrupBelumFinal: [],
          zonaPesananIndividu: ["z-uji"],
          dropPointPesananIndividu: ["dp-b"],
          gudangPesananIndividu: [],
          zonaPaketBerjalan: ["z-uji"],
          dropPointPaketBerjalan: [],
          gudangPaketBerjalan: ["g-dua"],
        },
      };
      // Zona pindah ke g-dua (masih ada pesanan individu & paket) dan dp-b dilepas; g-uji tetap.
      const k = konfig((x) => {
        x.gudang.push({ kode: "g-dua", nama: "Cabang", jenis: "CABANG", lat: -6.3, lng: 106.7 });
        const z = x.zona[0];
        if (z) {
          z.gudang = "g-dua";
          z.dropPoint = z.dropPoint.filter((d) => d.kode === "dp-a");
        }
      });
      expect(
        rencanakanSinkronLokasi(k, status, { multiGudangAktif: true }).konflikPemakaian,
      ).toEqual([
        "zona z-uji pindah gudang g-uji → g-dua saat masih ada pesanan individu berjalan & paket belum selesai",
        "drop point dp-b dilepas saat masih dipilih pesanan individu berjalan",
      ]);
      // Gudang dengan paket belum selesai dilepas → konflik pemakaian.
      const tanpaDua = rencanakanSinkronLokasi(konfig(), status);
      expect(tanpaDua.konflikPemakaian).toEqual([
        "gudang g-dua dilepas saat masih memenuhi paket belum selesai",
      ]);
    });

    it("Z-02: drop point NONAKTIF di zona yang pindah gudang ikut dipindah (tetap nonaktif); idempoten", () => {
      const s = sesuai();
      const status: StatusLokasiDb = {
        ...s,
        gudang: [
          ...s.gudang,
          { id: "9", kode: "g-dua", nama: "Cabang", jenis: "CABANG", aktif: true },
        ],
        dropPoint: [
          ...s.dropPoint,
          {
            id: "7",
            kode: "dp-mati",
            zona: "z-uji",
            gudang: "g-uji",
            nama: "Mati",
            alamatPublik: null,
            jamAmbil: null,
            aktif: false,
          },
        ],
      };
      const k = konfig((x) => {
        x.gudang.push({ kode: "g-dua", nama: "Cabang", jenis: "CABANG", lat: -6.3, lng: 106.7 });
        const z = x.zona[0];
        if (z) z.gudang = "g-dua";
      });
      const r = rencanakanSinkronLokasi(k, status, { multiGudangAktif: true });
      expect(r.langkah.find((l) => l.kode === "dp-mati")).toEqual({
        aksi: "UBAH",
        jenis: "drop_point",
        kode: "dp-mati",
        sebelum: { gudang: "g-uji" },
        sesudah: { gudang: "g-dua" },
      });
      // Sudah ikut → tidak ada langkah untuknya.
      const sesudah: StatusLokasiDb = {
        ...status,
        dropPoint: status.dropPoint.map((d) =>
          d.kode === "dp-mati" ? { ...d, gudang: "g-dua" } : d,
        ),
      };
      expect(
        rencanakanSinkronLokasi(k, sesudah, { multiGudangAktif: true }).langkah.some(
          (l) => l.kode === "dp-mati",
        ),
      ).toBe(false);
    });

    it("TC-MG-002 (rencana): peringatan tumpang tindih ada di rencana; ringkas per gudang", () => {
      const k = konfig((x) => {
        x.gudang.push({ kode: "g-dua", nama: "Cabang", jenis: "CABANG", lat: -6.3, lng: 106.7 });
        x.zona.push({
          kode: "z-dua",
          namaKelurahan: "Kelurahan Dua",
          gudang: "g-dua",
          dropPoint: [{ kode: "dp-c", nama: "DP C", lat: -6.2, lng: 106.62, radiusMeter: 2000 }],
        });
      });
      const r = rencanakanSinkronLokasi(k, sesuai(), { multiGudangAktif: true });
      expect(r.peringatan).toEqual([
        "drop point dp-a (zona z-uji, gudang g-uji) tumpang tindih dengan dp-c (zona z-dua, gudang g-dua)",
        "drop point dp-b (zona z-uji, gudang g-uji) tumpang tindih dengan dp-c (zona z-dua, gudang g-dua)",
      ]);
      expect(ringkasPerGudang(k, r)).toEqual([
        { kode: "g-uji", zona: ["z-uji"], langkah: 0 },
        { kode: "g-dua", zona: ["z-dua"], langkah: 3 },
      ]);
    });

    it("config contoh multi-gudang sah (2 gudang, zona masing-masing, tanpa tumpang tindih)", () => {
      const k = bacaKonfigLokasi(
        JSON.parse(
          readFileSync(
            new URL("../../../config/lokasi.multi-gudang.example.json", import.meta.url),
            "utf8",
          ),
        ) as unknown,
      );
      expect(k.uji).toBe(true);
      expect(k.gudang.map((g) => g.jenis).sort()).toEqual(["CABANG", "PUSAT"]);
      for (const g of k.gudang) expect(k.zona.some((z) => z.gudang === g.kode)).toBe(true);
      const r = rencanakanSinkronLokasi(k, KOSONG, { multiGudangAktif: true });
      expect(r.konflik).toEqual([]);
      expect(r.peringatan).toEqual([]);
      expect(rencanakanSinkronLokasi(k, KOSONG).konflik).toHaveLength(1);
    });
  });
});
