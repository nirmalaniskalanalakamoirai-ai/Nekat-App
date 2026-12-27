// Logika murni checkout grup (T-033c). Data FIKTIF. Tidak ada aritmetika uang di klien: tes memastikan
// angka yang dipakai/ dikirim = angka server apa adanya.
import { describe, expect, it } from "vitest";
import { bayarSemuaContoh, pratinjauContoh, tagihanSayaContoh } from "./contoh.test-util";
import {
  aksiAnggota,
  barisRincian,
  bodyTerbit,
  caraKirimGabungan,
  kunciIdempotensiBaru,
  pesanGalatCheckout,
  putuskanTampilanCheckout,
  saldoDihitungServer,
  statusTerbit,
  tagihanTujuan,
  teksJenisHarga,
  teksPpn,
  totalBerubahDari,
  totalHost,
} from "./logika";

const galat = (
  status: number,
  kode: string,
  o: { detik?: number; rincian?: Record<string, unknown> } = {},
) => ({
  status,
  kode,
  pesan: `pesan server ${kode}`,
  cobaLagiDetik: o.detik ?? null,
  rincian: o.rincian ?? null,
});

describe("putuskanTampilanCheckout", () => {
  const dasar = { kodeValid: true, data: undefined, galat: null, online: true } as const;

  it("kode format salah → tidak ditemukan; memuat; offline tanpa data", () => {
    expect(putuskanTampilanCheckout({ ...dasar, kodeValid: false }).jenis).toBe("TIDAK_DITEMUKAN");
    expect(putuskanTampilanCheckout(dasar).jenis).toBe("MEMUAT");
    expect(putuskanTampilanCheckout({ ...dasar, online: false }).jenis).toBe("OFFLINE");
  });

  it("401 / 403 akun beku / 404 / 429 / 503 / 0 / lain", () => {
    const t = (s: number, k: string, detik?: number) =>
      putuskanTampilanCheckout({ ...dasar, galat: galat(s, k, detik ? { detik } : {}) });
    expect(t(401, "BELUM_MASUK").jenis).toBe("BELUM_MASUK");
    expect(t(403, "AKUN_DIBEKUKAN")).toEqual({
      jenis: "AKUN_TIDAK_AKTIF",
      pesan: "Akunmu sedang dibekukan, jadi belum bisa ikut grup. Hubungi CS NEKAT.",
    });
    expect(t(404, "GRUP_TIDAK_DITEMUKAN").jenis).toBe("TIDAK_DITEMUKAN");
    expect(t(429, "TERLALU_SERING", 7)).toEqual({ jenis: "TERLALU_SERING", detik: 7 });
    expect(t(503, "KATALOG_TIDAK_TERSEDIA", 2)).toEqual({
      jenis: "BELUM_TERSEDIA",
      pesan: "pesan server KATALOG_TIDAK_TERSEDIA",
      detik: 2,
    });
    expect(t(0, "JARINGAN").jenis).toBe("OFFLINE");
    expect(t(403, "CSRF_TIDAK_VALID").jenis).toBe("GALAT");
    expect(t(502, "RESPONS_TIDAK_VALID").jenis).toBe("GALAT");
  });

  it("data: pengumpulan vs tagihan terbit; data lama tetap tampil saat galat refetch", () => {
    const p = pratinjauContoh();
    expect(putuskanTampilanCheckout({ ...dasar, data: p }).jenis).toBe("PENGUMPULAN");
    const terbit = pratinjauContoh({ grup: { ...p.grup, tagihanTerbit: true } });
    expect(putuskanTampilanCheckout({ ...dasar, data: terbit }).jenis).toBe("TERBIT");
    expect(
      putuskanTampilanCheckout({
        ...dasar,
        data: p,
        galat: galat(503, "GRUP_SIBUK"),
        online: false,
      }).jenis,
    ).toBe("PENGUMPULAN");
  });
});

