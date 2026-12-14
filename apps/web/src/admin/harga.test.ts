// Tes logika form "Harga & Margin" (T-037): isian kosong tetap null (tidak pernah 0), rupiah bulat tanpa
// pembulatan, persen maks 2 desimal, modal hanya mode lokal, timpaan hanya mode Gudang. ANGKA FIKTIF.
import { describe, expect, it } from "vitest";
import {
  badanDariForm,
  bacaPersen,
  bacaRupiah,
  formDariDetail,
  kunciGalat,
  petaGalat,
  type FormHarga,
} from "./harga";
import type { DetailHarga, SatuanHasil } from "./harga-api";

const selKosong = {
  hargaTerhitung: null,
  harga: null,
  margin: null,
  markupBp: null,
  valid: false,
  aktif: true,
  masalah: [],
};

function satuanHasil(o: Partial<SatuanHasil> = {}): SatuanHasil {
  return {
    id: "s1",
    jenis: "PCS_1",
    label: "1 pcs",
    isi: 1,
    isian: { SATUAN: null, MITRA_GROSIR: null, FRANCHISE: null },
    moqMitraGrosir: null,
    bolehGrup: true,
    modal: {
      efektifRp: null,
      sumber: null,
      tersimpanRp: null,
      sumberTersimpan: null,
      dataPada: null,
    },
    timpaan: null,
    sel: { SATUAN: selKosong, MITRA_GROSIR: selKosong, FRANCHISE: selKosong },
    tayang: false,
    statusTayang: "TIDAK_TAYANG",
    alasan: [],
    tampilan: null,
    hematGrupRp: null,
    ...o,
  };
}

function detail(s: SatuanHasil[]): DetailHarga {
  return {
    konteks: {
      sumberInventori: "local",
      ppnDikonfigurasi: false,
      levelAktif: ["SATUAN", "MITRA_GROSIR"],
      mitraWajibUntukTayang: false,
    },
    produk: { id: "p1", nama: "Gula", aktif: true, bebasPpn: false, kategoriKode: "gula" },
    versi: "0".repeat(32),
    hasil: {
      status: "TIDAK_TAYANG",
      ringkas: { satuan: 1, tayang: 0, tanpaHargaGrup: 0, status: "TIDAK_TAYANG" },
      bebasPpn: false,
      sku: [{ id: "k1", kodeSku: "G-1", namaVarian: null, aktif: true, satuan: s }],
    },
    peringatan: [],
    info: [],
    galat: [],
  };
}

describe("bacaRupiah / bacaPersen", () => {
  it("kosong → null (bukan 0)", () => {
    expect(bacaRupiah("")).toEqual({ ok: true, nilai: null });
    expect(bacaRupiah("  ")).toEqual({ ok: true, nilai: null });
    expect(bacaPersen("")).toEqual({ ok: true, nilai: null });
  });
  it("rupiah bulat dengan/tanpa Rp & pemisah ribuan", () => {
    expect(bacaRupiah("Rp1.500")).toEqual({ ok: true, nilai: 1500 });
    expect(bacaRupiah("rp 12.500")).toEqual({ ok: true, nilai: 12500 });
    expect(bacaRupiah("700")).toEqual({ ok: true, nilai: 700 });
  });
  it("desimal / koma / 0 / salah pemisah ditolak (tidak dibulatkan)", () => {
    for (const t of ["1500,5", "1.5", "0", "1.50", "-100", "abc"]) {
      expect(bacaRupiah(t).ok).toBe(false);
    }
  });
  it("persen maks 2 desimal, koma atau titik", () => {
    expect(bacaPersen("12,5")).toEqual({ ok: true, nilai: "12,5" });
    expect(bacaPersen("12.25 %")).toEqual({ ok: true, nilai: "12,25" });
    expect(bacaPersen("12,345").ok).toBe(false);
    expect(bacaPersen("-1").ok).toBe(false);
  });
});

