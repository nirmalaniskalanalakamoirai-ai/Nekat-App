// Tes logika alamat & cara terima (T-052a) + klien API alamat dengan fetch palsu. Data FIKTIF.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GalatGrup } from "../grup/api";
import { aturCsrfPembeli } from "../masuk/api";
import { apiAlamat, type AlamatPembeli } from "./api";
import {
  alamatSah,
  bagiAlamat,
  FORM_ALAMAT_KOSONG,
  keDataAlamat,
  periksaAkurasi,
  periksaFormAlamat,
  pesanGagalTitik,
  rapikan,
  ringkasAlamat,
  T_ALAMAT,
  tujuanDari,
} from "./logika";

const alamat = (o: Partial<AlamatPembeli> & { id: string }): AlamatPembeli => ({
  label: null,
  alamatTeks: "Jalan Fiktif Nomor 1",
  patokan: null,
  catatanKurir: null,
  zonaKode: "z-a",
  adaTitik: true,
  ...o,
});

describe("bagi alamat per zona terpilih", () => {
  it("hanya alamat di zona yang sama DAN bertitik yang bisa dipakai; sisanya dihitung/ditandai", () => {
    const daftar = [
      alamat({ id: "1" }),
      alamat({ id: "2", zonaKode: "z-b" }),
      alamat({ id: "3", zonaKode: null }),
      alamat({ id: "4", adaTitik: false }),
      alamat({ id: "5" }),
    ];
    const b = bagiAlamat(daftar, "z-a");
    expect(b.bisa.map((a) => a.id)).toEqual(["1", "5"]);
    expect(b.tanpaTitik.map((a) => a.id)).toEqual(["4"]);
    expect(b.zonaLain).toBe(2);
    expect(bagiAlamat([], "z-a")).toEqual({ bisa: [], tanpaTitik: [], zonaLain: 0 });
  });

  it("alamat terpilih tetap bila masih sah; terhapus / zona lain → alamat pertama; kosong → null", () => {
    const bisa = [alamat({ id: "1" }), alamat({ id: "5" })];
    expect(alamatSah("5", bisa)).toBe("5");
    expect(alamatSah("2", bisa)).toBe("1");
    expect(alamatSah(null, bisa)).toBe("1");
    expect(alamatSah("1", [])).toBeNull();
  });
});

describe("tujuan pesanan dari cara terima", () => {
  it("drop point → kode drop point zona; antar rumah → id alamat, tanpa alamat → null (pratinjau tidak jalan)", () => {
    expect(tujuanDari("DROP_POINT", "dp-a", "x")).toEqual({
      jenis: "DROP_POINT",
      dropPointKode: "dp-a",
    });
    expect(tujuanDari("ANTAR_RUMAH", "dp-a", "al-1")).toEqual({
      jenis: "ALAMAT",
      alamatId: "al-1",
    });
    expect(tujuanDari("ANTAR_RUMAH", "dp-a", null)).toBeNull();
  });

  it("ringkasan: label sebagai judul bila ada, alamat & patokan sebagai detail", () => {
    expect(ringkasAlamat(alamat({ id: "1", label: "Rumah", patokan: "dekat musala" }))).toEqual({
      judul: "Rumah",
      detail: "Jalan Fiktif Nomor 1 · dekat musala",
    });
    expect(ringkasAlamat(alamat({ id: "1" }))).toEqual({
      judul: "Jalan Fiktif Nomor 1",
      detail: "",
    });
  });
});

