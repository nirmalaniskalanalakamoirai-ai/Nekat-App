// Progres grup di katalog (T-027 = `ProgresGrupRingkas` T-008 §1.6). Fungsi murni: data
// `GET /api/grup/saya` → teks pita & chip kartu. Pengganti judul backlog "X/Y di zona kamu · Z lagi →
// harga" (G-01: grup = keranjang campur, tidak ada progres per produk per zona).
//
// Semua angka dari server (`syarat`): klien TIDAK mengurangkan/menghitung kurang orang/rupiah.
// `minAkun` dari konfigurasi server (tidak ada angka 3 di sini, TC-UI-12g). Kata "terbuka" hanya bila
// syarat jumlah orang sudah tercapai (F-15, TC-UI-14). Grup tanpa nama (LG-04) → "Grupmu".
import { formatRupiah } from "../harga/format";
import type { GrupSaya, SlotGrup, SyaratGrup } from "./api";
import { hariRelatif, jamSlot } from "./link";
import { masihMengumpulkan } from "./tampilan";

export type { GrupSaya };

/** Grup yang masih bisa ditambah barang/anggota (sebelum tagihan terbit, K-22), urutan server. */
export function grupBerjalan(daftar: readonly GrupSaya[] | null | undefined): GrupSaya[] {
  return (daftar ?? []).filter((g) => masihMengumpulkan(g.status, g.tagihanTerbit));
}

export type KeadaanSyarat =
  /** Kurang orang dan kurang belanja. */
  | "KURANG_ORANG_RUPIAH"
  /** Kurang orang saja (atau minimum belanja belum dikonfigurasi). */
  | "KURANG_ORANG"
  /** Orang cukup ("terbuka"), belanja kurang. */
  | "KURANG_RUPIAH"
  /** Orang cukup tetapi minimum belanja belum dikonfigurasi (kurangRupiah null) → belum berlaku. */
  | "BELUM_BERLAKU"
  | "TERPENUHI";

export function keadaanSyarat(s: SyaratGrup): KeadaanSyarat {
  if (s.terpenuhi) return "TERPENUHI";
  const kurangRp = s.kurangRupiah !== null && s.kurangRupiah > 0;
  if (s.kurangAkun > 0) return kurangRp ? "KURANG_ORANG_RUPIAH" : "KURANG_ORANG";
  return kurangRp ? "KURANG_RUPIAH" : "BELUM_BERLAKU";
}

/** "Kamis, 10 Jan 09.00" / "besok 09.00": pembeda bila punya > 1 grup (F-16). */
export function teksJadwal(slot: SlotGrup, sekarangMs: number): string {
  return `${hariRelatif(slot.tanggal, sekarangMs)} ${jamSlot(slot.mulai)}`;
}

/**
 * Teks pita lengkap (T-008 §1.6 kolom "Pita"). `banyak` = pengguna punya > 1 grup berjalan → nama
 * diberi jadwal kirim agar bisa dibedakan.
 */
export function teksPita(g: GrupSaya, banyak: boolean, sekarangMs: number): string {
  const s = g.syarat;
  const nama = banyak ? `Grupmu (kirim ${teksJadwal(g.slot, sekarangMs)})` : "Grupmu";
  const orang = `${String(s.akunBerbarang)}/${String(s.minAkun)} orang`;
  const kurangRp = s.kurangRupiah === null ? null : formatRupiah(s.kurangRupiah);
  switch (keadaanSyarat(s)) {
    case "KURANG_ORANG_RUPIAH": {
      const total = formatRupiah(s.totalGrup);
      const min = s.minTotal === null ? null : formatRupiah(s.minTotal);
      const belanja = total !== null && min !== null ? ` · ${total} dari ${min}` : "";
      return `${nama}: ${orang}${belanja} · kurang ${String(s.kurangAkun)} orang dan ${kurangRp ?? "—"} lagi`;
    }
    case "KURANG_ORANG":
      return `${nama}: ${orang} · kurang ${String(s.kurangAkun)} orang lagi. Ajak tetangga!`;
    case "KURANG_RUPIAH":
      return `${nama} terbuka · tambah belanja ${kurangRp ?? "—"} lagi agar dapat Harga Belanja Bareng`;
    case "BELUM_BERLAKU":
      return `${nama} terbuka · Harga Belanja Bareng belum berlaku`;
    case "TERPENUHI":
      // KP-05 (DIPUTUSKAN 2026-12-24 sementara): "Grupmu terbuka · Harga Belanja Bareng berlaku untuk
      // barang bertanda Harga Belanja Bareng" (K-27: satuan tanpa harga Mitra Grosir tetap harga satuan).
      return `${nama} terbuka · Harga Belanja Bareng berlaku untuk barang bertanda Harga Belanja Bareng`;
  }
}

