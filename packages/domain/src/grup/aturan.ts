// Aturan murni grup (T-022a). Dipanggil repo DI DALAM kunci (grup → slot_kirim → …) agar yang dicek sama
// dengan yang ditulis. Tanpa I/O, tanpa jam sistem (waktu = argumen).
import { isRupiah, type Rupiah } from "@nekat/shared";
import {
  galatGrup,
  MAKS_BARIS_KERANJANG,
  MIN_AKUN_KEPUTUSAN,
  QTY_MAKS_TEKNIS,
  STATUS_PENGUMPULAN,
  type KonfigurasiGrup,
  type StatusPengumpulan,
} from "./tipe.js";

const MENIT_MS = 60_000;
/** Batas teknis nilai menit konfigurasi (7 hari) agar salah ketik tidak menutup semua slot diam-diam. */
const MENIT_KONFIG_MAKS = 7 * 24 * 60;
/** `grup.min_akun` disimpan sebagai smallint. */
const MIN_AKUN_MAKS = 32_767;

function bulatPositif(v: unknown, maks: number): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 && v <= maks ? v : null;
}

/**
 * Validasi konfigurasi grup dari tabel `konfigurasi` (nilai jsonb mentah). Gagal tertutup: nilai yang
 * ada tetapi rusak → `KONFIGURASI_TIDAK_VALID` (bukan diam-diam dilonggarkan).
 * - `grup.min_akun` kosong → keputusan §3 (3 akun); < 3 ditolak (CHECK `grup_min_akun`).
 * - `grup.minimum_belanja_rp` kosong → `null` = syarat total tidak pernah terpenuhi (agen tidak mengisi K-23).
 * - `invoice.ttl_menit`, `slot.min_menit_grup_baru` kosong → `null`.
 */
export function bacaKonfigurasiGrup(nilai: {
  readonly minAkun: unknown;
  readonly minTotalRp: unknown;
  readonly ttlMenit: unknown;
  readonly minMenitGrupBaru: unknown;
}): KonfigurasiGrup {
  const kosong = (v: unknown) => v === null || v === undefined;
  let minAkun = MIN_AKUN_KEPUTUSAN;
  if (!kosong(nilai.minAkun)) {
    const v = bulatPositif(nilai.minAkun, MIN_AKUN_MAKS);
    if (v === null || v < MIN_AKUN_KEPUTUSAN) throw galatGrup("KONFIGURASI_TIDAK_VALID");
    minAkun = v;
  }
  let minTotalRp: Rupiah | null = null;
  if (!kosong(nilai.minTotalRp)) {
    if (!isRupiah(nilai.minTotalRp) || nilai.minTotalRp <= 0) {
      throw galatGrup("KONFIGURASI_TIDAK_VALID");
    }
    minTotalRp = nilai.minTotalRp;
  }
  const menit = (v: unknown): number | null => {
    if (kosong(v)) return null;
    const m = bulatPositif(v, MENIT_KONFIG_MAKS);
    if (m === null) throw galatGrup("KONFIGURASI_TIDAK_VALID");
    return m;
  };
  return {
    minAkun,
    minTotalRp,
    ttlMenit: menit(nilai.ttlMenit),
    minMenitGrupBaru: menit(nilai.minMenitGrupBaru),
  };
}

/**
 * ongkir-slot §5.2: buat grup / gabung hanya bila `cut_off − sekarang ≥ max(TTL, slot.min_menit_grup_baru)`
 * (kosong → hanya TTL; keduanya kosong → cukup sebelum cut-off).
 */
export function batasGabung(cutOffPada: Date, k: KonfigurasiGrup): Date {
  const menit = Math.max(k.ttlMenit ?? 0, k.minMenitGrupBaru ?? 0);
  return new Date(cutOffPada.getTime() - menit * MENIT_MS);
}

export interface SlotUntukGrup {
  readonly id: string;
  readonly zonaId: string;
  /** Mentah dari DB (`StatusSlot`); nilai lain diperlakukan sebagai tidak DIBUKA. */
  readonly status: string;
  readonly cutOffPada: Date;
}

/** Buat grup / gabung: slot DIBUKA dan sebelum batas (409 `SLOT_DITUTUP` / `SLOT_TERLALU_DEKAT_CUTOFF`). */
export function cekSlotBolehGabung(slot: SlotUntukGrup, sekarang: Date, k: KonfigurasiGrup): void {
  if (slot.status !== "DIBUKA" || sekarang.getTime() >= slot.cutOffPada.getTime()) {
    throw galatGrup("SLOT_DITUTUP");
  }
  if (sekarang.getTime() >= batasGabung(slot.cutOffPada, k).getTime()) {
    throw galatGrup("SLOT_TERLALU_DEKAT_CUTOFF");
  }
}