describe("form alamat", () => {
  const sah = {
    ...FORM_ALAMAT_KOSONG,
    alamatTeks: "  Jalan   Fiktif Nomor 9  ",
    titik: { lat: -6.2, lng: 106.8 },
  };

  it("form kosong: alamat & titik wajib, pesan Indonesia", () => {
    expect(periksaFormAlamat(FORM_ALAMAT_KOSONG)).toEqual({
      alamatTeks: T_ALAMAT.galat.alamatPendek,
      titik: T_ALAMAT.galat.titikBelum,
    });
    expect(keDataAlamat(FORM_ALAMAT_KOSONG, "z-a")).toBeNull();
  });

  it("batas panjang sama dengan server (setelah spasi dirapikan)", () => {
    expect(rapikan(" a \n\t b ")).toBe("a b");
    const g = periksaFormAlamat({
      ...sah,
      alamatTeks: "x".repeat(301),
      label: "x".repeat(31),
      patokan: "x".repeat(121),
      catatanKurir: "x".repeat(201),
    });
    expect(Object.keys(g).sort()).toEqual(["alamatTeks", "catatanKurir", "label", "patokan"]);
    // Spasi berlebih tidak dihitung.
    expect(periksaFormAlamat({ ...sah, label: `${"x".repeat(30)}     ` })).toEqual({});
    expect(periksaFormAlamat({ ...sah, alamatTeks: "Jl  A   1" })).toHaveProperty("alamatTeks");
  });

  it("body: teks dirapikan, opsional kosong → null, zona terpilih ikut dikirim untuk dicocokkan server", () => {
    expect(keDataAlamat({ ...sah, label: " Rumah ", patokan: "   " }, "z-a")).toEqual({
      label: "Rumah",
      alamatTeks: "Jalan Fiktif Nomor 9",
      patokan: null,
      catatanKurir: null,
      lat: -6.2,
      lng: 106.8,
      zonaKode: "z-a",
    });
  });

  it("NFC + karakter tak terlihat (bidi, zero-width, BOM, privat) ditolak dengan pesan Indonesia", () => {
    expect(rapikan("Cafe\u0301")).toBe("Caf\u00e9");
    for (const x of ["\u202e", "\u200b", "\ufeff", "\ue000"]) {
      const g = periksaFormAlamat({
        ...sah,
        alamatTeks: `Jalan Fiktif ${x}Nomor 9`,
        patokan: `ab${x}`,
      });
      expect(g.alamatTeks).toBe(T_ALAMAT.galat.karakterTerlarang);
      expect(g.patokan).toBe(T_ALAMAT.galat.karakterTerlarang);
      expect(keDataAlamat({ ...sah, label: `R${x}` }, "z-a")).toBeNull();
    }
  });

  it("akurasi titik: > 200 m ditolak dengan pesan; tidak diketahui / cukup tepat → diterima", () => {
    expect(periksaAkurasi(35)).toBeNull();
    expect(periksaAkurasi(200)).toBeNull();
    expect(periksaAkurasi(undefined)).toBeNull();
    expect(periksaAkurasi(Number.NaN)).toBeNull();
    expect(periksaAkurasi(1234.4)).toBe(T_ALAMAT.galat.kurangAkurat(1234));
    expect(periksaAkurasi(1234.4)).toMatch(/1234 m/);
  });

  it("pesan gagal ambil titik", () => {
    expect(pesanGagalTitik(1)).toBe(T_ALAMAT.galat.izinDitolak);
    expect(pesanGagalTitik(3)).toBe(T_ALAMAT.galat.gpsGagal);
    expect(pesanGagalTitik(null)).toBe(T_ALAMAT.galat.gpsTidakDidukung);
  });
});

describe("klien API alamat", () => {
  const panggilan: { url: string; method: string; csrf: string | null; body: unknown }[] = [];
  const json = (status: number, isi: unknown) =>
    new Response(JSON.stringify(isi), {
      status,
      headers: { "content-type": "application/json" },
    });

  beforeEach(() => {
    panggilan.length = 0;
    aturCsrfPembeli("csrf-uji");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    aturCsrfPembeli(null);
  });

  const pasang = (jawab: () => Response) => {
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init?: RequestInit) => {
        panggilan.push({
          url,
          method: init?.method ?? "GET",
          csrf: new Headers(init?.headers).get("x-csrf-token"),
          body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null,
        });
        return Promise.resolve(jawab());
      }),
    );
  };

  it("GET daftar tanpa CSRF; POST tambah & DELETE hapus memakai CSRF; 204 → null", async () => {
    pasang(() => json(200, { alamat: [] }));
    expect(await apiAlamat.daftar()).toEqual({ alamat: [] });
    expect(panggilan[0]).toMatchObject({ url: "/api/alamat", method: "GET", csrf: null });

    const baru = alamat({ id: "al-1" });
    pasang(() => json(201, baru));
    const data = {
      label: null,
      alamatTeks: "Jalan Fiktif Nomor 9",
      patokan: null,
      catatanKurir: null,
      lat: -6.2,
      lng: 106.8,
      zonaKode: "z-a",
    };
    expect(await apiAlamat.tambah(data)).toEqual(baru);
    expect(panggilan[1]).toMatchObject({
      url: "/api/alamat",
      method: "POST",
      csrf: "csrf-uji",
      body: data,
    });

    pasang(() => new Response(null, { status: 204 }));
    expect(await apiAlamat.hapus("al-1")).toBeNull();
    expect(panggilan[2]).toMatchObject({
      url: "/api/alamat/al-1",
      method: "DELETE",
      csrf: "csrf-uji",
    });
  });

  it("422 zona berbeda → GalatGrup dengan pesan Indonesia dari server", async () => {
    pasang(() =>
      json(422, {
        kode: "ALAMAT_ZONA_BERBEDA",
        pesan: "Titik alamat ini masuk zona lain. Ganti zona dulu atau pakai alamat di zona ini.",
      }),
    );
    const e = await apiAlamat
      .tambah({
        label: null,
        alamatTeks: "Jalan Fiktif Nomor 9",
        patokan: null,
        catatanKurir: null,
        lat: -6.3,
        lng: 106.8,
        zonaKode: "z-a",
      })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GalatGrup);
    expect(e).toMatchObject({ status: 422, kode: "ALAMAT_ZONA_BERBEDA" });
    expect((e as Error).message).toMatch(/zona lain/);
  });
});