export interface ChipProgres {
  readonly teks: string;
  /** `group` = `.chip--group`; `success` = `.chip--success` + ikon centang (bukan warna saja). */
  readonly nada: "group" | "success";
}

/** Teks chip pendek kartu (T-008 §1.6 kolom "Chip kartu"). null = tidak ada chip. */
export function teksChip(s: SyaratGrup): ChipProgres | null {
  switch (keadaanSyarat(s)) {
    case "KURANG_ORANG_RUPIAH":
    case "KURANG_ORANG":
      return { teks: `Kurang ${String(s.kurangAkun)} orang`, nada: "group" };
    case "KURANG_RUPIAH": {
      const rp = s.kurangRupiah === null ? null : formatRupiah(s.kurangRupiah);
      return rp === null ? null : { teks: `Tambah ${rp} lagi`, nada: "group" };
    }
    case "BELUM_BERLAKU":
      return null;
    case "TERPENUHI":
      return { teks: "Harga Belanja Bareng berlaku", nada: "success" };
  }
}

export interface MasukanChipKartu {
  /** Hasil `grupBerjalan`. */
  readonly grup: readonly GrupSaya[];
  /** Satuan kartu punya Harga Belanja Bareng (K-27: tanpa → chip grup menyesatkan). */
  readonly adaHargaGrup: boolean;
  /** Satuan kartu bisa dibeli (K-20 / IG-02). */
  readonly bisaDibeli: boolean;
  readonly online: boolean;
}

/**
 * Chip progres di kartu (DEFAULT SEMENTARA U-02 + KP-02/KP-03 T-027): hanya bila TEPAT satu grup
 * berjalan (KP-03: > 1 grup → tanpa chip; barang dipilih lewat lembar U-03), satuan punya Harga Belanja Bareng, bisa dibeli,
 * dan online. Tanpa login / tanpa grup → null (tampilan netral).
 */
export function chipKartu(m: MasukanChipKartu): ChipProgres | null {
  if (!m.online || !m.adaHargaGrup || !m.bisaDibeli || m.grup.length !== 1) return null;
  const g = m.grup[0];
  const chip = g ? teksChip(g.syarat) : null;
  // KP-01: chip "✓ Harga Belanja Bareng berlaku" tidak ditampilkan: di konteks grup terpenuhi kartu sudah
  // menampilkan label "Harga Belanja Bareng" + harga grup dari server (chip akan ganda); di konteks
  // KATALOG chip itu menyesatkan. Chip netral (kurang orang / rupiah) tetap.
  return chip?.nada === "success" ? null : chip;
}

export interface Batang {
  readonly label: string;
  readonly nilai: number;
  readonly maks: number;
  /** 0–100 untuk lebar batang. */
  readonly persen: number;
  readonly teks: string;
}

const persen = (nilai: number, maks: number) =>
  maks <= 0 ? 0 : Math.max(0, Math.min(100, Math.floor((nilai / maks) * 100)));

/**
 * Dua batang pita (T-008 §1.6): orang (n/minAkun) dan total belanja (totalGrup/minTotal, maks 100%).
 * Batang total tidak ada bila minimum belanja belum dikonfigurasi (tanpa angka buatan).
 */
export function batangProgres(s: SyaratGrup): Batang[] {
  const hasil: Batang[] = [
    {
      label: "Jumlah orang",
      nilai: Math.min(s.akunBerbarang, s.minAkun),
      maks: s.minAkun,
      persen: persen(s.akunBerbarang, s.minAkun),
      teks:
        s.akunBerbarang >= s.minAkun
          ? `${String(s.minAkun)} orang tercapai`
          : `${String(s.akunBerbarang)} dari ${String(s.minAkun)} orang`,
    },
  ];
  const total = formatRupiah(s.totalGrup);
  const min = s.minTotal === null ? null : formatRupiah(s.minTotal);
  if (s.minTotal !== null && s.minTotal > 0 && total !== null && min !== null) {
    const penuh = s.totalJenuh || s.totalGrup >= s.minTotal;
    hasil.push({
      label: "Total belanja grup",
      nilai: penuh ? s.minTotal : s.totalGrup,
      maks: s.minTotal,
      persen: penuh ? 100 : persen(s.totalGrup, s.minTotal),
      teks: penuh ? `${min} tercapai` : `${total} dari ${min}`,
    });
  }
  return hasil;
}
