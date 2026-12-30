// Tes integrasi T-066 terhadap PostgreSQL NYATA: mode INVENTORY_SOURCE=local, picking diterima mengurangi
// `stok_lokasi.tersedia` tepat sekali (grup & pesanan individu), stok bebas checkout tidak melonjak setelah
// picking, replay/paralel tanpa pengurangan ganda, jepit 0 + STOK_NEGATIF, mode Gudang tidak disentuh.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF (rupiah & stok = data uji, bukan keputusan).
import { randomBytes } from "node:crypto";
import { LocalInventory } from "@nekat/adapters";
import {
  buatDb,
  buatPenyimpanIdempotensiPg,
  buatRepoCutoff,
  buatRepoInventoriLokal,
  buatRepoOutboxPicking,
  buatRepoPesananIndividuSiap,
  jalankanMigrasi,
  jalankanSeed,
  tutupDb,
  type Db,
} from "@nekat/db";
import type { BarisBarangRencana } from "@nekat/domain";
import type { NamaSumberInventory } from "@nekat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kunciDanCekStokBaris } from "../../../../packages/db/src/repo/checkout.js";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "../../../../packages/db/src/repo/fixture-grup-admin.test-util.js";
import { grupTerkunciUji } from "../../../../packages/db/src/repo/fixture-pengiriman.test-util.js";
import {
  kunciGrupPicking,
  kunciInvoicePicking,
  terapkanPickingDiterima,
  terapkanPickingIndividuDiterima,
} from "../../../../packages/db/src/repo/pengiriman.js";
import { buatPortStokCutoff } from "../cutoff/job.js";
import { kirimOutboxPicking } from "../inventori/picking.js";
import { jalankanPesananIndividuSiap } from "./jobs.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 4) => randomBytes(n).toString("hex");

async function sqlAdmin(s: string) {
  const a = buatDb(URL_ADMIN ?? "");
  a.$client.on("error", () => undefined);
  try {
    await a.$client.query(s);
  } finally {
    await tutupDb(a);
  }
}

class Batalkan extends Error {}

