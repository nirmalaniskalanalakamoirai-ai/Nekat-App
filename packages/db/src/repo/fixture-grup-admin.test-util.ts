// Fixture uji T-039 (admin grup & pesanan) untuk PostgreSQL NYATA. Dipakai tes integrasi worker & API.
// SEMUA ANGKA FIKTIF (bukan harga/margin/modal NEKAT; keputusan #6). Tidak diekspor dari paket.
import { randomBytes } from "node:crypto";
import type { Db } from "../koneksi.js";

const hex = (n = 4) => randomBytes(n).toString("hex");

export interface AnggotaUji {
  akunId: string;
  pesertaId: string;
  keranjangId: string;
  invoiceId: string | null;
  barisId: string | null;
  totalRp: number;
}

export interface SpekAnggotaUji {
  /** LUNAS (bawaan), DIKELUARKAN, AKTIF (belum ditagih). */
  status?: "LUNAS" | "DIKELUARKAN" | "AKTIF";
  qty?: number;
  harga?: number;
  modal?: number;
  admin?: number;
  ongkir?: number;
  akunId?: string;
}

export interface FixtureGrupAdmin {
  readonly id: Readonly<Record<string, string>>;
  q(s: string, p?: unknown[]): Promise<Record<string, unknown>[]>;
  angka(s: string, p?: unknown[]): Promise<number>;
  buatAkun(): Promise<string>;
  /** Slot di zona fixture. `hari` relatif 2030-01-01; cut-off bawaan = `cutOff`. */
  buatSlot(o?: {
    hari?: number;
    cutOff?: Date;
    kapasitasGram?: number | null;
    menitSiapPicking?: number | null;
    zonaId?: string;
  }): Promise<string>;
  /** Grup + tagihan terbit (invoice per anggota sesuai status), seperti fixture cut-off T-023. */
  buatGrup(
    slotId: string,
    spek: readonly SpekAnggotaUji[],
    /** T-080a: gudang pemenuhan grup (bawaan gudang fixture); stok uji dibuat di gudang itu. */
    o?: { readonly gudangId?: string },
  ): Promise<{ grupId: string; anggota: AnggotaUji[]; sku: string; sj: string }>;
  /** TAGIHAN_TERBIT → DITAHAN + tinjauan GRUP_DITAHAN (seperti `terapkanDitahan` cut-off). */
  jadikanDitahan(grupId: string, alasan?: string): Promise<void>;
  saldo(akunId: string): Promise<number>;
  statusGrup(grupId: string): Promise<{ status: string; alasan: string | null; slot: string }>;
}