describe("form ↔ badan", () => {
  it("produk baru: semua isian kosong; badan mengirim null untuk ketiga level", () => {
    const f = formDariDetail(detail([satuanHasil()]));
    expect(f.satuan["s1"]?.sel.SATUAN.teks).toBe("");
    expect(f.satuan["s1"]?.modal).toBe("");
    const b = badanDariForm(f, "local", {});
    expect(b).toEqual({
      ok: true,
      badan: {
        bebasPpn: false,
        satuan: [
          {
            id: "s1",
            sel: { SATUAN: null, MITRA_GROSIR: null, FRANCHISE: null },
            moqMitraGrosir: null,
            bolehGrup: true,
            modalRp: null,
          },
        ],
      },
    });
  });

  it("isian tersimpan dimuat apa adanya (persen/rupiah, modal manual)", () => {
    const f = formDariDetail(
      detail([
        satuanHasil({
          isian: {
            SATUAN: { mode: "PERSEN", persen: "12,5" },
            MITRA_GROSIR: { mode: "RUPIAH", rupiah: 1100 },
            FRANCHISE: null,
          },
          modal: {
            efektifRp: 1000,
            sumber: "MANUAL",
            tersimpanRp: 1000,
            sumberTersimpan: "MANUAL",
            dataPada: null,
          },
        }),
      ]),
    );
    expect(f.satuan["s1"]?.sel.SATUAN).toEqual({ mode: "PERSEN", teks: "12,5" });
    expect(f.satuan["s1"]?.sel.MITRA_GROSIR).toEqual({ mode: "RUPIAH", teks: "1100" });
    expect(f.satuan["s1"]?.modal).toBe("1000");
  });

  it("galat format per isian; tidak ada badan", () => {
    const f: FormHarga = formDariDetail(detail([satuanHasil()]));
    const s = f.satuan["s1"];
    if (!s) throw new Error("satuan");
    s.sel.SATUAN = { mode: "RUPIAH", teks: "1.200,5" };
    s.moq = "0";
    const b = badanDariForm(f, "local", {});
    expect(b.ok).toBe(false);
    if (!b.ok) {
      expect(Object.keys(b.galat).sort()).toEqual([
        kunciGalat("s1", "SATUAN"),
        kunciGalat("s1", "moq"),
      ]);
    }
  });

  it("mode Gudang: modal tidak dikirim; timpaan dikirim / dicabut", () => {
    const f = formDariDetail(detail([satuanHasil()]));
    const s = f.satuan["s1"];
    if (!s) throw new Error("satuan");
    const tanpa = badanDariForm(f, "gudang", { s1: null });
    expect(tanpa.ok && tanpa.badan.satuan[0]).not.toHaveProperty("modalRp");
    expect(tanpa.ok && tanpa.badan.satuan[0]).not.toHaveProperty("timpaan");
    const cabut = badanDariForm(f, "gudang", {
      s1: { modalRp: 900, catatan: "lama", kedaluwarsaPada: null },
    });
    expect(cabut.ok && cabut.badan.satuan[0]?.timpaan).toBeNull();
    s.timpaanModal = "950";
    s.timpaanCatatan = "";
    expect(badanDariForm(f, "gudang", {}).ok).toBe(false);
    s.timpaanCatatan = "Harga beli promo";
    const pasang = badanDariForm(f, "gudang", {});
    expect(pasang.ok && pasang.badan.satuan[0]?.timpaan).toEqual({
      modalRp: 950,
      catatan: "Harga beli promo",
      kedaluwarsaPada: null,
    });
  });

  it("petaGalat server → kunci isian", () => {
    expect(
      petaGalat([
        { satuanJualId: "s1", level: "SATUAN", bidang: "sel", kode: "MARGIN_NEGATIF", pesan: "a" },
        { satuanJualId: "s1", level: null, bidang: "modal", kode: "MODAL_TIDAK_VALID", pesan: "b" },
      ]),
    ).toEqual({ "s1:SATUAN": ["a"], "s1:modal": ["b"] });
  });
});