describe("barisRincian (pemetaan label, angka server apa adanya)", () => {
  it("drop point: diskon tampil, admin/subsidi 0 disembunyikan, ongkir drop point", () => {
    const r = barisRincian(tagihanSayaContoh(), "DROP_POINT");
    expect(r.map((x) => [x.label, x.nilaiRp, x.kurang])).toEqual([
      ["Subtotal barang", 22_222, false],
      ["Diskon", 1_111, true],
      ["Ongkir (ambil di drop point)", 0, false],
    ]);
  });

  it("antar rumah: ongkir berlabel perkiraan (ONG-04) + catatan tagihan final; subsidi gratis ongkir", () => {
    const r = barisRincian(
      tagihanSayaContoh({
        biayaAdminRp: 999,
        ongkirRp: 7_777,
        subsidiOngkirRp: 7_777,
        potonganRp: 0,
      }),
      "ANTAR_RUMAH",
    );
    expect(r.map((x) => x.kunci)).toEqual(["subtotal", "admin", "ongkir", "subsidi"]);
    const ongkir = r.find((x) => x.kunci === "ongkir");
    expect(ongkir?.label).toBe("Ongkir (perkiraan)");
    expect(ongkir?.catatan).toBe("Ongkir ditagih di tagihan final");
    expect(r.find((x) => x.kunci === "subsidi")).toMatchObject({ nilaiRp: 7_777, kurang: true });
  });

  it("rincian gabungan: ongkir Rp0 = semua ambil di drop point (bukan perkiraan); ada ongkir → perkiraan", () => {
    const semuaDp = bayarSemuaContoh();
    expect(caraKirimGabungan(semuaDp)).toBe("DROP_POINT");
    const o1 = barisRincian(semuaDp, caraKirimGabungan(semuaDp)).find((x) => x.kunci === "ongkir");
    expect(o1).toMatchObject({ label: "Ongkir (ambil di drop point)", nilaiRp: 0 });
    expect(o1?.catatan).toBeUndefined();
    const campur = bayarSemuaContoh({ ongkirRp: 9_999 });
    expect(caraKirimGabungan(campur)).toBeNull();
    const o2 = barisRincian(campur, caraKirimGabungan(campur)).find((x) => x.kunci === "ongkir");
    expect(o2).toMatchObject({
      label: "Ongkir (perkiraan)",
      catatan: "Ongkir ditagih di tagihan final",
    });
  });

  it("PPN & jenis harga", () => {
    expect(teksPpn("BEBAS_PPN")).toBe("Bebas PPN");
    expect(teksPpn("MENUNGGU_KONSULTAN")).toBe("Harga sudah termasuk PPN");
    expect(["GRUP", "GROSIR_MOQ", "SATUAN"].map((j) => teksJenisHarga(j as "GRUP"))).toEqual([
      "Harga Belanja Bareng",
      "Harga grosir",
      "Harga satuan",
    ]);
  });
});

describe("aksiAnggota", () => {
  it("bisa Siap dengan total server; sudah Siap; tanpa tujuan; masalah; tanpa barang", () => {
    expect(aksiAnggota(pratinjauContoh())).toEqual({ jenis: "BISA_SIAP", totalRp: 21_111 });
    expect(
      aksiAnggota(
        pratinjauContoh({
          siap: { saya: true, pakaiSaldo: false, belumSiap: 0, totalDisetujuiRp: 21_111 },
        }),
      ),
    ).toEqual({ jenis: "SUDAH_SIAP", totalDisetujuiRp: 21_111 });
    expect(
      aksiAnggota(
        pratinjauContoh({ tujuanSaya: { caraKirim: null, dropPoint: null, alamat: null } }),
      ).jenis,
    ).toBe("BELUM_PILIH_TUJUAN");
    expect(
      aksiAnggota(
        pratinjauContoh({
          tagihanSaya: null,
          masalah: { kode: "KURANG_AKUN", pesan: "Belum cukup anggota yang menambah barang." },
        }),
      ),
    ).toEqual({ jenis: "MASALAH", pesan: "Belum cukup anggota yang menambah barang." });
    expect(aksiAnggota(pratinjauContoh({ tagihanSaya: null })).jenis).toBe("TANPA_BARANG");
  });
});

