// Repositori Lingkaran Belanja (T-075a/T-075b, port `RepoLingkaran`; docs/spec/T-074-lingkaran-belanja.md v0.3).
// WF-1 simpan, WF-2 jawab tawaran / keluar, WF-4 pemilik keluar, bacaan GET (T-075a); WF-3 "Belanja Bareng lagi",
// WF-5 daftar/tolak undangan (T-075b; terima = gabung T-022a, kait di repo/grup.ts).
//
// Urutan kunci (pembayaran.md §3.5 butir 5, posisi lingkaran T-075a):
//   - `lingkaran` SELALU kunci pertama di transaksi yang menyentuhnya (WF-2, WF-4; `anonimkan_akun` sesudah
//     advisory global `anonimkan_akun`). WF-1 belum punya lingkaran: `grup` FOR UPDATE → … → insert lingkaran.
//   - Sesudah lingkaran: advisory `lingkaran-akun:{akun sesi}` (menserialkan hitungan Σ dimiliki + SETUJU per akun
//     agar `LINGKARAN_MAKS_PER_AKUN` tepat) → `akun` sesi FOR SHARE → baris `anggota_lingkaran`/`undangan_grup`.
//   - WF-3 (T-075b): `lingkaran` FOR UPDATE → [idempotensi, syarat, slot: baca tanpa kunci] → inti `buatGrupDalamTx`
//     T-022a (slot_kirim FOR SHARE → advisory akun × slot → grup/peserta → akun host FOR SHARE) → `grup_lingkaran` →
//     `akun` calon penerima FOR SHARE dalam SATU pernyataan urut id → baca ulang status & keanggotaan →
//     `undangan_grup` (daun, hanya baris milik grup baru).
//   - WF-5 tolak: hanya `undangan_grup` FOR UPDATE (baris milik sesi); grup/slot/peserta dibaca tanpa kunci.
//   - WF-4 (pewaris): TIDAK ada kunci baris `anggota_lingkaran` sebelum `akun` kandidat FOR SHARE; status & baris
//     anggota dibaca ULANG setelah kunci didapat (LB-I-36). Prosedur sama dengan `lingkaran_pindah_pemilik` (SQL,
//     dipakai trigger hapus akun).
// Batas (`LINGKARAN_MAKS_*`) dihitung di DB di bawah kunci, bukan di limiter memori (RC-5).
// Privasi: tidak ada id akun di hasil; `log_audit` tanpa id akun (LB-03); tanpa nama lingkaran di log.
import { randomBytes, randomInt } from "node:crypto";
import {
  acakUrutan,
  batasGabung,
  galatGrup,
  golongkanAnggota,
  grupUlangIdempoten,
  keadaanUndangan,
  keputusanWaUndangan,
  pilihSlotBelanjaLagi,
  ringkasUndangan,
  slotPenuh,
  STATUS_GRUP_AKHIR,
  STATUS_PENGUMPULAN,
  kandidatSlotSah,
  slotLolosWaktu,
  zonaAcuan,
  type GolonganAnggotaUndangan,
  type KandidatSlotBelanjaLagi,
  type RiwayatZona,
  type UndanganSaya,
  batasSimpanSetuju,
  cekBatasAnggota,
  cekBatasPerAkun,
  cekGerbangKebijakan,
  fiturLingkaranAktif,
  galatLingkaran,
  KUNCI_KONFIG_LINGKARAN,
  layakDitawari,
  namaLingkaranTampil,
  namaSamaran,
  sanitasiNamaLingkaran,
  STATUS_GRUP_BERHASIL,
  STATUS_PESERTA_TANPA_TAWARAN,
  sudahSetujuSemuaLegal,
  urutKandidatPewaris,
  type AlasanTidakBisaBelanjaLagi,
  type BatasLingkaran,
  type DaftarLingkaranSaya,
  type DetailLingkaran,
  type HasilBelanjaLagiRepo,
  type HasilKeluarLingkaran,
  type HasilPersetujuanLingkaran,
  type HasilSimpanLingkaran,
  type PeranLingkaran,
  type RepoLingkaran,
  type RingkasanLingkaran,
} from "@nekat/domain";
import { sql, type SQL } from "drizzle-orm";
import type { Db } from "../koneksi.js";
import { STATUS_PESERTA_NONAKTIF } from "../skema/index.js";
import { muatanSlotGram } from "./checkout.js";
import {
  bacaKonfigurasi,
  buatGrupDalamTx,
  keadaanAnggotaDalamTx,
  punyaGrupDiSlot,
  selesaikanTujuan,
} from "./grup.js";
import { statusPersetujuanAkun, sudahSetujuSk } from "./persetujuan-legal.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Pembaca = Db | Tx;

const daftarSql = (nilai: readonly string[]) =>
  sql.raw(nilai.map((n) => `'${n.replace(/'/g, "''")}'`).join(", "));

const GRUP_BERHASIL = daftarSql(STATUS_GRUP_BERHASIL);
const PESERTA_TANPA_TAWARAN = daftarSql(STATUS_PESERTA_TANPA_TAWARAN);
const PESERTA_NONAKTIF = daftarSql(STATUS_PESERTA_NONAKTIF);
const GRUP_AKHIR = daftarSql(STATUS_GRUP_AKHIR);
const GRUP_PENGUMPULAN = daftarSql(STATUS_PENGUMPULAN);

/** Batas teknis jumlah undangan yang dibaca `GET /api/undangan` (terbaru dulu; bukan angka bisnis). */
export const MAKS_UNDANGAN_DIBACA = 50;

/** Daftar uuid untuk `IN (...)` (parameter terikat, bukan teks mentah). Pemanggil menjamin tidak kosong. */
const daftarId = (ids: readonly string[]) =>
  sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  );

async function baris<T>(tx: Pembaca, q: SQL): Promise<T[]> {
  return (await tx.execute(q)).rows as T[];
}

async function nilaiKonfig(tx: Pembaca, kunci: string): Promise<unknown> {
  const [b] = await baris<{ nilai: unknown }>(
    tx,
    sql`SELECT nilai FROM konfigurasi WHERE kunci = ${kunci}`,
  );
  return b?.nilai ?? null;
}

/**
 * Predikat tawaran berlaku untuk akun `akunId` atas lingkaran alias `l` (§5.2, dihitung, tidak disimpan).
 * SAMA dengan `layakDitawari` domain (dipakai di dalam kunci); di sini untuk bacaan daftar.
 */
const tawaranBerlaku = (akunId: string) => sql`(
  l.pemilik_akun_id <> ${akunId}
  AND EXISTS (SELECT 1 FROM akun ak WHERE ak.id = ${akunId} AND ak.status = 'AKTIF')
  AND NOT EXISTS (SELECT 1 FROM anggota_lingkaran a WHERE a.lingkaran_id = l.id AND a.akun_id = ${akunId})
  AND EXISTS (
    SELECT 1 FROM grup_lingkaran gl
      JOIN grup g ON g.id = gl.grup_id
      JOIN peserta_grup p ON p.grup_id = g.id
     WHERE gl.lingkaran_id = l.id AND g.status IN (${GRUP_BERHASIL})
       AND p.akun_id = ${akunId} AND p.status NOT IN (${PESERTA_TANPA_TAWARAN})))`;

