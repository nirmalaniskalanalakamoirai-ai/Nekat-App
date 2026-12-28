// Teks H-11 Status pesanan (T-007 §5 H-11 "Teks status"). Nominal & jam dari server, hanya diformat.
import type { KodeStatusPesanan, LangkahPesanan, SlotDipindahPesanan } from "@nekat/shared";
import { jamWib, rupiah } from "../tagihan/format";

const HARI = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];
const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** "Sen, 14 Des" dari tanggal WIB `YYYY-MM-DD` (tanpa zona: tanggal kalender). */
export function tanggalSlot(tanggal: string): string {
  const [y, m, d] = tanggal.split("-").map(Number);
  if (!y || !m || !d) return tanggal;
  const t = new Date(Date.UTC(y, m - 1, d));
  return `${HARI[t.getUTCDay()] ?? ""}, ${String(d)} ${BULAN[m - 1] ?? ""}`;
}

/** "14 Des 09.30" (WIB) untuk garis waktu. */
export function waktuSingkat(iso: string): string {
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return "";
  const p = new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    day: "numeric",
    month: "short",
  }).format(t);
  return `${p} ${jamWib(iso)}`;
}

export const jamSlot = (mulai: string, selesai: string) =>
  `${mulai.replace(":", ".")}–${selesai.replace(":", ".")}`;

export interface KonteksTeksStatus {
  readonly kedaluwarsaPada: string | null;
  readonly cutOffPada: string;
  readonly kreditSaldoRp?: number;
  readonly namaDropPoint?: string | null;
}

/** Teks status satu baris (kartu daftar & status besar detail). */
export function teksStatus(s: KodeStatusPesanan, k: KonteksTeksStatus): string {
  const kredit =
    k.kreditSaldoRp && k.kreditSaldoRp > 0 ? ` · ${rupiah(k.kreditSaldoRp)} masuk Poin NEKAT` : "";
  switch (s) {
    case "MENGUMPULKAN":
      return `Grup masih mengumpulkan pesanan · tutup ${jamWib(k.cutOffPada)} WIB`;
    case "MENUNGGU_BAYAR":
      return k.kedaluwarsaPada
        ? `Bayar sebelum ${jamWib(k.kedaluwarsaPada)} WIB`
        : "Menunggu bayar";
    case "MENUNGGU_HOST":
      return "Tagihan dibayar host · menunggu pembayaran host";
    case "LUNAS":
      return `Sudah dibayar · grup tutup ${jamWib(k.cutOffPada)} WIB`;
    case "DIPERIKSA":
      return "Sedang kami periksa";
    case "DIKUNCI":
      return `Harga final dikunci · sedang disiapkan${kredit}`;
    case "GRUP_GAGAL":
      return "Grup tidak memenuhi syarat · pilih lanjut atau batal";
    case "DIKIRIM":
      return "Sedang diantar";
    case "SIAP_DIAMBIL":
      return k.namaDropPoint ? `Siap diambil di ${k.namaDropPoint}` : "Siap diambil";
    case "DITERIMA":
      return "Pesanan diterima";
    case "TIDAK_DITERIMA":
      return "Pesanan tidak diterima";
    case "DIKELUARKAN":
      return `Dikeluarkan dari grup${kredit}`;
    case "BATAL":
      return `Grup batal${kredit}`;
    case "TIDAK_KEBAGIAN_STOK":
      // BS-02: grup tetap jalan; peserta ini tidak kebagian stok sama sekali (A8).
      return `Tidak kebagian stok${kredit}`;
  }
}

/** Jenis chip status (bukan hanya warna: selalu berdampingan dengan teks, T-007 aksesibilitas). */
export function nadaStatus(s: KodeStatusPesanan): "success" | "warning" | "danger" | "group" | "" {
  if (s === "DITERIMA" || s === "LUNAS" || s === "DIKUNCI") return "success";
  if (s === "MENUNGGU_BAYAR" || s === "DIPERIKSA" || s === "GRUP_GAGAL") return "warning";
  if (
    s === "BATAL" ||
    s === "DIKELUARKAN" ||
    s === "TIDAK_DITERIMA" ||
    s === "TIDAK_KEBAGIAN_STOK"
  ) {
    return "danger";
  }
  if (s === "MENGUMPULKAN") return "group";
  return "";
}

export function labelLangkah(l: LangkahPesanan["kode"], status: KodeStatusPesanan): string {
  switch (l) {
    case "GRUP_DIBUAT":
      return "Grup dibuat";
    case "TAGIHAN_TERBIT":
      return "Tagihan terbit";
    case "DIBAYAR":
      return "Dibayar";
    case "DIKUNCI":
      return "Grup dikunci";
    case "DISIAPKAN":
      return "Disiapkan";
    case "DIANTAR":
      return "Diantar";
    case "SIAP_DIAMBIL":
      return "Siap diambil";
    case "DITERIMA":
      return "Diterima";
    case "BERHENTI":
      return status === "DIKELUARKAN"
        ? "Dikeluarkan dari grup"
        : status === "TIDAK_DITERIMA"
          ? "Tidak diterima"
          : status === "TIDAK_KEBAGIAN_STOK"
            ? "Tidak kebagian stok"
            : "Batal";
  }
}

