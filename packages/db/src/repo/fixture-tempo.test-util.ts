// Fixture DB uji tempo (T-087) — HANYA UNTUK TES, tidak ikut build (`*.test-util.ts`). SEMUA DATA FIKTIF; rupiah
// dan jangka hari = data uji, bukan angka bisnis. Satu-satunya tempat di luar `*.test.ts` yang boleh menyalakan
// flag tempo (pagar CI `cek-flag-tempo` mengecualikan berkas ini).
import { randomBytes } from "node:crypto";
import type { FixturPesanan } from "./fixture-pesanan.test-util.js";
import { ALAMAT_UJI } from "./fixture-pengiriman.test-util.js";

const hex = () => randomBytes(4).toString("hex");

/** Nyalakan flag tempo + jangka uji di DB uji (jsonb boolean ketat). */
export async function nyalakanTempoUji(f: FixturPesanan, jangkaHari = 7): Promise<void> {
  await f.setKonfig("tempo.aktif", true);
  await f.setKonfig("tempo.jangka_hari", jangkaHari);
}

export async function matikanTempoUji(f: FixturPesanan): Promise<void> {
  await f.setKonfig("tempo.aktif", false);
}

/** Akun Mitra Grosir (pembayar tempo yang sah untuk `invoice_tempo_b2b`). */
export async function akunMitraUji(f: FixturPesanan): Promise<string> {
  const a = await f.akun();
  await f.q(`UPDATE akun SET jenis_pelanggan = 'MITRA_GROSIR' WHERE id = $1`, [a.id]);
  return a.id;
}

export interface TagihanTempoUji {
  readonly invoiceId: string;
  readonly barisIds: string[];
  readonly totalRp: number;
}

/**
 * Invoice individu + pesanan_individu (drop point; COD: antar rumah) + baris BARANG (qty 1, harga = nilai), dalam SATU
 * transaksi. TEMPO: jurnal TERBIT diposting di transaksi yang sama (flag tempo dinyalakan HANYA di dalam transaksi
 * itu), karena trigger tertunda `invoice_tempo_berpiutang` menolak invoice TEMPO tanpa piutang saat commit.
 * `yatim: true` = invoice TEMPO TANPA piutang untuk tes penolakan/paritas: trigger dilewati (replica) khusus fixture.
 */