/**
 * O-09 (DIPUTUSKAN 2026-12-24 sementara): host memindah grup ke slot lain SEBELUM tagihan terbit. Slot asal:
 * grup masih boleh diubah (`cekBolehUbahKeranjang`). Slot tujuan: berbeda dari asal, zona grup, dan memenuhi
 * aturan buat/gabung grup (DIBUKA, sebelum `batasGabung`) agar grup masih sempat menerbitkan tagihan di sana.
 * Pemeriksaan di dalam kunci (repo); U-03 per anggota & kapasitas (CD-06) dicek repo.
 */
export function cekPindahSlotHost(m: {
  readonly grup: GrupUntukAturan & { readonly zonaId: string };
  readonly asal: SlotUntukGrup;
  readonly tujuan: SlotUntukGrup;
  readonly sekarang: Date;
  readonly konfig: KonfigurasiGrup;
}): void {
  cekBolehUbahKeranjang(m.grup, m.asal, m.sekarang);
  if (m.asal.id === m.tujuan.id) throw galatGrup("SLOT_SAMA");
  if (m.tujuan.zonaId !== m.grup.zonaId) throw galatGrup("ZONA_BERBEDA");
  cekSlotBolehGabung(m.tujuan, m.sekarang, m.konfig);
}

/**
 * Zona diturunkan server dari alamat milik akun / drop point aktif (group-order §8.1).
 * `null` = di luar semua zona (B-12.1). Zona lain = tidak bisa gabung (F-19, B-12.2).
 */
export function cekZona(zonaPembeli: string | null, zonaTarget: string): void {
  if (zonaPembeli === null) throw galatGrup("LUAR_ZONA");
  if (zonaPembeli !== zonaTarget) throw galatGrup("ZONA_BERBEDA");
}

/** Keputusan §3 (S&K wajib sebelum bergabung), B-03.2 (akun dibekukan tidak bisa ikut grup). */
export function cekAkunBolehIkut(a: { readonly status: string; readonly sudahSetujuSk: boolean }) {
  if (a.status !== "AKTIF") throw galatGrup("AKUN_DIBEKUKAN");
  if (!a.sudahSetujuSk) throw galatGrup("BELUM_SETUJU_SK");
}

export interface GrupUntukAturan {
  readonly status: string;
  readonly tagihanDiterbitkanPada: Date | null;
}

export function dalamPengumpulan(g: GrupUntukAturan): g is GrupUntukAturan & {
  status: StatusPengumpulan;
} {
  return (
    (STATUS_PENGUMPULAN as readonly string[]).includes(g.status) &&
    g.tagihanDiterbitkanPada === null
  );
}

/** Gabung / keluar: hanya sebelum tagihan terbit (K-22). */
export function cekGrupMasihMengumpulkan(g: GrupUntukAturan): void {
  if (!dalamPengumpulan(g)) throw galatGrup("GRUP_TUTUP");
}

/**
 * Ubah keranjang grup: grup dalam pengumpulan (K-22), slot masih DIBUKA, dan sebelum cut-off (M-01: API
 * menolak sendiri walau job cut-off T-023 terlambat).
 */
export function cekBolehUbahKeranjang(
  g: GrupUntukAturan,
  slot: Pick<SlotUntukGrup, "status" | "cutOffPada">,
  sekarang: Date,
): void {
  cekGrupMasihMengumpulkan(g);
  if (slot.status !== "DIBUKA" || sekarang.getTime() >= slot.cutOffPada.getTime()) {
    throw galatGrup("SLOT_DITUTUP");
  }
}

/**
 * T-069 (T-010 §4.3 J-04 "Terlambat"; K-39): setelah batas terbit tagihan (`cut_off − TTL`, A-04) isi keranjang,
 * tujuan, keluar, dan Siap tidak bisa diubah lagi — anggota yang belum Siap dikeluarkan dan tagihan terbit
 * otomatis pada batas itu. Tanpa guard ini perubahan beruntun setelah batas bisa membuat penerbitan otomatis
 * selalu basi (DoS) atau menyelipkan anggota tanpa Siap. TTL kosong → batas tidak diketahui → tanpa guard
 * (penerbitan juga tidak mungkin; grup ditangani cut-off).
 */
export function cekSebelumBatasTerbit(
  cutOffPada: Date,
  ttlMenit: number | null,
  sekarang: Date,
): void {
  if (ttlMenit === null) return;
  if (sekarang.getTime() >= cutOffPada.getTime() - ttlMenit * MENIT_MS) {
    throw galatGrup("MELEWATI_BATAS_TERBIT");
  }
}

/** Info satuan jual yang relevan untuk aturan ubah baris (dari snapshot katalog tayang). */
export interface SatuanUntukAturan {
  /** `HABIS` tidak boleh masuk/ditambah (K-20); `TIDAK_DIKETAHUI` boleh (IG-02, tagihan ditahan). */
  readonly statusStok: string;
}

