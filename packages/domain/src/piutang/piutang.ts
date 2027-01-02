// Ledger piutang tempo (T-087, E0). Fungsi murni: jenis jurnal, akun buku, matriks pasangan, penurun kunci
// idempotensi, rencana pembagian (piutang / saldo / tampungan), jatuh tempo, label Bahasa Indonesia.
// Sumber: docs/spec/T-086-tempo.md §2 (E0), §2.2.2 (cari kunci dulu), §3.5 (jatuh tempo), §6.2 (refund).
//
// Piutang adalah buku besar berpasangan sendiri, BUKAN saldo negatif: saldo pengguna tetap ≥ 0
// (pembayaran.md §3 butir 2). Semua nominal = rupiah integer > 0, tanpa pembulatan. Tidak ada angka bisnis di
// modul ini (limit, plafon, jangka waktu = konfigurasi kosong yang diisi pemilik, F2-29).

import { isRupiah, keRupiah, type Rupiah } from "@nekat/shared";
import { identitasKredit, uuidKanonik, type SumberKredit } from "../saldo/ledger.js";

/** Akun buku (kategori pencatatan internal, bukan akun pengguna). Sama dengan CHECK `entri_piutang_akun_buku`. */
export const AKUN_BUKU = [
  "PIUTANG_TEMPO",
  "PENJUALAN_TEMPO",
  "KLIRING_GATEWAY",
  "SALDO_PELANGGAN",
  "PENGURANGAN_PENJUALAN",
  "BEBAN_HAPUS_BUKU",
  "PEMULIHAN_HAPUS_BUKU",
  "TAMPUNGAN_TINJAUAN",
] as const;
export type AkunBuku = (typeof AKUN_BUKU)[number];

/** Jenis jurnal (§2.2). Sama dengan CHECK `jurnal_piutang_jenis`. */
export const JENIS_JURNAL_PIUTANG = [
  "TERBIT",
  "BAYAR_GATEWAY",
  "TAMPUNG",
  "PENGURANGAN",
  "BAYAR_SALDO",
  "HAPUS_BUKU",
  "LEPAS_TAMPUNGAN",
] as const;
export type JenisJurnalPiutang = (typeof JENIS_JURNAL_PIUTANG)[number];

/**
 * Jenis yang sudah diterima fungsi posting DB di E0 (T-087). Sisanya ditolak `JENIS_BELUM_AKTIF` sampai
 * T-088a (BAYAR_SALDO) / T-088b (HAPUS_BUKU, LEPAS_TAMPUNGAN) mengaktifkannya bersama validasi sumbernya.
 */
export const JENIS_JURNAL_AKTIF_E0: readonly JenisJurnalPiutang[] = [
  "TERBIT",
  "BAYAR_GATEWAY",
  "TAMPUNG",
  "PENGURANGAN",
];

export const STATUS_PIUTANG = ["TERBUKA", "LUNAS", "DIHAPUSBUKUKAN"] as const;
export type StatusPiutang = (typeof STATUS_PIUTANG)[number];

export type ArahEntri = "D" | "K";

export interface EntriRencana {
  readonly akunBuku: AkunBuku;
  readonly arah: ArahEntri;
  readonly jumlahRp: Rupiah;
  /** Wajib tepat untuk SALDO_PELANGGAN (pasangan satu-satu di `ledger_saldo`). */
  readonly kunciLedgerSaldo?: string;
}

export type KodeGalatPiutang =
  | "PASANGAN_TIDAK_SAH"
  | "TIDAK_SEIMBANG"
  | "NOMINAL_TIDAK_VALID"
  | "JENIS_BELUM_AKTIF"
  | "ID_TIDAK_VALID"
  | "KUNCI_BENTROK"
  | "SUMBER_TIDAK_SESUAI"
  | "MELEBIHI_DIBAYAR"
  | "PENGEMBALIAN_TIDAK_KONSISTEN"
  | "TEMPO_ANGKA_BELUM_DIATUR";

export class GalatPiutang extends Error {
  constructor(
    readonly kode: KodeGalatPiutang,
    pesan: string,
  ) {
    // Pesan tanpa nilai masukan mentah; id internal boleh.
    super(pesan);
    this.name = "GalatPiutang";
  }
}

// ---- Matriks pasangan (§2.2, daftar putih) ----

interface AturanPasangan {
  /** Tepat satu entri debit, akun ini. */
  readonly debit: AkunBuku;
  /** Akun kredit yang boleh muncul (masing-masing paling banyak sekali). */
  readonly kredit: readonly AkunBuku[];
  /** Kelompok yang saling eksklusif: paling banyak satu anggota kelompok yang muncul. */
  readonly salahSatu?: readonly (readonly AkunBuku[])[];
  /** Akun kredit yang wajib ada. */
  readonly wajib?: readonly AkunBuku[];
}