export const T = {
  judul: "Pesanan",
  judulDetail: "Detail pesanan",
  memuat: "Memuat pesanan…",
  kosong: "Belum ada pesanan",
  kosongTab: "Tidak ada pesanan di sini.",
  mulaiBelanja: "Mulai belanja",
  gangguan: "Pesanan belum bisa dimuat. Coba lagi.",
  offline: "Kamu sedang offline. Data pesanan mungkin belum terbaru.",
  offlineGagal: "Kamu sedang offline. Sambungkan internet lalu coba lagi.",
  cobaLagi: "Coba lagi",
  tidakDitemukan: "Pesanan tidak ditemukan.",
  kembali: "Kembali ke daftar pesanan",
  tab: { BERJALAN: "Berjalan", SELESAI: "Selesai", BATAL: "Batal" },
  host: "Host",
  grup: "Belanja Bareng",
  total: "Total",
  dibayarHost: "Dibayar host",
  lihat: "Lihat detail",
  garisWaktu: "Garis waktu",
  barang: "Barang",
  belumAdaBarang: "Belum ada barang.",
  tersedia: (a: number, q: number) => `${String(a)} dari ${String(q)} tersedia`,
  dibatalkan: "Dibatalkan",
  rincianBayar: "Tagihan",
  bayarSekarang: "Bayar tagihan",
  lihatTagihan: "Lihat tagihan",
  lihatGrup: "Lihat grup",
  kreditSaldo: "Masuk Poin NEKAT",
  saldoDipakai: "Poin NEKAT dipakai",
  sisaBayar: "Sisa bayar",
  tagihanHost: "Tagihan grup ini dibayar host. Kamu tidak perlu membayar.",
  ambilDi: (dp: string) => `Ambil sendiri di ${dp}`,
  antarRumah: "Diantar ke alamatmu",
  jadwal: "Jadwal kirim",
  waktuTidakTercatat: "",
  statusTagihan: {
    DITERBITKAN: "Belum dibayar",
    LUNAS: "Lunas",
    KEDALUWARSA: "Kedaluwarsa",
    DIBATALKAN: "Dibatalkan",
    DIGANTI: "Diganti",
  } as const,
  bantuan: "Butuh bantuan? Hubungi CS NEKAT lewat menu Akun.",
} as const;

/**
 * T-067 (AG-09, WA-16 "Pilih tetap kirim atau batalkan di aplikasi"): teks kartu "Jadwal kirim dipindah".
 * Nominal & batas dari server, hanya diformat. Mode HOST: nominal tidak ditampilkan (K-32), dana ke saldo host.
 */
export function teksSlotDipindah(s: SlotDipindahPesanan): {
  readonly judul: string;
  readonly isi: string;
  readonly dana: string | null;
} {
  const dana =
    s.danaKembaliRp !== null
      ? `${rupiah(s.danaKembaliRp)} kembali ke Poin NEKAT kamu`
      : s.keSaldoHost
        ? "Dana bagianmu kembali ke saldo host grup"
        : null;
  if (s.dibatalkanPada) {
    return {
      judul: TS.judulDibatalkan,
      isi: `Kamu membatalkan pesanan ini pada ${waktuSingkat(s.dibatalkanPada)} WIB. Barang tidak dikirim.`,
      dana:
        s.danaKembaliRp !== null
          ? `${rupiah(s.danaKembaliRp)} sudah masuk Poin NEKAT kamu.`
          : s.keSaldoHost
            ? "Dana bagianmu sudah kembali ke saldo host grup."
            : null,
    };
  }
  if (s.bisaBatal) {
    return {
      judul: TS.judul,
      isi: `Jadwal kirim sebelumnya dibatalkan NEKAT. Harga tidak berubah. Pilih tetap kirim di jadwal baru, atau batalkan pesanan sebelum ${waktuSingkat(s.batasBatalPada)} WIB.`,
      dana: dana ? `Bila dibatalkan: ${dana}.` : null,
    };
  }
  return {
    judul: TS.judul,
    isi: `Jadwal kirim sebelumnya dibatalkan NEKAT. Harga tidak berubah. ${s.alasanTidakBisa ?? ""}`.trim(),
    dana: null,
  };
}

/** Teks kartu & dialog minta batal (T-067). */
export const TS = {
  judul: "Jadwal kirim dipindah",
  judulDibatalkan: "Pesanan kamu dibatalkan",
  tetapKirim: "Tetap kirim",
  tetapKirimInfo: "Pesananmu tetap dikirim di jadwal baru. Tidak perlu melakukan apa-apa.",
  batalkan: "Batalkan pesanan",
  konfirmasiJudul: "Batalkan pesanan ini?",
  konfirmasiIsi: "Pembatalan tidak bisa diurungkan. Barangmu tidak akan dikirim.",
  yaBatalkan: "Ya, batalkan",
  kembali: "Jangan batalkan",
  memproses: "Membatalkan…",
  berhasil: "Pesanan dibatalkan.",
  statusBatal: "Pesanan dibatalkan",
} as const;