/**
 * PUT qty absolut (idempoten). `qtyBaru = 0` = hapus. Menambah baris baru / menaikkan qty wajib satuan
 * tayang + stok tidak HABIS (IG-02); mengurangi / menghapus selalu boleh (T-008 §1.5: "−"/hapus tetap aktif walau
 * stok habis). Tidak ada batas qty bisnis (F-06); hanya batas teknis kolom integer.
 */
export function cekUbahBaris(m: {
  readonly satuan: SatuanUntukAturan | null;
  readonly qtyLama: number;
  readonly qtyBaru: number;
  readonly jumlahBaris: number;
}): void {
  if (!Number.isSafeInteger(m.qtyBaru) || m.qtyBaru < 0 || m.qtyBaru > QTY_MAKS_TEKNIS) {
    throw galatGrup("QTY_TIDAK_VALID");
  }
  if (m.qtyBaru <= m.qtyLama) return;
  if (m.satuan === null) throw galatGrup("PRODUK_TIDAK_TAYANG");
  // IG-02 (DIPUTUSKAN 2026-12-24 sementara): stok "sedang dicek" boleh masuk; penerbitan tagihan yang
  // menahan (checkout `STOK_SEDANG_DICEK`). Status selain dua itu (habis / tak dikenal) ditolak.
  if (m.satuan.statusStok !== "TERSEDIA" && m.satuan.statusStok !== "TIDAK_DIKETAHUI") {
    throw galatGrup("STOK_TIDAK_TERSEDIA");
  }
  if (m.qtyLama === 0 && m.jumlahBaris >= MAKS_BARIS_KERANJANG) throw galatGrup("KERANJANG_PENUH");
}

export interface PesertaUntukHost {
  readonly id: string;
  readonly akunId: string;
  readonly peran: string;
  readonly bergabungPada: Date;
  /** `akun.status = AKTIF` (bukan dibekukan, B-13). */
  readonly akunAktif: boolean;
}

/**
 * K-33: host keluar sebelum tagihan terbit → peran host pindah ke anggota yang masuk grup paling awal
 * setelah host. `peserta` = peserta hidup SELAIN host yang keluar. Hanya akun AKTIF yang bisa menjadi host
 * (GR-04, DIPUTUSKAN 2026-12-24 sementara): bila tidak ada akun AKTIF di antara peserta sisa → `null` dan
 * grup BATAL (pemanggil membedakan "tanpa peserta sisa" dan "tanpa akun AKTIF" untuk alasan status).
 * Seri waktu diputus dengan id (uuid v7) agar deterministik.
 */
export function pilihHostPengganti<T extends PesertaUntukHost>(peserta: readonly T[]): T | null {
  return palingAwal(peserta.filter((p) => p.akunAktif));
}

function palingAwal<T extends PesertaUntukHost>(peserta: readonly T[]): T | null {
  let terpilih: T | null = null;
  for (const p of peserta) {
    if (
      terpilih === null ||
      p.bergabungPada.getTime() < terpilih.bergabungPada.getTime() ||
      (p.bergabungPada.getTime() === terpilih.bergabungPada.getTime() && p.id < terpilih.id)
    ) {
      terpilih = p;
    }
  }
  return terpilih;
}

/** Abjad kode link: tanpa karakter ambigu (0/O, 1/I). Sama dengan CHECK `grup_kode_link_format`. */
export const ABJAD_KODE_GRUP = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const PANJANG_KODE_GRUP = 6;
export const POLA_KODE_GRUP = /^[A-HJ-NP-Z2-9]{6}$/;

/**
 * Kode grup dari byte acak kriptografis (pemanggil memakai CSPRNG). 32 simbol → `byte & 31` tanpa bias
 * (256 habis dibagi 32). Kode = kapabilitas link (T-024): jangan diturunkan dari id/urutan.
 */
export function kodeGrupDariAcak(acak: Uint8Array): string {
  if (acak.length < PANJANG_KODE_GRUP) throw new Error("byte acak kurang");
  let s = "";
  for (let i = 0; i < PANJANG_KODE_GRUP; i++) s += ABJAD_KODE_GRUP[(acak[i] ?? 0) & 31] ?? "";
  return s;
}

/** Normalisasi kode dari URL (huruf kecil diterima). `null` bila bukan format kode grup. */
export function normalisasiKodeGrup(kode: string): string | null {
  const k = kode.trim().toUpperCase();
  return POLA_KODE_GRUP.test(k) ? k : null;
}

/**
 * Nama samaran anggota (Kebijakan Privasi §3, B-02.5, K-32): huruf pertama + "***"; tanpa nomor HP/alamat.
 * Nama kosong → "Anggota".
 */
export function namaSamaran(namaPanggilan: string | null): string {
  const awal = namaPanggilan === null ? undefined : Array.from(namaPanggilan.trim())[0];
  if (awal === undefined) return "Anggota";
  return `${awal.toUpperCase()}***`;
}
