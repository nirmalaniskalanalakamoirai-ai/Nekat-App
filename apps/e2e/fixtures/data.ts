// Fixture data uji E2E (T-043, RT-03 lajur A). Setiap tes membuat data MILIKNYA SENDIRI: zona + drop point
// (di gudang pusat dari config uji), slot kirim, produk, akun. Zona per tes = daftar slot, grup, dan cut-off
// tidak pernah tercampur dengan tes lain yang jalan paralel.
//
// SEMUA ANGKA DI FILE INI FIKTIF & KHUSUS UJI (harga, modal, stok, TTL, minimum belanja, tarif armada,
// saldo). Bukan angka bisnis NEKAT (CLAUDE.md aturan 4): hanya ditulis ke DB uji sekali pakai milik run
// E2E, tidak pernah ke seed/migrasi. Pagar harga tetap dipatuhi: modal < franchise ≤ mitra ≤ satuan.
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { q, satu, transaksi, urlDbUji } from "./db.js";

interface KonfigLokasiUji {
  readonly zona: readonly { kode: string; dropPoint: readonly { lat: number; lng: number }[] }[];
}
const KONFIG_LOKASI_UJI = JSON.parse(
  readFileSync(new URL("./lokasi.e2e.json", import.meta.url), "utf8"),
) as KonfigLokasiUji;

const acakHex = (n: number) => randomBytes(n).toString("hex");

/** Kode unik pendek untuk nama data milik satu tes (huruf kecil + angka). */
export const kodeUnik = (): string => acakHex(4);

// ---------------------------------------------------------------------------------------------------------
// Konfigurasi global uji (sekali per tumpukan, idempoten; dipanggil global-setup)
// ---------------------------------------------------------------------------------------------------------

/** Nilai konfigurasi FIKTIF yang dibutuhkan alur checkout di DB uji (setara tes integrasi checkout). */
const KONFIGURASI_UJI: readonly (readonly [string, string])[] = [
  ["grup.minimum_belanja_rp", "5000"],
  ["invoice.ttl_menit", "60"],
  ["pembayaran.tenggang_detik", "0"],
];

export async function siapkanKonfigurasiGlobal(): Promise<void> {
  for (const [kunci, nilai] of KONFIGURASI_UJI) {
    await q(
      `INSERT INTO konfigurasi (kunci, nilai) VALUES ($1, $2::jsonb) ON CONFLICT (kunci) DO NOTHING`,
      [kunci, nilai],
    );
  }
  // Armada & tarif fiktif (ongkir antar alamat). Append-only: tambah hanya bila belum ada tarif uji.
  await q(`UPDATE armada SET kapasitas_gram = 100000, aktif = true WHERE kode = 'MOTOR'`);
  await q(
    `INSERT INTO tarif_armada (armada_kode, tarif_dasar_rp, tarif_per_kg_rp, tarif_per_km_rp, sumber_adapter, berlaku_mulai)
     SELECT 'MOTOR', 5000, 1000, 2000, 'ADMIN', now() - interval '1 minute'
      WHERE NOT EXISTS (SELECT 1 FROM tarif_armada WHERE armada_kode = 'MOTOR')`,
  );
  // T-076: Lingkaran Belanja nyala di DB UJI saja (flag `fitur.lingkaran` + versi minimum Kebijakan Privasi = versi
  // terbaru yang dimuat `muat-legal --izinkan-draf`). Tidak pernah ke seed/migrasi (keputusan flag milik manusia).
  await q(
    `INSERT INTO konfigurasi (kunci, nilai) VALUES ('fitur.lingkaran', 'true'::jsonb)
     ON CONFLICT (kunci) DO UPDATE SET nilai = 'true'::jsonb`,
  );
  await q(
    `INSERT INTO konfigurasi (kunci, nilai)
     SELECT 'lingkaran.kebijakan_privasi_versi_min', to_jsonb(versi) FROM dokumen_legal
      WHERE jenis = 'KEBIJAKAN_PRIVASI' AND berlaku_mulai <= now() ORDER BY berlaku_mulai DESC LIMIT 1
     ON CONFLICT (kunci) DO NOTHING`,
  );
  // AL-02 (T-071): ongkir minimum zona diisi 0 (fiktif, tanpa batas bawah); kosong = antar rumah nonaktif.
  await q(`UPDATE zona SET ongkir_minimum_rp = 0 WHERE ongkir_minimum_rp IS NULL`);
}

