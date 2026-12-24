// Fixture DB uji status pesanan & notifikasi WA (T-035) — HANYA UNTUK TES, tidak ikut build (`*.test-util.ts`).
// DB sementara (migrasi + seed) + gudang/zona/drop point/produk + pembuat akun/grup/peserta/invoice.
// SEMUA DATA FIKTIF (nomor HP fiktif, rupiah = data uji, bukan harga/keputusan).
import { randomBytes } from "node:crypto";
import { buatDb, jalankanMigrasi, tutupDb, type Db } from "../koneksi.js";
import { jalankanSeed } from "../seed.js";

const hex = (n = 4) => randomBytes(n).toString("hex");
const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MENIT = 60_000;
const ABJAD = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export interface AkunUji {
  readonly id: string;
  readonly nomor: string;
}

export interface SpekPeserta {
  readonly akun: AkunUji;
  readonly peran?: "HOST" | "ANGGOTA";
  readonly status?: string;
  /** Keranjang berbarang (item 1 pcs). Bawaan true. */
  readonly berbarang?: boolean;
  readonly siap?: boolean;
  readonly dropPoint?: boolean;
}

export interface PesertaUji {
  readonly akunId: string;
  readonly pesertaId: string;
  readonly keranjangId: string;
}

export interface FixturPesanan {
  readonly db: Db;
  readonly id: Readonly<Record<"gudang" | "zona" | "dp" | "sj", string>>;
  q(s: string, p?: unknown[]): Promise<Record<string, unknown>[]>;
  satu(s: string, p?: unknown[]): Promise<string>;
  setKonfig(kunci: string, nilai: unknown): Promise<void>;
  akun(o?: { optin?: boolean }): Promise<AkunUji>;
  slot(cutOff: Date): Promise<string>;
  grup(o: {
    cutOff: Date;
    peserta: readonly SpekPeserta[];
    status?: string;
    caraBayar?: "SENDIRI" | "HOST";
  }): Promise<{ grupId: string; slotId: string; kode: string; peserta: PesertaUji[] }>;
  invoice(o: {
    grupId: string;
    pembayar: string;
    peserta: readonly string[];
    terbit: Date;
    kedaluwarsa: Date;
    totalRp: number;
    status?: string;
  }): Promise<string>;
  tutup(): Promise<void>;
}

