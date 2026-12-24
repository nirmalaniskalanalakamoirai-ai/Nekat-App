// TEMUAN T-044 #1 (API-A09, TC-HE-39 / TC-GO-21, P-10): modal BASI dipakai saat cut-off — DIPERBAIKI T-023b.
//
// Lokasi : apps/worker/src/cutoff/harga.ts (`buatPortHargaCutoff`) + apps/worker/src/main.ts.
// Bug    : kesegaran modal hanya diperiksa lewat `KonfigurasiHarga.batasUsiaModalMenit`, sedangkan worker
//          memberi `KONFIGURASI_HARGA_BAWAAN` (null); `maksUmurDataMenit` hanya dipakai untuk status STOK.
//          Modal Gudang berjam-jam tanpa sinkron tetap dikunci sebagai modal cut-off.
// Perbaikan (T-023b): port menurunkan batas usia modal dari `sumber` + `maksUmurDataMenit` lewat
//          `batasUsiaModalP10` — sumber yang SAMA dengan checkout API (server.ts) — dan memeriksa
//          `cekKesegaranModal`. Modal basi → null → grup DITAHAN HARGA_TIDAK_TERSEDIA tanpa ledger.
//          Konfigurasi P-10 tidak sah → harga null (gagal tertutup).
//
// Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF.
import { buatPembacaSnapshotInventori, buatRepoKatalog } from "@nekat/db";
import { batasUsiaModalP10, KONFIGURASI_HARGA_BAWAAN } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { siapkanFixtureSkenario, type FixtureSkenario } from "./fixture-skenario.test-util.js";
import { petaHarga } from "./harga-peta.test-util.js";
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

  it("prasyarat: konfigurasi bawaan worker tetap null — batas P-10 tidak bergantung padanya", () => {
    // Akar masalah lama: satu-satunya jalur pemeriksaan kesegaran modal. Kini batas diambil dari P-10.
    expect(KONFIGURASI_HARGA_BAWAAN.batasUsiaModalMenit).toBeNull();
    expect(batasUsiaModalP10("gudang", P10_MENIT)).toBe(P10_MENIT);
  });

  it("API-A09 (TC-HE-39, TC-GO-21): port harga cut-off mode gudang, modal > P-10 menit → modal null (gagal tertutup)", async () => {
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
    // Modal 2 jam lalu > P-10 15 menit → null.
    expect(petaHarga(h)?.get(barang.sj)?.modalRp ?? null).toBeNull();
  });

  it("API-A09 (TC-GO-21): cut-off dengan modal Gudang basi → DITAHAN HARGA_TIDAK_TERSEDIA, tanpa ledger", async () => {
    const sekarang = f.waktuUji();
    const barang = await f.buatBarang({
      modal: 500,
      modalPada: new Date(sekarang.getTime() - 2 * 3_600_000),
    });
    const slot = await f.buatSlot();
    const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    await jalankanCutoff(f.opsi(sekarang, portSepertiMain()));
    expect(await f.grup(grupId)).toEqual({ status: "DITAHAN", alasan: "HARGA_TIDAK_TERSEDIA" });
    expect(await f.ledgerGrup(grupId)).toBe(0);
  });

  it("kontrol positif: modal Gudang segar (≤ P-10) → HARGA_TERKUNCI dengan modal cut-off dari snapshot", async () => {
    const sekarang = f.waktuUji();
    const barang = await f.buatBarang({
      modal: 500,
      modalPada: new Date(sekarang.getTime() - 5 * 60_000),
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

  it("modal Gudang basi tidak pernah tertulis sebagai modal cut-off", async () => {
    const sekarang = f.waktuUji();
    const barang = await f.buatBarang({
      modal: 500,
      modalPada: new Date(sekarang.getTime() - 2 * 3_600_000),
    });
    const slot = await f.buatSlot();
    const { grupId } = await f.buatGrupLunas(slot, [{}, {}, {}], barang);
    await jalankanCutoff(f.opsi(sekarang, portSepertiMain()));
    expect((await f.grup(grupId)).status).toBe("DITAHAN");
    const mc = await f.q(
      `SELECT b.modal_cutoff_rp AS mc FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
        WHERE i.grup_id = $1 AND b.jenis = 'BARANG' AND b.modal_cutoff_rp IS NOT NULL`,
      [grupId],
    );
    expect(mc).toEqual([]);
  });
});
