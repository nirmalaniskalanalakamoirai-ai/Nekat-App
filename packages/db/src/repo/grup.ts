// Repositori engine grup inti (T-022a, port `RepoGrup`). Spesifikasi: docs/flow/group-order.md §3–§5, §8.
//
// Urutan kunci (pembayaran.md §3.5 butir 5) di SEMUA mutasi:
//   grup FOR UPDATE → slot_kirim FOR SHARE → [stok SKU: tidak dipakai T-022a] → advisory xact lock
//   (akun × slot, U-03) → peserta_grup (FOR UPDATE / insert) → akun FOR SHARE.
// T-078a (ADR-0002 §5): transaksi yang menerima pesanan baru mengunci `gudang` FOR SHARE sesudah slot (grup:
// `grup.gudang_id`; buat grup: `zona` FOR SHARE → `gudang` FOR SHARE) dan menolak GUDANG_NONAKTIF. Tidak pernah
// FOR SHARE/UPDATE pada `drop_point` (lihat repo/kunci-gudang.ts).
// Buat grup belum punya baris grup: mulai dari slot_kirim. Transaksi yang MENGUBAH slot wajib mengunci
// grup-grup di slot itu lebih dulu (urut id), atau tidak memegang kunci slot saat mengunci grup.
// Tidak ada stok yang dikunci/dipotong: barang di keranjang tidak memotong stok (P-08); stok hanya dibaca
// dari snapshot katalog yang disiapkan pemanggil sebelum transaksi. Tidak ada HTTP di dalam transaksi.
//
// Syarat grup dihitung ULANG dari data anggota di dalam kunci grup (bukan counter, group-order §3.1);
// kolom cache grup (akun_menambah_barang, total_belanja_rp, harga_grup_berlaku) & status DIBUKA ⇄ AKTIF
// ditulis di transaksi yang sama dengan perubahan barang/anggota.
import { randomBytes } from "node:crypto";
import {
  bacaKonfigurasiGrup,
  cekAkunBolehIkut,
  cekBelumLewatBatasTerbit,
  cekBolehUbahKeranjang,
  cekGrupMasihMengumpulkan,
  cekPindahSlotHost,
  cekSlotBolehGabung,
  cekUbahBaris,
  GalatCheckout,
  cekZona,
  galatGrup,
  hitungSyaratGrup,
  kodeGrupDariAcak,
  namaSamaran,
  pilihHostPengganti,
  rincianKeranjangGrup,
  STATUS_GRUP_AKHIR,
  STATUS_PENGUMPULAN,
  statusPengumpulan,
  type AnggotaTersimpan,
  type BarisKeranjangGrup,
  type GrupTersimpan,
  type HasilKeluar,
  type KeadaanAnggota,
  type KeadaanGrup,
  type KonfigurasiGrup,
  type PenyebabSiapDicabut,
  type RepoGrup,
  type SatuanPerId,
  type SlotTersimpan,
  type StatusSyaratGrup,
  type TujuanKirim,
} from "@nekat/domain";
import { and, asc, count, eq, gt, inArray, isNull, notInArray, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
// Keputusan §3 + F-23: SATU aturan persetujuan S&K/Kebijakan Privasi untuk gerbang grup dan layar
// persetujuan (T-017, docs/spec/T-017-persetujuan-sk.md §2, §6).
import { sudahSetujuSk } from "./persetujuan-legal.js";
// O-09 (T-068): kapasitas slot tujuan memakai pemeriksaan CD-06 yang SAMA dengan penerbitan tagihan.
// (Siklus impor checkout.ts ↔ grup.ts aman: hanya fungsi yang dipakai saat dipanggil, bukan saat modul dimuat.)
import { kunciDanCekKapasitasSlot } from "./checkout.js";
import { cekBelumPersiapanJ04 } from "./terbit-otomatis.js";
import { kunciGudangAktif, kunciZonaPenerima } from "./kunci-gudang.js";
import {
  akun,
  alamat,
  dropPoint,
  grup,
  itemKeranjang,
  keranjang,
  konfigurasi,
  logAudit,
  outbox,
  pesertaGrup,
  slotKirim,
  STATUS_PESERTA_NONAKTIF,
  zona,
} from "../skema/index.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Pembaca = Db | Tx;

/** Kunci konfigurasi (T-004 §3.15). Nilai tidak diisi agen. */
export const KUNCI_KONFIG_GRUP = {
  minAkun: "grup.min_akun",
  minTotalRp: "grup.minimum_belanja_rp",
  ttlMenit: "invoice.ttl_menit",
  minMenitGrupBaru: "slot.min_menit_grup_baru",
} as const;

/**
 * O-09 (T-068): batas TEKNIS pemindahan slot oleh host per grup per 24 jam (anti spam WA & pencabutan Siap
 * berulang). Bukan angka bisnis.
 */
export const MAKS_PINDAH_SLOT_PER_GRUP_PER_HARI = 3;

/** Batas percobaan ulang transaksi mutasi grup pada 40P01/40001 (teknis; sama dengan penerbitan tagihan). */
export const PERCOBAAN_TX_MAKS = 4;
const JEDA_ULANG_TX_MS = 25;

function kodeGalatPgGrup(err: unknown): string | null {
  let e: unknown = err;
  for (let i = 0; i < 4 && typeof e === "object" && e !== null; i++) {
    const kode = (e as { code?: unknown }).code;
    if (typeof kode === "string" && /^[0-9A-Z]{5}$/.test(kode)) return kode;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

/** Percobaan membuat kode unik sebelum menyerah (ruang 32^6; tabrakan sangat jarang, M-10). */
const PERCOBAAN_KODE = 8;

export interface OpsiRepoGrup {
  /** Sumber byte acak untuk kode grup. Bawaan CSPRNG; hanya diganti di tes tabrakan. */
  readonly acak?: (n: number) => Uint8Array;
}

const kolomGrup = {
  id: grup.id,
  kode: grup.kodeLink,
  status: grup.status,
  tagihanDiterbitkanPada: grup.tagihanDiterbitkanPada,
  minAkun: grup.minAkun,
  gudangId: grup.gudangId,
  zonaId: grup.zonaId,
  // T-064: kode zona untuk penyaring tujuan tombol tambah di web (subkueri skalar; kunci FOR UPDATE tetap
  // hanya pada tabel di FROM).
  zonaKode: sql<string | null>`(SELECT z.kode_konfig FROM zona z WHERE z.id = ${grup.zonaId})`,
  slotKirimId: grup.slotKirimId,
  hostAkunId: grup.hostAkunId,
};

const kolomSlot = {
  id: slotKirim.id,
  zonaId: slotKirim.zonaId,
  tanggal: slotKirim.tanggal,
  mulai: slotKirim.mulai,
  selesai: slotKirim.selesai,
  cutOffPada: slotKirim.cutOffPada,
  status: slotKirim.status,
};

type BarisGrup = GrupTersimpan & { slotKirimId: string; hostAkunId: string };
type BarisSlot = SlotTersimpan & { zonaId: string };

const pesertaHidup = notInArray(pesertaGrup.status, [...STATUS_PESERTA_NONAKTIF]);

function keGrup(b: BarisGrup): GrupTersimpan {
  return {
    id: b.id,
    kode: b.kode,
    status: b.status,
    tagihanDiterbitkanPada: b.tagihanDiterbitkanPada,
    minAkun: b.minAkun,
    gudangId: b.gudangId,
    zonaId: b.zonaId,
    zonaKode: b.zonaKode ?? null,
  };
}

function keSlot(b: BarisSlot): SlotTersimpan {
  return {
    id: b.id,
    tanggal: b.tanggal,
    mulai: b.mulai,
    selesai: b.selesai,
    cutOffPada: b.cutOffPada,
    status: b.status,
  };
}

async function kunciGrup(tx: Tx, kode: string): Promise<BarisGrup> {
  const [g] = await tx.select(kolomGrup).from(grup).where(eq(grup.kodeLink, kode)).for("update");
  if (!g) throw galatGrup("GRUP_TIDAK_DITEMUKAN");
  return g;
}

async function bacaSlot(
  tx: Pembaca,
  slotId: string,
  kunci: "share" | null,
): Promise<BarisSlot | undefined> {
  const q = tx.select(kolomSlot).from(slotKirim).where(eq(slotKirim.id, slotId));
  const [s] = kunci ? await q.for(kunci) : await q;
  return s;
}

/** U-03 (DEFAULT): maks 1 grup per akun per slot. Kunci advisory menserialkan buat/gabung akun itu. */
async function kunciAkunSlot(tx: Tx, akunId: string, slotId: string): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`grup-akun-slot:${akunId}:${slotId}`}, 0))`,
  );
}

/** U-03: akun peserta hidup grup belum final di slot itu. T-075b: dipakai juga pemilihan slot lingkaran. */
export async function punyaGrupDiSlot(tx: Tx, akunId: string, slotId: string): Promise<boolean> {
  const [x] = await tx
    .select({ id: pesertaGrup.id })
    .from(pesertaGrup)
    .innerJoin(grup, eq(grup.id, pesertaGrup.grupId))
    .where(
      and(
        eq(pesertaGrup.akunId, akunId),
        eq(grup.slotKirimId, slotId),
        pesertaHidup,
        notInArray(grup.status, [...STATUS_GRUP_AKHIR]),
      ),
    )
    .limit(1);
  return x !== undefined;
}

/** Tujuan yang sudah diselesaikan server: kolom peserta (id drop point kanonik) + zona. */
export interface TujuanTerselesaikan {
  readonly zonaId: string | null;
  readonly kolom: {
    readonly caraKirim: "ANTAR_RUMAH" | "DROP_POINT";
    readonly alamatId: string | null;
    readonly dropPointId: string | null;
  };
  /**
   * AL-02: antar rumah boleh dipilih di zona tujuan (`zona.ongkir_minimum_rp` sudah diisi pemilik). Drop point
   * selalu true. Diperiksa pemanggil SETELAH cek zona lewat `cekAntarTersedia`.
   */
  readonly antarTersedia: boolean;
}

/**
 * AL-02 (keputusan.md §17): ongkir minimum zona kosong → antar rumah zona itu tidak tersedia. Ditolak SEBELUM
 * tujuan peserta ditulis (tanpa mencabut Siap siapa pun).
 */
export function cekAntarTersedia(t: TujuanTerselesaikan): void {
  if (t.kolom.caraKirim === "ANTAR_RUMAH" && !t.antarTersedia) {
    throw galatGrup("ANTAR_RUMAH_TIDAK_TERSEDIA");
  }
}

/**
 * Zona dari tujuan milik akun sesi (§8.1): alamat harus milik akun & tidak dihapus; drop point harus
 * aktif (lewat id atau kode LG-01). Tujuan tidak sah → TUJUAN_TIDAK_VALID; di luar zona aktif →
 * `zonaId` null (LUAR_ZONA).
 */
export async function selesaikanTujuan(
  tx: Tx,
  akunId: string,
  t: TujuanKirim,
): Promise<TujuanTerselesaikan> {
  let zonaId: string | null;
  let kolom: TujuanTerselesaikan["kolom"];
  if (t.jenis === "ALAMAT") {
    // T-052a: FOR SHARE agar hapus alamat (FOR UPDATE, repo/alamat.ts) tidak bisa menyelip di antara cek
    // ini dan penulisan tujuan peserta. Kunci daun: transaksi hapus alamat tidak memegang kunci lain.
    const [a] = await tx
      .select({ zonaId: alamat.zonaId })
      .from(alamat)
      .where(and(eq(alamat.id, t.alamatId), eq(alamat.akunId, akunId), isNull(alamat.dihapusPada)))
      .for("share");
    if (!a) throw galatGrup("TUJUAN_TIDAK_VALID");
    zonaId = a.zonaId;
    kolom = { caraKirim: "ANTAR_RUMAH", alamatId: t.alamatId, dropPointId: null };
  } else {
    const [d] = await tx
      .select({ id: dropPoint.id, zonaId: dropPoint.zonaId })
      .from(dropPoint)
      .where(
        and(
          "dropPointId" in t
            ? eq(dropPoint.id, t.dropPointId)
            : eq(dropPoint.kodeKonfig, t.dropPointKode),
          eq(dropPoint.aktif, true),
        ),
      );
    if (!d) throw galatGrup("TUJUAN_TIDAK_VALID");
    zonaId = d.zonaId;
    kolom = { caraKirim: "DROP_POINT", alamatId: null, dropPointId: d.id };
  }
  if (zonaId === null) return { zonaId: null, kolom, antarTersedia: false };
  const [z] = await tx
    .select({ aktif: zona.aktif, ongkirMinimumRp: zona.ongkirMinimumRp })
    .from(zona)
    .where(eq(zona.id, zonaId));
  return {
    zonaId: z?.aktif ? zonaId : null,
    kolom,
    antarTersedia: kolom.caraKirim === "DROP_POINT" || (z?.ongkirMinimumRp ?? null) !== null,
  };
}

/** T-069 (CK-12): siapa & apa yang mencabut Siap. `olehAkunId` null = admin/sistem. */
export interface SebabCabutSiap {
  readonly penyebab: Exclude<PenyebabSiapDicabut, "SENDIRI">;
  readonly olehAkunId: string | null;
}

/**
 * K-22 + CK-11 (T-033b putaran 1, probe P11): perubahan yang bisa mengubah tagihan anggota LAIN (isi keranjang
 * siapa pun, gabung/keluar, tujuan) mencabut "Siap" SEMUA anggota grup beserta pilihan pakai saldo dan total
 * yang disetujui. Dipanggil di dalam kunci grup.
 * T-069 (CK-12): waktu, penyebab, dan pelaku dicatat per keranjang. Keranjang milik pelaku sendiri dicatat
 * `SENDIRI` (tidak dilindungi dari pengeluaran otomatis J-04); keranjang anggota lain dilindungi.
 */
export async function cabutSiapSemua(
  tx: Tx,
  grupId: string,
  sekarang: Date,
  sebab: SebabCabutSiap,
): Promise<void> {
  const oleh = sebab.olehAkunId;
  await tx
    .update(keranjang)
    .set({
      siapPada: null,
      pakaiSaldo: false,
      siapTotalRp: null,
      diubahPada: sekarang,
      siapDicabutPada: sekarang,
      siapDicabutPenyebab:
        oleh === null
          ? sebab.penyebab
          : sql`CASE WHEN ${keranjang.akunId} = ${oleh}::uuid THEN 'SENDIRI' ELSE ${sebab.penyebab} END`,
      siapDicabutOlehAkunId: oleh,
    })
    .where(and(eq(keranjang.grupId, grupId), sql`${keranjang.siapPada} IS NOT NULL`));
}

/** Status akun di bawah FOR SHARE (menahan pembekuan sampai commit, pola T-021). */
async function statusAkun(tx: Tx, akunId: string): Promise<string> {
  const [a] = await tx
    .select({ status: akun.status })
    .from(akun)
    .where(eq(akun.id, akunId))
    .for("share");
  return a?.status ?? "DIHAPUS";
}

async function wajibAkunBolehIkut(tx: Tx, akunId: string, sekarang: Date): Promise<void> {
  const status = await statusAkun(tx, akunId);
  cekAkunBolehIkut({
    status,
    sudahSetujuSk: status === "AKTIF" && (await sudahSetujuSk(tx, akunId, sekarang)),
  });
}

/** Baris semua peserta hidup yang akunnya AKTIF (akun dibekukan tidak dihitung, B-13.2). */
async function barisSemua(tx: Pembaca, grupId: string): Promise<BarisKeranjangGrup[]> {
  return tx
    .select({
      akunId: pesertaGrup.akunId,
      satuanJualId: itemKeranjang.satuanJualId,
      qty: itemKeranjang.qty,
    })
    .from(pesertaGrup)
    .innerJoin(itemKeranjang, eq(itemKeranjang.keranjangId, pesertaGrup.keranjangId))
    .innerJoin(akun, eq(akun.id, pesertaGrup.akunId))
    .where(and(eq(pesertaGrup.grupId, grupId), pesertaHidup, eq(akun.status, "AKTIF")))
    .orderBy(asc(itemKeranjang.dibuatPada), asc(itemKeranjang.id));
}

/** T-075b: undangan TERKIRIM akun ini untuk grup ini → DITERIMA (kunci daun). */
async function tandaiUndanganDiterima(
  tx: Tx,
  grupId: string,
  akunId: string,
  sekarang: Date,
): Promise<void> {
  await tx.execute(
    sql`UPDATE undangan_grup SET status = 'DITERIMA', diputus_pada = ${sekarang}
         WHERE grup_id = ${grupId} AND akun_id = ${akunId} AND status = 'TERKIRIM'`,
  );
}

/** Hitung ulang syarat di dalam kunci grup → tulis cache + status DIBUKA ⇄ AKTIF (update bersyarat). */
async function perbaruiSyarat(
  tx: Tx,
  g: BarisGrup,
  satuan: SatuanPerId,
  k: KonfigurasiGrup,
  sekarang: Date,
): Promise<{ status: string; syarat: StatusSyaratGrup }> {
  const syarat = hitungSyaratGrup(await barisSemua(tx, g.id), satuan, {
    minAkun: g.minAkun,
    minTotalRp: k.minTotalRp,
  });
  const status = statusPengumpulan(syarat);
  const [b] = await tx
    .update(grup)
    .set({
      status,
      akunMenambahBarang: syarat.akunBerbarang,
      totalBelanjaRp: syarat.totalGrup,
      hargaGrupBerlaku: syarat.terpenuhi,
      diubahPada: sekarang,
    })
    .where(
      and(
        eq(grup.id, g.id),
        inArray(grup.status, [...STATUS_PENGUMPULAN]),
        isNull(grup.tagihanDiterbitkanPada),
      ),
    )
    .returning({ status: grup.status });
  // Tidak mungkin di bawah kunci grup (status dicek sebelumnya); tetap gagal tertutup.
  if (!b) throw galatGrup("GRUP_TUTUP");
  return { status: b.status, syarat };
}

async function bacaKeadaan(tx: Pembaca, g: BarisGrup, akunId: string): Promise<KeadaanGrup> {
  const s = await bacaSlot(tx, g.slotKirimId, null);
  if (!s) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
  const peserta = await tx
    .select({
      pesertaId: pesertaGrup.id,
      akunId: pesertaGrup.akunId,
      peran: pesertaGrup.peran,
      keranjangId: pesertaGrup.keranjangId,
      bergabungPada: pesertaGrup.bergabungPada,
      namaPanggilan: akun.namaPanggilan,
    })
    .from(pesertaGrup)
    .innerJoin(akun, eq(akun.id, pesertaGrup.akunId))
    .where(and(eq(pesertaGrup.grupId, g.id), pesertaHidup))
    .orderBy(asc(pesertaGrup.bergabungPada), asc(pesertaGrup.id));
  const semua = await barisSemua(tx, g.id);
  const saya = peserta.find((p) => p.akunId === akunId);
  if (!saya) return { jenis: "BUKAN_ANGGOTA", grup: keGrup(g), slot: keSlot(s), barisSemua: semua };

  const barisSaya = await tx
    .select({ satuanJualId: itemKeranjang.satuanJualId, qty: itemKeranjang.qty })
    .from(itemKeranjang)
    .where(eq(itemKeranjang.keranjangId, saya.keranjangId))
    .orderBy(asc(itemKeranjang.dibuatPada), asc(itemKeranjang.id));
  const anggota: AnggotaTersimpan[] = peserta.map((p) => ({
    pesertaId: p.pesertaId,
    peran: p.peran === "HOST" ? "HOST" : "ANGGOTA",
    samaran: namaSamaran(p.namaPanggilan),
    saya: p.akunId === akunId,
    bergabungPada: p.bergabungPada,
  }));
  return {
    jenis: "ANGGOTA",
    grup: keGrup(g),
    slot: keSlot(s),
    saya: { pesertaId: saya.pesertaId, peran: saya.peran === "HOST" ? "HOST" : "ANGGOTA" },
    anggota,
    barisSemua: semua,
    barisSaya,
  };
}

function wajibAnggota(k: KeadaanGrup): KeadaanAnggota {
  if (k.jenis !== "ANGGOTA") throw galatGrup("GRUP_TIDAK_DITEMUKAN");
  return k;
}

/** Peserta hidup milik akun di grup (FOR UPDATE). */
async function kunciPesertaSaya(tx: Tx, grupId: string, akunId: string) {
  const [p] = await tx
    .select({
      id: pesertaGrup.id,
      peran: pesertaGrup.peran,
      status: pesertaGrup.status,
      keranjangId: pesertaGrup.keranjangId,
    })
    .from(pesertaGrup)
    .where(and(eq(pesertaGrup.grupId, grupId), eq(pesertaGrup.akunId, akunId), pesertaHidup))
    .for("update");
  return p;
}

async function insertPeserta(
  tx: Tx,
  m: {
    grupId: string;
    akunId: string;
    peran: "HOST" | "ANGGOTA";
    tujuan: TujuanTerselesaikan["kolom"];
    sekarang: Date;
  },
): Promise<void> {
  const [k] = await tx
    .insert(keranjang)
    .values({ akunId: m.akunId, grupId: m.grupId, status: "DIPAKAI_GRUP" })
    .returning({ id: keranjang.id });
  if (!k) throw new Error("keranjang gagal dibuat");
  await tx.insert(pesertaGrup).values({
    grupId: m.grupId,
    akunId: m.akunId,
    keranjangId: k.id,
    peran: m.peran,
    status: "AKTIF",
    bergabungPada: m.sekarang,
    ...m.tujuan,
  });
}

export async function bacaKonfigurasi(db: Pembaca): Promise<KonfigurasiGrup> {
  const kunci = Object.values(KUNCI_KONFIG_GRUP);
  const baris = await db
    .select({ kunci: konfigurasi.kunci, nilai: konfigurasi.nilai })
    .from(konfigurasi)
    .where(inArray(konfigurasi.kunci, kunci));
  const peta = new Map(baris.map((b) => [b.kunci, b.nilai]));
  return bacaKonfigurasiGrup({
    minAkun: peta.get(KUNCI_KONFIG_GRUP.minAkun),
    minTotalRp: peta.get(KUNCI_KONFIG_GRUP.minTotalRp),
    ttlMenit: peta.get(KUNCI_KONFIG_GRUP.ttlMenit),
    minMenitGrupBaru: peta.get(KUNCI_KONFIG_GRUP.minMenitGrupBaru),
  });
}

/**
 * T-075b (spec T-074 §10): inti buat grup T-022a TANPA membuka transaksi — dipanggil `buatGrup` (transaksi sendiri,
 * perilaku & urutan kunci `POST /api/grup` tidak berubah) dan "Belanja Bareng lagi" (`repo/lingkaran.ts`, di dalam
 * transaksi yang sudah memegang `lingkaran` FOR UPDATE). Urutan kunci: slot_kirim FOR SHARE → zona FOR SHARE →
 * gudang FOR SHARE (T-078a) → (alamat FOR SHARE, daun) → advisory akun × slot (U-03) → insert grup & peserta host → akun FOR SHARE.
 */
export async function buatGrupDalamTx(
  tx: Tx,
  m: Parameters<RepoGrup["buatGrup"]>[0],
  acak: (n: number) => Uint8Array,
): Promise<KeadaanAnggota> {
  // Belum ada baris grup: kunci pertama = slot_kirim (FOR SHARE), lalu akun × slot.
  const s = await bacaSlot(tx, m.slotKirimId, "share");
  if (!s) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
  // T-078a: zona FOR SHARE → gudang penerima FOR SHARE (gudang dibaca di bawah kunci zona, tanpa baca ulang).
  const z = await kunciZonaPenerima(tx, s.zonaId);
  if (!z) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
  if (!(await kunciGudangAktif(tx, z.gudangId))) throw galatGrup("GUDANG_NONAKTIF");
  const tujuan = await selesaikanTujuan(tx, m.akunId, m.tujuan);
  cekZona(tujuan.zonaId, s.zonaId);
  cekAntarTersedia(tujuan);
  cekSlotBolehGabung(s, m.sekarang, m.konfig);
  await kunciAkunSlot(tx, m.akunId, s.id);
  if (await punyaGrupDiSlot(tx, m.akunId, s.id)) throw galatGrup("SUDAH_PUNYA_GRUP_DI_SLOT");
  await wajibAkunBolehIkut(tx, m.akunId, m.sekarang);

  let baris: BarisGrup | undefined;
  for (let i = 0; i < PERCOBAAN_KODE && !baris; i++) {
    [baris] = await tx
      .insert(grup)
      .values({
        kodeLink: kodeGrupDariAcak(acak(6)),
        hostAkunId: m.akunId,
        zonaId: s.zonaId,
        slotKirimId: s.id,
        gudangId: z.gudangId,
        status: "DIBUKA",
        minAkun: m.konfig.minAkun,
      })
      .onConflictDoNothing({ target: grup.kodeLink })
      .returning(kolomGrup);
  }
  if (!baris) throw galatGrup("KODE_GAGAL_DIBUAT");
  await insertPeserta(tx, {
    grupId: baris.id,
    akunId: m.akunId,
    peran: "HOST",
    tujuan: tujuan.kolom,
    sekarang: m.sekarang,
  });
  return wajibAnggota(await bacaKeadaan(tx, baris, m.akunId));
}

/** T-075b: keadaan anggota akun di grup `grupId` (tanpa kunci baru). Bukan anggota → `GRUP_TIDAK_DITEMUKAN`. */
export async function keadaanAnggotaDalamTx(
  tx: Tx,
  grupId: string,
  akunId: string,
): Promise<KeadaanAnggota> {
  const [g] = await tx.select(kolomGrup).from(grup).where(eq(grup.id, grupId));
  if (!g) throw galatGrup("GRUP_TIDAK_DITEMUKAN");
  return wajibAnggota(await bacaKeadaan(tx, g, akunId));
}

export function buatRepoGrup(db: Db, opsi: OpsiRepoGrup = {}): RepoGrup {
  const acak = opsi.acak ?? ((n: number) => randomBytes(n));
  /**
   * Perbaikan putaran 1 T-078a (jaring pengaman): transaksi mutasi grup diulang bila PostgreSQL membatalkannya
   * karena deadlock/serialisasi (40P01/40001), maks. `PERCOBAAN_TX_MAKS` kali dengan jeda naik — sama dengan
   * batas penerbitan tagihan. Transaksi yang dibatalkan tidak meninggalkan efek, jadi aman diulang.
   */
  const txUlang = async <T>(f: (tx: Tx) => Promise<T>): Promise<T> => {
    for (let i = 0; ; i++) {
      try {
        return await db.transaction(f);
      } catch (e) {
        const k = kodeGalatPgGrup(e);
        if ((k !== "40P01" && k !== "40001") || i + 1 >= PERCOBAAN_TX_MAKS) throw e;
        await new Promise((r) => setTimeout(r, JEDA_ULANG_TX_MS * (i + 1)));
      }
    }
  };

  return {
    konfigurasi: () => bacaKonfigurasi(db),

    async cariGrup(kode) {
      const [g] = await db
        .select({ id: grup.id, gudangId: grup.gudangId })
        .from(grup)
        .where(eq(grup.kodeLink, kode));
      return g ?? null;
    },

    // T-075b: inti `buatGrupDalamTx` dipakai juga "Belanja Bareng lagi" (repo/lingkaran.ts) di transaksinya sendiri.
    buatGrup: (m) => txUlang((tx) => buatGrupDalamTx(tx, m, acak)),

    gabung: (m) =>
      txUlang(async (tx) => {
        const g = await kunciGrup(tx, m.kode);
        cekGrupMasihMengumpulkan(g);
        const s = await bacaSlot(tx, g.slotKirimId, "share");
        if (!s) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
        // T-078a: gudang pemenuhan grup FOR SHARE (gabung = pesanan baru di gudang itu).
        if (!(await kunciGudangAktif(tx, g.gudangId))) throw galatGrup("GUDANG_NONAKTIF");
        // (T-069: gabung setelah batas terbit sudah ditolak `batasGabung` ≥ TTL → SLOT_TERLALU_DEKAT_CUTOFF.)
        cekSlotBolehGabung(s, m.sekarang, m.konfig);
        // CWE-367: gabung yang menunggu kunci sampai sesudah persiapan J-04 tidak boleh mencabut Siap semua.
        await cekBelumPersiapanJ04(tx, g.id);
        const tujuan = await selesaikanTujuan(tx, m.akunId, m.tujuan);
        cekZona(tujuan.zonaId, g.zonaId);
        cekAntarTersedia(tujuan);
        await kunciAkunSlot(tx, m.akunId, s.id);
        if (await kunciPesertaSaya(tx, g.id, m.akunId)) throw galatGrup("SUDAH_ANGGOTA");
        if (await punyaGrupDiSlot(tx, m.akunId, s.id)) throw galatGrup("SUDAH_PUNYA_GRUP_DI_SLOT");
        await insertPeserta(tx, {
          grupId: g.id,
          akunId: m.akunId,
          peran: "ANGGOTA",
          tujuan: tujuan.kolom,
          sekarang: m.sekarang,
        });
        await wajibAkunBolehIkut(tx, m.akunId, m.sekarang);
        await cabutSiapSemua(tx, g.id, m.sekarang, { penyebab: "GABUNG", olehAkunId: m.akunId });
        // Anggota baru belum berbarang: syarat tidak berubah, tetapi cache disegarkan (harga terkini).
        const { status } = await perbaruiSyarat(tx, g, m.satuan, m.konfig, m.sekarang);
        // T-075b WF-5: undangan lingkaran (bila ada) → DITERIMA di transaksi gabung yang sama. `undangan_grup` =
        // kunci DAUN sesudah peserta (spec T-074 §3.8). Tanpa undangan: UPDATE 0 baris, tanpa kunci/efek.
        await tandaiUndanganDiterima(tx, g.id, m.akunId, m.sekarang);
        return wajibAnggota(await bacaKeadaan(tx, { ...g, status }, m.akunId));
      }),

    ubahItem: (m) =>
      txUlang(async (tx) => {
        const g = await kunciGrup(tx, m.kode);
        const s = await bacaSlot(tx, g.slotKirimId, "share");
        if (!s) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
        // T-078a: gudang FOR SHARE di posisinya; nonaktif hanya menolak PENAMBAHAN (mengurangi tetap boleh).
        const gudangAktif = await kunciGudangAktif(tx, g.gudangId);
        const p = await kunciPesertaSaya(tx, g.id, m.akunId);
        // Bukan anggota → 404 (tidak membedakan grup ada/tidak, CWE-639).
        if (!p) throw galatGrup("GRUP_TIDAK_DITEMUKAN");
        cekBolehUbahKeranjang(g, s, m.sekarang);
        cekBelumLewatBatasTerbit(s.cutOffPada, m.konfig.ttlMenit, m.sekarang);
        // CWE-367: `m.sekarang` diambil sebelum kunci; penanda persiapan J-04 dibaca di bawah kunci grup.
        await cekBelumPersiapanJ04(tx, g.id);

        const [lama] = await tx
          .select({ id: itemKeranjang.id, qty: itemKeranjang.qty })
          .from(itemKeranjang)
          .where(
            and(
              eq(itemKeranjang.keranjangId, p.keranjangId),
              eq(itemKeranjang.satuanJualId, m.satuanJualId),
            ),
          )
          .for("update");
        const [jml] = await tx
          .select({ n: count() })
          .from(itemKeranjang)
          .where(eq(itemKeranjang.keranjangId, p.keranjangId));
        const qtyLama = lama?.qty ?? 0;
        const info = m.satuan.get(m.satuanJualId);
        cekUbahBaris({
          satuan: info ? { statusStok: info.satuan.stok.status } : null,
          qtyLama,
          qtyBaru: m.qty,
          jumlahBaris: jml?.n ?? 0,
        });
        if (m.qty > qtyLama && !gudangAktif) throw galatGrup("GUDANG_NONAKTIF");
        if (m.qty > qtyLama) {
          // Akun dibekukan tidak bisa menambah barang (B-13); mengurangi tetap boleh.
          const st = await statusAkun(tx, m.akunId);
          if (st !== "AKTIF") throw galatGrup("AKUN_DIBEKUKAN");
        }

        // PUT qty absolut: permintaan yang sama diulang → tanpa efek (idempoten).
        if (m.qty !== qtyLama) {
          if (m.qty === 0 && lama) {
            await tx.delete(itemKeranjang).where(eq(itemKeranjang.id, lama.id));
          } else if (lama) {
            await tx
              .update(itemKeranjang)
              .set({ qty: m.qty, diubahPada: m.sekarang })
              .where(eq(itemKeranjang.id, lama.id));
          } else {
            await tx.insert(itemKeranjang).values({
              keranjangId: p.keranjangId,
              satuanJualId: m.satuanJualId,
              qty: m.qty,
            });
          }
          // K-22/CK-11 (T-033b): isi keranjang berubah → "Siap" SEMUA anggota dicabut (syarat & harga
          // grup, ongkir, dan total anggota lain bisa ikut berubah).
          await cabutSiapSemua(tx, g.id, m.sekarang, {
            penyebab: "KERANJANG",
            olehAkunId: m.akunId,
          });
        }
        const { status, syarat } = await perbaruiSyarat(tx, g, m.satuan, m.konfig, m.sekarang);
        const k = wajibAnggota(await bacaKeadaan(tx, { ...g, status }, m.akunId));
        // Validasi rincian respons DI DALAM transaksi: penambahan yang membuat subtotal akun ini melewati
        // batas bilangan bulat aman ditolak (rollback), sehingga data ter-commit selalu bisa dibaca
        // tanpa galat. Mengurangi/menghapus tidak pernah ditolak karena nilai.
        if (m.qty > qtyLama && rincianKeranjangGrup(k.barisSaya, m.satuan, syarat).jenuh) {
          throw galatGrup("QTY_TIDAK_VALID");
        }
        return k;
      }),

    keluar: (m) =>
      txUlang(async (tx): Promise<HasilKeluar> => {
        const g = await kunciGrup(tx, m.kode);
        const s = await bacaSlot(tx, g.slotKirimId, "share");
        if (!s) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
        const p = await kunciPesertaSaya(tx, g.id, m.akunId);
        if (!p) throw galatGrup("GRUP_TIDAK_DITEMUKAN");
        // K-22: setelah tagihan terbit tidak bisa keluar (K-40: tidak bisa batal setelah bayar). Slot
        // ditutup / lewat cut-off → keluar ditolak (status grup diurus job cut-off T-023).
        cekBolehUbahKeranjang(g, s, m.sekarang);
        cekBelumLewatBatasTerbit(s.cutOffPada, m.konfig.ttlMenit, m.sekarang);
        // CWE-367: `m.sekarang` diambil sebelum kunci; penanda persiapan J-04 dibaca di bawah kunci grup.
        await cekBelumPersiapanJ04(tx, g.id);

        // Status akhir peserta keluar sukarela = BATAL (skema belum punya KELUAR; lihat GR-03).
        await tx
          .update(pesertaGrup)
          .set({ status: "BATAL", diubahPada: m.sekarang })
          .where(and(eq(pesertaGrup.id, p.id), eq(pesertaGrup.status, "AKTIF")));
        await tx
          .update(keranjang)
          .set({
            status: "DITINGGALKAN",
            siapPada: null,
            pakaiSaldo: false,
            siapTotalRp: null,
            diubahPada: m.sekarang,
          })
          .where(eq(keranjang.id, p.keranjangId));
        await cabutSiapSemua(tx, g.id, m.sekarang, { penyebab: "KELUAR", olehAkunId: m.akunId });

        if (p.peran !== "HOST") {
          await perbaruiSyarat(tx, g, m.satuan, m.konfig, m.sekarang);
          return { hostDipindah: false, grupBatal: false };
        }

        // K-33: host pindah ke anggota hidup yang paling awal bergabung; akun AKTIF diutamakan.
        const sisa = await tx
          .select({
            id: pesertaGrup.id,
            akunId: pesertaGrup.akunId,
            peran: pesertaGrup.peran,
            bergabungPada: pesertaGrup.bergabungPada,
            statusAkun: akun.status,
          })
          .from(pesertaGrup)
          .innerJoin(akun, eq(akun.id, pesertaGrup.akunId))
          .where(and(eq(pesertaGrup.grupId, g.id), pesertaHidup))
          .for("update", { of: pesertaGrup });
        const baru = pilihHostPengganti(
          sisa.map((x) => ({ ...x, akunAktif: x.statusAkun === "AKTIF" })),
        );
        if (!baru) {
          // GR-04 (DIPUTUSKAN 2026-12-24 sementara): masih ada peserta tetapi tidak satu pun akun AKTIF
          // (semua dibekukan) → grup BATAL; peserta sisa ikut BATAL (belum ada tagihan → tanpa dana). Akun
          // beku tidak menerima WA (T-010 §2.1), jadi tidak ada outbox.
          if (sisa.length > 0) {
            const dibatalkan = await tx
              .update(pesertaGrup)
              .set({ status: "BATAL", diubahPada: m.sekarang })
              .where(
                and(
                  inArray(
                    pesertaGrup.id,
                    sisa.map((x) => x.id),
                  ),
                  eq(pesertaGrup.status, "AKTIF"),
                ),
              )
              .returning({ keranjangId: pesertaGrup.keranjangId });
            // Keranjang peserta sisa ikut ditinggalkan (sama dengan keluar sukarela).
            if (dibatalkan.length > 0) {
              await tx
                .update(keranjang)
                .set({
                  status: "DITINGGALKAN",
                  siapPada: null,
                  pakaiSaldo: false,
                  siapTotalRp: null,
                  diubahPada: m.sekarang,
                })
                .where(
                  inArray(
                    keranjang.id,
                    dibatalkan.map((x) => x.keranjangId),
                  ),
                );
            }
          }
          await tx
            .update(grup)
            .set({
              status: "BATAL",
              alasanStatus: sisa.length > 0 ? "TIDAK_ADA_HOST_AKTIF" : "HOST_KELUAR_TANPA_ANGGOTA",
              dibatalkanPada: m.sekarang,
              akunMenambahBarang: 0,
              totalBelanjaRp: 0,
              hargaGrupBerlaku: false,
              diubahPada: m.sekarang,
            })
            .where(and(eq(grup.id, g.id), inArray(grup.status, [...STATUS_PENGUMPULAN])));
          return { hostDipindah: false, grupBatal: true };
        }
        await tx
          .update(pesertaGrup)
          .set({ peran: "HOST", diubahPada: m.sekarang })
          .where(eq(pesertaGrup.id, baru.id));
        await tx
          .update(grup)
          .set({ hostAkunId: baru.akunId, diubahPada: m.sekarang })
          .where(eq(grup.id, g.id));
        await perbaruiSyarat(tx, g, m.satuan, m.konfig, m.sekarang);
        return { hostDipindah: true, grupBatal: false };
      }),

    pindahSlot: (m) =>
      txUlang(async (tx) => {
        // 1. grup FOR UPDATE. Keanggotaan dicek PALING AWAL (peserta dibaca tanpa kunci; posisi kunci peserta
        //    tetap sesudah slot/advisory) agar non-anggota hanya mendapat 404 yang sama dengan kode tidak ada,
        //    tanpa membocorkan status grup/slot (CWE-639). Peran diperiksa ulang di bawah kunci peserta.
        const g = await kunciGrup(tx, m.kode);
        const hidup = await tx
          .select({ akunId: pesertaGrup.akunId, peran: pesertaGrup.peran })
          .from(pesertaGrup)
          .where(and(eq(pesertaGrup.grupId, g.id), pesertaHidup))
          .orderBy(asc(pesertaGrup.akunId));
        const saya = hidup.find((x) => x.akunId === m.akunId);
        if (!saya) throw galatGrup("GRUP_TIDAK_DITEMUKAN");
        if (saya.peran !== "HOST") throw galatGrup("BUKAN_HOST");
        cekGrupMasihMengumpulkan(g);
        // Batas teknis per grup (anti spam WA/pencabutan Siap berulang), dihitung di bawah kunci grup.
        const [jml] = await tx
          .select({ n: count() })
          .from(logAudit)
          .where(
            and(
              eq(logAudit.jenis, "GRUP_PINDAH_SLOT_HOST"),
              eq(logAudit.refJenis, "grup"),
              eq(logAudit.refId, g.id),
              gt(logAudit.waktu, new Date(m.sekarang.getTime() - 24 * 3_600_000)),
            ),
          );
        if ((jml?.n ?? 0) >= MAKS_PINDAH_SLOT_PER_GRUP_PER_HARI) {
          throw galatGrup("BATAS_PINDAH_SLOT");
        }
        // 2. Kedua slot FOR SHARE, urut id naik (tanpa siklus dengan F-21 yang mengunci grup slot asalnya lebih
        //    dulu lalu kedua slot urut id).
        const slotR = await tx
          .select(kolomSlot)
          .from(slotKirim)
          .where(inArray(slotKirim.id, [g.slotKirimId, m.slotTujuanId]))
          .orderBy(asc(slotKirim.id))
          .for("share");
        const asal = slotR.find((x) => x.id === g.slotKirimId);
        const tujuan = slotR.find((x) => x.id === m.slotTujuanId);
        if (!asal) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
        if (!tujuan) throw galatGrup("SLOT_TUJUAN_TIDAK_VALID");
        // T-078a: gudang pemenuhan FOR SHARE sesudah kedua slot.
        if (!(await kunciGudangAktif(tx, g.gudangId))) throw galatGrup("GUDANG_NONAKTIF");
        cekPindahSlotHost({ grup: g, asal, tujuan, sekarang: m.sekarang, konfig: m.konfig });
        cekBelumLewatBatasTerbit(asal.cutOffPada, m.konfig.ttlMenit, m.sekarang);
        await cekBelumPersiapanJ04(tx, g.id);
        // 3. U-03: maks 1 grup per akun per slot — SEMUA anggota hidup (advisory akun × slot tujuan, urut akun).
        for (const x of hidup) {
          await kunciAkunSlot(tx, x.akunId, tujuan.id);
          if (await punyaGrupDiSlot(tx, x.akunId, tujuan.id)) {
            throw galatGrup(
              x.akunId === m.akunId ? "SUDAH_PUNYA_GRUP_DI_SLOT" : "ANGGOTA_PUNYA_GRUP_DI_SLOT",
            );
          }
        }
        // 4. CD-06: kapasitas slot tujuan untuk isi keranjang akun AKTIF (yang akan ditagih). Grup belum
        //    menerbitkan tagihan sehingga belum memakai kapasitas; slot yang tidak muat ditolak sekarang.
        try {
          await kunciDanCekKapasitasSlot(
            tx,
            tujuan.id,
            (await barisSemua(tx, g.id)).map((b) => ({ satuanJualId: b.satuanJualId, qty: b.qty })),
          );
        } catch (e) {
          if (e instanceof GalatCheckout && e.kode === "SLOT_PENUH") throw galatGrup("SLOT_PENUH");
          // T-071 BS-04: barang tanpa berat tidak boleh masuk slot berkapasitas.
          if (e instanceof GalatCheckout && e.kode === "BERAT_BELUM_DIISI") {
            throw galatGrup("BERAT_BELUM_DIISI");
          }
          throw e;
        }
        // 5. Peserta host FOR UPDATE (peran diperiksa ulang) → akun host FOR SHARE (AKTIF).
        const p = await kunciPesertaSaya(tx, g.id, m.akunId);
        if (!p) throw galatGrup("GRUP_TIDAK_DITEMUKAN");
        if (p.peran !== "HOST") throw galatGrup("BUKAN_HOST");
        if ((await statusAkun(tx, m.akunId)) !== "AKTIF") throw galatGrup("AKUN_DIBEKUKAN");

        // 6. Pindah (trigger `grup_pindah_slot` 0032 memeriksa ulang: sebelum terbit, tujuan DIBUKA zona sama,
        //    cut-off tujuan di masa depan).
        const u = await tx
          .update(grup)
          .set({ slotKirimId: tujuan.id, diubahPada: m.sekarang })
          .where(
            and(
              eq(grup.id, g.id),
              eq(grup.slotKirimId, asal.id),
              inArray(grup.status, [...STATUS_PENGUMPULAN]),
              isNull(grup.tagihanDiterbitkanPada),
            ),
          )
          .returning({ id: grup.id });
        if (u.length !== 1) throw galatGrup("GRUP_TUTUP");
        // Jadwal berubah → total/ongkir yang disetujui tidak lagi pasti sama (K-22/CK-11).
        await cabutSiapSemua(tx, g.id, m.sekarang, {
          penyebab: "PINDAH_SLOT",
          olehAkunId: m.akunId,
        });
        const { status } = await perbaruiSyarat(tx, g, m.satuan, m.konfig, m.sekarang);
        // 7. Audit lebih dulu: id-nya masuk kunci WA, sehingga A→B→A→B tetap memberi tahu tiap pemindahan.
        const [jejak] = await tx
          .insert(logAudit)
          .values({
            jenis: "GRUP_PINDAH_SLOT_HOST",
            aktor: "PENGGUNA",
            refJenis: "grup",
            refId: g.id,
            data: { akunId: m.akunId, slotAsalId: asal.id, slotTujuanId: tujuan.id },
          })
          .returning({ id: logAudit.id });
        if (!jejak) throw new Error("audit pindah slot gagal ditulis");
        // WA ke anggota lain (template baru WA-16b menunggu persetujuan Meta).
        for (const x of hidup) {
          if (x.akunId === m.akunId) continue;
          await tx
            .insert(outbox)
            .values({
              grupId: g.id,
              jenis: "WA",
              kunciIdempotensi: `wa:grup_slot_diubah_host:grup:${g.id}:${x.akunId}:${String(jejak.id)}`,
              payload: {
                template: "grup_slot_diubah_host",
                versi: 1,
                peristiwa: "GRUP_SLOT_DIUBAH_HOST",
                kritis: true,
                akunId: x.akunId,
                ref: { jenis: "grup", id: g.id },
                parameter: { grupId: g.id, slotTujuanId: tujuan.id },
              },
              kirimSetelah: m.sekarang,
              kedaluwarsaPesan: tujuan.cutOffPada,
            })
            .onConflictDoNothing({ target: outbox.kunciIdempotensi });
        }
        return wajibAnggota(
          await bacaKeadaan(tx, { ...g, status, slotKirimId: tujuan.id }, m.akunId),
        );
      }),

    async daftarKodeGrupSaya(m) {
      const baris = await db
        .select({ kode: grup.kodeLink })
        .from(pesertaGrup)
        .innerJoin(grup, eq(grup.id, pesertaGrup.grupId))
        .innerJoin(slotKirim, eq(slotKirim.id, grup.slotKirimId))
        .where(
          and(
            eq(pesertaGrup.akunId, m.akunId),
            pesertaHidup,
            // Hanya tahap pengumpulan (K-22): grup pasca cut-off/bertagihan tidak boleh memakan batas.
            inArray(grup.status, [...STATUS_PENGUMPULAN]),
            isNull(grup.tagihanDiterbitkanPada),
          ),
        )
        .orderBy(asc(slotKirim.cutOffPada), asc(grup.id))
        .limit(m.batas);
      return baris.map((b) => b.kode);
    },

    async daftarSlotZona(m) {
      const [z] = await db
        .select({ id: zona.id })
        .from(zona)
        .where(and(eq(zona.kodeKonfig, m.zonaKode), eq(zona.aktif, true)));
      if (!z) return null;
      const baris = await db
        .select(kolomSlot)
        .from(slotKirim)
        .where(
          and(
            eq(slotKirim.zonaId, z.id),
            eq(slotKirim.status, "DIBUKA"),
            gt(slotKirim.cutOffPada, m.cutOffSetelah),
          ),
        )
        .orderBy(asc(slotKirim.cutOffPada), asc(slotKirim.tanggal), asc(slotKirim.mulai))
        .limit(m.batas);
      return baris.map(keSlot);
    },

    // Satu snapshot konsisten (grup, slot, peserta, barang) tanpa kunci.
    baca: (m) =>
      db.transaction(
        async (tx) => {
          const [g] = await tx.select(kolomGrup).from(grup).where(eq(grup.kodeLink, m.kode));
          if (!g) return null;
          return bacaKeadaan(tx, g, m.akunId);
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),
  };
}