export async function tagihanTempoUji(
  f: FixturPesanan,
  akunId: string,
  nilaiBaris: readonly number[],
  o: {
    readonly metode?: "TEMPO" | "XENDIT" | "COD";
    readonly status?: string;
    readonly pesanan?: boolean;
    readonly yatim?: boolean;
  } = {},
): Promise<TagihanTempoUji> {
  const metode = o.metode ?? "TEMPO";
  const total = nilaiBaris.reduce((a, b) => a + b, 0);
  const terbit = new Date();
  const statusAwal = metode === "TEMPO" ? "TEMPO" : "DITERBITKAN";
  const status = o.status ?? statusAwal;
  const ttl = metode === "XENDIT" ? 60 : null;
  const slot = o.pesanan === false ? null : await f.slot(new Date(Date.now() + 86_400_000));
  const k = await f.db.$client.connect();
  const q = async (s: string, p: unknown[] = []) =>
    (await k.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const konfig = (kunci: string, nilai: string) =>
    q(
      `INSERT INTO konfigurasi (kunci, nilai) VALUES ($1, $2::jsonb)
       ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai`,
      [kunci, nilai],
    );
  try {
    await q("BEGIN");
    if (metode === "TEMPO" && o.yatim === true) {
      await q("SET LOCAL session_replication_role = replica");
    }
    const invoiceId = await satu(
      `INSERT INTO invoice (nomor, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
         subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp, jenis_pesanan, metode_bayar, status)
       VALUES ($1, $2, $3, $4::smallint, $3::timestamptz + make_interval(mins => $4::int), $5, $5, 0, $5,
               'INDIVIDU', $6, $7) RETURNING id`,
      [`INV-T-${hex()}`, akunId, terbit, ttl, total, metode, statusAwal],
    );
    if (slot !== null) {
      const alamat =
        metode === "COD"
          ? await satu(
              `INSERT INTO alamat (akun_id, zona_id, alamat_teks) VALUES ($1, $2, $3) RETURNING id`,
              [akunId, f.id.zona, ALAMAT_UJI.alamatTeks],
            )
          : null;
      await q(
        `INSERT INTO pesanan_individu (invoice_id, akun_id, kunci_idempotensi, zona_id, gudang_id, slot_kirim_id,
           cara_kirim, drop_point_id, alamat_id, alamat_snapshot)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          invoiceId,
          akunId,
          `kunci-uji-${hex()}`,
          f.id.zona,
          f.id.gudang,
          slot,
          metode === "COD" ? "ANTAR_RUMAH" : "DROP_POINT",
          metode === "COD" ? null : f.id.dp,
          alamat,
          alamat === null ? null : JSON.stringify(ALAMAT_UJI),
        ],
      );
    }
    const barisIds: string[] = [];
    for (const n of nilaiBaris) {
      barisIds.push(
        await satu(
          `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty, level_harga,
             harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut,
             nilai_rp)
           VALUES ($1, NULL, 'BARANG', $2, 'Barang uji', 1, 'MITRA_GROSIR', $3, $4, 'v-uji', true, 1, 1, $3)
           RETURNING id`,
          [invoiceId, f.id.sj, n, n - 1],
        ),
      );
    }
    if (metode === "TEMPO" && o.yatim !== true) {
      await konfig("tempo.aktif", "true");
      await konfig("tempo.jangka_hari", "7");
      await q(`SELECT posting_jurnal_piutang($1::jsonb)`, [
        JSON.stringify({
          jenis: "TERBIT",
          invoice_id: invoiceId,
          akun_id: akunId,
          kunci_idempotensi: `piutang-terbit:${invoiceId}`,
          referensi_jenis: "INVOICE",
          referensi_id: invoiceId,
          entri: [
            { akun_buku: "PIUTANG_TEMPO", arah: "D", jumlah_rp: total },
            { akun_buku: "PENJUALAN_TEMPO", arah: "K", jumlah_rp: total },
          ],
        }),
      ]);
      await konfig("tempo.aktif", "false");
    }
    if (status !== statusAwal) {
      // Status akhir dipasang SETELAH baris (baris tidak bisa disisipkan ke invoice final). Trigger transisi
      // (konfirmasi tunai COD, piutang LUNAS) dilewati khusus fixture: yang diuji adalah pembaca status.
      await q("SET LOCAL session_replication_role = replica");
      await q(
        `UPDATE invoice SET status = $2, lunas_pada = CASE WHEN $2 = 'LUNAS' THEN now() END WHERE id = $1`,
        [invoiceId, status],
      );
    }
    await q("COMMIT");
    return { invoiceId, barisIds, totalRp: total };
  } catch (e) {
    await q("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    k.release();
  }
}

/** Pembayaran pelunasan tempo yang sudah diterima (DITERIMA_TEMPO) dengan nominal capture `diterimaRp`. */
export async function pembayaranTempoUji(
  f: FixturPesanan,
  invoiceId: string,
  diterimaRp: number,
): Promise<string> {
  const id = await f.satu(
    `INSERT INTO pembayaran (invoice_id, metode, jumlah_rp, kunci_idempotensi, tujuan)
     VALUES ($1, 'QRIS', $2, $3, 'PIUTANG_TEMPO') RETURNING id`,
    [invoiceId, diterimaRp, `bayar-tempo:${hex()}${hex()}`],
  );
  await f.q(
    `UPDATE pembayaran SET status = 'DITERIMA_TEMPO', paid_at_gateway = now(), jumlah_diterima_rp = $2 WHERE id = $1`,
    [id, diterimaRp],
  );
  return id;
}
