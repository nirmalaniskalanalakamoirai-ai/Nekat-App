// T-087 tempo E0 (docs/spec/T-086-tempo.md §12.2) terhadap PostgreSQL NYATA: ledger piutang berpasangan, fungsi
// posting SECURITY DEFINER, trigger tertunda, pagar pengembalian bersama (§2.6), perbaikan K-1/K-4/K-5/K-10/K-11,
// SAL tempo. Peran terpisah (TMP-I-02/03) di piutang-tempo-hak.int.test.ts; pagar CI (TMP-I-25) di
// cek-flag-tempo.test.ts. Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF (rupiah = data uji).
import {
  GalatPiutang,
  GalatSaldo,
  hitungJatuhTempo,
  invoiceSiapDiproses,
  type EntriRencana,
} from "@nekat/domain";
import { keRupiah } from "@nekat/shared";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatFixturPesanan, type FixturPesanan } from "./repo/fixture-pesanan.test-util.js";
import {
  akunMitraUji,
  matikanTempoUji,
  nyalakanTempoUji,
  pembayaranTempoUji,
  tagihanTempoUji,
} from "./repo/fixture-tempo.test-util.js";
import {
  bacaPiutang,
  cariSelisihPiutang,
  postingJurnal,
  type RencanaJurnal,
} from "./repo/ledger-piutang.js";
import { kredit, kreditKelebihanTempo, kreditRefundTempo, type Tx } from "./repo/ledger-saldo.js";
import { buatRepoOutboxPicking } from "./repo/outbox-picking.js";
import { INVOICE_INDIVIDU_SIAP } from "./repo/pengiriman.js";
import { buatRepoPesananIndividuSiap } from "./repo/pesanan-individu-siap.js";
import { buatRepoTtl } from "./repo/ttl-tagihan.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

const d = (
  akunBuku: EntriRencana["akunBuku"],
  n: number,
  kunciLedgerSaldo?: string,
): EntriRencana => ({
  akunBuku,
  arah: "D",
  jumlahRp: keRupiah(n),
  ...(kunciLedgerSaldo === undefined ? {} : { kunciLedgerSaldo }),
});
const k = (
  akunBuku: EntriRencana["akunBuku"],
  n: number,
  kunciLedgerSaldo?: string,
): EntriRencana => ({
  ...d(akunBuku, n, kunciLedgerSaldo),
  arah: "K",
});

function pesan(e: unknown): string {
  const b: string[] = [];
  let x: unknown = e;
  while (x instanceof Error) {
    b.push(x.message);
    x = x.cause;
  }
  return b.join(" | ");
}

async function galat(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return pesan(e);
  }
  return "LOLOS";
}

async function kodeGalat(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof GalatPiutang || e instanceof GalatSaldo) return e.kode;
    return pesan(e);
  }
  return "LOLOS";
}

