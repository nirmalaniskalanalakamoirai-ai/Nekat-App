// Tes integrasi J-01 TTL tagihan (T-033a) terhadap PostgreSQL NYATA (ADR-0001: tanpa mock DB):
// repo TTL + ledger T-021 + konfirmasi T-030 + fungsi batal grup T-023 + trigger migrasi 0010.
// Gateway diganti gateway uji di memori (status per pembayaran, galat GET/tutup bisa dipicu).
// Jalan bila DATABASE_URL_TEST diisi. SEMUA ANGKA FIKTIF (bukan harga/margin/TTL/tenggang NEKAT).
import { randomBytes } from "node:crypto";
import {
  buatDb,
  buatPencatatAlert,
  buatRepoCutoff,
  buatRepoKonfirmasi,
  buatRepoPembayaran,
  buatRepoTtl,
  cariSelisihSaldo,
  debitCheckout,
  jalankanMigrasi,
  jalankanSeed,
  kredit,
  tutupDb,
  type Db,
  type Tx,
} from "@nekat/db";
import {
  alertCutoffTertahan,
  GalatBayar,
  GalatGateway,
  LayananKonfirmasi,
  LayananTtl,
  type HasilCekStatus,
  type KodeGalatGateway,
  type PaymentGateway,
  type RepoTtl,
  type StatusNormal,
} from "@nekat/domain";
import { XenditGateway } from "@nekat/adapters";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  mulaiMockXendit,
  type MockXendit,
} from "../../../../packages/adapters/src/pembayaran/mock-xendit.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const hex = (n = 4) => randomBytes(n).toString("hex");
const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MENIT = 60_000;

async function sqlAdmin(s: string) {
  const admin = buatDb(URL_ADMIN ?? "");
  admin.$client.on("error", () => undefined);
  try {
    return (await admin.$client.query<Record<string, unknown>>(s)).rows;
  } finally {
    await admin.$client.end();
  }
}

interface StatusUji {
  status: StatusNormal;
  paidAt: Date | null;
  jumlahRp: number;
  ref: string;
}

/** Gateway uji: GET dari peta status; tutup mengubah status ke EXPIRED. */
class GatewayUji implements PaymentGateway {
  readonly nama = "palsu" as const;
  readonly mode = "test" as const;
  readonly kanalVa: readonly string[] = [];
  readonly status = new Map<string, StatusUji>();
  readonly ditutup: string[] = [];
  gagalGet: KodeGalatGateway | null = null;
  gagalTutup: KodeGalatGateway | null = null;
  /** Jawaban untuk pembayaran yang tidak dikenal: "tidak ada" pasti atau tidak (R1). */
  tidakAdaPasti = true;
  jumlahGet = 0;

  buatPembayaran(): never {
    throw new Error("tidak dipakai");
  }
  batalkan(): Promise<void> {
    return Promise.resolve();
  }
  cekStatus(r: { pembayaranId: string }): Promise<HasilCekStatus> {
    this.jumlahGet++;
    if (this.gagalGet) return Promise.reject(new GalatGateway(this.gagalGet, "uji"));
    const s = this.status.get(r.pembayaranId);
    if (!s) return Promise.resolve({ ditemukan: false, pasti: this.tidakAdaPasti });
    return Promise.resolve({
      ditemukan: true,
      statusNormal: s.status,
      jumlahRp: s.jumlahRp,
      mataUang: "IDR",
      externalId: r.pembayaranId,
      metode: "QRIS",
      kanal: null,
      paidAt: s.paidAt,
      xenditRef: s.ref,
      instruksi: null,
    });
  }
  kedaluwarsakan(r: { pembayaranId: string }): Promise<void> {
    if (this.gagalTutup) return Promise.reject(new GalatGateway(this.gagalTutup, "uji"));
    const s = this.status.get(r.pembayaranId);
    if (s?.status === "PAID") return Promise.reject(new GalatGateway("TIDAK_AKTIF", "uji"));
    if (s) s.status = "EXPIRED";
    this.ditutup.push(r.pembayaranId);
    return Promise.resolve();
  }
}

