// T-044 skenario harga cut-off J-05 terhadap PostgreSQL NYATA (matriks T-011 §3: API-A09, B11, B12, B18).
// Repo cut-off + ledger + outbox nyata. Harga cut-off: port engine harga NYATA atas katalog PG (A09) atau
// port palsu dengan modal/harga cut-off yang diatur (B11/B12/B18).
// Temuan modal basi di cut-off ada di `temuan-modal-basi.int.test.ts`.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF (bukan harga/margin/modal NEKAT; keputusan #6).
import { buatPembacaSnapshotInventori, buatRepoKatalog, cariSelisihSaldo } from "@nekat/db";
import {
  KONFIGURASI_HARGA_BAWAAN,
  type HargaCutoffSatuan,
  type PortHargaCutoff,
} from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  selaraskanModalUji,
  siapkanFixtureSkenario,
  type FixtureSkenario,
} from "./fixture-skenario.test-util.js";
import { buatPortHargaCutoff } from "./harga.js";
import { jalankanCutoff } from "./job.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("T-044 skenario harga cut-off (PostgreSQL nyata)", () => {
  let f: FixtureSkenario;

  beforeAll(async () => {
    f = await siapkanFixtureSkenario(URL_ADMIN ?? "", "skenario_harga");
  }, 60_000);

  afterAll(async () => {
    await f.tutup();
  });

  /**
   * Port harga palsu: modal & harga Belanja Bareng cut-off sama untuk semua satuan. Modal juga ditulis ke DB
   * (T-054: repo membaca ulang modal efektif di dalam kunci).
   */
  const hargaTetap =
    (modalRp: number, mitra: number): PortHargaCutoff =>
    async ({ satuanJualIds }) => {
      await selaraskanModalUji(f.db, satuanJualIds, modalRp);
      return {
        harga: new Map<string, HargaCutoffSatuan>(
          satuanJualIds.map((s) => [s, { modalRp, hargaPerLevel: { MITRA_GROSIR: mitra } }]),
        ),
        ppnFaktor: null,
      };
    };

  /** Port harga NYATA (engine T-020 atas katalog PG), mode gudang seperti worker production. */
  const portNyata = () =>
    buatPortHargaCutoff({
      repo: buatRepoKatalog(f.db),
      snapshot: buatPembacaSnapshotInventori(f.db),
      sumber: "gudang",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: 15,
      cacheMs: 0,
    });

  const barisFinal = (grupId: string) =>
    f.q(
      `SELECT b.harga_final_rp AS f, b.modal_cutoff_rp AS mc, b.nilai_bersih_final_rp AS t,
              b.qty_teralokasi AS a
         FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
        WHERE i.grup_id = $1 AND b.jenis = 'BARANG' ORDER BY b.id`,
      [grupId],
    );

  // ---------- API-A09: port harga nyata atas katalog PG ----------

  it("API-A09 (TC-HE-39, TC-GO-21): modal segar di katalog PG → engine nyata mengunci harga; modal cut-off = modal katalog", async () => {
    const sekarang = f.waktuUji();
    const barang = await f.buatBarang({
      modal: 500,
      modalPada: new Date(sekarang.getTime() - 60_000),
    });
    const slot = await f.buatSlot();
    const { grupId, peserta } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    await jalankanCutoff(f.opsi(sekarang, portNyata()));
    expect(await f.grup(grupId)).toEqual({ status: "HARGA_TERKUNCI", alasan: null });
    // Harga Belanja Bareng katalog (1.100) > D (1.000) → F = D, tanpa selisih; modal cut-off = 500.
    for (const b of await barisFinal(grupId)) {
      expect(Number(b["mc"])).toBe(500);
      expect(Number(b["f"])).toBe(1_000);
    }
    for (const p of peserta) expect(await f.saldo(p.akunId)).toBe(0);
  });

  it("API-A09 (TC-HE-39, TC-GO-21): modal kosong di katalog PG → DITAHAN HARGA_TIDAK_TERSEDIA, tanpa ledger/picking", async () => {
    const barang = await f.buatBarang({ modal: null });
    const slot = await f.buatSlot();
    const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    await jalankanCutoff(f.opsi(f.waktuUji(), portNyata()));
    expect(await f.grup(grupId)).toEqual({ status: "DITAHAN", alasan: "HARGA_TIDAK_TERSEDIA" });
    expect(await f.ledgerGrup(grupId)).toBe(0);
    expect(await f.jumlahOutbox(grupId, "PICKING")).toBe(0);
  });

  // ---------- API-B11: diskon + modal naik di cut-off ----------

  it("API-B11 (TC-HE-29, TC-GO-25, P-26): nilai bersih setelah diskon < modal cut-off → DITAHAN DI_BAWAH_MODAL, tanpa ledger/picking", async () => {
    const barang = await f.buatBarang();
    const slot = await f.buatSlot();
    // D 1.000 × 2 − P 300 = 1.700 ≥ modal terbit 800 × 2. Cut-off: modal 900 → lantai 1.800 > 1.700.
    // F = min(D, H_c 1.000) = 1.000 > 900 (PG-1 lolos), jadi yang menahan adalah pagar nilai bersih.
    const spek = { qty: 2, harga: 1_000, modal: 800, potongan: 300 };
    const { grupId } = await f.buatGrupLunas(slot, [spek, spek, spek], barang);
    await jalankanCutoff(f.opsi(f.waktuUji(), hargaTetap(900, 1_000)));
    expect(await f.grup(grupId)).toEqual({ status: "DITAHAN", alasan: "DI_BAWAH_MODAL" });
    expect(await f.ledgerGrup(grupId)).toBe(0);
    expect(await f.jumlahOutbox(grupId, "PICKING")).toBe(0);
    for (const b of await barisFinal(grupId)) expect(b["t"]).toBeNull();
  });

  it("API-B11 (kontrol batas): nilai bersih setelah diskon = modal cut-off → TERKUNCI (pagar ≥, bukan >)", async () => {
    const barang = await f.buatBarang();
    const slot = await f.buatSlot();
    const spek = { qty: 2, harga: 1_000, modal: 800, potongan: 300 };
    const { grupId } = await f.buatGrupLunas(slot, [spek, spek, spek], barang);
    // Modal cut-off 850 → lantai 1.700 = nilai bersih.
    await jalankanCutoff(f.opsi(f.waktuUji(), hargaTetap(850, 1_000)));
    expect((await f.grup(grupId)).status).toBe("HARGA_TERKUNCI");
    for (const b of await barisFinal(grupId)) {
      expect(Number(b["t"])).toBeGreaterThanOrEqual(850 * Number(b["a"]));
    }
    expect(await cariSelisihSaldo(f.db)).toEqual([]);
  });

  // ---------- API-B12: kredit dibatasi pagar modal ----------

  it("API-B12 (TC-HE-30, TC-GO-26, P-23): harga turun tetapi kredit dibatasi lantai modal → nilai bersih final = modal × a, kredit = sisa", async () => {
    const barang = await f.buatBarang();
    const slot = await f.buatSlot();
    // D 1.000 × 2 − P 300 = 1.700 dibayar. Cut-off: H_c 900, modal 800.
    //   T = F × a − P_a = 1.800 − 300 = 1.500 < L = 800 × 2 = 1.600 → T' = 1.600.
    //   Tanpa pagar kreditnya (D − F) × a = 200; dengan pagar 1.700 − 1.600 = 100.
    const spek = { qty: 2, harga: 1_000, modal: 800, potongan: 300 };
    const { grupId, peserta } = await f.buatGrupLunas(slot, [spek, spek, spek], barang);
    await jalankanCutoff(f.opsi(f.waktuUji(), hargaTetap(800, 900)));
    expect((await f.grup(grupId)).status).toBe("HARGA_TERKUNCI");
    for (const b of await barisFinal(grupId)) {
      expect(Number(b["f"])).toBe(900);
      expect(Number(b["mc"])).toBe(800);
      expect(Number(b["t"])).toBe(1_600);
    }
    for (const p of peserta) expect(await f.saldo(p.akunId)).toBe(100);
    expect(await f.ledgerGrup(grupId)).toBe(300);
    expect(await cariSelisihSaldo(f.db)).toEqual([]);
  });

  // ---------- API-B18: subsidi ongkir ikut lantai nilai bersih ----------

  it("API-B18 (TC-OS-22, P-26): modal naik, nilai bersih − subsidi ongkir < modal cut-off → DITAHAN DI_BAWAH_MODAL", async () => {
    const barang = await f.buatBarang();
    const slot = await f.buatSlot();
    // D 1.000 × 2 − S 300 = 1.700 ≥ modal terbit 800 × 2. Cut-off modal 900 → 1.800 > 1.700.
    const spek = { qty: 2, harga: 1_000, modal: 800, ongkir: 500, subsidi: 300 };
    const { grupId } = await f.buatGrupLunas(slot, [spek, spek, spek], barang);
    await jalankanCutoff(f.opsi(f.waktuUji(), hargaTetap(900, 1_000)));
    expect(await f.grup(grupId)).toEqual({ status: "DITAHAN", alasan: "DI_BAWAH_MODAL" });
    expect(await f.ledgerGrup(grupId)).toBe(0);
    expect(await f.jumlahOutbox(grupId, "PICKING")).toBe(0);
  });

  it("API-B18 (kontrol): subsidi ongkir tetap ditanggung barang → nilai bersih final ≥ modal × a + S (CHECK DB), tanpa kredit", async () => {
    const barang = await f.buatBarang();
    const slot = await f.buatSlot();
    const spek = { qty: 2, harga: 1_000, modal: 800, ongkir: 500, subsidi: 300 };
    const { grupId, peserta } = await f.buatGrupLunas(slot, [spek, spek, spek], barang);
    // Modal cut-off 850: D × a − S = 1.700 = 850 × 2 → lolos. L = S + 1.700 = 2.000 = T → kredit 0.
    await jalankanCutoff(f.opsi(f.waktuUji(), hargaTetap(850, 1_000)));
    expect((await f.grup(grupId)).status).toBe("HARGA_TERKUNCI");
    for (const b of await barisFinal(grupId)) expect(Number(b["t"])).toBe(2_000);
    for (const p of peserta) expect(await f.saldo(p.akunId)).toBe(0);
  });
});