interface BarisRingkas {
  id: string;
  nama: string | null;
  nama_pemilik: string | null;
  jumlah: number;
}

const kolomRingkas = sql`l.id, l.nama, pk.nama_panggilan AS nama_pemilik,
  (SELECT count(*)::int FROM anggota_lingkaran a WHERE a.lingkaran_id = l.id AND a.status = 'SETUJU') AS jumlah`;

const keRingkas = (b: BarisRingkas, peranSaya: PeranLingkaran): RingkasanLingkaran => ({
  id: b.id,
  nama: namaLingkaranTampil(b.nama, b.nama_pemilik),
  samaranPemilik: namaSamaran(b.nama_pemilik),
  jumlahAnggota: b.jumlah,
  peranSaya,
});

async function ringkasSatu(
  tx: Pembaca,
  lingkaranId: string,
  peranSaya: PeranLingkaran,
): Promise<RingkasanLingkaran> {
  const [b] = await baris<BarisRingkas>(
    tx,
    sql`SELECT ${kolomRingkas} FROM lingkaran l JOIN akun pk ON pk.id = l.pemilik_akun_id
         WHERE l.id = ${lingkaranId}`,
  );
  if (!b) throw galatLingkaran("LINGKARAN_TIDAK_DITEMUKAN");
  return keRingkas(b, peranSaya);
}

async function jumlahSetuju(tx: Pembaca, lingkaranId: string): Promise<number> {
  const [b] = await baris<{ n: number }>(
    tx,
    sql`SELECT count(*)::int AS n FROM anggota_lingkaran WHERE lingkaran_id = ${lingkaranId} AND status = 'SETUJU'`,
  );
  return b?.n ?? 0;
}

interface BarisLingkaran {
  id: string;
  pemilik_akun_id: string;
  nama: string | null;
}

/** Peran akses (§7.2): PEMILIK / ANGGOTA (SETUJU) / DITOLAK / TAWARAN. null = tidak berhak = tidak ada. */
type Akses = "PEMILIK" | "ANGGOTA" | "DITOLAK" | "TAWARAN";

/**
 * Predikat akses IDOR (M10, CWE-639): pemilik = sesi ∨ baris anggota (SETUJU/DITOLAK) sesi ∨ tawaran berlaku.
 * `kunci` = `lingkaran` FOR UPDATE (kunci pertama). Gagal → null (pemanggil → 404 identik dengan id tak ada).
 */
async function aksesLingkaran(
  tx: Pembaca,
  akunId: string,
  lingkaranId: string,
  kunci: boolean,
  /** Dijalankan tepat setelah baris lingkaran terkunci, SEBELUM predikat akses dibaca (mis. kunci akun sesi). */
  setelahKunci?: () => Promise<void>,
): Promise<{ l: BarisLingkaran; akses: Akses } | null> {
  const [l] = await baris<BarisLingkaran>(
    tx,
    kunci
      ? sql`SELECT id, pemilik_akun_id, nama FROM lingkaran WHERE id = ${lingkaranId} FOR UPDATE`
      : sql`SELECT id, pemilik_akun_id, nama FROM lingkaran WHERE id = ${lingkaranId}`,
  );
  if (!l) return null;
  await setelahKunci?.();
  if (l.pemilik_akun_id === akunId) return { l, akses: "PEMILIK" };
  const [a] = await baris<{ status: string }>(
    tx,
    sql`SELECT status FROM anggota_lingkaran WHERE lingkaran_id = ${lingkaranId} AND akun_id = ${akunId}`,
  );
  if (a) return { l, akses: a.status === "SETUJU" ? "ANGGOTA" : "DITOLAK" };
  const [ak] = await baris<{ status: string }>(
    tx,
    sql`SELECT status FROM akun WHERE id = ${akunId}`,
  );
  const ikut = await baris<{ status_grup: string; status_peserta: string }>(
    tx,
    sql`SELECT g.status AS status_grup, p.status AS status_peserta
          FROM grup_lingkaran gl JOIN grup g ON g.id = gl.grup_id
          JOIN peserta_grup p ON p.grup_id = g.id
         WHERE gl.lingkaran_id = ${lingkaranId} AND p.akun_id = ${akunId}`,
  );
  const tawar = layakDitawari({
    akunAktif: ak?.status === "AKTIF",
    pemilik: false,
    punyaBarisAnggota: false,
    keikutsertaan: ikut.map((k) => ({
      statusGrup: k.status_grup,
      statusPeserta: k.status_peserta,
    })),
  });
  return tawar ? { l, akses: "TAWARAN" } : null;
}

