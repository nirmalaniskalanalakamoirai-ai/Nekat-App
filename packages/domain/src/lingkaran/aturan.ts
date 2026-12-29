// Aturan murni Lingkaran Belanja (T-075a, docs/spec/T-074-lingkaran-belanja.md v0.3 §4, §5, §6.4, §8).
// Dipanggil repo DI DALAM kunci (`lingkaran` FOR UPDATE → `akun` FOR SHARE) agar yang dicek = yang ditulis.
// Tanpa I/O, tanpa jam sistem, tanpa angka bisnis.
import { namaSamaran } from "../grup/aturan.js";
import { memuatUrlAtauNomor, rapikanTeksSatuBaris } from "../notifikasi/pengirim-wa.js";
import {
  ENV_BATAS_LINGKARAN,
  galatLingkaran,
  PANJANG_NAMA_LINGKARAN,
  STATUS_GRUP_BERHASIL,
  STATUS_PESERTA_TANPA_TAWARAN,
  type BatasLingkaran,
} from "./tipe.js";

// ---------- Nama (§5.3) ----------

/**
 * Sanitasi nama lingkaran: rapikan ke satu baris (baris baru/tab → spasi, trim), 1–40 karakter (code point,
 * sama dengan `char_length` CHECK DB), tolak pola URL & deret angka ≥ 6 (aturan nama grup T-010 §1.1).
 * `null`/`undefined` = pakai nama bawaan. Ditolak → `NAMA_TIDAK_VALID` (422).
 */
export function sanitasiNamaLingkaran(nama: string | null | undefined): string | null {
  if (nama === null || nama === undefined) return null;
  const bersih = rapikanTeksSatuBaris(nama);
  const panjang = Array.from(bersih).length;
  if (
    panjang < PANJANG_NAMA_LINGKARAN.min ||
    panjang > PANJANG_NAMA_LINGKARAN.maks ||
    memuatUrlAtauNomor(bersih)
  ) {
    throw galatLingkaran("NAMA_TIDAK_VALID");
  }
  return bersih;
}

/** Nama tampilan: nama tersimpan, atau bawaan "Lingkaran {samaran pemilik SAAT INI}" (dihitung saat baca). */
export function namaLingkaranTampil(
  nama: string | null,
  namaPanggilanPemilik: string | null,
): string {
  return nama ?? `Lingkaran ${namaSamaran(namaPanggilanPemilik)}`;
}

// ---------- Tawaran (§5.2) ----------

export interface KeikutsertaanUntukTawaran {
  readonly statusGrup: string;
  readonly statusPeserta: string;
}

/**
 * Akun A ditawari lingkaran L (dihitung, TIDAK disimpan; F2-01): A AKTIF, bukan pemilik L, belum punya baris
 * `anggota_lingkaran(L, A)` (SETUJU/DITOLAK), dan ikut (status peserta hidup) grup tertaut L yang berhasil.
 */
export function layakDitawari(m: {
  readonly akunAktif: boolean;
  readonly pemilik: boolean;
  readonly punyaBarisAnggota: boolean;
  readonly keikutsertaan: readonly KeikutsertaanUntukTawaran[];
}): boolean {
  if (!m.akunAktif || m.pemilik || m.punyaBarisAnggota) return false;
  return m.keikutsertaan.some(
    (k) =>
      (STATUS_GRUP_BERHASIL as readonly string[]).includes(k.statusGrup) &&
      !(STATUS_PESERTA_TANPA_TAWARAN as readonly string[]).includes(k.statusPeserta),
  );
}

// ---------- Pewaris pemilik (§6.4, K-33, GR-04) ----------

export interface KandidatPewaris {
  readonly akunId: string;
  readonly disetujuiPada: Date;
  /** `akun.status = AKTIF`. Akun beku/dihapus tidak pernah jadi pemilik (GR-04). */
  readonly akunAktif: boolean;
}

