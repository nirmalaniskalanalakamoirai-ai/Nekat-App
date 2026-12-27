// Tes integrasi T-063 terhadap PostgreSQL NYATA (keputusan.md §17 sementara):
// - IND-04 jadwal ulang COD gagal antar: paket DIKIRIM → DIKEMAS di slot baru, syarat gagal antar, slot tujuan,
//   kapasitas CD-06, kunci optimistik & paralel, guard DB (slot paket/pesanan hanya lewat jadwal_ulang_antar), KPI.
// - IND-05 barang kembali: paket KEMBALI, reservasi DIKEMBALIKAN, stok lokal bertambah tepat sekali (paralel),
//   stok TIDAK diubah otomatis di mode mana pun (restok = tinjauan manual; T-066: picking lokal mengurangi stok) →
//   tinjauan RETUR_STOK berisi sumber & qty, tepat sekali walau paralel, guard DB.
// - IND-08 slot batal berisi pesanan individu: COD & Xendit belum bayar → DIBATALKAN (+ tutup tagihan gateway),
//   Xendit LUNAS → REFUND sisa dana ke saldo (kunci deterministik), WA, tidak dipicking; halangan → tanpa efek.
// - AC-02 selisih tunai: catatan menunggu owner lain, four-eyes kode + DB, LUNAS hanya setelah disetujui.
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF (rupiah = data uji, bukan harga/keputusan).
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatDb, jalankanMigrasi, tutupDb, type Db } from "./koneksi.js";
import { GalatRepoAdmin } from "./repo/admin-katalog.js";
import { buatRepoAdminGrup } from "./repo/admin-grup.js";
import { buatRepoPenyelesaianCod } from "./repo/cod-penyelesaian.js";
import {
  siapkanFixtureGrupAdmin,
  type FixtureGrupAdmin,
} from "./repo/fixture-grup-admin.test-util.js";
import { SUMBER_KPI_COD_INDIVIDU } from "./repo/kpi-cod.js";
import { buatRepoPascaKirim } from "./repo/pasca-kirim.js";
import {
  buatRepoAdminPengiriman,
  kunciInvoicePicking,
  terapkanPickingIndividuDiterima,
} from "./repo/pengiriman.js";
import { buatRepoPesananIndividuSiap } from "./repo/pesanan-individu-siap.js";
import { jalankanSeed } from "./seed.js";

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

async function galat(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof GalatRepoAdmin) return `${e.kode}: ${e.alasan}`;
    const bagian: string[] = [];
    let x: unknown = e;
    while (x instanceof Error) {
      bagian.push(x.message);
      x = x.cause;
    }
    return bagian.join(" | ");
  }
  return "TIDAK GAGAL";
}

const keGalat = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));

interface Pesanan {
  readonly invoiceId: string;
  readonly akunId: string;
  readonly sku: string;
  readonly barisId: string;
  readonly totalRp: number;
}

