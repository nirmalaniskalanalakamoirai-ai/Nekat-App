// Tes integrasi T-052c terhadap PostgreSQL NYATA: pesanan individu (COD terbit / Xendit lunas) → outbox picking
// `picking:{invoice}:v1` → LocalInventory nyata → paket DIKEMAS (slot & tujuan pesanan) → daftar antar J-08
// bersama paket grup → unduh (COD "bayar tunai Rp X", kontak dari salinan alamat pesanan) → status kirim.
// Konsumen ganda / paralel → satu picking & satu paket per invoice. Jalan bila DATABASE_URL_TEST diisi.
// SEMUA DATA FIKTIF (rupiah = data uji, bukan harga/keputusan).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { LocalInventory } from "@nekat/adapters";
import {
  buatDb,
  buatPencatatAlert,
  buatPenyimpanIdempotensiPg,
  buatRepoAdminPengiriman,
  buatRepoCutoff,
  buatRepoInventoriLokal,
  buatRepoKodeAmbil,
  buatRepoOutboxPicking,
  buatRepoPengirimanWorker,
  buatRepoPesananIndividuSiap,
  GalatRepoAdmin,
  jalankanMigrasi,
  kumpulkanAgregatLaporan,
  jalankanSeed,
  tutupDb,
  type Db,
  type KonteksLog,
  type PenyandiKodeAmbil,
  type RepoAdminPengiriman,
} from "@nekat/db";
import { kunciPickingIndividu, MAKS_GALAT_SIAP_INDIVIDU } from "@nekat/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "../../../../packages/db/src/repo/fixture-grup-admin.test-util.js";
import {
  ALAMAT_UJI,
  grupTerkunciUji,
} from "../../../../packages/db/src/repo/fixture-pengiriman.test-util.js";
import { kirimOutboxPicking } from "../inventori/picking.js";
import { jalankanAlertPicking, jalankanDaftarAntar, jalankanPesananIndividuSiap } from "./jobs.js";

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

function kodePg(e: unknown): string | null {
  let x: unknown = e;
  for (let i = 0; i < 5 && x instanceof Error; i++) {
    const k = (x as Error & { code?: unknown }).code;
    if (typeof k === "string") return k;
    x = x.cause;
  }
  return null;
}

interface PesananUji {
  readonly invoiceId: string;
  readonly akunId: string;
  readonly nomor: string;
  readonly sku: string;
}

