// Tes integrasi repo panel harga (T-037) terhadap PostgreSQL NYATA:
// - perubahan harga/modal TIDAK mengubah tagihan yang sudah terbit (snapshot P-08/K-15, P-19);
// - kunci optimistik: dua simpan paralel dengan versi sama → tepat satu berhasil, satu KONFLIK;
// - sel kosong = baris dihapus (bukan 0); CHECK DB menolak 0/negatif walau domain dilewati;
// - timpaan modal (mode Gudang): pasang, ganti, cabut, tercatat; log_admin + log_audit sebelum/sesudah.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF.
import {
  galatSimpanHarga,
  KONFIGURASI_HARGA_BAWAAN,
  nilaiPanelHarga,
  terapkanUbahHarga,
  type DataHargaProduk,
  type UbahHargaProduk,
  type UbahSatuanHarga,
} from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buatRepoAdminHarga,
  GalatSimpanHarga,
  type HasilCekSimpanHarga,
} from "./repo/admin-harga.js";
import { GalatRepoAdmin } from "./repo/admin-katalog.js";
import { buatFixturPesanan, type FixturPesanan } from "./repo/fixture-pesanan.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const KINI = new Date();

/** Cek simpan minimal (sama dengan rute): domain T-037 → galat menolak, tayang per satuan. */
function cek(ubah: UbahHargaProduk, sumber: "local" | "gudang") {
  return (sebelum: DataHargaProduk): HasilCekSimpanHarga => {
    const t = terapkanUbahHarga(sebelum, ubah, sumber);
    if (!t.ok)
      return { ok: false, kode: "DITOLAK", pesan: "struktur", rincian: { galat: t.galat } };
    const h = nilaiPanelHarga(t.data, KONFIGURASI_HARGA_BAWAAN, KINI);
    const g = galatSimpanHarga(h, KONFIGURASI_HARGA_BAWAAN);
    if (g.length > 0) return { ok: false, kode: "DITOLAK", pesan: "galat", rincian: { galat: g } };
    return {
      ok: true,
      sesudah: t.data,
      tayang: new Map(
        h.sku.flatMap((k) =>
          k.satuan.map((s) => [
            s.id,
            {
              tayang: s.tayang,
              alasan: [...s.alasanLuar, ...s.tabel.alasanTidakTayang.map((m) => m.kode)],
            },
          ]),
        ),
      ),
      dikonfirmasi: [],
    };
  };
}