describe.skipIf(!URL_ADMIN)("T-063 pasca-terbit pesanan individu (PostgreSQL nyata)", () => {
  let db: Db;
  let fx: FixtureGrupAdmin;
  const namaDb = `nekat_uji_t063_${hex()}`;
  const CUTOFF = new Date("2030-01-01T00:00:00Z");
  let admin1 = "";
  let admin2 = "";
  let owner = "";
  const q = (s: string, p: unknown[] = []) => fx.q(s, p);
  const cod = () => buatRepoPenyelesaianCod(db);
  const pasca = (sumber = "local") => buatRepoPascaKirim(db, { sumberInventori: sumber });
  const log = (izinKode: string, adminId = admin1, alasan = "uji tindakan") => ({
    adminId,
    izinKode,
    ipHmac: null,
    alasan,
  });
  const versi = async (invoiceId: string) =>
    String(
      (
        await q(`SELECT versi::text AS v FROM pesanan_individu WHERE invoice_id = $1`, [invoiceId])
      )[0]?.["v"],
    );
  const stok = async (sku: string) =>
    fx.angka(`SELECT tersedia AS v FROM stok_lokasi WHERE sku_id = $1 AND gudang_id = $2`, [
      sku,
      fx.id["gudang"],
    ]);

  async function buatAdmin(nama: string, peran: "owner" | "admin"): Promise<string> {
    const id = String(
      (
        await q(`INSERT INTO admin (nama, nomor_hp_e164) VALUES ($1, $2) RETURNING id`, [
          nama,
          `+62813${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
        ])
      )[0]?.["id"],
    );
    await q(`INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, $2)`, [id, peran]);
    return id;
  }

  /** Pesanan individu seperti hasil T-051 (tanpa HTTP). Qty 2 × satuan isi 3 pcs, 750 g. */
  async function pesanan(o: {
    slotId: string;
    metode: "COD" | "XENDIT";
    status?: "DITERBITKAN" | "LUNAS";
    beratGram?: number;
  }): Promise<Pesanan> {
    const qty = 2;
    const harga = 10_000;
    const ongkir = 5_000;
    const total = harga * qty + ongkir;
    const akunId = await fx.buatAkun();
    const sku = String(
      (
        await q(
          `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
          [fx.id["produk"], `T63-${hex()}`],
        )
      )[0]?.["id"],
    );
    const sj = String(
      (
        await q(
          `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_3', 3, $2) RETURNING id`,
          [sku, o.beratGram ?? 750],
        )
      )[0]?.["id"],
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 100, now(), now())`,
      [sku, fx.id["gudang"]],
    );
    const c = o.metode === "COD";
    const terbit = new Date(CUTOFF.getTime() - 3_600_000);
    const invoiceId = String(
      (
        await q(
          `INSERT INTO invoice (nomor, grup_id, jenis_pesanan, metode_bayar, pembayar_akun_id, diterbitkan_pada,
           ttl_menit, kedaluwarsa_pada, subtotal_barang_rp, ongkir_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
         VALUES ($1, NULL, 'INDIVIDU', $2, $3, $4, $5, $6, $7, $8, $9, 0, $9) RETURNING id`,
          [
            `NKT-T63-${hex(5).toUpperCase()}`,
            o.metode,
            akunId,
            terbit,
            c ? null : 60,
            c ? null : new Date(terbit.getTime() + 3_600_000),
            harga * qty,
            ongkir,
            total,
          ],
        )
      )[0]?.["id"],
    );
    const alamatId = String(
      (
        await q(
          `INSERT INTO alamat (akun_id, zona_id, alamat_teks) VALUES ($1, $2, 'Jl. Uji No. 1') RETURNING id`,
          [akunId, fx.id["zona"]],
        )
      )[0]?.["id"],
    );
    await q(
      `INSERT INTO pesanan_individu (invoice_id, akun_id, kunci_idempotensi, zona_id, gudang_id, slot_kirim_id,
       cara_kirim, alamat_id, alamat_snapshot)
     VALUES ($1, $2, $3, $4, $5, $6, 'ANTAR_RUMAH', $7, $8)`,
      [
        invoiceId,
        akunId,
        `kunci-t063-${hex()}`,
        fx.id["zona"],
        fx.id["gudang"],
        o.slotId,
        alamatId,
        JSON.stringify({ alamatTeks: "Jl. Uji No. 1" }),
      ],
    );
    const barisId = String(
      (
        await q(
          `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
           level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
         VALUES ($1, NULL, 'BARANG', $2, 'Barang uji', $3, 'SATUAN', $4, $5, 'v-uji', true, 1, 1, $6) RETURNING id`,
          [invoiceId, sj, qty, harga, harga - 1, harga * qty],
        )
      )[0]?.["id"],
    );
    await q(
      `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, nama_snapshot, nilai_rp) VALUES ($1, NULL, 'ONGKIR', 'Ongkir', $2)`,
      [invoiceId, ongkir],
    );
    await q(
      `INSERT INTO reservasi_stok (baris_invoice_id, sku_id, gudang_id, qty_satuan_dasar) VALUES ($1, $2, $3, $4)`,
      [barisId, sku, fx.id["gudang"], qty * 3],
    );
    if ((o.status ?? "DITERBITKAN") === "LUNAS") {
      await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [
        invoiceId,
        new Date(terbit.getTime() + 60_000),
      ]);
    }
    return { invoiceId, akunId, sku, barisId, totalRp: total };
  }

  /** Seperti picking diterima (T-052c): paket DIKEMAS + reservasi TERPAKAI; `kirim` → DIKIRIM. */
  async function paketkan(p: Pesanan, slotId: string, kirim = true): Promise<string> {
    const id = String(
      (
        await q(
          `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim, berat_gram, jumlah_unit)
           VALUES ($1, $2, 1, 'ANTAR_RUMAH', 1500, 2) RETURNING id`,
          [p.invoiceId, slotId],
        )
      )[0]?.["id"],
    );
    await q(
      `UPDATE reservasi_stok SET status = 'TERPAKAI', selesai_pada = now() WHERE baris_invoice_id = $1`,
      [p.barisId],
    );
    if (kirim) {
      await q(`UPDATE paket SET status = 'DIKIRIM', dikirim_pada = now() WHERE id = $1`, [id]);
    }
    return id;
  }

  const gagalAntar = async (p: Pesanan, jenis: "GAGAL_ANTAR" | "DITOLAK" = "GAGAL_ANTAR") =>
    cod().catatAntar({
      invoiceId: p.invoiceId,
      versiSebelum: await versi(p.invoiceId),
      jenis,
      log: log("cod.antar_catat"),
    });

  beforeAll(async () => {
    await sqlAdmin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    fx = await siapkanFixtureGrupAdmin(db, { cutOff: CUTOFF, awalan: hex(3) });
    admin1 = await buatAdmin("Admin Satu", "admin");
    admin2 = await buatAdmin("Admin Dua", "admin");
    owner = await buatAdmin("Owner Uji", "owner");
  }, 60_000);

  afterAll(async () => {
    await tutupDb(db);
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  describe("IND-04 jadwal ulang", () => {
    it("syarat gagal antar, slot tujuan, kapasitas; sukses memindah paket & pesanan + WA + log; KPI tetap melihat keberangkatan", async () => {
      const s1 = await fx.buatSlot();
      const s2 = await fx.buatSlot();
      const sLain = await fx.buatSlot({ zonaId: fx.id["zona2"] ?? "" });
      const sPenuh = await fx.buatSlot({ kapasitasGram: 1000 });
      const p = await pesanan({ slotId: s1, metode: "COD" });
      const paket = await paketkan(p, s1);
      const jadwal = async (slotTujuanId: string, v?: string) =>
        pasca().jadwalUlang({
          invoiceId: p.invoiceId,
          versiSebelum: v ?? (await versi(p.invoiceId)),
          slotTujuanId,
          log: log("cod.jadwal_ulang"),
        });
      expect(await galat(jadwal(s2))).toMatch(/^DITOLAK: Catat gagal antar lebih dulu/);
      // CD-09: maks jadwal ulang kosong → gagal antar tidak membatalkan.
      expect((await gagalAntar(p)).statusInvoice).toBe("DITERBITKAN");
      expect(await galat(jadwal(s1))).toMatch(/harus berbeda/);
      expect(await galat(jadwal(sLain))).toMatch(/zona yang sama/);
      expect(await galat(jadwal(sPenuh))).toMatch(/penuh/);
      expect(await galat(jadwal(s2, "1"))).toMatch(/^KONFLIK/);
      const h = await jadwal(s2);
      expect(h).toMatchObject({ statusInvoice: "DITERBITKAN", statusPaket: "DIKEMAS" });
      const pk = (
        await q(
          `SELECT status, slot_kirim_id, dikirim_pada, jadwal_ulang_ke FROM paket WHERE id = $1`,
          [paket],
        )
      )[0];
      expect(pk).toMatchObject({
        status: "DIKEMAS",
        slot_kirim_id: s2,
        dikirim_pada: null,
        jadwal_ulang_ke: 1,
      });
      expect(
        (
          await q(
            `SELECT slot_kirim_id, jumlah_jadwal_ulang, jumlah_gagal_antar FROM pesanan_individu WHERE invoice_id = $1`,
            [p.invoiceId],
          )
        )[0],
      ).toMatchObject({ slot_kirim_id: s2, jumlah_jadwal_ulang: 1, jumlah_gagal_antar: 1 });
      const ju = await q(
        `SELECT ke, slot_asal_id, slot_tujuan_id, dikirim_pada_lama FROM jadwal_ulang_antar WHERE invoice_id = $1`,
        [p.invoiceId],
      );
      expect(ju).toHaveLength(1);
      expect(ju[0]?.["dikirim_pada_lama"]).not.toBeNull();
      expect(
        await q(
          `SELECT kunci_idempotensi FROM outbox WHERE jenis = 'WA' AND kunci_idempotensi LIKE $1`,
          [`wa:individu_jadwal_ulang:invoice:${p.invoiceId}:%`],
        ),
      ).toHaveLength(1);
      expect(
        await fx.angka(
          `SELECT count(*)::int AS v FROM log_admin WHERE izin_kode = 'cod.jadwal_ulang' AND entitas_id = $1`,
          [p.invoiceId],
        ),
      ).toBe(1);
      // Tanpa gagal antar baru → tidak bisa dijadwalkan ulang lagi.
      const s3 = await fx.buatSlot();
      expect(await galat(jadwal(s3))).toMatch(/Catat gagal antar lebih dulu/);
      // Guard DB: slot paket / pesanan tidak bisa dipindah tanpa jadwal_ulang_antar.
      expect(
        await galat(q(`UPDATE paket SET slot_kirim_id = $2 WHERE id = $1`, [paket, s3])),
      ).toMatch(/paket_jadwal_ulang/);
      expect(
        await galat(
          q(
            `UPDATE pesanan_individu SET slot_kirim_id = $2, versi = versi + 1 WHERE invoice_id = $1`,
            [p.invoiceId, s3],
          ),
        ),
      ).toMatch(/jadwal ulang yang tercatat/);
      expect(
        await galat(q(`DELETE FROM jadwal_ulang_antar WHERE invoice_id = $1`, [p.invoiceId])),
      ).not.toBe("TIDAK GAGAL");
      // KPI K-52: berangkat lagi lalu ditolak? Di sini: gagal antar kedua saat DIKEMAS lalu batal → tetap
      // "batal setelah kirim" karena keberangkatan pertama ada di riwayat jadwal ulang.
      await q(`INSERT INTO konfigurasi (kunci, nilai) VALUES ('cod.maks_jadwal_ulang', '1'::jsonb)
               ON CONFLICT (kunci) DO UPDATE SET nilai = '1'::jsonb`);
      try {
        expect((await gagalAntar(p)).statusInvoice).toBe("DIBATALKAN");
      } finally {
        await q(`UPDATE konfigurasi SET nilai = NULL WHERE kunci = 'cod.maks_jadwal_ulang'`);
      }
      const k = await db.transaction((tx) =>
        SUMBER_KPI_COD_INDIVIDU.hitung(tx, p.akunId, {
          mingguMulai: "uji",
          mulai: new Date(Date.now() - 86_400_000),
          akhir: new Date(Date.now() + 86_400_000),
        }),
      );
      expect(k).toMatchObject({ batalSetelahKirim: 1, gagalLain: 0 });
    });

    it("T-071 BS-04/AL-02: berat 0 saat terbit (snapshot NULL) lalu diisi → picking & jadwal ulang memakai berat baru; tanda verifikasi titik direset saat jadwal ulang", async () => {
      const s1 = await fx.buatSlot();
      const sKap = await fx.buatSlot({ kapasitasGram: 1000 });
      const sBesar = await fx.buatSlot({ kapasitasGram: 1_300 });
      // Fixture tidak menulis snapshot = seperti terbit dengan berat 0 (snapshot NULL).
      const pk = await pesanan({ slotId: s1, metode: "COD", beratGram: 0 });
      await q(`UPDATE satuan_jual SET berat_gram = 600 WHERE sku_id = $1`, [pk.sku]);
      // Picking: berat paket = 2 × 600 g (berat baru), bukan 0, dan tidak ditandai belum lengkap.
      await db.transaction(async (tx) => {
        const inv = await kunciInvoicePicking(tx, pk.invoiceId, { stokLokal: false });
        return terapkanPickingIndividuDiterima(tx, pk.invoiceId, inv, new Date(), {
          stokLokal: false,
        });
      });
      expect(
        (
          await q(
            `SELECT berat_gram::int AS b, berat_tidak_lengkap AS t FROM paket WHERE invoice_id = $1`,
            [pk.invoiceId],
          )
        )[0],
      ).toEqual({ b: 1_200, t: false });

      const p = await pesanan({ slotId: s1, metode: "COD", beratGram: 0 });
      await q(`UPDATE satuan_jual SET berat_gram = 600 WHERE sku_id = $1`, [p.sku]);
      const paket = await paketkan(p, s1);
      await q(
        `UPDATE paket SET titik_diverifikasi_pada = now(), titik_diverifikasi_oleh = $2 WHERE id = $1`,
        [paket, admin1],
      );
      expect((await gagalAntar(p)).statusInvoice).toBe("DITERBITKAN");
      const jadwal = async (slotTujuanId: string) =>
        pasca().jadwalUlang({
          invoiceId: p.invoiceId,
          versiSebelum: await versi(p.invoiceId),
          slotTujuanId,
          log: log("cod.jadwal_ulang"),
        });
      // Jadwal ulang: muatan = 1.200 g (berat baru) > 1.000 → penuh; 1.300 → muat.
      expect(await galat(jadwal(sKap))).toMatch(/penuh/);
      expect((await jadwal(sBesar)).statusPaket).toBe("DIKEMAS");
      expect(
        (
          await q(
            `SELECT titik_diverifikasi_pada AS t, titik_diverifikasi_oleh AS o FROM paket WHERE id = $1`,
            [paket],
          )
        )[0],
      ).toEqual({ t: null, o: null });
      // Verifikasi titik hanya selama DIKEMAS / DIKIRIM; sesudah DITERIMA ditolak.
      const kirim = buatRepoAdminPengiriman(db);
      const v = async () =>
        String(
          (
            await q(
              `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM paket WHERE id = $1`,
              [paket],
            )
          )[0]?.["v"],
        );
      const tandai = async () =>
        kirim.ubahVerifikasiTitik({
          slotId: sBesar,
          paketId: paket,
          terverifikasi: true,
          versiSebelum: await v(),
          log: log("pengiriman.ubah_status"),
        });
      expect((await tandai()).titikDiverifikasiPada).not.toBeNull();
      await q(`UPDATE paket SET status = 'DIKIRIM', dikirim_pada = now() WHERE id = $1`, [paket]);
      await q(`UPDATE paket SET status = 'DITERIMA', diterima_pada = now() WHERE id = $1`, [paket]);
      await q(
        `UPDATE paket SET titik_diverifikasi_pada = NULL, titik_diverifikasi_oleh = NULL WHERE id = $1`,
        [paket],
      );
      expect(await galat(tandai())).toMatch(
        /^DITOLAK: Verifikasi titik hanya untuk paket yang masih/,
      );
    });

    it("dua admin menjadwalkan ulang bersamaan dengan versi sama → satu berhasil, satu KONFLIK", async () => {
      const s1 = await fx.buatSlot();
      const s2 = await fx.buatSlot();
      const s3 = await fx.buatSlot();
      const p = await pesanan({ slotId: s1, metode: "COD" });
      await paketkan(p, s1);
      await gagalAntar(p);
      const v = await versi(p.invoiceId);
      const h = await Promise.allSettled(
        [s2, s3].map((s) =>
          pasca().jadwalUlang({
            invoiceId: p.invoiceId,
            versiSebelum: v,
            slotTujuanId: s,
            log: log("cod.jadwal_ulang"),
          }),
        ),
      );
      expect(h.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      const r = h.find((x) => x.status === "rejected");
      expect(r && (r.reason as GalatRepoAdmin).kode).toBe("KONFLIK");
      expect(
        await fx.angka(`SELECT count(*)::int AS v FROM jadwal_ulang_antar WHERE invoice_id = $1`, [
          p.invoiceId,
        ]),
      ).toBe(1);
    });
  });

  describe("IND-05 barang kembali", () => {
    it("lokal: paket KEMBALI, reservasi DIKEMBALIKAN, stok TIDAK berubah, satu tinjauan RETUR_STOK walau paralel", async () => {
      const s1 = await fx.buatSlot();
      const p = await pesanan({ slotId: s1, metode: "COD" });
      const paket = await paketkan(p, s1);
      const retur = async (v?: string, sumber = "local") =>
        pasca(sumber).retur({
          invoiceId: p.invoiceId,
          versiSebelum: v ?? (await versi(p.invoiceId)),
          log: log("pengiriman.retur"),
        });
      expect(await galat(retur())).toMatch(/belum dibatalkan/);
      // Guard DB: tanpa retur tercatat paket tidak bisa KEMBALI / reservasi tidak bisa DIKEMBALIKAN.
      expect(
        await galat(
          q(`UPDATE paket SET status = 'KEMBALI', kembali_pada = now() WHERE id = $1`, [paket]),
        ),
      ).toMatch(/paket_kembali/);
      await gagalAntar(p, "DITOLAK");
      expect(
        await galat(
          q(`UPDATE reservasi_stok SET status = 'DIKEMBALIKAN' WHERE baris_invoice_id = $1`, [
            p.barisId,
          ]),
        ),
      ).toMatch(/reservasi_dikembalikan/);
      // CHECK: stok tidak pernah ditandai dikembalikan otomatis.
      expect(
        await galat(
          q(
            `INSERT INTO retur_paket (paket_id, invoice_id, sumber_stok, stok_dikembalikan, admin_id, alasan)
             VALUES ($1, $2, 'LOKAL', true, $3, 'uji cek')`,
            [paket, p.invoiceId, admin1],
          ),
        ),
      ).toMatch(/retur_paket_stok/);
      const sebelum = await stok(p.sku);
      const v = await versi(p.invoiceId);
      const h = await Promise.allSettled([retur(v), retur(v), retur(v)]);
      expect(h.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      // Review putaran 1 + T-066: stok_lokasi tidak ditambah otomatis (restok lewat tinjauan RETUR_STOK).
      expect(await stok(p.sku)).toBe(sebelum);
      const tl = await q(
        `SELECT data, status FROM antrean_tinjauan WHERE jenis = 'RETUR_STOK' AND entitas_id = $1`,
        [p.invoiceId],
      );
      expect(tl).toHaveLength(1);
      expect(tl[0]).toMatchObject({
        status: "TERBUKA",
        data: { sumberStok: "LOKAL", baris: [{ skuId: p.sku, qtySatuanDasar: 6 }] },
      });
      expect(
        (await q(`SELECT status, kembali_pada FROM paket WHERE id = $1`, [paket]))[0]?.["status"],
      ).toBe("KEMBALI");
      expect(
        (
          await q(`SELECT status FROM reservasi_stok WHERE baris_invoice_id = $1`, [p.barisId])
        )[0]?.["status"],
      ).toBe("DIKEMBALIKAN");
      expect(
        (
          await q(`SELECT sumber_stok, stok_dikembalikan FROM retur_paket WHERE paket_id = $1`, [
            paket,
          ])
        )[0],
      ).toEqual({ sumber_stok: "LOKAL", stok_dikembalikan: false });

      expect(await galat(retur())).toMatch(/sudah kembali/);
      // Paket KEMBALI tidak bisa diubah lagi.
      expect(
        await galat(
          q(`UPDATE paket SET status = 'DITERIMA', diterima_pada = now() WHERE id = $1`, [paket]),
        ),
      ).toMatch(/paket_status_maju/);
    });

    it("mode Gudang: stok NEKAT tidak diubah, tinjauan RETUR_STOK (sumber GUDANG) berisi qty", async () => {
      const s1 = await fx.buatSlot();
      const p = await pesanan({ slotId: s1, metode: "COD" });
      await paketkan(p, s1, false);
      await gagalAntar(p, "DITOLAK");
      const sebelum = await stok(p.sku);
      const h = await pasca("gudang").retur({
        invoiceId: p.invoiceId,
        versiSebelum: await versi(p.invoiceId),
        log: log("pengiriman.retur"),
      });
      expect(h).toMatchObject({ statusPaket: "KEMBALI", stokDikembalikan: false });
      expect(await stok(p.sku)).toBe(sebelum);
      const t = await q(
        `SELECT data FROM antrean_tinjauan WHERE jenis = 'RETUR_STOK' AND entitas_id = $1`,
        [p.invoiceId],
      );
      expect(t[0]?.["data"]).toMatchObject({
        sumberStok: "GUDANG",
        baris: [{ skuId: p.sku, qtySatuanDasar: 6 }],
      });
    });
  });

  describe("IND-08 slot batal berisi pesanan individu", () => {
    it("COD & Xendit belum bayar → DIBATALKAN, Xendit LUNAS → REFUND ke saldo; WA; tidak dipicking; ulang aman", async () => {
      const s1 = await fx.buatSlot();
      const sGanti = await fx.buatSlot();
      const pc = await pesanan({ slotId: s1, metode: "COD" });
      const px = await pesanan({ slotId: s1, metode: "XENDIT" });
      const pl = await pesanan({ slotId: s1, metode: "XENDIT", status: "LUNAS" });
      const bayarId = String(
        (
          await q(
            `INSERT INTO pembayaran (invoice_id, metode, kanal, jumlah_rp, status, kedaluwarsa_pada, kunci_idempotensi)
             SELECT id, 'QRIS', NULL, sisa_bayar_rp, 'MENUNGGU', kedaluwarsa_pada, 'bayar:' || id || ':1'
               FROM invoice WHERE id = $1 RETURNING id`,
            [px.invoiceId],
          )
        )[0]?.["id"],
      );
      const versiSlot = String(
        (
          await q(
            `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM slot_kirim WHERE id = $1`,
            [s1],
          )
        )[0]?.["v"],
      );
      const h = await buatRepoAdminGrup(db).batalkanSlot({
        slotId: s1,
        slotTujuanId: sGanti,
        versiSebelum: versiSlot,
        abaikanKapasitas: false,
        log: log("slot.batalkan"),
      });
      expect(h.individu).toEqual({
        dibatalkan: 2,
        direfund: 1,
        danaKembaliRp: pl.totalRp,
        danaDitahan: 0,
      });
      const st = async (id: string) =>
        (await q(`SELECT status FROM invoice WHERE id = $1`, [id]))[0]?.["status"];
      expect(await st(pc.invoiceId)).toBe("DIBATALKAN");
      expect(await st(px.invoiceId)).toBe("DIBATALKAN");
      expect(await st(pl.invoiceId)).toBe("LUNAS");
      expect(
        (await q(`SELECT status FROM pembayaran WHERE id = $1`, [bayarId]))[0]?.["status"],
      ).toBe("KEDALUWARSA");
      expect(
        await q(
          `SELECT 1 FROM outbox WHERE jenis = 'BATAL_PEMBAYARAN_XENDIT' AND payload->>'pembayaranId' = $1`,
          [bayarId],
        ),
      ).toHaveLength(1);
      for (const p of [pc, px, pl]) {
        expect(
          (
            await q(`SELECT status FROM reservasi_stok WHERE baris_invoice_id = $1`, [p.barisId])
          )[0]?.["status"],
        ).toBe("DILEPAS");
        expect(
          (
            await q(`SELECT alasan_batal FROM pesanan_individu WHERE invoice_id = $1`, [
              p.invoiceId,
            ])
          )[0]?.["alasan_batal"],
        ).toBe("SLOT_BATAL");
        expect(
          await q(`SELECT 1 FROM outbox WHERE kunci_idempotensi = $1`, [
            `wa:individu_slot_batal:invoice:${p.invoiceId}:${p.akunId}`,
          ]),
        ).toHaveLength(1);
      }
      const l = await q(
        `SELECT jenis, jumlah_rp::int AS n, kunci_idempotensi FROM ledger_saldo WHERE invoice_id = $1`,
        [pl.invoiceId],
      );
      expect(l).toEqual([
        {
          jenis: "REFUND",
          n: pl.totalRp,
          kunci_idempotensi: `refund:${pl.invoiceId}:SLOT_BATAL:${s1}`,
        },
      ]);
      expect(await fx.saldo(pl.akunId)).toBe(pl.totalRp);
      // Pesanan LUNAS yang slotnya batal tidak disapu ke picking; paket tidak bisa dibuat (guard DB).
      const sapu = await buatRepoPesananIndividuSiap(db).sapuLunasXendit(100, new Date());
      expect(JSON.stringify(sapu)).not.toContain(pl.invoiceId);
      expect(
        await galat(
          q(
            `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim) VALUES ($1, $2, 1, 'ANTAR_RUMAH')`,
            [pl.invoiceId, s1],
          ),
        ),
      ).toMatch(/tidak siap diproses/);
      // Balapan: picking sudah terkirim ke Gudang sebelum slot batal, diterima sesudahnya → tanpa paket, hanya
      // audit PICKING_DITERIMA_TANPA_PERUBAHAN (tidak galat trigger, tidak ada paket untuk pesanan yang direfund).
      const hp = await db.transaction(async (tx) => {
        // T-066: mode lokal (kunci stok_lokasi ikut di urutan slot → stok → reservasi → invoice).
        const inv = await kunciInvoicePicking(tx, pl.invoiceId, { stokLokal: true });
        expect(inv).toMatchObject({ metodeBayar: "XENDIT", status: "LUNAS", dibatalkan: true });
        return terapkanPickingIndividuDiterima(tx, pl.invoiceId, inv, new Date(), {
          stokLokal: true,
        });
      });
      expect(hp.paketBaru).toBe(0);
      expect(await q(`SELECT 1 FROM paket WHERE invoice_id = $1`, [pl.invoiceId])).toHaveLength(0);
      expect(
        await q(
          `SELECT data FROM log_audit WHERE jenis = 'PICKING_DITERIMA_TANPA_PERUBAHAN' AND ref_id = $1`,
          [pl.invoiceId],
        ),
      ).toEqual([{ data: { statusInvoice: "LUNAS", dibatalkanSlot: true } }]);
      // T-066: barang mungkin sudah dipicking untuk pesanan yang slotnya batal → sinyal hitung ulang stok.
      expect(
        await q(`SELECT data FROM log_audit WHERE jenis = 'HITUNG_ULANG_STOK' AND ref_id = $1`, [
          pl.invoiceId,
        ]),
      ).toEqual([
        {
          data: {
            statusInvoice: "LUNAS",
            dibatalkanSlot: true,
            sumber: "PICKING_DITERIMA_TANPA_PERUBAHAN",
          },
        },
      ]);
    });

    it("konkurensi: batal slot vs picking individu diterima (keduanya reservasi → invoice) → tanpa deadlock 40P01", async () => {
      for (let putaran = 0; putaran < 3; putaran++) {
        const s1 = await fx.buatSlot();
        const sGanti = await fx.buatSlot();
        const p = await pesanan({ slotId: s1, metode: "XENDIT", status: "LUNAS" });
        const versiSlot = String(
          (
            await q(
              `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM slot_kirim WHERE id = $1`,
              [s1],
            )
          )[0]?.["v"],
        );
        const picking = db.transaction(async (tx) => {
          // T-066: mode lokal → stok_lokasi ikut dikunci (slot → stok → reservasi → invoice).
          const inv = await kunciInvoicePicking(tx, p.invoiceId, { stokLokal: true });
          return terapkanPickingIndividuDiterima(tx, p.invoiceId, inv, new Date(), {
            stokLokal: true,
          });
        });
        const batal = buatRepoAdminGrup(db).batalkanSlot({
          slotId: s1,
          slotTujuanId: sGanti,
          versiSebelum: versiSlot,
          abaikanKapasitas: false,
          log: log("slot.batalkan"),
        });
        const [hp, hb] = await Promise.allSettled([picking, batal]);
        // Tidak ada deadlock: salah satu urutan menang dengan hasil konsisten.
        for (const h of [hp, hb]) {
          if (h.status === "rejected")
            expect(await galat(Promise.reject(keGalat(h.reason)))).not.toMatch(/deadlock/i);
        }
        expect(hp.status).toBe("fulfilled");
        const paket = await q(`SELECT 1 FROM paket WHERE invoice_id = $1`, [p.invoiceId]);
        const refund = await q(
          `SELECT 1 FROM ledger_saldo WHERE invoice_id = $1 AND jenis = 'REFUND'`,
          [p.invoiceId],
        );
        if (hb.status === "fulfilled") {
          // Batal slot menang: pesanan direfund, picking yang menyusul tidak membuat paket.
          expect(paket).toHaveLength(0);
          expect(refund).toHaveLength(1);
        } else {
          // Picking menang: paket ada → batal slot ditolak (halangan) tanpa refund.
          expect(await galat(Promise.reject(keGalat(hb.reason)))).toMatch(/sudah dipaketkan/);
          expect(paket).toHaveLength(1);
          expect(refund).toHaveLength(0);
        }
      }
    });

    it("halangan: pesanan individu sudah dipaketkan → seluruh batal slot ditolak tanpa efek", async () => {
      const s1 = await fx.buatSlot();
      const sGanti = await fx.buatSlot();
      const pc = await pesanan({ slotId: s1, metode: "COD" });
      const pd = await pesanan({ slotId: s1, metode: "COD" });
      await paketkan(pd, s1, false);
      const versiSlot = String(
        (
          await q(
            `SELECT (extract(epoch from diubah_pada) * 1000000)::bigint::text AS v FROM slot_kirim WHERE id = $1`,
            [s1],
          )
        )[0]?.["v"],
      );
      expect(
        await galat(
          buatRepoAdminGrup(db).batalkanSlot({
            slotId: s1,
            slotTujuanId: sGanti,
            versiSebelum: versiSlot,
            abaikanKapasitas: false,
            log: log("slot.batalkan"),
          }),
        ),
      ).toMatch(/^DITOLAK: Ada pesanan individu di slot ini yang sudah dipaketkan/);
      expect((await q(`SELECT status FROM slot_kirim WHERE id = $1`, [s1]))[0]?.["status"]).toBe(
        "DIBUKA",
      );
      expect(
        (await q(`SELECT status FROM invoice WHERE id = $1`, [pc.invoiceId]))[0]?.["status"],
      ).toBe("DITERBITKAN");
    });
  });

  describe("AC-02 selisih tunai COD", () => {
    it("catat → menunggu owner lain; tunai biasa & antar ditutup; pencatat/admin biasa tidak bisa memutus; owner setuju → LUNAS", async () => {
      const s1 = await fx.buatSlot();
      const p = await pesanan({ slotId: s1, metode: "COD" });
      const catat = async (jumlah: number, v?: string) =>
        pasca().catatSelisih({
          invoiceId: p.invoiceId,
          versiSebelum: v ?? (await versi(p.invoiceId)),
          jumlahDiterimaRp: jumlah,
          jenis: "PIUTANG",
          nomorBukti: "NOTA-63/1",
          log: log("cod.selisih_catat"),
        });
      expect(await galat(catat(p.totalRp))).toMatch(/KURANG dari sisa bayar/);
      expect(await galat(catat(p.totalRp + 1))).toMatch(/KURANG dari sisa bayar/);
      const v = await versi(p.invoiceId);
      const paralel = await Promise.allSettled([catat(20_000, v), catat(20_000, v)]);
      expect(paralel.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      const d = await pasca().detail(p.invoiceId);
      expect(d?.selisihMenunggu).toMatchObject({
        selisihRp: p.totalRp - 20_000,
        status: "MENUNGGU_PERSETUJUAN",
      });
      const selisihId = d?.selisihMenunggu?.id ?? "";
      // Jalur tunai biasa & antar ditutup selama menunggu.
      expect(
        await galat(
          cod().catatTunai({
            invoiceId: p.invoiceId,
            versiSebelum: await versi(p.invoiceId),
            jumlahRp: p.totalRp,
            nomorBukti: "NOTA-63/2",
            log: log("cod.tunai_catat"),
          }),
        ),
      ).toMatch(/Selisih tunai/);
      expect(await galat(gagalAntar(p))).toMatch(/Selisih tunai/);
      const putus = async (adminId: string, setuju: boolean) =>
        pasca().putuskanSelisih({
          invoiceId: p.invoiceId,
          selisihId,
          versiSebelum: await versi(p.invoiceId),
          setuju,
          log: log("cod.selisih_setujui", adminId, "periksa nota fisik"),
        });
      expect(await galat(putus(admin1, true))).toMatch(/owner lain/);
      // Admin tanpa izin cod.selisih_setujui → ditolak DB (rute juga menolak lewat izin).
      expect(await galat(putus(admin2, true))).toMatch(/cod.selisih_setujui/);
      const h = await putus(owner, true);
      expect(h).toMatchObject({ statusInvoice: "LUNAS", statusSelisih: "DISETUJUI" });
      expect(
        await fx.angka(`SELECT count(*)::int AS v FROM ledger_saldo WHERE invoice_id = $1`, [
          p.invoiceId,
        ]),
      ).toBe(0);
    });

    it("owner menolak → pesanan tetap menunggu tunai dan konfirmasi tunai biasa bisa dicatat; DB menolak LUNAS tanpa persetujuan", async () => {
      const s1 = await fx.buatSlot();
      const p = await pesanan({ slotId: s1, metode: "COD" });
      await pasca().catatSelisih({
        invoiceId: p.invoiceId,
        versiSebelum: await versi(p.invoiceId),
        jumlahDiterimaRp: 0,
        jenis: "KERUGIAN",
        nomorBukti: "NOTA-63/3",
        log: log("cod.selisih_catat"),
      });
      expect(
        await galat(
          q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = now() WHERE id = $1`, [p.invoiceId]),
        ),
      ).toMatch(/invoice_cod_lunas/);
      const d = await pasca().detail(p.invoiceId);
      const h = await pasca().putuskanSelisih({
        invoiceId: p.invoiceId,
        selisihId: d?.selisihMenunggu?.id ?? "",
        versiSebelum: await versi(p.invoiceId),
        setuju: false,
        log: log("cod.selisih_setujui", owner, "nota tidak cocok"),
      });
      expect(h).toMatchObject({ statusInvoice: "DITERBITKAN", statusSelisih: "DITOLAK" });
      const t = await cod().catatTunai({
        invoiceId: p.invoiceId,
        versiSebelum: await versi(p.invoiceId),
        jumlahRp: p.totalRp,
        nomorBukti: "NOTA-63/4",
        log: log("cod.tunai_catat"),
      });
      expect(t.statusKonfirmasi).toBe("MENUNGGU_PERSETUJUAN");
    });
  });
});
