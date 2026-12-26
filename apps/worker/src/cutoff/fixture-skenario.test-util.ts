// Fixture PostgreSQL bersama tes skenario harga cut-off T-044 (A09, B11, B12, B18): database sementara,
// gudang/zona/drop point, barang + modal + harga level di katalog, grup TAGIHAN_TERBIT dengan baris tagihan
// yang memuat potongan (DISKON) dan subsidi ongkir. Ditulis langsung ke tabel seperti `cutoff.int.test.ts`
// (pola fixture yang sama) agar skenario bisa diatur per baris. SEMUA ANGKA FIKTIF.
import { randomBytes } from "node:crypto";
import { buatDb, buatRepoCutoff, jalankanMigrasi, jalankanSeed, tutupDb, type Db } from "@nekat/db";
import type { PortHargaCutoff, RepoCutoff } from "@nekat/domain";
import { buatPortStokCutoff, type OpsiCutoff } from "./job.js";

export const CUTOFF_UJI = new Date("2030-01-01T00:00:00Z");
const hex = (n = 4) => randomBytes(n).toString("hex");
const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface SpekPeserta {
  readonly qty?: number;
  /** Harga dibayar D per satuan (bawaan 1.000). */
  readonly harga?: number;
  /** Modal snapshot saat terbit (bawaan harga − 1). */
  readonly modal?: number;
  /** Potongan diskon baris P (bawaan 0). */
  readonly potongan?: number;
  /** Ongkir peserta & subsidi ongkir baris S (bawaan 0). */
  readonly ongkir?: number;
  readonly subsidi?: number;
}

export interface Peserta {
  readonly akunId: string;
  readonly pesertaId: string;
  readonly invoiceId: string;
  readonly barisId: string;
  readonly totalRp: number;
}

export interface Barang {
  readonly sku: string;
  readonly sj: string;
}

async function sqlAdmin(urlAdmin: string, s: string, params: unknown[] = []) {
  const admin = buatDb(urlAdmin);
  admin.$client.on("error", () => undefined);
  try {
    return (await admin.$client.query<Record<string, unknown>>(s, params)).rows;
  } finally {
    await admin.$client.end();
  }
}