describe.skipIf(!URL_ADMIN)("repo panel harga (PostgreSQL nyata)", () => {
  let f: FixturPesanan;
  let produkId = "";
  let adminId = "";
  const repo = () => buatRepoAdminHarga(f.db);
  const log = (alasan: string) => ({ adminId, izinKode: "harga.ubah", ipHmac: null, alasan });
  const u = (
    sel: Partial<UbahSatuanHarga["sel"]>,
    o: Partial<UbahSatuanHarga> = {},
  ): UbahHargaProduk => ({
    bebasPpn: true,
    satuan: [
      {
        id: f.id.sj,
        sel: { SATUAN: null, MITRA_GROSIR: null, FRANCHISE: null, ...sel },
        moqMitraGrosir: null,
        bolehGrup: true,
        ...o,
      },
    ],
  });

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "harga");
    produkId = String(
      (
        await f.q(
          `SELECT s.produk_id FROM satuan_jual sj JOIN sku s ON s.id = sj.sku_id WHERE sj.id = $1`,
          [f.id.sj],
        )
      )[0]?.["produk_id"],
    );
    adminId = await f.satu(
      "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Harga', '+6281300003701') RETURNING id",
    );
  });

  afterAll(async () => {
    await f.tutup();
  });

  it("produk tanpa isian: ambil → semua kosong; versi stabil tanpa perubahan", async () => {
    const a = await repo().ambil(produkId);
    expect(a?.data.sku[0]?.satuan[0]).toMatchObject({ harga: [], timpaan: null });
    expect(a?.data.sku[0]?.satuan[0]?.modal.modalRp).toBeNull();
    const b = await repo().ambil(produkId);
    expect(b?.versi).toBe(a?.versi);
    expect(a?.versi).toMatch(/^[0-9a-f]{32}$/);
    expect(await repo().ambil("0190f1a2-0000-7000-8000-00000000dead")).toBeNull();
  });

  it("tagihan yang sudah terbit TIDAK berubah saat harga & modal diubah (P-08/K-15, P-19)", async () => {
    const akun = await Promise.all([f.akun(), f.akun(), f.akun()]);
    const g = await f.grup({
      cutOff: new Date(Date.now() + 3_600_000),
      peserta: akun.map((a) => ({ akun: a })),
      status: "TAGIHAN_TERBIT",
    });
    const inv = await f.invoice({
      grupId: g.grupId,
      pembayar: akun[0].id,
      peserta: [g.peserta[0]?.pesertaId ?? ""],
      terbit: new Date(),
      kedaluwarsa: new Date(Date.now() + 3_600_000),
      totalRp: 20_000,
    });
    const foto = async () => ({
      invoice: await f.q(`SELECT * FROM invoice WHERE id = $1`, [inv]),
      baris: await f.q(`SELECT * FROM baris_invoice WHERE invoice_id = $1 ORDER BY id`, [inv]),
    });
    const sebelum = await foto();
    expect(sebelum.baris).toHaveLength(1);

    const a = await repo().ambil(produkId);
    const ubah = u(
      {
        SATUAN: { mode: "RUPIAH", rupiah: 7_000 },
        MITRA_GROSIR: { mode: "RUPIAH", rupiah: 6_500 },
      },
      { modalRp: 6_000 },
    );
    const h = await repo().simpan(
      produkId,
      a?.versi ?? "",
      ubah,
      cek(ubah, "local"),
      log("ubah harga"),
    );
    expect(h.versi).not.toBe(a?.versi);
    // Ubah sekali lagi (persen), tagihan tetap sama persis.
    const b = await repo().ambil(produkId);
    const ubah2 = u({ SATUAN: { mode: "PERSEN", persen: "25" } }, { modalRp: 8_000 });
    await repo().simpan(produkId, b?.versi ?? "", ubah2, cek(ubah2, "local"), log("ubah lagi"));

    const sesudah = await foto();
    expect(sesudah).toEqual(sebelum);
    expect(sesudah.baris[0]).toMatchObject({
      harga_dibayar_rp: "10000",
      modal_snapshot_rp: "9000",
    });
    const [hl] = await f.q(
      `SELECT mode, margin_persen::text AS p FROM harga_level WHERE satuan_jual_id = $1`,
      [f.id.sj],
    );
    expect(hl).toEqual({ mode: "PERSEN", p: "25.0000" });
    const mitra = await f.q(
      `SELECT 1 FROM harga_level WHERE satuan_jual_id = $1 AND level = 'MITRA_GROSIR'`,
      [f.id.sj],
    );
    expect(mitra).toHaveLength(0); // dikosongkan = baris dihapus (bukan 0)
  });

  it("dua simpan paralel dengan versi sama → tepat satu berhasil, satu KONFLIK", async () => {
    const a = await repo().ambil(produkId);
    const ubahA = u({ SATUAN: { mode: "RUPIAH", rupiah: 11_000 } });
    const ubahB = u({ SATUAN: { mode: "RUPIAH", rupiah: 12_000 } });
    const hasil = await Promise.allSettled([
      repo().simpan(produkId, a?.versi ?? "", ubahA, cek(ubahA, "local"), log("paralel A")),
      repo().simpan(produkId, a?.versi ?? "", ubahB, cek(ubahB, "local"), log("paralel B")),
    ]);
    expect(hasil.filter((x) => x.status === "fulfilled")).toHaveLength(1);
    const gagal = hasil.find((x) => x.status === "rejected");
    expect(gagal?.status === "rejected" && gagal.reason).toBeInstanceOf(GalatRepoAdmin);
    expect(gagal?.status === "rejected" && (gagal.reason as GalatRepoAdmin).kode).toBe("KONFLIK");
    const n = await f.q(`SELECT count(*)::int AS n FROM log_admin WHERE alasan LIKE 'paralel%'`);
    expect(n[0]?.["n"]).toBe(1);
  });

  it("galat domain di dalam transaksi → tidak ada yang tertulis; tanpa perubahan → ditolak", async () => {
    const a = await repo().ambil(produkId);
    const salah = u({ SATUAN: { mode: "RUPIAH", rupiah: 100 } });
    await expect(
      repo().simpan(produkId, a?.versi ?? "", salah, cek(salah, "local"), log("salah")),
    ).rejects.toBeInstanceOf(GalatSimpanHarga);
    const b = await repo().ambil(produkId);
    expect(b?.versi).toBe(a?.versi);
    const sama: UbahHargaProduk = {
      bebasPpn: true,
      satuan: [
        {
          id: f.id.sj,
          sel: {
            SATUAN: b?.data.sku[0]?.satuan[0]?.harga[0]?.hargaJualRp
              ? { mode: "RUPIAH", rupiah: b.data.sku[0].satuan[0].harga[0].hargaJualRp }
              : null,
            MITRA_GROSIR: null,
            FRANCHISE: null,
          },
          moqMitraGrosir: null,
          bolehGrup: true,
        },
      ],
    };
    await expect(
      repo().simpan(produkId, b?.versi ?? "", sama, cek(sama, "local"), log("sama")),
    ).rejects.toMatchObject({ kodeSimpan: "TIDAK_ADA_PERUBAHAN" });
  });

  it("CHECK DB tetap menolak harga 0 / persen 0 walau domain dilewati", async () => {
    await expect(
      f.q(
        `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES ($1, 'FRANCHISE', 'RUPIAH', 0)`,
        [f.id.sj],
      ),
    ).rejects.toThrow();
    await expect(
      f.q(
        `INSERT INTO harga_level (satuan_jual_id, level, mode, margin_persen) VALUES ($1, 'FRANCHISE', 'PERSEN', 0)`,
        [f.id.sj],
      ),
    ).rejects.toThrow();
  });

  it("timpaan modal (mode Gudang): pasang, ganti, cabut; tercatat & log sebelum/sesudah", async () => {
    const a = await repo().ambil(produkId);
    const pasang = u(
      { SATUAN: { mode: "RUPIAH", rupiah: 13_000 } },
      {
        timpaan: {
          modalRp: 9_500,
          catatan: "Harga beli promo pemasok (uji)",
          kedaluwarsaPada: "2027-01-31",
        },
      },
    );
    await repo().simpan(produkId, a?.versi ?? "", pasang, cek(pasang, "gudang"), log("timpaan"));
    const t1 = await f.q(
      `SELECT modal_rp, catatan, kedaluwarsa_pada::text AS k, dibuat_oleh, dicabut_pada FROM modal_timpaan WHERE satuan_jual_id = $1`,
      [f.id.sj],
    );
    expect(t1).toEqual([
      {
        modal_rp: "9500",
        catatan: "Harga beli promo pemasok (uji)",
        k: "2027-01-31",
        dibuat_oleh: adminId,
        dicabut_pada: null,
      },
    ]);
    // Di bawah timpaan → ditolak (timpaan = modal efektif, sama dengan katalog).
    const b = await repo().ambil(produkId);
    const bawah = u(
      { SATUAN: { mode: "RUPIAH", rupiah: 9_000 } },
      {
        timpaan: {
          modalRp: 9_500,
          catatan: "Harga beli promo pemasok (uji)",
          kedaluwarsaPada: "2027-01-31",
        },
      },
    );
    await expect(
      repo().simpan(produkId, b?.versi ?? "", bawah, cek(bawah, "gudang"), log("bawah")),
    ).rejects.toBeInstanceOf(GalatSimpanHarga);
    // Cabut.
    const cabut = u({ SATUAN: { mode: "RUPIAH", rupiah: 13_000 } }, { timpaan: null });
    await repo().simpan(
      produkId,
      b?.versi ?? "",
      cabut,
      cek(cabut, "gudang"),
      log("cabut timpaan"),
    );
    const t2 = await f.q(
      `SELECT dicabut_oleh, dicabut_pada IS NOT NULL AS dicabut FROM modal_timpaan WHERE satuan_jual_id = $1`,
      [f.id.sj],
    );
    expect(t2).toEqual([{ dicabut_oleh: adminId, dicabut: true }]);
    const [l] = await f.q(
      `SELECT sebelum, sesudah FROM log_admin WHERE alasan = 'cabut timpaan' AND entitas_jenis = 'harga_produk'`,
    );
    expect(JSON.stringify(l?.["sebelum"])).toContain('"modalRp":9500');
    expect(JSON.stringify(l?.["sesudah"])).toContain('"timpaan":null');
    const audit = await f.q(
      `SELECT count(*)::int AS n FROM log_audit WHERE jenis = 'HARGA_PRODUK_DIUBAH' AND ref_id = $1`,
      [produkId],
    );
    expect(Number(audit[0]?.["n"])).toBeGreaterThanOrEqual(4);
  });
});
