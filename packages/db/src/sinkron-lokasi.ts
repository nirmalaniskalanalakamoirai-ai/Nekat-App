// T-015b · Sinkron config/lokasi.json → tabel gudang, zona, drop_point.
//
// Satu sumber kebenaran: config/lokasi.json (M7). DB hanya menyimpan cerminan tanpa koordinat
// (kode_konfig, nama, relasi, aktif) agar slot kirim, grup, invoice, alamat bisa ber-FK ke zona/drop point.
//
// Aturan:
// - Idempoten: config yang sama dijalankan berulang → 0 perubahan, 0 baris log.
// - Entri di config → dibuat/diperbarui dan `aktif = true`. Drop point pusat zona = drop point pertama.
// - Entri di DB yang tidak ada lagi di config (dan masih aktif) → DILEPAS: dihapus bila belum dipakai
//   baris lain (FK RESTRICT ke grup, invoice, slot, alamat, stok, ...), selain itu hanya dinonaktifkan.
//   Baris yang sudah nonaktif dibiarkan (riwayat).
// - Drop point tidak boleh pindah zona (riwayat grup/invoice ikut berubah makna): pakai kode baru.
// - Pagar operasional (default sementara Z-03, menunggu Randy + Ops): zona/drop point/gudang yang
//   masih dipakai slot kirim DIBUKA atau grup belum final tidak boleh dilepas, dan zona seperti itu
//   tidak boleh pindah gudang — kecuali `paksa`. Lihat `rencanakanSinkronLokasi`.
// - Pagar skema: semua FK ke gudang/zona/drop_point harus ON DELETE RESTRICT (bukan CASCADE /
//   SET NULL / NO ACTION deferrable) agar "hapus bila belum dipakai" tidak ikut menghapus riwayat.
// - Semua dalam satu transaksi + advisory lock; tiap perubahan dicatat di log_audit (aktor SISTEM).
//
// T-078a (ADR-0002 §5 butir 1, spec §5.1 butir 2–5, 8):
// - Kunci tanpa deadlock (B1): advisory `7015002` → SEMUA `zona` FOR NO KEY UPDATE (urut id) → `drop_point`
//   FOR NO KEY UPDATE (urut id) → `gudang` FOR NO KEY UPDATE (urut id) → baca ulang pemakaian → tulis. Tidak pernah
//   FOR UPDATE pada baris yang sudah ada (FOR KEY SHARE dari pemeriksaan FK penulis grup/pesanan/paket tetap jalan).
//   DELETE hanya untuk baris yang TIDAK dirujuk siapa pun (cek tanpa kunci, putaran 1: pemeriksaan FK RESTRICT
//   pada DELETE mengunci baris perujuk FOR KEY SHARE → bisa siklus dengan pemegang `grup` FOR UPDATE), di savepoint
//   dengan `lock_timeout` teknis; waktu habis / FK 23503 (balapan) → nonaktifkan.
//   Tidak pernah mengunci slot, grup, reservasi, peserta, invoice, atau saldo.
// - Pemakaian Z-03 diperluas: pesanan individu berjalan dan paket belum akhir (per zona, drop point, gudang).
// - Pagar K7 (F2-30): > 1 gudang aktif saat `MULTI_GUDANG_AKTIF` ≠ true → konflik keras (tidak bisa --paksa).
// - Z-02 (MG-I4): drop point mengikuti gudang zonanya, TERMASUK drop point nonaktif zona itu (constraint trigger
//   0037 memeriksanya saat commit).
// - Peringatan tumpang tindih zona (F2-08), tanpa koordinat.
// - Stempel `konfigurasi['lokasi.versi_sinkron']` naik di transaksi yang sama bila ada perubahan (K3/O2).
import { createHash } from "node:crypto";
import { periksaTumpangTindihZona } from "@nekat/domain";
import type { KonfigLokasi } from "@nekat/shared";
import { and, eq, sql, type SQL } from "drizzle-orm";
import type { Db } from "./koneksi.js";
import {
  grupBelumFinal,
  paketBelumAkhir,
  pesananIndividuBerjalan,
  STATUS_GRUP_FINAL,
} from "./repo/pekerjaan-lokasi.js";
import { dropPoint, gudang, logAudit, STATUS_PESERTA_NONAKTIF, zona } from "./skema/index.js";

export { STATUS_GRUP_FINAL };

export type JenisEntitasLokasi = "gudang" | "zona" | "drop_point";
export type NilaiLokasi = Record<string, string | boolean | null>;

export type LangkahSinkronLokasi =
  | {
      readonly aksi: "TAMBAH";
      readonly jenis: JenisEntitasLokasi;
      readonly kode: string;
      readonly sesudah: NilaiLokasi;
    }
  | {
      readonly aksi: "UBAH";
      readonly jenis: JenisEntitasLokasi;
      readonly kode: string;
      /** Hanya kolom yang berubah. */
      readonly sebelum: NilaiLokasi;
      readonly sesudah: NilaiLokasi;
    }
  | { readonly aksi: "LEPAS"; readonly jenis: JenisEntitasLokasi; readonly kode: string };

export type PerubahanLokasi = LangkahSinkronLokasi & {
  /** Hanya untuk LEPAS, setelah diterapkan. */
  readonly hasil?: "DIHAPUS" | "DINONAKTIFKAN";
};

export interface RencanaSinkronLokasi {
  readonly langkah: readonly LangkahSinkronLokasi[];
  /** Tidak kosong = sinkron ditolak, tidak ada yang ditulis (tidak bisa dipaksa). */
  readonly konflik: readonly string[];
  /** Masih dipakai slot DIBUKA / grup belum final / pesanan / paket (Z-03). Menolak sinkron kecuali `paksa`. */
  readonly konflikPemakaian: readonly string[];
  /** T-078a (F2-08): zona tumpang tindih. Tidak menolak sinkron. */
  readonly peringatan: readonly string[];
}