describe.skipIf(!URL_ADMIN)("T-087 ledger piutang tempo E0 (PostgreSQL nyata)", () => {
  let f: FixturPesanan;

  /** Invoice TEMPO yang sengaja dibiarkan tanpa jurnal TERBIT (tes penolakan) → dikecualikan dari R4. */
  const yatim: string[] = [];
  const bersih = async () =>
    (await cariSelisihPiutang(f.db)).filter(
      (x) => !((x.pemeriksaan === "R4" || x.pemeriksaan === "R6") && yatim.includes(x.id)),
    );
  const tx = <T>(fn: (t: Tx) => Promise<T>) => f.db.transaction(fn);
  const posting = (r: RencanaJurnal) => tx((t) => postingJurnal(t, r));
  const fnPosting = (p: unknown) =>
    f.q(`SELECT posting_jurnal_piutang($1::jsonb) AS h`, [JSON.stringify(p)]);

  const terbit = (invoiceId: string, akunId: string, total: number) =>
    posting({
      jenis: "TERBIT",
      invoiceId,
      akunId,
      kunciIdempotensi: `piutang-terbit:${invoiceId}`,
      referensiJenis: "INVOICE",
      referensiId: invoiceId,
      entri: [d("PIUTANG_TEMPO", total), k("PENJUALAN_TEMPO", total)],
    });

  /** Tagihan tempo terbit (flag menyala hanya selama penerbitan). */
  async function tagihanTerbit(nilai: readonly number[], akun?: string) {
    const akunId = akun ?? (await akunMitraUji(f));
    // Fixture memposting TERBIT di transaksi yang sama dengan invoice (trigger invoice_tempo_berpiutang).
    const t = await tagihanTempoUji(f, akunId, nilai);
    return { ...t, akunId };
  }

  const rencanaBayar = (
    invoiceId: string,
    akunId: string,
    pembayaranId: string,
    c: number,
    kePiutang: number,
    lebih?: { saldo?: number; tampung?: number },
  ): RencanaJurnal => ({
    jenis: "BAYAR_GATEWAY",
    invoiceId,
    akunId,
    kunciIdempotensi: `piutang-bayar:${pembayaranId}`,
    referensiJenis: "PEMBAYARAN",
    referensiId: pembayaranId,
    entri: [
      d("KLIRING_GATEWAY", c),
      ...(kePiutang > 0 ? [k("PIUTANG_TEMPO", kePiutang)] : []),
      ...(lebih?.saldo
        ? [k("SALDO_PELANGGAN", lebih.saldo, `kelebihan-tempo:${pembayaranId}`)]
        : []),
      ...(lebih?.tampung ? [k("TAMPUNGAN_TINJAUAN", lebih.tampung)] : []),
    ],
  });

  const rencanaKurang = (
    invoiceId: string,
    akunId: string,
    barisId: string,
    r: number,
    kePiutang: number,
    o: { alasan?: string; saldo?: number; tampung?: number } = {},
  ): RencanaJurnal => {
    const asli = `refund:${barisId}:${o.alasan ?? "STOK_HABIS"}`;
    return {
      jenis: "PENGURANGAN",
      invoiceId,
      akunId,
      kunciIdempotensi: `piutang-kurang:${asli}`,
      referensiJenis: "BARIS_INVOICE",
      referensiId: barisId,
      entri: [
        d("PENGURANGAN_PENJUALAN", r),
        ...(kePiutang > 0 ? [k("PIUTANG_TEMPO", kePiutang)] : []),
        ...(o.saldo ? [k("SALDO_PELANGGAN", o.saldo, asli)] : []),
        ...(o.tampung ? [k("TAMPUNGAN_TINJAUAN", o.tampung)] : []),
      ],
    };
  };

  const tinjauanDitahan = (t: Tx, invoiceId: string, kunciJurnal: string) =>
    t.execute(sql`
      INSERT INTO antrean_tinjauan (jenis, entitas_jenis, entitas_id, data)
      VALUES ('DANA_DITAHAN', 'invoice', ${invoiceId}, ${JSON.stringify({ kunci_jurnal: kunciJurnal })}::jsonb)`);

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "piutang_tempo");
  }, 60_000);

  afterAll(async () => {
    await f.tutup();
  });

  it("TMP-I-01: migrasi di atas data lama — flag mati (jsonb false), pembayaran lama tujuan TAGIHAN", async () => {
    const [flag] = await f.q(`SELECT nilai FROM konfigurasi WHERE kunci = 'tempo.aktif'`);
    expect(flag?.["nilai"]).toBe(false);
    const a = await f.akun();
    const t = await tagihanTempoUji(f, a.id, [5_000], { metode: "XENDIT" });
    const p = await f.satu(
      `INSERT INTO pembayaran (invoice_id, metode, jumlah_rp, kunci_idempotensi) VALUES ($1, 'QRIS', 5000, $2) RETURNING id`,
      [t.invoiceId, `uji-${t.invoiceId}`],
    );
    const [b] = await f.q(`SELECT tujuan, jumlah_diterima_rp FROM pembayaran WHERE id = $1`, [p]);
    expect(b).toEqual({ tujuan: "TAGIHAN", jumlah_diterima_rp: null });
  });

  describe("TMP-I-05 / TMP-I-23: flag & pagar penerbitan", () => {
    it('TERBIT saat flag mati ditolak; flag string "true"/angka/NULL ditolak trigger konfigurasi', async () => {
      const akun = await akunMitraUji(f);
      const t = await tagihanTempoUji(f, akun, [10_000], { yatim: true });
      yatim.push(t.invoiceId);
      await f.setKonfig("tempo.jangka_hari", 7);
      expect(await kodeGalat(terbit(t.invoiceId, akun, t.totalRp))).toBe("SUMBER_TIDAK_SESUAI");
      for (const v of [`'"true"'::jsonb`, `'1'::jsonb`, `NULL`]) {
        expect(
          await galat(f.q(`UPDATE konfigurasi SET nilai = ${v} WHERE kunci = 'tempo.aktif'`)),
        ).toMatch(/konfigurasi_tempo_aktif_ketat/);
      }
      expect(await bacaPiutang(f.db, t.invoiceId)).toBeNull();
    });

    it("jangka tempo kosong → TEMPO_ANGKA_BELUM_DIATUR; jatuh tempo DB = hitungJatuhTempo domain", async () => {
      const akun = await akunMitraUji(f);
      const t = await tagihanTempoUji(f, akun, [10_000], { yatim: true });
      await f.setKonfig("tempo.aktif", true);
      await f.q(`DELETE FROM konfigurasi WHERE kunci = 'tempo.jangka_hari'`);
      try {
        expect(await kodeGalat(terbit(t.invoiceId, akun, t.totalRp))).toBe(
          "TEMPO_ANGKA_BELUM_DIATUR",
        );
        await f.setKonfig("tempo.jangka_hari", 14);
        const h = await terbit(t.invoiceId, akun, t.totalRp);
        expect(h).toMatchObject({ duplikat: false, statusPiutang: "TERBUKA", sisaRp: 10_000 });
      } finally {
        await matikanTempoUji(f);
      }
      const [i] = await f.q(`SELECT diterbitkan_pada FROM invoice WHERE id = $1`, [t.invoiceId]);
      const p = await bacaPiutang(f.db, t.invoiceId);
      expect(p?.jatuhTempoPada.toISOString()).toBe(
        hitungJatuhTempo(i?.["diterbitkan_pada"] as Date, 14).toISOString(),
      );
      expect(p).toMatchObject({
        pokokRp: 10_000,
        sisaRp: 10_000,
        dibayarRp: 0,
        jangkaHari: 14,
        status: "TERBUKA",
      });
    });

    it("TMP-I-23: invoice TEMPO untuk pembayar konsumen (PERORANGAN) ditolak invoice_tempo_b2b; K-1 TTL NULL", async () => {
      const a = await f.akun();
      expect(await galat(tagihanTempoUji(f, a.id, [1_000]))).toMatch(/invoice_tempo_b2b/);
      const m = await akunMitraUji(f);
      // TEMPO dengan TTL (K-1) dan TEMPO berstatus DITERBITKAN ditolak CHECK.
      expect(
        await galat(
          f.q(
            `INSERT INTO invoice (nomor, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada, total_rp,
             subtotal_barang_rp, sisa_bayar_rp, jenis_pesanan, metode_bayar, status)
           VALUES ('INV-TTL-${m.slice(0, 8)}', $1, now(), 60, now() + interval '60 minutes', 1, 1, 1, 'INDIVIDU', 'TEMPO', 'TEMPO')`,
            [m],
          ),
        ),
      ).toMatch(/invoice_ttl_sesuai_metode/);
      expect(
        await galat(
          f.q(
            `INSERT INTO invoice (nomor, pembayar_akun_id, diterbitkan_pada, total_rp, subtotal_barang_rp,
               sisa_bayar_rp, jenis_pesanan, metode_bayar, status)
             VALUES ('INV-DT-${m.slice(0, 8)}', $1, now(), 1, 1, 1, 'INDIVIDU', 'TEMPO', 'DITERBITKAN')`,
            [m],
          ),
        ),
      ).toMatch(/invoice_tempo_status/);
    });
  });

  it("TMP-I-06: sumber palsu → SUMBER_TIDAK_SESUAI", async () => {
    const akun = await akunMitraUji(f);
    const xendit = await tagihanTempoUji(f, akun, [7_000], { metode: "XENDIT" });
    const t = await tagihanTempoUji(f, akun, [10_000], { yatim: true });
    const tanpaPesanan = await tagihanTempoUji(f, await akunMitraUji(f), [3_000], {
      pesanan: false,
      yatim: true,
    });
    yatim.push(tanpaPesanan.invoiceId);
    await nyalakanTempoUji(f);
    try {
      // TERBIT untuk invoice XENDIT; nominal ≠ total; invoice TEMPO tanpa pesanan_individu (T-086 v0.4).
      expect(await kodeGalat(terbit(xendit.invoiceId, akun, 7_000))).toBe("SUMBER_TIDAK_SESUAI");
      expect(await kodeGalat(terbit(t.invoiceId, akun, 9_000))).toBe("SUMBER_TIDAK_SESUAI");
      const [p0] = await f.q(`SELECT pembayar_akun_id AS a FROM invoice WHERE id = $1`, [
        tanpaPesanan.invoiceId,
      ]);
      expect(await kodeGalat(terbit(tanpaPesanan.invoiceId, String(p0?.["a"]), 3_000))).toBe(
        "SUMBER_TIDAK_SESUAI",
      );
      await terbit(t.invoiceId, akun, 10_000);
    } finally {
      await matikanTempoUji(f);
    }
    // BAYAR_GATEWAY: pembayaran MENUNGGU; invoice lain; D kliring ≠ jumlah_diterima_rp.
    const menunggu = await f.satu(
      `INSERT INTO pembayaran (invoice_id, metode, jumlah_rp, kunci_idempotensi, tujuan)
       VALUES ($1, 'QRIS', 4000, $2, 'PIUTANG_TEMPO') RETURNING id`,
      [t.invoiceId, `uji-m-${t.invoiceId}`],
    );
    expect(await kodeGalat(posting(rencanaBayar(t.invoiceId, akun, menunggu, 4_000, 4_000)))).toBe(
      "SUMBER_TIDAK_SESUAI",
    );
    await f.q(`UPDATE pembayaran SET status = 'KEDALUWARSA' WHERE id = $1`, [menunggu]);
    const p = await pembayaranTempoUji(f, t.invoiceId, 4_000);
    yatim.push(p);
    expect(await kodeGalat(posting(rencanaBayar(t.invoiceId, akun, p, 5_000, 5_000)))).toBe(
      "SUMBER_TIDAK_SESUAI",
    );
    const lain = await tagihanTerbit([8_000]);
    const pLain = await pembayaranTempoUji(f, lain.invoiceId, 4_000);
    yatim.push(pLain);
    expect(await kodeGalat(posting(rencanaBayar(t.invoiceId, akun, pLain, 4_000, 4_000)))).toBe(
      "SUMBER_TIDAK_SESUAI",
    );
    // BAYAR_GATEWAY dengan pembayaran tujuan TAGIHAN (invoice XENDIT) → invoice jurnal bukan miliknya.
    const pTagihan = await f.satu(
      `INSERT INTO pembayaran (invoice_id, metode, jumlah_rp, kunci_idempotensi) VALUES ($1, 'QRIS', 7000, $2) RETURNING id`,
      [xendit.invoiceId, `uji-x-${xendit.invoiceId}`],
    );
    expect(await kodeGalat(posting(rencanaBayar(t.invoiceId, akun, pTagihan, 7_000, 7_000)))).toBe(
      "SUMBER_TIDAK_SESUAI",
    );
    // TAMPUNG saat piutang TERBUKA.
    expect(
      await kodeGalat(
        posting({
          jenis: "TAMPUNG",
          invoiceId: t.invoiceId,
          akunId: akun,
          kunciIdempotensi: `piutang-tampung:${p}`,
          referensiJenis: "PEMBAYARAN",
          referensiId: p,
          entri: [d("KLIRING_GATEWAY", 4_000), k("TAMPUNGAN_TINJAUAN", 4_000)],
        }),
      ),
    ).toBe("SUMBER_TIDAK_SESUAI");
    // PENGURANGAN: baris invoice lain; kunci bukan bentuk refund sah.
    expect(
      await kodeGalat(
        posting(rencanaKurang(t.invoiceId, akun, lain.barisIds[0] ?? "", 1_000, 1_000)),
      ),
    ).toBe("SUMBER_TIDAK_SESUAI");
    expect(
      await kodeGalat(
        posting({
          ...rencanaKurang(t.invoiceId, akun, t.barisIds[0] ?? "", 1_000, 1_000),
          kunciIdempotensi: "piutang-kurang:palsu",
        }),
      ),
    ).toBe("SUMBER_TIDAK_SESUAI");
    // Kelebihan ke TAMPUNGAN untuk akun AKTIF; bagian piutang ≠ min(c, sisa).
    expect(
      await kodeGalat(
        posting(rencanaBayar(t.invoiceId, akun, p, 4_000, 3_000, { tampung: 1_000 })),
      ),
    ).toBe("SUMBER_TIDAK_SESUAI");
    // K SALDO_PELANGGAN untuk akun DIBEKUKAN.
    await f.q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'UJI' WHERE id = $1`, [
      lain.akunId,
    ]);
    const pBeku = await pembayaranTempoUji(f, lain.invoiceId, 9_000);
    yatim.push(pBeku);
    expect(
      await kodeGalat(
        posting(rencanaBayar(lain.invoiceId, lain.akunId, pBeku, 9_000, 8_000, { saldo: 1_000 })),
      ),
    ).toBe("SUMBER_TIDAK_SESUAI");
    expect(await bersih()).toEqual([]);
  });

  it("TMP-I-07: BAYAR_SALDO, HAPUS_BUKU, LEPAS_TAMPUNGAN di E0 → JENIS_BELUM_AKTIF", async () => {
    const t = await tagihanTerbit([5_000]);
    const id = "0190f1a2-0000-7000-8000-00000000f001";
    for (const [jenis, dAkun, kAkun] of [
      ["BAYAR_SALDO", "SALDO_PELANGGAN", "PIUTANG_TEMPO"],
      ["HAPUS_BUKU", "BEBAN_HAPUS_BUKU", "PIUTANG_TEMPO"],
      ["LEPAS_TAMPUNGAN", "TAMPUNGAN_TINJAUAN", "PIUTANG_TEMPO"],
    ] as const) {
      const r = await kodeGalat(
        posting({
          jenis,
          invoiceId: t.invoiceId,
          akunId: t.akunId,
          kunciIdempotensi: `uji-${jenis}`,
          referensiJenis: "PENGAJUAN_TEMPO",
          referensiId: id,
          entri: [
            dAkun === "SALDO_PELANGGAN" ? d(dAkun, 1_000, "debit-tempo:x") : d(dAkun, 1_000),
            k(kAkun, 1_000),
          ],
        }),
      );
      expect(r).toBe("JENIS_BELUM_AKTIF");
    }
  });

  it("TMP-I-08/09/10: idempotensi — paralel satu jurnal; identitas beda KUNCI_BENTROK; retry setelah sisa berubah", async () => {
    const t = await tagihanTerbit([30_000, 20_000]);
    const b0 = t.barisIds[0] ?? "";
    // TMP-I-08: kunci sama isi sama ×2 paralel.
    const rk = rencanaKurang(t.invoiceId, t.akunId, b0, 30_000, 30_000);
    const [h1, h2] = await Promise.all([posting(rk), posting(rk)]);
    expect(h1.jurnalId).toBe(h2.jurnalId);
    expect([h1.duplikat, h2.duplikat].sort()).toEqual([false, true]);
    const [n] = await f.q(
      `SELECT count(*)::int AS n FROM jurnal_piutang WHERE kunci_idempotensi = $1`,
      [rk.kunciIdempotensi],
    );
    expect(n?.["n"]).toBe(1);
    // TMP-I-09: R beda.
    expect(await kodeGalat(posting(rencanaKurang(t.invoiceId, t.akunId, b0, 29_000, 29_000)))).toBe(
      "KUNCI_BENTROK",
    );
    // TMP-I-10: pembayaran mengubah sisa, lalu PENGURANGAN yang sama diulang dengan pembagian BARU → duplikat.
    const p = await pembayaranTempoUji(f, t.invoiceId, 20_000);
    const bayar = await posting(rencanaBayar(t.invoiceId, t.akunId, p, 20_000, 20_000));
    expect(bayar.statusPiutang).toBe("LUNAS");
    const ulang = await posting(
      rencanaKurang(t.invoiceId, t.akunId, b0, 30_000, 0, { saldo: 30_000 }),
    );
    expect(ulang).toMatchObject({ duplikat: true, jurnalId: h1.jurnalId });
    const [e] = await f.q(
      `SELECT count(*)::int AS n FROM entri_piutang e JOIN jurnal_piutang j ON j.id = e.jurnal_id
        WHERE j.invoice_id = $1`,
      [t.invoiceId],
    );
    expect(e?.["n"]).toBe(6);
    // Invoice → LUNAS oleh repo di transaksi posting (K-10), promo/laporan mengikuti cabang LUNAS.
    const [i] = await f.q(`SELECT status, lunas_pada FROM invoice WHERE id = $1`, [t.invoiceId]);
    expect(i?.["status"]).toBe("LUNAS");
    expect(i?.["lunas_pada"]).not.toBeNull();
    expect(await bersih()).toEqual([]);
  });

  it("TMP-I-11: pembagian curang ditolak; sisa < 0 / dikembalikan > dibayar lewat pemilik → CHECK, rollback", async () => {
    const t = await tagihanTerbit([10_000, 10_000]);
    const p = await pembayaranTempoUji(f, t.invoiceId, 5_000);
    await posting(rencanaBayar(t.invoiceId, t.akunId, p, 5_000, 5_000));
    // R = 10.000, sisa 15.000 → kePiutang wajib 10.000; memaksa 5.000 ke saldo ditolak.
    expect(
      await kodeGalat(
        posting(
          rencanaKurang(t.invoiceId, t.akunId, t.barisIds[0] ?? "", 10_000, 5_000, {
            saldo: 5_000,
          }),
        ),
      ),
    ).toBe("SUMBER_TIDAK_SESUAI");
    expect(
      await galat(
        tx(async (x) => {
          await x.execute(sql`SELECT set_config('nekat.posting_piutang', 'on', true)`);
          await x.execute(
            sql`UPDATE piutang_tempo SET sisa_rp = -1, versi = versi + 1 WHERE invoice_id = ${t.invoiceId}`,
          );
        }),
      ),
    ).toMatch(/piutang_sisa_rentang|piutang_status_sisa/);
    expect(
      await galat(
        tx(async (x) => {
          await x.execute(sql`SELECT set_config('nekat.posting_piutang', 'on', true)`);
          await x.execute(
            sql`UPDATE piutang_tempo SET dikembalikan_rp = 6000, versi = versi + 1 WHERE invoice_id = ${t.invoiceId}`,
          );
        }),
      ),
    ).toMatch(/piutang_dikembalikan_rentang/);
    expect((await bacaPiutang(f.db, t.invoiceId))?.sisaRp).toBe(15_000);
  });

  it("TMP-I-12: dua tagihan tempo TERBUKA akun sama paralel → tepat satu sukses (UK)", async () => {
    const akun = await akunMitraUji(f);
    const a = await tagihanTempoUji(f, akun, [1_000], { yatim: true });
    const b = await tagihanTempoUji(f, akun, [2_000], { yatim: true });
    yatim.push(a.invoiceId, b.invoiceId);
    await nyalakanTempoUji(f);
    try {
      const r = await Promise.allSettled([
        terbit(a.invoiceId, akun, 1_000),
        terbit(b.invoiceId, akun, 2_000),
      ]);
      expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
      const gagal = r.find((x) => x.status === "rejected");
      expect(pesan(gagal?.status === "rejected" ? gagal.reason : null)).toMatch(
        /piutang_tempo_satu_terbuka_uk/,
      );
    } finally {
      await matikanTempoUji(f);
    }
  });

  describe("TMP-I-04 / TMP-I-13 / TMP-I-28: trigger tertunda & UK (peran pemilik memotong fungsi)", () => {
    const sisipJurnal = (
      x: Tx,
      invoiceId: string,
      akunId: string,
      jenis: string,
      kunci: string,
      ref?: string,
    ) =>
      x.execute<{ id: string }>(sql`
        INSERT INTO jurnal_piutang (invoice_id, akun_id, jenis, kunci_idempotensi, referensi_jenis, referensi_id,
                                    waktu_ekonomi)
        VALUES (${invoiceId}, ${akunId}, ${jenis}, ${kunci}, ${ref ? "PEMBAYARAN" : null}, ${ref ?? null}, now())
        RETURNING id`);
    const sisipEntri = (
      x: Tx,
      j: string,
      invoiceId: string,
      akunId: string,
      akunBuku: string,
      arah: "D" | "K",
      n: number,
      kunci: string | null = null,
    ) =>
      x.execute(sql`
        INSERT INTO entri_piutang (jurnal_id, akun_buku, arah, jumlah_rp, invoice_id, akun_id, kunci_ledger_saldo)
        VALUES (${j}, ${akunBuku}, ${arah}, ${n}, ${invoiceId}, ${akunId}, ${kunci})`);
    const dgnPenanda = <T>(fn: (x: Tx) => Promise<T>) =>
      tx(async (x) => {
        await x.execute(sql`SELECT set_config('nekat.posting_piutang', 'on', true)`);
        return fn(x);
      });

    it("TMP-I-04: jurnal tidak seimbang & jurnal tanpa entri ditolak saat commit", async () => {
      const t = await tagihanTerbit([5_000]);
      expect(
        await galat(
          dgnPenanda(async (x) => {
            const j = String(
              (await sisipJurnal(x, t.invoiceId, t.akunId, "PENGURANGAN", "uji-timpang")).rows[0]
                ?.id,
            );
            await sisipEntri(x, j, t.invoiceId, t.akunId, "PENGURANGAN_PENJUALAN", "D", 100);
            await sisipEntri(x, j, t.invoiceId, t.akunId, "PIUTANG_TEMPO", "K", 90);
          }),
        ),
      ).toMatch(/jurnal_piutang_seimbang/);
      expect(
        await galat(
          dgnPenanda((x) => sisipJurnal(x, t.invoiceId, t.akunId, "PENGURANGAN", "uji-kosong")),
        ),
      ).toMatch(/jurnal_piutang_seimbang/);
      // Entri dengan invoice berbeda dari jurnalnya ditolak seketika.
      const lain = await tagihanTerbit([1_000]);
      expect(
        await galat(
          dgnPenanda(async (x) => {
            const j = String(
              (await sisipJurnal(x, t.invoiceId, t.akunId, "PENGURANGAN", "uji-silang")).rows[0]
                ?.id,
            );
            await sisipEntri(x, j, lain.invoiceId, t.akunId, "PENGURANGAN_PENJUALAN", "D", 1);
          }),
        ),
      ).toMatch(/entri_piutang: invoice\/akun/);
    });

    it("TMP-I-13: SALDO_PELANGGAN tanpa pasangan ledger_saldo; TAMPUNGAN tanpa tinjauan → ditolak saat commit", async () => {
      const t = await tagihanTerbit([5_000]);
      expect(
        await galat(
          dgnPenanda(async (x) => {
            const j = String(
              (await sisipJurnal(x, t.invoiceId, t.akunId, "PENGURANGAN", "uji-yatim-saldo"))
                .rows[0]?.id,
            );
            await sisipEntri(x, j, t.invoiceId, t.akunId, "PENGURANGAN_PENJUALAN", "D", 100);
            await sisipEntri(
              x,
              j,
              t.invoiceId,
              t.akunId,
              "SALDO_PELANGGAN",
              "K",
              100,
              "refund:uji-yatim",
            );
          }),
        ),
      ).toMatch(/entri_piutang_saldo_berpasangan/);
      expect(
        await galat(
          dgnPenanda(async (x) => {
            const j = String(
              (await sisipJurnal(x, t.invoiceId, t.akunId, "PENGURANGAN", "uji-yatim-tamp")).rows[0]
                ?.id,
            );
            await sisipEntri(x, j, t.invoiceId, t.akunId, "PENGURANGAN_PENJUALAN", "D", 100);
            await sisipEntri(x, j, t.invoiceId, t.akunId, "TAMPUNGAN_TINJAUAN", "K", 100);
          }),
        ),
      ).toMatch(/entri_piutang_tampungan_bertinjauan/);
    });

    it("TMP-I-28: dua jurnal BAYAR_GATEWAY/TAMPUNG untuk pembayaran yang sama (kunci beda) → UK parsial", async () => {
      const t = await tagihanTerbit([5_000]);
      const p = await pembayaranTempoUji(f, t.invoiceId, 5_000);
      await posting(rencanaBayar(t.invoiceId, t.akunId, p, 5_000, 5_000));
      expect(
        await galat(
          dgnPenanda((x) =>
            sisipJurnal(x, t.invoiceId, t.akunId, "TAMPUNG", `piutang-tampung:${p}`, p),
          ),
        ),
      ).toMatch(/jurnal_piutang_satu_per_pembayaran_uk/);
      // Fungsi posting juga menolak kunci yang bukan turunan pembayaran (sebelum sempat ke UK).
      expect(
        await kodeGalat(
          posting({
            ...rencanaBayar(t.invoiceId, t.akunId, p, 5_000, 0, { saldo: 5_000 }),
            kunciIdempotensi: "piutang-bayar:lain",
          }),
        ),
      ).toBe("SUMBER_TIDAK_SESUAI");
    });

    it("append-only: UPDATE/DELETE jurnal & entri, DELETE/TRUNCATE piutang ditolak (juga pemilik)", async () => {
      const t = await tagihanTerbit([5_000]);
      expect(
        await galat(
          f.q(`UPDATE jurnal_piutang SET alasan = 'ubah' WHERE invoice_id = $1`, [t.invoiceId]),
        ),
      ).toMatch(/append-only/);
      expect(
        await galat(f.q(`DELETE FROM entri_piutang WHERE invoice_id = $1`, [t.invoiceId])),
      ).toMatch(/append-only/);
      expect(
        await galat(f.q(`DELETE FROM piutang_tempo WHERE invoice_id = $1`, [t.invoiceId])),
      ).toMatch(/append-only/);
      for (const tabel of ["piutang_tempo", "jurnal_piutang", "entri_piutang"]) {
        expect(await galat(f.q(`TRUNCATE ${tabel} CASCADE`))).toMatch(/TRUNCATE tidak diizinkan/);
      }
      // Tanpa penanda (walau pemilik): INSERT/UPDATE ditolak penjaga.
      expect(
        await galat(
          f.q(`UPDATE piutang_tempo SET versi = versi + 1 WHERE invoice_id = $1`, [t.invoiceId]),
        ),
      ).toMatch(/hanya ditulis lewat posting_jurnal_piutang/);
    });
  });

  it("TMP-I-14: akun DIBEKUKAN — kelebihan & bagian kembali ke TAMPUNGAN + tinjauan DANA_DITAHAN, tanpa ledger_saldo", async () => {
    const a = await tagihanTerbit([10_000, 10_000]);
    const b = await tagihanTerbit([10_000]);
    for (const x of [a, b]) {
      await f.q(`UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'UJI' WHERE id = $1`, [
        x.akunId,
      ]);
    }
    // BAYAR_GATEWAY 25.000 atas sisa 20.000 → 5.000 ditampung.
    const p = await pembayaranTempoUji(f, a.invoiceId, 25_000);
    await tx(async (x) => {
      const h = await postingJurnal(
        x,
        rencanaBayar(a.invoiceId, a.akunId, p, 25_000, 20_000, { tampung: 5_000 }),
      );
      expect(h.statusPiutang).toBe("LUNAS");
      await tinjauanDitahan(x, a.invoiceId, `piutang-bayar:${p}`);
    });
    // PENGURANGAN atas piutang LUNAS akun beku (invoice b: dibayar 10.000, lalu refund baris 10.000 → tampungan).
    const pb = await pembayaranTempoUji(f, b.invoiceId, 10_000);
    await posting(rencanaBayar(b.invoiceId, b.akunId, pb, 10_000, 10_000));
    await tx(async (x) => {
      const r = rencanaKurang(b.invoiceId, b.akunId, b.barisIds[0] ?? "", 10_000, 0, {
        tampung: 10_000,
      });
      await postingJurnal(x, r);
      await tinjauanDitahan(x, b.invoiceId, r.kunciIdempotensi);
    });
    expect(await bacaPiutang(f.db, b.invoiceId)).toMatchObject({
      dibayarRp: 10_000,
      dikembalikanRp: 10_000,
    });
    const [n] = await f.q(
      `SELECT count(*)::int AS n FROM ledger_saldo WHERE invoice_id IN ($1, $2)`,
      [a.invoiceId, b.invoiceId],
    );
    expect(n?.["n"]).toBe(0);
    expect(await bersih()).toEqual([]);
  });

  it("kelebihan bayar akun AKTIF: jurnal dulu, lalu kreditKelebihanTempo (sebelum posting → PASANGAN_TIDAK_ADA)", async () => {
    const t = await tagihanTerbit([10_000]);
    const p = await pembayaranTempoUji(f, t.invoiceId, 12_000);
    expect(
      await kodeGalat(tx((x) => kreditKelebihanTempo(x, { pembayaranId: p, jumlahRp: 2_000 }))),
    ).toBe("PASANGAN_TIDAK_ADA");
    let kodeBeda = "";
    await tx(async (x) => {
      await postingJurnal(
        x,
        rencanaBayar(t.invoiceId, t.akunId, p, 12_000, 10_000, { saldo: 2_000 }),
      );
      kodeBeda = await kodeGalat(kreditKelebihanTempo(x, { pembayaranId: p, jumlahRp: 1_999 }));
    }).catch(() => undefined);
    expect(kodeBeda).toBe("KUNCI_BENTROK");
    await tx(async (x) => {
      await postingJurnal(
        x,
        rencanaBayar(t.invoiceId, t.akunId, p, 12_000, 10_000, { saldo: 2_000 }),
      );
      const h = await kreditKelebihanTempo(x, { pembayaranId: p, jumlahRp: 2_000 });
      expect(h).toMatchObject({ ok: true, duplikat: false, saldoSesudahRp: 2_000 });
    });
    // Tanpa kredit saldo di transaksi yang sama → trigger tertunda menolak (arah jurnal → ledger).
    const t2 = await tagihanTerbit([1_000]);
    const p2 = await pembayaranTempoUji(f, t2.invoiceId, 1_500);
    yatim.push(p2);
    expect(
      await galat(posting(rencanaBayar(t2.invoiceId, t2.akunId, p2, 1_500, 1_000, { saldo: 500 }))),
    ).toMatch(/entri_piutang_saldo_berpasangan/);
    expect(await bersih()).toEqual([]);
  });

  it("TMP-I-15: transisi pembayaran tempo (K-11) & penjaga tujuan", async () => {
    const t = await tagihanTerbit([5_000]);
    const xAkun = await f.akun();
    const xInv = await tagihanTempoUji(f, xAkun.id, [5_000], { metode: "XENDIT" });
    const baru = async (inv: string, tujuan: string) =>
      f.satu(
        `INSERT INTO pembayaran (invoice_id, metode, jumlah_rp, kunci_idempotensi, tujuan)
         VALUES ($1, 'QRIS', 5000, $2, $3) RETURNING id`,
        [inv, `uji-${inv}-${Math.random()}`, tujuan],
      );
    // Tujuan harus sesuai metode invoice; tidak bisa diubah.
    expect(await galat(baru(t.invoiceId, "TAGIHAN"))).toMatch(/pembayaran_tujuan/);
    expect(await galat(baru(xInv.invoiceId, "PIUTANG_TEMPO"))).toMatch(/pembayaran_tujuan/);
    const pt = await baru(t.invoiceId, "PIUTANG_TEMPO");
    expect(
      await galat(f.q(`UPDATE pembayaran SET tujuan = 'TAGIHAN' WHERE id = $1`, [pt])),
    ).toMatch(/pembayaran_tujuan/);
    // PIUTANG_TEMPO → LUNAS / LUNAS_TERLAMBAT ditolak (fallback W6 gagal keras, TMP-I-18 lapis DB).
    for (const st of ["LUNAS", "LUNAS_TERLAMBAT"]) {
      expect(
        await galat(
          f.q(`UPDATE pembayaran SET status = $2, paid_at_gateway = now() WHERE id = $1`, [pt, st]),
        ),
      ).toMatch(/pembayaran_tujuan/);
    }
    // TAGIHAN → DITERIMA_TEMPO ditolak.
    const px = await baru(xInv.invoiceId, "TAGIHAN");
    expect(
      await galat(
        f.q(
          `UPDATE pembayaran SET status = 'DITERIMA_TEMPO', paid_at_gateway = now(), jumlah_diterima_rp = 5000 WHERE id = $1`,
          [px],
        ),
      ),
    ).toMatch(/pembayaran_tujuan/);
    // DITERIMA_TEMPO wajib nominal capture.
    expect(
      await galat(
        f.q(
          `UPDATE pembayaran SET status = 'DITERIMA_TEMPO', paid_at_gateway = now() WHERE id = $1`,
          [pt],
        ),
      ),
    ).toMatch(/pembayaran_jumlah_diterima/);
    await f.q(`UPDATE pembayaran SET status = 'KEDALUWARSA' WHERE id = $1`, [pt]);
    // KEDALUWARSA / GAGAL → DITERIMA_TEMPO diterima (K-11); DITERIMA_TEMPO final.
    for (const awal of ["KEDALUWARSA", "GAGAL"]) {
      const p = await baru(t.invoiceId, "PIUTANG_TEMPO");
      yatim.push(p);
      await f.q(
        `UPDATE pembayaran SET status = $2, alasan_gagal = CASE WHEN $2 = 'GAGAL' THEN 'GAGAL_GATEWAY' END WHERE id = $1`,
        [p, awal],
      );
      await f.q(
        `UPDATE pembayaran SET status = 'DITERIMA_TEMPO', alasan_gagal = NULL, paid_at_gateway = now(),
           jumlah_diterima_rp = 5000 WHERE id = $1`,
        [p],
      );
      expect(
        await galat(f.q(`UPDATE pembayaran SET status = 'KEDALUWARSA' WHERE id = $1`, [p])),
      ).toMatch(/pembayaran_status_akhir/);
    }
  });

  it("TMP-I-16: refund ganda lintas alasan atas baris tempo → MELEBIHI_DIBAYAR / TAGIHAN_TEMPO_LEWAT_PIU", async () => {
    const t = await tagihanTerbit([10_000, 5_000]);
    const b0 = t.barisIds[0] ?? "";
    await posting(rencanaKurang(t.invoiceId, t.akunId, b0, 10_000, 10_000));
    const alokasi = `ALOKASI:cutoff:0190f1a2-0000-7000-8000-00000000e001`;
    expect(
      await kodeGalat(
        posting(rencanaKurang(t.invoiceId, t.akunId, b0, 1_000, 1_000, { alasan: alokasi })),
      ),
    ).toBe("MELEBIHI_DIBAYAR");
    expect(
      await kodeGalat(
        tx((x) =>
          kredit(x, {
            akunId: t.akunId,
            jumlahRp: 1_000,
            sumber: { jenis: "REFUND", alasan: "STOK_HABIS", barisInvoiceId: b0 },
          }),
        ),
      ),
    ).toBe("TAGIHAN_TEMPO_LEWAT_PIU");
    const [v] = await f.q(
      `SELECT jumlah_rp::int AS n FROM pengembalian_per_baris WHERE baris_id = $1`,
      [b0],
    );
    expect(v?.["n"]).toBe(10_000);
    // Per invoice: Σ R ≤ total (baris kedua 5.000 + ongkir/slot batal 1 rupiah lebih → ditolak).
    await posting(rencanaKurang(t.invoiceId, t.akunId, t.barisIds[1] ?? "", 5_000, 5_000));
    expect((await bacaPiutang(f.db, t.invoiceId))?.status).toBe("LUNAS");
    const [pi] = await f.q(
      `SELECT slot_kirim_id AS s FROM pesanan_individu WHERE invoice_id = $1`,
      [t.invoiceId],
    );
    const slot = String(pi?.["s"]);
    await f.q(`UPDATE slot_kirim SET status = 'DIBATALKAN' WHERE id = $1`, [slot]);
    expect(
      await kodeGalat(
        posting({
          jenis: "PENGURANGAN",
          invoiceId: t.invoiceId,
          akunId: t.akunId,
          kunciIdempotensi: `piutang-kurang:refund:${t.invoiceId}:SLOT_BATAL:${slot}`,
          referensiJenis: "INVOICE",
          referensiId: t.invoiceId,
          entri: [
            d("PENGURANGAN_PENJUALAN", 1),
            k("SALDO_PELANGGAN", 1, `refund:${t.invoiceId}:SLOT_BATAL:${slot}`),
          ],
        }),
      ),
    ).toBe("MELEBIHI_DIBAYAR");
    expect(await bersih()).toEqual([]);
  });

  it("TMP-I-27: refund 100% baris tempo sebagian ke saldo — jurnal dulu, lalu kreditRefundTempo tanpa hitung ulang §2.6", async () => {
    const t = await tagihanTerbit([60_000, 40_000]);
    const a = t.barisIds[0] ?? "";
    const p = await pembayaranTempoUji(f, t.invoiceId, 70_000);
    await posting(rencanaBayar(t.invoiceId, t.akunId, p, 70_000, 70_000));
    const sumber = { jenis: "REFUND", alasan: "STOK_HABIS", barisInvoiceId: a } as const;
    // Sebelum posting → PASANGAN_TIDAK_ADA.
    expect(
      await kodeGalat(
        tx((x) => kreditRefundTempo(x, { invoiceId: t.invoiceId, sumber, jumlahRp: 30_000 })),
      ),
    ).toBe("PASANGAN_TIDAK_ADA");
    await tx(async (x) => {
      const h = await postingJurnal(
        x,
        rencanaKurang(t.invoiceId, t.akunId, a, 60_000, 30_000, { saldo: 30_000 }),
      );
      expect(h.statusPiutang).toBe("LUNAS");
      const r = await kreditRefundTempo(x, { invoiceId: t.invoiceId, sumber, jumlahRp: 30_000 });
      expect(r).toMatchObject({ ok: true, duplikat: false, saldoSesudahRp: 30_000 });
      // Replay di transaksi yang sama = duplikat.
      expect(
        await kreditRefundTempo(x, { invoiceId: t.invoiceId, sumber, jumlahRp: 30_000 }),
      ).toMatchObject({
        duplikat: true,
      });
    });
    const [v] = await f.q(
      `SELECT jumlah_rp::int AS n FROM pengembalian_per_baris WHERE baris_id = $1`,
      [a],
    );
    expect(v?.["n"]).toBe(60_000);
    const [vi] = await f.q(
      `SELECT jumlah_rp::int AS n FROM pengembalian_per_invoice WHERE invoice_id = $1`,
      [t.invoiceId],
    );
    expect(vi?.["n"]).toBe(60_000);
    expect(await bacaPiutang(f.db, t.invoiceId)).toMatchObject({
      sisaRp: 0,
      dibayarRp: 70_000,
      dikembalikanRp: 30_000,
      status: "LUNAS",
    });
    // Refund kedua apa pun atas baris itu.
    const alokasi = `ALOKASI:cutoff:0190f1a2-0000-7000-8000-00000000e003`;
    expect(
      await kodeGalat(
        posting(rencanaKurang(t.invoiceId, t.akunId, a, 1, 0, { alasan: alokasi, saldo: 1 })),
      ),
    ).toBe("MELEBIHI_DIBAYAR");
    expect(await bersih()).toEqual([]);
  });

  it("TMP-I-17: regresi pagar XENDIT & grup (termasuk baris pesanan individu — perbaikan wajibDalamNilaiBarangPeserta)", async () => {
    // (a) Refund ganda baris XENDIT individu: sebelum T-087 refund STOK_HABIS baris individu selalu gagal
    // "Baris barang tidak ditemukan" (peserta NULL = NULL). Sekarang: pertama lolos, kedua MELEBIHI_DIBAYAR.
    const ak = await f.akun();
    const x = await tagihanTempoUji(f, ak.id, [8_000, 2_000], {
      metode: "XENDIT",
      status: "LUNAS",
    });
    const b0 = x.barisIds[0] ?? "";
    const h = await tx((t) =>
      kredit(t, {
        akunId: ak.id,
        jumlahRp: 8_000,
        sumber: { jenis: "REFUND", alasan: "STOK_HABIS", barisInvoiceId: b0 },
      }),
    );
    expect(h).toMatchObject({ ok: true, duplikat: false });
    const alokasi = {
      jenis: "REFUND",
      alasan: "ALOKASI",
      barisInvoiceId: b0,
      jobCutoffId: "cutoff:0190f1a2-0000-7000-8000-00000000e004",
    } as const;
    expect(
      await kodeGalat(tx((t) => kredit(t, { akunId: ak.id, jumlahRp: 1, sumber: alokasi }))),
    ).toBe("MELEBIHI_DIBAYAR");

    // Grup: 1 peserta, baris BARANG 20.000 (10.000 × 2), total invoice 21.000.
    const host = await f.akun();
    const g = await f.grup({
      cutOff: new Date(Date.now() + 86_400_000),
      status: "TAGIHAN_TERBIT",
      peserta: [{ akun: host, peran: "HOST" }],
    });
    const pes = g.peserta[0]?.pesertaId ?? "";
    const inv = await f.invoice({
      grupId: g.grupId,
      pembayar: host.id,
      peserta: [pes],
      terbit: new Date(),
      kedaluwarsa: new Date(Date.now() + 3_600_000),
      totalRp: 21_000,
      status: "LUNAS",
    });
    const [bg] = await f.q(`SELECT id FROM baris_invoice WHERE invoice_id = $1`, [inv]);
    const barisGrup = String(bg?.["id"]);
    // (b) refund baris 15.000 + SELISIH_HARGA peserta melebihi nilai barang (20.000).
    await tx((t) =>
      kredit(t, {
        akunId: host.id,
        jumlahRp: 15_000,
        sumber: { jenis: "REFUND", alasan: "STOK_HABIS", barisInvoiceId: barisGrup },
      }),
    );
    const selisih = {
      jenis: "SELISIH_HARGA",
      invoiceId: inv,
      grupId: g.grupId,
      pesertaId: pes,
    } as const;
    expect(
      await kodeGalat(tx((t) => kredit(t, { akunId: host.id, jumlahRp: 5_001, sumber: selisih }))),
    ).toBe("MELEBIHI_DIBAYAR");
    // (c) REFUND_ONGKIR peserta tetap dihitung di dana peserta (Σ baris peserta 20.000; sudah 15.000).
    const ongkir = { jenis: "REFUND_ONGKIR", invoiceId: inv, pesertaId: pes } as const;
    expect(
      await kodeGalat(tx((t) => kredit(t, { akunId: host.id, jumlahRp: 5_001, sumber: ongkir }))),
    ).toBe("MELEBIHI_DIBAYAR");
    await tx((t) => kredit(t, { akunId: host.id, jumlahRp: 3_000, sumber: ongkir }));
    // SELISIH 2.001 melebihi dana peserta (15.000 + 3.000 + 2.001 > 20.000) walau nilai barang cukup.
    expect(
      await kodeGalat(tx((t) => kredit(t, { akunId: host.id, jumlahRp: 2_001, sumber: selisih }))),
    ).toBe("MELEBIHI_DIBAYAR");
    await tx((t) => kredit(t, { akunId: host.id, jumlahRp: 2_000, sumber: selisih }));
    // (d) per invoice: Σ = 20.000 ≤ 21.000; view = ledger lama.
    const [vi] = await f.q(
      `SELECT (SELECT jumlah_rp FROM pengembalian_per_invoice WHERE invoice_id = $1)::int AS v,
              (SELECT sum(jumlah_rp) FROM ledger_saldo WHERE invoice_id = $1
                AND jenis IN ('REFUND', 'REFUND_ONGKIR', 'SELISIH_HARGA'))::int AS l`,
      [inv],
    );
    expect(vi).toEqual({ v: 20_000, l: 20_000 });
  });

  it("TMP-I-19: invoice TEMPO → LUNAS hanya saat piutang LUNAS; TEMPO → DIBATALKAN ditolak (K-10)", async () => {
    const t = await tagihanTerbit([4_000]);
    expect(
      await galat(
        f.q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = now() WHERE id = $1`, [t.invoiceId]),
      ),
    ).toMatch(/invoice_status_akhir/);
    expect(
      await galat(f.q(`UPDATE invoice SET status = 'DIBATALKAN' WHERE id = $1`, [t.invoiceId])),
    ).toMatch(/invoice_status_akhir|invoice_tempo_status/);
    // Fungsi posting langsung (tanpa repo) → piutang LUNAS dan invoice TEMPO → LUNAS di dalam fungsi (atomik).
    const kunci = `piutang-kurang:refund:${t.barisIds[0]}:STOK_HABIS`;
    await fnPosting({
      jenis: "PENGURANGAN",
      invoice_id: t.invoiceId,
      akun_id: t.akunId,
      kunci_idempotensi: kunci,
      referensi_jenis: "BARIS_INVOICE",
      referensi_id: t.barisIds[0],
      entri: [
        { akun_buku: "PENGURANGAN_PENJUALAN", arah: "D", jumlah_rp: 4000 },
        { akun_buku: "PIUTANG_TEMPO", arah: "K", jumlah_rp: 4000 },
      ],
    });
    const [i0] = await f.q(
      `SELECT i.status, i.lunas_pada = j.waktu_ekonomi AS cocok FROM invoice i
         JOIN jurnal_piutang j ON j.invoice_id = i.id AND j.kunci_idempotensi = $2 WHERE i.id = $1`,
      [t.invoiceId, kunci],
    );
    expect(i0).toEqual({ status: "LUNAS", cocok: true });
  });

  it("TMP-I-20: reservasi promo pada tagihan TEMPO diterima (K-5) dan TERPAKAI setelah LUNAS", async () => {
    const akun = await akunMitraUji(f);
    const t = await tagihanTempoUji(f, akun, [6_000]);
    const aturan = await f.satu(
      `INSERT INTO aturan_gratis_ongkir (nama, berlaku_mulai, berlaku_sampai, aktif)
       VALUES ('Uji tempo', now() - interval '1 day', now() + interval '1 day', true) RETURNING id`,
    );
    const pakai = await f.satu(
      `INSERT INTO pemakaian_promo (aturan_gratis_ongkir_id, invoice_id, akun_id) VALUES ($1, $2, $3) RETURNING id`,
      [aturan, t.invoiceId, akun],
    );
    await posting(rencanaKurang(t.invoiceId, akun, t.barisIds[0] ?? "", 6_000, 6_000));
    const [p] = await f.q(`SELECT status FROM pemakaian_promo WHERE id = $1`, [pakai]);
    expect(p?.["status"]).toBe("TERPAKAI");
  });

  it("TMP-I-21: paritas predikat siap diproses — SQL = domain = cek_paket_individu = klaim outbox = hentikanPickingBatal = INVOICE_INDIVIDU_SIAP", async () => {
    const kombinasi: [metode: "XENDIT" | "COD" | "TEMPO", status: string][] = [
      ["XENDIT", "DITERBITKAN"],
      ["XENDIT", "LUNAS"],
      ["XENDIT", "KEDALUWARSA"],
      ["XENDIT", "DIBATALKAN"],
      ["COD", "DITERBITKAN"],
      ["COD", "LUNAS"],
      ["COD", "DIBATALKAN"],
      ["TEMPO", "TEMPO"],
      ["TEMPO", "LUNAS"],
    ];
    // Fungsi SQL vs domain untuk SEMUA metode × status (termasuk kombinasi yang tidak mungkin disimpan).
    const METODE = ["XENDIT", "COD", "TEMPO", "LAIN"];
    const STATUS = ["DITERBITKAN", "LUNAS", "KEDALUWARSA", "DIBATALKAN", "DIGANTI", "TEMPO"];
    const r = await f.q(
      `SELECT m, s, invoice_siap_diproses(m, s) AS v FROM unnest($1::text[]) m, unnest($2::text[]) s`,
      [METODE, STATUS],
    );
    for (const b of r) expect(b["v"]).toBe(invoiceSiapDiproses(String(b["m"]), String(b["s"])));
    expect(await f.q(`SELECT invoice_siap_diproses(NULL, 'LUNAS') AS v`)).toEqual([{ v: false }]);

    const sekarang = new Date(Date.now() + 2 * 86_400_000);
    const kasus: { id: string; siap: boolean; slot: string }[] = [];
    for (const [m, s] of kombinasi) {
      const akun = m === "TEMPO" ? await akunMitraUji(f) : (await f.akun()).id;
      const t = await tagihanTempoUji(f, akun, [1_000], {
        metode: m,
        status: s,
        yatim: m === "TEMPO",
      });
      if (m === "TEMPO") yatim.push(t.invoiceId);
      const [pi] = await f.q(`SELECT slot_kirim_id FROM pesanan_individu WHERE invoice_id = $1`, [
        t.invoiceId,
      ]);
      await f.q(
        `INSERT INTO outbox (jenis, kunci_idempotensi, payload, invoice_id, kirim_setelah) VALUES ('PICKING', $1, '{}', $2, now() - interval '1 minute')`,
        [`picking:${t.invoiceId}:v1`, t.invoiceId],
      );
      kasus.push({
        id: t.invoiceId,
        siap: invoiceSiapDiproses(m, s),
        slot: String(pi?.["slot_kirim_id"]),
      });
    }
    const ids = kasus.map((c) => c.id);
    const siapDomain = kasus
      .filter((c) => c.siap)
      .map((c) => c.id)
      .sort();
    // INVOICE_INDIVIDU_SIAP (pengiriman.ts).
    const viaPengiriman = await f.db.execute<{ id: string }>(
      sql`SELECT i.id FROM invoice i WHERE i.id = ANY(${`{${ids.join(",")}}`}::uuid[]) AND ${INVOICE_INDIVIDU_SIAP}`,
    );
    expect(viaPengiriman.rows.map((x) => x.id).sort()).toEqual(siapDomain);
    // Klaim outbox picking (outbox-picking.ts).
    const klaim = await buatRepoOutboxPicking(f.db, { sumberStok: "gudang" }).klaim(
      500,
      sekarang,
      60_000,
    );
    const diklaim = await f.q(`SELECT invoice_id FROM outbox WHERE id = ANY($1::uuid[])`, [
      klaim.map((x) => x.id),
    ]);
    expect(
      diklaim
        .map((x) => String(x["invoice_id"]))
        .filter((x) => ids.includes(x))
        .sort(),
    ).toEqual(siapDomain);
    // hentikanPickingBatal (pesanan-individu-siap.ts): yang tidak siap dihentikan.
    await f.q(`UPDATE outbox SET kirim_setelah = now() WHERE invoice_id = ANY($1::uuid[])`, [ids]);
    await buatRepoPesananIndividuSiap(f.db).hentikanPickingBatal(500, sekarang);
    const berhenti = await f.q(
      `SELECT invoice_id FROM outbox WHERE invoice_id = ANY($1::uuid[]) AND status = 'KEDALUWARSA'`,
      [ids],
    );
    expect(berhenti.map((x) => String(x["invoice_id"])).sort()).toEqual(
      kasus
        .filter((c) => !c.siap)
        .map((c) => c.id)
        .sort(),
    );
    // cek_paket_individu (trigger 0023 → 0040).
    for (const c of kasus) {
      const ins = f.q(
        `INSERT INTO paket (invoice_id, slot_kirim_id, nomor, cara_kirim, drop_point_id)
         SELECT p.invoice_id, p.slot_kirim_id, 1, p.cara_kirim, p.drop_point_id FROM pesanan_individu p WHERE p.invoice_id = $1`,
        [c.id],
      );
      if (c.siap) await ins;
      else expect(await galat(ins)).toMatch(/paket_individu: pesanan .* tidak siap diproses/);
    }
  });

  it("TMP-I-22: tagihan TEMPO tidak tersentuh sapuan TTL J-01; sapuan picking memilih TEMPO", async () => {
    const t = await tagihanTerbit([2_000]);
    const jauh = new Date(Date.now() + 400 * 86_400_000);
    const calon = await buatRepoTtl(f.db).sapuJatuhTempo(jauh, 0, 10_000);
    expect(JSON.stringify(calon)).not.toContain(t.invoiceId);
    const [i] = await f.q(`SELECT status FROM invoice WHERE id = $1`, [t.invoiceId]);
    expect(i?.["status"]).toBe("TEMPO");
    // Sapuan picking individu (cabang TEMPO UNION ALL) memasukkan tagihan tempo ke outbox PICKING.
    const sekarang = new Date();
    await buatRepoPesananIndividuSiap(f.db).sapuLunasXendit(10_000, sekarang);
    const o = await f.q(
      `SELECT kunci_idempotensi FROM outbox WHERE invoice_id = $1 AND jenis = 'PICKING'`,
      [t.invoiceId],
    );
    expect(o).toEqual([{ kunci_idempotensi: `picking:${t.invoiceId}:v1` }]);
    const tinjau = await f.q(
      `SELECT data->>'sumber' AS s FROM antrean_tinjauan WHERE entitas_id = $1 AND jenis = 'PICKING_GAGAL'`,
      [t.invoiceId],
    );
    expect(tinjau).toEqual([]);
  });

  describe("pengerasan review T-087 (O-1, O-2, O-3)", () => {
    it("O-1: PENGURANGAN `keluhan:` / `refund_ongkir:` palsu dan SLOT_BATAL tanpa slot batal yang terbukti → ditolak", async () => {
      const t = await tagihanTerbit([5_000]);
      const acak = "0190f1a2-0000-7000-8000-0000000cafe1";
      const kurangInvoice = (asli: string, r = 1_000) =>
        posting({
          jenis: "PENGURANGAN",
          invoiceId: t.invoiceId,
          akunId: t.akunId,
          kunciIdempotensi: `piutang-kurang:${asli}`,
          referensiJenis: "INVOICE",
          referensiId: t.invoiceId,
          entri: [d("PENGURANGAN_PENJUALAN", r), k("PIUTANG_TEMPO", r)],
        });
      expect(await kodeGalat(kurangInvoice(`keluhan:${acak}`))).toBe("SUMBER_TIDAK_SESUAI");
      expect(await kodeGalat(kurangInvoice(`refund_ongkir:${t.invoiceId}:${acak}`))).toBe(
        "SUMBER_TIDAK_SESUAI",
      );
      // Slot acak, lalu slot pesanan sendiri yang masih DIBUKA → ditolak; setelah slot DIBATALKAN → diterima.
      expect(await kodeGalat(kurangInvoice(`refund:${t.invoiceId}:SLOT_BATAL:${acak}`))).toBe(
        "SUMBER_TIDAK_SESUAI",
      );
      const [pi] = await f.q(
        `SELECT slot_kirim_id AS s FROM pesanan_individu WHERE invoice_id = $1`,
        [t.invoiceId],
      );
      const slot = String(pi?.["s"]);
      expect(await kodeGalat(kurangInvoice(`refund:${t.invoiceId}:SLOT_BATAL:${slot}`))).toBe(
        "SUMBER_TIDAK_SESUAI",
      );
      await f.q(`UPDATE slot_kirim SET status = 'DIBATALKAN' WHERE id = $1`, [slot]);
      const h = await kurangInvoice(`refund:${t.invoiceId}:SLOT_BATAL:${slot}`, 5_000);
      expect(h).toMatchObject({ duplikat: false, statusPiutang: "LUNAS" });
      expect(await bersih()).toEqual([]);
    });

    it("O-2: kunci ledger entri SALDO_PELANGGAN wajib kunci asli / kelebihan-tempo; jenis ledger pasangan diperiksa", async () => {
      const t = await tagihanTerbit([10_000]);
      const p = await pembayaranTempoUji(f, t.invoiceId, 12_000);
      // BAYAR_GATEWAY dengan kunci saldo lain.
      const salahBayar = rencanaBayar(t.invoiceId, t.akunId, p, 12_000, 10_000);
      expect(
        await kodeGalat(
          posting({
            ...salahBayar,
            entri: [
              ...salahBayar.entri,
              k("SALDO_PELANGGAN", 2_000, `refund:${t.barisIds[0]}:STOK_HABIS`),
            ],
          }),
        ),
      ).toBe("SUMBER_TIDAK_SESUAI");
      await tx(async (x) => {
        await postingJurnal(
          x,
          rencanaBayar(t.invoiceId, t.akunId, p, 12_000, 10_000, { saldo: 2_000 }),
        );
        await kreditKelebihanTempo(x, { pembayaranId: p, jumlahRp: 2_000 });
      });
      // PENGURANGAN (piutang LUNAS, dibayar 10.000) dengan kunci saldo bukan kunci refund asli.
      const b0 = t.barisIds[0] ?? "";
      const r = rencanaKurang(t.invoiceId, t.akunId, b0, 3_000, 0);
      expect(
        await kodeGalat(
          posting({
            ...r,
            entri: [...r.entri, k("SALDO_PELANGGAN", 3_000, `kelebihan-tempo:${p}`)],
          }),
        ),
      ).toBe("SUMBER_TIDAK_SESUAI");
      // Kunci benar tetapi baris ledger pasangannya berjenis salah (disisipkan pemilik) → trigger tertunda menolak.
      const kunciAsli = `refund:${b0}:STOK_HABIS`;
      expect(
        await galat(
          tx(async (x) => {
            await x.execute(sql`
              INSERT INTO ledger_saldo (akun_id, jumlah_rp, jenis, kunci_idempotensi, referensi_jenis, referensi_id,
                                        invoice_id, saldo_sesudah_rp)
              VALUES (${t.akunId}, 3000, 'KELEBIHAN_TEMPO', ${kunciAsli}, 'BARIS_INVOICE', ${b0}, ${t.invoiceId},
                      5000)`);
            await postingJurnal(
              x,
              rencanaKurang(t.invoiceId, t.akunId, b0, 3_000, 0, { saldo: 3_000 }),
            );
          }),
        ),
      ).toMatch(/entri_piutang_saldo_berpasangan/);
      expect(await bersih()).toEqual([]);
    });

    it("O-3: invoice TEMPO tanpa jurnal TERBIT tidak bisa di-commit (flag mati → invoice tempo mustahil)", async () => {
      const m = await akunMitraUji(f);
      const sisip = (nomor: string) =>
        f.q(
          `INSERT INTO invoice (nomor, pembayar_akun_id, diterbitkan_pada, total_rp, subtotal_barang_rp, sisa_bayar_rp,
             jenis_pesanan, metode_bayar, status)
           VALUES ($1, $2, now(), 1000, 1000, 1000, 'INDIVIDU', 'TEMPO', 'TEMPO')`,
          [nomor, m],
        );
      expect(await galat(sisip(`INV-O3-${m.slice(0, 8)}`))).toMatch(/invoice_tempo_berpiutang/);
      const [n] = await f.q(`SELECT count(*)::int AS n FROM invoice WHERE pembayar_akun_id = $1`, [
        m,
      ]);
      expect(n?.["n"]).toBe(0);
      // Alur lengkap dengan flag mati: TERBIT ditolak → transaksi gagal → tidak ada invoice tempo tersimpan.
      const [flag] = await f.q(`SELECT nilai FROM konfigurasi WHERE kunci = 'tempo.aktif'`);
      expect(flag?.["nilai"]).toBe(false);
      const k2 = await f.db.$client.connect();
      try {
        await k2.query("BEGIN");
        const r = await k2.query<{ id: string }>(
          `INSERT INTO invoice (nomor, pembayar_akun_id, diterbitkan_pada, total_rp, subtotal_barang_rp,
             sisa_bayar_rp, jenis_pesanan, metode_bayar, status)
           VALUES ($1, $2, now(), 1000, 1000, 1000, 'INDIVIDU', 'TEMPO', 'TEMPO') RETURNING id`,
          [`INV-O3b-${m.slice(0, 8)}`, m],
        );
        const inv = r.rows[0]?.id ?? "";
        expect(
          await galat(
            k2.query(`SELECT posting_jurnal_piutang($1::jsonb)`, [
              JSON.stringify({
                jenis: "TERBIT",
                invoice_id: inv,
                akun_id: m,
                kunci_idempotensi: `piutang-terbit:${inv}`,
                referensi_jenis: "INVOICE",
                referensi_id: inv,
                entri: [
                  { akun_buku: "PIUTANG_TEMPO", arah: "D", jumlah_rp: 1000 },
                  { akun_buku: "PENJUALAN_TEMPO", arah: "K", jumlah_rp: 1000 },
                ],
              }),
            ]),
          ),
        ).toMatch(/SUMBER_TIDAK_SESUAI/);
      } finally {
        await k2.query("ROLLBACK");
        k2.release();
      }
    });
  });

  it("TMP-I-24: cariSelisihPiutang — DB bersih = []; proyeksi dimanipulasi pemilik → R2", async () => {
    expect(await bersih()).toEqual([]);
    const t = await tagihanTerbit([9_000]);
    await tx(async (x) => {
      await x.execute(sql`SELECT set_config('nekat.posting_piutang', 'on', true)`);
      await x.execute(
        sql`UPDATE piutang_tempo SET sisa_rp = 8000, versi = versi + 1 WHERE invoice_id = ${t.invoiceId}`,
      );
    });
    const s = await cariSelisihPiutang(f.db);
    expect(s).toContainEqual({ pemeriksaan: "R2", id: t.invoiceId });
    // Pulihkan agar tes lain tetap melihat DB bersih.
    await tx(async (x) => {
      await x.execute(sql`SELECT set_config('nekat.posting_piutang', 'on', true)`);
      await x.execute(
        sql`UPDATE piutang_tempo SET sisa_rp = 9000, versi = versi + 1 WHERE invoice_id = ${t.invoiceId}`,
      );
    });
    expect(await bersih()).toEqual([]);
  });

  it("TMP-I-26: race hapus akun ∥ checkout tempo (100 putaran) — tidak pernah akun DIHAPUS berpiutang TERBUKA", async () => {
    await nyalakanTempoUji(f);
    try {
      let terbitSukses = 0;
      let hapusSukses = 0;
      for (let i = 0; i < 100; i++) {
        const akun = await akunMitraUji(f);
        const t = await tagihanTempoUji(f, akun, [1_000], { yatim: true });
        yatim.push(t.invoiceId);
        const [a, b] = await Promise.allSettled([
          terbit(t.invoiceId, akun, 1_000),
          f.q(`SELECT anonimkan_akun($1)`, [akun]),
        ]);
        if (a.status === "fulfilled") terbitSukses++;
        if (b.status === "fulfilled") hapusSukses++;
        expect(a.status === "fulfilled" && b.status === "fulfilled").toBe(false);
      }
      const [n] = await f.q(
        `SELECT count(*)::int AS n FROM akun a JOIN piutang_tempo p ON p.akun_id = a.id
          WHERE a.status = 'DIHAPUS' AND p.status = 'TERBUKA'`,
      );
      expect(n?.["n"]).toBe(0);
      expect(terbitSukses + hapusSukses).toBe(100);
    } finally {
      await matikanTempoUji(f);
    }
  }, 120_000);
});
