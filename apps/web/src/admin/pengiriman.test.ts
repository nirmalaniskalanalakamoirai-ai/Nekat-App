import { describe, expect, it } from "vitest";
import { GalatAdmin, type DetailPengirimanWeb } from "./api";
import {
  bisaSerahKode,
  bolehUnduhPerGudang,
  formatBerat,
  keteranganKodeAmbil,
  kodeAmbilSah,
  normalisasiKodeAmbil,
  pesanSerahKode,
  statusButuhTotp,
  labelPemilikPicking,
  namaBerkas,
  peringatanSlot,
  ringkasHitungan,
  selBayarTunai,
  teksBayarTunai,
} from "./pengiriman";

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
  bolehSerahKode: false,
};

describe("T-052c pesanan individu di panel picking & antar", () => {
  it("teks bayar tunai sama dengan @nekat/domain teksBayarTunai", () => {
    expect(teksBayarTunai(125_000)).toBe("Bayar tunai Rp125.000");
    expect(teksBayarTunai(1_250_500)).toBe("Bayar tunai Rp1.250.500");
    expect(teksBayarTunai(500)).toBe("Bayar tunai Rp500");
    expect(selBayarTunai(25_000)).toBe("Bayar tunai Rp25.000");
    expect(selBayarTunai(null)).toBe("");
    expect(selBayarTunai(0)).toBe("");
    expect(selBayarTunai(undefined)).toBe("");
  });

  it("baris picking individu berlabel pesanan individu, bukan grup", () => {
    expect(
      labelPemilikPicking({ jenis: "INDIVIDU", kodeGrup: "NKT-1", statusGrup: "DITERBITKAN" }),
    ).toEqual({
      jenis: "Pesanan individu",
      kode: "NKT-1",
      status: "Belum lunas (bayar di tempat)",
    });
    expect(
      labelPemilikPicking({ jenis: "INDIVIDU", kodeGrup: "NKT-2", statusGrup: "LUNAS" }).status,
    ).toBe("Lunas");
    expect(labelPemilikPicking({ ...pk() }).jenis).toBe("Grup");
  });
});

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
            bayarTunaiRp: null,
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
    jenis: "GRUP",
    grupId: "g",
    invoiceId: null,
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

describe("T-062 kode ambil drop point di panel", () => {
  it("normalisasi & validasi sama dengan domain (tanpa karakter ambigu)", () => {
    expect(normalisasiKodeAmbil(" ab3-k9z ")).toBe("AB3K9Z");
    expect(kodeAmbilSah("ab3-k9z")).toBe(true);
    expect(kodeAmbilSah("AB0K9Z")).toBe(false);
    expect(kodeAmbilSah("ABIK9Z")).toBe(false);
    expect(kodeAmbilSah("AB3K9")).toBe(false);
  });

  it("TOTP: tidak diambil & serah drop point tanpa kode; antar rumah DITERIMA tidak", () => {
    expect(statusButuhTotp({ status: "SIAP_DIAMBIL" }, "DITERIMA")).toBe(true);
    expect(statusButuhTotp({ status: "SIAP_DIAMBIL" }, "TIDAK_DIAMBIL")).toBe(true);
    expect(statusButuhTotp({ status: "DIKIRIM" }, "DITERIMA")).toBe(false);
    expect(statusButuhTotp({ status: "DIKEMAS" }, "SIAP_DIAMBIL")).toBe(false);
  });

  it("tombol serah hanya paket SIAP_DIAMBIL di drop point; keterangan tanpa kode", () => {
    expect(bisaSerahKode({ status: "SIAP_DIAMBIL", dropPoint: "DP" })).toBe(true);
    expect(bisaSerahKode({ status: "SIAP_DIAMBIL", dropPoint: null })).toBe(false);
    expect(bisaSerahKode({ status: "DITERIMA", dropPoint: "DP" })).toBe(false);
    expect(keteranganKodeAmbil({ kodeAmbil: null })).toContain("belum membuka");
    expect(
      keteranganKodeAmbil({ kodeAmbil: { dipakai: false, terkunciSampai: null, diblokir: false } }),
    ).toContain("siap");
    expect(
      keteranganKodeAmbil({
        kodeAmbil: { dipakai: false, terkunciSampai: "2026-12-24T03:15:00Z", diblokir: false },
      }),
    ).toContain("10.15");
    expect(
      keteranganKodeAmbil({ kodeAmbil: { dipakai: false, terkunciSampai: null, diblokir: true } }),
    ).toContain("diblokir");
  });

  it("pesan salah / terkunci dari rincian respons", () => {
    const salah = new GalatAdmin(422, "KODE_AMBIL_SALAH", "Kode ambil salah.", [], {
      kode: "KODE_AMBIL_SALAH",
      sisaPercobaan: 2,
    });
    expect(pesanSerahKode(salah)).toContain("Sisa 2 percobaan");
    const kunci = new GalatAdmin(423, "KODE_AMBIL_TERKUNCI", "x", [], {
      terkunciSampai: "2026-12-24T03:15:00Z",
    });
    expect(pesanSerahKode(kunci)).toContain("10.15 WIB");
    expect(pesanSerahKode(new GalatAdmin(422, "DITOLAK", "Sudah dipakai."))).toBe("Sudah dipakai.");
    expect(pesanSerahKode(new Error("x"))).toBe("Gagal menyerahkan paket.");
  });
});

describe("T-080a panel per gudang", () => {
  it("unduhan dikunci bila slot > 1 gudang tanpa gudang dipilih; nama berkas memuat kode gudang", () => {
    const g1 = { id: "a", kode: "g-a", nama: "A" };
    const g2 = { id: "b", kode: "g-b", nama: "B" };
    expect(bolehUnduhPerGudang(DETAIL)).toBe(true);
    expect(bolehUnduhPerGudang({ ...DETAIL, gudang: [g1], gudangDipilih: g1 })).toBe(true);
    expect(bolehUnduhPerGudang({ ...DETAIL, gudang: [g1, g2], gudangDipilih: null })).toBe(false);
    expect(bolehUnduhPerGudang({ ...DETAIL, gudang: [g1, g2], gudangDipilih: g2 })).toBe(true);
    expect(namaBerkas("picking", "2030-01-02", false, "g-a")).toBe("picking-2030-01-02-g-a.csv");
    expect(namaBerkas("daftar-antar", "2030-01-02", true, "g/x")).toBe(
      "daftar-antar-2030-01-02-g_x-BERISI-KONTAK.csv",
    );
  });
});
