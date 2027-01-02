// Fixture uji T-040 (picking & daftar antar) untuk PostgreSQL NYATA, di atas fixture T-039. Tidak diekspor
// dari paket. SEMUA DATA FIKTIF (nama, nomor HP, alamat contoh; bukan data pembeli).
import { kunciPickingCutoff } from "@nekat/domain";
import { permintaanPickingSchema } from "@nekat/shared";
import type { Db } from "../koneksi.js";
import type {
  AnggotaUji,
  FixtureGrupAdmin,
  SpekAnggotaUji,
} from "./fixture-grup-admin.test-util.js";
import { buatRepoOutboxPicking } from "./outbox-picking.js";

/** Alamat fiktif peserta antar rumah (PII uji: dipakai untuk memastikan tidak bocor). */
export const ALAMAT_UJI = {
  label: "Rumah",
  alamatTeks: "Jl. Contoh Uji No. 7",
  patokan: "Pagar hijau",
  catatanKurir: "Titip satpam",
  lat: -6.2,
  lng: 106.8,
};

export interface GrupTerkunciUji {
  readonly grupId: string;
  readonly anggota: AnggotaUji[];
  readonly sku: string;
  readonly kunciPicking: string;
}

/**
 * Grup HARGA_TERKUNCI seperti hasil cut-off (G5) tanpa menjalankan engine harga: baris BARANG lunas
 * `qty_teralokasi = qty`, peserta LUNAS → TERKUNCI, outbox `picking:{grup}:v1`. Peserta dengan indeks di
 * `antarRumah` memakai ANTAR_RUMAH + alamat_snapshot fiktif; lainnya DROP_POINT (drop point fixture).
 */
export async function grupTerkunciUji(
  fx: FixtureGrupAdmin,
  slotId: string,
  spek: readonly SpekAnggotaUji[],
  o: { readonly antarRumah?: readonly number[]; readonly gudangId?: string } = {},
): Promise<GrupTerkunciUji> {
  const g = await fx.buatGrup(slotId, spek, o.gudangId ? { gudangId: o.gudangId } : {});
  for (const i of o.antarRumah ?? []) {
    const a = g.anggota[i];
    if (!a) continue;
    const [al] = await fx.q(
      `INSERT INTO alamat (akun_id, zona_id, label, alamat_teks, patokan, catatan_kurir, lat, lng)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [
        a.akunId,
        fx.id["zona"],
        ALAMAT_UJI.label,
        ALAMAT_UJI.alamatTeks,
        ALAMAT_UJI.patokan,
        ALAMAT_UJI.catatanKurir,
        ALAMAT_UJI.lat,
        ALAMAT_UJI.lng,
      ],
    );
    await fx.q(
      `UPDATE peserta_grup SET cara_kirim = 'ANTAR_RUMAH', drop_point_id = NULL, alamat_id = $2,
              alamat_snapshot = $3 WHERE id = $1`,
      [a.pesertaId, al?.["id"], JSON.stringify(ALAMAT_UJI)],
    );
  }
  await fx.q(
    `UPDATE baris_invoice b SET qty_teralokasi = b.qty FROM invoice i
      WHERE b.invoice_id = i.id AND i.grup_id = $1 AND i.status = 'LUNAS' AND b.jenis = 'BARANG'`,
    [g.grupId],
  );
  await fx.q(
    `UPDATE peserta_grup SET status = 'TERKUNCI' WHERE grup_id = $1 AND status = 'LUNAS'`,
    [g.grupId],
  );
  // Seperti cut-off (lepasReservasi): reservasi baris teralokasi → TERPAKAI.
  await fx.q(
    `UPDATE reservasi_stok r SET status = 'TERPAKAI', selesai_pada = now()
       FROM baris_invoice b JOIN invoice i ON i.id = b.invoice_id
      WHERE r.baris_invoice_id = b.id AND i.grup_id = $1 AND b.qty_teralokasi > 0
        AND r.status = 'AKTIF'`,
    [g.grupId],
  );
  await fx.q(`UPDATE grup SET status = 'HARGA_TERKUNCI' WHERE id = $1`, [g.grupId]);
  const baris = await fx.q(
    `SELECT p.id AS anggota, p.cara_kirim, p.drop_point_id, b.qty_teralokasi AS qty
       FROM peserta_grup p JOIN baris_invoice b ON b.peserta_id = p.id AND b.jenis = 'BARANG'
      WHERE p.grup_id = $1 AND p.status = 'TERKUNCI' ORDER BY p.id`,
    [g.grupId],
  );
  const slot = (
    await fx.q(
      `SELECT tanggal::text AS tanggal, to_char(mulai, 'HH24:MI') AS mulai, to_char(selesai, 'HH24:MI') AS selesai
         FROM slot_kirim WHERE id = $1`,
      [slotId],
    )
  )[0];
  const kunci = kunciPickingCutoff(g.grupId);
  const payload = permintaanPickingSchema.parse({
    grupId: g.grupId,
    lokasiId: o.gudangId ?? fx.id["gudang"],
    kunciIdempotensi: kunci,
    slotKirim: { tanggal: slot?.["tanggal"], mulai: slot?.["mulai"], selesai: slot?.["selesai"] },
    baris: baris.map((b) => ({
      anggotaId: b["anggota"],
      skuId: g.sku,
      qty: Number(b["qty"]),
      caraKirim: b["cara_kirim"],
      dropPointId: b["drop_point_id"] ?? null,
    })),
  });
  await fx.q(
    `INSERT INTO outbox (grup_id, jenis, kunci_idempotensi, payload) VALUES ($1, 'PICKING', $2, $3)`,
    [g.grupId, kunci, JSON.stringify(payload)],
  );
  return { grupId: g.grupId, anggota: g.anggota, sku: g.sku, kunciPicking: kunci };
}

/**
 * Konsumen picking sederhana untuk tes API (tanpa worker): klaim semua entri jatuh tempo dan tandai
 * DITERIMA → G12 (grup DIPROSES + paket) di transaksi repo yang sebenarnya.
 */
export async function terimaSemuaPicking(
  db: Db,
  // +1 dtk: `now()` PG bermikrodetik, Date bermilidetik (entri baru harus sudah jatuh tempo).
  sekarang = new Date(Date.now() + 1_000),
): Promise<number> {
  const repo = buatRepoOutboxPicking(db, { sumberStok: "local" });
  const entri = await repo.klaim(500, sekarang, 120_000);
  let n = 0;
  for (const e of entri) {
    const p = permintaanPickingSchema.parse(e.payload);
    if (
      await repo.tandaiTerkirim(
        e,
        { grupId: p.grupId, status: "DITERIMA", referensiSumber: null },
        sekarang,
      )
    ) {
      n++;
    }
  }
  return n;
}
