// T-054: cache harga cut-off J-05 tidak boleh mengunci harga/modal basi (PostgreSQL NYATA).
//
// Bug lama: `buatPortHargaCutoff` menyimpan snapshot katalog per gudang selama 30 dtk murni berbasis waktu.
// Perubahan harga/modal di jendela itu tidak terlihat saat cut-off: penurunan harga tidak sampai ke pembeli,
// barang yang baru diberi harga → DITAHAN HARGA_TIDAK_TERSEDIA, dan kenaikan modal tidak terlihat pagar
// PG-1 sehingga harga bisa terkunci DI BAWAH modal terkini (pemeriksaan usia P-10 tidak menangkapnya
// karena modal lama masih "segar").
// Perbaikan: snapshot dipakai ulang hanya bila sidik versi harga/modal SKU yang diminta (dibaca segar
// tiap panggilan) sama dengan versi saat snapshot disusun.
//
// Port dirangkai PERSIS seperti apps/worker/src/main.ts (cache bawaan 30 dtk + pembaca versi). Setiap tes
// memanaskan cache pada waktu t lalu mengubah data dan menjalankan cut-off pada t + 5 dtk (di dalam
// jendela cache). Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF.
import { buatPembacaSnapshotInventori, buatPembacaVersiHarga, buatRepoKatalog } from "@nekat/db";
import { KONFIGURASI_HARGA_BAWAAN, type PortHargaCutoff } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  siapkanFixtureSkenario,
  type Barang,
  type FixtureSkenario,
} from "./fixture-skenario.test-util.js";
import { petaHarga } from "./harga-peta.test-util.js";
import { buatPortHargaCutoff } from "./harga.js";
import { jalankanCutoff } from "./job.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const DI_DALAM_JENDELA_MS = 5_000;