const SALDO_ATAU_TAMPUNGAN: readonly AkunBuku[] = ["SALDO_PELANGGAN", "TAMPUNGAN_TINJAUAN"];

/** Daftar putih pasangan per jenis. Fungsi posting DB (`posting_jurnal_piutang`) menegakkan aturan yang sama. */
export const PASANGAN_JURNAL: Readonly<Record<JenisJurnalPiutang, AturanPasangan>> = {
  TERBIT: { debit: "PIUTANG_TEMPO", kredit: ["PENJUALAN_TEMPO"], wajib: ["PENJUALAN_TEMPO"] },
  BAYAR_GATEWAY: {
    debit: "KLIRING_GATEWAY",
    kredit: ["PIUTANG_TEMPO", ...SALDO_ATAU_TAMPUNGAN],
    salahSatu: [SALDO_ATAU_TAMPUNGAN],
  },
  TAMPUNG: {
    debit: "KLIRING_GATEWAY",
    kredit: ["TAMPUNGAN_TINJAUAN"],
    wajib: ["TAMPUNGAN_TINJAUAN"],
  },
  PENGURANGAN: {
    debit: "PENGURANGAN_PENJUALAN",
    kredit: ["PIUTANG_TEMPO", ...SALDO_ATAU_TAMPUNGAN],
    salahSatu: [SALDO_ATAU_TAMPUNGAN],
  },
  BAYAR_SALDO: { debit: "SALDO_PELANGGAN", kredit: ["PIUTANG_TEMPO"], wajib: ["PIUTANG_TEMPO"] },
  HAPUS_BUKU: { debit: "BEBAN_HAPUS_BUKU", kredit: ["PIUTANG_TEMPO"], wajib: ["PIUTANG_TEMPO"] },
  LEPAS_TAMPUNGAN: {
    debit: "TAMPUNGAN_TINJAUAN",
    kredit: ["PIUTANG_TEMPO", "SALDO_PELANGGAN", "PEMULIHAN_HAPUS_BUKU"],
  },
};

function jumlahSah(n: number): Rupiah {
  if (!isRupiah(n) || n === 0) {
    throw new GalatPiutang("NOMINAL_TIDAK_VALID", "Nominal entri harus bilangan bulat rupiah > 0");
  }
  return n;
}

/**
 * Validasi bentuk satu jurnal: pasangan sesuai daftar putih, ≥ 2 entri, nominal > 0, Σ D = Σ K, dan
 * `kunciLedgerSaldo` tepat untuk SALDO_PELANGGAN. Tidak memeriksa sumber (itu tugas fungsi posting DB).
 */
export function validasiJurnal(jenis: string, entri: readonly EntriRencana[]): void {
  if (!(JENIS_JURNAL_PIUTANG as readonly string[]).includes(jenis)) {
    throw new GalatPiutang("PASANGAN_TIDAK_SAH", "Jenis jurnal tidak dikenal");
  }
  const aturan = PASANGAN_JURNAL[jenis as JenisJurnalPiutang];
  if (entri.length < 2) throw new GalatPiutang("PASANGAN_TIDAK_SAH", "Jurnal wajib ≥ 2 entri");
  let d = 0;
  let k = 0;
  const debit: AkunBuku[] = [];
  const kredit: AkunBuku[] = [];
  for (const e of entri) {
    if (!(AKUN_BUKU as readonly string[]).includes(e.akunBuku)) {
      throw new GalatPiutang("PASANGAN_TIDAK_SAH", "Akun buku tidak dikenal");
    }
    const arah: string = e.arah; // data bisa dari luar TypeScript
    if (arah !== "D" && arah !== "K") {
      throw new GalatPiutang("PASANGAN_TIDAK_SAH", "Arah entri harus D atau K");
    }
    const n = jumlahSah(e.jumlahRp);
    const saldo = e.akunBuku === "SALDO_PELANGGAN";
    const adaKunci = e.kunciLedgerSaldo !== undefined && e.kunciLedgerSaldo !== "";
    if (saldo !== adaKunci) {
      throw new GalatPiutang(
        "PASANGAN_TIDAK_SAH",
        "kunci ledger saldo wajib tepat untuk entri SALDO_PELANGGAN",
      );
    }
    if (e.arah === "D") {
      d += n;
      debit.push(e.akunBuku);
    } else {
      k += n;
      kredit.push(e.akunBuku);
    }
  }
  if (debit.length !== 1 || debit[0] !== aturan.debit) {
    throw new GalatPiutang("PASANGAN_TIDAK_SAH", "Sisi debit tidak sesuai jenis jurnal");
  }
  if (kredit.length === 0 || new Set(kredit).size !== kredit.length) {
    throw new GalatPiutang("PASANGAN_TIDAK_SAH", "Sisi kredit kosong atau akun berulang");
  }
  if (kredit.some((a) => !aturan.kredit.includes(a))) {
    throw new GalatPiutang("PASANGAN_TIDAK_SAH", "Akun kredit tidak sah untuk jenis jurnal");
  }
  for (const g of aturan.salahSatu ?? []) {
    if (kredit.filter((a) => g.includes(a)).length > 1) {
      throw new GalatPiutang("PASANGAN_TIDAK_SAH", "Kredit saldo dan tampungan saling eksklusif");
    }
  }
  for (const w of aturan.wajib ?? []) {
    if (!kredit.includes(w)) {
      throw new GalatPiutang("PASANGAN_TIDAK_SAH", "Akun kredit wajib tidak ada");
    }
  }
  if (!Number.isSafeInteger(d) || d !== k) {
    throw new GalatPiutang("TIDAK_SEIMBANG", "Σ debit harus sama dengan Σ kredit");
  }
}

