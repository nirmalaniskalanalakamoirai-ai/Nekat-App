// Repositori Lingkaran Belanja (T-075a, port `RepoLingkaran`; docs/spec/T-074-lingkaran-belanja.md v0.3).
// WF-1 simpan, WF-2 jawab tawaran / keluar, WF-4 pemilik keluar, bacaan GET.
//
// Urutan kunci (pembayaran.md §3.5 butir 5, posisi lingkaran T-075a):
//   - `lingkaran` SELALU kunci pertama di transaksi yang menyentuhnya (WF-2, WF-4; `anonimkan_akun` sesudah
//     advisory global `anonimkan_akun`). WF-1 belum punya lingkaran: `grup` FOR UPDATE → … → insert lingkaran.
//   - Sesudah lingkaran: advisory `lingkaran-akun:{akun sesi}` (menserialkan hitungan Σ dimiliki + SETUJU per akun
//     agar `LINGKARAN_MAKS_PER_AKUN` tepat) → `akun` sesi FOR SHARE → baris `anggota_lingkaran`/`undangan_grup`.
//   - WF-4 (pewaris): TIDAK ada kunci baris `anggota_lingkaran` sebelum `akun` kandidat FOR SHARE; status & baris
//     anggota dibaca ULANG setelah kunci didapat (LB-I-36). Prosedur sama dengan `lingkaran_pindah_pemilik` (SQL,
//     dipakai trigger hapus akun).
// Batas (`LINGKARAN_MAKS_*`) dihitung di DB di bawah kunci, bukan di limiter memori (RC-5).
// Privasi: tidak ada id akun di hasil; `log_audit` tanpa id akun (LB-03); tanpa nama lingkaran di log.
import { randomInt } from "node:crypto";
import {
  acakUrutan,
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
import { statusPersetujuanAkun } from "./persetujuan-legal.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Pembaca = Db | Tx;

const daftarSql = (nilai: readonly string[]) =>
  sql.raw(nilai.map((n) => `'${n.replace(/'/g, "''")}'`).join(", "));

const GRUP_BERHASIL = daftarSql(STATUS_GRUP_BERHASIL);
const PESERTA_TANPA_TAWARAN = daftarSql(STATUS_PESERTA_TANPA_TAWARAN);
const PESERTA_NONAKTIF = daftarSql(STATUS_PESERTA_NONAKTIF);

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
  };
}

export function buatRepoLingkaran(db: Db, opsi: OpsiRepoLingkaran = {}): RepoLingkaran {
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
      let alasan: AlasanTidakBisaBelanjaLagi = "BELUM_TERSEDIA";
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
        // "Belanja Bareng lagi" dibangun T-075b: selalu false di T-075a.
        bisaBelanjaLagi: false,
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
  };
}