/** Siapkan gudang, zona, drop point, produk di DB uji yang sudah dimigrasi & di-seed. */
export async function siapkanFixtureGrupAdmin(
  db: Db,
  o: { readonly cutOff: Date; readonly awalan: string },
): Promise<FixtureGrupAdmin> {
  const id: Record<string, string> = {};
  const v = (k: string) => id[k] ?? "";
  let nomorHp = 81700000000 + Math.floor(Math.random() * 1_000_000) * 100;
  let nomorKode = Math.floor(Math.random() * 100_000);
  let nomorSlot = 0;

  const q = async (s: string, p: unknown[] = []) =>
    (await db.$client.query<Record<string, unknown>>(s, p)).rows;
  const satu = async (s: string, p: unknown[] = []) => String((await q(s, p))[0]?.["id"]);
  const angka = async (s: string, p: unknown[] = []) => Number((await q(s, p))[0]?.["v"] ?? 0);

  const buatAkun = () =>
    satu(
      `INSERT INTO akun (nomor_hp_e164, hp_hmac, hp_hmac_kunci_versi, hp_terverifikasi_pada, nama_panggilan)
       VALUES ($1, $2, 1, now(), 'Budi') RETURNING id`,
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

  id["gudang"] = await satu(
    `INSERT INTO gudang (kode_konfig, nama, jenis) VALUES ($1, 'Gudang Uji', 'PUSAT') RETURNING id`,
    [`g-${o.awalan}`],
  );
  id["zona"] = await satu(
    `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ($1, 'Kelurahan Uji', $2) RETURNING id`,
    [`z-${o.awalan}`, v("gudang")],
  );
  id["zona2"] = await satu(
    `INSERT INTO zona (kode_konfig, nama_kelurahan, gudang_id) VALUES ($1, 'Kelurahan Lain', $2) RETURNING id`,
    [`z2-${o.awalan}`, v("gudang")],
  );
  id["dp"] = await satu(
    `INSERT INTO drop_point (kode_konfig, zona_id, gudang_id, nama) VALUES ($1, $2, $3, 'DP Uji') RETURNING id`,
    [`dp-${o.awalan}`, v("zona"), v("gudang")],
  );
  await q(`UPDATE zona SET drop_point_pusat_id = $2, aktif = true WHERE id = $1`, [
    v("zona"),
    v("dp"),
  ]);
  id["produk"] = await satu(
    `INSERT INTO produk (kategori_id, nama) SELECT id, 'Gula Pasir' FROM kategori WHERE kode = 'gula' RETURNING id`,
  );

  async function buatBarang(gudangId = v("gudang")) {
    const sku = await satu(
      `INSERT INTO sku (produk_id, kode_sku, satuan_dasar) VALUES ($1, $2, 'pcs') RETURNING id`,
      [v("produk"), `GA-${hex()}`],
    );
    const sj = await satu(
      `INSERT INTO satuan_jual (sku_id, jenis, isi_satuan_dasar, berat_gram) VALUES ($1, 'PCS_1', 1, 1000) RETURNING id`,
      [sku],
    );
    await q(
      `INSERT INTO stok_lokasi (sku_id, gudang_id, tersedia, data_pada, disinkron_pada) VALUES ($1, $2, 1000000, now(), now())`,
      [sku, gudangId],
    );
    return { sku, sj };
  }

  return {
    id,
    q,
    angka,
    buatAkun,
    async buatSlot(s = {}) {
      const hari = s.hari ?? 2 + nomorSlot++;
      if (s.hari !== undefined) nomorSlot++;
      return satu(
        `INSERT INTO slot_kirim (zona_id, tanggal, mulai, selesai, cut_off_pada, kapasitas_gram, menit_siap_picking)
         VALUES ($1, DATE '2030-01-01' + $2::int, '09:00', '12:00', $3, $4, $5) RETURNING id`,
        [
          s.zonaId ?? v("zona"),
          hari,
          s.cutOff ?? o.cutOff,
          s.kapasitasGram ?? null,
          s.menitSiapPicking ?? null,
        ],
      );
    },
    async buatGrup(slotId, spek, og = {}) {
      const gudangGrup = og.gudangId ?? v("gudang");
      const barang = await buatBarang(gudangGrup);
      const akun: string[] = [];
      for (const s of spek) akun.push(s.akunId ?? (await buatAkun()));
      const zonaSlot = String(
        (await q(`SELECT zona_id FROM slot_kirim WHERE id = $1`, [slotId]))[0]?.["zona_id"],
      );
      const grupId = await satu(
        `INSERT INTO grup (kode_link, host_akun_id, zona_id, slot_kirim_id, gudang_id)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [kodeLink(), akun[0], zonaSlot, slotId, gudangGrup],
      );
      const anggota: AnggotaUji[] = [];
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
        anggota.push({
          akunId,
          pesertaId,
          keranjangId,
          invoiceId: null,
          barisId: null,
          totalRp: 0,
        });
      }
      const terbit = new Date(o.cutOff.getTime() - 3_600_000);
      await q(
        `UPDATE grup SET status = 'TAGIHAN_TERBIT', tagihan_diterbitkan_pada = $2 WHERE id = $1`,
        [grupId, terbit],
      );
      for (const [i, s] of spek.entries()) {
        const a = anggota[i];
        if (!a || s.status === "AKTIF") continue;
        const qty = s.qty ?? 1;
        const harga = s.harga ?? 1_000;
        const admin = s.admin ?? 0;
        const ongkir = s.ongkir ?? 0;
        const subtotal = harga * qty;
        const total = subtotal + admin + ongkir;
        const invoiceId = await satu(
          `INSERT INTO invoice (nomor, grup_id, pembayar_akun_id, diterbitkan_pada, ttl_menit, kedaluwarsa_pada,
             subtotal_barang_rp, biaya_admin_rp, ongkir_rp, total_rp, saldo_dipakai_rp, sisa_bayar_rp)
           VALUES ($1, $2, $3, $4, 60, $4::timestamptz + interval '60 minutes', $5, $6, $7, $8, 0, $8) RETURNING id`,
          [`INV-${o.awalan}-${hex()}`, grupId, a.akunId, terbit, subtotal, admin, ongkir, total],
        );
        await q(
          `INSERT INTO invoice_peserta (invoice_id, peserta_id, grup_id) VALUES ($1, $2, $3)`,
          [invoiceId, a.pesertaId, grupId],
        );
        const barisId = await satu(
          `INSERT INTO baris_invoice (invoice_id, peserta_id, jenis, satuan_jual_id, nama_snapshot, qty,
             level_harga, harga_dibayar_rp, modal_snapshot_rp, versi_harga, bebas_ppn, ppn_faktor_pembilang, ppn_faktor_penyebut, nilai_rp)
           VALUES ($1, $2, 'BARANG', $3, 'Barang uji', $4, 'MITRA_GROSIR', $5, $6, 'v-uji', true, 1, 1, $7) RETURNING id`,
          [invoiceId, a.pesertaId, barang.sj, qty, harga, s.modal ?? harga - 1, subtotal],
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
          [barisId, barang.sku, gudangGrup, qty],
        );
        a.invoiceId = invoiceId;
        a.barisId = barisId;
        a.totalRp = total;
        if ((s.status ?? "LUNAS") === "LUNAS") {
          await q(`UPDATE invoice SET status = 'LUNAS', lunas_pada = $2 WHERE id = $1`, [
            invoiceId,
            new Date(o.cutOff.getTime() - 3_000_000 + i * 60_000),
          ]);
          await q(`UPDATE peserta_grup SET status = 'LUNAS' WHERE id = $1`, [a.pesertaId]);
        } else {
          await q(`UPDATE invoice SET status = 'KEDALUWARSA' WHERE id = $1`, [invoiceId]);
          await q(
            `UPDATE peserta_grup SET status = 'DIKELUARKAN', dikeluarkan_pada = now() WHERE id = $1`,
            [a.pesertaId],
          );
        }
      }
      return { grupId, anggota, ...barang };
    },
    async jadikanDitahan(grupId, alasan = "DI_BAWAH_MODAL") {
      await q(
        `UPDATE grup SET status = 'DITAHAN', alasan_status = $2, ditahan_pada = now() WHERE id = $1`,
        [grupId, alasan],
      );
      await q(
        `INSERT INTO antrean_tinjauan (jenis, entitas_jenis, entitas_id, data)
         VALUES ('GRUP_DITAHAN', 'grup', $1, $2)`,
        [grupId, JSON.stringify({ alasan, sumber: "CUTOFF" })],
      );
    },
    saldo: (akunId) =>
      angka(
        `SELECT COALESCE((SELECT saldo_rp FROM akun_saldo WHERE akun_id = $1), 0)::bigint AS v`,
        [akunId],
      ),
    async statusGrup(grupId) {
      const [g] = await q(`SELECT status, alasan_status, slot_kirim_id FROM grup WHERE id = $1`, [
        grupId,
      ]);
      return {
        status: String(g?.["status"]),
        alasan: (g?.["alasan_status"] as string | null) ?? null,
        slot: String(g?.["slot_kirim_id"]),
      };
    },
  };
}
