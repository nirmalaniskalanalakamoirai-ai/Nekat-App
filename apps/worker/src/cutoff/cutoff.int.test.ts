// Tes integrasi job cut-off J-05 (T-023) terhadap PostgreSQL NYATA (ADR-0001: tanpa mock DB):
// repo cut-off + ledger T-021 + outbox + orkestrator worker; data luar (InventorySource, engine harga)
// diganti port palsu. Jalan bila DATABASE_URL_TEST diisi.
// SEMUA ANGKA FIKTIF (bukan harga/margin/modal NEKAT; keputusan #6).
import { randomBytes } from "node:crypto";
import { GudangApiInventory, LocalInventory } from "@nekat/adapters";
import {
  buatPemetaanSumberPg,
  buatPenyimpanIdempotensiPg,
  buatDb,
  buatRepoCutoff,
  buatRepoInventoriLokal,
  buatRepoOperasiPembayaran,
  buatRepoStatusPesanan,
  cariSelisihSaldo,
  jalankanMigrasi,
  jalankanSeed,
  kredit,
  tutupDb,
  type Db,
} from "@nekat/db";
import type { HargaCutoffSatuan, PortHargaCutoff, RepoCutoff } from "@nekat/domain";
import { InventoryError, permintaanPickingSchema } from "@nekat/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { selaraskanModalUji } from "./fixture-skenario.test-util.js";
import { buatPortStokCutoff, jalankanCutoff, type OpsiCutoff } from "./job.js";
// Mock server Gudang khusus tes (tidak diekspor paket adapters, tidak ikut build).
import { mulaiMockGudang } from "../../../../packages/adapters/src/inventori/mock-gudang.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 4) => randomBytes(n).toString("hex");
const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Perintah admin (CREATE/DROP DATABASE) lewat koneksi sementara ke database admin. */
async function sqlAdmin(s: string, params: unknown[] = []) {
  const admin = buatDb(URL_ADMIN ?? "");
  admin.$client.on("error", () => undefined);
  try {
    return (await admin.$client.query<Record<string, unknown>>(s, params)).rows;
  } finally {
    await admin.$client.end();
  }
}