/** Urutan pewaris: anggota SETUJU dengan akun AKTIF, `disetujui_pada` naik, seri → `akun_id` naik. */
export function urutKandidatPewaris<T extends KandidatPewaris>(kandidat: readonly T[]): T[] {
  return kandidat
    .filter((k) => k.akunAktif)
    .sort((a, b) => {
      const d = a.disetujuiPada.getTime() - b.disetujuiPada.getTime();
      if (d !== 0) return d;
      return a.akunId < b.akunId ? -1 : a.akunId > b.akunId ? 1 : 0;
    });
}

/** Pewaris pertama; `null` = tidak ada → lingkaran dihapus (LB-15). */
export function pilihPewaris<T extends KandidatPewaris>(kandidat: readonly T[]): T | null {
  return urutKandidatPewaris(kandidat)[0] ?? null;
}

// ---------- Batas teknis env (§4, F2-33) ----------

/** Batas teknis tipe kolom/hitungan (int4), BUKAN angka bisnis: menolak salah ketik absurd. */
const BATAS_ATAS_TEKNIS = 2_147_483_647;

export interface PeringatanBatasLingkaran {
  readonly env: string;
  readonly alasan: "KOSONG" | "TIDAK_SAH";
}

function bilanganBulatPositif(v: string | undefined): number | null | "TIDAK_SAH" {
  if (v === undefined) return null;
  const t = v.trim();
  if (t === "") return null;
  if (!/^[0-9]+$/.test(t)) return "TIDAK_SAH";
  const n = Number(t);
  if (!Number.isSafeInteger(n) || n < 1 || n > BATAS_ATAS_TEKNIS) return "TIDAK_SAH";
  return n;
}

/**
 * Baca `LINGKARAN_MAKS_*` dari env (F2-33). TANPA nilai bawaan: kosong / bukan bilangan bulat ≥ 1 → `null`
 * (gagal tertutup) + peringatan untuk log `KONFIGURASI_TIDAK_VALID` saat start. API tetap jalan.
 */
export function bacaBatasLingkaran(env: Readonly<Record<string, string | undefined>>): {
  readonly batas: BatasLingkaran;
  readonly peringatan: readonly PeringatanBatasLingkaran[];
} {
  const peringatan: PeringatanBatasLingkaran[] = [];
  const baca = (nama: string): number | null => {
    const h = bilanganBulatPositif(env[nama]);
    if (h === "TIDAK_SAH") {
      peringatan.push({ env: nama, alasan: "TIDAK_SAH" });
      return null;
    }
    if (h === null) peringatan.push({ env: nama, alasan: "KOSONG" });
    return h;
  };
  return {
    batas: {
      maksAnggota: baca(ENV_BATAS_LINGKARAN.maksAnggota),
      maksPerAkun: baca(ENV_BATAS_LINGKARAN.maksPerAkun),
      maksUlangPerSlot: baca(ENV_BATAS_LINGKARAN.maksUlangPerSlot),
    },
    peringatan,
  };
}

/** Simpan & "Ya" butuh `LINGKARAN_MAKS_ANGGOTA` dan `LINGKARAN_MAKS_PER_AKUN`; kosong → 503. */
export function batasSimpanSetuju(b: BatasLingkaran): {
  readonly maksAnggota: number;
  readonly maksPerAkun: number;
} {
  if (b.maksAnggota === null || b.maksPerAkun === null) {
    throw galatLingkaran("LINGKARAN_BELUM_SIAP");
  }
  return { maksAnggota: b.maksAnggota, maksPerAkun: b.maksPerAkun };
}

/** Σ lingkaran dimiliki + keanggotaan SETUJU harus < `LINGKARAN_MAKS_PER_AKUN` sebelum menambah satu. */
export function cekBatasPerAkun(jumlahSekarang: number, maksPerAkun: number): void {
  if (jumlahSekarang >= maksPerAkun) throw galatLingkaran("BATAS_LINGKARAN_AKUN");
}

/** Jumlah SETUJU harus < `LINGKARAN_MAKS_ANGGOTA` sebelum menambah satu anggota. */
export function cekBatasAnggota(jumlahSetuju: number, maksAnggota: number): void {
  if (jumlahSetuju >= maksAnggota) throw galatLingkaran("LINGKARAN_PENUH");
}