export async function siapkanFixtureSkenario(
  urlAdmin: string,
  awalan: string,
  opsi: {
    /**
     * T-056: siapkan database (role + migrasi sebagai migrator) dan kembalikan URL role aplikasi. Kosong =
     * migrasi & query dengan URL admin (bawaan). Callback, bukan impor, agar build worker tidak menarik
     * berkas uji paket lain.
     */
    readonly siapkanDb?: (urlDb: string) => Promise<string>;
  } = {},
) {
  const namaDb = `nekat_uji_${awalan}_${hex()}`;
  await sqlAdmin(urlAdmin, `CREATE DATABASE ${namaDb}`);
  const u = new URL(urlAdmin);
  u.pathname = `/${namaDb}`;
  let db: Db;
  if (opsi.siapkanDb) {
    db = buatDb(await opsi.siapkanDb(u.toString()));
  } else {
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
  }
  await jalankanSeed(db);
  const repo: RepoCutoff = buatRepoCutoff(db);

  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const angka = async (s: string, p: unknown[] = []) => Number((await q(s, p))[0]?.["v"] ?? 0);

  const gudang = await satu(
    `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Gudang Uji', 'PUSAT') RETURNING id`,
    [`g-${awalan}`],
  );
  const zona = await satu(
    `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ($1, 'Kelurahan Uji', $2) RETURNING id`,
    [`z-${awalan}`, gudang],
  );
  const dp = await satu(
    `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama) VALUES ($1, $2, $3, 'DP Uji') RETURNING id`,
    [`dp-${awalan}`, zona, gudang],
  );
  // Produk bebas PPN (tayang di katalog tanpa konfigurasi PPN).
  const produk = await satu(
    `INSERT INTO produk (kategori_id, nama, bebas_ppn) SELECT id, 'Produk Uji Skenario', true FROM kategori WHERE kode = 'gula' RETURNING id`,
  );

  let nomorHp = 81900000000;
  let nomorKode = 0;
  let nomorSlot = 0;
  let jam = 0;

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

  return {
    db,
    repo,
    q,
    satu,
    angka,
    gudang,
    /** Jam uji bergeser per pemanggilan (lease putaran sebelumnya sudah habis). */
    waktuUji(): Date {
      jam++;
      return new Date(CUTOFF_UJI.getTime() + jam * 3_600_000);
    },
    async buatSlot(): Promise<string> {
      const hari = 2 + nomorSlot++;
      return satu(
        `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
         VALUES ($1, DATE '2030-01-01' + $2::int, '09:00', '12:00', $3) RETURNING id`,
        [zona, hari, CUTOFF_UJI],
      );
    },
    /**
     * Barang tayang di katalog: SKU + satuan PCS_1 + stok + harga level (Satuan 1.200 / Mitra Grosir 1.100,
     * fiktif). `modal`: null = tanpa baris modal; `modalPada` = waktu data modal (P-10).
     * Bawaan waktu data stok & modal = 1 menit sebelum `acuan`; `acuan` bawaan = waktu uji BERIKUTNYA
     * (nilai yang akan dikembalikan `waktuUji()` setelah ini), jadi data segar terhadap jam cut-off uji,
     * bukan terhadap jam dinding.
     */
    async buatBarang(
      o: { modal?: number | null; modalPada?: Date; acuan?: Date } = {},
    ): Promise<Barang> {
      const acuan = o.acuan ?? new Date(CUTOFF_UJI.getTime() + (jam + 1) * 3_600_000);
      const segar = new Date(acuan.getTime() - 60_000);
      const sku = await satu(
        `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
        [produk, `SK-${hex()}`],
      );
      const sj = await satu(
        `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram, tayang)
         VALUES ($1, 'PCS_1', 1, 1000, true) RETURNING id`,
        [sku],
      );
      await q(
        `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada)
         VALUES ($1, $2, 1000000, $3, $3)`,
        [sku, gudang, segar],
      );
      await q(
        `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES
           ($1, 'SATUAN', 'RUPIAH', 1200), ($1, 'MITRA_GROSIR', 'RUPIAH', 1100)`,
        [sj],
      );
      const modal = o.modal === undefined ? 500 : o.modal;
      if (modal !== null) {
        const pada = o.modalPada ?? segar;
        await q(
          `INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, data_pada, disinkron_pada)
           VALUES ($1, $2, 'GUDANG', $3, $3)`,
          [sj, modal, pada],
        );
      }
      return { sku, sj };
    },
    /** Grup TAGIHAN_TERBIT, semua peserta LUNAS (mode SENDIRI), baris BARANG + DISKON/ONGKIR/SUBSIDI. */
    async buatGrupLunas(
      slotId: string,
      spek: readonly SpekPeserta[],
      barang: Barang,
    ): Promise<{ grupId: string; peserta: Peserta[] }> {
      const akun: string[] = [];
      while (akun.length < spek.length) akun.push(await buatAkun());
      const grupId = await satu(
        `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [kodeLink(), akun[0], zona, slotId, gudang],
      );
      const peserta: Peserta[] = [];
      const pesertaIds: string[] = [];
      for (const [i, s] of spek.entries()) {
        const k = await satu(
          `INSERT INTO keranjang (akun_id, grup_id, status) VALUES ($1, $2, 'DIPAKAI_GRUP') RETURNING id`,
          [akun[i], grupId],
        );
        pesertaIds.push(
          await satu(
            `INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran, cara_kirim, drop_point_id)
             VALUES ($1, $2, $3, $4, 'DROP_POINT', $5) RETURNING id`,
            [grupId, akun[i], k, i === 0 ? "HOST" : "ANGGOTA", dp],
          ),
        );
        await q(
          `INSERT INTO item_keranjang (keranjang_id, satuan_jual_id, qty) VALUES ($1, $2, $3)`,
          [k, barang.sj, s.qty ?? 1],
        );
      }
      const terbit = new Date(CUTOFF_UJI.getTime() - 3_600_000);
      await q(
        `UPDATE grup SET status = 'TAGIHAN_TERBIT', tagihan_diterbitkan_pada = $2 WHERE id = $1`,
        [grupId, terbit],
      );
      for (const [i, s] of spek.entries()) {
        const akunId = akun[i] ?? "";
        const pesertaId = pesertaIds[i] ?? "";
        const qty = s.qty ?? 1;
        const harga = s.harga ?? 1_000;
        const modal = s.modal ?? harga - 1;
        const pot = s.potongan ?? 0;
        const ongkir = s.ongkir ?? 0;
        const sub = s.subsidi ?? 0;
        const subtotal = harga * qty;
        const total = subtotal - pot + ongkir - sub;
        const invoiceId = await satu(
          `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
             subtotal_barang_rp, potongan_rp, ongkir_rp, subsidi_ongkir_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
           VALUES ($1, $2, $3, $4, 60, $4::timestamptz + interval '60 minutes', $5, $6, $7, $8, $9, 0, $9) RETURNING id`,
          [`INV-${hex()}`, grupId, akunId, terbit, subtotal, pot, ongkir, sub, total],
        );
        await q(
          `INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`,
          [invoiceId, pesertaId, grupId],
        );
        const barisId = await satu(
          `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
             level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp,
             potongan_baris_rp, subsidi_ongkir_baris_rp, promo_batas_bawah_bp)
           VALUES ($1, $2, 'BARANG', $3, 'Barang uji', $4, 'MITRA_GROSIR', $5, $6, 'v-uji', true, 1, 1, $7, $8, $9,
                   $10)
           RETURNING id`,
          // T-056: φ wajib (bebas PPN = 1/1); baris berpromo wajib β (0 = tanpa batas tambahan, data uji).
          [
            invoiceId,
            pesertaId,
            barang.sj,
            qty,
            harga,
            modal,
            subtotal,
            pot,
            sub,
            pot + sub > 0 ? 0 : null,
          ],
        );
        for (const [jenis, nilai] of [
          ["DISKON", -pot],
          ["ONGKIR", ongkir],
          ["SUBSIDI_ONGKIR", -sub],
        ] as const) {
          if (nilai !== 0) {
            await q(
              `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, nama_snapshot, nilai_rp)
               VALUES ($1, $2, $3, $3, $4)`,
              [invoiceId, pesertaId, jenis, nilai],
            );
          }
        }
        await q(
          `INSERT INTO reservasi_stok (baris_invoice_id, sku_id, gudang_id, qty_satuan_dasar)
           VALUES ($1, $2, $3, $4)`,
          [barisId, barang.sku, gudang, qty],
        );
        await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [
          invoiceId,
          new Date(CUTOFF_UJI.getTime() - 3_000_000 + i * 60_000),
        ]);
        await q(`UPDATE peserta_grup SET status = 'LUNAS' WHERE id = $1`, [pesertaId]);
        peserta.push({ akunId, pesertaId, invoiceId, barisId, totalRp: total });
      }
      return { grupId, peserta };
    },
    /** Opsi `jalankanCutoff` dengan stok selalu cukup (fiktif) dan port harga pilihan. */
    opsi(sekarang: Date, harga: PortHargaCutoff, over: Partial<OpsiCutoff> = {}): OpsiCutoff {
      return {
        repo,
        stok: buatPortStokCutoff({
          inventory: {
            konfirmasiStok: (r) =>
              Promise.resolve({
                grupId: r.grupId,
                skuId: r.skuId,
                qtyTersedia: 1_000_000,
                dataPada: sekarang.toISOString(),
              }),
          },
          repo,
          maksUmurDataMenit: 15,
          // Konfirmasi tiruan (bukan LocalInventory) → jalur CO-06 biasa.
          sumberStok: "gudang",
          tidur: () => Promise.resolve(),
        }),
        harga,
        pemegang: `uji-${hex()}`,
        sekarang: () => sekarang,
        ...over,
      };
    },
    async grup(grupId: string) {
      const [g] = await q(`SELECT status, alasan_status FROM grup WHERE id = $1`, [grupId]);
      return { status: String(g?.["status"]), alasan: g?.["alasan_status"] ?? null };
    },
    saldo: (akunId: string) =>
      angka(
        `SELECT COALESCE((SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1), 0)::bigint AS v`,
        [akunId],
      ),
    ledgerGrup: (grupId: string) =>
      angka(
        `SELECT COALESCE(SUM(l.jumlah_rp), 0)::bigint AS v FROM ledger_saldo l
           JOIN invoice i ON i.id = l.invoice_id WHERE i.grup_id = $1`,
        [grupId],
      ),
    jumlahOutbox: (grupId: string, jenis: string) =>
      angka(`SELECT count(*)::int AS v FROM outbox WHERE grup_id = $1 AND jenis = $2`, [
        grupId,
        jenis,
      ]),
    async tutup() {
      await tutupDb(db);
      for (let i = 0; i < 100; i++) {
        const r = await sqlAdmin(
          urlAdmin,
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1`,
          [namaDb],
        );
        if (Number(r[0]?.["n"] ?? 0) === 0) break;
        await tidur(20);
      }
      await sqlAdmin(urlAdmin, `DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    },
  };
}

export type FixtureSkenario = Awaited<ReturnType<typeof siapkanFixtureSkenario>>;

/**
 * T-054: repo cut-off membaca ulang modal efektif di dalam kunci dan menolak (BUTUH_EKSTERNAL) modal port
 * yang berbeda. Port harga PALSU di tes memanggil ini agar DB memuat modal yang sama dengan yang
 * dilaporkannya (seperti port nyata yang membaca modal dari DB). Modal null → tidak diubah.
 */
export async function selaraskanModalUji(
  db: Db,
  satuanJualIds: readonly string[],
  modalRp: number | null,
): Promise<void> {
  if (modalRp === null || satuanJualIds.length === 0) return;
  await db.$client.query(
    `INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, data_pada, disinkron_pada)
     SELECT id, $2, 'MANUAL', now(), now() FROM satuan_jual WHERE id = ANY($1::uuid[])
     ON CONFLICT (satuan_jual_id) DO UPDATE SET modal_rp = EXCLUDED.modal_rp
       WHERE modal_satuan_jual.modal_rp IS DISTINCT FROM EXCLUDED.modal_rp`,
    [satuanJualIds, modalRp],
  );
}