describe.skipIf(!URL_ADMIN)("T-023 cut-off grup J-05 (PostgreSQL nyata)", () => {
  let db: Db;
  let urlUji = "";
  let repo: RepoCutoff;
  const namaDb = `nekat_uji_cutoff_${hex()}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorHp = 81500000000;
  let nomorKode = 0;
  let nomorSlot = 0;
  /** Jam uji bergeser per tes agar lease tes sebelumnya sudah habis. */
  let jam = 0;
  const CUTOFF = new Date("2030-01-01T00:00:00Z");
  const waktuUji = () => {
    jam++;
    return new Date(CUTOFF.getTime() + jam * 3_600_000);
  };

  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const angka = async (s: string, p: unknown[] = []) => Number((await q(s, p))[0]?.["v"] ?? 0);

  const buatAkun = () =>
    satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
       VALUES ($1, $2, 1, now()) RETURNING id`,
      [`+62${String(nomorHp++)}`, randomBytes(16)],
    );
  const kodeLink = () => {
    const abjad = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let n = nomorKode++;
    let s = "";
    for (let i = 0; i < 6; i++) {
      s += abjad[n % abjad.length] ?? "A";
      n = Math.floor(n / abjad.length);
    }
    return s;
  };
  const buatSlot = async () => {
    const hari = 2 + nomorSlot++; // tanggal unik per slot (UK zona, tanggal, mulai)
    return satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
       VALUES ($1, DATE '2030-01-01' + $2::int, '09:00', '12:00', $3) RETURNING id`,
      [v("zona"), hari, CUTOFF],
    );
  };

  interface Anggota {
    akunId: string;
    pesertaId: string;
    keranjangId: string;
    invoiceId: string | null;
    barisId: string | null;
    totalRp: number;
  }

  interface SpekAnggota {
    /** LUNAS (bawaan), DIKELUARKAN, MENUNGGU_BAYAR, AKTIF (belum ditagih), DANA_DITAHAN (lunas, beku). */
    status?: "LUNAS" | "DIKELUARKAN" | "MENUNGGU_BAYAR" | "AKTIF" | "DANA_DITAHAN";
    qty?: number;
    harga?: number;
    /** Harga dibayar sebagai teks bigint (uji di atas batas bilangan bulat aman JS). */
    hargaBesar?: string;
    modal?: number;
    admin?: number;
    ongkir?: number;
    lunasMenit?: number;
    akunId?: string;
  }

  /** Grup + anggota. `tagihan` = true → tagihan terbit, invoice per anggota sesuai status. */
  interface Barang {
    sku: string;
    sj: string;
  }

  /** SKU + satuan jual baru per grup agar reservasi tes lain tidak ikut terhitung (kecuali sengaja). */
  async function buatBarang(): Promise<Barang> {
    const sku = await satu(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
      [v("produk"), `GP-${hex()}`],
    );
    const sj = await satu(
      `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_1', 1, 1000) RETURNING id`,
      [sku],
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 1000000, now(), now())`,
      [sku, v("gudang")],
    );
    return { sku, sj };
  }

  async function buatGrup(
    slotId: string,
    spek: readonly SpekAnggota[],
    tagihan = true,
    barangAda?: Barang,
    /** T-080a: gudang pemenuhan grup (bawaan gudang zona fixture). */
    gudangId = v("gudang"),
  ): Promise<{ grupId: string; anggota: Anggota[] } & Barang> {
    const barang: Barang = barangAda
      ? { sku: barangAda.sku, sj: barangAda.sj }
      : await buatBarang();
    const akun: string[] = [];
    for (const s of spek) akun.push(s.akunId ?? (await buatAkun()));
    const grupId = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [kodeLink(), akun[0], v("zona"), slotId, gudangId],
    );
    const anggota: Anggota[] = [];
    for (const [i, s] of spek.entries()) {
      const akunId = akun[i] ?? "";
      const keranjangId = await satu(
        `INSERT INTO keranjang (akun_id, grup_id, status) VALUES ($1, $2, 'DIPAKAI_GRUP') RETURNING id`,
        [akunId, grupId],
      );
      const pesertaId = await satu(
        `INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran, cara_kirim, drop_point_id)
         VALUES ($1, $2, $3, $4, 'DROP_POINT', $5) RETURNING id`,
        [grupId, akunId, keranjangId, i === 0 ? "HOST" : "ANGGOTA", v("dp")],
      );
      await q(
        `INSERT INTO item_keranjang (keranjang_id, satuan_jual_id, qty) VALUES ($1, $2, $3)`,
        [keranjangId, barang.sj, s.qty ?? 1],
      );
      anggota.push({ akunId, pesertaId, keranjangId, invoiceId: null, barisId: null, totalRp: 0 });
    }
    if (!tagihan) {
      await q(`UPDATE grup SET status = 'AKTIF', akun_menambah_barang = $2 WHERE id = $1`, [
        grupId,
        spek.length,
      ]);
      return { grupId, anggota, ...barang };
    }
    await q(
      `UPDATE grup SET status = 'TAGIHAN_TERBIT', tagihan_diterbitkan_pada = $2 WHERE id = $1`,
      [grupId, new Date(CUTOFF.getTime() - 3_600_000)],
    );
    for (const [i, s] of spek.entries()) {
      const a = anggota[i];
      if (!a || s.status === "AKTIF") continue;
      const qty = s.qty ?? 1;
      const harga = s.harga ?? 1_000;
      const admin = s.admin ?? 0;
      const ongkir = s.ongkir ?? 0;
      const hargaT = s.hargaBesar ?? String(harga);
      const subtotalT = (BigInt(hargaT) * BigInt(qty)).toString();
      const totalT = (BigInt(subtotalT) + BigInt(admin) + BigInt(ongkir)).toString();
      const modalT = s.modal !== undefined ? String(s.modal) : (BigInt(hargaT) - 1n).toString();
      const total = Number(totalT);
      const terbit = new Date(CUTOFF.getTime() - 3_600_000);
      const invoiceId = await satu(
        `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
           subtotal_barang_rp, biaya_admin_rp, ongkir_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
         VALUES ($1, $2, $3, $4, 60, $4::timestamptz + interval '60 minutes', $5, $6, $7, $8, 0, $8) RETURNING id`,
        [`INV-${hex()}`, grupId, a.akunId, terbit, subtotalT, admin, ongkir, totalT],
      );
      await q(`INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`, [
        invoiceId,
        a.pesertaId,
        grupId,
      ]);
      const barisId = await satu(
        `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
           level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
         VALUES ($1, $2, 'BARANG', $3, 'Barang uji', $4, 'MITRA_GROSIR', $5, $6, 'v-uji', true, 1, 1, $7) RETURNING id`,
        [invoiceId, a.pesertaId, barang.sj, qty, hargaT, modalT, subtotalT],
      );
      for (const [jenis, nilai] of [
        ["BIAYA_ADMIN", admin],
        ["ONGKIR", ongkir],
      ] as const) {
        if (nilai > 0) {
          await q(
            `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, nama_snapshot, nilai_rp)
             VALUES ($1, $2, $3, $3, $4)`,
            [invoiceId, a.pesertaId, jenis, nilai],
          );
        }
      }
      await q(
        `INSERT INTO reservasi_stok (baris_invoice_id, sku_id, gudang_id, qty_satuan_dasar) VALUES ($1, $2, $3, $4)`,
        [barisId, barang.sku, gudangId, qty],
      );
      a.invoiceId = invoiceId;
      a.barisId = barisId;
      a.totalRp = total;
      const status = s.status ?? "LUNAS";
      if (status === "LUNAS" || status === "DANA_DITAHAN") {
        await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [
          invoiceId,
          new Date(CUTOFF.getTime() - 3_000_000 + (s.lunasMenit ?? i) * 60_000),
        ]);
        await q(`UPDATE peserta_grup SET status = 'LUNAS' WHERE id = $1`, [a.pesertaId]);
        if (status === "DANA_DITAHAN") {
          await q(
            `UPDATE peserta_grup SET status = 'DANA_DITAHAN', dana_ditahan = true, kredit_tertahan_rp = $2
              WHERE id = $1`,
            [a.pesertaId, total],
          );
        }
      } else if (status === "DIKELUARKAN") {
        await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = $1`, [invoiceId]);
        await q(
          `UPDATE peserta_grup SET status = 'DIKELUARKAN', dikeluarkan_pada = now() WHERE id = $1`,
          [a.pesertaId],
        );
      } else {
        await q(`UPDATE peserta_grup SET status = 'MENUNGGU_BAYAR' WHERE id = $1`, [a.pesertaId]);
      }
    }
    return { grupId, anggota, ...barang };
  }

  // ---- Port palsu ----
  let stokUji = 1_000_000;
  let hargaUji: HargaCutoffSatuan = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
  let panggilanStok = 0;
  // T-054: modal yang dilaporkan port juga ada di DB (repo membacanya ulang di dalam kunci).
  const portHarga: PortHargaCutoff = async ({ satuanJualIds }) => {
    const h = hargaUji;
    await selaraskanModalUji(db, satuanJualIds, h.modalRp);
    return { harga: new Map(satuanJualIds.map((s) => [s, h])), ppnFaktor: null };
  };

  const opsi = (sekarang: Date, over: Partial<OpsiCutoff> = {}): OpsiCutoff => ({
    repo,
    stok: buatPortStokCutoff({
      inventory: {
        konfirmasiStok: (r) => {
          panggilanStok++;
          return Promise.resolve({
            grupId: r.grupId,
            skuId: r.skuId,
            qtyTersedia: stokUji,
            dataPada: sekarang.toISOString(),
          });
        },
      },
      repo,
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
      tidur: () => Promise.resolve(),
    }),
    harga: portHarga,
    pemegang: `uji-${hex()}`,
    sekarang: () => sekarang,
    ...over,
  });

  const statusGrup = async (g: string) =>
    String((await q(`SELECT status, alasan_status FROM grup WHERE id = $1`, [g]))[0]?.["status"]);
  const saldo = (a: string) =>
    angka(`SELECT COALESCE((SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1), 0)::bigint AS v`, [
      a,
    ]);
  const jumlahLedger = (kunci: string) =>
    angka(`SELECT count(*)::int AS v FROM ledger_saldo WHERE kunci_idempotensi = $1`, [kunci]);
  const ledgerGrup = (g: string) =>
    angka(
      `SELECT COALESCE(SUM(l.jumlah_rp), 0)::bigint AS v FROM ledger_saldo l
         JOIN invoice i ON i.id = l.invoice_id WHERE i.grup_id = $1`,
      [g],
    );
  const outboxGrup = (g: string, jenis: string) =>
    q(
      `SELECT kunci_idempotensi, payload FROM outbox WHERE grup_id = $1 AND jenis = $2 ORDER BY kunci_idempotensi`,
      [g, jenis],
    );

  beforeAll(async () => {
    await sqlAdmin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    urlUji = u.toString();
    db = buatDb(urlUji);
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    repo = buatRepoCutoff(db);
    id["gudang"] = await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-cutoff', 'Gudang', 'PUSAT') RETURNING id`,
    );
    id["zona"] = await satu(
      `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ('z-cutoff', 'Kelurahan Uji', $1) RETURNING id`,
      [v("gudang")],
    );
    id["dp"] = await satu(
      `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama) VALUES ('dp-cutoff', $1, $2, 'DP Uji') RETURNING id`,
      [v("zona"), v("gudang")],
    );
    id["produk"] = await satu(
      `INSERT INTO produk (kategori_id, nama) SELECT id, 'Gula Pasir' FROM kategori WHERE kode = 'gula' RETURNING id`,
    );
  });

  afterAll(async () => {
    await tutupDb(db);
    for (let i = 0; i < 100; i++) {
      const r = await sqlAdmin(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1`,
        [namaDb],
      );
      if (Number(r[0]?.["n"] ?? 0) === 0) break;
      await tidur(20);
    }
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  it("grup tanpa tagihan saat cut-off → BATAL; keranjang & anggota baru ditolak DB setelahnya", async () => {
    const slot = await buatSlot();
    const { grupId, anggota } = await buatGrup(slot, [{}, {}, {}], false);
    const sekarang = waktuUji();
    const h = await jalankanCutoff(opsi(sekarang));
    expect(h.grup.BATAL_TANPA_TAGIHAN).toBeGreaterThanOrEqual(1);
    const [g] = await q(`SELECT status, alasan_status, dibatalkan_pada FROM grup WHERE id = $1`, [
      grupId,
    ]);
    expect(g).toMatchObject({ status: "BATAL", alasan_status: "TAGIHAN_TIDAK_TERBIT" });
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM peserta_grup WHERE grup_id = $1 AND status = 'BATAL'`,
        [grupId],
      ),
    ).toBe(3);
    const wa = await outboxGrup(grupId, "WA");
    expect(wa).toHaveLength(3);
    expect(wa.every((w) => String(w["kunci_idempotensi"]).startsWith("wa:grup_batal:grup:"))).toBe(
      true,
    );
    // Tanpa dana: tidak ada ledger.
    expect(await ledgerGrup(grupId)).toBe(0);
    // Slot ditutup & job_run SELESAI.
    expect((await q(`SELECT status FROM slot_kirim WHERE id = $1`, [slot]))[0]?.["status"]).toBe(
      "DITUTUP",
    );
    expect(
      (await q(`SELECT status FROM job_run WHERE kunci = $1`, [`cutoff:${slot}`]))[0]?.["status"],
    ).toBe("SELESAI");
    // Pertahanan DB (migrasi 0010): isi keranjang & anggota baru grup yang sudah tutup ditolak.
    const a0 = anggota[0];
    await expect(
      q(`UPDATE item_keranjang SET qty = 5 WHERE keranjang_id = $1`, [a0?.keranjangId]),
    ).rejects.toThrow(/grup_tutup/);
    await expect(
      q(`DELETE FROM item_keranjang WHERE keranjang_id = $1`, [a0?.keranjangId]),
    ).rejects.toThrow(/grup_tutup/);
    const lain = await buatAkun();
    await expect(
      q(`INSERT INTO keranjang (akun_id, grup_id, status) VALUES ($1, $2, 'DIPAKAI_GRUP')`, [
        lain,
        grupId,
      ]),
    ).rejects.toThrow(/grup_tutup/);
    // Keranjang pribadi tidak bisa dipindah ke grup tutup (UPDATE grup_id, temuan audit 4).
    const pribadi = await satu(
      `INSERT INTO keranjang (akun_id, status) VALUES ($1, 'AKTIF') RETURNING id`,
      [lain],
    );
    await expect(
      q(`UPDATE keranjang SET grup_id = $2, status = 'DIPAKAI_GRUP' WHERE id = $1`, [
        pribadi,
        grupId,
      ]),
    ).rejects.toThrow(/grup_tutup/);
    // Status akhir grup tidak bisa dibuka lagi.
    await expect(q(`UPDATE grup SET status = 'AKTIF' WHERE id = $1`, [grupId])).rejects.toThrow(
      /grup_status_akhir/,
    );
  });

  it("TC-GO-10: akun lunas < 3 → BATAL + REFUND seluruh dana (barang + biaya admin + ongkir) ke pembayar", async () => {
    const slot = await buatSlot();
    const { grupId, anggota } = await buatGrup(slot, [
      { qty: 2, admin: 300, ongkir: 400 },
      { qty: 1 },
      { status: "DIKELUARKAN" },
    ]);
    const [a, b, c] = anggota;
    if (!a || !b || !c) throw new Error("fixture");
    await jalankanCutoff(opsi(waktuUji()));
    const [g] = await q(`SELECT status, alasan_status, akun_lunas FROM grup WHERE id = $1`, [
      grupId,
    ]);
    expect(g).toMatchObject({ status: "BATAL", alasan_status: "KURANG_AKUN_LUNAS", akun_lunas: 2 });
    expect(await saldo(a.akunId)).toBe(2_000 + 300 + 400);
    expect(await saldo(b.akunId)).toBe(1_000);
    expect(await saldo(c.akunId)).toBe(0);
    expect(await jumlahLedger(`refund:${a.pesertaId}:GRUP_BATAL:${grupId}`)).toBe(1);
    expect(await ledgerGrup(grupId)).toBe(a.totalRp + b.totalRp);
    const st = await q(`SELECT id, status FROM peserta_grup WHERE grup_id = $1 ORDER BY id`, [
      grupId,
    ]);
    expect(st.map((x) => x["status"]).sort()).toEqual(["DIKELUARKAN", "DIREFUND", "DIREFUND"]);
    // Invoice LUNAS tetap LUNAS (K-45); reservasi dilepas.
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM invoice WHERE grup_id = $1 AND status = 'LUNAS'`,
        [grupId],
      ),
    ).toBe(2);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM reservasi_stok r JOIN baris_invoice b ON b.id = r.baris_invoice_id
          JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1 AND r.status = 'DILEPAS'`,
        [grupId],
      ),
    ).toBe(3);
    const wa = await outboxGrup(grupId, "WA");
    const tpl = wa
      .map((w) => (w["payload"] as { template: string; akunId: string }).template)
      .sort();
    expect(tpl).toEqual(["grup_batal", "grup_batal_dana", "grup_batal_dana"]);
    expect(await cariSelisihSaldo(db)).toEqual([]);
  });

  it("pembayar dibekukan saat grup batal → DANA_DITAHAN + tinjauan, tanpa kredit", async () => {
    const slot = await buatSlot();
    const { grupId, anggota } = await buatGrup(slot, [{}, {}]);
    const [a, b] = anggota;
    if (!a || !b) throw new Error("fixture");
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      b.akunId,
    ]);
    await jalankanCutoff(opsi(waktuUji()));
    expect(await statusGrup(grupId)).toBe("BATAL");
    expect(await saldo(a.akunId)).toBe(1_000);
    expect(await saldo(b.akunId)).toBe(0);
    const [p] = await q(
      `SELECT status, dana_ditahan, kredit_tertahan_rp FROM peserta_grup WHERE id = $1`,
      [b.pesertaId],
    );
    expect(p).toMatchObject({ status: "DANA_DITAHAN", dana_ditahan: true });
    expect(Number(p?.["kredit_tertahan_rp"])).toBe(1_000);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM antrean_tinjauan WHERE jenis = 'DANA_DITAHAN' AND entitas_id = $1`,
        [b.pesertaId],
      ),
    ).toBe(1);
  });

  it("TC-GO-23: 3 lunas, harga turun → HARGA_TERKUNCI; selisih tepat ke saldo; picking & WA sekali", async () => {
    const slot = await buatSlot();
    const { grupId, anggota } = await buatGrup(slot, [{ qty: 3 }, { qty: 2 }, { qty: 1 }]);
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 900 } };
    await jalankanCutoff(opsi(waktuUji()));
    expect(await statusGrup(grupId)).toBe("HARGA_TERKUNCI");
    // Uang: kredit = (D − F) × a per peserta, tepat; tidak lebih.
    const harap = [300, 200, 100];
    for (const [i, a] of anggota.entries()) {
      expect(await saldo(a.akunId)).toBe(harap[i]);
      expect(await jumlahLedger(`selisih:${grupId}:${a.pesertaId}`)).toBe(1);
    }
    expect(await ledgerGrup(grupId)).toBe(600);
    const baris = await q(
      `SELECT b.harga_final_rp, b.modal_cutoff_rp, b.nilai_bersih_final_rp, b.qty_teralokasi, b.qty
         FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1`,
      [grupId],
    );
    for (const b of baris) {
      expect(Number(b["harga_final_rp"])).toBe(900);
      expect(Number(b["modal_cutoff_rp"])).toBe(500);
      expect(b["qty_teralokasi"]).toBe(b["qty"]);
      expect(Number(b["nilai_bersih_final_rp"])).toBe(900 * Number(b["qty"]));
    }
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM peserta_grup WHERE grup_id = $1 AND status = 'TERKUNCI'`,
        [grupId],
      ),
    ).toBe(3);
    const [picking, ...lebih] = await outboxGrup(grupId, "PICKING");
    expect(lebih).toHaveLength(0);
    const req = permintaanPickingSchema.parse(picking?.["payload"]);
    expect(req.kunciIdempotensi).toBe(`picking:${grupId}:v1`);
    expect(req.baris.reduce((s, b) => s + b.qty, 0)).toBe(6);
    expect(req.slotKirim).toMatchObject({ mulai: "09:00", selesai: "12:00" });
    const wa = await outboxGrup(grupId, "WA");
    expect(wa).toHaveLength(3);
    expect(
      wa.every((w) => (w["payload"] as { template: string }).template === "grup_dikunci_poin"),
    ).toBe(true);
    // Rerun setelah selesai: slot tidak lagi jatuh tempo, tidak ada efek baru.
    const sebelum = await angka(`SELECT count(*)::int AS v FROM ledger_saldo`);
    const ulang = await jalankanCutoff(opsi(waktuUji()));
    expect(await angka(`SELECT count(*)::int AS v FROM ledger_saldo`)).toBe(sebelum);
    expect((await repo.slotJatuhTempo(waktuUji(), 1000)).some((s) => s.id === slot)).toBe(false);
    expect(ulang.grup.HARGA_TERKUNCI ?? 0).toBe(0);
    expect(await cariSelisihSaldo(db)).toEqual([]);
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
  });

  it("TC-GO-29, TC-GO-30: stok kurang → alokasi FIFO, refund ALOKASI per baris + A8 (ongkir kembali), total tepat", async () => {
    const slot = await buatSlot();
    const { grupId, anggota } = await buatGrup(slot, [
      { qty: 3, lunasMenit: 1 },
      { qty: 3, lunasMenit: 2 },
      { qty: 2, lunasMenit: 3, ongkir: 400, admin: 300 },
    ]);
    const [awal, tengah, akhir] = anggota;
    if (!awal || !tengah || !akhir) throw new Error("fixture");
    stokUji = 4;
    await jalankanCutoff(opsi(waktuUji()));
    stokUji = 1_000_000;
    expect(await statusGrup(grupId)).toBe("HARGA_TERKUNCI");
    const per = async (a: typeof awal) =>
      (
        await q(`SELECT qty_teralokasi, harga_final_rp FROM baris_invoice WHERE id = $1`, [
          a.barisId,
        ])
      )[0];
    expect((await per(awal))?.["qty_teralokasi"]).toBe(3);
    expect((await per(tengah))?.["qty_teralokasi"]).toBe(1);
    expect(await per(akhir)).toMatchObject({ qty_teralokasi: 0, harga_final_rp: null });
    const kunci = (a: typeof awal) => `refund:${a.barisId ?? ""}:ALOKASI:cutoff:${slot}`;
    expect(await jumlahLedger(kunci(awal))).toBe(0);
    expect(await jumlahLedger(kunci(tengah))).toBe(1);
    expect(await jumlahLedger(kunci(akhir))).toBe(1);
    expect(await saldo(tengah.akunId)).toBe(2_000);
    // A8: barang 2 000 + ongkir 400 + biaya admin 300 kembali (CO-04, DIPUTUSKAN 24 Des sementara).
    expect(await saldo(akhir.akunId)).toBe(2_700);
    expect(await jumlahLedger(`refund_ongkir:${akhir.invoiceId ?? ""}:${akhir.pesertaId}`)).toBe(1);
    expect(await jumlahLedger(`refund:${akhir.pesertaId}:BIAYA_ADMIN_A8:${grupId}`)).toBe(1);
    // Peserta yang teralokasi (sebagian) tidak mendapat biaya admin kembali.
    expect(await jumlahLedger(`refund:${tengah.pesertaId}:BIAYA_ADMIN_A8:${grupId}`)).toBe(0);
    expect(
      (await q(`SELECT status FROM peserta_grup WHERE id = $1`, [akhir.pesertaId]))[0]?.["status"],
    ).toBe("DIREFUND");
    expect(await ledgerGrup(grupId)).toBe(4_700);
    const [log] = await q(
      `SELECT data FROM log_audit WHERE jenis = 'CUTOFF_HARGA_TERKUNCI' AND ref_id = $1`,
      [grupId],
    );
    expect((log?.["data"] as { biayaAdminA8: unknown }).biayaAdminA8).toEqual({
      peserta: 1,
      totalRp: 300,
    });
    const tpl = new Map(
      (await outboxGrup(grupId, "WA")).map((w) => {
        const p = w["payload"] as { template: string; akunId: string };
        return [p.akunId, p.template];
      }),
    );
    expect(tpl.get(awal.akunId)).toBe("grup_dikunci");
    expect(tpl.get(tengah.akunId)).toBe("alokasi_parsial");
    expect(tpl.get(akhir.akunId)).toBe("alokasi_parsial");
    // Reservasi: teralokasi → TERPAKAI, a = 0 → DILEPAS.
    const res = await q(
      `SELECT baris_invoice_id, status FROM reservasi_stok WHERE baris_invoice_id = ANY($1)`,
      [[awal.barisId, akhir.barisId]],
    );
    expect(new Map(res.map((r) => [r["baris_invoice_id"], r["status"]]))).toEqual(
      new Map([
        [awal.barisId, "TERPAKAI"],
        [akhir.barisId, "DILEPAS"],
      ]),
    );
  });

  it("TC-GO-24: modal cut-off > harga dibayar → DITAHAN; tanpa ledger/picking; tinjauan + WA-09", async () => {
    const slot = await buatSlot();
    const { grupId } = await buatGrup(slot, [{}, {}, {}]);
    hargaUji = { modalRp: 1_200, hargaPerLevel: { MITRA_GROSIR: 1_300 } };
    await jalankanCutoff(opsi(waktuUji()));
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
    const [g] = await q(`SELECT status, alasan_status, ditahan_pada FROM grup WHERE id = $1`, [
      grupId,
    ]);
    expect(g).toMatchObject({ status: "DITAHAN", alasan_status: "DI_BAWAH_MODAL" });
    expect(await ledgerGrup(grupId)).toBe(0);
    expect(await outboxGrup(grupId, "PICKING")).toHaveLength(0);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM antrean_tinjauan WHERE jenis = 'GRUP_DITAHAN' AND entitas_id = $1`,
        [grupId],
      ),
    ).toBe(1);
    const wa = await outboxGrup(grupId, "WA");
    expect(wa.map((w) => (w["payload"] as { template: string }).template)).toEqual([
      "grup_ditahan",
      "grup_ditahan",
      "grup_ditahan",
    ]);
    // DITAHAN = sudah ditangani: slot ditutup.
    expect((await q(`SELECT status FROM slot_kirim WHERE id = $1`, [slot]))[0]?.["status"]).toBe(
      "DITUTUP",
    );
  });

  it("InventorySource gagal permanen → DITAHAN STOK_TIDAK_TERKONFIRMASI (tanpa uang bergerak)", async () => {
    const slot = await buatSlot();
    const { grupId } = await buatGrup(slot, [{}, {}, {}]);
    const sekarang = waktuUji();
    await jalankanCutoff(
      opsi(sekarang, {
        stok: buatPortStokCutoff({
          inventory: {
            konfirmasiStok: () =>
              Promise.reject(new InventoryError("KONFLIK_IDEMPOTENSI", "konflik")),
          },
          repo,
          maksUmurDataMenit: 15,
          // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
          sumberStok: "gudang",
          tidur: () => Promise.resolve(),
        }),
      }),
    );
    const [g] = await q(`SELECT status, alasan_status FROM grup WHERE id = $1`, [grupId]);
    expect(g).toMatchObject({ status: "DITAHAN", alasan_status: "STOK_TIDAK_TERKONFIRMASI" });
    expect(await ledgerGrup(grupId)).toBe(0);
  });

  it("tagihan masih terbuka → menunggu J-01 (slot tidak ditutup); setelah final → diproses", async () => {
    const slot = await buatSlot();
    const { grupId, anggota } = await buatGrup(slot, [{}, {}, {}, { status: "MENUNGGU_BAYAR" }]);
    const h1 = await jalankanCutoff(opsi(waktuUji()));
    expect(h1.grup.MENUNGGU_TAGIHAN).toBeGreaterThanOrEqual(1);
    expect(await statusGrup(grupId)).toBe("TAGIHAN_TERBIT");
    expect((await q(`SELECT status FROM slot_kirim WHERE id = $1`, [slot]))[0]?.["status"]).toBe(
      "DIBUKA",
    );
    expect(
      (await q(`SELECT status FROM job_run WHERE kunci = $1`, [`cutoff:${slot}`]))[0]?.["status"],
    ).toBe("BERJALAN");
    // J-01 (T-030) menutup tagihan: kedaluwarsa + dikeluarkan.
    const d = anggota[3];
    await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = $1`, [d?.invoiceId]);
    await q(
      `UPDATE peserta_grup SET status = 'DIKELUARKAN', dikeluarkan_pada = now() WHERE id = $1`,
      [d?.pesertaId],
    );
    await jalankanCutoff(opsi(waktuUji()));
    expect(await statusGrup(grupId)).toBe("HARGA_TERKUNCI");
    expect((await q(`SELECT status FROM slot_kirim WHERE id = $1`, [slot]))[0]?.["status"]).toBe(
      "DITUTUP",
    );
  });

  it("lease dipegang worker lain → slot dilewati; lease habis → diambil alih", async () => {
    const slot = await buatSlot();
    const { grupId } = await buatGrup(slot, [{}, {}, {}]);
    const sekarang = waktuUji();
    expect(await repo.ambilLease(`cutoff:${slot}`, "worker-lain", sekarang, 60_000)).toEqual({
      cursor: null,
    });
    const h = await jalankanCutoff(opsi(sekarang));
    expect(h.slotDilewati).toBeGreaterThanOrEqual(1);
    expect(await statusGrup(grupId)).toBe("TAGIHAN_TERBIT");
    await jalankanCutoff(opsi(new Date(sekarang.getTime() + 61_000)));
    expect(await statusGrup(grupId)).toBe("HARGA_TERKUNCI");
  });

  it("TC-GO-31: paralel: 8 transaksi terapkan + 4 worker (lease habis) serentak → efek tepat sekali", async () => {
    const slot = await buatSlot();
    const grupA = await buatGrup(slot, [{ qty: 2 }, { qty: 2 }, { qty: 2 }]);
    const grupB = await buatGrup(slot, [{ qty: 1 }, { qty: 1 }]); // gagal → refund
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 800 } };
    await selaraskanModalUji(db, [grupA.sj], hargaUji.modalRp);
    const sekarang = waktuUji();
    const eksternal = {
      stok: new Map([[grupA.sku, 1_000_000]]),
      harga: new Map([[grupA.sj, hargaUji]]),
      ppnFaktor: null,
    };
    const hasil = await Promise.all([
      ...Array.from({ length: 8 }, () =>
        repo.terapkan({ grupId: grupA.grupId, eksternal, sekarang }),
      ),
      // Lease negatif = langsung habis: semua worker boleh mengambil alih dan berjalan bersamaan.
      ...Array.from({ length: 4 }, () => jalankanCutoff(opsi(sekarang, { leaseMs: -1_000 }))),
    ]);
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
    const jenisTerapkan = hasil.slice(0, 8).map((h) => (h as { jenis: string }).jenis);
    expect(jenisTerapkan.filter((j) => j === "HARGA_TERKUNCI").length).toBeLessThanOrEqual(1);
    expect(await statusGrup(grupA.grupId)).toBe("HARGA_TERKUNCI");
    expect(await statusGrup(grupB.grupId)).toBe("BATAL");
    // Uang tepat sekali: A = (1 000 − 800) × 2 per peserta; B = refund penuh.
    for (const a of grupA.anggota) {
      expect(await saldo(a.akunId)).toBe(400);
      expect(await jumlahLedger(`selisih:${grupA.grupId}:${a.pesertaId}`)).toBe(1);
    }
    for (const a of grupB.anggota) expect(await saldo(a.akunId)).toBe(1_000);
    expect(await ledgerGrup(grupA.grupId)).toBe(1_200);
    expect(await ledgerGrup(grupB.grupId)).toBe(2_000);
    expect(await outboxGrup(grupA.grupId, "PICKING")).toHaveLength(1);
    expect(await outboxGrup(grupA.grupId, "WA")).toHaveLength(3);
    expect(await outboxGrup(grupB.grupId, "WA")).toHaveLength(2);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE ref_id = ANY($1) AND jenis LIKE 'CUTOFF_%'`,
        [[grupA.grupId, grupB.grupId]],
      ),
    ).toBe(2);
    expect(await cariSelisihSaldo(db)).toEqual([]);
  });

  it("stok dikurangi klaim reservasi AKTIF grup lain di gudang yang sama (CO-06)", async () => {
    const slotLain = await buatSlot();
    // Grup lain, SKU sama, tagihan terbit (reservasi AKTIF 5) — evaluasinya tidak dijalankan di tes ini.
    const lain = await buatGrup(slotLain, [{ qty: 5 }]);
    const slot = await buatSlot();
    const { grupId, sku, sj } = await buatGrup(
      slot,
      [{ qty: 3 }, { qty: 3 }, { qty: 3 }],
      true,
      lain,
    );
    const sekarang = waktuUji();
    panggilanStok = 0;
    stokUji = 11;
    const o = opsi(sekarang);
    const awal = await repo.evaluasi(grupId, sekarang);
    expect(awal.jenis).toBe("BUTUH_EKSTERNAL");
    if (awal.jenis !== "BUTUH_EKSTERNAL") return;
    const stokMentah = await o.stok({
      grupId,
      gudangId: v("gudang"),
      kebutuhan: awal.kebutuhanStok,
      cutOffPada: CUTOFF,
      sekarang,
    });
    stokUji = 1_000_000;
    expect(panggilanStok).toBe(1);
    const stok = stokMentah instanceof Map ? stokMentah : null;
    expect(stok?.get(sku)).toBe(11 - 5);
    await selaraskanModalUji(db, [sj], hargaUji.modalRp);
    const r = await repo.terapkan({
      grupId,
      eksternal: { stok, harga: new Map([[sj, hargaUji]]), ppnFaktor: null },
      sekarang,
    });
    expect(r.jenis).toBe("HARGA_TERKUNCI");
    expect(
      await angka(
        `SELECT COALESCE(SUM(b.qty_teralokasi), 0)::int AS v FROM baris_invoice b
           JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1`,
        [grupId],
      ),
    ).toBe(6);
    // Setelah dikunci, unit teralokasi grup ini (TERPAKAI, belum dipicking) ikut jadi klaim untuk grup lain.
    expect((await repo.klaimStokGrupLain(lain.grupId, v("gudang"), [sku])).get(sku)).toBe(6);
  });

  it("terapkan sebelum cut-off slot → DILEWATI (pagar pemanggilan terlalu awal)", async () => {
    const slot = await satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
       VALUES ($1, DATE '2031-01-01', '09:00', '12:00', '2030-12-31T00:00:00Z') RETURNING id`,
      [v("zona")],
    );
    const { grupId } = await buatGrup(slot, [{}, {}, {}], false);
    expect((await repo.terapkan({ grupId, sekarang: waktuUji() })).jenis).toBe("DILEWATI");
    expect(await statusGrup(grupId)).toBe("AKTIF");
  });

  // ---- Putaran perbaikan 1 (audit keamanan) ----

  it("probe G6: reset status/snapshot ditolak DB; pindah slot + kunci ALOKASI baru → tidak ada refund kedua", async () => {
    const slot = await buatSlot();
    const { grupId, anggota } = await buatGrup(slot, [
      { qty: 3, lunasMenit: 1 },
      { qty: 3, lunasMenit: 2 },
      { qty: 3, lunasMenit: 3 },
    ]);
    stokUji = 5;
    await jalankanCutoff(opsi(waktuUji()));
    stokUji = 1_000_000;
    expect(await statusGrup(grupId)).toBe("HARGA_TERKUNCI");
    const akhir = anggota[2];
    if (!akhir?.barisId) throw new Error("fixture");
    const saldoAwal = await saldo(akhir.akunId);
    const ledgerAwal = await ledgerGrup(grupId);
    expect(saldoAwal).toBe(3_000);
    // Reset dicoba di semua titik → ditolak trigger 0010.
    await expect(
      q(`UPDATE grup SET status = 'TAGIHAN_TERBIT' WHERE id = $1`, [grupId]),
    ).rejects.toThrow(/grup_status_mundur/);
    await expect(
      q(`UPDATE baris_invoice SET qty_teralokasi = NULL, harga_final_rp = NULL WHERE id = $1`, [
        anggota[0]?.barisId,
      ]),
    ).rejects.toThrow(/baris_cutoff_sekali_tulis/);
    await expect(
      q(`UPDATE baris_invoice SET qty_teralokasi = 1 WHERE id = $1`, [akhir.barisId]),
    ).rejects.toThrow(/baris_cutoff_sekali_tulis/);
    await expect(
      q(`UPDATE baris_invoice SET harga_dibayar_rp = harga_dibayar_rp + 1 WHERE id = $1`, [
        akhir.barisId,
      ]),
    ).rejects.toThrow(/baris_snapshot_lunas/);
    await expect(
      q(`UPDATE peserta_grup SET status = 'LUNAS' WHERE grup_id = $1 AND status = 'TERKUNCI'`, [
        grupId,
      ]),
    ).rejects.toThrow(/peserta_status_mundur/);
    // N3: harga terkunci tidak kembali ke DITAHAN / CUT_OFF.
    await expect(
      q(
        `UPDATE grup SET status = 'DITAHAN', ditahan_pada = now(), alasan_status = 'X' WHERE id = $1`,
        [grupId],
      ),
    ).rejects.toThrow(/grup_status_mundur/);
    await expect(q(`UPDATE grup SET status = 'CUT_OFF' WHERE id = $1`, [grupId])).rejects.toThrow(
      /grup_status_mundur/,
    );
    // N1: snapshot baris & reservasi pada invoice LUNAS tetap (probe auditor).
    await expect(
      q(`UPDATE baris_invoice SET level_harga = 'FRANCHISE' WHERE id = $1`, [akhir.barisId]),
    ).rejects.toThrow(/baris_snapshot_lunas/);
    await expect(
      q(`UPDATE baris_invoice SET dibatalkan = true, dibatalkan_alasan = 'DIGANTI' WHERE id = $1`, [
        akhir.barisId,
      ]),
    ).rejects.toThrow(/baris_snapshot_lunas/);
    await expect(
      q(
        `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, nama_snapshot, nilai_rp)
         VALUES ($1, $2, 'BIAYA_ADMIN', 'palsu', 1)`,
        [akhir.invoiceId, akhir.pesertaId],
      ),
    ).rejects.toThrow(/baris_snapshot_final/);
    await expect(q(`DELETE FROM baris_invoice WHERE id = $1`, [akhir.barisId])).rejects.toThrow(
      /reservasi_invoice_final|baris_snapshot_final/,
    );
    await expect(
      q(`DELETE FROM reservasi_stok WHERE baris_invoice_id = $1`, [akhir.barisId]),
    ).rejects.toThrow(/reservasi_invoice_final/);
    await expect(
      q(
        `UPDATE reservasi_stok SET status = 'AKTIF', selesai_pada = NULL WHERE baris_invoice_id = $1`,
        [akhir.barisId],
      ),
    ).rejects.toThrow(/reservasi_status_mundur/);
    // Pindah slot (mis. F-21) lalu cut-off slot baru: grup sudah terkunci → dilewati.
    const slotBaru = await buatSlot();
    // T-039 (0016): pindah slot hanya bila slot asal DIBATALKAN (trigger grup_pindah_slot).
    await expect(
      q(`UPDATE grup SET slot_kirim_id = $2 WHERE id = $1`, [grupId, slotBaru]),
    ).rejects.toThrow(/grup_pindah_slot/);
    await q(
      `UPDATE slot_kirim SET status = 'DIBATALKAN' WHERE id = (SELECT slot_kirim_id FROM grup WHERE id = $1)`,
      [grupId],
    );
    await q(`UPDATE grup SET slot_kirim_id = $2 WHERE id = $1`, [grupId, slotBaru]);
    await jalankanCutoff(opsi(waktuUji()));
    // Kunci ALOKASI baru (cutoff:{slotBaru}) untuk baris yang sama → pagar Σ per baris menolak.
    await expect(
      db.transaction((tx) =>
        kredit(tx, {
          akunId: akhir.akunId,
          jumlahRp: 3_000,
          sumber: {
            jenis: "REFUND",
            alasan: "ALOKASI",
            barisInvoiceId: akhir.barisId ?? "",
            jobCutoffId: `cutoff:${slotBaru}`,
          },
        }),
      ),
    ).rejects.toThrow(/melebihi/i);
    // Baris yang baru sebagian direfund (masih ada ruang di invoice & baris): ALOKASI kedua dari slot lain
    // tetap ditolak karena maksimal satu entri ALOKASI per baris (N2).
    const tengah = anggota[1];
    if (!tengah?.barisId) throw new Error("fixture");
    await expect(
      db.transaction((tx) =>
        kredit(tx, {
          akunId: tengah.akunId,
          jumlahRp: 1,
          sumber: {
            jenis: "REFUND",
            alasan: "ALOKASI",
            barisInvoiceId: tengah.barisId ?? "",
            jobCutoffId: `cutoff:${slotBaru}`,
          },
        }),
      ),
    ).rejects.toThrow(/alokasi baris sudah ada/i);
    // STOK_HABIS atas baris yang sudah direfund penuh lewat ALOKASI → melebihi nilai baris.
    await expect(
      db.transaction((tx) =>
        kredit(tx, {
          akunId: akhir.akunId,
          jumlahRp: 1,
          sumber: { jenis: "REFUND", alasan: "STOK_HABIS", barisInvoiceId: akhir.barisId ?? "" },
        }),
      ),
    ).rejects.toThrow(/melebihi/i);
    // Indeks unik DB (lapis terakhir): ALOKASI kedua untuk baris yang sama ditolak walau kode dilewati.
    await expect(
      q(
        `INSERT INTO ledger_saldo (akun_id, jumlah_rp, jenis, referensi_jenis, referensi_id, invoice_id,
           kunci_idempotensi, saldo_sesudah_rp)
         VALUES ($1, 1, 'REFUND', 'BARIS_INVOICE', $2, $3, $4, $5)`,
        [
          akhir.akunId,
          akhir.barisId,
          akhir.invoiceId,
          `refund:${akhir.barisId}:ALOKASI:cutoff:${slotBaru}`,
          saldoAwal + 1,
        ],
      ),
    ).rejects.toThrow(/ledger_refund_alokasi_satu_per_baris_uk/);
    expect(await saldo(akhir.akunId)).toBe(saldoAwal);
    expect(await ledgerGrup(grupId)).toBe(ledgerAwal);
  });

  it("total_rp invoice di atas batas aman → DITAHAN DATA_TIDAK_KONSISTEN + tinjauan (bukan GALAT berulang)", async () => {
    const slot = await buatSlot();
    const { grupId } = await buatGrup(slot, [{}, {}, { hargaBesar: "9007199254740993" }]);
    const h = await jalankanCutoff(opsi(waktuUji()));
    expect(h.grup.GALAT ?? 0).toBe(0);
    const [g] = await q(`SELECT status, alasan_status FROM grup WHERE id = $1`, [grupId]);
    expect(g).toMatchObject({ status: "DITAHAN", alasan_status: "DATA_TIDAK_KONSISTEN" });
    expect(await ledgerGrup(grupId)).toBe(0);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM antrean_tinjauan WHERE jenis = 'GRUP_DITAHAN' AND entitas_id = $1`,
        [grupId],
      ),
    ).toBe(1);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'CUTOFF_DITAHAN_GALAT' AND ref_id = $1`,
        [grupId],
      ),
    ).toBe(1);
  });

  it("kursor: batasGrup=2, dua grup macet di depan → grup siap diproses putaran berikutnya", async () => {
    const slot = await buatSlot();
    const macet1 = await buatGrup(slot, [{}, {}, {}, { status: "MENUNGGU_BAYAR" }]);
    const macet2 = await buatGrup(slot, [{}, {}, {}, { status: "MENUNGGU_BAYAR" }]);
    const siap = await buatGrup(slot, [{}, {}, {}]);
    expect(macet1.grupId < siap.grupId && macet2.grupId < siap.grupId).toBe(true);
    await jalankanCutoff(opsi(waktuUji(), { batasGrup: 2 }));
    expect(await statusGrup(siap.grupId)).toBe("TAGIHAN_TERBIT");
    await jalankanCutoff(opsi(waktuUji(), { batasGrup: 2 }));
    expect(await statusGrup(siap.grupId)).toBe("HARGA_TERKUNCI");
    expect(await statusGrup(macet1.grupId)).toBe("TAGIHAN_TERBIT");
    expect((await q(`SELECT status FROM slot_kirim WHERE id = $1`, [slot]))[0]?.["status"]).toBe(
      "DIBUKA",
    );
  });

  it("stok basi A/B: A dikonfirmasi → rollback → B mengunci 6 lalu keluar klaim → A ulang dapat 4, bukan 10", async () => {
    // Inventory palsu yang meniru penyimpan idempotensi adapter: kunci sama → hasil pertama.
    let stokLive = 10;
    const tersimpan = new Map<string, { qty: number; dataPada: string }>();
    const kunciDipakai: string[] = [];
    let waktuPanggil = new Date();
    const port = buatPortStokCutoff({
      inventory: {
        konfirmasiStok: (r) => {
          kunciDipakai.push(r.kunciIdempotensi);
          const ada = tersimpan.get(r.kunciIdempotensi) ?? {
            qty: stokLive,
            dataPada: waktuPanggil.toISOString(),
          };
          tersimpan.set(r.kunciIdempotensi, ada);
          return Promise.resolve({
            grupId: r.grupId,
            skuId: r.skuId,
            qtyTersedia: ada.qty,
            dataPada: ada.dataPada,
          });
        },
      },
      repo,
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
    });
    const slotA = await buatSlot();
    const A = await buatGrup(slotA, [{ qty: 3 }, { qty: 3 }, { qty: 3 }]);
    const slotB = await buatSlot();
    // B memakai SKU yang sama dengan A (reservasi AKTIF 6).
    const B = await buatGrup(slotB, [{ qty: 2 }, { qty: 2 }, { qty: 2 }], true, A);
    const tA1 = waktuUji();
    waktuPanggil = tA1;
    const evA = await repo.evaluasi(A.grupId, tA1);
    if (evA.jenis !== "BUTUH_EKSTERNAL") throw new Error(evA.jenis);
    const konfA = { grupId: A.grupId, gudangId: v("gudang"), kebutuhan: evA.kebutuhanStok };
    const nilai = (x: unknown) => (x instanceof Map ? (x as Map<string, number>).get(A.sku) : x);
    // A: 10 − klaim B (AKTIF 6) = 4 → lalu "rollback" (tidak diterapkan).
    expect(nilai(await port({ ...konfA, cutOffPada: CUTOFF, sekarang: tA1 }))).toBe(4);
    // B mengunci 6, lalu dipicking: DIPROSES → keluar dari klaim; stok riil kini 4.
    await selaraskanModalUji(db, [A.sj], hargaUji.modalRp);
    const rB = await repo.terapkan({
      grupId: B.grupId,
      eksternal: {
        stok: new Map([[A.sku, 6]]),
        harga: new Map([[A.sj, hargaUji]]),
        ppnFaktor: null,
      },
      sekarang: tA1,
    });
    expect(rB.jenis).toBe("HARGA_TERKUNCI");
    await q(`UPDATE grup SET status = 'DIPROSES' WHERE id = $1`, [B.grupId]);
    stokLive = 4;
    // Kunci lama (menit yang sama) memakai hasil tersimpan 10 − klaim 0 = 10: inilah bahayanya …
    expect(nilai(await port({ ...konfA, cutOffPada: CUTOFF, sekarang: tA1 }))).toBe(10);
    // … sehingga putaran berikutnya WAJIB memakai kunci baru → stok riil 4.
    const tA2 = new Date(tA1.getTime() + 60_000);
    waktuPanggil = tA2;
    const a2 = await port({ ...konfA, cutOffPada: CUTOFF, sekarang: tA2 });
    expect(nilai(a2)).toBe(4);
    expect(new Set(kunciDipakai).size).toBe(2);
    // Di menit yang sama hasil tersimpan (≤ 60 dtk) boleh dipakai ulang (dua worker → satu konfirmasi).
    expect(
      await port({ ...konfA, cutOffPada: CUTOFF, sekarang: new Date(tA2.getTime() + 59_000) }),
    ).toBeInstanceOf(Map);
    const rA = await repo.terapkan({
      grupId: A.grupId,
      eksternal: {
        stok: a2 instanceof Map ? a2 : null,
        harga: new Map([[A.sj, hargaUji]]),
        ppnFaktor: null,
      },
      sekarang: tA2,
    });
    expect(rA.jenis).toBe("HARGA_TERKUNCI");
    expect(
      await angka(
        `SELECT COALESCE(SUM(b.qty_teralokasi), 0)::int AS v FROM baris_invoice b
           JOIN invoice i ON i.id = b.invoice_id WHERE i.grup_id = $1`,
        [A.grupId],
      ),
    ).toBe(4);
  });

  it("N2: STOK_HABIS setelah cut-off dibatasi T' (selisih ikut dihitung), bukan D·a − P_a", async () => {
    const slot = await buatSlot();
    // Biaya admin membuat total invoice > nilai barang: pagar per invoice saja tidak cukup.
    const { grupId, anggota } = await buatGrup(slot, [
      { qty: 2, admin: 500 },
      { qty: 2 },
      { qty: 2 },
    ]);
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 900 } };
    await jalankanCutoff(opsi(waktuUji()));
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
    expect(await statusGrup(grupId)).toBe("HARGA_TERKUNCI");
    const a = anggota[0];
    if (!a?.barisId) throw new Error("fixture");
    expect(await saldo(a.akunId)).toBe(200);
    const stokHabis = (jumlahRp: number) =>
      db.transaction((tx) =>
        kredit(tx, {
          akunId: a.akunId,
          jumlahRp,
          sumber: { jenis: "REFUND", alasan: "STOK_HABIS", barisInvoiceId: a.barisId ?? "" },
        }),
      );
    // D·a − P_a = 2 000 → bersama selisih 200 melebihi nilai barang peserta (2 000).
    await expect(stokHabis(2_000)).rejects.toThrow(/melebihi nilai barang peserta/);
    // T' = 1 800 (yang benar-benar menjadi kewajiban) diterima; total kembali = nilai dibayar.
    const r = await stokHabis(1_800);
    expect(r.ok).toBe(true);
    expect(await saldo(a.akunId)).toBe(2_000);
    // Kunci STOK_HABIS sama dengan nominal lain → ditolak (KUNCI_BENTROK); tidak ada kredit tambahan.
    await expect(stokHabis(1)).rejects.toThrow();
    expect(await saldo(a.akunId)).toBe(2_000);
  });

  it("G4 dengan peserta DANA_DITAHAN (B-13.2/TC-GO-48) → BATAL + refund yang lain, bukan DITAHAN", async () => {
    const slot = await buatSlot();
    const { grupId, anggota } = await buatGrup(slot, [{}, {}, { status: "DANA_DITAHAN" }]);
    await jalankanCutoff(opsi(waktuUji()));
    const [g] = await q(`SELECT status, alasan_status FROM grup WHERE id = $1`, [grupId]);
    expect(g).toMatchObject({ status: "BATAL", alasan_status: "KURANG_AKUN_LUNAS" });
    expect(await saldo(anggota[0]?.akunId ?? "")).toBe(1_000);
    expect(await saldo(anggota[1]?.akunId ?? "")).toBe(1_000);
    // Dana peserta DANA_DITAHAN tetap ditahan (tidak dikredit otomatis).
    expect(await saldo(anggota[2]?.akunId ?? "")).toBe(0);
    expect(
      (await q(`SELECT status FROM peserta_grup WHERE id = $1`, [anggota[2]?.pesertaId]))[0]?.[
        "status"
      ],
    ).toBe("DANA_DITAHAN");
    // N3: DANA_DITAHAN tidak bisa kembali ke LUNAS (hanya ke DIREFUND lewat admin, F-10).
    await expect(
      q(`UPDATE peserta_grup SET status = 'LUNAS' WHERE id = $1`, [anggota[2]?.pesertaId]),
    ).rejects.toThrow(/peserta_status_mundur/);
  });

  it("InventorySource sementara gagal → dicoba tiap putaran; ke-5 → DITAHAN STOK_TIDAK_TERKONFIRMASI", async () => {
    const slot = await buatSlot();
    const { grupId } = await buatGrup(slot, [{}, {}, {}]);
    const gagal = buatPortStokCutoff({
      inventory: {
        konfirmasiStok: () =>
          Promise.reject(new InventoryError("SUMBER_TIDAK_TERJANGKAU", "tidak terjangkau")),
      },
      repo,
      maksUmurDataMenit: 15,
      // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
      sumberStok: "gudang",
    });
    for (let i = 0; i < 4; i++) {
      await jalankanCutoff(opsi(waktuUji(), { stok: gagal }));
      expect(await statusGrup(grupId)).toBe("TAGIHAN_TERBIT");
    }
    await jalankanCutoff(opsi(waktuUji(), { stok: gagal }));
    const [g] = await q(`SELECT status, alasan_status FROM grup WHERE id = $1`, [grupId]);
    expect(g).toMatchObject({ status: "DITAHAN", alasan_status: "STOK_TIDAK_TERKONFIRMASI" });
    expect(await ledgerGrup(grupId)).toBe(0);
  });

  it("galat berulang (transisi baris tak cocok) → setelah 5 putaran DITAHAN DATA_TIDAK_KONSISTEN + tinjauan", async () => {
    const slot = await buatSlot();
    const { grupId, anggota } = await buatGrup(slot, [{}, {}, {}]);
    // Kolom cut-off satu baris sudah terisi (data rusak) → UPDATE bersyarat 0 baris → galat.
    await q(`UPDATE baris_invoice SET qty_teralokasi = 1 WHERE id = $1`, [anggota[0]?.barisId]);
    for (let i = 0; i < 4; i++) {
      const h = await jalankanCutoff(opsi(waktuUji()));
      expect(h.grup.GALAT).toBeGreaterThanOrEqual(1);
      expect(await statusGrup(grupId)).toBe("TAGIHAN_TERBIT");
    }
    await jalankanCutoff(opsi(waktuUji()));
    const [g] = await q(`SELECT status, alasan_status FROM grup WHERE id = $1`, [grupId]);
    expect(g).toMatchObject({ status: "DITAHAN", alasan_status: "DATA_TIDAK_KONSISTEN" });
    expect(await ledgerGrup(grupId)).toBe(0);
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM antrean_tinjauan WHERE jenis = 'GRUP_DITAHAN' AND entitas_id = $1`,
        [grupId],
      ),
    ).toBe(1);
  });

  // ---- Putaran perbaikan 3 (audit keamanan R1, R2, K-29) ----

  it("R1: baris tidak bisa dipindah dari invoice DITERBITKAN ke invoice LUNAS", async () => {
    const slot = await buatSlot();
    const { anggota } = await buatGrup(slot, [{}, {}, {}, { status: "MENUNGGU_BAYAR" }]);
    const lunas = anggota[0];
    const terbuka = anggota[3];
    await expect(
      q(`UPDATE baris_invoice SET invoice_id = $2, peserta_id = $3 WHERE id = $1`, [
        terbuka?.barisId,
        lunas?.invoiceId,
        lunas?.pesertaId,
      ]),
    ).rejects.toThrow(/baris_snapshot_final/);
    await expect(
      q(`UPDATE reservasi_stok SET baris_invoice_id = $2 WHERE baris_invoice_id = $1`, [
        terbuka?.barisId,
        lunas?.barisId,
      ]),
    ).rejects.toThrow(/reservasi_invoice_final/);
  });

  it("R1: INSERT baris yang bersaing dengan transisi LUNAS menunggu kunci lalu ditolak", async () => {
    const slot = await buatSlot();
    const { anggota, sj } = await buatGrup(slot, [{}, {}, {}, { status: "MENUNGGU_BAYAR" }]);
    const t = anggota[3];
    if (!t?.invoiceId) throw new Error("fixture");
    const dbA = buatDb(urlUji);
    const dbB = buatDb(urlUji);
    const a = await dbA.$client.connect();
    const b = await dbB.$client.connect();
    try {
      await a.query("BEGIN");
      await a.query(`UPDATE invoice SET status = 'LUNAS', lunas_pada = now() WHERE id = $1`, [
        t.invoiceId,
      ]);
      let selesai = false;
      const sisip = b
        .query(
          `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
             level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
           VALUES ($1, $2, 'BARANG', $3, 'palsu', 1, 'MITRA_GROSIR', 5, 1, 'v', true, 1, 1, 5)`,
          [t.invoiceId, t.pesertaId, sj],
        )
        .finally(() => {
          selesai = true;
        });
      // Tangkap hasil sejak awal: penolakan bisa terjadi tepat setelah COMMIT, sebelum `await`
      // berikutnya memasang handler → "Unhandled Rejection" yang menggagalkan CI.
      const hasilSisip = sisip.then(
        () => null,
        (e: unknown) => e,
      );
      await tidur(200);
      // Masih menunggu kunci FOR SHARE (transaksi A memegang FOR NO KEY UPDATE atas invoice).
      expect(selesai).toBe(false);
      await a.query("COMMIT");
      const galat = await hasilSisip;
      expect(galat).toBeInstanceOf(Error);
      expect((galat as Error).message).toMatch(/baris_snapshot_final/);
    } finally {
      a.release();
      b.release();
      await tutupDb(dbA);
      await tutupDb(dbB);
    }
    expect(
      await angka(`SELECT count(*)::int AS v FROM baris_invoice WHERE invoice_id = $1`, [
        t.invoiceId,
      ]),
    ).toBe(1);
  });

  it("R2: invoice LUNAS & invoice_peserta tetap; SELISIH tanpa baris BARANG / tautan nonaktif ditolak", async () => {
    const slot = await buatSlot();
    const { grupId, anggota } = await buatGrup(slot, [{}, {}, {}, { status: "MENUNGGU_BAYAR" }]);
    const a = anggota[0];
    const t = anggota[3];
    if (!a?.invoiceId || !t?.invoiceId) throw new Error("fixture");
    for (const set of [
      `total_rp = total_rp + 1, subtotal_barang_rp = subtotal_barang_rp + 1, sisa_bayar_rp = sisa_bayar_rp + 1`,
      `pembayar_akun_id = '${t.akunId}'`,
      `lunas_pada = lunas_pada + interval '1 minute'`,
    ]) {
      await expect(q(`UPDATE invoice SET ${set} WHERE id = $1`, [a.invoiceId])).rejects.toThrow(
        /invoice_lunas_tetap/,
      );
    }
    await expect(
      q(`UPDATE invoice_peserta SET aktif = false WHERE invoice_id = $1`, [a.invoiceId]),
    ).rejects.toThrow(/invoice_peserta_tetap/);
    await expect(
      q(`DELETE FROM invoice_peserta WHERE invoice_id = $1`, [a.invoiceId]),
    ).rejects.toThrow(/invoice_peserta_tetap/);
    await expect(
      q(
        `INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id, aktif) VALUES ($1, $2, $3, false)`,
        [a.invoiceId, t.pesertaId, grupId],
      ),
    ).rejects.toThrow(/invoice_peserta_tetap/);
    const selisih = (pesertaId: string, invoiceId: string, akunId: string) =>
      db.transaction((tx) =>
        kredit(tx, {
          akunId,
          jumlahRp: 1,
          sumber: { jenis: "SELISIH_HARGA", invoiceId, grupId, pesertaId },
        }),
      );
    // Tautan nonaktif: peserta t dinonaktifkan dari invoicenya SELAGI terbuka, lalu invoice lunas.
    await q(`UPDATE invoice_peserta SET aktif = false WHERE invoice_id = $1`, [t.invoiceId]);
    await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = now() WHERE id = $1`, [t.invoiceId]);
    await expect(selisih(t.pesertaId, t.invoiceId, t.akunId)).rejects.toThrow(
      /tidak termasuk invoice/,
    );
    // Peserta dengan tautan AKTIF tetapi tanpa baris BARANG di invoice ini (hanya biaya admin) → ditolak.
    const inv2 = await satu(
      `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
         subtotal_barang_rp, biaya_admin_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
       VALUES ($1, $2, $3, now(), 60, now() + interval '60 minutes', 0, 500, 500, 0, 500) RETURNING id`,
      [`INV-${hex()}`, grupId, t.akunId],
    );
    await q(`INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`, [
      inv2,
      t.pesertaId,
      grupId,
    ]);
    await q(
      `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, nama_snapshot, nilai_rp)
       VALUES ($1, $2, 'BIAYA_ADMIN', 'Biaya admin', 500)`,
      [inv2, t.pesertaId],
    );
    await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = now() WHERE id = $1`, [inv2]);
    await expect(selisih(t.pesertaId, inv2, t.akunId)).rejects.toThrow(/tidak punya baris barang/);
    expect(await saldo(t.akunId)).toBe(0);
  });

  it("K-29: tandai baris batal lalu refund STOK_HABIS dalam satu transaksi → OK, tetap ≤ yang dibayar", async () => {
    const slot = await buatSlot();
    const { anggota } = await buatGrup(slot, [{ qty: 2 }, {}, {}]);
    const a = anggota[0];
    if (!a?.barisId) throw new Error("fixture");
    const r = await db.transaction(async (tx) => {
      await tx.execute(
        `UPDATE baris_invoice SET dibatalkan = true, dibatalkan_alasan = 'STOK_HABIS' WHERE id = '${a.barisId ?? ""}'`,
      );
      return kredit(tx, {
        akunId: a.akunId,
        jumlahRp: 2_000,
        sumber: { jenis: "REFUND", alasan: "STOK_HABIS", barisInvoiceId: a.barisId ?? "" },
      });
    });
    expect(r.ok).toBe(true);
    expect(await saldo(a.akunId)).toBe(2_000);
    // Refund lain atas baris yang sama melebihi D·q − P → ditolak.
    await expect(
      db.transaction((tx) =>
        kredit(tx, {
          akunId: a.akunId,
          jumlahRp: 1,
          sumber: {
            jenis: "REFUND",
            alasan: "ALOKASI",
            barisInvoiceId: a.barisId ?? "",
            jobCutoffId: `cutoff:${slot}`,
          },
        }),
      ),
    ).rejects.toThrow(/melebihi/i);
    // Pembatalan selain bentuk K-29 (mis. dibuka lagi) tetap ditolak.
    await expect(
      q(`UPDATE baris_invoice SET dibatalkan = false, dibatalkan_alasan = NULL WHERE id = $1`, [
        a.barisId,
      ]),
    ).rejects.toThrow(/baris_snapshot_lunas/);
    expect(await saldo(a.akunId)).toBe(2_000);
  });

  // ---- T-070: CO-05 (kunci harga per peserta), L-02 (akun DIHAPUS), BS-02, O-13/PK-14 ----

  const buatAdminUji = async (k: string) =>
    satu(`INSERT INTO admin (nama, nomor_hp_e164) VALUES ($1, $2) RETURNING id`, [
      `Admin ${k}`,
      `+6281370${String(nomorHp++).slice(-6)}`,
    ]);
  const logAdmin = (adminId: string, izinKode: string) => ({
    adminId,
    izinKode,
    ipHmac: null,
    alasan: "akun aktif kembali, dana dilepas",
  });
  const versiTinjauan = async (tid: string) =>
    String(
      (await q(`SELECT versi::text AS v FROM antrean_tinjauan WHERE id = $1`, [tid]))[0]?.["v"],
    );

  it("CO-05: peserta beku tidak menahan grup — harga dikunci, kredit peserta beku DITAHAN, barang tetap dipicking; lepas four-eyes setelah AKTIF memakai kunci asli", async () => {
    const slot = await buatSlot();
    const g = await buatGrup(slot, [{}, {}, {}, {}]);
    const [a, b, c, d] = g.anggota;
    if (!a || !b || !c || !d) throw new Error("fixture");
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      d.akunId,
    ]);
    hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 900 } };
    try {
      await jalankanCutoff(opsi(waktuUji()));
    } finally {
      hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
    }
    expect(await statusGrup(g.grupId)).toBe("HARGA_TERKUNCI");
    for (const x of [a, b, c]) expect(await saldo(x.akunId)).toBe(100);
    expect(await saldo(d.akunId)).toBe(0);
    expect(await jumlahLedger(`selisih:${g.grupId}:${d.pesertaId}`)).toBe(0);
    const [pd] = await q(
      `SELECT status, dana_ditahan, kredit_tertahan_rp::int AS k FROM peserta_grup WHERE id = $1`,
      [d.pesertaId],
    );
    expect(pd).toEqual({ status: "TERKUNCI", dana_ditahan: true, k: 100 });
    expect(
      await q(
        `SELECT jenis, jumlah_rp::int AS j, kode_tolak, dilepas_pada FROM kredit_tertahan WHERE peserta_id = $1`,
        [d.pesertaId],
      ),
    ).toEqual([
      { jenis: "SELISIH_HARGA", j: 100, kode_tolak: "AKUN_DIBEKUKAN", dilepas_pada: null },
    ]);
    const [tin] = await q(
      `SELECT id, data FROM antrean_tinjauan WHERE jenis = 'DANA_DITAHAN' AND entitas_id = $1`,
      [d.pesertaId],
    );
    expect(tin?.["data"]).toMatchObject({
      alasan: "CUTOFF",
      kode: "AKUN_DIBEKUKAN",
      jumlahRp: 100,
    });
    // F-10: barang tetap dikirim (picking memuat peserta beku); akun beku tanpa WA.
    const [pk] = await outboxGrup(g.grupId, "PICKING");
    const payload = permintaanPickingSchema.parse(pk?.["payload"]);
    expect(payload.baris.map((x) => x.anggotaId)).toContain(d.pesertaId);
    const wa = await outboxGrup(g.grupId, "WA");
    expect(wa.map((w) => (w["payload"] as { akunId: string }).akunId)).not.toContain(d.akunId);
    expect(wa).toHaveLength(3);

    // Pelepasan: akun masih beku → ditolak (AG-03); setelah AKTIF → four-eyes, kunci ledger ASLI.
    const ops = buatRepoOperasiPembayaran(db);
    const [adm1, adm2] = [await buatAdminUji("C1"), await buatAdminUji("C2")];
    const tid = String(tin?.["id"]);
    await expect(
      ops.ajukan({
        tinjauanId: tid,
        versiSebelum: await versiTinjauan(tid),
        tindakan: "LEPAS_DANA",
        log: logAdmin(adm1, "dana.lepas_ajukan"),
      }),
    ).rejects.toThrow(/belum AKTIF/);
    await q(`UPDATE akun SET status = 'AKTIF', dibekukan_alasan = NULL WHERE id = $1`, [d.akunId]);
    const aju = await ops.ajukan({
      tinjauanId: tid,
      versiSebelum: await versiTinjauan(tid),
      tindakan: "LEPAS_DANA",
      log: logAdmin(adm1, "dana.lepas_ajukan"),
    });
    expect(aju.jumlahSaldoRp).toBe(100);
    // Akun dibekukan lagi di antara ajukan & putuskan → putuskan ditolak (dibaca ulang di bawah kunci).
    await q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`, [
      d.akunId,
    ]);
    const putus = () =>
      ops.putuskan({
        tinjauanId: tid,
        kelompok: "LEPAS_DANA",
        pengajuanId: aju.pengajuanId,
        versiSebelum: aju.versi,
        setuju: true,
        log: logAdmin(adm2, "dana.lepas_setujui"),
      });
    await expect(putus()).rejects.toThrow(/belum AKTIF/);
    await q(`UPDATE akun SET status = 'AKTIF', dibekukan_alasan = NULL WHERE id = $1`, [d.akunId]);
    // Dua persetujuan serentak → kredit tepat sekali.
    const hasilPutus = await Promise.allSettled([putus(), putus()]);
    expect(hasilPutus.filter((r) => r.status === "fulfilled").length).toBe(1);
    expect(await saldo(d.akunId)).toBe(100);
    expect(await jumlahLedger(`selisih:${g.grupId}:${d.pesertaId}`)).toBe(1);
    expect(
      (
        await q(
          `SELECT status, dana_ditahan, kredit_tertahan_rp::int AS k FROM peserta_grup WHERE id = $1`,
          [d.pesertaId],
        )
      )[0],
    ).toEqual({ status: "TERKUNCI", dana_ditahan: false, k: 0 });
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM kredit_tertahan WHERE peserta_id = $1 AND dilepas_pada IS NOT NULL`,
        [d.pesertaId],
      ),
    ).toBe(1);
    // Rincian tidak bisa dihapus / dilepas dua kali (trigger 0035).
    await expect(
      q(`DELETE FROM kredit_tertahan WHERE peserta_id = $1`, [d.pesertaId]),
    ).rejects.toThrow(/kredit_tertahan/);
    await expect(
      q(`UPDATE kredit_tertahan SET dilepas_pada = now() WHERE peserta_id = $1`, [d.pesertaId]),
    ).rejects.toThrow(/kredit_tertahan/);
    expect(await cariSelisihSaldo(db)).toEqual([]);
  });

  it("L-02 + BS-02 + O-13: pembayar DIHAPUS & tidak kebagian stok (A8) → DANA_DITAHAN (bukan galat), penanggungan ongkir tercatat, status 'tidak kebagian stok'", async () => {
    const slot = await buatSlot();
    const g = await buatGrup(slot, [
      { lunasMenit: 0 },
      { lunasMenit: 1 },
      { lunasMenit: 2 },
      { lunasMenit: 3, admin: 300, ongkir: 500 },
    ]);
    const [, , , d] = g.anggota;
    if (!d) throw new Error("fixture");
    await q(`UPDATE akun SET status = 'DIHAPUS' WHERE id = $1`, [d.akunId]);
    stokUji = 3;
    try {
      await jalankanCutoff(opsi(waktuUji()));
    } finally {
      stokUji = 1_000_000;
    }
    expect(await statusGrup(g.grupId)).toBe("HARGA_TERKUNCI");
    const [pd] = await q(
      `SELECT status, dana_ditahan, kredit_tertahan_rp::int AS k FROM peserta_grup WHERE id = $1`,
      [d.pesertaId],
    );
    expect(pd).toEqual({ status: "DANA_DITAHAN", dana_ditahan: true, k: 1_000 + 500 + 300 });
    expect(
      await q(
        `SELECT jenis, jumlah_rp::int AS j, kode_tolak FROM kredit_tertahan WHERE peserta_id = $1 ORDER BY jenis`,
        [d.pesertaId],
      ),
    ).toEqual([
      { jenis: "REFUND_ALOKASI", j: 1_000, kode_tolak: "AKUN_TIDAK_AKTIF" },
      { jenis: "REFUND_BIAYA_ADMIN_A8", j: 300, kode_tolak: "AKUN_TIDAK_AKTIF" },
      { jenis: "REFUND_ONGKIR", j: 500, kode_tolak: "AKUN_TIDAK_AKTIF" },
    ]);
    expect(
      await angka(`SELECT count(*)::int AS v FROM ledger_saldo WHERE akun_id = $1`, [d.akunId]),
    ).toBe(0);
    expect(
      await q(
        `SELECT alasan, peserta_id, nilai_rp::int AS n, kunci_idempotensi AS k FROM penanggungan_ongkir WHERE grup_id = $1`,
        [g.grupId],
      ),
    ).toEqual([
      {
        alasan: "ALOKASI_PARSIAL",
        peserta_id: d.pesertaId,
        n: 500,
        k: `tanggung:${g.grupId}:ALOKASI_PARSIAL:${d.pesertaId}`,
      },
    ]);
    // Append-only.
    await expect(
      q(`UPDATE penanggungan_ongkir SET nilai_rp = 0 WHERE grup_id = $1`, [g.grupId]),
    ).rejects.toThrow(/append-only/);
    // BS-02: repo status pesanan menandai "tidak kebagian stok" (grup tetap jalan).
    const det = await buatRepoStatusPesanan(db).detail(d.akunId, d.pesertaId);
    expect(det?.tidakKebagianStok).toBe(true);
    const lain = await buatRepoStatusPesanan(db).detail(
      g.anggota[0]?.akunId ?? "",
      g.anggota[0]?.pesertaId ?? "",
    );
    expect(lain?.tidakKebagianStok).toBe(false);
    expect(await cariSelisihSaldo(db)).toEqual([]);
  });

  it("CO-05 konkurensi: pembekuan akun serentak dengan cut-off → kredit tepat salah satu (ledger ATAU ditahan), tidak pernah keduanya/hilang", async () => {
    for (let putaran = 0; putaran < 4; putaran++) {
      const slot = await buatSlot();
      const g = await buatGrup(slot, [{}, {}, {}, {}]);
      const d = g.anggota[3];
      if (!d) throw new Error("fixture");
      hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 900 } };
      const sekarang = waktuUji();
      try {
        await Promise.all([
          jalankanCutoff(opsi(sekarang, { leaseMs: -1_000 })),
          jalankanCutoff(opsi(sekarang, { leaseMs: -1_000 })),
          (async () => {
            await tidur(putaran * 3);
            await q(
              `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'uji' WHERE id = $1`,
              [d.akunId],
            );
          })(),
        ]);
      } finally {
        hargaUji = { modalRp: 500, hargaPerLevel: { MITRA_GROSIR: 1_000 } };
      }
      expect(await statusGrup(g.grupId)).toBe("HARGA_TERKUNCI");
      const diLedger = await jumlahLedger(`selisih:${g.grupId}:${d.pesertaId}`);
      const ditahan = await angka(
        `SELECT count(*)::int AS v FROM kredit_tertahan WHERE peserta_id = $1`,
        [d.pesertaId],
      );
      expect(diLedger + ditahan).toBe(1);
      expect(await saldo(d.akunId)).toBe(diLedger === 1 ? 100 : 0);
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM antrean_tinjauan WHERE jenis = 'DANA_DITAHAN' AND entitas_id = $1`,
          [d.pesertaId],
        ),
      ).toBe(ditahan);
      expect(await outboxGrup(g.grupId, "PICKING")).toHaveLength(1);
    }
    expect(await cariSelisihSaldo(db)).toEqual([]);
  });

  it("TC-MG-038 / T-078a S-02 (ujung ke ujung, mode gudang): gudang dinonaktifkan paksa dengan grup bertagihan → cut-off memakai stok nyata Gudang → alokasi penuh, tanpa refund", async () => {
    const mock = await mulaiMockGudang();
    try {
      const slot = await buatSlot();
      const g = await buatGrup(slot, [{ qty: 2 }, { qty: 1 }, { qty: 1 }]);
      const sumber = `G-S02-${hex()}`;
      await q(`INSERT INTO pemetaan_sku_sumber (sku_id, sku_sumber_id) VALUES ($1, $2)`, [
        g.sku,
        sumber,
      ]);
      mock.stok = [
        {
          skuId: sumber,
          lokasi: "g-cutoff",
          tersedia: 100,
          satuan: "pcs",
          dataPada: "2026-11-26T05:00:00+07:00",
        },
      ];
      // Z-03 --paksa: gudang nonaktif, grup tetap menempel (K1/K2).
      await q(`UPDATE gudang SET aktif = false WHERE id = $1`, [v("gudang")]);
      const inventory = new GudangApiInventory({
        klien: { baseUrl: mock.url, ambilToken: () => mock.token, izinkanHttpLokalUntukTes: true },
        pemetaan: buatPemetaanSumberPg(db),
        idempotensi: buatPenyimpanIdempotensiPg(db),
        retry: { tidur: () => Promise.resolve() },
      });
      const ledgerAwal = await ledgerGrup(g.grupId);
      await jalankanCutoff(
        opsi(waktuUji(), {
          stok: buatPortStokCutoff({
            inventory,
            repo,
            // Data mock bertanggal tetap; batas umur dilonggarkan khusus tes ini (bukan angka bisnis).
            maksUmurDataMenit: 10_000_000,
            sumberStok: "gudang",
            tidur: () => Promise.resolve(),
          }),
        }),
      );
      // Sebelum T-078a: lokasiKeSumber(gudang nonaktif) = null → stok 0 → alokasi 0 → refund semua peserta.
      expect(await statusGrup(g.grupId)).toBe("HARGA_TERKUNCI");
      const baris = await q(
        `SELECT b.qty, b.qty_teralokasi FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
          WHERE i.grup_id = $1 AND b.jenis = 'BARANG'`,
        [g.grupId],
      );
      expect(baris.length).toBe(3);
      for (const b of baris) expect(b["qty_teralokasi"]).toBe(b["qty"]);
      expect(await ledgerGrup(g.grupId)).toBe(ledgerAwal);
      expect(mock.permintaan.some((p) => p.path === "/v1/stok/konfirmasi")).toBe(true);
    } finally {
      await q(`UPDATE gudang SET aktif = true WHERE id = $1`, [v("gudang")]);
      await mock.tutup();
    }
  });

  it("TC-MG-038 (T-079, ujung ke ujung, mode lokal): gudang dinonaktifkan paksa dengan grup TAGIHAN_TERBIT → cut-off memakai stok nyata gudang itu → alokasi penuh, tanpa refund; picking ke gudang itu", async () => {
    const slot = await buatSlot();
    const g = await buatGrup(slot, [{ qty: 2 }, { qty: 1 }, { qty: 1 }]);
    // Gudang lain yang AKTIF tanpa stok SKU ini: alokasi tidak boleh diambil dari sana (MG-I6).
    const lain = await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Cabang Aktif', 'CABANG') RETURNING id`,
      [`g-mg038-${hex()}`],
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 0, now(), now())`,
      [g.sku, lain],
    );
    await q(`UPDATE gudang SET aktif = false WHERE id = $1`, [v("gudang")]);
    try {
      expect(await statusGrup(g.grupId)).toBe("TAGIHAN_TERBIT");
      const inventory = new LocalInventory({
        repo: buatRepoInventoriLokal(db),
        idempotensi: buatPenyimpanIdempotensiPg(db),
      });
      const ledgerAwal = await ledgerGrup(g.grupId);
      const hasilUji = await jalankanCutoff(
        opsi(waktuUji(), {
          stok: buatPortStokCutoff({
            inventory,
            repo,
            // stok_lokasi.data_pada = jam nyata, jam cut-off uji = 2030: batas umur dilonggarkan khusus tes ini.
            maksUmurDataMenit: 10_000_000,
            sumberStok: "local",
            tidur: () => Promise.resolve(),
          }),
        }),
      );
      expect(hasilUji.grup.HARGA_TERKUNCI).toBe(1);
      expect(await statusGrup(g.grupId)).toBe("HARGA_TERKUNCI");
      const baris = await q(
        `SELECT b.qty, b.qty_teralokasi FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
          WHERE i.grup_id = $1 AND b.jenis = 'BARANG'`,
        [g.grupId],
      );
      expect(baris.length).toBe(3);
      for (const b of baris) expect(b["qty_teralokasi"]).toBe(b["qty"]);
      expect(await ledgerGrup(g.grupId)).toBe(ledgerAwal);
      const [picking] = await outboxGrup(g.grupId, "PICKING");
      expect(permintaanPickingSchema.parse(picking?.["payload"]).lokasiId).toBe(v("gudang"));
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM reservasi_stok WHERE sku_id = $1 AND gudang_id <> $2`,
          [g.sku, v("gudang")],
        ),
      ).toBe(0);
    } finally {
      await q(`UPDATE gudang SET aktif = true WHERE id = $1`, [v("gudang")]);
    }
  });

  it("TC-MG-066 / TC-MG-067 (T-080a): satu slot, grup gudang A & B — galat/timeout lokasi A → grup A diulang, grup B HARGA_TERKUNCI di putaran yang sama; picking B memuat lokasi B", async () => {
    const slot = await buatSlot();
    const gB = await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Cabang B', 'CABANG') RETURNING id`,
      [`g-mg066-${hex()}`],
    );
    const A = await buatGrup(slot, [{}, {}, {}]);
    const barangB = await buatBarang();
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 1000000, now(), now())`,
      [barangB.sku, gB],
    );
    const B = await buatGrup(slot, [{}, {}, {}], true, barangB, gB);
    const sekarang = waktuUji();
    const lokasi: string[] = [];
    await jalankanCutoff(
      opsi(sekarang, {
        stok: buatPortStokCutoff({
          inventory: {
            konfirmasiStok: (r) => {
              lokasi.push(r.lokasiId);
              if (r.lokasiId === v("gudang")) {
                return Promise.reject(new InventoryError("SUMBER_TIDAK_TERJANGKAU", "timeout A"));
              }
              return Promise.resolve({
                grupId: r.grupId,
                skuId: r.skuId,
                qtyTersedia: 1000,
                dataPada: sekarang.toISOString(),
              });
            },
          },
          repo,
          maksUmurDataMenit: 15,
          sumberStok: "gudang",
          tidur: () => Promise.resolve(),
        }),
      }),
    );
    expect(new Set(lokasi)).toEqual(new Set([v("gudang"), gB]));
    expect(await statusGrup(A.grupId)).toBe("TAGIHAN_TERBIT");
    expect(await statusGrup(B.grupId)).toBe("HARGA_TERKUNCI");
    const [picking] = await outboxGrup(B.grupId, "PICKING");
    expect(permintaanPickingSchema.parse(picking?.["payload"]).lokasiId).toBe(gB);
    expect(await outboxGrup(A.grupId, "PICKING")).toEqual([]);
  });
});