// ---- Kunci idempotensi (dari identitas sumber, tidak pernah nomor urut; §2.2) ----

export const kunciPiutangTerbit = (invoiceId: string) => `piutang-terbit:${uuidKanonik(invoiceId)}`;
export const kunciPiutangBayar = (pembayaranId: string) =>
  `piutang-bayar:${uuidKanonik(pembayaranId)}`;
export const kunciPiutangTampung = (pembayaranId: string) =>
  `piutang-tampung:${uuidKanonik(pembayaranId)}`;
export const kunciPiutangSaldo = (permintaanId: string) =>
  `piutang-saldo:${uuidKanonik(permintaanId)}`;
export const kunciPiutangHapus = (pengajuanId: string) =>
  `piutang-hapus:${uuidKanonik(pengajuanId)}`;
export const kunciPiutangLepas = (pengajuanId: string) =>
  `piutang-lepas:${uuidKanonik(pengajuanId)}`;
/** Kunci `ledger_saldo` kelebihan bayar tempo (`KELEBIHAN_TEMPO`). */
export const kunciKelebihanTempo = (pembayaranId: string) =>
  `kelebihan-tempo:${uuidKanonik(pembayaranId)}`;

/** Sumber refund yang boleh menjadi jurnal PENGURANGAN (tagihan tempo = pesanan individu, §6.1/§6.2). */
export type SumberPengurangan = Extract<
  SumberKredit,
  { jenis: "REFUND" } | { jenis: "REFUND_ONGKIR" }
>;

/**
 * `piutang-kurang:{kunci refund asli}`. Kunci asli diturunkan penurun kunci SAL (`identitasKredit`), jadi
 * bentuknya selalu kanonik dan sama persis dengan kunci `ledger_saldo` pasangannya (§2.2.2 butir 4).
 */
export function kunciPiutangKurang(sumber: SumberPengurangan): string {
  return `piutang-kurang:${identitasKredit(sumber).kunciIdempotensi}`;
}

// ---- Rencana pembagian ----

const besaran = (n: number, label: string): number => {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new GalatPiutang("NOMINAL_TIDAK_VALID", `${label} harus bilangan bulat ≥ 0`);
  }
  return n;
};

export interface RencanaPembayaran {
  readonly kePiutang: Rupiah;
  readonly keSaldo: Rupiah;
  readonly keTampungan: Rupiah;
}

/**
 * Pembagian uang pelunasan gateway (§4.3): `kePiutang = min(sisa, jumlah)`, kelebihan ke saldo bila akun pembayar
 * AKTIF, selain itu ke tampungan tinjauan (B6). Tidak ada nilai negatif.
 */
export function rencanaPembayaran(
  sisaRp: number,
  jumlahRp: number,
  akunAktif: boolean,
): RencanaPembayaran {
  const sisa = besaran(sisaRp, "Sisa piutang");
  const jumlah = jumlahSah(jumlahRp);
  const kePiutang = Math.min(sisa, jumlah);
  const lebih = jumlah - kePiutang;
  return {
    kePiutang: keRupiah(kePiutang),
    keSaldo: keRupiah(akunAktif ? lebih : 0),
    keTampungan: keRupiah(akunAktif ? 0 : lebih),
  };
}

