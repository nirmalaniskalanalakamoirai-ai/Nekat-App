// Repositori engine grup inti (T-022a, port `RepoGrup`). Spesifikasi: docs/flow/group-order.md §3–§5, §8.
//
// Urutan kunci (pembayaran.md §3.5 butir 5) di SEMUA mutasi:
//   grup FOR UPDATE → slot_kirim FOR SHARE → [stok SKU: tidak dipakai T-022a] → advisory xact lock
//   (akun × slot, U-03) → peserta_grup (FOR UPDATE / insert) → akun FOR SHARE.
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
  cekBolehUbahKeranjang,
  cekGrupMasihMengumpulkan,
  cekSlotBolehGabung,
  cekUbahBaris,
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
  type RepoGrup,
  type SatuanPerId,
  type SlotTersimpan,
  type StatusSyaratGrup,
  type TujuanKirim,
  type TujuanMasukan,
} from "@nekat/domain";
import { and, asc, count, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import type { Db } from "../koneksi.js";
// Keputusan §3 + F-23: SATU aturan persetujuan S&K/Kebijakan Privasi untuk gerbang grup dan layar
// persetujuan (T-017, docs/spec/T-017-persetujuan-sk.md §2, §6).
import { sudahSetujuSk } from "./persetujuan-legal.js";
import {
  akun,
  alamat,
  dropPoint,
  grup,
  itemKeranjang,
  keranjang,
  konfigurasi,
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

async function punyaGrupDiSlot(tx: Tx, akunId: string, slotId: string): Promise<boolean> {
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

/**
 * Zona dari tujuan milik akun sesi (§8.1): alamat harus milik akun & tidak dihapus; drop point harus
 * aktif. Tujuan tidak sah → TUJUAN_TIDAK_VALID; di luar zona aktif → zonaId null (LUAR_ZONA).
 *
 * T-024b (LG-01): bentuk kode drop point dipetakan ke id HANYA di dalam `zonaRujukan` (zona grup saat
 * gabung / zona slot saat buat). Kode tak dikenal, nonaktif, atau milik zona lain → TUJUAN_TIDAK_VALID,
 * galat yang sama dengan id tidak sah. Zona rujukan nonaktif → LUAR_ZONA SEBELUM kode dicari, jadi
 * hasilnya sama untuk semua kode. Pemanggil WAJIB menjalankan semua cek yang tidak bergantung tujuan
 * (slot, status akun, S&K, keanggotaan) lebih dulu (`praCekTanpaTujuan`), supaya galat lain tidak
 * membedakan kode zona grup dari kode zona lain (oracle lewat urutan galat). Bentuk id lama tetap
 * seperti T-022a (drop point zona lain → ZONA_BERBEDA; id tidak publik).
 */
async function zonaTujuan(
  tx: Tx,
  akunId: string,
  t: TujuanMasukan,
  zonaRujukan: string,
): Promise<{ zonaId: string | null; tujuan: TujuanKirim }> {
  let zonaId: string | null;
  let tujuan: TujuanKirim;
  if (t.jenis === "ALAMAT") {
    const [a] = await tx
      .select({ zonaId: alamat.zonaId })
      .from(alamat)
      .where(and(eq(alamat.id, t.alamatId), eq(alamat.akunId, akunId), isNull(alamat.dihapusPada)));
    if (!a) throw galatGrup("TUJUAN_TIDAK_VALID");
    zonaId = a.zonaId;
    tujuan = t;
  } else if (t.jenis === "DROP_POINT") {
    const [d] = await tx
      .select({ zonaId: dropPoint.zonaId })
      .from(dropPoint)
      .where(and(eq(dropPoint.id, t.dropPointId), eq(dropPoint.aktif, true)));
    if (!d) throw galatGrup("TUJUAN_TIDAK_VALID");
    zonaId = d.zonaId;
    tujuan = t;
  } else {
    const [zr] = await tx.select({ aktif: zona.aktif }).from(zona).where(eq(zona.id, zonaRujukan));
    // Zona rujukan nonaktif: hasil sama untuk kode apa pun (tidak mencari kode).
    if (!zr?.aktif) throw galatGrup("LUAR_ZONA");
    const [d] = await tx
      .select({ id: dropPoint.id, zonaId: dropPoint.zonaId })
      .from(dropPoint)
      .where(
        and(
          eq(dropPoint.kodeKonfig, t.dropPointKode),
          eq(dropPoint.zonaId, zonaRujukan),
          eq(dropPoint.aktif, true),
        ),
      );
    if (!d) throw galatGrup("TUJUAN_TIDAK_VALID");
    zonaId = d.zonaId;
    tujuan = { jenis: "DROP_POINT", dropPointId: d.id };
  }
  if (zonaId === null) return { zonaId: null, tujuan };
  const [z] = await tx.select({ aktif: zona.aktif }).from(zona).where(eq(zona.id, zonaId));
  return { zonaId: z?.aktif ? zonaId : null, tujuan };
}

/**
 * Cek yang tidak bergantung tujuan, TANPA kunci, dijalankan sebelum `zonaTujuan` (T-024b, anti oracle
 * urutan galat): status akun + S&K, keanggotaan grup (gabung), dan grup lain di slot yang sama.
 * Cek berkunci yang sama tetap dijalankan ulang di tempat semula (urutan kunci T-022a); pra-cek ini
 * hanya mendahulukan galatnya. Selisih balapan (status berubah di antara keduanya) hanya mengubah
 * galat mana yang keluar, bukan hasil akhirnya.
 */
async function praCekTanpaTujuan(
  tx: Tx,
  m: { akunId: string; slotId: string; grupId?: string; sekarang: Date },
): Promise<void> {
  const [a] = await tx.select({ status: akun.status }).from(akun).where(eq(akun.id, m.akunId));
  const status = a?.status ?? "DIHAPUS";
  cekAkunBolehIkut({
    status,
    sudahSetujuSk: status === "AKTIF" && (await sudahSetujuSk(tx, m.akunId, m.sekarang)),
  });
  if (m.grupId !== undefined) {
    const [p] = await tx
      .select({ id: pesertaGrup.id })
      .from(pesertaGrup)
      .where(and(eq(pesertaGrup.grupId, m.grupId), eq(pesertaGrup.akunId, m.akunId), pesertaHidup))
      .limit(1);
    if (p) throw galatGrup("SUDAH_ANGGOTA");
  }
  if (await punyaGrupDiSlot(tx, m.akunId, m.slotId)) throw galatGrup("SUDAH_PUNYA_GRUP_DI_SLOT");
}

function kolomTujuan(t: TujuanKirim) {
  return t.jenis === "ALAMAT"
    ? { caraKirim: "ANTAR_RUMAH", alamatId: t.alamatId, dropPointId: null }
    : { caraKirim: "DROP_POINT", alamatId: null, dropPointId: t.dropPointId };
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
    tujuan: TujuanKirim;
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
    ...kolomTujuan(m.tujuan),
  });
}

async function bacaKonfigurasi(db: Pembaca): Promise<KonfigurasiGrup> {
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

export function buatRepoGrup(db: Db, opsi: OpsiRepoGrup = {}): RepoGrup {
  const acak = opsi.acak ?? ((n: number) => randomBytes(n));

  return {
    konfigurasi: () => bacaKonfigurasi(db),

    async cariGrup(kode) {
      const [g] = await db
        .select({ id: grup.id, gudangId: grup.gudangId })
        .from(grup)
        .where(eq(grup.kodeLink, kode));
      return g ?? null;
    },

    buatGrup: (m) =>
      db.transaction(async (tx) => {
        // Belum ada baris grup: kunci pertama = slot_kirim (FOR SHARE), lalu akun × slot.
        const s = await bacaSlot(tx, m.slotKirimId, "share");
        if (!s) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
        // Semua cek yang tidak bergantung tujuan lebih dulu (T-024b, anti oracle urutan galat).
        cekSlotBolehGabung(s, m.sekarang, m.konfig);
        await praCekTanpaTujuan(tx, { akunId: m.akunId, slotId: s.id, sekarang: m.sekarang });
        const tj = await zonaTujuan(tx, m.akunId, m.tujuan, s.zonaId);
        cekZona(tj.zonaId, s.zonaId);
        await kunciAkunSlot(tx, m.akunId, s.id);
        if (await punyaGrupDiSlot(tx, m.akunId, s.id)) throw galatGrup("SUDAH_PUNYA_GRUP_DI_SLOT");
        await wajibAkunBolehIkut(tx, m.akunId, m.sekarang);

        const [z] = await tx
          .select({ gudangId: zona.gudangId })
          .from(zona)
          .where(eq(zona.id, s.zonaId));
        if (!z) throw galatGrup("SLOT_TIDAK_DITEMUKAN");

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
          tujuan: tj.tujuan,
          sekarang: m.sekarang,
        });
        return wajibAnggota(await bacaKeadaan(tx, baris, m.akunId));
      }),

    gabung: (m) =>
      db.transaction(async (tx) => {
        const g = await kunciGrup(tx, m.kode);
        cekGrupMasihMengumpulkan(g);
        const s = await bacaSlot(tx, g.slotKirimId, "share");
        if (!s) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
        cekSlotBolehGabung(s, m.sekarang, m.konfig);
        await praCekTanpaTujuan(tx, {
          akunId: m.akunId,
          slotId: s.id,
          grupId: g.id,
          sekarang: m.sekarang,
        });
        const tj = await zonaTujuan(tx, m.akunId, m.tujuan, g.zonaId);
        cekZona(tj.zonaId, g.zonaId);
        await kunciAkunSlot(tx, m.akunId, s.id);
        if (await kunciPesertaSaya(tx, g.id, m.akunId)) throw galatGrup("SUDAH_ANGGOTA");
        if (await punyaGrupDiSlot(tx, m.akunId, s.id)) throw galatGrup("SUDAH_PUNYA_GRUP_DI_SLOT");
        await insertPeserta(tx, {
          grupId: g.id,
          akunId: m.akunId,
          peran: "ANGGOTA",
          tujuan: tj.tujuan,
          sekarang: m.sekarang,
        });
        await wajibAkunBolehIkut(tx, m.akunId, m.sekarang);
        // Anggota baru belum berbarang: syarat tidak berubah, tetapi cache disegarkan (harga terkini).
        const { status } = await perbaruiSyarat(tx, g, m.satuan, m.konfig, m.sekarang);
        return wajibAnggota(await bacaKeadaan(tx, { ...g, status }, m.akunId));
      }),

    ubahItem: (m) =>
      db.transaction(async (tx) => {
        const g = await kunciGrup(tx, m.kode);
        const s = await bacaSlot(tx, g.slotKirimId, "share");
        if (!s) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
        const p = await kunciPesertaSaya(tx, g.id, m.akunId);
        // Bukan anggota → 404 (tidak membedakan grup ada/tidak, CWE-639).
        if (!p) throw galatGrup("GRUP_TIDAK_DITEMUKAN");
        cekBolehUbahKeranjang(g, s, m.sekarang);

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
      db.transaction(async (tx): Promise<HasilKeluar> => {
        const g = await kunciGrup(tx, m.kode);
        const s = await bacaSlot(tx, g.slotKirimId, "share");
        if (!s) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
        const p = await kunciPesertaSaya(tx, g.id, m.akunId);
        if (!p) throw galatGrup("GRUP_TIDAK_DITEMUKAN");
        // K-22: setelah tagihan terbit tidak bisa keluar (K-40: tidak bisa batal setelah bayar). Slot
        // ditutup / lewat cut-off → keluar ditolak (status grup diurus job cut-off T-023).
        cekBolehUbahKeranjang(g, s, m.sekarang);

        // Status akhir peserta keluar sukarela = BATAL (skema belum punya KELUAR; lihat GR-03).
        await tx
          .update(pesertaGrup)
          .set({ status: "BATAL", diubahPada: m.sekarang })
          .where(and(eq(pesertaGrup.id, p.id), eq(pesertaGrup.status, "AKTIF")));
        await tx
          .update(keranjang)
          .set({ status: "DITINGGALKAN", siapPada: null, diubahPada: m.sekarang })
          .where(eq(keranjang.id, p.keranjangId));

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
          await tx
            .update(grup)
            .set({
              status: "BATAL",
              alasanStatus: "HOST_KELUAR_TANPA_ANGGOTA",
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