// ---------------------------------------------------------------------------------------------------------
// Zona, drop point, slot
// ---------------------------------------------------------------------------------------------------------

export interface ZonaUji {
  readonly id: string;
  readonly kode: string;
  readonly namaKelurahan: string;
  readonly dropPointId: string;
  readonly dropPointKode: string;
  readonly dropPointNama: string;
  /** Titik drop point dari config uji (titik "rumah" uji di dalam radius zona). */
  readonly titik: { readonly latitude: number; readonly longitude: number };
  /** Lepas sewa (dipanggil fixture setelah tes selesai). */
  readonly lepas: () => Promise<void>;
}

/**
 * Sewa satu zona dari kolam `e2e-NN` (fixtures/lokasi.e2e.json). Zona & drop point WAJIB ada di config lokasi
 * (katalog dan checkout membaca config, bukan DB), jadi zona per tes tidak bisa dibuat on the fly; sebagai
 * gantinya satu zona dipegang eksklusif oleh satu tes lewat advisory lock PostgreSQL pada koneksi khusus.
 * Slot DIBUKA sisa run sebelumnya di zona itu (tumpukan dipakai ulang) ditutup agar daftar slot hanya
 * berisi slot milik tes ini.
 */
export async function sewaZona(): Promise<ZonaUji> {
  const url = urlDbUji();
  const c = new pg.Client({ connectionString: url, application_name: "nekat-e2e-sewa-zona" });
  await c.connect();
  try {
    const kandidat = await c.query<{
      id: string;
      kode: string;
      nama: string;
      dp_id: string;
      dp_kode: string;
      dp_nama: string;
    }>(
      `SELECT z.id, z.kode_konfig AS kode, z.nama_kelurahan AS nama, d.id AS dp_id, d.kode_konfig AS dp_kode, d.nama AS dp_nama
         FROM zona z JOIN drop_point d ON d.id = z.drop_point_pusat_id
        WHERE z.kode_konfig LIKE 'e2e-%' AND z.aktif ORDER BY random()`,
    );
    for (const z of kandidat.rows) {
      const k = await c.query<{ ok: boolean }>(
        `SELECT pg_try_advisory_lock(hashtext('e2e-zona:' || $1)) AS ok`,
        [z.kode],
      );
      if (!k.rows[0]?.ok) continue;
      await c.query(
        `UPDATE slot_kirim SET status = 'DITUTUP' WHERE zona_id = $1 AND status = 'DIBUKA'`,
        [z.id],
      );
      const dp = KONFIG_LOKASI_UJI.zona.find((x) => x.kode === z.kode)?.dropPoint[0];
      if (!dp) throw new Error(`zona ${z.kode} tidak ada di fixtures/lokasi.e2e.json`);
      return {
        titik: { latitude: dp.lat, longitude: dp.lng },
        id: z.id,
        kode: z.kode,
        namaKelurahan: z.nama,
        dropPointId: z.dp_id,
        dropPointKode: z.dp_kode,
        dropPointNama: z.dp_nama,
        lepas: async () => {
          await c.end();
        },
      };
    }
    throw new Error(
      "semua zona kolam e2e sedang dipakai (tambah zona di fixtures/lokasi.e2e.json)",
    );
  } catch (e) {
    await c.end();
    throw e;
  }
}

export interface SlotUji {
  readonly id: string;
}

/**
 * Slot kirim DIBUKA di zona tes. Cut-off bawaan 1 hari lagi (jauh di atas TTL & batas grup baru), tanggal
 * kirim 3 hari lagi (WIB). Cut-off dimajukan saat tes butuh (`majukanCutoff`, RT-02 opsi a).
 */
