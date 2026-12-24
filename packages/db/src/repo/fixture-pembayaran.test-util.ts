// Fixture DB uji pembayaran (T-030) — HANYA UNTUK TES, tidak ikut build (`*.test-util.ts`).
// Membuat DB sementara (migrasi + seed), grup TAGIHAN_TERBIT + peserta + invoice + invoice_peserta, dan
// baris pembayaran. SEMUA DATA FIKTIF; angka rupiah = data uji, bukan harga.
import { randomBytes } from "node:crypto";
import { buatDb, jalankanMigrasi, type Db } from "../koneksi.js";
import { jalankanSeed } from "../seed.js";
import { siapkanDbBerperan, type PeranUji } from "./peran-uji.test-util.js";

export interface TagihanUji {
  readonly akunId: string;
  readonly grupId: string;
  readonly invoiceId: string;
  readonly pesertaId: string;
  readonly totalRp: number;
  readonly sisaBayarRp: number;
}

export interface OpsiTagihanUji {
  readonly akunId?: string;
  readonly totalRp?: number;
  readonly saldoDipakaiRp?: number;
  /** Terbit N menit lalu (TTL 60 menit). > 60 → sudah lewat kedaluwarsa. */
  readonly menitLalu?: number;
  readonly statusGrup?: "TAGIHAN_TERBIT" | "BATAL" | "CUT_OFF";
  readonly statusPeserta?: "MENUNGGU_BAYAR" | "DIKELUARKAN";
  readonly statusInvoice?: "DITERBITKAN" | "KEDALUWARSA";
}

export interface FixturPembayaran {
  readonly db: Db;
  q(s: string): Promise<Record<string, unknown>[]>;
  satu(s: string): Promise<string>;
  buatAkun(): Promise<string>;
  buatTagihan(o?: OpsiTagihanUji): Promise<TagihanUji>;
  /** Baris pembayaran MENUNGGU (xendit_ref diisi pemanggil lewat `isiRef`). */
  buatPembayaran(
    t: TagihanUji,
    o?: { readonly metode?: "QRIS" | "VA"; readonly kanal?: string | null; readonly n?: number },
  ): Promise<string>;
  isiRef(pembayaranId: string, ref: string): Promise<void>;
  tutup(): Promise<void>;
}

export async function siapkanFixturPembayaran(
  urlAdmin: string,
  awalan: string,
  opsi: { readonly peran?: PeranUji } = {},
): Promise<FixturPembayaran> {
  const namaDb = `${awalan}_${randomBytes(4).toString("hex")}`;
  const a = buatDb(urlAdmin);
  await a.$client.query(`CREATE DATABASE ${namaDb}`);
  await a.$client.end();
  const u = new URL(urlAdmin);
  u.pathname = `/${namaDb}`;
  // T-056: `peran` → migrasi sebagai role migrator, semua query fixture & repo sebagai role aplikasi.
  let db: Db;
  if (opsi.peran) {
    db = buatDb((await siapkanDbBerperan(u.toString(), opsi.peran)).urlApp);
  } else {
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
  }
  await jalankanSeed(db);

  const q = async (s: string) => (await db.$client.query<Record<string, unknown>>(s)).rows;
  const satu = async (s: string) => String((await q(s))[0]?.["id"]);
  let nomorHp = 81500000000 + Math.floor(Math.random() * 1_000_000);
  let nomorKode = Math.floor(Math.random() * 100_000);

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

  const gudang = await satu(
    "INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-uji', 'Gudang', 'PUSAT') RETURNING id",
  );
  const zona = await satu(
    `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ('z-uji', 'Kelurahan Uji', '${gudang}') RETURNING id`,
  );
  const slot = await satu(`INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
    VALUES ('${zona}', '2026-12-30', '09:00', '12:00', '2026-12-29T00:00:00Z') RETURNING id`);

  const buatAkun = () =>
    satu(`INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
          VALUES ('+62${String(nomorHp++)}', '\\x${randomBytes(16).toString("hex")}', 1, now()) RETURNING id`);

  const fx: FixturPembayaran = {
    db,
    q,
    satu,
    buatAkun,
    async buatTagihan(o = {}) {
      const akun = o.akunId ?? (await buatAkun());
      const g =
        await satu(`INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
        VALUES ('${kodeLink()}', '${akun}', '${zona}', '${slot}', '${gudang}') RETURNING id`);
      const k = await satu(
        `INSERT INTO keranjang (akun_id, grup_id, status) VALUES ('${akun}', '${g}', 'DIPAKAI_GRUP') RETURNING id`,
      );
      const p = await satu(`INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran, status)
        VALUES ('${g}', '${akun}', '${k}', 'HOST', 'MENUNGGU_BAYAR') RETURNING id`);
      const statusGrup = o.statusGrup ?? "TAGIHAN_TERBIT";
      await q(
        `UPDATE grup SET tagihan_diterbitkan_pada = now(), status = 'TAGIHAN_TERBIT' WHERE id = '${g}'`,
      );
      if (statusGrup === "BATAL") {
        await q(`UPDATE grup SET status = 'BATAL', dibatalkan_pada = now() WHERE id = '${g}'`);
      } else if (statusGrup !== "TAGIHAN_TERBIT") {
        await q(`UPDATE grup SET status = '${statusGrup}' WHERE id = '${g}'`);
      }
      const total = o.totalRp ?? 150_000;
      const saldo = o.saldoDipakaiRp ?? 0;
      const lalu = o.menitLalu ?? 1;
      const inv =
        await satu(`INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit,
          kedaluwarsa_pada, subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
        VALUES ('INV-${randomBytes(4).toString("hex")}', '${g}', '${akun}',
          date_trunc('second', now()) - interval '${String(lalu)} minutes', 60,
          date_trunc('second', now()) - interval '${String(lalu)} minutes' + interval '60 minutes',
          ${String(total)}, ${String(total)}, ${String(saldo)}, ${String(total - saldo)}) RETURNING id`);
      await q(
        `INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ('${inv}', '${p}', '${g}')`,
      );
      if (o.statusPeserta === "DIKELUARKAN") {
        await q(
          `UPDATE peserta_grup SET status = 'DIKELUARKAN', dikeluarkan_pada = now() WHERE id = '${p}'`,
        );
      }
      if (o.statusInvoice === "KEDALUWARSA") {
        await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = '${inv}'`);
      }
      return {
        akunId: akun,
        grupId: g,
        invoiceId: inv,
        pesertaId: p,
        totalRp: total,
        sisaBayarRp: total - saldo,
      };
    },
    async buatPembayaran(t, o = {}) {
      const metode = o.metode ?? "QRIS";
      const kanal = o.kanal === undefined ? (metode === "VA" ? "BNI" : null) : o.kanal;
      const n = o.n ?? 1;
      return satu(`INSERT INTO pembayaran (invoice_id, metode, kanal, jumlah_rp, status, kedaluwarsa_pada,
          kunci_idempotensi)
        SELECT '${t.invoiceId}', '${metode}', ${kanal === null ? "NULL" : `'${kanal}'`}, sisa_bayar_rp,
          'MENUNGGU', kedaluwarsa_pada, 'bayar:${t.invoiceId}:${String(n)}'
          FROM invoice WHERE id = '${t.invoiceId}' RETURNING id`);
    },
    async isiRef(pembayaranId, ref) {
      await q(`UPDATE pembayaran SET xendit_ref = '${ref}' WHERE id = '${pembayaranId}'`);
    },
    async tutup() {
      await db.$client.end();
      const b = buatDb(urlAdmin);
      await b.$client.query(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
      await b.$client.end();
    },
  };
  return fx;
}