export interface RencanaPengurangan extends RencanaPembayaran {
  /** > 0 hanya bila data tidak konsisten → pemanggil rollback + tinjauan TEMPO_REFUND_DITAHAN (§6.2 langkah 4). */
  readonly ditahan: Rupiah;
}

/**
 * Pembagian refund `R` atas tagihan tempo (§6.2 langkah 3): kurangi piutang dulu (`O` = sisa), sisanya kembali
 * dibatasi yang sudah dibayar dan belum dikembalikan (`P − D`, F2-26). `kePiutang + kembali + ditahan = R`.
 */
export function rencanaPengurangan(
  sisaRp: number,
  dibayarRp: number,
  dikembalikanRp: number,
  refundRp: number,
  akunAktif: boolean,
): RencanaPengurangan {
  const o = besaran(sisaRp, "Sisa piutang");
  const p = besaran(dibayarRp, "Dibayar");
  const d = besaran(dikembalikanRp, "Dikembalikan");
  const r = jumlahSah(refundRp);
  const kePiutang = Math.min(r, o);
  const kembali = Math.min(r - kePiutang, Math.max(0, p - d));
  const ditahan = r - kePiutang - kembali;
  return {
    kePiutang: keRupiah(kePiutang),
    keSaldo: keRupiah(akunAktif ? kembali : 0),
    keTampungan: keRupiah(akunAktif ? 0 : kembali),
    ditahan: keRupiah(ditahan),
  };
}

// ---- Jatuh tempo (§3.5) ----

const HARI_MS = 86_400_000;
/** Batas teknis jangka tempo (hari), sama dengan validasi fungsi posting DB (1..9999). Bukan angka bisnis. */
export const JANGKA_HARI_MAKS = 9_999;
/** WIB = UTC+7 tanpa musim panas. */
const WIB_MS = 7 * 3_600_000;

/**
 * `jatuh_tempo_pada` = awal hari (00:00 WIB, eksklusif) SETELAH tanggal kalender WIB `tanggal(terbit) + jangka`.
 * Terbit 30 Des 23:59 WIB, jangka 7 → tanggal 6 Jan → jatuh tempo 7 Jan 00:00 WIB. Fungsi posting DB menghitung
 * hal yang sama dari `invoice.diterbitkan_pada` (tidak percaya pemanggil); tes paritas di @nekat/db.
 */
export function hitungJatuhTempo(diterbitkanPada: Date, jangkaHari: number): Date {
  const t = diterbitkanPada.getTime();
  if (!Number.isFinite(t)) throw new GalatPiutang("ID_TIDAK_VALID", "Waktu terbit tidak sah");
  if (!Number.isSafeInteger(jangkaHari) || jangkaHari <= 0 || jangkaHari > JANGKA_HARI_MAKS) {
    throw new GalatPiutang("TEMPO_ANGKA_BELUM_DIATUR", "Jangka tempo harus bilangan bulat > 0");
  }
  const hariWib = Math.floor((t + WIB_MS) / HARI_MS);
  return new Date((hariWib + jangkaHari + 1) * HARI_MS - WIB_MS);
}

// ---- Label (bahasa pengguna/admin) ----

export const LABEL_JENIS_JURNAL_PIUTANG: Readonly<Record<JenisJurnalPiutang, string>> = {
  TERBIT: "Tagihan tempo terbit",
  BAYAR_GATEWAY: "Pelunasan lewat QRIS/VA",
  TAMPUNG: "Pembayaran ditahan untuk ditinjau",
  PENGURANGAN: "Pengurangan tagihan (pengembalian)",
  BAYAR_SALDO: "Pelunasan dengan saldo",
  HAPUS_BUKU: "Hapus buku",
  LEPAS_TAMPUNGAN: "Pelepasan dana yang ditahan",
};

export const LABEL_AKUN_BUKU: Readonly<Record<AkunBuku, string>> = {
  PIUTANG_TEMPO: "Piutang tempo",
  PENJUALAN_TEMPO: "Penjualan tempo",
  KLIRING_GATEWAY: "Kliring gateway",
  SALDO_PELANGGAN: "Saldo pelanggan",
  PENGURANGAN_PENJUALAN: "Pengurangan penjualan",
  BEBAN_HAPUS_BUKU: "Beban hapus buku",
  PEMULIHAN_HAPUS_BUKU: "Pemulihan hapus buku",
  TAMPUNGAN_TINJAUAN: "Tampungan tinjauan",
};

export const LABEL_STATUS_PIUTANG: Readonly<Record<StatusPiutang, string>> = {
  TERBUKA: "Belum lunas",
  LUNAS: "Lunas",
  DIHAPUSBUKUKAN: "Dihapus buku",
};