export async function buatFixturPesanan(urlAdmin: string, label: string): Promise<FixturPesanan> {
  const namaDb = `nekat_uji_${label}_${hex()}`;
  const admin = async (s: string) => {
    const a = buatDb(urlAdmin);
    a.$client.on("error", () => undefined);
    try {
      return (await a.$client.query<Record<string, unknown>>(s)).rows;
    } finally {
      await a.$client.end();
    }
  };
  await admin(`CREATE DATABASE ${namaDb}`);
  const u = new URL(urlAdmin);
  u.pathname = `/${namaDb}`;
  const db = buatDb(u.toString());
  await jalankanMigrasi(db);
  await jalankanSeed(db);

  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  let nomorHp = 81700000000 + Math.floor(Math.random() * 1_000_000) * 10;
  let nomorKode = Math.floor(Math.random() * 100_000);
  let nomorSlot = 0;

  const id = {
    gudang: await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-${label}', 'Gudang', 'PUSAT') RETURNING id`,
    ),
    zona: "",
    dp: "",
    sj: "",
  };
  id.zona = await satu(
    `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ('z-${label}', 'Kelurahan Uji', $1) RETURNING id`,
    [id.gudang],
  );
  id.dp = await satu(
    `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama) VALUES ('dp-${label}', $1, $2, 'Warung Bu Sari') RETURNING id`,
    [id.zona, id.gudang],
  );
  const produk = await satu(
    `INSERT INTO produk (kategori_id, nama) SELECT id, 'Gula Pasir' FROM kategori WHERE kode = 'gula' RETURNING id`,
  );
  const sku = await satu(
    `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
    [produk, `GP-${hex()}`],
  );
  id.sj = await satu(
    `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_1', 1, 1000) RETURNING id`,
    [sku],
  );

  const f: FixturPesanan = {
    db,
    id,
    q,
    satu,
    async setKonfig(kunci, nilai) {
      await q(
        `INSERT INTO konfigurasi (kunci, nilai) VALUES ($1, $2::jsonb)
         ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai`,
        [kunci, JSON.stringify(nilai)],
      );
    },
    async akun(o = {}) {
      const nomor = `+62${String(nomorHp++)}`;
      const akunId = await satu(
        `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, nama_panggilan)
         VALUES ($1, $2, 1, now(), 'Ibu Rahasia') RETURNING id`,
        [nomor, randomBytes(16)],
      );
      if (o.optin) {
        await q(
          `INSERT INTO akun_notifikasi (akun_id, wa_optin_pada, wa_optin_sumber) VALUES ($1, now(), 'LOGIN_OTP')`,
          [akunId],
        );
      }
      return { id: akunId, nomor };
    },
    async slot(cutOff) {
      // Tanggal slot = (hari cut-off WIB) + 1 + n → unik per zona & CHECK cut-off < mulai terpenuhi.
      const tgl = new Date(cutOff.getTime() + 7 * 60 * MENIT + (1 + nomorSlot++) * 24 * 60 * MENIT);
      return satu(
        `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
         VALUES ($1, $2::date, '09:00', '12:00', $3) RETURNING id`,
        [id.zona, tgl.toISOString().slice(0, 10), cutOff],
      );
    },
    async grup(o) {
      const slotId = await f.slot(o.cutOff);
      let n = nomorKode++;
      let kode = "";
      for (let i = 0; i < 6; i++) {
        kode += ABJAD[n % ABJAD.length] ?? "A";
        n = Math.floor(n / ABJAD.length);
      }
      const host = o.peserta.find((p) => p.peran === "HOST") ?? o.peserta[0];
      if (!host) throw new Error("grup tanpa peserta");
      const grupId = await satu(
        `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id, cara_bayar)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [kode, host.akun.id, id.zona, slotId, id.gudang, o.caraBayar ?? "SENDIRI"],
      );
      const peserta: PesertaUji[] = [];
      for (const p of o.peserta) {
        const keranjangId = await satu(
          `INSERT INTO keranjang (akun_id, grup_id, status, siap_pada) VALUES ($1, $2, 'DIPAKAI_GRUP', $3) RETURNING id`,
          [p.akun.id, grupId, p.siap ? new Date() : null],
        );
        const pesertaId = await satu(
          `INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran, cara_kirim, drop_point_id)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [
            grupId,
            p.akun.id,
            keranjangId,
            p === host ? "HOST" : "ANGGOTA",
            p.dropPoint === false ? null : "DROP_POINT",
            p.dropPoint === false ? null : id.dp,
          ],
        );
        if (p.berbarang !== false) {
          await q(
            `INSERT INTO item_keranjang (keranjang_id, satuan_jual_id, qty) VALUES ($1, $2, 2)`,
            [keranjangId, id.sj],
          );
        }
        peserta.push({ akunId: p.akun.id, pesertaId, keranjangId });
      }
      const berbarang = o.peserta.filter((p) => p.berbarang !== false).length;
      await q(`UPDATE grup SET akun_menambah_barang = $2 WHERE id = $1`, [grupId, berbarang]);
      if (o.status && o.status !== "DIBUKA") {
        await q(
          `UPDATE grup SET status = $2,
             tagihan_diterbitkan_pada = CASE WHEN $2 IN ('DIBUKA', 'AKTIF') THEN NULL ELSE now() END,
             dibatalkan_pada = CASE WHEN $2 = 'BATAL' THEN now() ELSE NULL END,
             ditahan_pada = CASE WHEN $2 = 'DITAHAN' THEN now() ELSE NULL END,
             alasan_status = CASE WHEN $2 IN ('DITAHAN', 'BATAL') THEN 'UJI' ELSE NULL END
           WHERE id = $1`,
          [grupId, o.status],
        );
      }
      for (const [i, p] of o.peserta.entries()) {
        if (p.status && p.status !== "AKTIF") {
          const ps = peserta[i];
          if (!ps) continue;
          await q(
            `UPDATE peserta_grup SET status = $2,
               dikeluarkan_pada = CASE WHEN $2 = 'DIKELUARKAN' THEN now() ELSE NULL END
             WHERE id = $1`,
            [ps.pesertaId, p.status],
          );
        }
      }
      return { grupId, slotId, kode, peserta };
    },
    async invoice(o) {
      const inv = await satu(
        `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
           subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
         VALUES ($1, $2, $3, $4, $7, $5, $6, $6, 0, $6) RETURNING id`,
        [
          `INV-${hex()}`,
          o.grupId,
          o.pembayar,
          o.terbit,
          o.kedaluwarsa,
          o.totalRp,
          // CHECK invoice_kedaluwarsa_ttl: kedaluwarsa = terbit + ttl (menit bulat).
          Math.round((o.kedaluwarsa.getTime() - o.terbit.getTime()) / MENIT),
        ],
      );
      for (const pid of o.peserta) {
        await q(
          `INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`,
          [inv, pid, o.grupId],
        );
        await q(
          `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
             level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
           VALUES ($1, $2, 'BARANG', $3, 'Gula Pasir 1 kg', 2, 'MITRA_GROSIR', $4, $5, 'v-uji', true, 1, 1, $6)`,
          [inv, pid, id.sj, 10_000, 9_000, 20_000],
        );
      }
      if (o.status && o.status !== "DITERBITKAN") {
        await q(
          `UPDATE invoice SET status = $2, lunas_pada = CASE WHEN $2 = 'LUNAS' THEN $3::timestamptz ELSE NULL END
           WHERE id = $1`,
          [inv, o.status, o.terbit],
        );
      }
      return inv;
    },
    async tutup() {
      await tutupDb(db);
      for (let i = 0; i < 100; i++) {
        const r = await admin(
          `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = '${namaDb}'`,
        );
        if (Number(r[0]?.["n"] ?? 0) === 0) break;
        await tidur(20);
      }
      await admin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
    },
  };
  return f;
}
