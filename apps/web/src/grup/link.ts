// Link undangan grup & pesan ajakan WhatsApp (T-024, T-008 §4.5). Fungsi murni: tanpa DOM, mudah dites.
// Aturan: tanpa nominal Rupiah, tanpa nama/HP anggota, tanpa kata "Mitra"/"drop point" (R2, TC-UI-46).
// Domain TIDAK di-hardcode (keputusan #6): base URL dari `VITE_BASE_URL_PUBLIK`, cadangan `location.origin`.
import { POLA_KODE_GRUP, pathGrup } from "./kode";

/**
 * Base URL publik untuk link undangan. `mentah` = nilai env (boleh kosong). Hanya http(s), tanpa
 * kredensial/query/fragment; garis miring di akhir dibuang. Nilai tidak sah → cadangan `asal`
 * (origin halaman yang sedang dibuka).
 */
export function baseUrlPublik(mentah: string | undefined, asal: string): string {
  const v = mentah?.trim();
  if (v) {
    try {
      const u = new URL(v);
      const sah =
        (u.protocol === "https:" || u.protocol === "http:") &&
        u.username === "" &&
        u.password === "" &&
        u.search === "" &&
        u.hash === "";
      if (sah) return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
    } catch {
      // jatuh ke cadangan
    }
  }
  return asal.replace(/\/+$/, "");
}

/**
 * `pathLink` server yang diterima: `/g/KODE`, opsional `?ref=` opaque (atribusi F-22, dibuat server;
 * klien tidak membuat/mengubah ref, T-008 §4.3). Bentuk lain diabaikan.
 */
const POLA_PATH_LINK = /^\/g\/[A-HJ-NP-Z2-9]{6}(\?ref=[A-Za-z0-9_-]{1,64})?$/;

/**
 * Link lengkap `{BASE_URL}/g/{KODE}`. `pathLink` dari server dipakai bila bentuknya sah (`/g/XXXXXX`);
 * selain itu link disusun dari kode. Kode yang tidak sah → null (tombol bagikan disembunyikan).
 */
export function linkGrup(base: string, kode: string, pathLink?: string | null): string | null {
  if (!POLA_KODE_GRUP.test(kode)) return null;
  const path =
    typeof pathLink === "string" && POLA_PATH_LINK.test(pathLink) && pathLink.slice(3, 9) === kode
      ? pathLink
      : pathGrup(kode);
  return `${base}${path}`;
}

export interface SyaratAjakan {
  readonly kurangAkun: number;
  /** null = minimum belanja belum dikonfigurasi / tidak diketahui (bukan anggota). */
  readonly kurangRupiah: number | null;
  readonly terpenuhi: boolean;
}

export interface SlotAjakan {
  /** WIB `YYYY-MM-DD`. */
  readonly tanggal: string;
  /** WIB `HH:MM[:SS]`. */
  readonly mulai: string;
  readonly selesai: string;
  /** ISO UTC. */
  readonly cutOffPada: string;
}

export function barisStatusAjakan(s: SyaratAjakan): string {
  if (s.terpenuhi) return "Harga Belanja Bareng sudah berlaku. Masih bisa ikut sebelum grup tutup.";
  if (s.kurangAkun > 0)
    return `Kurang ${String(s.kurangAkun)} orang lagi biar semua dapat Harga Belanja Bareng.`;
  return "Grup sudah terbuka, tinggal tambah belanja sedikit lagi biar dapat Harga Belanja Bareng.";
}

const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];
const HARI = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];
const WIB_MS = 7 * 60 * 60 * 1000;

/** Tanggal WIB `YYYY-MM-DD` dari waktu epoch (WIB = UTC+7, tanpa DST). */
export function tanggalWib(ms: number): string {
  return new Date(ms + WIB_MS).toISOString().slice(0, 10);
}

/** "hari ini" / "besok" / "Kamis, 28 Nov" relatif terhadap `sekarangMs`. */
export function hariRelatif(tanggal: string, sekarangMs: number): string {
  const hariIni = tanggalWib(sekarangMs);
  const besok = tanggalWib(sekarangMs + 24 * 60 * 60 * 1000);
  if (tanggal === hariIni) return "hari ini";
  if (tanggal === besok) return "besok";
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(tanggal);
  if (!m) return tanggal;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${HARI[d.getUTCDay()] ?? ""}, ${String(d.getUTCDate())} ${BULAN[d.getUTCMonth()] ?? ""}`;
}

/** `HH:MM[:SS]` → `HH.MM` (gaya jam Indonesia). */
export function jamSlot(jam: string): string {
  const m = /^(\d{2}):(\d{2})/.exec(jam);
  return m ? `${m[1] ?? ""}.${m[2] ?? ""}` : jam;
}

/** Jam WIB `HH.MM` dari ISO UTC. */
export function jamWibDariIso(iso: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  return new Date(t + WIB_MS).toISOString().slice(11, 16).replace(":", ".");
}

/** Isi pesan ajakan TANPA link (link ditambahkan sekali saat kirim, T-008 §4.5). */
export function teksAjakan(syarat: SyaratAjakan, slot: SlotAjakan, sekarangMs: number): string {
  const cutOff = Date.parse(slot.cutOffPada);
  const tutup = Number.isNaN(cutOff)
    ? null
    : `${hariRelatif(tanggalWib(cutOff), sekarangMs)} ${jamWibDariIso(slot.cutOffPada)} WIB`;
  const kirim = `${hariRelatif(slot.tanggal, sekarangMs)} ${jamSlot(slot.mulai)}–${jamSlot(slot.selesai)} WIB`;
  return [
    "Yuk ikut Belanja Bareng di NEKAT!",
    barisStatusAjakan(syarat),
    tutup ? `Grup tutup ${tutup}, dikirim ${kirim}.` : `Dikirim ${kirim}.`,
    "Gabung dulu tanpa bayar, bayar setelah tagihan terbit.",
  ].join("\n");
}

/** Teks akhir: isi pesan (boleh diubah/dikosongkan) + link TEPAT SATU KALI di baris terakhir. */
export function teksAkhir(isi: string, link: string): string {
  // Link yang diketik ulang pengguna di isi dibuang agar link muncul tepat sekali (TC-UI-48).
  const bersih = isi.split(link).join("").trimEnd();
  return bersih ? `${bersih}\n${link}` : link;
}

/** URL WhatsApp `https://wa.me/?text=…` (tanpa nomor tujuan; pengguna memilih kontak). */
export function urlWhatsApp(isi: string, link: string): string {
  return `https://wa.me/?text=${encodeURIComponent(teksAkhir(isi, link))}`;
}

/** Data Web Share API: link hanya di `url`, tidak di `text` (TC-UI-49). */
export function dataBagikan(
  isi: string,
  link: string,
): { title: string; text: string; url: string } {
  return { title: "Belanja Bareng NEKAT", text: isi.split(link).join("").trim(), url: link };
}
