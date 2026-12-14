import { describe, expect, it } from "vitest";
import type { DetailPengirimanWeb } from "./api";
import { formatBerat, namaBerkas, peringatanSlot, ringkasHitungan } from "./pengiriman";

const DETAIL: DetailPengirimanWeb = {
  slot: {
    id: "s",
    tanggal: "2030-01-02",
    mulai: "09:00",
    selesai: "12:00",
    status: "DITUTUP",
    zona: { id: "z", nama: "Kel" },
    menitSiapPicking: 120,
    grupPerStatus: {},
    pickingPerStatus: {},
    paketPerStatus: {},
    versiDaftarAntar: 1,
  },
  picking: [],
  daftarPicking: [],
  paket: [],
  daftarAntar: null,
  bolehUbahStatus: false,
  bolehKontak: false,
};

describe("logika panel picking & antar", () => {
  it("format berat gram/kg", () => {
    expect(formatBerat(750)).toBe("750 g");
    expect(formatBerat(1250)).toBe("1,25 kg");
  });

  it("ringkasan hitungan berurutan label, status lain di belakang", () => {
    expect(ringkasHitungan({ DITERIMA: 1, DIKEMAS: 2 })).toBe("2 Dikemas · 1 Diterima");
    expect(ringkasHitungan({ X: 1 })).toBe("1 X");
    expect(ringkasHitungan({})).toBe("—");
  });

  it("peringatan: waktu siap picking kosong, picking gagal/menunggu, jadwal beda, tanpa armada", () => {
    expect(peringatanSlot(DETAIL)).toEqual([]);
    const p = peringatanSlot({
      ...DETAIL,
      slot: { ...DETAIL.slot, menitSiapPicking: null },
      picking: [
        { ...pk(), status: "GAGAL" },
        { ...pk(), status: "MENUNGGU", jadwalBeda: true },
      ],
      daftarAntar: {
        versi: 1,
        sumber: "SISTEM",
        dibuatPada: null,
        unit: [],
        tanpaArmada: [
          {
            paketId: "p",
            kode: "A-1",
            urutan: 1,
            caraKirim: "DROP_POINT",
            dropPoint: null,
            beratGram: 1,
            status: "DIKEMAS",
            alasan: "ARMADA_KOSONG",
          },
        ],
      },
    });
    expect(p).toHaveLength(5);
    expect(p.join(" ")).not.toMatch(/\+62|alamat/i);
  });

  it("nama berkas menandai unduhan berisi kontak", () => {
    expect(namaBerkas("daftar-antar", "2030-01-02", true)).toBe(
      "daftar-antar-2030-01-02-BERISI-KONTAK.csv",
    );
    expect(namaBerkas("picking", "2030-01-02")).toBe("picking-2030-01-02.csv");
  });
});

function pk(): DetailPengirimanWeb["picking"][number] {
  return {
    grupId: "g",
    kodeGrup: "AB23CD",
    statusGrup: "HARGA_TERKUNCI",
    kunci: "picking:g:v1",
    status: "TERKIRIM",
    percobaan: 1,
    galatTerakhir: null,
    terkirimPada: null,
    kirimSetelah: null,
    jadwalBeda: false,
  };
}