export async function buatSlot(
  zona: ZonaUji,
  o: { cutOffDalamMenit?: number } = {},
): Promise<SlotUji> {
  const menit = o.cutOffDalamMenit ?? 24 * 60;
  // Unik per (zona, tanggal, mulai): slot kedua dst. milik tes yang sama memakai tanggal berikutnya.
  for (let hari = 3; hari < 60; hari++) {
    const r = await q(
      `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada)
       VALUES ($1, ((now() AT TIME ZONE 'Asia/Jakarta')::date + $3::int), '09:00', '12:00',
               now() + make_interval(mins => $2))
       ON CONFLICT DO NOTHING RETURNING id`,
      [zona.id, menit, hari],
    );
    if (r[0]) return { id: String(r[0]["id"]) };
  }
  throw new Error("tidak ada tanggal slot bebas di zona tes");
}

// ---------------------------------------------------------------------------------------------------------
// Produk (harga UJI)
// ---------------------------------------------------------------------------------------------------------

/** Harga uji per satuan jual. Wajib modal < franchise ≤ mitra ≤ satuan (pagar harga, CLAUDE.md). */
export interface HargaUji {
  readonly modalRp: number;
  readonly satuanRp: number;
  readonly mitraRp: number;
}

export const HARGA_UJI_BAWAAN: HargaUji = { modalRp: 1_000, satuanRp: 1_200, mitraRp: 1_100 };

export interface SatuanJualUji {
  readonly id: string;
  readonly jenis: "PCS_1" | "PCS_3" | "LUSIN";
  readonly harga: HargaUji;
}

export interface ProdukUji {
  readonly id: string;
  readonly nama: string;
  readonly skuId: string;
  readonly satuan: readonly SatuanJualUji[];
}

const ISI: Record<SatuanJualUji["jenis"], number> = { PCS_1: 1, PCS_3: 3, LUSIN: 12 };

/**
 * Produk bebas PPN fiktif di kategori seed `gula`, tayang, stok lokal di gudang pusat.
 * `satuan` bawaan: satu PCS_1 dengan HARGA_UJI_BAWAAN. Nama unik per tes (dipakai sebagai selektor).
 * Stok diisi di SEMUA gudang aktif (pusat + gudang cabang tiap zona kolam).
 */
