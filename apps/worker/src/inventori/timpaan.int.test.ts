// Tes integrasi job harian timpaan di bawah modal Gudang (T-059, audit T-046 #7) terhadap PostgreSQL NYATA:
// kueri repo (aktif, sumber GUDANG, < modal), alert sekali per hari WIB lewat pencatat alert yang sama dengan job
// lain (log_audit ALERT_*), dan TIDAK ADA perubahan data (timpaan/modal tetap).
// Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF.
import { buatPencatatAlert, buatRepoTimpaanModal } from "@nekat/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  buatFixturPesanan,
  type FixturPesanan,
} from "../../../../packages/db/src/repo/fixture-pesanan.test-util.js";
import { jalankanCekTimpaan } from "./timpaan.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("job timpaan di bawah modal Gudang (PostgreSQL nyata)", () => {
  let f: FixturPesanan;
  const sj: Record<string, string> = {};

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "timpaan");
    const admin = await f.satu(
      "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Timpaan', '+6281300005901') RETURNING id",
    );
    const [p] = await f.q(
      `SELECT s.produk_id FROM satuan_jual sj JOIN sku s ON s.id = sj.sku_id WHERE sj.id = $1`,
      [f.id.sj],
    );
    // Kasus: modal Gudang, timpaan, dicabut?, sumber.
    const kasus: [string, number, number, boolean, "GUDANG" | "MANUAL"][] = [
      ["bawah1", 10_000, 9_000, false, "GUDANG"], // ditandai
      ["bawah2", 20_000, 19_999, false, "GUDANG"], // ditandai
      ["sama", 10_000, 10_000, false, "GUDANG"],
      ["atas", 10_000, 12_000, false, "GUDANG"],
      ["dicabut", 10_000, 5_000, true, "GUDANG"],
      ["manual", 10_000, 5_000, false, "MANUAL"],
    ];
    for (const [k, modal, timpaan, dicabut, sumber] of kasus) {
      const sku = await f.satu(
        `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
        [p?.["produk_id"], `TP-${k}`],
      );
      sj[k] = await f.satu(
        `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_1', 1, 1000) RETURNING id`,
        [sku],
      );
      await f.q(
        `INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, modal_gudang_rp, data_pada, disinkron_pada)
         VALUES ($1, $2, $3, CASE WHEN $3 = 'GUDANG' THEN $2::bigint END, now(), CASE WHEN $3 = 'GUDANG' THEN now() END)`,
        [sj[k], modal, sumber],
      );
      await f.q(
        `INSERT INTO modal_timpaan (satuan_jual_id, modal_rp, catatan, dibuat_oleh, dicabut_oleh, dicabut_pada)
         VALUES ($1, $2, 'nego pemasok', $3, CASE WHEN $4 THEN $3::uuid END, CASE WHEN $4 THEN now() END)`,
        [sj[k], timpaan, admin, dicabut],
      );
    }
  });

  afterAll(async () => {
    await f.tutup();
  });

  it("repo: hanya timpaan aktif < modal Gudang; jumlah total walau daftar dibatasi", async () => {
    const repo = buatRepoTimpaanModal(f.db);
    const semua = await repo.timpaanDiBawahModalGudang(50);
    const harap = [sj["bawah1"], sj["bawah2"]].sort();
    expect(semua).toEqual({ jumlah: 2, satuanJualIds: harap });
    const satu = await repo.timpaanDiBawahModalGudang(1);
    expect(satu).toEqual({ jumlah: 2, satuanJualIds: [harap[0]] });
  });

  it("job: satu alert per hari WIB (run ulang = tanpa alert baru), tanpa nominal; data timpaan/modal tidak berubah", async () => {
    const foto = () =>
      f.q(
        `SELECT t.id, t.modal_rp::int AS t, t.dicabut_pada, m.modal_rp::int AS m, m.diubah_pada
           FROM modal_timpaan t JOIN modal_satuan_jual m ON m.satuan_jual_id = t.satuan_jual_id
          ORDER BY t.id`,
      );
    const sebelum = await foto();
    const jalan = (jam: Date) =>
      jalankanCekTimpaan({
        repo: buatRepoTimpaanModal(f.db),
        alert: buatPencatatAlert(f.db),
        jam: () => jam,
      });
    const jam = new Date("2026-12-24T22:43:00Z"); // 05.43 WIB 25 Des
    const [a, b] = await Promise.all([jalan(jam), jalan(jam)]);
    expect([a?.alertBaru, b?.alertBaru].sort()).toEqual([false, true]);
    expect(a?.jumlah).toBe(2);
    const baris = await f.q(
      `SELECT ref_jenis, ref_id, data FROM log_audit WHERE jenis = 'ALERT_TIMPAAN_DI_BAWAH_MODAL_GUDANG'`,
    );
    expect(baris).toHaveLength(1);
    expect(baris[0]).toMatchObject({ ref_jenis: "timpaan", ref_id: "2026-12-25" });
    expect(baris[0]?.["data"]).toEqual({
      kode: "TIMPAAN_DI_BAWAH_MODAL_GUDANG",
      jendela: "2026-12-25",
      jumlah: 2,
      satuanJualIds: [sj["bawah1"], sj["bawah2"]].sort().join(","),
      terpotong: false,
    });
    // Hari berikutnya → alert baru.
    expect((await jalan(new Date("2026-12-25T22:43:00Z"))).alertBaru).toBe(true);
    expect(await foto()).toEqual(sebelum);
  });
});