describe.skipIf(!URL_ADMIN)("T-066 stok lokal berkurang saat picking (PostgreSQL nyata)", () => {
  let db: Db;
  let fx: FixtureGrupAdmin;
  let lokal: LocalInventory;
  const namaDb = `nekat_uji_t066_${hex()}`;
  const CUTOFF = new Date("2030-01-01T00:00:00Z");
  const SETELAH = new Date(CUTOFF.getTime() + 60_000);
  const q = (s: string, p: unknown[] = []) => fx.q(s, p);
  const siap = () =>
    jalankanPesananIndividuSiap({
      repo: buatRepoPesananIndividuSiap(db),
      sekarang: () => SETELAH,
    });
  const kirimPicking = (sumberStok: NamaSumberInventory = "local") =>
    kirimOutboxPicking({
      inventory: lokal,
      repo: buatRepoOutboxPicking(db, { sumberStok }),
      sekarang: () => SETELAH,
      acak: () => 0,
    });
  const tersedia = async (sku: string) =>
    fx.angka(`SELECT tersedia::int AS v FROM stok_lokasi WHERE sku_id = $1 AND gudang_id = $2`, [
      sku,
      fx.id["gudang"],
    ]);
  const aturStok = (sku: string, n: number) =>
    q(`UPDATE stok_lokasi SET tersedia = $3 WHERE sku_id = $1 AND gudang_id = $2`, [
      sku,
      fx.id["gudang"],
      n,
    ]);
  const audit = (jenis: string, refId: string) =>
    fx.angka(`SELECT count(*)::int AS v FROM log_audit WHERE jenis = $1 AND ref_id = $2`, [
      jenis,
      refId,
    ]);

  /** Cek stok checkout NYATA (`kunciDanCekStokBaris`, kunci stok_lokasi) untuk `n` satuan dasar; selalu rollback. */
  async function bolehBeli(
    sku: string,
    sj: string,
    n: number,
    sumberStok: NamaSumberInventory = "local",
  ): Promise<boolean> {
    const baris = [{ skuId: sku, satuanJualId: sj, qty: n, isiSatuanDasar: 1 }];
    try {
      await db.transaction(async (tx) => {
        await kunciDanCekStokBaris(
          tx,
          fx.id["gudang"] ?? "",
          baris as unknown as BarisBarangRencana[],
          { sumberStok, maksUmurDataMenit: 60 },
          // Jam nyata: data_pada stok = now() (cek umur data hanya di mode Gudang).
          new Date(),
        );
        throw new Batalkan();
      });
    } catch (e) {
      if (e instanceof Batalkan) return true;
      if ((e as { kode?: unknown }).kode === "STOK_KURANG") return false;
      throw e;
    }
    return true;
  }
  async function harapBebas(
    sku: string,
    sj: string,
    n: number,
    sumberStok: NamaSumberInventory = "local",
  ) {
    if (n > 0) expect(await bolehBeli(sku, sj, n, sumberStok)).toBe(true);
    expect(await bolehBeli(sku, sj, n + 1, sumberStok)).toBe(false);
  }

  async function barangBaru(stok: number): Promise<{ sku: string; sj: string }> {
    const sku = String(
      (
        await q(
          `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
          [fx.id["produk"], `T066-${hex()}`],
        )
      )[0]?.["id"],
    );
    const sj = String(
      (
        await q(
          `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_1', 1, 500) RETURNING id`,
          [sku],
        )
      )[0]?.["id"],
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, $3, now(), now())`,
      [sku, fx.id["gudang"], stok],
    );
    return { sku, sj };
  }

  /** Pesanan individu Xendit LUNAS drop point (seperti hasil T-051, tanpa HTTP) + reservasi AKTIF `qty` pcs. */
  async function pesananIndividu(slotId: string, b: { sku: string; sj: string }, qty: number) {
    const harga = 10_000;
    const ongkir = 5_000;
    const subtotal = harga * qty;
    const akunId = await fx.buatAkun();
    const terbit = new Date(CUTOFF.getTime() - 3_600_000);
    const invoiceId = String(
      (
        await q(
          `INSERT INTO invoice (nomor, grup_id, jenis_pesanan, metode_bayar, pembayar_akun_id, diterbitkan_pada,
           ttl_menit, kedaluwarsa_pada, subtotal_barang_rp, ongkir_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
         VALUES ($1, NULL, 'INDIVIDU', 'XENDIT', $2, $3, 60, $4, $5, $6, $7, 0, $7) RETURNING id`,
          [
            `NKT-UJI-${hex(5).toUpperCase()}`,
            akunId,
            terbit,
            new Date(terbit.getTime() + 3_600_000),
            subtotal,
            ongkir,
            subtotal + ongkir,
          ],
        )
      )[0]?.["id"],
    );
    await q(
      `INSERT INTO pesanan_individu (invoice_id, akun_id, kunci_idempotensi, zona_id, gudang_id, slot_kirim_id,
       cara_kirim, alamat_id, drop_point_id, alamat_snapshot)
     VALUES ($1, $2, $3, $4, $5, $6, 'DROP_POINT', NULL, $7, NULL)`,
      [
        invoiceId,
        akunId,
        `kunci-uji-${hex()}`,
        fx.id["zona"],
        fx.id["gudang"],
        slotId,
        fx.id["dp"],
      ],
    );
    const baris = String(
      (
        await q(
          `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
           level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
         VALUES ($1, NULL, 'BARANG', $2, 'Barang uji', $3, 'SATUAN', $4, $5, 'v-uji', true, 1, 1, $6) RETURNING id`,
          [invoiceId, b.sj, qty, harga, harga - 1, subtotal],
        )
      )[0]?.["id"],
    );
    await q(
      `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, nama_snapshot, nilai_rp)
     VALUES ($1, NULL, 'ONGKIR', 'Ongkir', $2)`,
      [invoiceId, ongkir],
    );
    await q(
      `INSERT INTO reservasi_stok (baris_invoice_id, sku_id, gudang_id, qty_satuan_dasar) VALUES ($1, $2, $3, $4)`,
      [baris, b.sku, fx.id["gudang"], qty],
    );
    await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [
      invoiceId,
      new Date(terbit.getTime() + 60_000),
    ]);
    return invoiceId;
  }

  const statusReservasi = async (invoiceId: string) =>
    (
      await q(
        `SELECT r.status FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
          WHERE b.invoice_id = $1`,
        [invoiceId],
      )
    ).map((r) => r["status"]);

  beforeAll(async () => {
    await sqlAdmin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex(3) });
    lokal = new LocalInventory({
      repo: buatRepoInventoriLokal(db),
      idempotensi: buatPenyimpanIdempotensiPg(db),
    });
    await q(`UPDATE armada SET kapasitas_gram = 100000, aktif = true WHERE kode = 'PICKUP'`);
  }, 60_000);

  afterAll(async () => {
    await tutupDb(db);
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  it("individu: stok 100, pesan 6 → bebas 94 → picking → tersedia 94 & bebas 94; replay tanpa pengurangan ganda", async () => {
    const slot = await fx.buatSlot();
    const b = await barangBaru(100);
    const inv = await pesananIndividu(slot, b, 6);
    await harapBebas(b.sku, b.sj, 94);
    expect(await tersedia(b.sku)).toBe(100);

    expect((await siap()).xendit.diantrekan).toBe(1);
    expect((await kirimPicking()).terkirim).toBe(1);
    expect(await statusReservasi(inv)).toEqual(["TERPAKAI"]);
    expect(await tersedia(b.sku)).toBe(94);
    await harapBebas(b.sku, b.sj, 94);
    expect(await audit("STOK_LOKAL_KELUAR_PICKING", inv)).toBe(1);

    // Replay 1: putaran ulang tanpa entri jatuh tempo.
    expect((await kirimPicking()).terkirim).toBe(0);
    // Replay 2: entri dikirim ulang (lease habis / operator) → LocalInventory DUPLIKAT → tanpa transisi.
    await q(
      `UPDATE outbox SET status = 'MENUNGGU', terkirim_pada = NULL, kirim_setelah = $2
        WHERE invoice_id = $1 AND jenis = 'PICKING'`,
      [inv, CUTOFF],
    );
    expect((await kirimPicking()).terkirim).toBe(1);
    // Replay 3: fungsi transisi dipanggil langsung lagi.
    await db.transaction(async (tx) => {
      const i = await kunciInvoicePicking(tx, inv, { stokLokal: true });
      await terapkanPickingIndividuDiterima(tx, inv, i, SETELAH, { stokLokal: true });
    });
    expect(await tersedia(b.sku)).toBe(94);
    await harapBebas(b.sku, b.sj, 94);
    expect(await audit("STOK_LOKAL_KELUAR_PICKING", inv)).toBe(1);
  });

  it("grup: HARGA_TERKUNCI → bebas 94 → picking → tersedia 94 & bebas 94; replay (status basi) tanpa pengurangan", async () => {
    const slot = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slot, [{ qty: 2 }, { qty: 4 }]);
    const sj = String(
      (await q(`SELECT id FROM satuan_jual WHERE sku_id = $1`, [g.sku]))[0]?.["id"],
    );
    await aturStok(g.sku, 100);
    // Sesudah cut-off reservasi grup TERPAKAI tetapi unit belum dipicking → tetap mengurangi stok bebas.
    await harapBebas(g.sku, sj, 94);

    expect((await kirimPicking()).terkirim).toBeGreaterThanOrEqual(1);
    expect((await fx.statusGrup(g.grupId)).status).toBe("DIPROSES");
    expect(await tersedia(g.sku)).toBe(94);
    await harapBebas(g.sku, sj, 94);

    await db.transaction(async (tx) => {
      await kunciGrupPicking(tx, g.grupId);
      // Status yang diteruskan basi (HARGA_TERKUNCI): transisi bersyarat gagal → tidak ada pengurangan.
      await terapkanPickingDiterima(tx, g.grupId, "HARGA_TERKUNCI", SETELAH, { stokLokal: true });
    });
    await db.transaction(async (tx) => {
      const s = await kunciGrupPicking(tx, g.grupId);
      await terapkanPickingDiterima(tx, g.grupId, s, SETELAH, { stokLokal: true });
    });
    expect(await tersedia(g.sku)).toBe(94);
    expect(await audit("STOK_LOKAL_KELUAR_PICKING", g.grupId)).toBe(1);
    // Kiriman ulang untuk grup DIPROSES = normal → tanpa sinyal hitung ulang.
    expect(await audit("HITUNG_ULANG_STOK", g.grupId)).toBe(0);
  });

  it("TC-MG-036 (T-079): mode lokal — picking grup gudang A mengurangi stok A saja; stok SKU yang sama di gudang B tetap", async () => {
    const slot = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slot, [{ qty: 2 }, { qty: 4 }]);
    const gB = String(
      (
        await q(
          `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Gudang B', 'CABANG') RETURNING id`,
          [`g-mg036-${String(Date.now())}`],
        )
      )[0]?.["id"],
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 100, now(), now())`,
      [g.sku, gB],
    );
    await aturStok(g.sku, 100);
    expect((await kirimPicking()).terkirim).toBeGreaterThanOrEqual(1);
    expect((await fx.statusGrup(g.grupId)).status).toBe("DIPROSES");
    expect(await tersedia(g.sku)).toBe(94);
    expect(
      await fx.angka(
        `SELECT tersedia::int AS v FROM stok_lokasi WHERE sku_id = $1 AND gudang_id = $2`,
        [g.sku, gB],
      ),
    ).toBe(100);
  });

  it("picking diterima untuk grup/pesanan yang sudah batal → stok tetap + sinyal HITUNG_ULANG_STOK", async () => {
    const slot = await fx.buatSlot();
    const g = await grupTerkunciUji(fx, slot, [{ qty: 3 }]);
    await aturStok(g.sku, 100);
    await db.transaction(async (tx) => {
      await kunciGrupPicking(tx, g.grupId);
      await terapkanPickingDiterima(tx, g.grupId, "BATAL", SETELAH, { stokLokal: true });
    });
    expect(await tersedia(g.sku)).toBe(100);
    expect(await audit("HITUNG_ULANG_STOK", g.grupId)).toBe(1);

    const b = await barangBaru(100);
    const inv = await pesananIndividu(slot, b, 6);
    await db.transaction(async (tx) => {
      await kunciInvoicePicking(tx, inv, { stokLokal: true });
      await terapkanPickingIndividuDiterima(
        tx,
        inv,
        { metodeBayar: "XENDIT", status: "DIBATALKAN", dibatalkan: false },
        SETELAH,
        { stokLokal: true },
      );
    });
    expect(await tersedia(b.sku)).toBe(100);
    expect(await statusReservasi(inv)).toEqual(["AKTIF"]);
    expect(await audit("HITUNG_ULANG_STOK", inv)).toBe(1);
    // T-063 IND-08: slot batal (Xendit tetap LUNAS, dibatalkan_pada terisi) → juga sinyal hitung ulang.
    const inv2 = await pesananIndividu(slot, b, 2);
    await db.transaction(async (tx) => {
      await terapkanPickingIndividuDiterima(
        tx,
        inv2,
        { metodeBayar: "XENDIT", status: "LUNAS", dibatalkan: true },
        SETELAH,
        { stokLokal: true },
      );
    });
    expect(await tersedia(b.sku)).toBe(100);
    expect(await statusReservasi(inv2)).toEqual(["AKTIF"]);
    const [sig] = await q(
      `SELECT data FROM log_audit WHERE jenis = 'HITUNG_ULANG_STOK' AND ref_id = $1`,
      [inv2],
    );
    expect(sig?.["data"]).toMatchObject({ statusInvoice: "LUNAS", dibatalkanSlot: true });
    // Mode Gudang: tanpa sinyal (stok bukan milik NEKAT).
    await db.transaction(async (tx) => {
      await terapkanPickingDiterima(tx, g.grupId, "BATAL", SETELAH, { stokLokal: false });
    });
    expect(await audit("HITUNG_ULANG_STOK", g.grupId)).toBe(1);
  });

  it("paralel: 6 konsumen picking + cek checkout bersamaan → tiap pesanan dikurangi sekali, stok bebas tetap", async () => {
    const slot = await fx.buatSlot();
    const b = await barangBaru(100);
    const inv = [];
    for (let i = 0; i < 3; i++) inv.push(await pesananIndividu(slot, b, 6));
    await harapBebas(b.sku, b.sj, 82);
    // ≥ 3: pesanan lunas dari tes sebelumnya (SKU lain) bisa ikut diantrekan.
    expect((await siap()).xendit.diantrekan).toBeGreaterThanOrEqual(3);

    const hasil = await Promise.all([
      ...Array.from({ length: 6 }, () =>
        kirimOutboxPicking({
          inventory: lokal,
          repo: buatRepoOutboxPicking(db, { sumberStok: "local" }),
          sekarang: () => SETELAH,
          acak: () => 0,
          batas: 1,
        }).then((h) => ({ jenis: "picking" as const, n: h.terkirim })),
      ),
      ...Array.from({ length: 8 }, (_, i) =>
        bolehBeli(b.sku, b.sj, i % 2 === 0 ? 82 : 83).then((ok) => ({
          jenis: "cek" as const,
          butuh: i % 2 === 0 ? 82 : 83,
          ok,
        })),
      ),
    ]);
    for (const h of hasil) {
      if (h.jenis === "cek") expect(h.ok).toBe(h.butuh === 82);
    }
    // Sisa entri (konsumen batas 1 bisa kalah klaim) diselesaikan.
    await kirimPicking();
    for (const i of inv) {
      expect(await statusReservasi(i)).toEqual(["TERPAKAI"]);
      expect(await audit("STOK_LOKAL_KELUAR_PICKING", i)).toBe(1);
    }
    expect(await tersedia(b.sku)).toBe(82);
    await harapBebas(b.sku, b.sj, 82);
  });

  it("cut-off grup lain: picking commit di antara konfirmasi dan klaim → tidak alokasi berlebih", async () => {
    const slot = await fx.buatSlot();
    const a = await grupTerkunciUji(fx, slot, [{ qty: 2 }, { qty: 4 }]);
    await aturStok(a.sku, 100);
    const grupLain = "0000000b-0000-4000-8000-0000000000b1";
    const port = (sumberStok: NamaSumberInventory) =>
      buatPortStokCutoff({
        inventory: {
          // Konfirmasi NYATA (LocalInventory) dibaca, LALU picking grup A commit sebelum klaim dibaca.
          konfirmasiStok: async (r) => {
            const x = await lokal.konfirmasiStok(r);
            await kirimPicking();
            return x;
          },
        },
        repo: buatRepoCutoff(db),
        maksUmurDataMenit: 15,
        sumberStok,
      });
    const sekarang = new Date();
    const hasil = await port("local")({
      grupId: grupLain,
      gudangId: fx.id["gudang"] ?? "",
      kebutuhan: [{ skuId: a.sku, qtySatuanDasar: 100 }],
      cutOffPada: new Date(sekarang.getTime() - 60_000),
      sekarang,
    });
    expect((await fx.statusGrup(a.grupId)).status).toBe("DIPROSES");
    expect(await tersedia(a.sku)).toBe(94);
    // Konfirmasi melihat 100 (sebelum picking), snapshot: tersedia 94, klaim A sudah hilang → 94, bukan 100.
    expect(hasil instanceof Map ? hasil.get(a.sku) : hasil).toBe(94);
  });

  it("jepit: tersedia (4) < unit dipicking (6) → tersedia 0 + log_audit STOK_NEGATIF", async () => {
    const slot = await fx.buatSlot();
    const b = await barangBaru(100);
    const inv = await pesananIndividu(slot, b, 6);
    // Admin menghitung ulang lebih rendah setelah pesanan terbit (barang rusak/hilang).
    await aturStok(b.sku, 4);
    await siap();
    await kirimPicking();
    expect(await tersedia(b.sku)).toBe(0);
    await harapBebas(b.sku, b.sj, 0);
    const [a] = await q(
      `SELECT data FROM log_audit WHERE jenis = 'STOK_NEGATIF' AND ref_jenis = 'invoice' AND ref_id = $1`,
      [inv],
    );
    expect(a?.["data"]).toMatchObject({
      skuId: b.sku,
      tersediaSebelum: "4",
      keluar: "6",
      kurang: "2",
      tindakan: "HITUNG_ULANG_STOK",
    });
  });

  it("mode Gudang: picking diterima tidak menyentuh stok_lokasi (snapshot milik Gudang)", async () => {
    const slot = await fx.buatSlot();
    const b = await barangBaru(100);
    const inv = await pesananIndividu(slot, b, 6);
    await siap();
    await kirimPicking("gudang");
    expect(await statusReservasi(inv)).toEqual(["TERPAKAI"]);
    expect(await tersedia(b.sku)).toBe(100);
    expect(await audit("STOK_LOKAL_KELUAR_PICKING", inv)).toBe(0);
    await harapBebas(b.sku, b.sj, 100, "gudang");
  });
});