describe("host: statusTerbit / totalHost / bodyTerbit", () => {
  const host = (o: Parameters<typeof pratinjauContoh>[0] = {}) => {
    const p = pratinjauContoh(o);
    return { ...p, grup: { ...p.grup, peranSaya: "HOST" as const } };
  };
  const pHost = { ...host(), bayarSemua: bayarSemuaContoh() };

  it("anggota bukan host tidak boleh; masalah / belum pilih tujuan / anggota belum Siap menahan", () => {
    expect(statusTerbit(pratinjauContoh(), undefined, "SENDIRI", false)).toEqual({
      boleh: false,
      alasan: "Hanya host yang bisa menerbitkan tagihan.",
    });
    expect(
      statusTerbit(
        host({ masalah: { kode: "STOK_KURANG", pesan: "Stok kurang." } }),
        undefined,
        "SENDIRI",
        false,
      ),
    ).toEqual({ boleh: false, alasan: "Stok kurang." });
    expect(statusTerbit(host(), undefined, "SENDIRI", false)).toEqual({
      boleh: false,
      alasan: "Menunggu 1 anggota menekan Siap.",
    });
    expect(
      statusTerbit(
        host({ tujuanSaya: { caraKirim: null, dropPoint: null, alamat: null } }),
        undefined,
        "SENDIRI",
        false,
      ).boleh,
    ).toBe(false);
  });

  it("semua Siap: SENDIRI memakai total tagihan host; HOST memakai total gabungan ?mode=HOST", () => {
    const siap = host({
      siap: { saya: false, pakaiSaldo: false, belumSiap: 0, totalDisetujuiRp: null },
    });
    // SENDIRI tanpa saldo: total tidak ditegakkan server → tidak ditampilkan/dikirim (CK-14).
    expect(statusTerbit(siap, undefined, "SENDIRI", false)).toEqual({
      boleh: true,
      totalRp: null,
    });
    expect(statusTerbit(siap, undefined, "SENDIRI", true)).toEqual({
      boleh: true,
      totalRp: 21_111,
    });
    expect(statusTerbit(siap, pHost, "HOST", false)).toEqual({ boleh: true, totalRp: 63_333 });
    // HOST tanpa data mode HOST → belum bisa (total wajib, probe R4).
    expect(statusTerbit(siap, undefined, "HOST", false).boleh).toBe(false);
    expect(totalHost(siap, pHost, "HOST")).toBe(63_333);
    expect(totalHost({ ...siap, tagihanSaya: null }, undefined, "SENDIRI")).toBeNull();
    // Host tanpa barang, SENDIRI tanpa saldo: boleh (total tidak wajib).
    expect(statusTerbit({ ...siap, tagihanSaya: null }, undefined, "SENDIRI", false)).toEqual({
      boleh: true,
      totalRp: null,
    });
    expect(statusTerbit({ ...siap, tagihanSaya: null }, undefined, "SENDIRI", true).boleh).toBe(
      false,
    );
  });

  it("bodyTerbit: totalDisetujuiRp hanya bila HOST / pakai saldo; wajib tapi kosong → null", () => {
    expect(bodyTerbit("SENDIRI", false, "web:abc12345", 21_111)).toEqual({
      caraBayar: "SENDIRI",
      pakaiSaldo: false,
      kunciIdempotensi: "web:abc12345",
    });
    expect(bodyTerbit("SENDIRI", true, "web:abc12345", 21_111)).toMatchObject({
      totalDisetujuiRp: 21_111,
    });
    expect(bodyTerbit("HOST", false, "web:abc12345", 63_333)).toEqual({
      caraBayar: "HOST",
      pakaiSaldo: false,
      kunciIdempotensi: "web:abc12345",
      totalDisetujuiRp: 63_333,
    });
    expect(bodyTerbit("HOST", false, "web:abc12345", null)).toBeNull();
  });

  it("kunci idempotensi sesuai pola server [A-Za-z0-9_:-]{8,100}", () => {
    const k = kunciIdempotensiBaru((n) => new Uint8Array(n).fill(171));
    expect(k).toBe(`web:${"ab".repeat(12)}`);
    expect(k).toMatch(/^[A-Za-z0-9_:-]{8,100}$/);
  });

  it("tagihanTujuan: gabungan → yang masih harus dibayar → pertama", () => {
    const t = (id: string, gabungan: boolean, sisa: number) => ({
      id,
      nomor: id,
      status: "DITERBITKAN",
      gabungan,
      totalRp: 1,
      saldoDipakaiRp: 0,
      sisaBayarRp: sisa,
      kedaluwarsaPada: "2030-01-09T12:00:00Z",
    });
    expect(tagihanTujuan([t("a", false, 0), t("b", true, 5)])?.id).toBe("b");
    expect(tagihanTujuan([t("a", false, 0), t("b", false, 5)])?.id).toBe("b");
    expect(tagihanTujuan([t("a", false, 0)])?.id).toBe("a");
    expect(tagihanTujuan([])).toBeNull();
  });
});

