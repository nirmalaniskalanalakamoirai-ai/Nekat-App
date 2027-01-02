// Fixture Lingkaran Belanja (T-076, spec T-074 §15.3). Grup sampai HARGA_TERKUNCI lewat alur nyata (fixtures/grup.ts
// `grupTerkunci`: barang → Siap → terbit → cut-off dimajukan → job cut-off). Simpan lingkaran / persetujuan /
// "Belanja Bareng lagi" yang BUKAN pokok tes memakai rute API yang sama dengan web (ber-sesi akun masing-masing).
// Flag & versi kebijakan ditulis global-setup (DB uji saja). SEMUA ANGKA FIKTIF & KHUSUS UJI.
import type { AkunUji } from "./akun.js";
import { buatProduk, buatSlot, isiSaldo, type SlotUji, type ZonaUji } from "./data.js";
import { q, satu } from "./db.js";
import { grupTerkunci } from "./grup.js";

/** Saldo awal FIKTIF: cukup untuk 3 × harga Belanja Bareng uji (1.100) per akun. */
export const SALDO_UJI = 10_000;
const QTY = 3;

export const tujuanDp = (zona: ZonaUji) => ({
  jenis: "DROP_POINT" as const,
  dropPointKode: zona.dropPointKode,
});

/** Grup host + anggota sampai HARGA_TERKUNCI (grup berhasil, §5.1). Mengembalikan kode grup. */
export async function grupBerhasil(o: {
  zona: ZonaUji;
  slot: SlotUji;
  host: AkunUji;
  anggota: readonly AkunUji[];
}): Promise<string> {
  const produk = await buatProduk();
  for (const a of [o.host, ...o.anggota]) await isiSaldo(a.id, SALDO_UJI);
  return grupTerkunci({
    zona: o.zona,
    slot: o.slot,
    host: o.host,
    anggota: o.anggota,
    satuanJualId: produk.satuan[0]?.id ?? "",
    qty: QTY,
  });
}

export async function simpanLingkaran(host: AkunUji, kode: string, nama?: string): Promise<string> {
  const r = (await host.api.kirim(
    "POST",
    `/api/grup/${kode}/lingkaran`,
    nama !== undefined ? { nama } : {},
  )) as { lingkaran: { id: string } };
  return r.lingkaran.id;
}

export async function jawab(a: AkunUji, lingkaranId: string, setuju: boolean): Promise<void> {
  await a.api.kirim("POST", `/api/lingkaran/${lingkaranId}/persetujuan`, {
    setuju,
    sumber: "HALAMAN_GRUP",
  });
}

/**
 * Grup berhasil → disimpan sebagai lingkaran → `setuju` menjawab "Ya" berurutan (urutan = urutan pewaris).
 * Slot tes sudah lewat cut-off setelahnya; `slotBaru` = slot DIBUKA untuk "Belanja Bareng lagi".
 */
export async function lingkaranSiap(o: {
  zona: ZonaUji;
  slot: SlotUji;
  host: AkunUji;
  anggota: readonly AkunUji[];
  setuju: readonly AkunUji[];
  nama?: string;
}): Promise<{ kode: string; id: string; slotBaru: SlotUji }> {
  const kode = await grupBerhasil(o);
  const id = await simpanLingkaran(o.host, kode, o.nama);
  for (const a of o.setuju) await jawab(a, id, true);
  const slotBaru = await buatSlot(o.zona);
  return { kode, id, slotBaru };
}

/** "Belanja Bareng lagi" lewat API (setup untuk tes undangan); mengembalikan kode grup baru. */
export async function belanjaLagiApi(host: AkunUji, id: string, zona: ZonaUji): Promise<string> {
  const r = (await host.api.kirim("POST", `/api/lingkaran/${id}/belanja-lagi`, {
    tujuan: tujuanDp(zona),
  })) as { grup: { grup: { kode: string } } };
  return r.grup.grup.kode;
}

/** Kode grup ULANG lingkaran (terbaru). */
export async function kodeGrupUlang(lingkaranId: string): Promise<string[]> {
  const r = await q(
    `SELECT g.kode_link FROM grup_lingkaran gl JOIN grup g ON g.id = gl.grup_id
      WHERE gl.lingkaran_id = $1 AND gl.asal = 'ULANG' ORDER BY g.dibuat_pada`,
    [lingkaranId],
  );
  return r.map((x) => String(x["kode_link"]));
}

export async function jumlahAnggotaSetuju(lingkaranId: string): Promise<number> {
  return Number(
    await satu(
      `SELECT count(*) FROM anggota_lingkaran WHERE lingkaran_id = $1 AND status = 'SETUJU'`,
      [lingkaranId],
    ),
  );
}

/** Flag `fitur.lingkaran` (DB uji). Dipakai LB-E-09; tes lingkaran berjalan berurutan di satu worker. */
export async function aturFiturLingkaran(nyala: boolean): Promise<void> {
  await q(
    `INSERT INTO konfigurasi (kunci, nilai) VALUES ('fitur.lingkaran', $1::jsonb)
     ON CONFLICT (kunci) DO UPDATE SET nilai = EXCLUDED.nilai`,
    [nyala ? "true" : "false"],
  );
}

/** Pembekuan lewat fixture (panel CS belum ada), alasan wajib seperti CHECK `akun_dibekukan_alasan`. */
export async function bekukan(akunId: string): Promise<void> {
  await q(
    `UPDATE akun SET status = 'DIBEKUKAN', dibekukan_alasan = 'Uji E2E: dibekukan CS' WHERE id = $1`,
    [akunId],
  );
}
