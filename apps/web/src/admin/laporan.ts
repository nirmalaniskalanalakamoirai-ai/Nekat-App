// Format & label panel "Laporan harian" (T-041). Fungsi murni (dites tanpa DOM). Tipe selaras
// `HitunganLaporanHarian` / `NominalLaporanHarian` di @nekat/domain (web tidak mengimpor domain).

export interface HitunganLaporanWeb {
  versi: number;
  tanggal: string;
  grup: {
    dibuka: number;
    ditutup: number;
    tercapai: number;
    lanjutSatuan: number;
    ditahan: number;
    batal: number;
    belumDievaluasi: number;
    batalPerAlasan: Record<string, number>;
    tingkatTercapaiBp: number | null;
    pesertaGrupTercapai: number;
  };
  pesanan: {
    tagihanLunas: number;
    pesananLunas: number;
    pembeliUnik: number;
    pesananSelesai: number;
  };
  repeat: {
    jendelaHari: number;
    dari: string;
    sampai: string;
    pembeli: number;
    pembeliBerulang: number;
    repeatRateBp: number | null;
  };
  kreditSaldo: Record<string, number>;
  /** v1 selalu BELUM_TERSEDIA; v2 (T-070, LH-03) TERSEDIA dengan hitungan tanpa Rupiah. */
  biayaKirimPerOrder: {
    status: string;
    alasan?: string;
    pesananLunas?: number;
    grupTercapai?: number;
    grupTanpaKuotasi?: number;
    penanggungan?: Record<string, number>;
  };
  operasional: {
    tinjauanTerbuka: Record<string, number>;
    tinjauanTerbukaTotal: number;
    grupDitahanTerbuka: number;
    outboxGagal: Record<string, number>;
    outboxGagalTotal: number;
    rekonsiliasi: { status: string; dicek: number; beda: number; galat: number };
    cekSaldo: { status: string; alasan: string };
  };
  wa: { grupTutup: number; pesanan: number; butirPerluTindakan: number; penerima: number };
}

export interface NominalLaporanWeb {
  versi: number;
  tagihanLunas: {
    totalRp: string;
    saldoDipakaiRp: string;
    ongkirDitagihRp: string;
    subsidiOngkirRp: string;
    biayaAdminRp: string;
  };
  kreditSaldoRp: Record<string, string>;
  biayaKirimPerOrder: {
    status: string;
    alasan?: string;
    biayaKirimRp?: string;
    perOrderRp?: string | null;
    penanggunganOngkirRp?: Record<string, string>;
    penanggunganTotalRp?: string;
  };
}

export interface RingkasLaporanWeb {
  tanggal: string;
  versi: number;
  hitungan: HitunganLaporanWeb;
  penerimaWa: number;
  kirimUlangKe: number;
  dibuatPada: string;
}

const fmtAngka = new Intl.NumberFormat("id-ID");

/** 4615 bp → "46,15%"; null (penyebut 0) → "—" (bukan 0%). */
export function persenBp(bp: number | null): string {
  if (bp === null) return "—";
  const utuh = Math.floor(bp / 100);
  const sisa = String(bp % 100).padStart(2, "0");
  return `${fmtAngka.format(utuh)},${sisa}%`;
}

export const angka = (n: number) => fmtAngka.format(n);

/** Rupiah string desimal (BigInt, tanpa float) → "Rp9.007.199.254.740.993". */
export function rupiahTeks(s: string): string {
  if (!/^-?\d+$/.test(s)) return "—";
  const neg = s.startsWith("-");
  const d = neg ? s.slice(1) : s;
  return `${neg ? "−" : ""}Rp${d.replace(/\B(?=(\d{3})+(?!\d))/g, ".")}`;
}

/** Jumlah Rupiah string (BigInt). */
export function jumlahRupiah(nilai: readonly string[]): string {
  return nilai.reduce((a, b) => a + BigInt(b), 0n).toString();
}

const BULAN = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];
const HARI = ["Minggu", "Senin", "Selasa", "Rabu", "Kamis", "Jumat", "Sabtu"];

