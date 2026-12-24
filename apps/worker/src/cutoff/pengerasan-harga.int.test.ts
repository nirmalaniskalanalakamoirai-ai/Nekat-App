// T-055 pengerasan harga (tindak lanjut audit T-054) terhadap PostgreSQL NYATA:
//   1. CHECK 0024: harga final / nilai bersih final cut-off TANPA PPN di atas modal cut-off bila φ terisi.
//   2. Race "ganti timpaan": admin mencabut timpaan lama + menyisipkan timpaan baru (di bawah `satuan_jual`
//      FOR UPDATE) bersamaan dengan transaksi cut-off → cut-off tidak pernah mengunci harga atas modal basi.
//   3. Galat DB sementara di port harga → SEMENTARA (grup tetap ditangani putaran berikutnya), bukan DITAHAN
//      HARGA_TIDAK_TERSEDIA; galat permanen tetap gagal tertutup.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF.
import { randomBytes } from "node:crypto";
import { buatDb, buatPembacaSnapshotInventori, buatRepoKatalog, tutupDb } from "@nekat/db";
import { KONFIGURASI_HARGA_BAWAAN, type PortHargaCutoff } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { siapkanFixtureSkenario, type FixtureSkenario } from "./fixture-skenario.test-util.js";
import { buatPortHargaCutoff } from "./harga.js";
import { jalankanCutoff } from "./job.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!URL_ADMIN)("T-055 pengerasan harga (PostgreSQL nyata)", () => {
  let f: FixtureSkenario;
  let admin = "";

  beforeAll(async () => {
    f = await siapkanFixtureSkenario(URL_ADMIN ?? "", "keras_harga");
    admin = await f.satu(
      `INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Uji', '+6280000005502') RETURNING id`,
    );
  }, 60_000);

  afterAll(async () => {
    await f.tutup();
  });

  /** Satu putaran cut-off; kembalikan hasil untuk grup ini saja (slot uji lain ikut diproses). */
  const putaranGrup = async (grupId: string, sekarang: Date, harga: PortHargaCutoff) => {
    const hasil: string[] = [];
    await jalankanCutoff(
      f.opsi(sekarang, harga, {
        catat: (e) => {
          if (e.kode === "CUTOFF_GRUP" && e.grupId === grupId) hasil.push(String(e.hasil));
        },
      }),
    );
    return hasil;
  };

  /** Port harga seperti main.ts (mode local: tanpa batas usia P-10; tanpa cache). */
  const port = (repo = buatRepoKatalog(f.db)): PortHargaCutoff =>
    buatPortHargaCutoff({
      repo,
      snapshot: buatPembacaSnapshotInventori(f.db),
      sumber: "local",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      cacheMs: 0,
    });

  describe("CHECK 0024 lantai harga final tanpa PPN", () => {
    /**
     * Baris BARANG (bawaan: kena PPN φ 111/100, qty 1, harga 1.200, modal snapshot 1.000, tanpa subsidi) pada
     * invoice DITERBITKAN milik grup baru. Kembalikan id baris.
     */
    const barisBerPpn = async (o: { qty?: number; subsidi?: number; bebasPpn?: boolean } = {}) => {
      const qty = o.qty ?? 1;
      const subsidi = o.subsidi ?? 0;
      const bebas = o.bebasPpn ?? false;
      const phi = bebas ? [1, 1] : [111, 100];
      const barang = await f.buatBarang({ modal: 1_000 });
      const slot = await f.buatSlot();
      const { grupId, peserta } = await f.buatGrupLunas(slot, [{}], barang);
      const p = peserta[0];
      if (!p) throw new Error("fixture");
      // Invoice baru (DITERBITKAN) untuk peserta yang sama: baris boleh disisipkan & kolom cut-off diisi.
      const inv = await f.satu(
        `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
           subtotal_barang_rp, potongan_rp, ongkir_rp, subsidi_ongkir_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
         VALUES ($1, $2, $3, now(), 60, now() + interval '60 minutes', 1200, 0, 0, 0, 1200, 0, 1200) RETURNING id`,
        [`INV-${randomBytes(4).toString("hex")}`, grupId, p.akunId],
      );
      // aktif = false: peserta sudah punya invoice aktif (LUNAS); baris uji hanya untuk probe CHECK.
      await f.q(
        `INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id, aktif) VALUES ($1, $2, $3, false)`,
        [inv, p.pesertaId, grupId],
      );
      return f.satu(
        `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
           level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, nilai_rp,
           subsidi_ongkir_baris_rp, ppn_faktor_pembilang, ppn_faktor_penyebut, promo_batas_bawah_bp)
         VALUES ($1, $2, 'BARANG', $3, 'Barang uji', $4, 'SATUAN', 1200, 1000, 'v-uji', $5, 1200 * $4::int,
           $6, $7, $8, $9)
         RETURNING id`,
        [inv, p.pesertaId, barang.sj, qty, bebas, subsidi, phi[0], phi[1], subsidi > 0 ? 0 : null],
      );
    };
    const kunci = (
      id: string,
      final: number | null,
      bersih: number | null = null,
      teralokasi = 1,
    ) =>
      f.q(
        `UPDATE baris_invoice SET modal_cutoff_rp = 1000, harga_final_rp = $2, qty_teralokasi = $4,
           nilai_bersih_final_rp = $3 WHERE id = $1`,
        [id, final, bersih, teralokasi],
      );

    it("probe: modal 1.000, φ 111/100, final 1.050 → DITOLAK (CHECK lama 1.050 > 1.000 tidak menangkapnya)", async () => {
      const id = await barisBerPpn();
      await expect(kunci(id, 1_050)).rejects.toThrow(/baris_final_tanpa_ppn_di_atas_modal/);
      // Batas: 1.110 × 100 = 1.000 × 111 → margin 0 tanpa PPN, juga ditolak (P-16).
      await expect(kunci(id, 1_110)).rejects.toThrow(/baris_final_tanpa_ppn_di_atas_modal/);
    });

    it("nilai bersih final tanpa PPN di bawah modal × qty → DITOLAK; tepat di lantai → diterima", async () => {
      const id = await barisBerPpn();
      // 1.105 ≥ 1.000 (CHECK lama lolos) tetapi 1.105 × 100 < 1.000 × 111.
      await expect(kunci(id, 1_120, 1_105)).rejects.toThrow(
        /baris_bersih_final_tanpa_ppn_tidak_di_bawah_modal/,
      );
      await kunci(id, 1_120, 1_110);
      const [b] = await f.q(
        `SELECT harga_final_rp::int AS f, nilai_bersih_final_rp::int AS n FROM baris_invoice WHERE id = $1`,
        [id],
      );
      expect(b).toEqual({ f: 1_120, n: 1_110 });
    });

    it("a = 2 dari qty 3 dengan subsidi S = 50: lantai terendah (L = S + ⌈Mc × a × φ⌉ = 2.270) diterima, 1 rupiah di bawah ditolak", async () => {
      // (N − S) × 100 ≥ 1.000 × 2 × 111 ⇔ N ≥ 2.270. CHECK lama (N ≥ Mc × a + S = 2.050) meloloskan 2.269.
      const ditolak = await barisBerPpn({ qty: 3, subsidi: 50 });
      await expect(kunci(ditolak, 1_150, 2_269, 2)).rejects.toThrow(
        /baris_bersih_final_tanpa_ppn_tidak_di_bawah_modal/,
      );
      const diterima = await barisBerPpn({ qty: 3, subsidi: 50 });
      await kunci(diterima, 1_150, 2_270, 2);
      const [b] = await f.q(
        `SELECT nilai_bersih_final_rp::int AS n, qty_teralokasi AS a FROM baris_invoice WHERE id = $1`,
        [diterima],
      );
      expect(b).toEqual({ n: 2_270, a: 2 });
    });

    it("a = 0 (refund stok penuh): harga final NULL, nilai bersih 0, subsidi tidak dihitung → diterima", async () => {
      const id = await barisBerPpn({ qty: 3, subsidi: 50 });
      await kunci(id, null, 0, 0);
      const [b] = await f.q(
        `SELECT harga_final_rp AS f, nilai_bersih_final_rp::int AS n FROM baris_invoice WHERE id = $1`,
        [id],
      );
      expect(b).toEqual({ f: null, n: 0 });
    });

    it("baris bebas PPN (φ 1/1): lantai sama dengan CHECK lama — margin 1 rupiah diterima, margin 0 ditolak", async () => {
      const nol = await barisBerPpn({ bebasPpn: true });
      await expect(kunci(nol, 1_000, 1_000)).rejects.toThrow(
        /baris_harga_final|baris_final_tanpa_ppn_di_atas_modal/,
      );
      const satu = await barisBerPpn({ bebasPpn: true });
      await kunci(satu, 1_001, 1_000);
      const [b] = await f.q(
        `SELECT harga_final_rp::int AS f, nilai_bersih_final_rp::int AS n FROM baris_invoice WHERE id = $1`,
        [satu],
      );
      expect(b).toEqual({ f: 1_001, n: 1_000 });
    });

    it("baris tanpa φ (lama / fixture) tidak terkena CHECK baru", async () => {
      const barang = await f.buatBarang({ modal: 500 });
      const slot = await f.buatSlot();
      const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
      await jalankanCutoff(f.opsi(f.waktuUji(), port()));
      expect((await f.grup(grupId)).status).toBe("HARGA_TERKUNCI");
    });

    it("CHECK terpasang & tervalidasi (bukan NOT VALID)", async () => {
      const r = await f.q(
        `SELECT conname, convalidated FROM pg_constraint
          WHERE conname IN ('baris_final_tanpa_ppn_di_atas_modal',
                            'baris_bersih_final_tanpa_ppn_tidak_di_bawah_modal') ORDER BY conname`,
      );
      expect(r).toEqual([
        { conname: "baris_bersih_final_tanpa_ppn_tidak_di_bawah_modal", convalidated: true },
        { conname: "baris_final_tanpa_ppn_di_atas_modal", convalidated: true },
      ]);
    });
  });

  describe("race ganti timpaan saat cut-off", () => {
    const tungguAdaYangMenunggu = async () => {
      for (let i = 0; i < 500; i++) {
        const r = await f.q(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (Number(r[0]?.["n"] ?? 0) > 0) return;
        await tidur(20);
      }
      throw new Error("tidak ada sesi yang menunggu kunci");
    };

    it("admin mengganti timpaan (500 → 1.150) di tengah cut-off → tidak terkunci atas modal 500 basi", async () => {
      // Modal satuan 500 dan timpaan lama 500 (sama): dengan bug lama, transaksi cut-off yang menunggu baris
      // timpaan lama jatuh ke modal satuan 500 = modal port → harga terkunci 1.000 di atas modal "500" padahal
      // modal efektif sudah 1.150 (di bawah modal).
      const barang = await f.buatBarang({ modal: 500 });
      const lama = await f.satu(
        `INSERT INTO modal_timpaan (satuan_jual_id, modal_rp, catatan, dibuat_oleh)
         VALUES ($1, 500, 'uji lama', $2) RETURNING id`,
        [barang.sj, admin],
      );
      const slot = await f.buatSlot();
      const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
      const t = f.waktuUji();

      // Penulis seperti admin harga T-037: produk → satuan_jual FOR UPDATE → cabut lama → sisip baru (terbuka).
      const c = await f.db.$client.connect();
      try {
        await c.query("BEGIN");
        await c.query(
          `SELECT p.id FROM produk p JOIN sku s ON s.produk_id = p.id JOIN satuan_jual sj ON sj.sku_id = s.id
            WHERE sj.id = $1 FOR UPDATE OF p`,
          [barang.sj],
        );
        await c.query(`SELECT id FROM satuan_jual WHERE id = $1 FOR UPDATE`, [barang.sj]);
        await c.query(
          `UPDATE modal_timpaan SET dicabut_pada = now(), dicabut_oleh = $2 WHERE id = $1`,
          [lama, admin],
        );
        await c.query(
          `INSERT INTO modal_timpaan (satuan_jual_id, modal_rp, catatan, dibuat_oleh)
           VALUES ($1, 1150, 'uji baru', $2)`,
          [barang.sj, admin],
        );
        // Port harga (di luar transaksi) membaca data TERCOMMIT: modal 500; transaksi cut-off lalu menunggu.
        const putaran = putaranGrup(grupId, t, port());
        await tungguAdaYangMenunggu();
        await c.query("COMMIT");
        expect(await putaran).toEqual(["BUTUH_EKSTERNAL"]);
      } finally {
        c.release();
      }
      expect((await f.grup(grupId)).status).toBe("TAGIHAN_TERBIT");
      const basi = await f.angka(
        `SELECT count(*)::int AS v FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
          WHERE i.grup_id = $1 AND b.modal_cutoff_rp IS NOT NULL`,
        [grupId],
      );
      expect(basi).toBe(0);

      // Putaran berikutnya (lease lama habis): modal segar 1.150 ≥ harga 1.000 → DITAHAN, tanpa ledger.
      await jalankanCutoff(f.opsi(new Date(t.getTime() + 6 * 60_000), port()));
      expect((await f.grup(grupId)).status).toBe("DITAHAN");
      expect(await f.ledgerGrup(grupId)).toBe(0);
    }, 30_000);
  });

  describe("galat port harga sementara vs permanen", () => {
    it("statement_timeout (SQLSTATE 57014) di port → SEMENTARA: grup tidak DITAHAN, lalu terkunci setelah pulih", async () => {
      const barang = await f.buatBarang({ modal: 500 });
      const slot = await f.buatSlot();
      const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
      const t = f.waktuUji();
      // Koneksi terpisah dengan statement_timeout 50 ms; repo katalog "lambat" memicu galat 57014 nyata.
      const u = new URL(URL_ADMIN ?? "");
      u.pathname = `/${String((await f.q(`SELECT current_database() AS d`))[0]?.["d"])}`;
      u.searchParams.set("options", "-c statement_timeout=50");
      const lambat = buatDb(u.toString());
      try {
        const repo = buatRepoKatalog(f.db);
        const portLambat = port({
          ...repo,
          muatData: async () => {
            await lambat.$client.query("SELECT pg_sleep(1)");
            return repo.muatData();
          },
        });
        const h = await portLambat({ gudangId: f.gudang, satuanJualIds: [barang.sj], sekarang: t });
        expect(h.harga).toBe("SEMENTARA");
        for (let i = 0; i < 6; i++) {
          const r = await putaranGrup(grupId, new Date(t.getTime() + i * 6 * 60_000), portLambat);
          expect(r).toEqual(["BUTUH_EKSTERNAL"]);
        }
        expect((await f.grup(grupId)).status).toBe("TAGIHAN_TERBIT");
        // Dihitung TERPISAH (jenis HARGA_SEMENTARA, batas 30), dengan kode galat (SQLSTATE) sebagai kelas.
        expect(
          await f.q(
            `SELECT data->>'jenis' AS jenis, data->>'kelas' AS kelas, count(*)::int AS n FROM log_audit
              WHERE jenis = 'CUTOFF_PERCOBAAN_GAGAL' AND ref_jenis = 'grup' AND ref_id = $1
              GROUP BY 1, 2`,
            [grupId],
          ),
        ).toEqual([{ jenis: "HARGA_SEMENTARA", kelas: "57014", n: 6 }]);
      } finally {
        await tutupDb(lambat);
      }
      await jalankanCutoff(f.opsi(new Date(t.getTime() + 40 * 60_000), port()));
      expect((await f.grup(grupId)).status).toBe("HARGA_TERKUNCI");
    }, 30_000);

    it("harga SEMENTARA berulang sampai batas → DITAHAN HARGA_TIDAK_TERSEDIA + tinjauan HARGA_SEMENTARA_BERULANG", async () => {
      const barang = await f.buatBarang({ modal: 500 });
      const slot = await f.buatSlot();
      const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
      const t = f.waktuUji();
      const repo = buatRepoKatalog(f.db);
      const portPutus = port({
        ...repo,
        muatData: () =>
          Promise.reject(Object.assign(new Error("koneksi gagal"), { code: "08006" })),
      });
      const peristiwa: string[] = [];
      for (let i = 0; i < 3; i++) {
        await jalankanCutoff(
          f.opsi(new Date(t.getTime() + i * 6 * 60_000), portPutus, {
            batasHargaSementara: 3,
            catat: (e) => {
              if (e.grupId === grupId && e.kode !== "CUTOFF_GRUP") {
                peristiwa.push(`${e.kode}:${e.keterangan ?? ""}`);
              }
            },
          }),
        );
      }
      expect(peristiwa).toEqual([
        "CUTOFF_HARGA_SEMENTARA:08006",
        "CUTOFF_HARGA_SEMENTARA:08006",
        "CUTOFF_HARGA_SEMENTARA:08006",
        "CUTOFF_HARGA_SEMENTARA_DITAHAN:08006",
      ]);
      expect(await f.grup(grupId)).toEqual({ status: "DITAHAN", alasan: "HARGA_TIDAK_TERSEDIA" });
      expect(await f.ledgerGrup(grupId)).toBe(0);
      const [tinjau] = await f.q(
        `SELECT data FROM antrean_tinjauan WHERE jenis = 'GRUP_DITAHAN' AND entitas_id = $1`,
        [grupId],
      );
      expect(tinjau?.["data"]).toMatchObject({
        alasan: "HARGA_TIDAK_TERSEDIA",
        penyebab: "HARGA_SEMENTARA_BERULANG",
        kelas: "08006",
        percobaan: 3,
      });
    }, 30_000);

    it("galat permanen (42P01 relasi tidak ada) → gagal tertutup: DITAHAN HARGA_TIDAK_TERSEDIA", async () => {
      const barang = await f.buatBarang({ modal: 500 });
      const slot = await f.buatSlot();
      const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
      const repo = buatRepoKatalog(f.db);
      const portRusak = port({
        ...repo,
        muatData: async () => {
          await f.db.$client.query("SELECT 1 FROM tabel_yang_tidak_ada");
          return repo.muatData();
        },
      });
      await jalankanCutoff(f.opsi(f.waktuUji(), portRusak));
      expect(await f.grup(grupId)).toEqual({ status: "DITAHAN", alasan: "HARGA_TIDAK_TERSEDIA" });
      expect(await f.ledgerGrup(grupId)).toBe(0);
    });
  });
});