describe.skipIf(!URL_ADMIN)("T-033a J-01 TTL tagihan (PostgreSQL nyata)", () => {
  let db: Db;
  let repo: RepoTtl;
  let gw: GatewayUji;
  let konfirmasi: LayananKonfirmasi;
  const namaDb = `nekat_uji_ttl_${hex()}`;
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorHp = 81600000000;
  let nomorKode = 0;
  let nomorSlot = 0;
  const T0 = new Date("2031-01-01T00:00:00Z");
  const TERBIT = new Date(T0.getTime() - 120 * MENIT);
  const KEDALUWARSA = new Date(TERBIT.getTime() + 60 * MENIT);
  const alertTerkirim: string[] = [];

  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const angka = async (s: string, p: unknown[] = []) => Number((await q(s, p))[0]?.["v"] ?? 0);
  const kolom = async (s: string, p: unknown[] = []) => (await q(s, p))[0] ?? {};

  const buatAkun = () =>
    satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada)
       VALUES ($1, $2, 1, now()) RETURNING id`,
      [`+62${String(nomorHp++)}`, randomBytes(16)],
    );
  const kodeLink = () => {
    const abjad = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let n = 5000 + nomorKode++;
    let s = "";
    for (let i = 0; i < 6; i++) {
      s += abjad[n % abjad.length] ?? "A";
      n = Math.floor(n / abjad.length);
    }
    return s;
  };
  const buatSlot = (cutOff: Date) =>
    satu(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
       VALUES ($1, DATE '2031-01-01' + $2::int, '09:00', '12:00', $3) RETURNING id`,
      [v("zona"), 2 + nomorSlot++, cutOff],
    );

  const trx = <T>(f: (tx: Tx) => Promise<T>) => db.transaction(f);

  /** Saldo akun lewat SELISIH_HARGA atas invoice LUNAS grup lain (sumber sah T-021). */
  async function isiSaldo(akunId: string, jumlahRp: number) {
    const slot = await buatSlot(new Date(T0.getTime() + 24 * 60 * MENIT));
    const g = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [kodeLink(), akunId, v("zona"), slot, v("gudang")],
    );
    const k = await satu(
      `INSERT INTO keranjang (akun_id, grup_id, status) VALUES ($1, $2, 'DIPAKAI_GRUP') RETURNING id`,
      [akunId, g],
    );
    const p = await satu(
      `INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran) VALUES ($1, $2, $3, 'HOST') RETURNING id`,
      [g, akunId, k],
    );
    await q(
      `UPDATE grup SET status = 'TAGIHAN_TERBIT', tagihan_diterbitkan_pada = $2 WHERE id = $1`,
      [g, TERBIT],
    );
    const inv = await satu(
      `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
         subtotal_barang_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
       VALUES ($1, $2, $3, $4, 60, $5, $6, $6, 0, $6) RETURNING id`,
      [`INV-${hex()}`, g, akunId, TERBIT, KEDALUWARSA, jumlahRp],
    );
    await q(`INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`, [
      inv,
      p,
      g,
    ]);
    await q(
      `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
         level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
       VALUES ($1, $2, 'BARANG', $3, 'Barang uji', 1, 'MITRA_GROSIR', $4, $5, 'v-uji', true, 1, 1, $4)`,
      [inv, p, v("sj"), jumlahRp, jumlahRp - 1],
    );
    await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [inv, TERBIT]);
    await trx(async (tx) => {
      const r = await kredit(tx, {
        akunId,
        jumlahRp,
        sumber: { jenis: "SELISIH_HARGA", invoiceId: inv, grupId: g, pesertaId: p },
      });
      if (!r.ok) throw new Error(r.kode);
    });
  }

  interface SpekAnggota {
    /** LUNAS (bawaan) atau MENUNGGU (tagihan DITERBITKAN, peserta MENUNGGU_BAYAR). */
    status?: "LUNAS" | "MENUNGGU";
    harga?: number;
    admin?: number;
    ongkir?: number;
    /** Saldo yang dipakai saat terbit (MENUNGGU). */
    saldo?: number;
    /** Buat baris pembayaran MENUNGGU + status gateway `MENUNGGU` (MENUNGGU saja). */
    bayar?: boolean;
    /** Pembayaran tanpa xendit_ref dan tidak terdaftar di gateway uji (buat sempat timeout, FP-01). */
    tanpaRef?: boolean;
  }

  interface Anggota {
    akunId: string;
    pesertaId: string;
    invoiceId: string;
    barisId: string;
    totalRp: number;
    saldoRp: number;
    pembayaranId: string | null;
  }

  async function buatGrup(
    spek: readonly SpekAnggota[],
    cutOff = new Date(T0.getTime() + 120 * MENIT),
  ): Promise<{ grupId: string; slotId: string; anggota: Anggota[] }> {
    const slotId = await buatSlot(cutOff);
    const akun: string[] = [];
    while (akun.length < spek.length) akun.push(await buatAkun());
    const grupId = await satu(
      `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [kodeLink(), akun[0], v("zona"), slotId, v("gudang")],
    );
    const peserta: { pesertaId: string; keranjangId: string }[] = [];
    for (const [i, a] of akun.entries()) {
      const keranjangId = await satu(
        `INSERT INTO keranjang (akun_id, grup_id, status) VALUES ($1, $2, 'DIPAKAI_GRUP') RETURNING id`,
        [a, grupId],
      );
      const pesertaId = await satu(
        `INSERT INTO peserta_grup (grup_id, akun_id, keranjang_id, peran, cara_kirim, drop_point_id)
         VALUES ($1, $2, $3, $4, 'DROP_POINT', $5) RETURNING id`,
        [grupId, a, keranjangId, i === 0 ? "HOST" : "ANGGOTA", v("dp")],
      );
      await q(`INSERT INTO item_keranjang (keranjang_id, satuan_jual_id, qty) VALUES ($1, $2, 1)`, [
        keranjangId,
        v("sj"),
      ]);
      peserta.push({ pesertaId, keranjangId });
    }
    await q(
      `UPDATE grup SET status = 'TAGIHAN_TERBIT', tagihan_diterbitkan_pada = $2 WHERE id = $1`,
      [grupId, TERBIT],
    );
    const anggota: Anggota[] = [];
    for (const [i, s] of spek.entries()) {
      const akunId = akun[i] ?? "";
      const pesertaId = peserta[i]?.pesertaId ?? "";
      const harga = s.harga ?? 1_000;
      const admin = s.admin ?? 0;
      const ongkir = s.ongkir ?? 0;
      const total = harga + admin + ongkir;
      if (s.saldo) await isiSaldo(akunId, s.saldo);
      const invoiceId = await satu(
        `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
           subtotal_barang_rp, biaya_admin_rp, ongkir_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
         VALUES ($1, $2, $3, $4, 60, $5, $6, $7, $8, $9, 0, $9) RETURNING id`,
        [`INV-${hex()}`, grupId, akunId, TERBIT, KEDALUWARSA, harga, admin, ongkir, total],
      );
      await q(`INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`, [
        invoiceId,
        pesertaId,
        grupId,
      ]);
      const barisId = await satu(
        `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
           level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
         VALUES ($1, $2, 'BARANG', $3, 'Barang uji', 1, 'MITRA_GROSIR', $4, $5, 'v-uji', true, 1, 1, $4) RETURNING id`,
        [invoiceId, pesertaId, v("sj"), harga, harga - 1],
      );
      for (const [jenis, nilai] of [
        ["BIAYA_ADMIN", admin],
        ["ONGKIR", ongkir],
      ] as const) {
        if (nilai > 0) {
          await q(
            `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, nama_snapshot, nilai_rp)
             VALUES ($1, $2, $3, $3, $4)`,
            [invoiceId, pesertaId, jenis, nilai],
          );
        }
      }
      await q(
        `INSERT INTO reservasi_stok (baris_invoice_id, sku_id, gudang_id, qty_satuan_dasar) VALUES ($1, $2, $3, 1)`,
        [barisId, v("sku"), v("gudang")],
      );
      let pembayaranId: string | null = null;
      if ((s.status ?? "LUNAS") === "LUNAS") {
        await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [
          invoiceId,
          new Date(TERBIT.getTime() + (i + 1) * MENIT),
        ]);
        await q(`UPDATE peserta_grup SET status = 'LUNAS' WHERE id = $1`, [pesertaId]);
      } else {
        await q(`UPDATE peserta_grup SET status = 'MENUNGGU_BAYAR' WHERE id = $1`, [pesertaId]);
        const maksRp = s.saldo;
        if (maksRp) {
          await trx(async (tx) => {
            const r = await debitCheckout(tx, { akunId, invoiceId, maksRp });
            if (!r.ok) throw new Error(r.kode);
          });
        }
        if (s.tanpaRef) {
          pembayaranId = await satu(
            `INSERT INTO pembayaran (invoice_id, metode, kanal, jumlah_rp, status, kedaluwarsa_pada, kunci_idempotensi)
             SELECT id, 'QRIS', NULL, sisa_bayar_rp, 'MENUNGGU', kedaluwarsa_pada, 'bayar:' || id || ':1'
               FROM invoice WHERE id = $1 RETURNING id`,
            [invoiceId],
          );
        } else if (s.bayar) {
          pembayaranId = await satu(
            `INSERT INTO pembayaran (invoice_id, metode, kanal, jumlah_rp, status, kedaluwarsa_pada, kunci_idempotensi, xendit_ref)
             SELECT id, 'QRIS', NULL, sisa_bayar_rp, 'MENUNGGU', kedaluwarsa_pada, 'bayar:' || id || ':1', $2
               FROM invoice WHERE id = $1 RETURNING id`,
            [invoiceId, `pr-${crypto.randomUUID()}`],
          );
          const ref = String(
            (await kolom(`SELECT xendit_ref FROM pembayaran WHERE id = $1`, [pembayaranId]))[
              "xendit_ref"
            ],
          );
          gw.status.set(pembayaranId, {
            status: "MENUNGGU",
            paidAt: null,
            jumlahRp: total - (s.saldo ?? 0),
            ref,
          });
        }
      }
      anggota.push({
        akunId,
        pesertaId,
        invoiceId,
        barisId,
        totalRp: total,
        saldoRp: s.saldo ?? 0,
        pembayaranId,
      });
    }
    return { grupId, slotId, anggota };
  }

  const layanan = (sekarang: Date, pemegang = `uji-${hex()}`) =>
    new LayananTtl({
      repo,
      gateway: gw,
      konfirmasi,
      alert: async (a) => {
        const baru = await buatPencatatAlert(db)(a);
        if (baru) alertTerkirim.push(`${a.kode}:${a.ref}`);
        return baru;
      },
      pemegang,
      jam: () => sekarang,
    });

  const status = async (tabel: string, rid: string) =>
    String((await kolom(`SELECT status FROM ${tabel} WHERE id = $1`, [rid]))["status"]);
  const saldo = (a: string) =>
    angka(`SELECT COALESCE((SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1), 0)::bigint AS v`, [
      a,
    ]);
  const ledgerInvoice = (inv: string, jenis: string) =>
    angka(
      `SELECT COALESCE(SUM(jumlah_rp), 0)::bigint AS v FROM ledger_saldo WHERE invoice_id = $1 AND jenis = $2`,
      [inv, jenis],
    );
  const jumlahEntri = (inv: string, jenis: string) =>
    angka(`SELECT count(*)::int AS v FROM ledger_saldo WHERE invoice_id = $1 AND jenis = $2`, [
      inv,
      jenis,
    ]);
  const statusReservasi = async (baris: string) =>
    String(
      (await kolom(`SELECT status FROM reservasi_stok WHERE baris_invoice_id = $1`, [baris]))[
        "status"
      ],
    );
  const setKonfig = async (kunci: string, nilai: unknown) => {
    await q(
      `INSERT INTO konfigurasi (kunci, nilai) VALUES ($1, $2::jsonb)
       ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai`,
      [kunci, JSON.stringify(nilai)],
    );
  };

  beforeAll(async () => {
    await sqlAdmin(`CREATE DATABASE ${namaDb}`);
    const u = new URL(URL_ADMIN ?? "");
    u.pathname = `/${namaDb}`;
    db = buatDb(u.toString());
    await jalankanMigrasi(db);
    await jalankanSeed(db);
    repo = buatRepoTtl(db);
    gw = new GatewayUji();
    konfirmasi = new LayananKonfirmasi({
      repo: buatRepoKonfirmasi(db),
      gateway: gw,
      jam: () => T0,
    });
    id["gudang"] = await satu(
      `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ('g-ttl', 'Gudang', 'PUSAT') RETURNING id`,
    );
    id["zona"] = await satu(
      `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ('z-ttl', 'Kelurahan Uji', $1) RETURNING id`,
      [v("gudang")],
    );
    id["dp"] = await satu(
      `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama) VALUES ('dp-ttl', $1, $2, 'DP Uji') RETURNING id`,
      [v("zona"), v("gudang")],
    );
    id["produk"] = await satu(
      `INSERT INTO produk (kategori_id, nama) SELECT id, 'Gula Pasir' FROM kategori WHERE kode = 'gula' RETURNING id`,
    );
    id["sku"] = await satu(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
      [v("produk"), `GP-${hex()}`],
    );
    id["sj"] = await satu(
      `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_1', 1, 1000) RETURNING id`,
      [v("sku")],
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 1000000, now(), now())`,
      [v("sku"), v("gudang")],
    );
    // Nilai uji (bukan keputusan): TTL 60 menit, tenggang 30 detik.
    await setKonfig("invoice.ttl_menit", 60);
    await setKonfig("pembayaran.tenggang_detik", 30);
  });

  afterAll(async () => {
    await tutupDb(db);
    for (let i = 0; i < 100; i++) {
      const r = await sqlAdmin(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = '${namaDb}'`,
      );
      if (Number(r[0]?.["n"] ?? 0) === 0) break;
      await tidur(20);
    }
    await sqlAdmin(`DROP DATABASE IF EXISTS ${namaDb} WITH (FORCE)`);
  });

  it("trigger T-023 (migrasi 0010) aktif di DB uji", async () => {
    const nama = (
      await q(`SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'O'`)
    ).map((r) => String(r["tgname"]));
    for (const t of [
      "grup_status_maju",
      "peserta_grup_tidak_mundur_setelah_kunci",
      "baris_invoice_snapshot_tetap",
      "reservasi_stok_invoice_final",
      "invoice_lunas_tetap",
      "invoice_peserta_tetap",
    ]) {
      expect(nama).toContain(t);
    }
  });

  it("TC-GO-13: kedaluwarsa dasar: tutup QR, invoice & pembayaran KEDALUWARSA, SALDO_BALIK, reservasi DILEPAS, DIKELUARKAN; rerun tanpa efek", async () => {
    const { grupId, anggota } = await buatGrup([
      {},
      {},
      {},
      { status: "MENUNGGU", saldo: 300, bayar: true },
    ]);
    const x = anggota[3];
    if (!x?.pembayaranId) throw new Error("fixture");
    const saldoSebelumTerbit = 300;
    expect(await saldo(x.akunId)).toBe(0);

    const h = await layanan(T0).proses(x.invoiceId);
    expect(h).toMatchObject({
      hasil: "KEDALUWARSA",
      saldoBalikRp: 300,
      pesertaDikeluarkan: 1,
      grup: { jenis: "MENUNGGU_CUTOFF" },
    });
    expect(gw.ditutup).toContain(x.pembayaranId);
    expect(await status("invoice", x.invoiceId)).toBe("KEDALUWARSA");
    expect(await status("pembayaran", x.pembayaranId)).toBe("KEDALUWARSA");
    expect(await status("peserta_grup", x.pesertaId)).toBe("DIKELUARKAN");
    expect(await statusReservasi(x.barisId)).toBe("DILEPAS");
    // Total uang kembali = saldo terpakai, tepat satu entri.
    expect(await ledgerInvoice(x.invoiceId, "SALDO_BALIK")).toBe(300);
    expect(await jumlahEntri(x.invoiceId, "SALDO_BALIK")).toBe(1);
    expect(await saldo(x.akunId)).toBe(saldoSebelumTerbit);
    const wa = await q(
      `SELECT kunci_idempotensi, payload FROM outbox WHERE grup_id = $1 AND jenis = 'WA'`,
      [grupId],
    );
    expect(wa).toHaveLength(1);
    expect(wa[0]?.["kunci_idempotensi"]).toBe(
      `wa:tagihan_kedaluwarsa:invoice:${x.invoiceId}:${x.akunId}`,
    );
    expect((wa[0]?.["payload"] as Record<string, unknown>)["template"]).toBe(
      "tagihan_kedaluwarsa_poin",
    );
    expect(
      (await kolom(`SELECT status FROM job_run WHERE kunci = $1`, [`ttl:${x.invoiceId}`]))[
        "status"
      ],
    ).toBe("SELESAI");
    // Grup tetap menunggu cut-off (3 akun lunas ≥ syarat).
    expect(await status("grup", grupId)).toBe("TAGIHAN_TERBIT");
    // Rerun (job_run SELESAI) & transaksi langsung: tanpa efek baru.
    expect((await layanan(T0).proses(x.invoiceId)).hasil).toBe("LEASE_TIDAK_DIDAPAT");
    expect(
      await repo.kedaluwarsakan({
        invoiceId: x.invoiceId,
        sekarang: T0,
        tenggangDetik: 30,
        diperiksa: [],
        gagalDitutup: [],
      }),
    ).toEqual({ jenis: "DILEWATI", status: "KEDALUWARSA" });
    expect(await jumlahEntri(x.invoiceId, "SALDO_BALIK")).toBe(1);
    // Trigger 0010 tetap menjaga invoice final setelah jalur J-01.
    await expect(
      q(`UPDATE reservasi_stok SET status = 'AKTIF' WHERE baris_invoice_id = $1`, [x.barisId]),
    ).rejects.toThrow(/reservasi_status_mundur/);
    await expect(
      q(
        `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, nama_snapshot, nilai_rp) VALUES ($1, $2, 'ONGKIR', 'x', 1)`,
        [x.invoiceId, x.pesertaId],
      ),
    ).rejects.toThrow(/baris_snapshot_final/);
    expect((await cariSelisihSaldo(db)).length).toBe(0);
  });

  it("akun lunas < 3 setelah TTL → grup BATAL lewat fungsi T-023: REFUND lunas, SALDO_BALIK yang kedaluwarsa, tanpa ganda", async () => {
    const { grupId, anggota } = await buatGrup([
      { admin: 200, ongkir: 300 },
      {},
      { status: "MENUNGGU", saldo: 400, bayar: true },
    ]);
    const [a, b, c] = anggota;
    if (!a || !b || !c) throw new Error("fixture");
    const h = await layanan(T0).proses(c.invoiceId);
    expect(h).toMatchObject({ hasil: "KEDALUWARSA", grup: { jenis: "BATAL", danaDitahan: 0 } });
    expect(h.hasil === "KEDALUWARSA" && h.grup.jenis === "BATAL" ? h.grup.refundRp : -1).toBe(
      a.totalRp + b.totalRp,
    );
    const g = await kolom(`SELECT status, alasan_status FROM grup WHERE id = $1`, [grupId]);
    expect(g).toMatchObject({ status: "BATAL", alasan_status: "KURANG_AKUN_LUNAS" });
    expect(await status("peserta_grup", a.pesertaId)).toBe("DIREFUND");
    expect(await status("peserta_grup", b.pesertaId)).toBe("DIREFUND");
    expect(await status("peserta_grup", c.pesertaId)).toBe("DIKELUARKAN");
    expect(await saldo(a.akunId)).toBe(a.totalRp);
    expect(await saldo(b.akunId)).toBe(b.totalRp);
    expect(await saldo(c.akunId)).toBe(400);
    expect(await ledgerInvoice(c.invoiceId, "SALDO_BALIK")).toBe(400);
    expect(await ledgerInvoice(c.invoiceId, "REFUND")).toBe(0);
    for (const x of [a, b]) {
      expect(await jumlahEntri(x.invoiceId, "REFUND")).toBe(1);
      expect(await statusReservasi(x.barisId)).toBe("DILEPAS");
    }
    // Total uang kembali di grup = dana lunas + saldo terpakai (tanpa ganda).
    expect(
      await angka(
        `SELECT COALESCE(SUM(l.jumlah_rp), 0)::bigint AS v FROM ledger_saldo l
          JOIN invoice i ON i.id = l.invoice_id
         WHERE i.grup_id = $1 AND l.jenis IN ('REFUND', 'SALDO_BALIK')`,
        [grupId],
      ),
    ).toBe(a.totalRp + b.totalRp + 400);
    // WA grup batal ke pembayar berdana + akun yang dikeluarkan (kunci grup_batal) + WA-03s.
    const wa = (
      await q(`SELECT kunci_idempotensi FROM outbox WHERE grup_id = $1 AND jenis = 'WA'`, [grupId])
    ).map((r) => String(r["kunci_idempotensi"]));
    expect(wa.filter((k) => k.startsWith("wa:grup_batal:"))).toHaveLength(3);
    expect(wa.filter((k) => k.startsWith("wa:tagihan_kedaluwarsa:"))).toHaveLength(1);
    // J-05 sesudahnya: grup BATAL dilewati, tanpa uang tambahan.
    const hc = await buatRepoCutoff(db).terapkan({
      grupId,
      sekarang: new Date(T0.getTime() + 180 * MENIT),
    });
    expect(hc).toEqual({ jenis: "DILEWATI" });
    expect(await saldo(a.akunId)).toBe(a.totalRp);
    expect((await cariSelisihSaldo(db)).length).toBe(0);
  });

  it("konfigurasi kosong → gagal tertutup (tanpa efek) + alert TTL_KONFIGURASI sekali per jam", async () => {
    const { anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
    const x = anggota[3];
    if (!x) throw new Error("fixture");
    await setKonfig("invoice.ttl_menit", null);
    try {
      const sebelum = gw.jumlahGet;
      expect((await layanan(T0).proses(x.invoiceId)).hasil).toBe("KONFIGURASI_KOSONG");
      expect(await layanan(T0).sapu(() => Promise.resolve())).toBe(0);
      expect(gw.jumlahGet).toBe(sebelum);
      expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'ALERT_TTL_KONFIGURASI'`,
        ),
      ).toBe(1);
      await setKonfig("invoice.ttl_menit", 60);
      await setKonfig("pembayaran.tenggang_detik", "30");
      expect((await layanan(T0).proses(x.invoiceId)).hasil).toBe("KONFIGURASI_KOSONG");
    } finally {
      await setKonfig("invoice.ttl_menit", 60);
      await setKonfig("pembayaran.tenggang_detik", 30);
    }
    // Belum lewat kedaluwarsa + tenggang → belum disentuh.
    const awal = new Date(KEDALUWARSA.getTime() + 10_000);
    expect((await layanan(awal).proses(x.invoiceId)).hasil).toBe("BELUM_WAKTUNYA");
    expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
    // Sapu memilih tagihan ini setelah batas.
    const dikirim: string[] = [];
    await layanan(T0).sapu((i) => {
      dikirim.push(i);
      return Promise.resolve();
    });
    expect(dikirim).toContain(x.invoiceId);
  });

  it('R1 P6a: xendit_ref NULL + gateway "tidak dikenal" tidak pasti → tidak kedaluwarsa, job diulang, alert TTL_XENDIT; jawaban pasti → kedaluwarsa + outbox tanpa ref', async () => {
    const { anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", tanpaRef: true }]);
    const x = anggota[3];
    if (!x?.pembayaranId) throw new Error("fixture");
    const lama = new Date(KEDALUWARSA.getTime() + 30_000 + 10 * MENIT);
    gw.tidakAdaPasti = false;
    try {
      await expect(layanan(lama, "p6-1").proses(x.invoiceId)).rejects.toThrow(GalatGateway);
      await expect(layanan(lama, "p6-2").proses(x.invoiceId)).rejects.toThrow(GalatGateway);
    } finally {
      gw.tidakAdaPasti = true;
    }
    expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
    expect(await status("pembayaran", x.pembayaranId)).toBe("MENUNGGU");
    expect(await status("peserta_grup", x.pesertaId)).toBe("MENUNGGU_BAYAR");
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'ALERT_TTL_XENDIT' AND ref_id = $1`,
        [x.invoiceId],
      ),
    ).toBe(1);
    // Lease dilepas → sapuan berikutnya mengirim ulang tagihan ini.
    expect((await repo.sapuJatuhTempo(lama, 30, 10_000)).map((t) => t.invoiceId)).toContain(
      x.invoiceId,
    );
    // Jawaban "tidak ada" yang pasti (pencarian sah, daftar kosong) → aman dikedaluwarsakan.
    expect((await layanan(lama, "p6-3").proses(x.invoiceId)).hasil).toBe("KEDALUWARSA");
    const o = await q(
      `SELECT payload FROM outbox WHERE kunci_idempotensi = $1 AND jenis = 'BATAL_PEMBAYARAN_XENDIT'`,
      [`batal-xendit:${x.pembayaranId}:tanpa-ref`],
    );
    expect(o[0]?.["payload"]).toEqual({
      pembayaranId: x.pembayaranId,
      xenditRef: null,
      alasan: "TTL_TANPA_REF",
    });
  });

  it("R1 P6a dengan adapter Xendit sungguhan (mock HTTP): pencarian reference_id tidak tersedia → tidak kedaluwarsa; daftar kosong → kedaluwarsa", async () => {
    const mock: MockXendit = await mulaiMockXendit();
    try {
      const xendit = new XenditGateway({
        mode: "test",
        ambilKunci: () => mock.kunci,
        kanalVa: ["BNI"],
        baseUrlUntukTes: mock.url,
        timeoutMs: { buat: 400, cek: 400, batal: 400 },
      });
      const lx = (pemegang: string) =>
        new LayananTtl({
          repo,
          gateway: xendit,
          konfirmasi: new LayananKonfirmasi({
            repo: buatRepoKonfirmasi(db),
            gateway: xendit,
            jam: () => T0,
          }),
          alert: buatPencatatAlert(db),
          pemegang,
          jam: () => T0,
        });
      const { anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", tanpaRef: true }]);
      const x = anggota[3];
      if (!x) throw new Error("fixture");
      mock.tanpaPencarian(true);
      try {
        await expect(lx("xa").proses(x.invoiceId)).rejects.toThrow(GalatGateway);
      } finally {
        mock.tanpaPencarian(false);
      }
      expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
      expect(
        await angka(
          `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'ALERT_TTL_XENDIT' AND ref_id = $1`,
          [x.invoiceId],
        ),
      ).toBe(1);
      // R2 (audit): daftar 200 berisi tagihan lain / has_more → tetap "tidak tahu", tidak kedaluwarsa.
      const lain = await xendit.buatPembayaran({
        pembayaranId: crypto.randomUUID(),
        invoiceId: x.invoiceId,
        jumlahRp: 1_000 as never,
        metode: "QRIS",
        kanal: null,
        kedaluwarsaPada: new Date(Date.now() + 3_600_000),
        keterangan: "uji",
        namaVa: "PT Uji Merchant",
      });
      for (const isi of [
        { data: [mock.tagihan.get(lain.xenditRef)], has_more: false },
        { data: [], has_more: true },
      ]) {
        mock.timpaCari(isi);
        try {
          await expect(lx("xc").proses(x.invoiceId)).rejects.toThrow(GalatGateway);
        } finally {
          mock.timpaCari(null);
        }
        expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
      }
      expect((await lx("xb").proses(x.invoiceId)).hasil).toBe("KEDALUWARSA");
    } finally {
      await mock.tutup();
    }
  });

  it("sapuan: tagihan yang belum pernah dicoba didahulukan dari yang baru saja gagal (tidak memblokir antrean)", async () => {
    const a = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
    const b = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
    const xa = a.anggota[3];
    const xb = b.anggota[3];
    if (!xa || !xb) throw new Error("fixture");
    await repo.ambilLease(`ttl:${xa.invoiceId}`, "gagal", T0, 120_000);
    await repo.akhiriLease(`ttl:${xa.invoiceId}`, "gagal", T0, "LEPAS");
    const urut = (await repo.sapuJatuhTempo(T0, 30, 10_000)).map((t) => t.invoiceId);
    expect(urut.indexOf(xb.invoiceId)).toBeGreaterThanOrEqual(0);
    expect(urut.indexOf(xb.invoiceId)).toBeLessThan(urut.indexOf(xa.invoiceId));
  });

  it("R2: jumlah_rp pembayaran > 2^53 → tagihan tidak disentuh, alert TTL_DATA_TIDAK_KONSISTEN sekali", async () => {
    const { anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
    const x = anggota[3];
    if (!x?.pembayaranId) throw new Error("fixture");
    await q(`UPDATE pembayaran SET jumlah_rp = 9007199254740993 WHERE id = $1`, [x.pembayaranId]);
    const sebelum = gw.jumlahGet;
    expect((await layanan(T0, "d1").proses(x.invoiceId)).hasil).toBe("DATA_TIDAK_KONSISTEN");
    expect((await layanan(T0, "d2").proses(x.invoiceId)).hasil).toBe("DATA_TIDAK_KONSISTEN");
    expect(gw.jumlahGet).toBe(sebelum);
    expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'ALERT_TTL_DATA_TIDAK_KONSISTEN' AND ref_id = $1`,
        [x.invoiceId],
      ),
    ).toBe(1);
  });

  it("GET gagal → tidak dikedaluwarsakan, lease dilepas, alert TTL_XENDIT sekali per jam", async () => {
    const { anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
    const x = anggota[3];
    if (!x) throw new Error("fixture");
    gw.gagalGet = "TIMEOUT";
    try {
      await expect(layanan(T0, "w1").proses(x.invoiceId)).rejects.toThrow(GalatGateway);
      await expect(layanan(T0, "w2").proses(x.invoiceId)).rejects.toThrow(GalatGateway);
    } finally {
      gw.gagalGet = null;
    }
    expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
    expect(await status("peserta_grup", x.pesertaId)).toBe("MENUNGGU_BAYAR");
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'ALERT_TTL_XENDIT' AND ref_id = $1`,
        [x.invoiceId],
      ),
    ).toBe(1);
    // R3: rincian per tagihan dicatat (log warn); alert error agregat per jam (ref global).
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'ALERT_TTL_XENDIT' AND ref_jenis = 'global'`,
      ),
    ).toBeGreaterThanOrEqual(1);
    // Lease dilepas → worker lain bisa langsung lanjut.
    expect((await layanan(T0, "w3").proses(x.invoiceId)).hasil).toBe("KEDALUWARSA");
  });

  it("GET PAID dalam TTL → jalur T-030: LUNAS, tidak dikedaluwarsakan", async () => {
    const { anggota } = await buatGrup([
      {},
      {},
      {},
      { status: "MENUNGGU", saldo: 100, bayar: true },
    ]);
    const x = anggota[3];
    if (!x?.pembayaranId) throw new Error("fixture");
    const s = gw.status.get(x.pembayaranId);
    if (!s) throw new Error("fixture");
    s.status = "PAID";
    s.paidAt = new Date(KEDALUWARSA.getTime() - MENIT);
    const h = await layanan(T0).proses(x.invoiceId);
    expect(h).toEqual({ hasil: "LUNAS_LEWAT_GET", status: "LUNAS" });
    expect(await status("invoice", x.invoiceId)).toBe("LUNAS");
    expect(await status("pembayaran", x.pembayaranId)).toBe("LUNAS");
    expect(await status("peserta_grup", x.pesertaId)).toBe("LUNAS");
    expect(await jumlahEntri(x.invoiceId, "SALDO_BALIK")).toBe(0);
    expect(gw.ditutup).not.toContain(x.pembayaranId);
  });

  it("GET PAID setelah TTL → LUNAS_TERLAMBAT + BAYAR_TERLAMBAT, lalu kedaluwarsa + SALDO_BALIK (total = tagihan)", async () => {
    const { anggota } = await buatGrup([
      {},
      {},
      {},
      { status: "MENUNGGU", saldo: 250, bayar: true },
    ]);
    const x = anggota[3];
    if (!x?.pembayaranId) throw new Error("fixture");
    const s = gw.status.get(x.pembayaranId);
    if (!s) throw new Error("fixture");
    s.status = "PAID";
    s.paidAt = new Date(KEDALUWARSA.getTime() + MENIT);
    const h = await layanan(T0).proses(x.invoiceId);
    expect(h).toMatchObject({ hasil: "KEDALUWARSA", saldoBalikRp: 250 });
    expect(await status("pembayaran", x.pembayaranId)).toBe("LUNAS_TERLAMBAT");
    expect(await ledgerInvoice(x.invoiceId, "BAYAR_TERLAMBAT")).toBe(x.totalRp - 250);
    expect(await ledgerInvoice(x.invoiceId, "SALDO_BALIK")).toBe(250);
    expect(await saldo(x.akunId)).toBe(x.totalRp);
    expect((await cariSelisihSaldo(db)).length).toBe(0);
  });

  it("tutup di gateway gagal → tetap KEDALUWARSA + outbox BATAL_PEMBAYARAN_XENDIT", async () => {
    const { anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
    const x = anggota[3];
    if (!x?.pembayaranId) throw new Error("fixture");
    gw.gagalTutup = "GATEWAY_5XX";
    try {
      expect((await layanan(T0).proses(x.invoiceId)).hasil).toBe("KEDALUWARSA");
    } finally {
      gw.gagalTutup = null;
    }
    const o = await q(
      `SELECT payload FROM outbox WHERE jenis = 'BATAL_PEMBAYARAN_XENDIT' AND kunci_idempotensi LIKE $1`,
      [`batal-xendit:${x.pembayaranId}:%`],
    );
    expect(o).toHaveLength(1);
    expect(await status("pembayaran", x.pembayaranId)).toBe("KEDALUWARSA");
  });

  it("pembayaran NOMINAL_TIDAK_COCOK → tagihan tetap DITERBITKAN, tidak disapu; MENUNGGU tak diperiksa → PERLU_ULANG", async () => {
    const { anggota } = await buatGrup([
      {},
      {},
      {},
      { status: "MENUNGGU", bayar: true },
      { status: "MENUNGGU", bayar: true },
    ]);
    const x = anggota[3];
    const y = anggota[4];
    if (!x?.pembayaranId || !y?.pembayaranId) throw new Error("fixture");
    await q(
      `UPDATE pembayaran SET status = 'NOMINAL_TIDAK_COCOK', paid_at_gateway = $2 WHERE id = $1`,
      [x.pembayaranId, KEDALUWARSA],
    );
    expect((await layanan(T0).proses(x.invoiceId)).hasil).toBe("TINJAUAN_NOMINAL");
    expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
    const sapuan = await repo.sapuJatuhTempo(T0, 30, 10_000);
    expect(sapuan.map((s) => s.invoiceId)).not.toContain(x.invoiceId);
    expect(
      await repo.kedaluwarsakan({
        invoiceId: y.invoiceId,
        sekarang: T0,
        tenggangDetik: 30,
        diperiksa: [],
        gagalDitutup: [],
      }),
    ).toEqual({ jenis: "PERLU_ULANG" });
    expect(await status("invoice", y.invoiceId)).toBe("DITERBITKAN");
  });

  it("paralel: 2 worker + 8 transaksi serentak untuk 2 tagihan satu grup → efek tepat sekali", async () => {
    const { grupId, anggota } = await buatGrup([
      {},
      {},
      { status: "MENUNGGU", saldo: 120, bayar: true },
      { status: "MENUNGGU", saldo: 80, bayar: true },
    ]);
    const [a, b, c, d] = anggota;
    if (!a || !b || !c?.pembayaranId || !d?.pembayaranId) throw new Error("fixture");
    const repoLain = buatRepoTtl(db);
    const tugas: Promise<unknown>[] = [];
    for (const x of [c, d]) {
      tugas.push(layanan(T0, `w-a`).proses(x.invoiceId), layanan(T0, `w-b`).proses(x.invoiceId));
      for (let i = 0; i < 4; i++) {
        tugas.push(
          (i % 2 === 0 ? repo : repoLain).kedaluwarsakan({
            invoiceId: x.invoiceId,
            sekarang: T0,
            tenggangDetik: 30,
            diperiksa: [x.pembayaranId ?? ""],
            gagalDitutup: [],
          }),
        );
      }
    }
    const hasil = await Promise.allSettled(tugas);
    expect(hasil.filter((r) => r.status === "rejected")).toEqual([]);
    expect(await status("grup", grupId)).toBe("BATAL");
    for (const x of [c, d]) {
      expect(await status("invoice", x.invoiceId)).toBe("KEDALUWARSA");
      expect(await jumlahEntri(x.invoiceId, "SALDO_BALIK")).toBe(1);
      expect(await saldo(x.akunId)).toBe(x.saldoRp);
    }
    for (const x of [a, b]) {
      expect(await jumlahEntri(x.invoiceId, "REFUND")).toBe(1);
      expect(await saldo(x.akunId)).toBe(x.totalRp);
    }
    expect(
      await angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'TTL_GRUP_BATAL' AND ref_id = $1`,
        [grupId],
      ),
    ).toBe(1);
    expect((await cariSelisihSaldo(db)).length).toBe(0);
  });

  it("lease job_run: dipegang worker mati → ditolak sampai lease habis, lalu diambil alih", async () => {
    const { anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
    const x = anggota[3];
    if (!x) throw new Error("fixture");
    expect(await repo.ambilLease(`ttl:${x.invoiceId}`, "worker-mati", T0, 120_000)).not.toBeNull();
    expect((await layanan(T0, "worker-hidup").proses(x.invoiceId)).hasil).toBe(
      "LEASE_TIDAK_DIDAPAT",
    );
    expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
    const nanti = new Date(T0.getTime() + 121_000);
    expect((await layanan(nanti, "worker-hidup").proses(x.invoiceId)).hasil).toBe("KEDALUWARSA");
  });

  it("TC-GO-42: race webhook PAID (dalam TTL) vs J-01: salah satu menang, uang tidak pernah ganda", async () => {
    const repoK = buatRepoKonfirmasi(db);
    const hasilAkhir = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const { anggota } = await buatGrup([
        {},
        {},
        {},
        { status: "MENUNGGU", saldo: 250, bayar: true },
      ]);
      const x = anggota[3];
      if (!x?.pembayaranId) throw new Error("fixture");
      const jumlah = x.totalRp - 250;
      const paidAt = new Date(KEDALUWARSA.getTime() - 1_000);
      const pid = x.pembayaranId;
      const ttl = () =>
        repo.kedaluwarsakan({
          invoiceId: x.invoiceId,
          sekarang: T0,
          tenggangDetik: 30,
          diperiksa: [pid],
          gagalDitutup: [],
        });
      const webhook = () =>
        repoK.terapkan({
          pembayaranId: pid,
          konfirmasi: {
            status: "PAID",
            cocok: true,
            paidAt,
            jumlahGatewayRp: jumlah,
            mataUang: "IDR",
          },
          sekarang: T0,
          event: null,
          diterimaPada: null,
        });
      // Putaran 0/1: urutan pasti (kedua cabang pasti teruji); sisanya serentak (urutan acak).
      let r: PromiseSettledResult<unknown>[];
      if (i === 0)
        r = [await Promise.allSettled([webhook()]), await Promise.allSettled([ttl()])].flat();
      else if (i === 1) {
        r = [await Promise.allSettled([ttl()]), await Promise.allSettled([webhook()])].flat();
      } else r = await Promise.allSettled(i % 2 === 0 ? [ttl(), webhook()] : [webhook(), ttl()]);
      expect(r.filter((h) => h.status === "rejected")).toEqual([]);
      const inv = await status("invoice", x.invoiceId);
      const bayar = await status("pembayaran", x.pembayaranId);
      hasilAkhir.add(`${inv}/${bayar}`);
      if (inv === "LUNAS") {
        // Webhook menang: I3; J-01 melihat invoice LUNAS → DILEWATI. Saldo tetap melekat pada tagihan.
        expect(bayar).toBe("LUNAS");
        expect(await status("peserta_grup", x.pesertaId)).toBe("LUNAS");
        expect(await saldo(x.akunId)).toBe(0);
      } else {
        // J-01 menang: KEDALUWARSA; PAID sesudahnya → LUNAS_TERLAMBAT + BAYAR_TERLAMBAT (K-47).
        expect(inv).toBe("KEDALUWARSA");
        expect(bayar).toBe("LUNAS_TERLAMBAT");
        expect(await status("peserta_grup", x.pesertaId)).toBe("DIKELUARKAN");
        expect(await ledgerInvoice(x.invoiceId, "SALDO_BALIK")).toBe(250);
        expect(await ledgerInvoice(x.invoiceId, "BAYAR_TERLAMBAT")).toBe(jumlah);
        expect(await saldo(x.akunId)).toBe(x.totalRp);
      }
    }
    expect([...hasilAkhir].sort()).toEqual(["KEDALUWARSA/LUNAS_TERLAMBAT", "LUNAS/LUNAS"]);
    expect((await cariSelisihSaldo(db)).length).toBe(0);
  });

  it("urutan pasti J-01 lalu PAID: grup BATAL (lunas < 3), pembayar terlambat menerima seluruh dananya sekali", async () => {
    const { grupId, anggota } = await buatGrup([
      {},
      {},
      { status: "MENUNGGU", saldo: 300, bayar: true },
    ]);
    const x = anggota[2];
    if (!x?.pembayaranId) throw new Error("fixture");
    const h = await layanan(T0).proses(x.invoiceId);
    expect(h).toMatchObject({ hasil: "KEDALUWARSA", grup: { jenis: "BATAL" } });
    const s = gw.status.get(x.pembayaranId);
    if (!s) throw new Error("fixture");
    s.status = "PAID";
    s.paidAt = new Date(KEDALUWARSA.getTime() - 1_000);
    expect(await konfirmasi.cek(x.pembayaranId)).toEqual({ hasil: "TERLAMBAT", aksi: "TERLAMBAT" });
    expect(await konfirmasi.cek(x.pembayaranId)).toEqual({ hasil: "DUPLIKAT", aksi: "ABAIKAN" });
    expect(await status("grup", grupId)).toBe("BATAL");
    expect(await saldo(x.akunId)).toBe(x.totalRp);
    expect(await jumlahEntri(x.invoiceId, "BAYAR_TERLAMBAT")).toBe(1);
    expect(await jumlahEntri(x.invoiceId, "REFUND")).toBe(0);
    expect((await cariSelisihSaldo(db)).length).toBe(0);
  });

  // ---- T-061: K-47 & WH-05 (DIPUTUSKAN 2026-12-24, sementara) ----

  /** Saat pembeli masih dalam TTL (10 menit sebelum `kedaluwarsa_pada`). */
  const DALAM_TTL = new Date(KEDALUWARSA.getTime() - 10 * MENIT);
  const siapkanBayar = (akunId: string, invoiceId: string) =>
    buatRepoPembayaran(db).siapkan({
      invoiceId,
      akunId,
      metode: "QRIS",
      kanal: null,
      sekarang: DALAM_TTL,
      kanalVaDiizinkan: [],
    });
  const terapkanGateway = (
    pembayaranId: string,
    status: "PAID" | "EXPIRED",
    o: { cocok?: boolean; jumlahRp?: number; paidAt?: Date } = {},
  ) =>
    buatRepoKonfirmasi(db).terapkan({
      pembayaranId,
      konfirmasi: {
        status,
        cocok: o.cocok ?? true,
        paidAt: status === "PAID" ? (o.paidAt ?? DALAM_TTL) : null,
        jumlahGatewayRp: o.jumlahRp ?? 0,
        mataUang: "IDR",
      },
      sekarang: DALAM_TTL,
      event: null,
      diterimaPada: null,
    });
  const jumlahPembayaran = (inv: string) =>
    angka(`SELECT count(*)::int AS v FROM pembayaran WHERE invoice_id = $1`, [inv]);
  const kodeGalat = (r: PromiseSettledResult<unknown>) =>
    r.status === "rejected" && r.reason instanceof GalatBayar ? r.reason.kode : r.status;

  it("K-47: dalam masa tenggang tidak ada GET, penutupan, atau kedaluwarsa; sesudahnya GET dulu lalu KEDALUWARSA", async () => {
    const { anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
    const x = anggota[3];
    if (!x?.pembayaranId) throw new Error("fixture");
    const getAwal = gw.jumlahGet;
    // Tenggang uji 30 dtk: 29 dtk setelah `kedaluwarsa_pada` masih dalam tenggang.
    const dalam = new Date(KEDALUWARSA.getTime() + 29_000);
    expect((await layanan(dalam).proses(x.invoiceId)).hasil).toBe("BELUM_WAKTUNYA");
    expect(gw.jumlahGet).toBe(getAwal);
    expect(gw.ditutup).not.toContain(x.pembayaranId);
    expect((await repo.sapuJatuhTempo(dalam, 30, 10_000)).map((t) => t.invoiceId)).not.toContain(
      x.invoiceId,
    );
    // Keputusan diulang di dalam kunci: transaksi langsung juga menolak.
    expect(
      await repo.kedaluwarsakan({
        invoiceId: x.invoiceId,
        sekarang: dalam,
        tenggangDetik: 30,
        diperiksa: [x.pembayaranId],
        gagalDitutup: [],
      }),
    ).toEqual({ jenis: "BELUM_WAKTUNYA" });
    expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
    expect(await status("peserta_grup", x.pesertaId)).toBe("MENUNGGU_BAYAR");
    const lewat = new Date(KEDALUWARSA.getTime() + 30_000);
    expect((await layanan(lewat).proses(x.invoiceId)).hasil).toBe("KEDALUWARSA");
    expect(gw.jumlahGet).toBeGreaterThan(getAwal);
    expect(gw.ditutup).toContain(x.pembayaranId);
  });

  it("K-47: PAID dalam TTL tiba setelah dikeluarkan → tidak dihidupkan, nominal penuh ke saldo sekali + WA-15 + tanda dalamTtl; bayar lagi ditolak", async () => {
    const { grupId, anggota } = await buatGrup([
      {},
      {},
      {},
      { status: "MENUNGGU", saldo: 200, bayar: true },
    ]);
    const x = anggota[3];
    if (!x?.pembayaranId) throw new Error("fixture");
    expect((await layanan(T0).proses(x.invoiceId)).hasil).toBe("KEDALUWARSA");
    const jumlah = x.totalRp - 200;
    const paidAt = new Date(KEDALUWARSA.getTime() - 1_000);
    for (let i = 0; i < 3; i++) {
      const r = await terapkanGateway(x.pembayaranId, "PAID", { paidAt });
      expect(r.hasil).toBe(i === 0 ? "TERLAMBAT" : "DUPLIKAT");
    }
    expect(await status("pembayaran", x.pembayaranId)).toBe("LUNAS_TERLAMBAT");
    expect(await status("peserta_grup", x.pesertaId)).toBe("DIKELUARKAN");
    expect(await status("invoice", x.invoiceId)).toBe("KEDALUWARSA");
    expect(await jumlahEntri(x.invoiceId, "BAYAR_TERLAMBAT")).toBe(1);
    expect(await ledgerInvoice(x.invoiceId, "BAYAR_TERLAMBAT")).toBe(jumlah);
    // Saldo terpakai kembali lewat SALDO_BALIK, nominal Xendit lewat BAYAR_TERLAMBAT: total = tagihan.
    expect(await saldo(x.akunId)).toBe(x.totalRp);
    const audit = await kolom(
      `SELECT data FROM log_audit WHERE jenis = 'PEMBAYARAN_KONFIRMASI' AND ref_id = $1`,
      [x.pembayaranId],
    );
    expect(audit["data"]).toMatchObject({ aksi: "TERLAMBAT", dalamTtl: true });
    const wa = await q(
      `SELECT kunci_idempotensi FROM outbox WHERE grup_id = $1 AND jenis = 'WA'
        AND payload->>'template' = 'pembayaran_terlambat'`,
      [grupId],
    );
    expect(wa.map((w) => w["kunci_idempotensi"])).toEqual([
      `wa:pembayaran_terlambat:pembayaran:${x.pembayaranId}:${x.akunId}`,
    ]);
    // Tagihan sudah KEDALUWARSA: tidak ada QR/VA baru.
    await expect(siapkanBayar(x.akunId, x.invoiceId)).rejects.toMatchObject({
      kode: "TAGIHAN_TIDAK_AKTIF",
    });
    expect((await cariSelisihSaldo(db)).length).toBe(0);
  });

  it("WH-05: pembayaran lama LUNAS_TERLAMBAT selagi tagihan DITERBITKAN → 6 bayar baru paralel ditolak, uang tidak ganda", async () => {
    const { anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
    const x = anggota[3];
    if (!x?.pembayaranId) throw new Error("fixture");
    // Upaya 1 kedaluwarsa di gateway (tagihan tetap DITERBITKAN), lalu ternyata tetap dibayar.
    expect((await terapkanGateway(x.pembayaranId, "EXPIRED")).hasil).toBe("DIPROSES");
    expect((await terapkanGateway(x.pembayaranId, "PAID")).hasil).toBe("TERLAMBAT");
    expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
    expect(await status("pembayaran", x.pembayaranId)).toBe("LUNAS_TERLAMBAT");
    const hasil = await Promise.allSettled(
      Array.from({ length: 6 }, () => siapkanBayar(x.akunId, x.invoiceId)),
    );
    expect(hasil.map(kodeGalat)).toEqual(Array(6).fill("PEMBAYARAN_TERLAMBAT_ADA"));
    expect(await jumlahPembayaran(x.invoiceId)).toBe(1);
    expect(await jumlahEntri(x.invoiceId, "BAYAR_TERLAMBAT")).toBe(1);
    expect(await saldo(x.akunId)).toBe(x.totalRp);
    expect((await cariSelisihSaldo(db)).length).toBe(0);
  });

  it("WH-05: tinjauan nominal terbuka (pembayaran NOMINAL_TIDAK_COCOK atau tinjauan atas pembayaran lama) → bayar baru ditolak; tinjauan ditutup → boleh", async () => {
    const { anggota } = await buatGrup([
      {},
      {},
      {},
      { status: "MENUNGGU", bayar: true },
      { status: "MENUNGGU", bayar: true },
    ]);
    const y = anggota[3];
    const z = anggota[4];
    if (!y?.pembayaranId || !z?.pembayaranId) throw new Error("fixture");
    // y: MENUNGGU dibayar dengan nominal beda → NOMINAL_TIDAK_COCOK + tinjauan (K-58).
    expect(
      (await terapkanGateway(y.pembayaranId, "PAID", { cocok: false, jumlahRp: 1 })).hasil,
    ).toBe("NOMINAL_TIDAK_COCOK");
    expect(await status("pembayaran", y.pembayaranId)).toBe("NOMINAL_TIDAK_COCOK");
    await expect(siapkanBayar(y.akunId, y.invoiceId)).rejects.toMatchObject({
      kode: "PEMBAYARAN_DITINJAU",
    });
    // z: upaya lama KEDALUWARSA dibayar dengan nominal beda → status tetap, tinjauan TERBUKA.
    expect((await terapkanGateway(z.pembayaranId, "EXPIRED")).hasil).toBe("DIPROSES");
    expect(
      (await terapkanGateway(z.pembayaranId, "PAID", { cocok: false, jumlahRp: 1 })).hasil,
    ).toBe("NOMINAL_TIDAK_COCOK");
    expect(await status("pembayaran", z.pembayaranId)).toBe("KEDALUWARSA");
    await expect(siapkanBayar(z.akunId, z.invoiceId)).rejects.toMatchObject({
      kode: "PEMBAYARAN_DITINJAU",
    });
    expect(await jumlahPembayaran(z.invoiceId)).toBe(1);
    // Admin menutup tinjauan z (bukan pembayaran berstatus NOMINAL_TIDAK_COCOK) → bayar baru boleh.
    const admin = await satu(
      `INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Admin Uji', $1) RETURNING id`,
      [`+628990${String(Date.now()).slice(-7)}`],
    );
    await q(
      `UPDATE antrean_tinjauan SET status = 'SELESAI', selesai_pada = now(), ditangani_oleh = $2,
              catatan = 'uji' WHERE entitas_id = $1 AND jenis = 'NOMINAL_TIDAK_COCOK'`,
      [z.pembayaranId, admin],
    );
    expect((await siapkanBayar(z.akunId, z.invoiceId)).jenis).toBe("BARU");
    // y tetap ditolak selama pembayarannya NOMINAL_TIDAK_COCOK (J-01 juga tetap melewati tagihan ini).
    await expect(siapkanBayar(y.akunId, y.invoiceId)).rejects.toMatchObject({
      kode: "PEMBAYARAN_DITINJAU",
    });
  });

  it("K-47: peserta tagihan sudah DIKELUARKAN walau tagihan masih DITERBITKAN → bayar baru ditolak; peserta lain tidak terdampak", async () => {
    const { anggota } = await buatGrup([
      {},
      {},
      {},
      { status: "MENUNGGU" },
      { status: "MENUNGGU" },
    ]);
    const x = anggota[3];
    const w = anggota[4];
    if (!x || !w) throw new Error("fixture");
    await q(
      `UPDATE peserta_grup SET status = 'DIKELUARKAN', dikeluarkan_pada = now() WHERE id = $1`,
      [x.pesertaId],
    );
    await expect(siapkanBayar(x.akunId, x.invoiceId)).rejects.toMatchObject({
      kode: "TAGIHAN_TIDAK_AKTIF",
    });
    expect(await jumlahPembayaran(x.invoiceId)).toBe(0);
    expect((await siapkanBayar(w.akunId, w.invoiceId)).jenis).toBe("BARU");
  });

  it("WH-05 race: PAID terlambat (webhook) vs bayar baru serentak → paling banyak satu pembayaran hidup, BAYAR_TERLAMBAT tepat sekali", async () => {
    const hasilAkhir = new Set<string>();
    for (let i = 0; i < 8; i++) {
      const { anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
      const x = anggota[3];
      if (!x?.pembayaranId) throw new Error("fixture");
      const pid = x.pembayaranId;
      expect((await terapkanGateway(pid, "EXPIRED")).hasil).toBe("DIPROSES");
      const webhook = () => terapkanGateway(pid, "PAID");
      const bayar = () => siapkanBayar(x.akunId, x.invoiceId);
      let r: PromiseSettledResult<unknown>[];
      if (i === 0)
        r = [await Promise.allSettled([bayar()]), await Promise.allSettled([webhook()])].flat();
      else if (i === 1) {
        r = [await Promise.allSettled([webhook()]), await Promise.allSettled([bayar()])].flat();
      } else
        r = await Promise.allSettled(i % 2 === 0 ? [bayar(), webhook()] : [webhook(), bayar()]);
      // Satu-satunya penolakan yang sah: WH-05 (webhook lebih dulu).
      for (const h of r) {
        if (h.status === "rejected") expect(kodeGalat(h)).toBe("PEMBAYARAN_TERLAMBAT_ADA");
      }
      const hidup = await angka(
        `SELECT count(*)::int AS v FROM pembayaran WHERE invoice_id = $1 AND status IN ('MENUNGGU', 'LUNAS')`,
        [x.invoiceId],
      );
      expect(hidup).toBeLessThanOrEqual(1);
      hasilAkhir.add(hidup === 1 ? "BAYAR_DULU" : "WEBHOOK_DULU");
      expect(await status("pembayaran", pid)).toBe("LUNAS_TERLAMBAT");
      expect(await jumlahEntri(x.invoiceId, "BAYAR_TERLAMBAT")).toBe(1);
      expect(await saldo(x.akunId)).toBe(x.totalRp);
      // Sesudah balapan, bayar selalu ditolak — juga instruksi upaya hidup yang sempat dibuat.
      await expect(bayar()).rejects.toMatchObject({ kode: "PEMBAYARAN_TERLAMBAT_ADA" });
    }
    expect([...hasilAkhir].sort()).toEqual(["BAYAR_DULU", "WEBHOOK_DULU"]);
    expect((await cariSelisihSaldo(db)).length).toBe(0);
  });

  it("alert CUTOFF_TERTAHAN: rincian sekali per grup per jendela; alert error agregat sekali per jam (R3)", async () => {
    const lewat = new Date(T0.getTime() - 30 * MENIT);
    const a = await buatGrup([{}, {}, {}, { status: "MENUNGGU" }], lewat);
    const b = await buatGrup([{}, {}, {}], lewat);
    await q(
      `UPDATE grup SET status = 'DITAHAN', alasan_status = 'DI_BAWAH_MODAL', ditahan_pada = $2 WHERE id = $1`,
      [b.grupId, T0],
    );
    const c = await buatGrup(
      [{}, {}, {}, { status: "MENUNGGU" }],
      new Date(T0.getTime() + 60 * MENIT),
    );
    const opsi = { batasMenit: 5, jendelaMenit: 60 };
    const kirim: string[] = [];
    const jalan = (sekarang: Date) =>
      alertCutoffTertahan({
        repo,
        alert: buatPencatatAlert(db),
        opsi,
        jam: () => sekarang,
        kirim: (g) => kirim.push(`${g.grupId}:${g.alasan}`),
      });
    // Dua worker serentak di menit yang sama.
    await Promise.all([jalan(T0), jalan(T0)]);
    await jalan(new Date(T0.getTime() + 30 * MENIT));
    const rinci = (g: string) =>
      angka(
        `SELECT count(*)::int AS v FROM log_audit WHERE jenis = 'ALERT_CUTOFF_TERTAHAN' AND ref_id = $1`,
        [g],
      );
    expect(await rinci(a.grupId)).toBe(1);
    expect(await rinci(b.grupId)).toBe(1);
    expect(await rinci(c.grupId)).toBe(0);
    // T-059: alasan tahan grup DITAHAN ikut di data alert; grup belum ditahan → null.
    const dataRinci = async (g: string) =>
      (
        await q(
          `SELECT data FROM log_audit WHERE jenis = 'ALERT_CUTOFF_TERTAHAN' AND ref_id = $1 LIMIT 1`,
          [g],
        )
      )[0]?.["data"];
    expect(await dataRinci(b.grupId)).toMatchObject({
      status: "DITAHAN",
      alasan: "DITAHAN",
      alasanTahan: "DI_BAWAH_MODAL",
    });
    expect(await dataRinci(a.grupId)).toMatchObject({ alasanTahan: null });
    // Satu alert error agregat untuk jam ini (bukan satu per grup).
    expect(kirim).toHaveLength(1);
    const [glob] = await q(
      `SELECT data FROM log_audit WHERE jenis = 'ALERT_CUTOFF_TERTAHAN' AND ref_jenis = 'global'`,
    );
    expect((glob?.["data"] as Record<string, unknown>)["jumlahRef"]).toBeGreaterThanOrEqual(1);
    // Jendela & jam berikutnya → rincian lagi + satu alert agregat baru.
    await jalan(new Date(T0.getTime() + 61 * MENIT));
    expect(await rinci(a.grupId)).toBe(2);
    expect(await rinci(b.grupId)).toBe(2);
    expect(kirim).toHaveLength(2);
  });
  it("R3 badai alert: 25 tagihan GET gagal dalam satu jam → 1 alert error agregat (ref global, jumlah 25)", async () => {
    const jam = new Date("2031-01-01T03:10:00Z"); // jam WIB tersendiri untuk tes ini
    const tagihan: string[] = [];
    for (let i = 0; i < 25; i++) {
      const { anggota } = await buatGrup([{ status: "MENUNGGU", bayar: true }]);
      tagihan.push(anggota[0]?.invoiceId ?? "");
    }
    const error: string[] = [];
    const warn: string[] = [];
    const pencatat = buatPencatatAlert(db);
    gw.gagalGet = "GATEWAY_5XX";
    try {
      for (const id of tagihan) {
        const l = new LayananTtl({
          repo,
          gateway: gw,
          konfirmasi,
          alert: async (a) => {
            const baru = await pencatat(a);
            (baru ? error : warn).push(a.ref);
            return baru;
          },
          pemegang: "badai",
          jam: () => jam,
        });
        await expect(l.proses(id)).rejects.toThrow(GalatGateway);
      }
    } finally {
      gw.gagalGet = null;
    }
    expect(error).toHaveLength(1);
    expect(warn).toHaveLength(24);
    const [g] = await q(
      `SELECT data FROM log_audit WHERE jenis = 'ALERT_TTL_XENDIT' AND ref_jenis = 'global'
          AND data->>'jendela' = '2031-01-01T10+07'`,
    );
    expect(g?.["data"]).toMatchObject({ kode: "TTL_XENDIT" });
    expect(
      await angka(
        `SELECT count(DISTINCT ref_id)::int AS v FROM log_audit WHERE jenis = 'ALERT_TTL_XENDIT'
          AND ref_jenis = 'invoice' AND data->>'jendelaAgregat' = '2031-01-01T10+07'`,
      ),
    ).toBe(25);
    for (const id of tagihan) expect(await status("invoice", id)).toBe("DITERBITKAN");
  });

  it("R3 lock_timeout: baris grup dipegang transaksi lain → KUNCI_SIBUK (diulang), bukan galat; lalu berhasil", async () => {
    const { grupId, anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
    const x = anggota[3];
    if (!x?.pembayaranId) throw new Error("fixture");
    const repoCepat = buatRepoTtl(db, { lockTimeoutMs: 200 });
    const klien = await db.$client.connect();
    try {
      await klien.query("BEGIN");
      await klien.query("SELECT id FROM grup WHERE id = $1 FOR UPDATE", [grupId]);
      expect(
        await repoCepat.kedaluwarsakan({
          invoiceId: x.invoiceId,
          sekarang: T0,
          tenggangDetik: 30,
          diperiksa: [x.pembayaranId],
          gagalDitutup: [],
        }),
      ).toEqual({ jenis: "KUNCI_SIBUK" });
    } finally {
      await klien.query("ROLLBACK");
      klien.release();
    }
    expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
    expect(
      (
        await repoCepat.kedaluwarsakan({
          invoiceId: x.invoiceId,
          sekarang: T0,
          tenggangDetik: 30,
          diperiksa: [x.pembayaranId],
          gagalDitutup: [],
        })
      ).jenis,
    ).toBe("KEDALUWARSA");
  });

  it("R3: status gateway LAINNYA (AUTHORIZED/PENDING) → tidak ditutup & tidak kedaluwarsa", async () => {
    const { anggota } = await buatGrup([{}, {}, {}, { status: "MENUNGGU", bayar: true }]);
    const x = anggota[3];
    if (!x?.pembayaranId) throw new Error("fixture");
    const st = gw.status.get(x.pembayaranId);
    if (!st) throw new Error("fixture");
    st.status = "LAINNYA";
    await expect(layanan(T0).proses(x.invoiceId)).rejects.toThrow(GalatGateway);
    expect(gw.ditutup).not.toContain(x.pembayaranId);
    expect(await status("invoice", x.invoiceId)).toBe("DITERBITKAN");
    expect(await status("pembayaran", x.pembayaranId)).toBe("MENUNGGU");
  });
});