describe.skipIf(!URL_ADMIN)("T-054 cache harga cut-off (PostgreSQL nyata)", () => {
  let f: FixtureSkenario;

  beforeAll(async () => {
    f = await siapkanFixtureSkenario(URL_ADMIN ?? "", "cache_harga");
  }, 60_000);

  afterAll(async () => {
    await f.tutup();
  });

  /** Seperti main.ts (cacheMs bawaan) + penghitung penyusunan katalog. */
  const portSepertiMain = () => {
    const repo = buatRepoKatalog(f.db);
    const hitung = { muat: 0 };
    const port: PortHargaCutoff = buatPortHargaCutoff({
      repo: {
        ...repo,
        muatData: () => {
          hitung.muat++;
          return repo.muatData();
        },
      },
      snapshot: buatPembacaSnapshotInventori(f.db),
      versi: buatPembacaVersiHarga(f.db),
      sumber: "gudang",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
    });
    return { port, hitung };
  };

  /** Panaskan cache: satu panggilan pada waktu t (seperti grup lain gudang yang sama di putaran itu). */
  const panaskan = async (port: PortHargaCutoff, t: Date, barang: readonly Barang[]) => {
    const h = await port({
      gudangId: f.gudang,
      satuanJualIds: barang.map((b) => b.sj),
      sekarang: t,
    });
    expect(h.harga).not.toBeNull();
    return h;
  };

  const barisFinal = (grupId: string) =>
    f.q(
      `SELECT b.harga_final_rp AS f, b.modal_cutoff_rp AS mc
         FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
        WHERE i.grup_id = $1 AND b.jenis = 'BARANG' ORDER BY b.id`,
      [grupId],
    );

  const setHargaMitra = (b: Barang, rp: number) =>
    f.q(
      `UPDATE harga_level SET harga_jual_rp = $2 WHERE satuan_jual_id = $1 AND level = 'MITRA_GROSIR'`,
      [b.sj, rp],
    );

  const setModal = (b: Barang, rp: number, pada: Date) =>
    f.q(
      `UPDATE modal_satuan_jual SET modal_rp = $2, data_pada = $3, disinkron_pada = $3
        WHERE satuan_jual_id = $1`,
      [b.sj, rp, pada],
    );

  it("harga turun di dalam jendela cache sebelum cut-off → cut-off memakai harga BARU (selisih ke saldo)", async () => {
    const lain = await f.buatBarang();
    const barang = await f.buatBarang();
    const t = f.waktuUji();
    const { port } = portSepertiMain();
    const awal = await panaskan(port, t, [lain, barang]);
    expect(petaHarga(awal)?.get(barang.sj)?.hargaPerLevel["MITRA_GROSIR"]).toBe(1_100);

    await setHargaMitra(barang, 900);
    const slot = await f.buatSlot();
    const { grupId, peserta } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    await jalankanCutoff(f.opsi(new Date(t.getTime() + DI_DALAM_JENDELA_MS), port));

    expect(await f.grup(grupId)).toEqual({ status: "HARGA_TERKUNCI", alasan: null });
    // D 1.000 dibayar; harga Belanja Bareng terkini 900 → F = 900, selisih 100 per peserta.
    for (const b of await barisFinal(grupId)) expect(Number(b["f"])).toBe(900);
    for (const p of peserta) expect(await f.saldo(p.akunId)).toBe(100);
  });

  it("barang baru diberi harga di dalam jendela cache → HARGA_TERKUNCI, bukan DITAHAN HARGA_TIDAK_TERSEDIA", async () => {
    const barang = await f.buatBarang();
    await f.q(`DELETE FROM harga_level WHERE satuan_jual_id = $1`, [barang.sj]);
    const t = f.waktuUji();
    const { port } = portSepertiMain();
    const awal = await panaskan(port, t, [barang]);
    expect(petaHarga(awal)?.get(barang.sj)?.modalRp).toBeNull();

    await f.q(
      `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES
         ($1, 'SATUAN', 'RUPIAH', 1200), ($1, 'MITRA_GROSIR', 'RUPIAH', 1100)`,
      [barang.sj],
    );
    const slot = await f.buatSlot();
    const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    await jalankanCutoff(f.opsi(new Date(t.getTime() + DI_DALAM_JENDELA_MS), port));

    expect(await f.grup(grupId)).toEqual({ status: "HARGA_TERKUNCI", alasan: null });
  });

  it("modal naik di dalam jendela cache → modal cut-off = modal TERKINI (bukan modal snapshot lama)", async () => {
    const barang = await f.buatBarang({ modal: 500 });
    const t = f.waktuUji();
    const { port } = portSepertiMain();
    expect(petaHarga(await panaskan(port, t, [barang]))?.get(barang.sj)?.modalRp).toBe(500);

    await setModal(barang, 800, t);
    const slot = await f.buatSlot();
    const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    await jalankanCutoff(f.opsi(new Date(t.getTime() + DI_DALAM_JENDELA_MS), port));

    expect((await f.grup(grupId)).status).toBe("HARGA_TERKUNCI");
    for (const b of await barisFinal(grupId)) {
      expect(Number(b["mc"])).toBe(800);
      expect(Number(b["f"])).toBeGreaterThan(800);
    }
  });

  it("modal naik melewati harga di dalam jendela cache → tidak pernah terkunci di bawah modal (DITAHAN, tanpa ledger)", async () => {
    const barang = await f.buatBarang({ modal: 500 });
    const t = f.waktuUji();
    const { port } = portSepertiMain();
    expect(petaHarga(await panaskan(port, t, [barang]))?.get(barang.sj)?.modalRp).toBe(500);

    // Modal terkini 1.050 > D 1.000: harga final apa pun ≤ D akan di bawah modal.
    await setModal(barang, 1_050, t);
    const slot = await f.buatSlot();
    const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    await jalankanCutoff(f.opsi(new Date(t.getTime() + DI_DALAM_JENDELA_MS), port));

    const g = await f.grup(grupId);
    expect(g.status).toBe("DITAHAN");
    expect(["DI_BAWAH_MODAL", "HARGA_TIDAK_TERSEDIA"]).toContain(g.alasan);
    expect(await f.ledgerGrup(grupId)).toBe(0);
    for (const b of await barisFinal(grupId)) {
      expect(b["f"]).toBeNull();
      expect(b["mc"]).toBeNull();
    }
  });

  it("cache tetap efektif: versi tidak berubah → satu penyusunan katalog untuk banyak grup satu gudang", async () => {
    const barang = await f.buatBarang();
    const slot = await f.buatSlot();
    const g1 = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    const g2 = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    const t = f.waktuUji();
    const { port, hitung } = portSepertiMain();
    await panaskan(port, t, [barang]);
    expect(hitung.muat).toBe(1);

    await jalankanCutoff(f.opsi(new Date(t.getTime() + DI_DALAM_JENDELA_MS), port));
    expect((await f.grup(g1.grupId)).status).toBe("HARGA_TERKUNCI");
    expect((await f.grup(g2.grupId)).status).toBe("HARGA_TERKUNCI");
    expect(hitung.muat).toBe(1);

    // Perubahan harga → versi berubah → disusun ulang tepat sekali.
    await setHargaMitra(barang, 1_050);
    const h = await port({
      gudangId: f.gudang,
      satuanJualIds: [barang.sj],
      sekarang: new Date(t.getTime() + 2 * DI_DALAM_JENDELA_MS),
    });
    expect(petaHarga(h)?.get(barang.sj)?.hargaPerLevel["MITRA_GROSIR"]).toBe(1_050);
    expect(hitung.muat).toBe(2);
  });

  // ---------- Celah sisa: modal berubah ANTARA port harga dan transaksi cut-off ----------

  /** Port nyata yang menaikkan modal SETELAH membaca (meniru penulisan modal sebelum kunci diambil). */
  const portLaluModalNaik = (port: PortHargaCutoff, b: Barang, rp: number, pada: Date) => {
    let sekali = true;
    const p: PortHargaCutoff = async (m) => {
      const h = await port(m);
      if (sekali) {
        sekali = false;
        await setModal(b, rp, pada);
      }
      return h;
    };
    return p;
  };

  it("modal naik antara port harga dan transaksi cut-off → tidak dikunci; putaran berikutnya mengunci dengan modal baru", async () => {
    const barang = await f.buatBarang({ modal: 500 });
    const slot = await f.buatSlot();
    const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    const t = f.waktuUji();
    const { port } = portSepertiMain();
    const pemegang = `uji-${grupId}`;

    await jalankanCutoff(f.opsi(t, portLaluModalNaik(port, barang, 800, t), { pemegang }));
    // Port membaca modal 500, di dalam kunci modal efektif 800 → BUTUH_EKSTERNAL, tanpa efek.
    expect((await f.grup(grupId)).status).toBe("TAGIHAN_TERBIT");
    expect(await f.ledgerGrup(grupId)).toBe(0);
    for (const b of await barisFinal(grupId)) expect(b["mc"]).toBeNull();

    // Putaran berikutnya (worker yang sama memegang lease slot).
    await jalankanCutoff(f.opsi(new Date(t.getTime() + 60_000), port, { pemegang }));
    expect((await f.grup(grupId)).status).toBe("HARGA_TERKUNCI");
    for (const b of await barisFinal(grupId)) expect(Number(b["mc"])).toBe(800);
  });

  it("modal naik melewati harga antara port harga dan transaksi cut-off → tidak pernah terkunci di bawah modal; putaran berikutnya DITAHAN", async () => {
    const barang = await f.buatBarang({ modal: 500 });
    const slot = await f.buatSlot();
    const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    const t = f.waktuUji();
    const { port } = portSepertiMain();
    const pemegang = `uji-${grupId}`;

    await jalankanCutoff(f.opsi(t, portLaluModalNaik(port, barang, 1_200, t), { pemegang }));
    expect((await f.grup(grupId)).status).toBe("TAGIHAN_TERBIT");
    for (const b of await barisFinal(grupId)) expect(b["f"]).toBeNull();

    // Putaran berikutnya (worker yang sama memegang lease slot).
    await jalankanCutoff(f.opsi(new Date(t.getTime() + 60_000), port, { pemegang }));
    const g = await f.grup(grupId);
    expect(g.status).toBe("DITAHAN");
    expect(["DI_BAWAH_MODAL", "HARGA_TIDAK_TERSEDIA"]).toContain(g.alasan);
    expect(await f.ledgerGrup(grupId)).toBe(0);
    expect(
      await f.q(
        `SELECT 1 FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
          WHERE i.grup_id = $1 AND b.harga_final_rp IS NOT NULL`,
        [grupId],
      ),
    ).toEqual([]);
  });

  // ---------- Invalidasi cache oleh timpaan modal & kategori ----------

  it("timpaan modal dipasang lalu dicabut di dalam jendela → setiap panggilan memakai modal efektif terkini", async () => {
    const barang = await f.buatBarang({ modal: 500 });
    const admin = await f.satu(
      `INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Uji', '+6280000005401') RETURNING id`,
    );
    const t = f.waktuUji();
    const { port, hitung } = portSepertiMain();
    const modal = async (dtk: number) =>
      petaHarga(
        await port({
          gudangId: f.gudang,
          satuanJualIds: [barang.sj],
          sekarang: new Date(t.getTime() + dtk * 1_000),
        }),
      )?.get(barang.sj)?.modalRp;

    expect(await modal(0)).toBe(500);
    const timpaan = await f.satu(
      `INSERT INTO modal_timpaan (satuan_jual_id, modal_rp, catatan, dibuat_oleh)
       VALUES ($1, 700, 'uji fiktif', $2) RETURNING id`,
      [barang.sj, admin],
    );
    expect(await modal(2)).toBe(700);
    await f.q(`UPDATE modal_timpaan SET dicabut_pada = now(), dicabut_oleh = $2 WHERE id = $1`, [
      timpaan,
      admin,
    ]);
    expect(await modal(4)).toBe(500);
    expect(hitung.muat).toBe(3);
  });

  it("kategori dinonaktifkan di dalam jendela → satuan tidak tayang (modal null, gagal tertutup)", async () => {
    const barang = await f.buatBarang({ modal: 500 });
    const t = f.waktuUji();
    const { port } = portSepertiMain();
    const tanya = (dtk: number) =>
      port({
        gudangId: f.gudang,
        satuanJualIds: [barang.sj],
        sekarang: new Date(t.getTime() + dtk * 1_000),
      });
    expect(petaHarga(await tanya(0))?.get(barang.sj)?.modalRp).toBe(500);
    await f.q(`UPDATE kategori SET aktif = false WHERE kode = 'gula'`);
    try {
      expect(petaHarga(await tanya(2))?.get(barang.sj)).toEqual({
        modalRp: null,
        hargaPerLevel: {},
      });
    } finally {
      await f.q(`UPDATE kategori SET aktif = true WHERE kode = 'gula'`);
    }
  });
});