export interface HasilSinkronLokasi {
  readonly kering: boolean;
  readonly perubahan: readonly PerubahanLokasi[];
  /** Hanya terisi pada mode kering (mode terapkan melempar GalatSinkronLokasi). */
  readonly konflik: readonly string[];
  /** Mode kering: konflik pemakaian; mode terapkan dengan `paksa`: yang dipaksa lewat. */
  readonly konflikPemakaian: readonly string[];
  /** T-078a: peringatan tumpang tindih zona (tanpa koordinat). */
  readonly peringatan: readonly string[];
  /** T-078a: hitungan pemakaian per jenis (global, tanpa PII) yang terlihat di bawah kunci. */
  readonly hitunganPemakaian: HitunganPemakaian;
  /** T-078a: gudang aktif sesudah rencana diterapkan (per kode), untuk keluaran kering per gudang. */
  readonly ringkasGudang: readonly RingkasGudangSinkron[];
  /**
   * T-078a putaran 1: grup tahap pengumpulan (belum terbit tagihan) di gudang yang dilepas/dinonaktifkan rencana ini.
   * Terbit manual & J-04 akan ditolak GUDANG_NONAKTIF (MG-02) → J-04 membatalkannya (TERBIT_OTOMATIS_GAGAL, tanpa
   * uang bergerak). Ditampilkan CLI pada --kering/--paksa.
   */
  readonly grupBelumTerbitDiGudangDilepas: number;
}

export interface RingkasGudangSinkron {
  readonly kode: string;
  readonly zona: readonly string[];
  readonly langkah: number;
}

export interface HitunganPemakaian {
  readonly slotDibuka: number;
  readonly grupBelumFinal: number;
  readonly pesananIndividuBerjalan: number;
  readonly paketBerjalan: number;
}

const HITUNGAN_NOL: HitunganPemakaian = {
  slotDibuka: 0,
  grupBelumFinal: 0,
  pesananIndividuBerjalan: 0,
  paketBerjalan: 0,
};

// ---- Status DB (dirujuk lewat kode, bukan id, agar rencana mudah dibaca & diuji) ----