describe("409 CHECKOUT_BERUBAH & pesan galat aksi", () => {
  it("totalBerubahDari: hanya 409 CHECKOUT_BERUBAH; totalTerbaruRp tidak sah → null", () => {
    expect(
      totalBerubahDari(
        galat(409, "CHECKOUT_BERUBAH", { rincian: { totalTerbaruRp: 23_333 } }),
        "SIAP",
        21_111,
        500,
      ),
    ).toEqual({ aksi: "SIAP", dilihatRp: 21_111, terbaruRp: 23_333, padaMs: 500 });
    expect(totalBerubahDari(galat(409, "CHECKOUT_BERUBAH"), "TERBIT", 1, 0)?.terbaruRp).toBeNull();
    expect(
      totalBerubahDari(
        galat(409, "CHECKOUT_BERUBAH", { rincian: { totalTerbaruRp: -1 } }),
        "SIAP",
        1,
        0,
      )?.terbaruRp,
    ).toBeNull();
    expect(totalBerubahDari(galat(409, "ANGGOTA_BELUM_SIAP"), "TERBIT", 1, 0)).toBeNull();
  });

  it("pesanGalatCheckout: 401/403 beku/CSRF/422/409/429/503/0", () => {
    expect(pesanGalatCheckout(galat(401, "BELUM_MASUK")).aksi).toBe("MASUK");
    expect(pesanGalatCheckout(galat(403, "AKUN_DIBEKUKAN"))).toMatchObject({ aksi: null });
    expect(pesanGalatCheckout(galat(403, "CSRF_TIDAK_VALID")).aksi).toBe("MUAT_ULANG");
    expect(pesanGalatCheckout(galat(422, "STOK_KURANG"))).toEqual({
      pesan: "pesan server STOK_KURANG",
      aksi: "KE_GRUP",
      detik: null,
    });
    expect(pesanGalatCheckout(galat(409, "ANGGOTA_BELUM_SIAP")).aksi).toBe("MUAT_ULANG");
    expect(pesanGalatCheckout(galat(403, "ZONA_BERBEDA")).pesan).toMatch(/di luar zona grup/);
    expect(pesanGalatCheckout(galat(429, "TERLALU_SERING", { detik: 9 }))).toMatchObject({
      aksi: "COBA_LAGI",
      detik: 9,
    });
    expect(pesanGalatCheckout(galat(503, "STOK_SEDANG_DICEK", { detik: 2 }))).toEqual({
      pesan: "pesan server STOK_SEDANG_DICEK",
      aksi: "COBA_LAGI",
      detik: 2,
    });
    expect(pesanGalatCheckout(galat(0, "JARINGAN")).aksi).toBe("COBA_LAGI");
    expect(pesanGalatCheckout(galat(422, "DI_BAWAH_MODAL")).aksi).toBeNull();
  });
});

describe("saldoDihitungServer (CU-05)", () => {
  const dasar = {
    host: false,
    caraBayar: "SENDIRI" as const,
    pakaiSaldo: true,
    tersimpanPakaiSaldo: false,
    dimintaDenganSaldo: false,
  };
  it("tanpa pakai saldo → tidak pernah", () => {
    expect(saldoDihitungServer({ ...dasar, pakaiSaldo: false, tersimpanPakaiSaldo: true })).toBe(
      false,
    );
  });
  it("sebelum Siap: hanya bila pratinjau ?pakaiSaldo=1 sudah datang", () => {
    expect(saldoDihitungServer(dasar)).toBe(false);
    expect(saldoDihitungServer({ ...dasar, dimintaDenganSaldo: true })).toBe(true);
  });
  it("Siap tersimpan dengan saldo / host bayar semua → dihitung server", () => {
    expect(saldoDihitungServer({ ...dasar, tersimpanPakaiSaldo: true })).toBe(true);
    expect(saldoDihitungServer({ ...dasar, host: true, caraBayar: "HOST" })).toBe(true);
  });
});