/** Advisory per akun (Σ dimiliki + SETUJU tepat) lalu `akun` sesi FOR SHARE (menahan pembekuan/hapus akun). */
async function kunciAkunSesi(tx: Tx, akunId: string): Promise<string | null> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`lingkaran-akun:${akunId}`}, 0))`,
  );
  const [ak] = await baris<{ status: string }>(
    tx,
    sql`SELECT status FROM akun WHERE id = ${akunId} FOR SHARE`,
  );
  return ak?.status ?? null;
}

async function jumlahLingkaranAkun(tx: Tx, akunId: string): Promise<number> {
  const [b] = await baris<{ n: number }>(
    tx,
    sql`SELECT ((SELECT count(*) FROM lingkaran WHERE pemilik_akun_id = ${akunId})
             + (SELECT count(*) FROM anggota_lingkaran WHERE akun_id = ${akunId} AND status = 'SETUJU'))::int AS n`,
  );
  return b?.n ?? 0;
}

/**
 * Syarat bersama simpan & "Ya" (dicek SETELAH `akun` sesi FOR SHARE): AKTIF, F-23, env batas, gerbang versi
 * Kebijakan Privasi (§5.4). Mengembalikan batas & `dokumen_legal_id` D_akun.
 */
async function cekSyaratAkun(
  tx: Tx,
  akunId: string,
  statusAkun: string | null,
  batas: BatasLingkaran,
  sekarang: Date,
): Promise<{ maksAnggota: number; maksPerAkun: number; dokumenLegalId: string }> {
  if (statusAkun !== "AKTIF") throw galatLingkaran("AKUN_DIBEKUKAN");
  const status = await statusPersetujuanAkun(tx, akunId, sekarang);
  if (!sudahSetujuSemuaLegal(status)) throw galatLingkaran("BELUM_SETUJU_SK");
  const b = batasSimpanSetuju(batas);
  const versi = await nilaiKonfig(tx, KUNCI_KONFIG_LINGKARAN.kebijakanPrivasiVersiMin);
  const [dMin] =
    typeof versi === "string" && versi.trim() !== ""
      ? await baris<{ id: string; berlaku_mulai: Date }>(
          tx,
          sql`SELECT id, berlaku_mulai FROM dokumen_legal
               WHERE jenis = 'KEBIJAKAN_PRIVASI' AND versi = ${versi.trim()}`,
        )
      : [];
  const dAkun = status.find((s) => s.jenis === "KEBIJAKAN_PRIVASI")?.disetujui ?? null;
  const dokumenLegalId = cekGerbangKebijakan(
    dMin ? { id: dMin.id, berlakuMulai: new Date(dMin.berlaku_mulai) } : null,
    dAkun ? { id: dAkun.id, berlakuMulai: dAkun.berlakuMulai } : null,
  );
  return { ...b, dokumenLegalId };
}

async function audit(
  tx: Tx,
  jenis: string,
  aktor: "PENGGUNA" | "SISTEM",
  lingkaranId: string,
  data: Record<string, unknown> | null,
): Promise<void> {
  await tx.execute(
    sql`INSERT INTO log_audit (jenis, aktor, ref_jenis, ref_id, data)
        VALUES (${jenis}, ${aktor}, 'lingkaran', ${lingkaranId}, ${data === null ? null : JSON.stringify(data)}::jsonb)`,
  );
}

/** Undangan TERKIRIM akun ini dari lingkaran ini → DIBATALKAN (keluar / "Tidak" dari SETUJU, H-B01). */
async function batalkanUndangan(tx: Tx, lingkaranId: string, akunId: string, sekarang: Date) {
  await tx.execute(
    sql`UPDATE undangan_grup SET status = 'DIBATALKAN', diputus_pada = ${sekarang}
         WHERE lingkaran_id = ${lingkaranId} AND akun_id = ${akunId} AND status = 'TERKIRIM'`,
  );
}

/**
 * WF-4 (§6.4): pewaris = anggota SETUJU akun AKTIF, `disetujui_pada` naik lalu `akun_id`. Pemanggil memegang
 * lingkaran FOR UPDATE. Kandidat dibaca TANPA kunci; akun kandidat FOR SHARE (boleh menunggu hapus akun kandidat),
 * lalu status & baris anggota dibaca ULANG. Mengembalikan true bila pindah, false bila lingkaran dihapus.
 */
async function pindahkanAtauHapus(
  tx: Tx,
  lingkaranId: string,
  penghalang: OpsiRepoLingkaran["penghalang"],
): Promise<boolean> {
  const kandidat = await baris<{ akun_id: string; disetujui_pada: Date; status: string }>(
    tx,
    sql`SELECT a.akun_id, a.disetujui_pada, ak.status FROM anggota_lingkaran a JOIN akun ak ON ak.id = a.akun_id
         WHERE a.lingkaran_id = ${lingkaranId} AND a.status = 'SETUJU'
         ORDER BY a.disetujui_pada, a.akun_id`,
  );
  const urut = urutKandidatPewaris(
    kandidat.map((k) => ({
      akunId: k.akun_id,
      disetujuiPada: new Date(k.disetujui_pada),
      akunAktif: k.status === "AKTIF",
    })),
  );
  for (const k of urut) {
    await tx.execute(sql`SELECT status FROM akun WHERE id = ${k.akunId} FOR SHARE`);
    await penghalang?.pewarisTerkunci?.(k.akunId);
    const [ulang] = await baris<{ sah: boolean }>(
      tx,
      sql`SELECT (ak.status = 'AKTIF') AND EXISTS (
                   SELECT 1 FROM anggota_lingkaran a
                    WHERE a.lingkaran_id = ${lingkaranId} AND a.akun_id = ${k.akunId} AND a.status = 'SETUJU') AS sah
            FROM akun ak WHERE ak.id = ${k.akunId}`,
    );
    if (ulang?.sah !== true) continue;
    await tx.execute(
      sql`UPDATE lingkaran SET pemilik_akun_id = ${k.akunId} WHERE id = ${lingkaranId}`,
    );
    await tx.execute(
      sql`DELETE FROM anggota_lingkaran WHERE lingkaran_id = ${lingkaranId} AND akun_id = ${k.akunId}`,
    );
    await audit(tx, "LINGKARAN_PEMILIK_PINDAH", "PENGGUNA", lingkaranId, {
      sebab: "PEMILIK_KELUAR",
    });
    return true;
  }
  await tx.execute(sql`DELETE FROM lingkaran WHERE id = ${lingkaranId}`);
  await audit(tx, "LINGKARAN_DIHAPUS", "PENGGUNA", lingkaranId, { sebab: "PEMILIK_KELUAR" });
  return false;
}

/** SQLSTATE pelanggaran unik (balapan dua tab saat simpan). */
function pelanggaranUnik(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 4 && typeof e === "object" && e !== null; i++) {
    if ((e as { code?: unknown }).code === "23505") return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

export interface OpsiRepoLingkaran {
  /**
   * HANYA UNTUK TES balapan (LB-I-36/37): dipanggil di dalam transaksi WF-4 tepat setelah akun kandidat pewaris
   * dikunci FOR SHARE dan sebelum dibaca ulang. Production tidak mengisinya.
   */
  readonly penghalang?: {
    readonly pewarisTerkunci?: (akunIdKandidat: string) => Promise<void>;
    /** T-075b LB-I-22: WF-3 sesudah slot dipilih (langkah 7), sebelum `buatGrup` (langkah 8). */
    readonly slotDipilih?: (slotKirimId: string) => Promise<void>;
    /** T-075b LB-I-54: WF-3 sesudah calon penerima dibaca, sebelum akun mereka dikunci FOR SHARE (langkah 10). */
    readonly calonTerbaca?: (akunIdCalon: readonly string[]) => Promise<void>;
    /** T-075b LB-I-54 urutan 2: WF-3 sesudah akun calon dikunci FOR SHARE, sebelum dibaca ulang. */
    readonly calonTerkunci?: (akunIdCalon: readonly string[]) => Promise<void>;
  };
  /** Sumber byte acak kode grup (bawaan CSPRNG; sama dengan `OpsiRepoGrup.acak`). */
  readonly acak?: (n: number) => Uint8Array;
}

export function buatRepoLingkaran(db: Db, opsi: OpsiRepoLingkaran = {}): RepoLingkaran {
  const acak = opsi.acak ?? ((n: number) => randomBytes(n));
  async function simpanSekali(m: Parameters<RepoLingkaran["simpan"]>[0]) {
    return db.transaction(async (tx): Promise<HasilSimpanLingkaran> => {
      // 2. grup FOR UPDATE via kode; pemanggil host hidup.
      const [g] = await baris<{ id: string; status: string; zona_id: string }>(
        tx,
        sql`SELECT id, status, zona_id FROM grup WHERE kode_link = ${m.kodeGrup} FOR UPDATE`,
      );
      if (!g) throw galatLingkaran("GRUP_TIDAK_DITEMUKAN");
      const peserta = await baris<{ peran: string }>(
        tx,
        sql`SELECT peran FROM peserta_grup
             WHERE grup_id = ${g.id} AND akun_id = ${m.akunId} AND status NOT IN (${PESERTA_NONAKTIF})`,
      );
      if (peserta.length === 0) throw galatLingkaran("GRUP_TIDAK_DITEMUKAN");
      if (!peserta.some((p) => p.peran === "HOST")) throw galatLingkaran("BUKAN_HOST");
      // 3. Grup berhasil.
      if (!(STATUS_GRUP_BERHASIL as readonly string[]).includes(g.status)) {
        throw galatLingkaran("GRUP_BELUM_BERHASIL");
      }
      // 4. Sudah tertaut / sudah disimpan.
      const [tertaut] = await baris<{ lingkaran_id: string | null; pemilik: string | null }>(
        tx,
        sql`SELECT gl.lingkaran_id, l.pemilik_akun_id AS pemilik
              FROM grup_lingkaran gl LEFT JOIN lingkaran l ON l.id = gl.lingkaran_id
             WHERE gl.grup_id = ${g.id}`,
      );
      if (tertaut) {
        if (tertaut.lingkaran_id !== null && tertaut.pemilik === m.akunId) {
          return {
            hasil: "SUDAH_ADA",
            lingkaran: await ringkasSatu(tx, tertaut.lingkaran_id, "PEMILIK"),
          };
        }
        throw galatLingkaran("GRUP_SUDAH_TERTAUT");
      }
      // 5. Akun AKTIF, F-23, env, gerbang §5.4, batas per akun (di bawah advisory per akun).
      const statusAkun = await kunciAkunSesi(tx, m.akunId);
      const syarat = await cekSyaratAkun(tx, m.akunId, statusAkun, m.batas, m.sekarang);
      cekBatasPerAkun(await jumlahLingkaranAkun(tx, m.akunId), syarat.maksPerAkun);
      // 6. Nama (opsional).
      const nama = sanitasiNamaLingkaran(m.nama);
      // 7. Insert.
      const [l] = await baris<{ id: string }>(
        tx,
        sql`INSERT INTO lingkaran (pemilik_akun_id, nama, zona_id, dibuat_dari_grup_id)
            VALUES (${m.akunId}, ${nama}, ${g.zona_id}, ${g.id}) RETURNING id`,
      );
      const id = l?.id ?? "";
      await tx.execute(
        sql`INSERT INTO grup_lingkaran (grup_id, lingkaran_id, asal) VALUES (${g.id}, ${id}, 'SIMPAN')`,
      );
      await audit(tx, "LINGKARAN_DIBUAT", "PENGGUNA", id, null);
      return { hasil: "DIBUAT", lingkaran: await ringkasSatu(tx, id, "PEMILIK") };
    });
  }

  return {
    async fiturAktif() {
      return fiturLingkaranAktif(await nilaiKonfig(db, KUNCI_KONFIG_LINGKARAN.fitur));
    },

    async daftar(akunId): Promise<DaftarLingkaranSaya> {
      const dimiliki = await baris<BarisRingkas>(
        db,
        sql`SELECT ${kolomRingkas} FROM lingkaran l JOIN akun pk ON pk.id = l.pemilik_akun_id
             WHERE l.pemilik_akun_id = ${akunId} ORDER BY l.id`,
      );
      const anggota = await baris<BarisRingkas & { status: string }>(
        db,
        sql`SELECT ${kolomRingkas}, a.status FROM anggota_lingkaran a
              JOIN lingkaran l ON l.id = a.lingkaran_id JOIN akun pk ON pk.id = l.pemilik_akun_id
             WHERE a.akun_id = ${akunId} ORDER BY l.id`,
      );
      return {
        dimiliki: dimiliki.map((b) => keRingkas(b, "PEMILIK")),
        anggota: anggota.filter((b) => b.status === "SETUJU").map((b) => keRingkas(b, "ANGGOTA")),
        ditolak: anggota.filter((b) => b.status === "DITOLAK").map((b) => keRingkas(b, "CALON")),
      };
    },

    async tawaran(akunId) {
      const daftar = await baris<BarisRingkas>(
        db,
        sql`SELECT ${kolomRingkas} FROM lingkaran l JOIN akun pk ON pk.id = l.pemilik_akun_id
             WHERE ${tawaranBerlaku(akunId)} ORDER BY l.id`,
      );
      return daftar.map((b) => keRingkas(b, "CALON"));
    },

    async detail(akunId, lingkaranId, batas): Promise<DetailLingkaran | null> {
      const a = await aksesLingkaran(db, akunId, lingkaranId, false);
      if (!a) return null;
      const r = await ringkasSatu(db, lingkaranId, a.akses === "PEMILIK" ? "PEMILIK" : "CALON");
      if (a.akses === "DITOLAK" || a.akses === "TAWARAN") {
        return {
          jenis: "CALON",
          id: r.id,
          nama: r.nama,
          samaranPemilik: r.samaranPemilik,
          jumlahAnggota: r.jumlahAnggota,
        };
      }
      const anggota = await baris<{ nama_panggilan: string | null }>(
        db,
        sql`SELECT ak.nama_panggilan FROM anggota_lingkaran a JOIN akun ak ON ak.id = a.akun_id
             WHERE a.lingkaran_id = ${lingkaranId} AND a.status = 'SETUJU'`,
      );
      let alasan: AlasanTidakBisaBelanjaLagi | null = null;
      if (a.akses !== "PEMILIK") alasan = "BUKAN_PEMILIK";
      else {
        const [ak] = await baris<{ status: string }>(
          db,
          sql`SELECT status FROM akun WHERE id = ${akunId}`,
        );
        if (ak?.status !== "AKTIF") alasan = "AKUN_DIBEKUKAN";
        else if (r.jumlahAnggota === 0) alasan = "LINGKARAN_KOSONG";
        else if (batas.maksUlangPerSlot === null) alasan = "LINGKARAN_BELUM_SIAP";
      }
      return {
        jenis: "PENUH",
        id: r.id,
        nama: r.nama,
        peranSaya: a.akses === "PEMILIK" ? "PEMILIK" : "ANGGOTA",
        samaranPemilik: r.samaranPemilik,
        anggota: acakUrutan(
          anggota.map((x) => namaSamaran(x.nama_panggilan)),
          (n) => randomInt(n),
        ),
        jumlahAnggota: r.jumlahAnggota,
        // T-075b: petunjuk tampilan saja; slot, zona, dan S&K diperiksa ulang di dalam kunci saat menekan.
        bisaBelanjaLagi: alasan === null,
        alasanTidakBisa: alasan,
      };
    },

    async simpan(m) {
      try {
        return await simpanSekali(m);
      } catch (err) {
        // Balapan dua tab (UK `dibuat_dari_grup_id` / PK `grup_lingkaran`) → ulang baca → 200 idempoten.
        if (pelanggaranUnik(err)) return simpanSekali(m);
        throw err;
      }
    },

    async ubahNama(m) {
      return db.transaction(async (tx) => {
        const a = await aksesLingkaran(tx, m.akunId, m.lingkaranId, true);
        if (!a) throw galatLingkaran("LINGKARAN_TIDAK_DITEMUKAN");
        if (a.akses !== "PEMILIK") throw galatLingkaran("BUKAN_PEMILIK");
        const [ak] = await baris<{ status: string }>(
          tx,
          sql`SELECT status FROM akun WHERE id = ${m.akunId} FOR SHARE`,
        );
        if (ak?.status !== "AKTIF") throw galatLingkaran("AKUN_DIBEKUKAN");
        const nama = sanitasiNamaLingkaran(m.nama);
        await tx.execute(sql`UPDATE lingkaran SET nama = ${nama} WHERE id = ${m.lingkaranId}`);
        await audit(tx, "LINGKARAN_NAMA_DIUBAH", "PENGGUNA", m.lingkaranId, null);
        return ringkasSatu(tx, m.lingkaranId, "PEMILIK");
      });
    },

    async persetujuan(m) {
      return db.transaction(async (tx): Promise<HasilPersetujuanLingkaran> => {
        // 2. lingkaran FOR UPDATE (kunci pertama) → advisory per akun → akun sesi FOR SHARE, LALU predikat akses
        //    dibaca (pernyataan baru). CWE-362 (putaran 1): insert/upsert `anggota_lingkaran` hanya mengambil
        //    KEY SHARE pada akun lewat FK, sedangkan `UPDATE akun` di `anonimkan_akun` = NO KEY UPDATE (kompatibel),
        //    jadi tanpa FOR SHARE baris DITOLAK/SETUJU bisa ditulis setelah trigger hapus akun menghapusnya dan
        //    bertahan untuk akun DIHAPUS. Dengan FOR SHARE: hapus akun yang sudah berjalan → kita menunggu lalu
        //    melihat DIHAPUS (404); kita lebih dulu → UPDATE akun menunggu kita commit, trigger menghapus baris kita.
        const akun: { status: string | null } = { status: null };
        const a = await aksesLingkaran(tx, m.akunId, m.lingkaranId, true, async () => {
          akun.status = await kunciAkunSesi(tx, m.akunId);
        });
        if (!a || akun.status === null || akun.status === "DIHAPUS") {
          throw galatLingkaran("LINGKARAN_TIDAK_DITEMUKAN");
        }
        if (a.akses === "PEMILIK") throw galatLingkaran("PEMILIK_TIDAK_BISA_GABUNG");
        const L = m.lingkaranId;

        if (!m.setuju) {
          // 3b "Tidak": upsert DITOLAK; dari SETUJU = keluar + jangan tawari lagi.
          if (a.akses === "DITOLAK") {
            return {
              statusSaya: "DITOLAK",
              jumlahAnggota: await jumlahSetuju(tx, L),
              hasil: "DITOLAK_SUDAH",
            };
          }
          await tx.execute(
            sql`INSERT INTO anggota_lingkaran (lingkaran_id, akun_id, status, ditolak_pada)
                VALUES (${L}, ${m.akunId}, 'DITOLAK', ${m.sekarang})
                ON CONFLICT (lingkaran_id, akun_id) DO UPDATE
                  SET status = 'DITOLAK', ditolak_pada = EXCLUDED.ditolak_pada, disetujui_pada = NULL,
                      sumber = NULL, dokumen_legal_id = NULL`,
          );
          if (a.akses === "ANGGOTA") await batalkanUndangan(tx, L, m.akunId, m.sekarang);
          await audit(tx, "LINGKARAN_TOLAK", "PENGGUNA", L, { sumber: m.sumber });
          return {
            statusSaya: "DITOLAK",
            jumlahAnggota: await jumlahSetuju(tx, L),
            hasil: a.akses === "ANGGOTA" ? "KELUAR_DITOLAK" : "DITOLAK",
          };
        }

        // 3a "Ya". Idempoten bila sudah SETUJU.
        if (a.akses === "ANGGOTA") {
          return {
            statusSaya: "SETUJU",
            jumlahAnggota: await jumlahSetuju(tx, L),
            hasil: "SETUJU_SUDAH",
          };
        }
        const syarat = await cekSyaratAkun(tx, m.akunId, akun.status, m.batas, m.sekarang);
        cekBatasAnggota(await jumlahSetuju(tx, L), syarat.maksAnggota);
        cekBatasPerAkun(await jumlahLingkaranAkun(tx, m.akunId), syarat.maksPerAkun);
        await tx.execute(
          sql`INSERT INTO anggota_lingkaran (lingkaran_id, akun_id, status, disetujui_pada, sumber, dokumen_legal_id)
              VALUES (${L}, ${m.akunId}, 'SETUJU', ${m.sekarang}, ${m.sumber}, ${syarat.dokumenLegalId})
              ON CONFLICT (lingkaran_id, akun_id) DO UPDATE
                SET status = 'SETUJU', disetujui_pada = EXCLUDED.disetujui_pada, sumber = EXCLUDED.sumber,
                    dokumen_legal_id = EXCLUDED.dokumen_legal_id, ditolak_pada = NULL`,
        );
        await audit(tx, "LINGKARAN_SETUJU", "PENGGUNA", L, { sumber: m.sumber });
        return { statusSaya: "SETUJU", jumlahAnggota: await jumlahSetuju(tx, L), hasil: "SETUJU" };
      });
    },

    async keluar(m) {
      return db.transaction(async (tx): Promise<HasilKeluarLingkaran> => {
        const a = await aksesLingkaran(tx, m.akunId, m.lingkaranId, true);
        if (!a || a.akses === "DITOLAK" || a.akses === "TAWARAN") {
          throw galatLingkaran("LINGKARAN_TIDAK_DITEMUKAN");
        }
        if (a.akses === "PEMILIK") {
          const pindah = await pindahkanAtauHapus(tx, m.lingkaranId, opsi.penghalang);
          return { keluar: true, pemilikDipindah: pindah, lingkaranDihapus: !pindah };
        }
        await tx.execute(
          sql`DELETE FROM anggota_lingkaran WHERE lingkaran_id = ${m.lingkaranId} AND akun_id = ${m.akunId}`,
        );
        await batalkanUndangan(tx, m.lingkaranId, m.akunId, m.sekarang);
        await audit(tx, "LINGKARAN_KELUAR", "PENGGUNA", m.lingkaranId, null);
        return { keluar: true, pemilikDipindah: false, lingkaranDihapus: false };
      });
    },

    belanjaLagi(m) {
      return db.transaction((tx) => belanjaLagiDalamTx(tx, m, acak, opsi.penghalang));
    },

    async daftarUndangan(m): Promise<readonly UndanganSaya[]> {
      const konfig = await bacaKonfigurasi(db);
      const daftar = await baris<BarisUndangan>(
        db,
        sql`${pilihUndangan(m.akunId)}
             WHERE u.akun_id = ${m.akunId} AND u.status IN ('TERKIRIM', 'DITERIMA')
             ORDER BY u.dibuat_pada DESC, u.id DESC LIMIT ${MAKS_UNDANGAN_DIBACA}`,
      );
      return daftar.flatMap((b): UndanganSaya[] => {
        const keadaan = keadaanUndangan(keUndanganUntukKeadaan(b), m.sekarang, konfig);
        if (keadaan === null) return [];
        const cutOff = new Date(b.cut_off_pada);
        return [
          {
            id: b.id,
            lingkaran:
              b.lingkaran_id === null
                ? null
                : {
                    nama: namaLingkaranTampil(b.nama_lingkaran, b.nama_pemilik),
                    samaranPemilik: namaSamaran(b.nama_pemilik),
                  },
            grup: {
              kode: b.kode,
              slot: {
                id: b.slot_id,
                tanggal: b.tanggal,
                mulai: b.mulai,
                selesai: b.selesai,
                cutOffPada: cutOff,
                status: b.status_slot,
              },
              jamTutup: batasGabung(cutOff, konfig),
            },
            keadaan,
          },
        ];
      });
    },

    async tolakUndangan(m) {
      const konfig = await bacaKonfigurasi(db);
      return db.transaction(async (tx) => {
        // Kunci DAUN: hanya baris undangan milik sesi (M10: id tidak pernah jadi pengaman sendirian).
        const [b] = await baris<BarisUndangan>(
          tx,
          sql`${pilihUndangan(m.akunId)}
               WHERE u.id = ${m.undanganId} AND u.akun_id = ${m.akunId} FOR UPDATE OF u`,
        );
        if (!b) throw galatLingkaran("UNDANGAN_TIDAK_DITEMUKAN");
        const keadaan = keadaanUndangan(keUndanganUntukKeadaan(b), m.sekarang, konfig);
        if (keadaan === "DITERIMA") throw galatLingkaran("UNDANGAN_SUDAH_DITERIMA");
        // DITOLAK / DIBATALKAN (null) atau kedaluwarsa → 200 tanpa perubahan (idempoten).
        if (keadaan === null || keadaan === "KEDALUWARSA") return { berubah: false };
        await tx.execute(
          sql`UPDATE undangan_grup SET status = 'DITOLAK', diputus_pada = ${m.sekarang}
               WHERE id = ${b.id} AND status = 'TERKIRIM'`,
        );
        return { berubah: true };
      });
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// T-075b: undangan (WF-5) & "Belanja Bareng lagi" (WF-3)
// ---------------------------------------------------------------------------------------------------------------

interface BarisUndangan {
  id: string;
  status: string;
  lingkaran_id: string | null;
  nama_lingkaran: string | null;
  nama_pemilik: string | null;
  kode: string;
  status_grup: string;
  tagihan_terbit: boolean;
  slot_id: string;
  tanggal: string;
  mulai: string;
  selesai: string;
  cut_off_pada: Date;
  status_slot: string;
  sudah_peserta: boolean;
  bentrok: boolean;
}

/** SELECT undangan + grup + slot + lingkaran (nama tampilan dihitung saat baca) dari sudut pandang akun sesi. */
const pilihUndangan = (akunId: string) => sql`
  SELECT u.id, u.status, u.lingkaran_id, l.nama AS nama_lingkaran, pk.nama_panggilan AS nama_pemilik,
         g.kode_link AS kode, g.status AS status_grup, (g.tagihan_diterbitkan_pada IS NOT NULL) AS tagihan_terbit,
         s.id AS slot_id, s.tanggal::text AS tanggal, s.mulai::text AS mulai, s.selesai::text AS selesai,
         s.cut_off_pada, s.status AS status_slot,
         EXISTS (SELECT 1 FROM peserta_grup p
                  WHERE p.grup_id = g.id AND p.akun_id = ${akunId} AND p.status NOT IN (${PESERTA_NONAKTIF})
                ) AS sudah_peserta,
         EXISTS (SELECT 1 FROM peserta_grup p JOIN grup g2 ON g2.id = p.grup_id
                  WHERE p.akun_id = ${akunId} AND g2.slot_kirim_id = g.slot_kirim_id AND g2.id <> g.id
                    AND p.status NOT IN (${PESERTA_NONAKTIF}) AND g2.status NOT IN (${GRUP_AKHIR})
                ) AS bentrok
    FROM undangan_grup u
    JOIN grup g ON g.id = u.grup_id
    JOIN slot_kirim s ON s.id = g.slot_kirim_id
    LEFT JOIN lingkaran l ON l.id = u.lingkaran_id
    LEFT JOIN akun pk ON pk.id = l.pemilik_akun_id`;

const keUndanganUntukKeadaan = (b: BarisUndangan) => ({
  status: b.status,
  grupStatus: b.status_grup,
  tagihanTerbit: b.tagihan_terbit,
  cutOffPada: new Date(b.cut_off_pada),
  sudahPeserta: b.sudah_peserta,
  punyaGrupLainDiSlot: b.bentrok,
});

/** Satu transaksi WF-3 (§6.3). Langkah bernomor = tabel §6.3. */
async function belanjaLagiDalamTx(
  tx: Tx,
  m: Parameters<RepoLingkaran["belanjaLagi"]>[0],
  acak: (n: number) => Uint8Array,
  penghalang: OpsiRepoLingkaran["penghalang"],
): Promise<HasilBelanjaLagiRepo> {
  // 2. Pra-cek akses TANPA kunci (audit O3): akun luar / anggota tidak pernah mengambil `lingkaran` FOR UPDATE
  //    (tidak bisa menahan pemilik atau hapus akun). Lalu `lingkaran` FOR UPDATE (kunci pertama) + cek ULANG di bawah
  //    kunci (pemilik bisa berpindah di antaranya). Tidak berhak → 404 identik; anggota/calon → 403 BUKAN_PEMILIK.
  const pra = await aksesLingkaran(tx, m.akunId, m.lingkaranId, false);
  if (!pra) throw galatLingkaran("LINGKARAN_TIDAK_DITEMUKAN");
  if (pra.akses !== "PEMILIK") throw galatLingkaran("BUKAN_PEMILIK");
  const a = await aksesLingkaran(tx, m.akunId, m.lingkaranId, true);
  if (!a) throw galatLingkaran("LINGKARAN_TIDAK_DITEMUKAN");
  if (a.akses !== "PEMILIK") throw galatLingkaran("BUKAN_PEMILIK");
  const L = m.lingkaranId;
  const [lz] = await baris<{ zona_id: string }>(
    tx,
    sql`SELECT zona_id FROM lingkaran WHERE id = ${L}`,
  );
  const zonaLingkaran = lz?.zona_id ?? "";

  // 3. Idempotensi SEBELUM pemilihan slot, tanpa memandang `slotKirimId` (H-B08).
  const ulang = await baris<{
    grup_id: string;
    status: string;
    tagihan_terbit: boolean;
    host: string | null;
  }>(
    tx,
    sql`SELECT g.id AS grup_id, g.status, (g.tagihan_diterbitkan_pada IS NOT NULL) AS tagihan_terbit,
               (SELECT p.akun_id FROM peserta_grup p
                 WHERE p.grup_id = g.id AND p.peran = 'HOST' AND p.status NOT IN (${PESERTA_NONAKTIF})
                 ORDER BY p.id LIMIT 1) AS host
          FROM grup_lingkaran gl JOIN grup g ON g.id = gl.grup_id
         WHERE gl.lingkaran_id = ${L} AND gl.asal = 'ULANG' AND g.status IN (${GRUP_PENGUMPULAN})`,
  );
  const ada = grupUlangIdempoten(
    ulang.map((u) => ({
      grupId: u.grup_id,
      status: u.status,
      tagihanTerbit: u.tagihan_terbit,
      hostHidupAkunId: u.host,
    })),
    m.akunId,
  );
  if (ada !== null) {
    const diundang = await baris<{ nama_panggilan: string | null }>(
      tx,
      sql`SELECT ak.nama_panggilan FROM undangan_grup u JOIN akun ak ON ak.id = u.akun_id
           WHERE u.grup_id = ${ada}`,
    );
    const [jejak] = await baris<{ data: { bedaZona?: unknown; belumBisa?: unknown } | null }>(
      tx,
      sql`SELECT data FROM log_audit
           WHERE jenis = 'LINGKARAN_BELANJA_LAGI' AND ref_jenis = 'grup' AND ref_id = ${ada}
           ORDER BY id DESC LIMIT 1`,
    );
    const hitung = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) ? v : 0);
    return {
      hasil: "SUDAH_ADA",
      keadaan: await keadaanAnggotaDalamTx(tx, ada, m.akunId),
      undangan: {
        diundang: acakUrutan(
          diundang.map((d) => namaSamaran(d.nama_panggilan)),
          (n) => randomInt(n),
        ),
        bedaZona: hitung(jejak?.data?.bedaZona),
        belumBisa: hitung(jejak?.data?.belumBisa),
      },
      wa: null,
    };
  }

  // 4. Pemilik AKTIF + F-23 (tanpa kunci baru di sini; `buatGrup` mengunci akun FOR SHARE & memeriksa ulang).
  const [pemilik] = await baris<{ status: string }>(
    tx,
    sql`SELECT status FROM akun WHERE id = ${m.akunId}`,
  );
  if (pemilik?.status !== "AKTIF") throw galatLingkaran("AKUN_DIBEKUKAN");
  if (!(await sudahSetujuSk(tx, m.akunId, m.sekarang))) throw galatLingkaran("BELUM_SETUJU_SK");

  // 5. ≥ 1 anggota SETUJU.
  if ((await jumlahSetuju(tx, L)) === 0) throw galatLingkaran("LINGKARAN_KOSONG");

  // 6. Zona tujuan pemilik = zona lingkaran (LB-06).
  const tujuan = await selesaikanTujuan(tx, m.akunId, m.tujuan);
  if (tujuan.zonaId === null) throw galatGrup("LUAR_ZONA");
  if (tujuan.zonaId !== zonaLingkaran) throw galatLingkaran("LINGKARAN_BEDA_ZONA");

  // 7. Slot (dibaca tanpa kunci; `buatGrup` memeriksa ulang di bawah slot_kirim FOR SHARE). Env kosong → 503.
  if (m.batas.maksUlangPerSlot === null) throw galatLingkaran("LINGKARAN_BELUM_SIAP");
  const slotMentah = await baris<{
    id: string;
    zona_id: string;
    status: string;
    cut_off_pada: Date;
    kapasitas: string | null;
  }>(
    tx,
    m.slotKirimId === null
      ? sql`SELECT id, zona_id, status, cut_off_pada, kapasitas_gram::text AS kapasitas FROM slot_kirim
             WHERE zona_id = ${zonaLingkaran} AND status = 'DIBUKA' AND cut_off_pada > ${m.sekarang}
             ORDER BY cut_off_pada, id`
      : sql`SELECT id, zona_id, status, cut_off_pada, kapasitas_gram::text AS kapasitas FROM slot_kirim
             WHERE id = ${m.slotKirimId} AND zona_id = ${zonaLingkaran}`,
  );
  // Lazy (urut cut_off_pada, id = urutan `pilihSlotBelanjaLagi`): syarat murah dulu, kueri kapasitas / batas ULANG /
  // U-03 hanya untuk slot yang masih mungkin; berhenti di kandidat sah pertama.
  const opsiSlot = {
    sekarang: m.sekarang,
    konfig: m.konfig,
    maksUlangPerSlot: m.batas.maksUlangPerSlot,
  };
  const kandidatDari = async (s: (typeof slotMentah)[number]): Promise<KandidatSlotBelanjaLagi> => {
    const [u] = await baris<{ n: number }>(
      tx,
      sql`SELECT count(*)::int AS n FROM grup_lingkaran gl JOIN grup g ON g.id = gl.grup_id
           WHERE gl.lingkaran_id = ${L} AND gl.asal = 'ULANG' AND g.slot_kirim_id = ${s.id}`,
    );
    return {
      slot: { id: s.id, zonaId: s.zona_id, status: s.status, cutOffPada: new Date(s.cut_off_pada) },
      penuh: s.kapasitas !== null && slotPenuh(Number(s.kapasitas), await muatanSlotGram(tx, s.id)),
      pemilikPunyaGrup: await punyaGrupDiSlot(tx, m.akunId, s.id),
      jumlahUlang: u?.n ?? 0,
    };
  };
  let slotId: string | null = null;
  if (m.slotKirimId !== null) {
    const s = slotMentah[0];
    slotId = pilihSlotBelanjaLagi(s ? [await kandidatDari(s)] : [], {
      ...opsiSlot,
      slotKirimId: m.slotKirimId,
    });
  } else {
    for (const s of slotMentah) {
      const dasar = {
        id: s.id,
        zonaId: s.zona_id,
        status: s.status,
        cutOffPada: new Date(s.cut_off_pada),
      };
      if (!slotLolosWaktu(dasar, m.sekarang, m.konfig)) continue;
      const k = await kandidatDari(s);
      if (kandidatSlotSah(k, opsiSlot)) {
        slotId = k.slot.id;
        break;
      }
    }
    if (slotId === null) throw galatLingkaran("TIDAK_ADA_SLOT");
  }
  await penghalang?.slotDipilih?.(slotId);

  // 8. Inti buat grup T-022a di transaksi yang sama (galat T-022a diteruskan; rollback penuh).
  const keadaan = await buatGrupDalamTx(
    tx,
    {
      akunId: m.akunId,
      slotKirimId: slotId,
      tujuan: m.tujuan,
      sekarang: m.sekarang,
      konfig: m.konfig,
    },
    acak,
  );
  const G = keadaan.grup.id;

  // 9. Tautan ULANG.
  await tx.execute(
    sql`INSERT INTO grup_lingkaran (grup_id, lingkaran_id, asal) VALUES (${G}, ${L}, 'ULANG')`,
  );

  // 10. Calon penerima (dibaca tanpa kunci) → akun calon FOR SHARE (satu pernyataan, urut id) → baca ulang.
  const anggota = await baris<{ akun_id: string; status: string; nama_panggilan: string | null }>(
    tx,
    sql`SELECT a.akun_id, ak.status, ak.nama_panggilan FROM anggota_lingkaran a JOIN akun ak ON ak.id = a.akun_id
         WHERE a.lingkaran_id = ${L} AND a.status = 'SETUJU' ORDER BY a.akun_id`,
  );
  const zonaAkun = await zonaAcuanAnggota(
    tx,
    anggota.map((x) => x.akun_id),
  );
  // U-03 anggota dalam SATU kueri (aturan sama dengan `punyaGrupDiSlot`: peserta hidup, grup belum final).
  const sibuk = new Set(
    anggota.length === 0
      ? []
      : (
          await baris<{ akun_id: string }>(
            tx,
            sql`SELECT DISTINCT p.akun_id FROM peserta_grup p JOIN grup g ON g.id = p.grup_id
                 WHERE p.akun_id IN (${daftarId(anggota.map((x) => x.akun_id))})
                   AND g.slot_kirim_id = ${slotId}
                   AND p.status NOT IN (${PESERTA_NONAKTIF}) AND g.status NOT IN (${GRUP_AKHIR})`,
          )
        ).map((r) => r.akun_id),
  );
  const golongan = new Map<string, GolonganAnggotaUndangan>();
  for (const x of anggota) {
    golongan.set(
      x.akun_id,
      golongkanAnggota({
        akunAktif: x.status === "AKTIF",
        zonaAcuan: zonaAkun.get(x.akun_id) ?? null,
        zonaGrup: keadaan.grup.zonaId,
        punyaGrupDiSlot: sibuk.has(x.akun_id),
      }),
    );
  }
  const calon = anggota.filter((x) => golongan.get(x.akun_id) === "DIUNDANG").map((x) => x.akun_id);
  await penghalang?.calonTerbaca?.(calon);
  const nama = new Map(anggota.map((x) => [x.akun_id, x.nama_panggilan]));
  if (calon.length > 0) {
    // N2: tanpa kunci ini undangan yang belum commit tidak terlihat oleh DELETE trigger hapus akun calon.
    await tx.execute(
      sql`SELECT id FROM akun WHERE id IN (${daftarId(calon)}) ORDER BY id FOR SHARE`,
    );
    await penghalang?.calonTerkunci?.(calon);
    const ulangBaca = await baris<{
      id: string;
      status: string;
      anggota: boolean;
      nama: string | null;
    }>(
      tx,
      sql`SELECT ak.id, ak.status, ak.nama_panggilan AS nama, EXISTS (
                 SELECT 1 FROM anggota_lingkaran a
                  WHERE a.lingkaran_id = ${L} AND a.akun_id = ak.id AND a.status = 'SETUJU') AS anggota
            FROM akun ak WHERE ak.id IN (${daftarId(calon)})`,
    );
    const sah = new Map(ulangBaca.map((r) => [r.id, r]));
    for (const id of calon) {
      const r = sah.get(id);
      if (!r?.anggota)
        golongan.delete(id); // keluar / dihapus di antara baca & kunci: tidak dihitung
      else if (r.status !== "AKTIF") golongan.set(id, "BELUM_BISA");
      else nama.set(id, r.nama);
    }
  }
  const penerima = calon.filter((id) => golongan.get(id) === "DIUNDANG");
  let ditulis = 0;
  if (penerima.length > 0) {
    const hasilInsert = await baris<{ akun_id: string }>(
      tx,
      sql`INSERT INTO undangan_grup (grup_id, akun_id, lingkaran_id)
          SELECT ${G}::uuid, x, ${L}::uuid FROM unnest(ARRAY[${daftarId(penerima)}]) AS x
          ON CONFLICT (grup_id, akun_id) DO NOTHING RETURNING akun_id`,
    );
    ditulis = hasilInsert.length;
  }
  const ringkas = ringkasUndangan(
    [...golongan.entries()].map(([id, g]) => ({
      golongan: g,
      samaran: namaSamaran(nama.get(id) ?? null),
    })),
  );

  // 11. WA gerbang G1 (§8): di T-075 selalu "log saja" (tanpa outbox; pemanggil mencatat log terstruktur).
  const keputusan = keputusanWaUndangan(
    await nilaiKonfig(tx, KUNCI_KONFIG_LINGKARAN.templateUndanganDisetujui),
  );

  // 12. Audit (hitungan saja, tanpa id akun).
  await tx.execute(
    sql`INSERT INTO log_audit (jenis, aktor, ref_jenis, ref_id, data)
        VALUES ('LINGKARAN_BELANJA_LAGI', 'PENGGUNA', 'grup', ${G}, ${JSON.stringify({
          lingkaranId: L,
          diundang: ringkas.diundang.length,
          bedaZona: ringkas.bedaZona,
          belumBisa: ringkas.belumBisa,
        })}::jsonb)`,
  );
  return {
    hasil: "BARU",
    keadaan,
    undangan: { ...ringkas, diundang: acakUrutan(ringkas.diundang, (n) => randomInt(n)) },
    wa: { keputusan, jumlah: ditulis },
  };
}

/** Zona acuan per akun (LB-05): keikutsertaan grup / pesanan individu terbaru (seri → id terbesar). */
async function zonaAcuanAnggota(
  tx: Tx,
  akunIds: readonly string[],
): Promise<ReadonlyMap<string, string | null>> {
  const hasil = new Map<string, string | null>();
  if (akunIds.length === 0) return hasil;
  const riwayat = await baris<{ akun_id: string; zona_id: string; waktu: Date; id: string }>(
    tx,
    sql`SELECT * FROM (
          SELECT DISTINCT ON (p.akun_id) p.akun_id, g.zona_id, p.bergabung_pada AS waktu, p.id::text AS id
            FROM peserta_grup p JOIN grup g ON g.id = p.grup_id
           WHERE p.akun_id IN (${daftarId(akunIds)})
           ORDER BY p.akun_id, p.bergabung_pada DESC, p.id DESC) pg
        UNION ALL
        SELECT * FROM (
          SELECT DISTINCT ON (pi.akun_id) pi.akun_id, pi.zona_id, pi.dibuat_pada AS waktu, pi.invoice_id::text AS id
            FROM pesanan_individu pi
           WHERE pi.akun_id IN (${daftarId(akunIds)})
           ORDER BY pi.akun_id, pi.dibuat_pada DESC, pi.invoice_id DESC) pi`,
  );
  const per = new Map<string, RiwayatZona[]>();
  for (const r of riwayat) {
    const d = per.get(r.akun_id) ?? [];
    d.push({ zonaId: r.zona_id, waktu: new Date(r.waktu), id: r.id });
    per.set(r.akun_id, d);
  }
  for (const id of akunIds) hasil.set(id, zonaAcuan(per.get(id) ?? []));
  return hasil;
}
