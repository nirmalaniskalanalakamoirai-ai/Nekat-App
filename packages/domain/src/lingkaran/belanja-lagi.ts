// Aturan murni "Belanja Bareng lagi" & undangan (T-075b; docs/spec/T-074-lingkaran-belanja.md v0.3 §6.3, §6.5).
// Dipanggil repo DI DALAM transaksi berkunci `lingkaran` FOR UPDATE. Tanpa I/O, tanpa jam sistem, tanpa angka bisnis.
import { batasGabung, cekSlotBolehGabung, type SlotUntukGrup } from "../grup/aturan.js";
import { galatGrup, STATUS_PENGUMPULAN, type KonfigurasiGrup } from "../grup/tipe.js";
import {
  galatLingkaran,
  type GolonganAnggotaUndangan,
  type KeadaanUndangan,
  type RingkasanUndangan,
} from "./tipe.js";

/** Grup yang masih mengumpulkan (`STATUS_PENGUMPULAN` T-022a). */
const STATUS_MENGUMPULKAN: readonly string[] = STATUS_PENGUMPULAN;

// ---------- Idempotensi WF-3 langkah 3 (LB-U-13) ----------

export interface GrupUlangTersimpan {
  readonly grupId: string;
  readonly status: string;
  readonly tagihanTerbit: boolean;
  /** Akun host HIDUP grup itu SAAT INI (`peserta_grup.peran='HOST'`, status tidak nonaktif); null = tidak ada. */
  readonly hostHidupAkunId: string | null;
}

/**
 * Grup ULANG lingkaran yang masih mengumpulkan (DIBUKA/AKTIF, tagihan belum terbit, slot mana pun) dan host hidupnya
 * saat ini = pemanggil → grup itu dikembalikan (`SUDAH_ADA`, H-B08). Grup BATAL / bertagihan / host sudah pindah
 * (K-33) → tidak. Lebih dari satu (tidak terjadi lewat jalur ini) → id terbesar (uuid v7 = terbaru).
 */
export function grupUlangIdempoten(
  daftar: readonly GrupUlangTersimpan[],
  pemanggilAkunId: string,
): string | null {
  const cocok = daftar
    .filter(
      (g) =>
        STATUS_MENGUMPULKAN.includes(g.status) &&
        !g.tagihanTerbit &&
        g.hostHidupAkunId === pemanggilAkunId,
    )
    .map((g) => g.grupId)
    .sort();
  return cocok[cocok.length - 1] ?? null;
}

// ---------- Pemilihan slot WF-3 langkah 7 (LB-U-06) ----------

/**
 * CD-06 (T-060) untuk grup BARU tanpa barang: slot berkapasitas dianggap penuh bila muatan hidup ≥ kapasitas
 * (kapasitas 0 / data rusak juga penuh, sama dengan `cekKapasitasSlot`). Kapasitas null = tanpa batas.
 */
export function slotPenuh(kapasitasGram: number | null, terpakaiGram: number): boolean {
  if (kapasitasGram === null) return false;
  const sah = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (!sah(kapasitasGram) || kapasitasGram === 0 || !sah(terpakaiGram)) return true;
  return terpakaiGram >= kapasitasGram;
}

export interface KandidatSlotBelanjaLagi {
  readonly slot: SlotUntukGrup;
  readonly penuh: boolean;
  /** U-03: pemilik sudah punya grup hidup di slot itu. */
  readonly pemilikPunyaGrup: boolean;
  /** Jumlah grup ULANG lingkaran ini di slot itu (SEMUA status, termasuk BATAL; H-B11). */
  readonly jumlahUlang: number;
}

/** Lempar galat pertama yang dilanggar kandidat (urutan pemeriksaan tetap); lolos = boleh dipakai. */
function cekKandidat(
  k: KandidatSlotBelanjaLagi,
  m: {
    readonly sekarang: Date;
    readonly konfig: KonfigurasiGrup;
    readonly maksUlangPerSlot: number;
  },
): void {
  cekSlotBolehGabung(k.slot, m.sekarang, m.konfig);
  if (k.penuh) throw galatGrup("SLOT_PENUH");
  if (k.pemilikPunyaGrup) throw galatGrup("SUDAH_PUNYA_GRUP_DI_SLOT");
  if (k.jumlahUlang >= m.maksUlangPerSlot) throw galatLingkaran("BATAS_ULANG_SLOT");
}

/** Syarat murah (tanpa kueri): slot DIBUKA dan sebelum `batasGabung` (sama dengan `cekSlotBolehGabung`). */
export function slotLolosWaktu(
  slot: SlotUntukGrup,
  sekarang: Date,
  konfig: KonfigurasiGrup,
): boolean {
  try {
    cekSlotBolehGabung(slot, sekarang, konfig);
    return true;
  } catch {
    return false;
  }
}

/** Kandidat lolos semua syarat WF-3 langkah 7 (dipakai repo untuk evaluasi lazy, urutan sama). */
export function kandidatSlotSah(
  k: KandidatSlotBelanjaLagi,
  m: {
    readonly sekarang: Date;
    readonly konfig: KonfigurasiGrup;
    readonly maksUlangPerSlot: number;
  },
): boolean {
  try {
    cekKandidat(k, m);
    return true;
  } catch {
    return false;
  }
}

/**
 * Slot untuk grup ULANG. Tanpa `slotKirimId`: kandidat sah pertama urut `cut_off_pada` lalu `id` (slot tertutup /
 * terlalu dekat cut-off / penuh / ada grup pemilik / batas ULANG tercapai dilewati); habis → `TIDAK_ADA_SLOT`
 * (H-B06). Dengan `slotKirimId`: slot itu harus ada di daftar (zona lingkaran) dan lolos semua syarat; galat
 * pertama yang dilanggar dilempar (H-B07). `buatGrup` tetap memeriksa ulang di bawah `slot_kirim` FOR SHARE.
 */
