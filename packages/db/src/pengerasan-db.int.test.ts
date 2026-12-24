// T-056 (AH-12, O-3 T-055): pengerasan DB migrasi 0025 terhadap PostgreSQL NYATA.
//   - semua fungsi public punya search_path tetap `pg_catalog, public, pg_temp` (CWE-426)
//   - setiap tabel ber-trigger penjaga DELETE juga menolak TRUNCATE
//   - baris BARANG baris_invoice wajib φ PPN; baris non-barang tidak
//   - paling banyak satu kejadian antar COD yang membatalkan per invoice
// Jalan bila DATABASE_URL_TEST diisi. SEMUA DATA FIKTIF.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buatFixturPesanan, type FixturPesanan } from "./repo/fixture-pesanan.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];
const SEARCH_PATH = "search_path=pg_catalog, public, pg_temp";

describe.skipIf(!URL_ADMIN)("pengerasan DB T-056 (PostgreSQL nyata)", () => {
  let f: FixturPesanan;

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "pengerasan_db");
  }, 60_000);

  afterAll(async () => {
    await f.tutup();
  });

  it("tidak ada fungsi/prosedur public tanpa search_path tetap (selain anggota extension)", async () => {
    const r = await f.q(
      `SELECT p.oid::regprocedure::text AS fungsi
         FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace
          AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass
                            AND d.objid = p.oid AND d.deptype = 'e')
          AND NOT COALESCE($1 = ANY (p.proconfig), false)
        ORDER BY 1`,
      [SEARCH_PATH],
    );
    expect(r.map((x) => x["fungsi"])).toEqual([]);
    // Sanity: fungsi lama 0000–0017 ikut (bukan daftar kosong karena kueri salah).
    const [c] = await f.q(
      `SELECT proconfig::text AS c FROM pg_proc WHERE oid = 'cek_reservasi_invoice_final()'::regprocedure`,
    );
    expect(c?.["c"]).toBe(`{"${SEARCH_PATH}"}`);
  });

  it("TEMP TABLE bernama sama tidak menyamar sebagai tabel public di fungsi trigger lama", async () => {
    const k = await f.db.$client.connect();
    try {
      await k.query("BEGIN");
      // status_invoice_terkunci (0010) membaca `invoice`; TEMP TABLE `invoice` tidak boleh dipakai.
      const palsu = "00000000-0000-7000-8000-000000000001";
      await k.query(`CREATE TEMP TABLE invoice (id uuid, status text) ON COMMIT DROP`);
      await k.query(`INSERT INTO pg_temp.invoice VALUES ($1, 'LUNAS')`, [palsu]);
      await k.query(`SET LOCAL search_path = pg_temp, public`);
      const r = await k.query<{ v: unknown }>(`SELECT public.status_invoice_terkunci($1) AS v`, [
        palsu,
      ]);
      expect(r.rows[0]?.v).toBeNull();
      await k.query("ROLLBACK");
    } finally {
      k.release();
    }
  });

  it("setiap tabel dengan trigger baris DELETE juga punya trigger BEFORE TRUNCATE", async () => {
    const r = await f.q(
      `SELECT c.relname FROM pg_class c
        WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
          AND EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal
                        AND (t.tgtype & 1) = 1 AND (t.tgtype & 8) = 8)
          AND NOT EXISTS (SELECT 1 FROM pg_trigger t WHERE t.tgrelid = c.oid AND NOT t.tgisinternal
                            AND (t.tgtype & 32) = 32 AND (t.tgtype & 2) = 2)
        ORDER BY 1`,
    );
    expect(r.map((x) => x["relname"])).toEqual([]);
  });

  it.each(["ledger_saldo", "log_audit", "log_admin", "kejadian_antar_cod", "persetujuan_legal"])(
    "TRUNCATE %s ditolak (juga untuk superuser/pemilik)",
    async (tabel) => {
      await expect(f.q(`TRUNCATE ${tabel}`)).rejects.toThrow(/dilindungi: TRUNCATE/);
    },
  );

  it("TRUNCATE … CASCADE lewat tabel induk ditolak trigger tabel anak", async () => {
    await expect(f.q(`TRUNCATE invoice CASCADE`)).rejects.toThrow(/dilindungi: TRUNCATE/);
    await expect(f.q(`TRUNCATE akun CASCADE`)).rejects.toThrow(/TRUNCATE tidak diizinkan/);
  });

  describe("φ wajib pada baris BARANG", () => {
    let inv = "";
    let pesertaId = "";

    beforeAll(async () => {
      const a = await f.akun();
      const b = await f.akun();
      const c = await f.akun();
      const g = await f.grup({
        cutOff: new Date(Date.now() + 86_400_000),
        status: "TAGIHAN_TERBIT",
        peserta: [{ akun: a, peran: "HOST" }, { akun: b }, { akun: c }],
      });
      pesertaId = g.peserta[0]?.pesertaId ?? "";
      inv = await f.invoice({
        grupId: g.grupId,
        pembayar: a.id,
        peserta: [pesertaId],
        terbit: new Date(),
        kedaluwarsa: new Date(Date.now() + 3_600_000),
        totalRp: 20_000,
      });
    });

    const sisipBarang = (phi: [number | null, number | null]) =>
      f.q(
        `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
           level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn,
           ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
         VALUES ($1, $2, 'BARANG', $3, 'Barang uji', 1, 'MITRA_GROSIR', 1200, 1000, 'v-uji', true, $4, $5, 1200)`,
        [inv, pesertaId, f.id.sj, phi[0], phi[1]],
      );

    it("tanpa φ / φ sebagian → ditolak; φ lengkap → diterima", async () => {
      await expect(sisipBarang([null, null])).rejects.toThrow(/baris_invoice_phi_wajib/);
      await expect(sisipBarang([1, null])).rejects.toThrow(/baris_invoice_phi_wajib/);
      await expect(sisipBarang([null, 1])).rejects.toThrow(/baris_invoice_phi_wajib/);
      await expect(sisipBarang([1, 1])).resolves.toBeDefined();
    });

    it("baris non-barang tidak butuh φ; UPDATE jenis → BARANG tanpa φ ditolak", async () => {
      const [o] = await f.q(
        `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, nama_snapshot, nilai_rp)
         VALUES ($1, $2, 'ONGKIR', 'Ongkir', 5000) RETURNING id`,
        [inv, pesertaId],
      );
      await expect(
        f.q(`UPDATE baris_invoice SET jenis = 'BARANG' WHERE id = $1`, [o?.["id"]]),
      ).rejects.toThrow(/baris_invoice_phi_wajib/);
    });

    it("produk kena PPN (bebas_ppn = false, φ uji 111/100): CHECK termasuk PPN dan tanpa PPN masing-masing menolak", async () => {
      const kenaPpn = (harga: number) =>
        f.q(
          `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
             level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn,
             ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
           VALUES ($1, $2, 'BARANG', $3, 'Barang uji', 1, 'MITRA_GROSIR', $4, 1000, 'v-uji', false, 111, 100, $4)`,
          [inv, pesertaId, f.id.sj, harga],
        );
      // harga = modal: ditolak (CHECK lama termasuk PPN maupun pasangan tanpa PPN gagal; PG melaporkan yang
      // pertama menurut nama). Dengan φ > 1 CHECK tanpa PPN selalu lebih ketat, jadi tidak ada baris yang HANYA
      // ditolak CHECK termasuk PPN; kasus 1.105 di bawah membuktikan arah sebaliknya.
      await expect(kenaPpn(1_000)).rejects.toThrow(
        /baris_(bersih_tanpa_ppn_tidak_di_bawah_modal|harga_di_atas_modal|harga_tanpa_ppn_di_atas_modal)/,
      );
      // 1.105 > 1.000 (lolos CHECK lama) tetapi 1.105 / 1,11 < 1.000 → hanya CHECK tanpa PPN yang menolak.
      await expect(kenaPpn(1_105)).rejects.toThrow(/baris_(harga|bersih)_tanpa_ppn_/);
      await expect(kenaPpn(1_200)).resolves.toBeDefined();
    });
  });

  it("kejadian_antar_cod: satu kejadian MEMBATALKAN per invoice (indeks unik parsial)", async () => {
    const [ix] = await f.q(
      `SELECT indisunique AS u, pg_get_expr(indpred, indrelid) AS pred,
              pg_get_indexdef(indexrelid) AS def
         FROM pg_index WHERE indexrelid = 'kejadian_antar_cod_batal_uk'::regclass`,
    );
    expect(ix?.["u"]).toBe(true);
    expect(ix?.["pred"]).toBe("membatalkan");
    expect(String(ix?.["def"])).toMatch(/\(invoice_id\)/);

    // Perilaku: FK dilewati (session_replication_role = replica, hanya di transaksi uji yang di-rollback);
    // indeks unik tetap ditegakkan.
    const k = await f.db.$client.connect();
    try {
      await k.query("BEGIN");
      await k.query("SET LOCAL session_replication_role = replica");
      const inv = "00000000-0000-7000-8000-0000000000c0";
      const adm = "00000000-0000-7000-8000-0000000000a0";
      const sisip = (ke: number, batal: boolean) =>
        k.query(
          `INSERT INTO kejadian_antar_cod (invoice_id, jenis, alasan, admin_id, percobaan_ke, membatalkan)
           VALUES ($1, 'GAGAL_ANTAR', 'alamat tidak ditemukan', $2, $3, $4)`,
          [inv, adm, ke, batal],
        );
      await sisip(1, false);
      await sisip(2, false);
      await sisip(3, true);
      await expect(sisip(4, true)).rejects.toThrow(/kejadian_antar_cod_batal_uk/);
    } finally {
      await k.query("ROLLBACK");
      k.release();
    }
  });
});