export interface BarisGudangDb {
  readonly id: string;
  readonly kode: string;
  readonly nama: string;
  readonly jenis: string;
  readonly aktif: boolean;
}
export interface BarisZonaDb {
  readonly id: string;
  readonly kode: string;
  readonly namaKelurahan: string;
  readonly gudang: string;
  readonly dropPointPusat: string | null;
  readonly aktif: boolean;
}
export interface BarisDropPointDb {
  readonly id: string;
  readonly kode: string;
  readonly zona: string;
  readonly gudang: string;
  readonly nama: string;
  readonly alamatPublik: string | null;
  readonly jamAmbil: string | null;
  readonly aktif: boolean;
}
/** Kode entri yang sedang dipakai operasi berjalan (Z-03). */
export interface PemakaianAktifLokasi {
  /** Zona dengan slot_kirim berstatus DIBUKA. */
  readonly zonaSlotDibuka: readonly string[];
  /** Zona dengan grup belum final. */
  readonly zonaGrupBelumFinal: readonly string[];
  /** Drop point yang dipilih peserta hidup di grup belum final. */
  readonly dropPointPesertaHidup: readonly string[];
  /** Gudang penerima grup belum final. */
  readonly gudangGrupBelumFinal: readonly string[];
  // T-078a (spec §5.1 butir 4): pesanan individu berjalan & paket belum akhir. Opsional: tidak diisi = tidak ada.
  readonly zonaPesananIndividu?: readonly string[];
  readonly dropPointPesananIndividu?: readonly string[];
  readonly gudangPesananIndividu?: readonly string[];
  readonly zonaPaketBerjalan?: readonly string[];
  readonly dropPointPaketBerjalan?: readonly string[];
  /** Per gudang PEMENUHAN paket (grup/pesanan), bukan gudang drop point. */
  readonly gudangPaketBerjalan?: readonly string[];
  readonly hitungan?: HitunganPemakaian;
}
export interface StatusLokasiDb {
  readonly gudang: readonly BarisGudangDb[];
  readonly zona: readonly BarisZonaDb[];
  readonly dropPoint: readonly BarisDropPointDb[];
  /** Tidak diisi = tidak ada pemakaian aktif. */
  readonly pemakaian?: PemakaianAktifLokasi;
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Eksekutor = Db | Tx;

// ---- Target dari config ----

interface Target {
  gudang: Map<string, { nama: string; jenis: string; aktif: boolean }>;
  zona: Map<
    string,
    { namaKelurahan: string; gudang: string; dropPointPusat: string; aktif: boolean }
  >;
  dropPoint: Map<
    string,
    {
      zona: string;
      gudang: string;
      nama: string;
      alamatPublik: string | null;
      jamAmbil: string | null;
      aktif: boolean;
    }
  >;
}

function targetDariKonfig(k: KonfigLokasi): Target {
  const t: Target = { gudang: new Map(), zona: new Map(), dropPoint: new Map() };
  for (const g of k.gudang) t.gudang.set(g.kode, { nama: g.nama, jenis: g.jenis, aktif: true });
  for (const z of k.zona) {
    // Skema menjamin dropPoint ≥ 1.
    const pusat = z.dropPoint[0]?.kode ?? "";
    t.zona.set(z.kode, {
      namaKelurahan: z.namaKelurahan,
      gudang: z.gudang,
      dropPointPusat: pusat,
      aktif: true,
    });
    for (const d of z.dropPoint) {
      t.dropPoint.set(d.kode, {
        zona: z.kode,
        // Drop point melayani dari gudang zonanya (F-20).
        gudang: z.gudang,
        nama: d.nama,
        alamatPublik: d.alamatPublik ?? null,
        jamAmbil: d.jamAmbil ?? null,
        aktif: true,
      });
    }
  }
  return t;
}

/** Target config + drop point nonaktif yang wajib mengikuti gudang zonanya (Z-02). */
function targetLengkap(konfig: KonfigLokasi, status: StatusLokasiDb): Target {
  const t = targetDariKonfig(konfig);
  // Z-02: drop point NONAKTIF yang tidak ada di config tetap mengikuti gudang zonanya bila zona itu ada di config
  // (tetap nonaktif); selain itu constraint trigger `drop_point_ikut_gudang_zona` menolak commit. Drop point
  // aktif di luar config dilepas seperti biasa (penonaktifannya juga menyalin gudang zona, lihat fase 5).
  for (const d of status.dropPoint) {
    if (d.aktif || t.dropPoint.has(d.kode)) continue;
    const z = t.zona.get(d.zona);
    if (z && z.gudang !== d.gudang) {
      t.dropPoint.set(d.kode, {
        zona: d.zona,
        gudang: z.gudang,
        nama: d.nama,
        alamatPublik: d.alamatPublik,
        jamAmbil: d.jamAmbil,
        aktif: false,
      });
    }
  }
  return t;
}

function beda(
  sebelum: NilaiLokasi,
  sesudah: NilaiLokasi,
): { sebelum: NilaiLokasi; sesudah: NilaiLokasi } | null {
  const a: NilaiLokasi = {};
  const b: NilaiLokasi = {};
  for (const [kunci, nilai] of Object.entries(sesudah)) {
    if (sebelum[kunci] !== nilai) {
      a[kunci] = sebelum[kunci] ?? null;
      b[kunci] = nilai;
    }
  }
  return Object.keys(b).length > 0 ? { sebelum: a, sesudah: b } : null;
}

function rencanakanJenis<B extends { kode: string; aktif: boolean }>(
  jenis: JenisEntitasLokasi,
  barisDb: readonly B[],
  target: Map<string, NilaiLokasi>,
  keNilai: (b: B) => NilaiLokasi,
): { simpan: LangkahSinkronLokasi[]; lepas: LangkahSinkronLokasi[] } {
  const perKode = new Map(barisDb.map((b) => [b.kode, b]));
  const simpan: LangkahSinkronLokasi[] = [];
  for (const [kode, nilai] of target) {
    const ada = perKode.get(kode);
    if (!ada) {
      simpan.push({ aksi: "TAMBAH", jenis, kode, sesudah: nilai });
      continue;
    }
    const d = beda(keNilai(ada), nilai);
    if (d) simpan.push({ aksi: "UBAH", jenis, kode, ...d });
  }
  const lepas: LangkahSinkronLokasi[] = barisDb
    .filter((b) => b.aktif && !target.has(b.kode))
    .sort((x, y) => x.kode.localeCompare(y.kode))
    .map((b) => ({ aksi: "LEPAS", jenis, kode: b.kode }));
  return { simpan, lepas };
}

/** Nama env pagar aktivasi multi-gudang (K7, F2-30). */
export const ENV_MULTI_GUDANG = "MULTI_GUDANG_AKTIF";

/** `MULTI_GUDANG_AKTIF`: hanya literal "true" yang menyalakan (bawaan false, gagal tertutup). */
export function bacaMultiGudangAktif(nilai: string | undefined): boolean {
  return nilai === "true";
}

export interface OpsiRencanaLokasi {
  /** K7 (F2-30): false (bawaan) → config dengan > 1 gudang aktif = konflik keras. */
  readonly multiGudangAktif?: boolean;
}

/**
 * Fungsi murni: bandingkan config dengan isi DB. Urutan langkah = urutan penerapan
 * (gudang → zona → drop point, lalu pelepasan drop point → zona → gudang).
 */
export function rencanakanSinkronLokasi(
  konfig: KonfigLokasi,
  status: StatusLokasiDb,
  opsi: OpsiRencanaLokasi = {},
): RencanaSinkronLokasi {
  const t = targetLengkap(konfig, status);
  const konflik: string[] = [];
  // K7: setiap gudang di config menjadi aktif; gudang di luar config dilepas (nonaktif/dihapus).
  if (opsi.multiGudangAktif !== true && t.gudang.size > 1) {
    konflik.push(
      `config memuat ${String(t.gudang.size)} gudang aktif, padahal ${ENV_MULTI_GUDANG} bukan true ` +
        `(F2-30: multi-gudang di balik pagar mati bawaan; tidak bisa --paksa)`,
    );
  }
  for (const d of status.dropPoint) {
    const tujuan = t.dropPoint.get(d.kode);
    if (tujuan && tujuan.zona !== d.zona) {
      konflik.push(
        `drop point ${d.kode} terdaftar di zona ${d.zona}, config menaruhnya di zona ${tujuan.zona}; ` +
          `pindah zona tidak diizinkan (riwayat grup/invoice) — pakai kode drop point baru`,
      );
    }
  }
  const p = status.pemakaian;
  const konflikPemakaian: string[] = [];
  const gabung = (alasan: (string | null)[]) => alasan.filter((x) => x !== null).join(" & ");
  const alasanZona = (kode: string) =>
    gabung([
      p?.zonaSlotDibuka.includes(kode) ? "slot kirim DIBUKA" : null,
      p?.zonaGrupBelumFinal.includes(kode) ? "grup belum final" : null,
      p?.zonaPesananIndividu?.includes(kode) ? "pesanan individu berjalan" : null,
      p?.zonaPaketBerjalan?.includes(kode) ? "paket belum selesai" : null,
    ]);
  const alasanDropPoint = (kode: string) =>
    gabung([
      p?.dropPointPesertaHidup.includes(kode) ? "dipilih peserta grup belum final" : null,
      p?.dropPointPesananIndividu?.includes(kode) ? "dipilih pesanan individu berjalan" : null,
      p?.dropPointPaketBerjalan?.includes(kode) ? "tujuan paket belum selesai" : null,
    ]);
  const alasanGudang = (kode: string) =>
    gabung([
      p?.gudangGrupBelumFinal.includes(kode) ? "menerima grup belum final" : null,
      p?.gudangPesananIndividu?.includes(kode) ? "memenuhi pesanan individu berjalan" : null,
      p?.gudangPaketBerjalan?.includes(kode) ? "memenuhi paket belum selesai" : null,
    ]);
  for (const zDb of status.zona) {
    const tujuan = t.zona.get(zDb.kode);
    const alasan = alasanZona(zDb.kode);
    if (tujuan && tujuan.gudang !== zDb.gudang && alasan) {
      konflikPemakaian.push(
        `zona ${zDb.kode} pindah gudang ${zDb.gudang} → ${tujuan.gudang} saat masih ada ${alasan}`,
      );
    }
  }
  const g = rencanakanJenis("gudang", status.gudang, t.gudang, (b) => ({
    nama: b.nama,
    jenis: b.jenis,
    aktif: b.aktif,
  }));
  const z = rencanakanJenis("zona", status.zona, t.zona, (b) => ({
    namaKelurahan: b.namaKelurahan,
    gudang: b.gudang,
    dropPointPusat: b.dropPointPusat,
    aktif: b.aktif,
  }));
  const d = rencanakanJenis("drop_point", status.dropPoint, t.dropPoint, (b) => ({
    zona: b.zona,
    gudang: b.gudang,
    nama: b.nama,
    alamatPublik: b.alamatPublik,
    jamAmbil: b.jamAmbil,
    aktif: b.aktif,
  }));
  for (const l of d.lepas) {
    const alasan = alasanDropPoint(l.kode);
    if (alasan) konflikPemakaian.push(`drop point ${l.kode} dilepas saat masih ${alasan}`);
  }
  for (const l of z.lepas) {
    const alasan = alasanZona(l.kode);
    if (alasan) konflikPemakaian.push(`zona ${l.kode} dilepas saat masih ada ${alasan}`);
  }
  for (const l of g.lepas) {
    const alasan = alasanGudang(l.kode);
    if (alasan) konflikPemakaian.push(`gudang ${l.kode} dilepas saat masih ${alasan}`);
  }
  const peringatan = periksaTumpangTindihZona(
    konfig.zona.map((x) => ({
      kode: x.kode,
      namaKelurahan: x.namaKelurahan,
      gudang: x.gudang,
      dropPoint: x.dropPoint,
    })),
  );
  return {
    langkah: [...g.simpan, ...z.simpan, ...d.simpan, ...d.lepas, ...z.lepas, ...g.lepas],
    konflik,
    konflikPemakaian,
    peringatan,
  };
}

/** Keluaran kering per gudang (spec §5.2.2): zona per gudang sesudah sinkron + jumlah langkah yang menyentuhnya. */
export function ringkasPerGudang(
  konfig: KonfigLokasi,
  rencana: RencanaSinkronLokasi,
): RingkasGudangSinkron[] {
  const zonaGudang = new Map(konfig.zona.map((z) => [z.kode, z.gudang]));
  const dpGudang = new Map(
    konfig.zona.flatMap((z) => z.dropPoint.map((d) => [d.kode, z.gudang] as const)),
  );
  return konfig.gudang.map((g) => ({
    kode: g.kode,
    zona: konfig.zona.filter((z) => z.gudang === g.kode).map((z) => z.kode),
    langkah: rencana.langkah.filter(
      (l) =>
        (l.jenis === "gudang" && l.kode === g.kode) ||
        (l.jenis === "zona" && zonaGudang.get(l.kode) === g.kode) ||
        (l.jenis === "drop_point" && dpGudang.get(l.kode) === g.kode),
    ).length,
  }));
}

// ---- Baca DB ----

export async function bacaStatusLokasiDb(db: Eksekutor): Promise<StatusLokasiDb> {
  const g = await db
    .select({
      id: gudang.id,
      kode: gudang.kodeKonfig,
      nama: gudang.nama,
      jenis: gudang.jenis,
      aktif: gudang.aktif,
    })
    .from(gudang);
  const z = await db
    .select({
      id: zona.id,
      kode: zona.kodeKonfig,
      namaKelurahan: zona.namaKelurahan,
      gudangId: zona.gudangId,
      dropPointPusatId: zona.dropPointPusatId,
      aktif: zona.aktif,
    })
    .from(zona);
  const d = await db
    .select({
      id: dropPoint.id,
      kode: dropPoint.kodeKonfig,
      zonaId: dropPoint.zonaId,
      gudangId: dropPoint.gudangId,
      nama: dropPoint.nama,
      alamatPublik: dropPoint.alamatPublik,
      jamAmbil: dropPoint.jamAmbil,
      aktif: dropPoint.aktif,
    })
    .from(dropPoint);
  const nonaktif = sql.raw(STATUS_PESERTA_NONAKTIF.map((x) => `'${x}'`).join(", "));
  const daftarKode = async (kueri: SQL) =>
    ((await db.execute(kueri)).rows as { kode: string }[]).map((r) => r.kode).sort();
  const hitung = async (kueri: SQL) =>
    Number(((await db.execute(kueri)).rows as { n: string | number }[])[0]?.n ?? 0);
  // Pesanan individu berjalan & paket belum akhir (T-078a). Gudang paket = gudang PEMENUHAN (grup/pesanan).
  const piBerjalan = sql`FROM pesanan_individu pi JOIN invoice i ON i.id = pi.invoice_id
      WHERE ${pesananIndividuBerjalan("pi", "i")}`;
  const paketBerjalan = sql`FROM paket pk
      LEFT JOIN grup gp ON gp.id = pk.grup_id
      LEFT JOIN pesanan_individu pp ON pp.invoice_id = pk.invoice_id
      WHERE ${paketBelumAkhir("pk")}`;
  const pemakaian: PemakaianAktifLokasi = {
    zonaSlotDibuka: await daftarKode(sql`
      SELECT DISTINCT z.kode_konfig AS kode FROM slot_kirim s JOIN zona z ON z.id = s.zona_id
      WHERE s.status = 'DIBUKA'`),
    zonaGrupBelumFinal: await daftarKode(sql`
      SELECT DISTINCT z.kode_konfig AS kode FROM grup g JOIN zona z ON z.id = g.zona_id
      WHERE ${grupBelumFinal("g")}`),
    dropPointPesertaHidup: await daftarKode(sql`
      SELECT DISTINCT d.kode_konfig AS kode FROM peserta_grup p
      JOIN grup g ON g.id = p.grup_id JOIN drop_point d ON d.id = p.drop_point_id
      WHERE ${grupBelumFinal("g")} AND p.status NOT IN (${nonaktif})`),
    gudangGrupBelumFinal: await daftarKode(sql`
      SELECT DISTINCT gd.kode_konfig AS kode FROM grup g JOIN gudang gd ON gd.id = g.gudang_id
      WHERE ${grupBelumFinal("g")}`),
    zonaPesananIndividu: await daftarKode(sql`
      SELECT DISTINCT z.kode_konfig AS kode FROM zona z
      WHERE EXISTS (SELECT 1 ${piBerjalan} AND pi.zona_id = z.id)`),
    dropPointPesananIndividu: await daftarKode(sql`
      SELECT DISTINCT d.kode_konfig AS kode FROM drop_point d
      WHERE EXISTS (SELECT 1 ${piBerjalan} AND pi.drop_point_id = d.id)`),
    gudangPesananIndividu: await daftarKode(sql`
      SELECT DISTINCT gd.kode_konfig AS kode FROM gudang gd
      WHERE EXISTS (SELECT 1 ${piBerjalan} AND pi.gudang_id = gd.id)`),
    zonaPaketBerjalan: await daftarKode(sql`
      SELECT DISTINCT z.kode_konfig AS kode FROM zona z
      WHERE EXISTS (SELECT 1 ${paketBerjalan} AND COALESCE(gp.zona_id, pp.zona_id) = z.id)`),
    dropPointPaketBerjalan: await daftarKode(sql`
      SELECT DISTINCT d.kode_konfig AS kode FROM drop_point d
      WHERE EXISTS (SELECT 1 ${paketBerjalan} AND pk.drop_point_id = d.id)`),
    gudangPaketBerjalan: await daftarKode(sql`
      SELECT DISTINCT gd.kode_konfig AS kode FROM gudang gd
      WHERE EXISTS (SELECT 1 ${paketBerjalan} AND COALESCE(gp.gudang_id, pp.gudang_id) = gd.id)`),
    hitungan: {
      slotDibuka: await hitung(sql`SELECT count(*) AS n FROM slot_kirim WHERE status = 'DIBUKA'`),
      grupBelumFinal: await hitung(
        sql`SELECT count(*) AS n FROM grup g WHERE ${grupBelumFinal("g")}`,
      ),
      pesananIndividuBerjalan: await hitung(sql`SELECT count(*) AS n ${piBerjalan}`),
      paketBerjalan: await hitung(sql`SELECT count(*) AS n ${paketBerjalan}`),
    },
  };
  const kodeGudang = new Map(g.map((x) => [x.id, x.kode]));
  const kodeZona = new Map(z.map((x) => [x.id, x.kode]));
  const kodeDp = new Map(d.map((x) => [x.id, x.kode]));
  return {
    pemakaian,
    gudang: g,
    zona: z.map((x) => ({
      id: x.id,
      kode: x.kode,
      namaKelurahan: x.namaKelurahan,
      gudang: kodeGudang.get(x.gudangId) ?? "",
      dropPointPusat: x.dropPointPusatId === null ? null : (kodeDp.get(x.dropPointPusatId) ?? null),
      aktif: x.aktif,
    })),
    dropPoint: d.map((x) => ({
      id: x.id,
      kode: x.kode,
      zona: kodeZona.get(x.zonaId) ?? "",
      gudang: kodeGudang.get(x.gudangId) ?? "",
      nama: x.nama,
      alamatPublik: x.alamatPublik,
      jamAmbil: x.jamAmbil,
      aktif: x.aktif,
    })),
  };
}

/**
 * FK ke gudang/zona/drop_point yang TIDAK aman untuk "hapus bila belum dipakai": aksi hapus selain
 * RESTRICT (CASCADE, SET NULL, SET DEFAULT, NO ACTION) — NO ACTION deferrable bisa lolos savepoint.
 * FK melingkar zona → drop_point memakai RESTRICT (dicek seketika walau DEFERRABLE).
 */
export async function periksaFkLokasi(db: Eksekutor): Promise<string[]> {
  const r = await db.execute(sql`
    SELECT conrelid::regclass::text AS tabel, conname::text AS nama, confdeltype::text AS aksi
    FROM pg_constraint
    WHERE contype = 'f'
      AND confrelid IN ('gudang'::regclass, 'zona'::regclass, 'drop_point'::regclass)
      AND (confdeltype <> 'r' OR (condeferrable AND confdeltype = 'a'))
    ORDER BY 1, 2`);
  return (r.rows as { tabel: string; nama: string; aksi: string }[]).map(
    (x) => `FK ${x.tabel}.${x.nama} (on delete '${x.aksi}') harus ON DELETE RESTRICT`,
  );
}

// ---- Terapkan ----

export class GalatSinkronLokasi extends Error {
  constructor(pesan: string) {
    super(pesan);
    this.name = "GalatSinkronLokasi";
  }
}

export interface OpsiSinkronLokasi {
  /** true = hanya hitung rencana, tidak menulis apa pun (pratinjau / cek selisih). */
  readonly kering?: boolean;
  /** Config bertanda `uji: true` (koordinat fiktif) ditolak kecuali ini true (mis. staging, tes). */
  readonly izinkanUji?: boolean;
  /** Sidik isi file config (sha256 hex) untuk jejak di log_audit. */
  readonly sidikKonfig?: string;
  /** Lewati konflik pemakaian (Z-03): slot DIBUKA / grup belum final. Dicatat di log_audit. */
  readonly paksa?: boolean;
  /** K7 (F2-30): nilai env `MULTI_GUDANG_AKTIF` (lihat `bacaMultiGudangAktif`). Bawaan false. */
  readonly multiGudangAktif?: boolean;
  /** Nilai teknis `lock_timeout` DELETE di savepoint (ms). Bawaan 2.000. */
  readonly lockTimeoutHapusMs?: number;
}

/** Kunci advisory transaksi: cegah dua sinkron berjalan bersamaan. */
const KUNCI_SINKRON = 7_015_002;
export const JENIS_LOG_SINKRON = "SINKRON_LOKASI";
/** K3/O2: stempel versi sinkron lokasi (dibaca proses API untuk membuang cache pemetaan zona → gudang). */
export const KUNCI_VERSI_SINKRON_LOKASI = "lokasi.versi_sinkron";
/** Nilai teknis: batas tunggu DELETE baris lokasi yang masih dikunci FK (KEY SHARE) penulis lain. */
const LOCK_TIMEOUT_HAPUS_MS = 2_000;

export function sidikIsiKonfig(isi: string): string {
  return createHash("sha256").update(isi).digest("hex");
}

function kodePg(e: unknown): string | undefined {
  let x: unknown = e;
  while (x instanceof Error) {
    const k = (x as { code?: unknown }).code;
    if (typeof k === "string") return k;
    x = x.cause;
  }
  return undefined;
}

/**
 * Hapus di savepoint dengan `lock_timeout` teknis (DELETE = FOR UPDATE, bentrok dengan FOR KEY SHARE penulis FK).
 * Masih dirujuk (FK 23503) atau kunci tidak didapat dalam batas (55P03) → false, savepoint dibatalkan (termasuk
 * `SET LOCAL`-nya), pemanggil menonaktifkan baris. Sukses → `lock_timeout` dikembalikan ke nilai sebelumnya.
 */
async function cobaHapus(
  tx: Tx,
  lockTimeoutMs: number,
  hapus: (sp: Tx) => Promise<unknown>,
): Promise<boolean> {
  try {
    await tx.transaction(async (sp) => {
      const r = await sp.execute<{ lt: string }>(sql`SELECT current_setting('lock_timeout') AS lt`);
      const sebelum = r.rows[0]?.lt ?? "0";
      await sp.execute(
        sql`SELECT set_config('lock_timeout', ${`${String(lockTimeoutMs)}ms`}, true)`,
      );
      await hapus(sp);
      await sp.execute(sql`SELECT set_config('lock_timeout', ${sebelum}, true)`);
    });
    return true;
  } catch (e) {
    const k = kodePg(e);
    if (k === "23503" || k === "55P03") return false;
    throw e;
  }
}

type TabelLokasi = "gudang" | "zona" | "drop_point";

/**
 * Perujuk FK (tabel, kolom) ke `id` tabel lokasi, dari katalog PostgreSQL (termasuk tabel yang ditambah kemudian).
 * Nama sudah di-quote oleh PostgreSQL (`regclass`, `quote_ident`), bukan masukan pengguna.
 */
async function perujukLokasi(
  tx: Tx,
  tabel: TabelLokasi,
): Promise<{ tabel: string; kolom: string }[]> {
  const r = await tx.execute<{ tabel: string; kolom: string }>(sql`
    SELECT c.conrelid::regclass::text AS tabel, quote_ident(a.attname) AS kolom
      FROM pg_constraint c
      JOIN LATERAL unnest(c.conkey, c.confkey) AS k(fk, pk) ON true
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.fk
      JOIN pg_attribute pa ON pa.attrelid = c.confrelid AND pa.attnum = k.pk
     WHERE c.contype = 'f' AND c.confrelid = ${tabel}::regclass AND pa.attname = 'id'
     ORDER BY 1, 2`);
  return r.rows;
}

/**
 * Perbaikan putaran 1 (reviewer T-078a, 40P01): DELETE hanya dicoba bila baris TIDAK dirujuk siapa pun (cek tanpa
 * kunci). Pemeriksaan FK RESTRICT pada DELETE mengambil FOR KEY SHARE pada baris perujuk (mis. `grup`); transaksi
 * gabung/ubah keranjang/pindah slot memegang `grup` FOR UPDATE sambil menunggu `gudang` FOR SHARE yang dipegang
 * sinkron (FOR NO KEY UPDATE) → siklus. Tanpa baris perujuk, pemeriksaan FK tidak mengunci apa pun. `abaikanZonaNonaktif`:
 * penunjuk `zona.drop_point_pusat_id` dari zona NONAKTIF dikosongkan di savepoint hapus, jadi tidak dihitung.
 */
async function masihDirujuk(
  tx: Tx,
  perujuk: readonly { tabel: string; kolom: string }[],
  id: string,
  abaikanZonaNonaktif = false,
): Promise<boolean> {
  for (const p of perujuk) {
    const tambahan =
      abaikanZonaNonaktif && p.tabel === "zona" && p.kolom === "drop_point_pusat_id"
        ? sql` AND aktif`
        : sql``;
    const r = await tx.execute<{ ada: boolean }>(
      sql`SELECT EXISTS (SELECT 1 FROM ${sql.raw(p.tabel)} WHERE ${sql.raw(p.kolom)} = ${id}${tambahan}) AS ada`,
    );
    if (r.rows[0]?.ada === true) return true;
  }
  return false;
}

/** Grup DIBUKA/AKTIF tanpa tagihan di gudang yang dilepas (kode). */
async function hitungGrupBelumTerbit(q: Eksekutor, rencana: RencanaSinkronLokasi): Promise<number> {
  const kode = rencana.langkah
    .filter((l) => l.jenis === "gudang" && l.aksi === "LEPAS")
    .map((l) => l.kode);
  if (kode.length === 0) return 0;
  const r = await q.execute<{ n: string }>(sql`
    SELECT count(*) AS n FROM grup g JOIN gudang gd ON gd.id = g.gudang_id
     WHERE gd.kode_konfig IN (${sql.join(
       kode.map((k) => sql`${k}`),
       sql`, `,
     )}) AND g.status IN ('DIBUKA', 'AKTIF') AND g.tagihan_diterbitkan_pada IS NULL`);
  return Number(r.rows[0]?.n ?? 0);
}

/** K3/O2: naikkan stempel versi di transaksi sinkron (baris dibuat bila belum ada). */
async function naikkanVersiSinkron(tx: Tx): Promise<void> {
  await tx.execute(sql`
    INSERT INTO konfigurasi (kunci, nilai) VALUES (${KUNCI_VERSI_SINKRON_LOKASI}, '{"versi": 2}'::jsonb)
    ON CONFLICT (kunci) DO UPDATE
      SET nilai = jsonb_build_object('versi',
            COALESCE((konfigurasi.nilai->>'versi')::bigint, 1) + 1),
          diubah_pada = now()`);
}

/**
 * ADR-0002 §5 butir 1: semua baris lokasi yang ada dikunci FOR NO KEY UPDATE, urutan zona → drop point → gudang
 * (sama dengan pembaca: zona FOR SHARE → gudang FOR SHARE). Tidak pernah FOR UPDATE.
 */
async function kunciLokasi(tx: Tx): Promise<void> {
  await tx.execute(sql`SELECT id FROM zona ORDER BY id FOR NO KEY UPDATE`);
  await tx.execute(sql`SELECT id FROM drop_point ORDER BY id FOR NO KEY UPDATE`);
  await tx.execute(sql`SELECT id FROM gudang ORDER BY id FOR NO KEY UPDATE`);
}

const adaLepas = (r: RencanaSinkronLokasi) => r.langkah.some((l) => l.aksi === "LEPAS");

function wajib<T>(m: Map<string, T>, kode: string, apa: string): T {
  const v = m.get(kode);
  if (v === undefined) throw new GalatSinkronLokasi(`${apa} ${kode} tidak ditemukan saat sinkron`);
  return v;
}

/**
 * Selaraskan DB dengan config. Konflik → GalatSinkronLokasi, tidak ada yang ditulis.
 * Mode kering: hanya membaca.
 */
export async function sinkronLokasi(
  db: Db,
  konfig: KonfigLokasi,
  opsi: OpsiSinkronLokasi = {},
): Promise<HasilSinkronLokasi> {
  if (konfig.uji === true && opsi.izinkanUji !== true) {
    throw new GalatSinkronLokasi(
      'config bertanda "uji": true (koordinat fiktif); tidak disinkronkan ke DB tanpa izin eksplisit (--izinkan-uji)',
    );
  }
  const rencanaOpsi: OpsiRencanaLokasi = { multiGudangAktif: opsi.multiGudangAktif === true };
  if (opsi.kering === true) {
    // Transaksi read-only: pratinjau dijamin tidak menulis apa pun.
    // (Tanpa kunci baris: FOR NO KEY UPDATE tidak boleh di transaksi read-only; hasil = perkiraan.)
    return db.transaction(
      async (tx) => {
        const status = await bacaStatusLokasiDb(tx);
        const rencana = rencanakanSinkronLokasi(konfig, status, rencanaOpsi);
        const fk = adaLepas(rencana) ? await periksaFkLokasi(tx) : [];
        return {
          kering: true,
          perubahan: rencana.langkah,
          konflik: [...fk, ...rencana.konflik],
          konflikPemakaian: rencana.konflikPemakaian,
          peringatan: rencana.peringatan,
          hitunganPemakaian: status.pemakaian?.hitungan ?? HITUNGAN_NOL,
          ringkasGudang: ringkasPerGudang(konfig, rencana),
          grupBelumTerbitDiGudangDilepas: await hitungGrupBelumTerbit(tx, rencana),
        };
      },
      { accessMode: "read only" },
    );
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${KUNCI_SINKRON})`);
    // B1: kunci dulu, pemakaian dibaca SESUDAH kunci (pembaca yang sudah commit pasti terlihat; yang belum
    // memegang FOR SHARE ditunggu; yang datang belakangan menunggu sinkron dan membaca gudang baru).
    await kunciLokasi(tx);
    const status = await bacaStatusLokasiDb(tx);
    const rencana = rencanakanSinkronLokasi(konfig, status, rencanaOpsi);
    if (rencana.konflik.length > 0) throw new GalatSinkronLokasi(rencana.konflik.join("; "));
    if (rencana.konflikPemakaian.length > 0 && opsi.paksa !== true) {
      throw new GalatSinkronLokasi(
        `${rencana.konflikPemakaian.join("; ")} — tutup slot/selesaikan grup & pesanan dulu, atau --paksa`,
      );
    }
    const hitunganPemakaian = status.pemakaian?.hitungan ?? HITUNGAN_NOL;
    const grupBelumTerbitDiGudangDilepas = await hitungGrupBelumTerbit(tx, rencana);
    const lockMs = Math.trunc(opsi.lockTimeoutHapusMs ?? LOCK_TIMEOUT_HAPUS_MS);
    // Pagar skema sebelum fase pelepasan (dan sebelum ada yang ditulis).
    if (adaLepas(rencana)) {
      const fk = await periksaFkLokasi(tx);
      if (fk.length > 0) throw new GalatSinkronLokasi(fk.join("; "));
    }

    const t = targetLengkap(konfig, status);
    const idGudang = new Map(status.gudang.map((x) => [x.kode, x.id]));
    const idZona = new Map(status.zona.map((x) => [x.kode, x.id]));
    const idDp = new Map(status.dropPoint.map((x) => [x.kode, x.id]));
    const kini = sql`now()`;
    const hasil = new Map<LangkahSinkronLokasi, PerubahanLokasi>();
    const langkahJenis = (jenis: JenisEntitasLokasi, aksi: LangkahSinkronLokasi["aksi"]) =>
      rencana.langkah.filter((l) => l.jenis === jenis && l.aksi === aksi);
    const simpan = (jenis: JenisEntitasLokasi) =>
      rencana.langkah.filter((l) => l.jenis === jenis && l.aksi !== "LEPAS");

    // 1. Gudang.
    for (const l of simpan("gudang")) {
      const v = wajib(t.gudang, l.kode, "gudang");
      if (l.aksi === "TAMBAH") {
        const [baris] = await tx
          .insert(gudang)
          .values({ kodeKonfig: l.kode, nama: v.nama, jenis: v.jenis, aktif: true })
          .returning({ id: gudang.id });
        if (baris) idGudang.set(l.kode, baris.id);
      } else {
        await tx
          .update(gudang)
          .set({ nama: v.nama, jenis: v.jenis, aktif: true, diubahPada: kini })
          .where(eq(gudang.id, wajib(idGudang, l.kode, "gudang")));
      }
    }

    // 2. Zona (baru: nonaktif & tanpa drop point pusat dulu; CHECK zona_aktif_butuh_drop_point).
    for (const l of simpan("zona")) {
      const v = wajib(t.zona, l.kode, "zona");
      const gudangId = wajib(idGudang, v.gudang, "gudang");
      if (l.aksi === "TAMBAH") {
        const [baris] = await tx
          .insert(zona)
          .values({ kodeKonfig: l.kode, namaKelurahan: v.namaKelurahan, gudangId, aktif: false })
          .returning({ id: zona.id });
        if (baris) idZona.set(l.kode, baris.id);
      } else {
        await tx
          .update(zona)
          .set({ namaKelurahan: v.namaKelurahan, gudangId, diubahPada: kini })
          .where(eq(zona.id, wajib(idZona, l.kode, "zona")));
      }
    }

    // 3. Drop point.
    for (const l of simpan("drop_point")) {
      const v = wajib(t.dropPoint, l.kode, "drop point");
      const nilai = {
        zonaId: wajib(idZona, v.zona, "zona"),
        gudangId: wajib(idGudang, v.gudang, "gudang"),
        nama: v.nama,
        alamatPublik: v.alamatPublik,
        jamAmbil: v.jamAmbil,
        aktif: v.aktif,
      };
      if (l.aksi === "TAMBAH") {
        const [baris] = await tx
          .insert(dropPoint)
          .values({ kodeKonfig: l.kode, ...nilai })
          .returning({ id: dropPoint.id });
        if (baris) idDp.set(l.kode, baris.id);
      } else {
        await tx
          .update(dropPoint)
          .set({ ...nilai, diubahPada: kini })
          .where(eq(dropPoint.id, wajib(idDp, l.kode, "drop point")));
      }
    }

    // 4. Zona: drop point pusat + aktif.
    for (const l of simpan("zona")) {
      if (l.aksi === "UBAH" && !("dropPointPusat" in l.sesudah) && !("aktif" in l.sesudah))
        continue;
      const v = wajib(t.zona, l.kode, "zona");
      await tx
        .update(zona)
        .set({
          dropPointPusatId: wajib(idDp, v.dropPointPusat, "drop point"),
          aktif: true,
          diubahPada: kini,
        })
        .where(eq(zona.id, wajib(idZona, l.kode, "zona")));
    }

    // 5. Pelepasan. Zona dinonaktifkan dulu agar penunjuk drop point pusatnya boleh dikosongkan.
    for (const l of langkahJenis("zona", "LEPAS")) {
      await tx
        .update(zona)
        .set({ aktif: false, diubahPada: kini })
        .where(eq(zona.id, wajib(idZona, l.kode, "zona")));
    }
    // Entri yang masih dipakai (konflik pemakaian yang dipaksa) tidak pernah dicoba dihapus: langsung nonaktif.
    const pem = status.pemakaian;
    const dipakai = {
      drop_point: new Set([
        ...(pem?.dropPointPesertaHidup ?? []),
        ...(pem?.dropPointPesananIndividu ?? []),
        ...(pem?.dropPointPaketBerjalan ?? []),
      ]),
      zona: new Set([
        ...(pem?.zonaSlotDibuka ?? []),
        ...(pem?.zonaGrupBelumFinal ?? []),
        ...(pem?.zonaPesananIndividu ?? []),
        ...(pem?.zonaPaketBerjalan ?? []),
      ]),
      gudang: new Set([
        ...(pem?.gudangGrupBelumFinal ?? []),
        ...(pem?.gudangPesananIndividu ?? []),
        ...(pem?.gudangPaketBerjalan ?? []),
      ]),
    };
    const perujuk = new Map<TabelLokasi, { tabel: string; kolom: string }[]>();
    const bolehCobaHapus = async (jenis: TabelLokasi, kode: string, id: string) => {
      if (dipakai[jenis].has(kode)) return false;
      let daftar = perujuk.get(jenis);
      if (!daftar) {
        daftar = await perujukLokasi(tx, jenis);
        perujuk.set(jenis, daftar);
      }
      return !(await masihDirujuk(tx, daftar, id, jenis === "drop_point"));
    };
    for (const l of langkahJenis("drop_point", "LEPAS")) {
      const id = wajib(idDp, l.kode, "drop point");
      const terhapus =
        (await bolehCobaHapus("drop_point", l.kode, id)) &&
        (await cobaHapus(tx, lockMs, async (sp) => {
          // FK zona.drop_point_pusat_id → drop_point ON DELETE RESTRICT: dicek seketika (walau FK-nya
          // DEFERRABLE), jadi penunjuk dari zona nonaktif dikosongkan dulu (zona aktif sudah dipindah ke
          // drop point pusat baru di langkah 4). Bila hapus gagal karena perujuk lain, savepoint ikut
          // membatalkan pengosongan ini.
          await sp
            .update(zona)
            .set({ dropPointPusatId: null, diubahPada: kini })
            .where(and(eq(zona.dropPointPusatId, id), eq(zona.aktif, false)));
          await sp.delete(dropPoint).where(eq(dropPoint.id, id));
        }));
      if (!terhapus) {
        // Z-02: drop point nonaktif tetap mengikuti gudang zonanya (zona bisa saja baru dipindah gudang).
        await tx
          .update(dropPoint)
          .set({
            aktif: false,
            gudangId: sql`(SELECT z.gudang_id FROM zona z WHERE z.id = ${dropPoint.zonaId})`,
            diubahPada: kini,
          })
          .where(eq(dropPoint.id, id));
      }
      hasil.set(l, { ...l, hasil: terhapus ? "DIHAPUS" : "DINONAKTIFKAN" });
    }
    for (const l of langkahJenis("zona", "LEPAS")) {
      const id = wajib(idZona, l.kode, "zona");
      const terhapus =
        (await bolehCobaHapus("zona", l.kode, id)) &&
        (await cobaHapus(tx, lockMs, (sp) => sp.delete(zona).where(eq(zona.id, id))));
      hasil.set(l, { ...l, hasil: terhapus ? "DIHAPUS" : "DINONAKTIFKAN" });
    }
    for (const l of langkahJenis("gudang", "LEPAS")) {
      const id = wajib(idGudang, l.kode, "gudang");
      await tx.update(gudang).set({ aktif: false, diubahPada: kini }).where(eq(gudang.id, id));
      const terhapus =
        (await bolehCobaHapus("gudang", l.kode, id)) &&
        (await cobaHapus(tx, lockMs, (sp) => sp.delete(gudang).where(eq(gudang.id, id))));
      hasil.set(l, { ...l, hasil: terhapus ? "DIHAPUS" : "DINONAKTIFKAN" });
    }

    const perubahan: PerubahanLokasi[] = rencana.langkah.map((l) => hasil.get(l) ?? l);

    // 6. Log perubahan (append-only, tanpa PII: hanya kode & nama tempat usaha).
    if (perubahan.length > 0) {
      await tx.insert(logAudit).values(
        perubahan.map((p) => ({
          jenis: JENIS_LOG_SINKRON,
          aktor: "SISTEM",
          refJenis: p.jenis,
          refId: p.kode,
          data: {
            aksi: p.aksi,
            ...(p.aksi === "UBAH" ? { sebelum: p.sebelum, sesudah: p.sesudah } : {}),
            ...(p.aksi === "TAMBAH" ? { sesudah: p.sesudah } : {}),
            ...(p.hasil ? { hasil: p.hasil } : {}),
            ...(opsi.sidikKonfig ? { sidikKonfig: opsi.sidikKonfig } : {}),
            ...(rencana.konflikPemakaian.length > 0
              ? { dipaksa: rencana.konflikPemakaian, hitunganPemakaian }
              : {}),
          },
        })),
      );
      await naikkanVersiSinkron(tx);
    }
    return {
      kering: false,
      perubahan,
      konflik: [],
      konflikPemakaian: rencana.konflikPemakaian,
      peringatan: rencana.peringatan,
      hitunganPemakaian,
      ringkasGudang: ringkasPerGudang(konfig, rencana),
      grupBelumTerbitDiGudangDilepas,
    };
  });
}

/** Satu baris teks per perubahan (untuk CLI & log). */
export function teksPerubahanLokasi(p: PerubahanLokasi): string {
  const nilai = (v: NilaiLokasi) =>
    Object.entries(v)
      .map(([k, x]) => `${k}=${JSON.stringify(x)}`)
      .join(", ");
  switch (p.aksi) {
    case "TAMBAH":
      return `+ ${p.jenis} ${p.kode} (${nilai(p.sesudah)})`;
    case "UBAH":
      return `~ ${p.jenis} ${p.kode}: ${Object.keys(p.sesudah)
        .map((k) => `${k} ${JSON.stringify(p.sebelum[k])} → ${JSON.stringify(p.sesudah[k])}`)
        .join(", ")}`;
    case "LEPAS":
      return `- ${p.jenis} ${p.kode}${p.hasil ? ` → ${p.hasil}` : " (hapus bila belum dipakai, selain itu nonaktifkan)"}`;
  }
}