export function pilihSlotBelanjaLagi(
  kandidat: readonly KandidatSlotBelanjaLagi[],
  m: {
    readonly slotKirimId: string | null;
    readonly sekarang: Date;
    readonly konfig: KonfigurasiGrup;
    readonly maksUlangPerSlot: number;
  },
): string {
  if (m.slotKirimId !== null) {
    const k = kandidat.find((x) => x.slot.id === m.slotKirimId);
    if (!k) throw galatGrup("SLOT_TIDAK_DITEMUKAN");
    cekKandidat(k, m);
    return k.slot.id;
  }
  const urut = [...kandidat].sort((a, b) => {
    const d = a.slot.cutOffPada.getTime() - b.slot.cutOffPada.getTime();
    if (d !== 0) return d;
    return a.slot.id < b.slot.id ? -1 : a.slot.id > b.slot.id ? 1 : 0;
  });
  for (const k of urut) {
    try {
      cekKandidat(k, m);
      return k.slot.id;
    } catch {
      // Dilewati (galat hanya relevan untuk slot yang dipilih pengguna).
    }
  }
  throw galatLingkaran("TIDAK_ADA_SLOT");
}

// ---------- Zona acuan & penggolongan anggota §6.3.1 (LB-U-04, LB-U-05) ----------

export interface RiwayatZona {
  readonly zonaId: string;
  /** `peserta_grup.bergabung_pada` atau `pesanan_individu.dibuat_pada`. */
  readonly waktu: Date;
  /** Id baris sumber (uuid v7); pemecah seri waktu. */
  readonly id: string;
}

/**
 * Zona acuan anggota (LB-05) = zona keikutsertaan terakhir (grup atau pesanan individu), mana yang lebih baru;
 * seri waktu → id terbesar. Tanpa riwayat → null (zona tidak diketahui).
 */
export function zonaAcuan(riwayat: readonly RiwayatZona[]): string | null {
  let terbaru: RiwayatZona | null = null;
  for (const r of riwayat) {
    if (
      terbaru === null ||
      r.waktu.getTime() > terbaru.waktu.getTime() ||
      (r.waktu.getTime() === terbaru.waktu.getTime() && r.id > terbaru.id)
    ) {
      terbaru = r;
    }
  }
  return terbaru?.zonaId ?? null;
}

/**
 * §6.3.1: akun tidak AKTIF (dibekukan / dihapus) atau zona acuan tidak diketahui atau sudah punya grup hidup di
 * slot itu (U-03; termasuk sudah peserta grup itu) → `BELUM_BISA`; zona acuan ≠ zona grup → `BEDA_ZONA`; selain itu
 * `DIUNDANG`. Hanya petunjuk: gerbang keras tetap `cekZona` saat bergabung.
 */
export function golongkanAnggota(m: {
  readonly akunAktif: boolean;
  readonly zonaAcuan: string | null;
  readonly zonaGrup: string;
  readonly punyaGrupDiSlot: boolean;
}): GolonganAnggotaUndangan {
  if (!m.akunAktif || m.zonaAcuan === null) return "BELUM_BISA";
  if (m.zonaAcuan !== m.zonaGrup) return "BEDA_ZONA";
  if (m.punyaGrupDiSlot) return "BELUM_BISA";
  return "DIUNDANG";
}

/** Keluaran pemilik (bawaan sampai LB-13): samaran HANYA untuk `DIUNDANG`; golongan lain hanya jumlah. */
export function ringkasUndangan(
  anggota: readonly { readonly golongan: GolonganAnggotaUndangan; readonly samaran: string }[],
): RingkasanUndangan {
  return {
    diundang: anggota.filter((a) => a.golongan === "DIUNDANG").map((a) => a.samaran),
    bedaZona: anggota.filter((a) => a.golongan === "BEDA_ZONA").length,
    belumBisa: anggota.filter((a) => a.golongan === "BELUM_BISA").length,
  };
}

// ---------- Keadaan undangan saat dibaca §3.4 (LB-U-09) ----------

export interface UndanganUntukKeadaan {
  readonly status: string;
  readonly grupStatus: string;
  readonly tagihanTerbit: boolean;
  readonly cutOffPada: Date;
  /** Akun sesi sudah peserta hidup grup undangan itu. */
  readonly sudahPeserta: boolean;
  /** Akun sesi peserta hidup grup LAIN (belum final) di slot yang sama (U-03). */
  readonly punyaGrupLainDiSlot: boolean;
}

/**
 * `null` = tidak ditampilkan (DITOLAK / DIBATALKAN). DITERIMA (atau sudah peserta) → `DITERIMA`; grup tidak lagi
 * DIBUKA/AKTIF, tagihan terbit, atau `sekarang ≥ batasGabung` → `KEDALUWARSA`; ikut grup lain di slot sama →
 * `BENTROK_SLOT`; selain itu `BARU`. Tidak perlu job: dihitung setiap baca.
 */
export function keadaanUndangan(
  u: UndanganUntukKeadaan,
  sekarang: Date,
  konfig: KonfigurasiGrup,
): KeadaanUndangan | null {
  if (u.status === "DITERIMA" || (u.status === "TERKIRIM" && u.sudahPeserta)) return "DITERIMA";
  if (u.status !== "TERKIRIM") return null;
  if (
    !STATUS_MENGUMPULKAN.includes(u.grupStatus) ||
    u.tagihanTerbit ||
    sekarang.getTime() >= batasGabung(u.cutOffPada, konfig).getTime()
  ) {
    return "KEDALUWARSA";
  }
  if (u.punyaGrupLainDiSlot) return "BENTROK_SLOT";
  return "BARU";
}