/** "2026-12-19" → "Sabtu, 19 Desember 2026" (tanggal kalender WIB, tanpa geser zona). */
export function tanggalPanjang(t: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (!m) return t;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${HARI[d.getUTCDay()] ?? ""}, ${String(d.getUTCDate())} ${BULAN[d.getUTCMonth()] ?? ""} ${String(d.getUTCFullYear())}`;
}

const HARI_PENDEK = ["Min", "Sen", "Sel", "Rab", "Kam", "Jum", "Sab"];
const BULAN_PENDEK = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "Mei",
  "Jun",
  "Jul",
  "Agu",
  "Sep",
  "Okt",
  "Nov",
  "Des",
];

/** "2026-12-19" → "Sab, 19 Des 2026" (kolom riwayat). */
export function tanggalPendek(t: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (!m) return t;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${HARI_PENDEK[d.getUTCDay()] ?? ""}, ${String(d.getUTCDate())} ${BULAN_PENDEK[d.getUTCMonth()] ?? ""} ${String(d.getUTCFullYear())}`;
}

export const LABEL_REKON: Record<string, string> = {
  SELESAI: "Selesai",
  BELUM_SELESAI: "Belum selesai",
  TIDAK_ADA: "Belum berjalan",
};

export const LABEL_KREDIT: Record<string, string> = {
  REFUND: "Refund ke saldo",
  REFUND_ONGKIR: "Refund ongkir",
  SELISIH_HARGA: "Selisih harga",
  SALDO_BALIK: "Saldo kembali (tagihan kedaluwarsa)",
  BAYAR_TERLAMBAT: "Bayar terlambat",
};

/**
 * Biaya kirim v2 berasal dari kuotasi tarif armada saat tagihan terbit (PK-14), BUKAN biaya armada aktual (belum
 * dicatat) → selalu dilabeli estimasi.
 */
export const LABEL_BIAYA_KIRIM_ESTIMASI = "Estimasi biaya kirim per order";

/** Snapshot v1 (dan v2 tanpa sumber) → BELUM_TERSEDIA; hanya status TERSEDIA yang menampilkan angka. */
export function biayaKirimTersedia(h: {
  biayaKirimPerOrder?: { status?: unknown } | null;
}): boolean {
  return h.biayaKirimPerOrder?.status === "TERSEDIA";
}

/** Alasan penanggungan ongkir oleh NEKAT (O-13, ongkir-slot §2.1). */
export const LABEL_PENANGGUNGAN: Record<string, string> = {
  PESERTA_DIKELUARKAN: "Bagian ongkir anggota yang dikeluarkan",
  ALOKASI_PARSIAL: "Ongkir anggota yang tidak kebagian stok",
  GRATIS_ONGKIR: "Subsidi gratis ongkir",
  PECAHAN_DIBUANG: "Pecahan rupiah dibuang",
  ARMADA_AKTUAL_LEBIH_MAHAL: "Armada aktual lebih mahal",
  ANTAR_GAGAL: "Antar gagal",
};

export const LABEL_ALASAN_BATAL: Record<string, string> = {
  KURANG_AKUN_LUNAS: "Kurang dari 3 akun lunas",
  TAGIHAN_TIDAK_TERBIT: "Tagihan tidak terbit",
  DIBATALKAN_HOST: "Dibatalkan host",
  DIBATALKAN_ADMIN: "Dibatalkan admin",
  TERBIT_OTOMATIS_GAGAL: "Terbit otomatis gagal",
  SYARAT_GRUP_TIDAK_TERPENUHI: "Syarat grup tidak terpenuhi di batas terbit",
  TIDAK_ADA_HOST_AKTIF: "Tidak ada host aktif",
  DITAHAN_KEDALUWARSA: "Batas tahan habis",
  SLOT_DIBATALKAN: "Jadwal kirim dibatalkan",
  TANPA_ALASAN: "Tanpa alasan tercatat",
};

/** Label kode (fallback: kode apa adanya dengan spasi). */
export const label = (peta: Record<string, string>, kode: string) =>
  peta[kode] ?? kode.replace(/_/g, " ").toLowerCase();

/** Rentang bawaan unduhan: 30 hari terakhir sampai tanggal laporan terbaru. */
export function rentangBawaan(terbaru: string | null): { dari: string; sampai: string } | null {
  if (!terbaru || !/^\d{4}-\d{2}-\d{2}$/.test(terbaru)) return null;
  const akhir = Date.parse(`${terbaru}T00:00:00Z`);
  return {
    dari: new Date(akhir - 29 * 86_400_000).toISOString().slice(0, 10),
    sampai: terbaru,
  };
}