describe.skipIf(!URL_ADMIN)(
  "T-052c pesanan individu → picking & daftar antar (PostgreSQL nyata)",
  () => {
    let db: Db;
    let fx: FixtureGrupAdmin;
    let admin: RepoAdminPengiriman;
    let lokal: LocalInventory;
    let adminId = "";
    const namaDb = `nekat_uji_t052c_${hex()}`;
    const CUTOFF = new Date("2030-01-01T00:00:00Z");
    /** Jam uji setelah cut-off semua slot fixture. */
    const SETELAH = new Date(CUTOFF.getTime() + 60_000);
    const q = (s: string, p: unknown[] = []) => fx.q(s, p);
    const repoSiap = () => buatRepoPesananIndividuSiap(db);
    const siap = (sekarang = SETELAH) =>
      jalankanPesananIndividuSiap({ repo: repoSiap(), sekarang: () => sekarang });
    const kirimPicking = (sekarang = SETELAH) =>
      kirimOutboxPicking({
        inventory: lokal,
        repo: buatRepoOutboxPicking(db, { sumberStok: "local" }),
        sekarang: () => sekarang,
        acak: () => 0,
      });
    const log = (alasan = "uji status kirim"): KonteksLog & { alasan: string } => ({
      adminId,
      izinKode: "pengiriman.ubah_status",
      ipHmac: null,
      alasan,
    });

    /** Pesanan individu seperti hasil T-051 (tanpa HTTP): invoice INDIVIDU + pesanan_individu + baris + reservasi. */
    async function pesananIndividu(o: {
      slotId: string;
      metode: "COD" | "XENDIT";
      caraKirim: "ANTAR_RUMAH" | "DROP_POINT";
      qty?: number;
      status?: "DITERBITKAN" | "LUNAS";
      terbit?: Date;
      lunasPada?: Date;
      /** T-080a: gudang pemenuhan pesanan (bawaan = gudang zona fixture). */
      gudangId?: string;
    }): Promise<PesananUji> {
      const gudang = o.gudangId ?? fx.id["gudang"];
      const qty = o.qty ?? 2;
      const harga = 10_000;
      const ongkir = 5_000;
      const subtotal = harga * qty;
      const total = subtotal + ongkir;
      const akunId = await fx.buatAkun();
      const sku = String(
        (
          await q(
            `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
            [fx.id["produk"], `IND-${hex()}`],
          )
        )[0]?.["id"],
      );
      // Satuan isi 3 pcs, berat 750 g (data uji).
      const sj = String(
        (
          await q(
            `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_3', 3, 750) RETURNING id`,
            [sku],
          )
        )[0]?.["id"],
      );
      await q(
        `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 1000000, now(), now())`,
        [sku, gudang],
      );
      const terbit = o.terbit ?? new Date(CUTOFF.getTime() - 3_600_000);
      const cod = o.metode === "COD";
      const nomor = `NKT-UJI-${hex(5).toUpperCase()}`;
      const invoiceId = String(
        (
          await q(
            `INSERT INTO invoice (nomor, grup_id, jenis_pesanan, metode_bayar, pembayar_akun_id, diterbitkan_pada,
             ttl_menit, kedaluwarsa_pada, subtotal_barang_rp, ongkir_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
           VALUES ($1, NULL, 'INDIVIDU', $2, $3, $4, $5, $6, $7, $8, $9, 0, $9) RETURNING id`,
            [
              nomor,
              o.metode,
              akunId,
              terbit,
              cod ? null : 60,
              cod ? null : new Date(terbit.getTime() + 3_600_000),
              subtotal,
              ongkir,
              total,
            ],
          )
        )[0]?.["id"],
      );
      let alamatId: string | null = null;
      if (o.caraKirim === "ANTAR_RUMAH") {
        alamatId = String(
          (
            await q(
              `INSERT INTO alamat (akun_id, zona_id, alamat_teks) VALUES ($1, $2, $3) RETURNING id`,
              [akunId, fx.id["zona"], ALAMAT_UJI.alamatTeks],
            )
          )[0]?.["id"],
        );
      }
      await q(
        `INSERT INTO pesanan_individu (invoice_id, akun_id, kunci_idempotensi, zona_id, gudang_id, slot_kirim_id,
         cara_kirim, alamat_id, drop_point_id, alamat_snapshot)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          invoiceId,
          akunId,
          `kunci-uji-${hex()}`,
          fx.id["zona"],
          gudang,
          o.slotId,
          o.caraKirim,
          alamatId,
          o.caraKirim === "DROP_POINT" ? fx.id["dp"] : null,
          o.caraKirim === "ANTAR_RUMAH" ? JSON.stringify(ALAMAT_UJI) : null,
        ],
      );
      const baris = String(
        (
          await q(
            `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
             level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
           VALUES ($1, NULL, 'BARANG', $2, 'Barang uji', $3, 'SATUAN', $4, $5, 'v-uji', true, 1, 1, $6) RETURNING id`,
            [invoiceId, sj, qty, harga, harga - 1, subtotal],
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
        [baris, sku, gudang, qty * 3],
      );
      if (cod) {
        await q(
          `INSERT INTO outbox (jenis, kunci_idempotensi, payload, kirim_setelah) VALUES ('COD_DITERBITKAN', $1, $2, $3)`,
          [
            `cod-terbit:${invoiceId}`,
            JSON.stringify({
              versi: 1,
              invoiceId,
              akunId,
              slotId: o.slotId,
              caraKirim: o.caraKirim,
            }),
            terbit,
          ],
        );
      } else if ((o.status ?? "LUNAS") === "LUNAS") {
        await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [
          invoiceId,
          o.lunasPada ?? new Date(terbit.getTime() + 60_000),
        ]);
      }
      return { invoiceId, akunId, nomor, sku };
    }

    const pickingInvoice = (invoiceId: string) =>
      q(
        `SELECT id, status, grup_id, invoice_id, payload, kirim_setelah FROM outbox
        WHERE jenis = 'PICKING' AND invoice_id = $1`,
        [invoiceId],
      );
    const paketInvoice = (invoiceId: string) =>
      q(
        `SELECT id, status, cara_kirim, drop_point_id, slot_kirim_id, nomor, berat_gram::int AS berat, jumlah_unit,
              grup_id, peserta_id, (extract(epoch from diubah_pada) * 1000000)::bigint::text AS versi
         FROM paket WHERE invoice_id = $1`,
        [invoiceId],
      );

    beforeAll(async () => {
      await sqlAdmin(`CREATE DATABASE ${namaDb}`);
      const u = new URL(URL_ADMIN ?? "");
      u.pathname = `/${namaDb}`;
      db = buatDb(u.toString());
      await jalankanMigrasi(db);
      await jalankanSeed(db);
      admin = buatRepoAdminPengiriman(db);
      fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex(3) });
      lokal = new LocalInventory({
        repo: buatRepoInventoriLokal(db),
        idempotensi: buatPenyimpanIdempotensiPg(db),
      });
      // Armada fiktif (kapasitas uji, bukan angka bisnis).
      await q(`UPDATE armada SET kapasitas_gram = 100000, aktif = true WHERE kode = 'PICKUP'`);
      adminId = String(
        (
          await q(
            `INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Uji', '+6281299990052') RETURNING id`,
          )
        )[0]?.["id"],
      );
    }, 60_000);

    afterAll(async () => {
      await tutupDb(db);
      await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    });

    it("TC-MG-067 (T-080a): pesanan individu COD & Xendit di gudang ≠ gudang zona → picking lokasi = gudang pesanan; paket.gudang_id = gudang pesanan", async () => {
      const gB = String(
        (
          await q(
            `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Cabang B', 'CABANG') RETURNING id`,
            [`g-b-${hex(2)}`],
          )
        )[0]?.["id"],
      );
      const [z] = await q(`SELECT gudang_id FROM zona WHERE id = $1`, [fx.id["zona"]]);
      expect(z?.["gudang_id"]).not.toBe(gB);
      const slot = await fx.buatSlot();
      const cod = await pesananIndividu({
        slotId: slot,
        metode: "COD",
        caraKirim: "ANTAR_RUMAH",
        gudangId: gB,
      });
      const xen = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
        qty: 1,
        gudangId: gB,
      });
      await siap();
      for (const p of [cod, xen]) {
        const o = await pickingInvoice(p.invoiceId);
        expect((o[0]?.["payload"] as Record<string, unknown>)["lokasiId"]).toBe(gB);
      }
      await kirimPicking();
      for (const p of [cod, xen]) {
        expect(await q(`SELECT gudang_id FROM paket WHERE invoice_id = $1`, [p.invoiceId])).toEqual(
          [{ gudang_id: gB }],
        );
      }
    });

    it("COD terbit & Xendit lunas → satu picking per invoice (konsumen paralel), Xendit belum bayar menunggu", async () => {
      const slot = await fx.buatSlot();
      const cod = await pesananIndividu({ slotId: slot, metode: "COD", caraKirim: "ANTAR_RUMAH" });
      const xen = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
        qty: 1,
      });
      const belum = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
        status: "DITERBITKAN",
      });
      // Sebelum cut-off: picking ditulis tetapi baru jatuh tempo saat cut-off slot (gelombang pasca cut-off).
      const sebelum = new Date(CUTOFF.getTime() - 600_000);
      const h = await Promise.all(Array.from({ length: 4 }, () => siap(sebelum)));
      expect(h.reduce((n, x) => n + x.cod.diantrekan, 0)).toBe(1);
      expect(h.reduce((n, x) => n + x.xendit.diantrekan, 0)).toBe(1);
      for (const p of [cod, xen]) {
        const o = await pickingInvoice(p.invoiceId);
        expect(o).toHaveLength(1);
        expect(o[0]?.["grup_id"]).toBeNull();
        expect(new Date(String(o[0]?.["kirim_setelah"])).getTime()).toBe(CUTOFF.getTime());
        const payload = o[0]?.["payload"] as Record<string, unknown>;
        expect(payload["kunciIdempotensi"]).toBe(kunciPickingIndividu(p.invoiceId));
        expect(payload["grupId"]).toBe(p.invoiceId);
        // TC-MG-067 (T-080a): lokasi = gudang pemenuhan pesanan (COD & Xendit), bukan gudang zona saat ini.
        const [pi] = await q(`SELECT gudang_id FROM pesanan_individu WHERE invoice_id = $1`, [
          p.invoiceId,
        ]);
        expect(payload["lokasiId"]).toBe(pi?.["gudang_id"]);
        // Tanpa PII: tidak ada alamat/nama/HP di payload.
        expect(JSON.stringify(payload)).not.toContain(ALAMAT_UJI.alamatTeks);
      }
      expect(
        (await pickingInvoice(cod.invoiceId))[0]?.["payload"] as { baris: { qty: number }[] },
      ).toMatchObject({ baris: [{ qty: 6, caraKirim: "ANTAR_RUMAH", dropPointId: null }] });
      expect(await pickingInvoice(belum.invoiceId)).toHaveLength(0);
      const ev = await q(`SELECT status FROM outbox WHERE kunci_idempotensi = $1`, [
        `cod-terbit:${cod.invoiceId}`,
      ]);
      expect(ev[0]?.["status"]).toBe("TERKIRIM");
      // Belum jatuh tempo sebelum cut-off: tidak ada yang dikirim ke InventorySource.
      expect((await kirimPicking(sebelum)).terkirim).toBe(0);

      // Setelah cut-off: LocalInventory menerima → paket DIKEMAS per invoice; reservasi TERPAKAI. Ulang = tanpa efek.
      await Promise.all([kirimPicking(), kirimPicking()]);
      await kirimPicking();
      const pc = await paketInvoice(cod.invoiceId);
      expect(pc).toHaveLength(1);
      expect(pc[0]).toMatchObject({
        status: "DIKEMAS",
        cara_kirim: "ANTAR_RUMAH",
        drop_point_id: null,
        slot_kirim_id: slot,
        nomor: 1,
        berat: 1500,
        jumlah_unit: 2,
        grup_id: null,
        peserta_id: null,
      });
      expect((await paketInvoice(xen.invoiceId))[0]).toMatchObject({
        cara_kirim: "DROP_POINT",
        drop_point_id: fx.id["dp"],
      });
      expect(
        await fx.angka(
          `SELECT count(*)::int AS v FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
          WHERE b.invoice_id = ANY($1::uuid[]) AND r.status = 'TERPAKAI'`,
          [[cod.invoiceId, xen.invoiceId]],
        ),
      ).toBe(2);
      // Pesanan Xendit belum bayar: reservasi tetap AKTIF, tanpa paket.
      expect(await paketInvoice(belum.invoiceId)).toHaveLength(0);
      // Uang tidak berubah: COD tetap DITERBITKAN (LUNAS hanya lewat konfirmasi tunai).
      expect(
        (await q(`SELECT status FROM invoice WHERE id = $1`, [cod.invoiceId]))[0]?.["status"],
      ).toBe("DITERBITKAN");

      // Xendit yang lunas belakangan (setelah cut-off) → picking segera.
      await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [
        belum.invoiceId,
        SETELAH,
      ]);
      const nanti = new Date(SETELAH.getTime() + 120_000);
      expect((await siap(nanti)).xendit.diantrekan).toBe(1);
      expect(
        new Date(String((await pickingInvoice(belum.invoiceId))[0]?.["kirim_setelah"])).getTime(),
      ).toBe(nanti.getTime());
    });

    it("daftar antar slot memuat paket grup + individu; COD bertanda bayar tunai; kontak dari salinan alamat", async () => {
      const slot = await fx.buatSlot();
      const g = await grupTerkunciUji(fx, slot, [{ qty: 1 }, { qty: 1 }]);
      const cod = await pesananIndividu({ slotId: slot, metode: "COD", caraKirim: "ANTAR_RUMAH" });
      const xen = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
        qty: 1,
      });
      await siap();
      await kirimPicking();
      await q(`UPDATE slot_kirim SET status = 'DITUTUP' WHERE id = $1`, [slot]);
      const alert = buatPencatatAlert(db);
      const repo = buatRepoPengirimanWorker(db);
      expect(
        (await jalankanDaftarAntar({ repo, alert, sekarang: () => SETELAH })).dibuat,
      ).toBeGreaterThan(0);
      // Idempoten: himpunan paket sama → tanpa versi baru.
      expect((await repo.bangunDaftarAntar(slot, fx.id["gudang"] ?? "", SETELAH)) === null).toBe(
        true,
      );

      const d = await admin.detailSlot(slot);
      expect(d?.paket.map((p) => p.jenis).sort()).toEqual(["GRUP", "GRUP", "INDIVIDU", "INDIVIDU"]);
      const pkCod = d?.paket.find((p) => p.invoiceId === cod.invoiceId);
      expect(pkCod).toMatchObject({ kode: cod.nomor, grupId: null, bayarTunaiRp: 25_000 });
      expect(d?.paket.find((p) => p.invoiceId === xen.invoiceId)?.bayarTunaiRp).toBeNull();
      expect(d?.picking.filter((p) => p.jenis === "INDIVIDU").map((p) => p.status)).toEqual([
        "TERKIRIM",
        "TERKIRIM",
      ]);
      expect(d?.picking.find((p) => p.grupId === g.grupId)?.jenis).toBe("GRUP");
      const kodePicking = d?.daftarPicking.flatMap((b) => b.rincian.map((r) => r.kode)) ?? [];
      expect(kodePicking).toEqual(expect.arrayContaining([cod.nomor, xen.nomor]));
      const stop = [
        ...(d?.daftarAntar?.unit.flatMap((u) => u.stop) ?? []),
        ...(d?.daftarAntar?.tanpaArmada ?? []),
      ];
      expect(stop).toHaveLength(4);
      expect(stop.find((s) => s.kode === cod.nomor)?.bayarTunaiRp).toBe(25_000);

      const logAdmin = { adminId, izinKode: "pengiriman.lihat", ipHmac: null, alasan: null };
      const tanpa = await admin.unduhDaftarAntar(
        slot,
        fx.id["gudang"] ?? null,
        { kontak: false, format: "csv" },
        logAdmin,
      );
      const bCod = tanpa.baris.find((b) => b.kodePaket === cod.nomor);
      expect(bCod).toMatchObject({ bayarTunaiRp: 25_000, penerima: null, hp: null, alamat: null });
      expect(JSON.stringify(tanpa)).not.toContain(ALAMAT_UJI.alamatTeks);
      const dengan = await admin.unduhDaftarAntar(
        slot,
        fx.id["gudang"] ?? null,
        { kontak: true, format: "csv" },
        logAdmin,
      );
      expect(dengan.baris.find((b) => b.kodePaket === cod.nomor)).toMatchObject({
        bayarTunaiRp: 25_000,
        penerima: "Budi",
        alamat: ALAMAT_UJI.alamatTeks,
        patokan: ALAMAT_UJI.patokan,
      });
      expect(dengan.baris.find((b) => b.kodePaket === cod.nomor)?.hp).toMatch(/^\+62/);
      // Drop point individu: nama samaran, tanpa HP/alamat, tanpa tagihan tunai.
      expect(dengan.baris.find((b) => b.kodePaket === xen.nomor)).toMatchObject({
        hp: null,
        alamat: null,
        bayarTunaiRp: null,
      });
    });

    it("status kirim paket individu: hanya maju, COD tanpa jalur antar gagal → drop point, IDOR, tanpa uang", async () => {
      const slot = await fx.buatSlot();
      const lain = await fx.buatSlot();
      const cod = await pesananIndividu({ slotId: slot, metode: "COD", caraKirim: "ANTAR_RUMAH" });
      const xen = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
      });
      await siap();
      await kirimPicking();
      const [pc] = await paketInvoice(cod.invoiceId);
      const idCod = String(pc?.["id"]);
      await expect(
        admin.ubahStatusPaket({
          slotId: lain,
          paketId: idCod,
          ke: "DIKIRIM",
          versiSebelum: String(pc?.["versi"]),
          log: log(),
        }),
      ).rejects.toMatchObject({ kode: "TIDAK_ADA" });
      expect(
        await admin.ubahStatusPaket({
          slotId: slot,
          paketId: idCod,
          ke: "DIKIRIM",
          versiSebelum: String(pc?.["versi"]),
          log: log(),
        }),
      ).toEqual({ status: "DIKIRIM", grupSelesai: false });
      const [pc2] = await paketInvoice(cod.invoiceId);
      await expect(
        admin.ubahStatusPaket({
          slotId: slot,
          paketId: idCod,
          ke: "SIAP_DIAMBIL",
          versiSebelum: String(pc2?.["versi"]),
          log: log(),
        }),
      ).rejects.toBeInstanceOf(GalatRepoAdmin);
      await expect(
        admin.ubahStatusPaket({
          slotId: slot,
          paketId: idCod,
          ke: "DIKEMAS",
          versiSebelum: String(pc2?.["versi"]),
          log: log(),
        }),
      ).rejects.toMatchObject({ kode: "DITOLAK" });
      await admin.ubahStatusPaket({
        slotId: slot,
        paketId: idCod,
        ke: "DITERIMA",
        versiSebelum: String(pc2?.["versi"]),
        log: log(),
      });
      expect((await paketInvoice(cod.invoiceId))[0]?.["status"]).toBe("DITERIMA");
      expect(
        (await q(`SELECT status FROM invoice WHERE id = $1`, [cod.invoiceId]))[0]?.["status"],
      ).toBe("DITERBITKAN");
      expect(
        await fx.angka(
          `SELECT count(*)::int AS v FROM log_admin WHERE entitas_jenis = 'paket' AND entitas_id = $1`,
          [idCod],
        ),
      ).toBe(2);
      // Tanpa WA untuk paket individu (WA pesanan individu belum dibangun).
      expect(
        await fx.angka(
          `SELECT count(*)::int AS v FROM outbox WHERE jenis = 'WA' AND payload->'ref'->>'id' = $1`,
          [idCod],
        ),
      ).toBe(0);

      // Drop point Xendit: DIKEMAS → SIAP_DIAMBIL.
      const [px] = await paketInvoice(xen.invoiceId);
      expect(
        (
          await admin.ubahStatusPaket({
            slotId: slot,
            paketId: String(px?.["id"]),
            ke: "SIAP_DIAMBIL",
            versiSebelum: String(px?.["versi"]),
            log: log(),
          })
        ).status,
      ).toBe("SIAP_DIAMBIL");
    });

    it("kode ambil paket individu drop point (T-062): hanya pemilik, salah dihitung, cocok → DITERIMA sekali", async () => {
      // Penyandi uji (repo tidak bergantung pada algoritma; kripto produksi diuji di apps/api).
      const hmacUji = (paketId: string, kode: string) =>
        createHash("sha256")
          .update(`${paketId}|${kode.replace(/[\s-]/g, "").toUpperCase()}`)
          .digest();
      const penyandi: PenyandiKodeAmbil = {
        versiKunci: 1,
        buat: (paketId) => {
          const kode = "K7M9QR";
          return {
            kode,
            sandi: Buffer.concat([Buffer.alloc(28), Buffer.from(kode)]),
            hmac: hmacUji(paketId, kode),
          };
        },
        buka: (_p, sandi) => sandi.subarray(28).toString(),
        cocok: (paketId, kode, h) => timingSafeEqual(hmacUji(paketId, kode), h),
      };
      const repoKode = buatRepoKodeAmbil(db, penyandi);
      const adminKode = buatRepoAdminPengiriman(db, { kodeAmbil: penyandi });
      const slot = await fx.buatSlot();
      const xen = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
      });
      const lain = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
      });
      await siap();
      await kirimPicking();
      const ref = { jenis: "INDIVIDU", invoiceId: xen.invoiceId } as const;
      // DIKEMAS: status tampil, kode belum ada (dan tidak dibuat).
      expect(await repoKode.untukPembeli(xen.akunId, ref)).toMatchObject({
        statusPaket: "DIKEMAS",
        kode: null,
      });
      const [px] = await paketInvoice(xen.invoiceId);
      const idPaket = String(px?.["id"]);
      await admin.ubahStatusPaket({
        slotId: slot,
        paketId: idPaket,
        ke: "SIAP_DIAMBIL",
        versiSebelum: String(px?.["versi"]),
        log: log(),
      });
      // IDOR: akun lain (pemilik pesanan lain) → null, tidak membuat kode.
      expect(await repoKode.untukPembeli(lain.akunId, ref)).toBeNull();
      expect(
        await fx.angka(`SELECT count(*)::int AS v FROM kode_ambil_paket WHERE paket_id = $1`, [
          idPaket,
        ]),
      ).toBe(0);
      const k = await repoKode.untukPembeli(xen.akunId, ref);
      expect(k).toMatchObject({
        statusPaket: "SIAP_DIAMBIL",
        kode: "K7M9QR",
        terkunciSampai: null,
      });
      expect(k?.namaDropPoint).toBeTruthy();
      const [pv] = await paketInvoice(xen.invoiceId);
      const serah = (kode: string) =>
        adminKode.serahDenganKode({
          slotId: slot,
          paketId: idPaket,
          kode,
          versiSebelum: String(pv?.["versi"]),
          log: { ...log("serah kode"), izinKode: "pengiriman.serah_kode" },
        });
      expect(await serah("222222")).toEqual({ hasil: "SALAH", sisaPercobaan: 4 });
      expect(await serah("K7M9QR")).toEqual({
        hasil: "DITERIMA",
        status: "DITERIMA",
        grupSelesai: false,
      });
      expect((await paketInvoice(xen.invoiceId))[0]?.["status"]).toBe("DITERIMA");
      // Pakai ulang ditolak; pembeli tidak lagi melihat kode.
      await expect(serah("K7M9QR")).rejects.toMatchObject({ kode: "DITOLAK" });
      expect(await repoKode.untukPembeli(xen.akunId, ref)).toMatchObject({
        statusPaket: "DITERIMA",
        kode: null,
      });
      const [l] = await q(
        `SELECT sesudah->>'buktiSerah' AS bukti FROM log_admin
          WHERE entitas_jenis = 'paket' AND entitas_id = $1 AND sesudah->>'status' = 'DITERIMA'`,
        [idPaket],
      );
      expect(l?.["bukti"]).toBe("KODE_AMBIL");
      expect(
        JSON.stringify(await q(`SELECT sesudah FROM log_admin WHERE entitas_id = $1`, [idPaket])),
      ).not.toContain("K7M9QR");
    });

    it("pesanan batal: event COD batal dilewati, picking MENUNGGU dihentikan, tanpa paket", async () => {
      const slot = await fx.buatSlot();
      const batalDulu = await pesananIndividu({
        slotId: slot,
        metode: "COD",
        caraKirim: "ANTAR_RUMAH",
      });
      await q(`UPDATE invoice SET status = 'DIBATALKAN' WHERE id = $1`, [batalDulu.invoiceId]);
      const batalNanti = await pesananIndividu({
        slotId: slot,
        metode: "COD",
        caraKirim: "ANTAR_RUMAH",
      });
      const sebelum = new Date(CUTOFF.getTime() - 600_000);
      const h = await siap(sebelum);
      expect(h.cod).toMatchObject({ diantrekan: 1, dilewati: 1 });
      expect(await pickingInvoice(batalDulu.invoiceId)).toHaveLength(0);
      expect(
        (
          await q(`SELECT status FROM outbox WHERE kunci_idempotensi = $1`, [
            `cod-terbit:${batalDulu.invoiceId}`,
          ])
        )[0]?.["status"],
      ).toBe("KEDALUWARSA");
      // Dibatalkan setelah picking ditulis, sebelum dikirim: picking → KEDALUWARSA, tidak pernah ke Gudang.
      await q(`UPDATE invoice SET status = 'DIBATALKAN' WHERE id = $1`, [batalNanti.invoiceId]);
      expect((await siap()).pickingDihentikan).toBe(1);
      expect((await pickingInvoice(batalNanti.invoiceId))[0]?.["status"]).toBe("KEDALUWARSA");
      await kirimPicking();
      expect(await paketInvoice(batalNanti.invoiceId)).toHaveLength(0);
      // Alert picking tidak menyebut pesanan batal.
      const repo = buatRepoPengirimanWorker(db);
      const calon = await repo.pickingBelumTerkirim(500);
      expect(calon.some((c) => c.invoiceId === batalNanti.invoiceId)).toBe(false);
    });

    it("picking individu GAGAL → alert per invoice; payload event rusak → GAGAL + tinjauan", async () => {
      const slot = await fx.buatSlot();
      const xen = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
      });
      await siap();
      await q(
        `UPDATE outbox SET status = 'GAGAL', galat_terakhir = 'DITOLAK' WHERE invoice_id = $1`,
        [xen.invoiceId],
      );
      const tercatat: { refJenis: string; ref: string }[] = [];
      await jalankanAlertPicking({
        repo: buatRepoPengirimanWorker(db),
        alert: (a) => {
          tercatat.push({ refJenis: a.refJenis, ref: a.ref });
          return Promise.resolve(true);
        },
        sekarang: () => SETELAH,
      });
      expect(tercatat).toContainEqual({ refJenis: "invoice", ref: xen.invoiceId });

      const id = String(
        (
          await q(
            `INSERT INTO outbox (jenis, kunci_idempotensi, payload, kirim_setelah)
           VALUES ('COD_DITERBITKAN', $1, '{"versi":1,"invoiceId":"bukan-uuid"}', $2) RETURNING id`,
            [`cod-terbit:rusak-${hex()}`, CUTOFF],
          )
        )[0]?.["id"],
      );
      expect((await siap()).cod.gagal).toBeGreaterThanOrEqual(1);
      expect((await q(`SELECT status FROM outbox WHERE id = $1`, [id]))[0]?.["status"]).toBe(
        "GAGAL",
      );
      expect(
        await fx.angka(
          `SELECT count(*)::int AS v FROM antrean_tinjauan WHERE jenis = 'PICKING_GAGAL' AND entitas_id = $1`,
          [id],
        ),
      ).toBe(1);
    });

    it("DB: sumber paket tepat satu, paket individu wajib sama slot/tujuan, invoice_id tetap", async () => {
      const slot = await fx.buatSlot();
      const lain = await fx.buatSlot();
      const xen = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
      });
      const salahSlot = q(
        `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim, drop_point_id) VALUES ($1, $2, 1, 'DROP_POINT', $3)`,
        [xen.invoiceId, lain, fx.id["dp"]],
      );
      await expect(salahSlot).rejects.toSatisfy((e: unknown) => kodePg(e) === "23514");
      const nomor2 = q(
        `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim, drop_point_id) VALUES ($1, $2, 2, 'DROP_POINT', $3)`,
        [xen.invoiceId, slot, fx.id["dp"]],
      );
      await expect(nomor2).rejects.toSatisfy((e: unknown) => kodePg(e) === "23514");
      await siap();
      await kirimPicking();
      const [p] = await paketInvoice(xen.invoiceId);
      const ganti = q(`UPDATE paket SET invoice_id = NULL WHERE id = $1`, [p?.["id"]]);
      await expect(ganti).rejects.toSatisfy((e: unknown) => kodePg(e) === "23514");
      const ganda = q(
        `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim, drop_point_id) VALUES ($1, $2, 1, 'DROP_POINT', $3)`,
        [xen.invoiceId, slot, fx.id["dp"]],
      );
      await expect(ganda).rejects.toSatisfy((e: unknown) => kodePg(e) === "23505");
    });

    it("laporan harian (T-041): pesanan individu lunas, COD terbit, selesai, COD lewat slot", async () => {
      const D = "2030-02-10";
      const jam = (iso: string) => new Date(iso);
      const slot = await fx.buatSlot();
      const xen = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
        terbit: jam("2030-02-10T03:00:00Z"),
        lunasPada: jam("2030-02-10T03:01:00Z"),
      });
      await pesananIndividu({
        slotId: slot,
        metode: "COD",
        caraKirim: "ANTAR_RUMAH",
        terbit: jam("2030-02-10T04:00:00Z"),
      });
      await siap();
      await kirimPicking();
      const [p] = await paketInvoice(xen.invoiceId);
      await admin.ubahStatusPaket({
        slotId: slot,
        paketId: String(p?.["id"]),
        ke: "SIAP_DIAMBIL",
        versiSebelum: String(p?.["versi"]),
        log: log(),
        sekarang: jam("2030-02-10T05:00:00Z"),
      });
      const [p2] = await paketInvoice(xen.invoiceId);
      await admin.ubahStatusPaket({
        slotId: slot,
        paketId: String(p2?.["id"]),
        ke: "DITERIMA",
        versiSebelum: String(p2?.["versi"]),
        log: log(),
        sekarang: jam("2030-02-10T06:00:00Z"),
        // T-062: serah drop point tanpa kode ambil = TOTP ulang.
        totpLolos: true,
      });
      const a = await kumpulkanAgregatLaporan(db, D, 0);
      expect(a.individu).toMatchObject({ lunas: 1, codTerbit: 1, selesai: 1 });
      // Slot fixture (Januari 2030) sudah lewat pada akhir D; COD masih DITERBITKAN (belum dikonfirmasi tunai).
      expect(a.individu?.codLewatSlot).toBeGreaterThanOrEqual(1);
      // Definisi grup tidak berubah: pesanan individu tidak masuk pesananLunas (invoice_peserta).
      expect(a.pesananLunas).toBe(0);
      expect(a.tagihanLunas).toBe(1);
    });

    it("cut-off grup (CO-06) menghitung reservasi pesanan individu yang belum dipicking", async () => {
      const slot = await fx.buatSlot();
      const xen = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
      });
      const repoCutoff = buatRepoCutoff(db);
      const grupLain = "0190f1a2-0000-7000-8000-0000000000ff";
      const klaim = async () =>
        (await repoCutoff.klaimStokGrupLain(grupLain, fx.id["gudang"] ?? "", [xen.sku])).get(
          xen.sku,
        ) ?? 0;
      expect(await klaim()).toBe(6);
      await siap();
      await kirimPicking();
      // Picking diterima → reservasi TERPAKAI → tidak lagi diklaim (sama dengan grup DIPROSES).
      expect(await klaim()).toBe(0);
    });

    it("trigger: paket individu hanya untuk pesanan yang masih siap (Xendit belum bayar / batal ditolak)", async () => {
      const slot = await fx.buatSlot();
      const belum = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
        status: "DITERBITKAN",
      });
      const batal = await pesananIndividu({
        slotId: slot,
        metode: "COD",
        caraKirim: "ANTAR_RUMAH",
      });
      await q(`UPDATE invoice SET status = 'DIBATALKAN' WHERE id = $1`, [batal.invoiceId]);
      await expect(
        q(
          `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim, drop_point_id) VALUES ($1, $2, 1, 'DROP_POINT', $3)`,
          [belum.invoiceId, slot, fx.id["dp"]],
        ),
      ).rejects.toSatisfy((e: unknown) => kodePg(e) === "23514");
      await expect(
        q(
          `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim) VALUES ($1, $2, 1, 'ANTAR_RUMAH')`,
          [batal.invoiceId, slot],
        ),
      ).rejects.toSatisfy((e: unknown) => kodePg(e) === "23514");
    });

    it("klaim (CWE-367): picking pesanan yang batal tidak diklaim; yang menunggu retry ikut dihentikan", async () => {
      const slot = await fx.buatSlot();
      const a = await pesananIndividu({ slotId: slot, metode: "COD", caraKirim: "ANTAR_RUMAH" });
      const b = await pesananIndividu({ slotId: slot, metode: "COD", caraKirim: "ANTAR_RUMAH" });
      await siap();
      // b sedang menunggu retry (backoff): pernah dicoba, jatuh tempo lagi nanti.
      await q(
        `UPDATE outbox SET percobaan = 2, kirim_setelah = $2, galat_terakhir = 'DIBATASI'
        WHERE jenis = 'PICKING' AND invoice_id = $1`,
        [b.invoiceId, new Date(SETELAH.getTime() + 600_000)],
      );
      await q(`UPDATE invoice SET status = 'DIBATALKAN' WHERE id = ANY($1::uuid[])`, [
        [a.invoiceId, b.invoiceId],
      ]);
      // Tanpa job penghenti: klaim sudah menolak picking a (tidak dikirim ke Gudang).
      const h = await kirimPicking();
      expect(h.terkirim).toBe(0);
      expect((await pickingInvoice(a.invoiceId))[0]?.["status"]).toBe("MENUNGGU");
      expect((await siap()).pickingDihentikan).toBe(2);
      expect((await pickingInvoice(b.invoiceId))[0]?.["status"]).toBe("KEDALUWARSA");
      expect(await paketInvoice(a.invoiceId)).toHaveLength(0);
    });

    it("backfill: slot sudah berakhir → tinjauan + alert, tanpa picking; tidak disapu berulang", async () => {
      const slot = await fx.buatSlot();
      const xen = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
      });
      const cod = await pesananIndividu({ slotId: slot, metode: "COD", caraKirim: "ANTAR_RUMAH" });
      const akhir = (
        await q(
          `SELECT ((tanggal + selesai) AT TIME ZONE 'Asia/Jakarta') AS a FROM slot_kirim WHERE id = $1`,
          [slot],
        )
      )[0]?.["a"];
      const lewat = new Date(new Date(String(akhir)).getTime() + 60_000);
      const alert: string[] = [];
      const h = await jalankanPesananIndividuSiap({
        repo: repoSiap(),
        sekarang: () => lewat,
        alert: (x) => {
          alert.push(`${x.kode}:${x.ref}:${String(x.data?.["alasan"])}`);
          return Promise.resolve(true);
        },
      });
      expect(h.tinjauanBaru).toBe(2);
      expect(alert).toEqual(
        expect.arrayContaining([
          `PESANAN_INDIVIDU_PERLU_TINJAUAN:${xen.invoiceId}:SLOT_SUDAH_LEWAT`,
          `PESANAN_INDIVIDU_PERLU_TINJAUAN:${cod.invoiceId}:SLOT_SUDAH_LEWAT`,
        ]),
      );
      expect(await pickingInvoice(xen.invoiceId)).toHaveLength(0);
      expect(await pickingInvoice(cod.invoiceId)).toHaveLength(0);
      expect(
        (
          await q(`SELECT status FROM outbox WHERE kunci_idempotensi = $1`, [
            `cod-terbit:${cod.invoiceId}`,
          ])
        )[0]?.["status"],
      ).toBe("GAGAL");
      expect(
        await fx.angka(
          `SELECT count(*)::int AS v FROM antrean_tinjauan WHERE jenis = 'PICKING_GAGAL' AND entitas_jenis = 'invoice'
            AND entitas_id = ANY($1::uuid[])`,
          [[xen.invoiceId, cod.invoiceId]],
        ),
      ).toBe(2);
      // Putaran berikutnya: invoice bertinjauan tidak disapu lagi (tanpa alert baru).
      expect((await siap(lewat)).tinjauanBaru).toBe(0);
    });

    it("pil racun: galat berulang → event COD GAGAL + tinjauan setelah batas; sapuan Xendit berhenti", async () => {
      const slot = await fx.buatSlot();
      const cod = await pesananIndividu({ slotId: slot, metode: "COD", caraKirim: "ANTAR_RUMAH" });
      const xen = await pesananIndividu({
        slotId: slot,
        metode: "XENDIT",
        caraKirim: "DROP_POINT",
      });
      // Galat buatan (hanya DB uji): INSERT picking untuk dua invoice ini selalu gagal.
      await q(`CREATE OR REPLACE FUNCTION uji_tolak_picking() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.invoice_id IN ('${cod.invoiceId}', '${xen.invoiceId}') THEN
          RAISE EXCEPTION 'galat uji';
        END IF;
        RETURN NEW;
      END $$`);
      await q(`CREATE TRIGGER uji_tolak_picking BEFORE INSERT ON outbox
      FOR EACH ROW EXECUTE FUNCTION uji_tolak_picking()`);
      try {
        let tinjauan = 0;
        for (let i = 0; i < MAKS_GALAT_SIAP_INDIVIDU; i++) tinjauan += (await siap()).tinjauanBaru;
        expect(tinjauan).toBe(2);
        expect(
          (
            await q(`SELECT status, percobaan FROM outbox WHERE kunci_idempotensi = $1`, [
              `cod-terbit:${cod.invoiceId}`,
            ])
          )[0],
        ).toMatchObject({ status: "GAGAL", percobaan: MAKS_GALAT_SIAP_INDIVIDU });
        // Setelah tinjauan: tidak dicoba lagi (tidak ada galat baru).
        const h = await siap();
        expect(h.cod.gagal + h.xendit.gagal).toBe(0);
      } finally {
        await q(`DROP TRIGGER uji_tolak_picking ON outbox`);
      }
    });
  },
);