// ---------- Gerbang versi Kebijakan Privasi (§5.4, R-03) ----------

export interface DokumenUntukGerbang {
  readonly id: string;
  readonly berlakuMulai: Date;
}

/**
 * Dibandingkan berdasarkan `berlaku_mulai`, BUKAN teks versi.
 * @param dMin dokumen KEBIJAKAN_PRIVASI dengan versi = konfigurasi `lingkaran.kebijakan_privasi_versi_min`;
 *   `null` (kunci kosong / tidak cocok dokumen mana pun) → gagal tertutup 503 `LINGKARAN_BELUM_SIAP`.
 * @param dAkun Kebijakan Privasi yang persetujuannya SAH untuk akun (F-23), `berlaku_mulai` terbesar.
 * @returns id `dAkun` untuk `anggota_lingkaran.dokumen_legal_id`.
 */
export function cekGerbangKebijakan(
  dMin: DokumenUntukGerbang | null,
  dAkun: DokumenUntukGerbang | null,
): string {
  if (dMin === null) throw galatLingkaran("LINGKARAN_BELUM_SIAP");
  if (dAkun === null || dAkun.berlakuMulai.getTime() < dMin.berlakuMulai.getTime()) {
    throw galatLingkaran("PERLU_SETUJU_KEBIJAKAN_BARU");
  }
  return dAkun.id;
}

/** Nilai jsonb `lingkaran.kebijakan_privasi_versi_min`: hanya string non-kosong yang sah. */
export function versiKebijakanMin(nilai: unknown): string | null {
  return typeof nilai === "string" && nilai.trim() !== "" ? nilai.trim() : null;
}

/** Flag `fitur.lingkaran`: hanya jsonb `true`. Kosong / nilai lain = mati (gagal tertutup). */
export function fiturLingkaranAktif(nilai: unknown): boolean {
  return nilai === true;
}

// ---------- WhatsApp gerbang G1 (§8) ----------
//
// CATATAN (putaran 1): T-075a belum membuat undangan, jadi gerbang ini BELUM dipanggil kode production. Sengaja
// dipertahankan di sini bersama uji LB-U-10 agar T-075b (WF-3 langkah 11) tinggal memanggilnya; jangan dipakai
// untuk mengirim apa pun sebelum task "Prasyarat WA marketing SK-05" ter-merge.

/**
 * Task "Prasyarat WA marketing SK-05" (opt-in promo, cabang MARKETING, WA-42 di katalog) BELUM ter-merge. Selama
 * konstanta ini false, gerbang G1 SELALU "log saja": tidak ada baris outbox sama sekali.
 */
export const PRASYARAT_WA_MARKETING_SK05 = false as boolean;

export type KeputusanWaUndangan =
  { readonly kirim: true } | { readonly kirim: false; readonly alasan: "TEMPLATE_BELUM_DISETUJUI" };

/**
 * G1: WA undangan lingkaran hanya boleh masuk outbox bila konfigurasi
 * `wa.template.lingkaran_undangan_disetujui` = jsonb `true` DAN prasyarat SK-05 sudah ada. Selain itu "log saja"
 * (`lingkaran_wa_dilewati alasan=TEMPLATE_BELUM_DISETUJUI`, tanpa id akun).
 */
export function keputusanWaUndangan(
  templateDisetujui: unknown,
  prasyaratSk05: boolean = PRASYARAT_WA_MARKETING_SK05,
): KeputusanWaUndangan {
  if (templateDisetujui === true && prasyaratSk05) return { kirim: true };
  return { kirim: false, alasan: "TEMPLATE_BELUM_DISETUJUI" };
}

// ---------- Tampilan ----------

/** Urutan acak (Fisher–Yates) agar daftar samaran tidak membocorkan urutan gabung (§5.3). */
export function acakUrutan<T>(daftar: readonly T[], acak: (batasEksklusif: number) => number): T[] {
  const hasil = [...daftar];
  for (let i = hasil.length - 1; i > 0; i--) {
    const j = acak(i + 1);
    const a = hasil[i] as T;
    hasil[i] = hasil[j] as T;
    hasil[j] = a;
  }
  return hasil;
}