export async function buatProduk(
  o: {
    nama?: string;
    stok?: number;
    satuan?: readonly { jenis: SatuanJualUji["jenis"]; harga: HargaUji }[];
  } = {},
): Promise<ProdukUji> {
  const nama = o.nama ?? `Gula Uji ${kodeUnik().toUpperCase()}`;
  const daftar = o.satuan ?? [{ jenis: "PCS_1" as const, harga: HARGA_UJI_BAWAAN }];
  for (const s of daftar) {
    const h = s.harga;
    if (!(h.modalRp < h.mitraRp && h.mitraRp <= h.satuanRp)) {
      throw new Error("harga uji melanggar pagar: wajib modal < mitra ≤ satuan");
    }
  }
  return transaksi(async (c) => {
    const p = await c.query<{ id: string }>(
      `INSERT INTO produk (kategori_id, nama, bebas_ppn) SELECT id, $1, true FROM kategori WHERE kode = 'gula' RETURNING id`,
      [nama],
    );
    const id = p.rows[0]?.id ?? "";
    const s = await c.query<{ id: string }>(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
      [id, `E2E-${acakHex(5).toUpperCase()}`],
    );
    const skuId = s.rows[0]?.id ?? "";
    const satuan: SatuanJualUji[] = [];
    for (const d of daftar) {
      const sj = await c.query<{ id: string }>(
        `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram, tayang)
         VALUES ($1, $2, $3, $4, true) RETURNING id`,
        [skuId, d.jenis, ISI[d.jenis], 500 * ISI[d.jenis]],
      );
      const sjId = sj.rows[0]?.id ?? "";
      await c.query(
        `INSERT INTO modal_satuan_jual (satuan_jual_id, modal_rp, sumber, data_pada, disinkron_pada)
         VALUES ($1, $2, 'MANUAL', now(), now())`,
        [sjId, d.harga.modalRp],
      );
      await c.query(
        `INSERT INTO harga_level (satuan_jual_id, level, mode, harga_jual_rp) VALUES
           ($1, 'SATUAN', 'RUPIAH', $2), ($1, 'MITRA_GROSIR', 'RUPIAH', $3)`,
        [sjId, d.harga.satuanRp, d.harga.mitraRp],
      );
      satuan.push({ id: sjId, jenis: d.jenis, harga: d.harga });
    }
    await c.query(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada)
       SELECT $1, id, $2, now(), now() FROM gudang WHERE aktif`,
      [skuId, o.stok ?? 100_000],
    );
    return { id, nama, skuId, satuan };
  });
}

/**
 * Turunkan harga Belanja Bareng (level MITRA_GROSIR) satu satuan jual — pengganti panel admin harga untuk
 * menyiapkan kasus "harga turun sebelum cut-off" (E2E-12). Pagar DB (trigger 0018) tetap berlaku.
 */
export async function aturHargaMitra(satuanJualId: string, mitraRp: number): Promise<void> {
  await q(
    `UPDATE harga_level SET harga_jual_rp = $2 WHERE satuan_jual_id = $1 AND level = 'MITRA_GROSIR'`,
    [satuanJualId, mitraRp],
  );
}

// ---------------------------------------------------------------------------------------------------------
// Saldo awal (RT-03): koreksi admin four-eyes oleh dua admin fixture
// ---------------------------------------------------------------------------------------------------------

async function adminFixture(c: pg.PoolClient, nomor: string): Promise<string> {
  const ada = await c.query<{ id: string }>(`SELECT id FROM admin WHERE nomor_hp_e164 = $1`, [
    nomor,
  ]);
  if (ada.rows[0]) return ada.rows[0].id;
  const r = await c.query<{ id: string }>(
    `INSERT INTO admin (nama, nomor_hp_e164) VALUES ($1, $2) RETURNING id`,
    [`Admin Fixture E2E ${nomor.slice(-2)}`, nomor],
  );
  return r.rows[0]?.id ?? "";
}

/**
 * Isi saldo akun lewat jalur ledger yang sah (KOREKSI_ADMIN: pengajuan admin A, disetujui admin B), bukan
 * menulis `akun_saldo` langsung. Admin fixture tidak punya kata sandi/TOTP (tidak bisa masuk panel).
 */
export async function isiSaldo(akunId: string, jumlahRp: number): Promise<void> {
  await transaksi(async (c) => {
    const pengaju = await adminFixture(c, "+6280000000901");
    const pemutus = await adminFixture(c, "+6280000000902");
    const pj = await c.query<{ id: string }>(
      `INSERT INTO pengajuan_koreksi_saldo (akun_id, jumlah_rp, alasan, diajukan_oleh)
       VALUES ($1, $2, 'Saldo awal fixture E2E (data uji)', $3) RETURNING id`,
      [akunId, jumlahRp, pengaju],
    );
    const pengajuanId = pj.rows[0]?.id ?? "";
    await c.query(
      `INSERT INTO keputusan_koreksi_saldo (pengajuan_id, hasil, diputuskan_oleh) VALUES ($1, 'DISETUJUI', $2)`,
      [pengajuanId, pemutus],
    );
    const s = await c.query<{ saldo_rp: string }>(
      `SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1 FOR UPDATE`,
      [akunId],
    );
    const sebelum = Number(s.rows[0]?.saldo_rp ?? 0);
    await c.query(
      `INSERT INTO ledger_saldo (akun_id, jumlah_rp, jenis, referensi_jenis, referensi_id, kunci_idempotensi,
         alasan, dibuat_oleh_admin_id, disetujui_oleh_admin_id, saldo_sesudah_rp)
       VALUES ($1, $2, 'KOREKSI_ADMIN', 'PENGAJUAN_KOREKSI', $3, $4, 'Saldo awal fixture E2E (data uji)', $5, $6, $7)`,
      [
        akunId,
        jumlahRp,
        pengajuanId,
        `e2e-koreksi:${randomUUID()}`,
        pengaju,
        pemutus,
        sebelum + jumlahRp,
      ],
    );
  });
}

// ---------------------------------------------------------------------------------------------------------
// Kontrol waktu (RT-02 opsi a): majukan cut-off slot MILIK TES, lalu picu job worker sekali
// ---------------------------------------------------------------------------------------------------------

/** Cut-off slot tes dipindah ke masa lalu (tetap sebelum jam mulai slot, CHECK slot_cutoff_sebelum_mulai). */
export async function majukanCutoff(slot: SlotUji): Promise<void> {
  await q(`UPDATE slot_kirim SET cut_off_pada = now() - interval '1 minute' WHERE id = $1`, [
    slot.id,
  ]);
}

/**
 * TTL tagihan milik tes dianggap sudah lewat: `diterbitkan_pada` & `kedaluwarsa_pada` digeser mundur
 * bersama (CHECK invoice_kedaluwarsa_ttl: kedaluwarsa = terbit + TTL tetap terpenuhi). RT-02 opsi a.
 */
export async function lewatkanTtlTagihan(invoiceId: string): Promise<void> {
  await q(
    `UPDATE invoice
        SET diterbitkan_pada = diterbitkan_pada - make_interval(mins => ttl_menit + 1),
            kedaluwarsa_pada = kedaluwarsa_pada - make_interval(mins => ttl_menit + 1)
      WHERE id = $1 AND status = 'DITERBITKAN'`,
    [invoiceId],
  );
}

export async function idGrup(kode: string): Promise<string> {
  return satu(`SELECT id FROM grup WHERE kode_link = $1`, [kode]);
}

export async function statusGrup(kode: string): Promise<string> {
  return satu(`SELECT status FROM grup WHERE kode_link = $1`, [kode]);
}

// ---------------------------------------------------------------------------------------------------------
// Kelayakan COD (RT-03): jalur yang sama dengan job KPI mingguan T-042 (packages/db/src/cod.int.test.ts)
// ---------------------------------------------------------------------------------------------------------

/**
 * Akun LAYAK COD seperti hasil job evaluasi KPI mingguan: baris `status_cod` netral, lalu per minggu satu baris
 * `log_status_cod` EVALUASI_MINGGUAN diikuti UPDATE (trigger tertunda menolak perubahan tanpa log). Tiga minggu
 * lolos berturut → aktif. Bukan menulis `aktif = true` langsung. Minggu (Senin) & ambang = versi KPI bawaan.
 */
export async function jadikanLayakCod(akunId: string): Promise<void> {
  await transaksi(async (c) => {
    const ambang = await c.query<{ id: string }>(
      `SELECT id FROM ambang_kpi_cod WHERE sumber = 'BAWAAN_KEPUTUSAN'`,
    );
    const ambangId = ambang.rows[0]?.id;
    if (!ambangId) throw new Error("ambang KPI COD bawaan tidak ada (migrasi 0021)");
    await c.query(`INSERT INTO status_cod (akun_id) VALUES ($1)`, [akunId]);
    const minggu = ["2026-11-23", "2026-11-30", "2026-12-07"];
    for (const [i, m] of minggu.entries()) {
      const aktif = i === minggu.length - 1;
      await c.query(
        `INSERT INTO log_status_cod (akun_id, jenis, aktif_sebelum, aktif_sesudah, minggu_sebelum, minggu_sesudah, minggu_mulai, ambang_id)
         VALUES ($1, 'EVALUASI_MINGGUAN', false, $2, $3, $4, $5, $6)`,
        [akunId, aktif, i, i + 1, m, ambangId],
      );
      await c.query(
        `UPDATE status_cod SET minggu_lolos_berturut = $2, aktif = $3 WHERE akun_id = $1`,
        [akunId, i + 1, aktif],
      );
    }
  });
}
