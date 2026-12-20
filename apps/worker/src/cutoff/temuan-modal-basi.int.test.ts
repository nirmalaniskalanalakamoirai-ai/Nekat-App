// TEMUAN T-044 #1 (API-A09, TC-HE-39 / TC-GO-21, P-10): modal BASI tetap dipakai saat cut-off.
//
// Lokasi : apps/worker/src/cutoff/harga.ts (`buatPortHargaCutoff`) + apps/worker/src/main.ts:146.
// Klaim  : header harga.ts — "Modal kosong/kedaluwarsa (P-10) … → modal null → grup DITAHAN
//          HARGA_TIDAK_TERSEDIA"; spes T-023 §9 — "modal cut-off diambil dari snapshot … (≤ umur data P-10)".
// Fakta  : kesegaran modal hanya diperiksa lewat `KonfigurasiHarga.batasUsiaModalMenit`
//          (`cekKesegaranModal`), sedangkan worker memberi `KONFIGURASI_HARGA_BAWAAN` (nilainya null).
//          `maksUmurDataMenit` yang diteruskan ke port hanya dipakai untuk status STOK. Akibatnya modal Gudang
//          yang sudah berjam-jam tidak disinkron (job sinkron mati / Gudang tak terjangkau) tetap dipakai
//          sebagai modal cut-off, lalu harga dikunci dan selisih dikreditkan.
// Dampak : bila modal sebenarnya sudah naik di Gudang, pagar "tidak menjual di bawah modal" di cut-off
//          memakai angka lama → grup bisa terkunci di bawah modal terkini (CLAUDE.md: tidak ada harga di bawah
//          modal). Checkout (T-033b) sudah menolak modal basi (P-10 → STOK_SEDANG_DICEK); cut-off belum.
// Status : TIDAK diperbaiki di T-044 (kode produksi tidak diubah). Tes ditandai `it.fails`: ia akan
//          "lulus" selama bug ada, dan GAGAL (memberi tahu) begitu bug diperbaiki → ganti ke `it` saat itu.
//
// Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF.
import { buatPembacaSnapshotInventori, buatRepoKatalog } from "@nekat/db";
import { KONFIGURASI_HARGA_BAWAAN } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { siapkanFixtureSkenario, type FixtureSkenario } from "./fixture-skenario.test-util.js";
import { buatPortHargaCutoff } from "./harga.js";
import { jalankanCutoff } from "./job.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const P10_MENIT = 15;

describe.skipIf(!URL_ADMIN)("TEMUAN T-044 #1: modal basi di cut-off (PostgreSQL nyata)", () => {
  let f: FixtureSkenario;

  beforeAll(async () => {
    f = await siapkanFixtureSkenario(URL_ADMIN ?? "", "temuan_modal");
  }, 60_000);

  afterAll(async () => {
    await f.tutup();
  });

  /** Dirangkai PERSIS seperti apps/worker/src/main.ts (mode gudang). */
  const portSepertiMain = () =>
    buatPortHargaCutoff({
      repo: buatRepoKatalog(f.db),
      snapshot: buatPembacaSnapshotInventori(f.db),
      sumber: "gudang",
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      maksUmurDataMenit: P10_MENIT,
      cacheMs: 0,
    });

  it("prasyarat: konfigurasi bawaan worker tidak membawa batas usia modal", () => {
    // Akar masalah: inilah satu-satunya jalur pemeriksaan kesegaran modal di engine.
    expect(KONFIGURASI_HARGA_BAWAAN.batasUsiaModalMenit).toBeNull();
  });

  it.fails(
    "API-A09 (TC-HE-39, TC-GO-21): port harga cut-off mode gudang, modal > P-10 menit → modal null (gagal tertutup)",
    async () => {
      const sekarang = f.waktuUji();
      const barang = await f.buatBarang({
        modal: 500,
        modalPada: new Date(sekarang.getTime() - 2 * 3_600_000),
      });
      const h = await portSepertiMain()({
        gudangId: f.gudang,
        satuanJualIds: [barang.sj],
        sekarang,
      });
      // Harapan spes: modal basi → null. Fakta: 500 (modal 2 jam lalu tetap dipakai).
      expect(h.harga?.get(barang.sj)?.modalRp ?? null).toBeNull();
    },
  );

  it.fails(
    "API-A09 (TC-GO-21): cut-off dengan modal Gudang basi → DITAHAN HARGA_TIDAK_TERSEDIA, tanpa ledger",
    async () => {
      const sekarang = f.waktuUji();
      const barang = await f.buatBarang({
        modal: 500,
        modalPada: new Date(sekarang.getTime() - 2 * 3_600_000),
      });
      const slot = await f.buatSlot();
      const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
      await jalankanCutoff(f.opsi(sekarang, portSepertiMain()));
      // Fakta saat ini: HARGA_TERKUNCI dengan modal_cutoff_rp = 500 dari data 2 jam lalu.
      expect(await f.grup(grupId)).toEqual({ status: "DITAHAN", alasan: "HARGA_TIDAK_TERSEDIA" });
      expect(await f.ledgerGrup(grupId)).toBe(0);
    },
  );

  it("bukti perilaku saat ini (dokumentasi temuan): modal basi dikunci sebagai modal cut-off", async () => {
    const sekarang = f.waktuUji();
    const barang = await f.buatBarang({
      modal: 500,
      modalPada: new Date(sekarang.getTime() - 2 * 3_600_000),
    });
    const slot = await f.buatSlot();
    const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    await jalankanCutoff(f.opsi(sekarang, portSepertiMain()));
    expect((await f.grup(grupId)).status).toBe("HARGA_TERKUNCI");
    const mc = await f.q(
      `SELECT DISTINCT b.modal_cutoff_rp AS mc FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
        WHERE i.grup_id = $1 AND b.jenis = 'BARANG'`,
      [grupId],
    );
    expect(mc.map((x) => Number(x["mc"]))).toEqual([500]);
  });
});
