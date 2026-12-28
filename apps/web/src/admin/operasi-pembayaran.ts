// Klien & logika murni panel operasi pembayaran (T-065; API `apps/api/src/admin/rute-operasi-pembayaran.ts`,
// docs/spec/T-065-operasi-pembayaran.md). Server menegakkan SEMUA aturan (izin, TOTP sekali pakai, versi, alasan,
// four-eyes, nominal dari GET Xendit); fungsi di sini hanya tipe, label, dan teks penjelasan.
// Web tidak boleh mengimpor @nekat/domain (ADR-0001 §3.1).
import { minta } from "./api";
import { rupiahDariIsian } from "./cod-pesanan";

export type TindakanPengajuan = "TERIMA_NOMINAL" | "KEMBALIKAN_KE_SALDO" | "LEPAS_DANA";
export type KelompokOperasi = "TUTUP_TAGIHAN" | "LEPAS_DANA";

export interface PengajuanWeb {
  id: string;
  tindakan: TindakanPengajuan;
  jumlahRp: number;
  status: string;
  diajukanOlehNama: string | null;
  /** true bila admin sesi ini yang mengajukan (server tidak mengirim id pengaju). */
  diajukanOlehSaya: boolean;
  diajukanPada: string;
  alasanAjukan: string;
  diputusOlehNama: string | null;
  diputusPada: string | null;
  alasanPutus: string | null;
}

export interface RencanaWeb {
  boleh: boolean;
  jumlahSaldoRp: number | null;
  alasanTidakBoleh: string | null;
}

export interface DetailOperasiWeb {
  tinjauan: { id: string; jenis: string; status: string; versi: string; dibuatPada: string };
  kelompok: KelompokOperasi;
  invoice: {
    id: string;
    nomor: string;
    status: string;
    jenisPesanan: string;
    totalRp: number;
    sisaBayarRp: number;
    kedaluwarsaPada: string | null;
    grup: { id: string; kode: string; status: string } | null;
  } | null;
  pembayaran: {
    id: string;
    status: string;
    metode: string;
    jumlahRp: number;
    paidAt: string | null;
  } | null;
  nominal: { jumlahDbRp: number; jumlahGatewayRp: number; mataUang: string } | null;
  dana: {
    sumber: "GRUP_BATAL" | "BAYAR_TERLAMBAT" | "SALDO_BALIK" | "CUTOFF";
    jumlahRp: number;
  } | null;
  statusAkunPembayar: string | null;
  rencana: Partial<Record<TindakanPengajuan, RencanaWeb>>;
  pengajuan: PengajuanWeb[];
  menunggu: PengajuanWeb | null;
  bolehAjukan: boolean;
  bolehPutuskan: boolean;
}

export interface HasilOperasiWeb {
  pengajuanId: string;
  status: string;
  versi: string;
  jumlahSaldoRp: number;
  statusTinjauan: string;
  statusInvoice?: string;
  statusPembayaran?: string;
}

interface Dasar {
  versiSebelum: string;
  alasan: string;
  kodeTotp: string;
}

const enc = encodeURIComponent;

export const apiOperasi = {
  detail: (tinjauanId: string) =>
    minta<DetailOperasiWeb>("GET", `/tinjauan/${enc(tinjauanId)}/operasi`),
  ajukanTutup: (
    tinjauanId: string,
    d: Dasar & { tindakan: Exclude<TindakanPengajuan, "LEPAS_DANA">; jumlahDiterimaRp: number },
  ) => minta<HasilOperasiWeb>("POST", `/tinjauan/${enc(tinjauanId)}/tutup-tagihan`, d),
  ajukanLepas: (tinjauanId: string, d: Dasar) =>
    minta<HasilOperasiWeb>("POST", `/tinjauan/${enc(tinjauanId)}/lepas-dana`, d),
  putuskan: (
    tinjauanId: string,
    kelompok: KelompokOperasi,
    d: Dasar & { pengajuanId: string; setuju: boolean },
  ) =>
    minta<HasilOperasiWeb>(
      "POST",
      `/tinjauan/${enc(tinjauanId)}/${kelompok === "LEPAS_DANA" ? "lepas-dana" : "tutup-tagihan"}/putuskan`,
      d,
    ),
};

export const LABEL_TINDAKAN: Record<TindakanPengajuan, string> = {
  TERIMA_NOMINAL: "Terima nominal (lunasi tagihan)",
  KEMBALIKAN_KE_SALDO: "Kembalikan seluruh dana ke Poin NEKAT",
  LEPAS_DANA: "Lepas dana ditahan ke Poin NEKAT",
};

export const LABEL_SUMBER_DANA: Record<string, string> = {
  GRUP_BATAL: "Refund grup batal",
  BAYAR_TERLAMBAT: "Pembayaran terlambat",
  SALDO_BALIK: "Poin kembali dari tagihan yang berakhir",
  CUTOFF: "Selisih harga & refund saat grup dikunci (akun tidak aktif)",
};

export const LABEL_STATUS_PENGAJUAN: Record<string, string> = {
  MENUNGGU_PERSETUJUAN: "Menunggu persetujuan",
  DISETUJUI: "Disetujui",
  DITOLAK: "Ditolak",
};

/** Penjelasan efek satu tindakan untuk panel (nominal dari server). */
export function penjelasanTindakan(t: TindakanPengajuan, jumlahSaldoRp: number | null): string {
  const rp =
    jumlahSaldoRp === null ? "—" : `Rp${new Intl.NumberFormat("id-ID").format(jumlahSaldoRp)}`;
  switch (t) {
    case "TERIMA_NOMINAL":
      return jumlahSaldoRp === 0
        ? "Pembayaran & tagihan menjadi lunas. Tidak ada kelebihan bayar."
        : `Pembayaran & tagihan menjadi lunas. Kelebihan bayar ${rp} masuk Poin NEKAT pembayar.`;
    case "KEMBALIKAN_KE_SALDO":
      return `Seluruh dana ${rp} masuk Poin NEKAT pembayar. Tagihan tetap aktif: pembeli bisa melunasinya dengan Poin NEKAT sebelum batas waktu, atau tagihan kedaluwarsa seperti biasa.`;
    case "LEPAS_DANA":
      return `Dana ${rp} ditulis ke Poin NEKAT pembayar (kunci ledger sama dengan saat ditahan). Hanya bila akun sudah AKTIF kembali.`;
  }
}

/**
 * Validasi isian nominal konfirmasi admin (dari dasbor Xendit). null = isian valid & sama; selain itu pesan galat.
 * Server tetap memeriksa ulang.
 */
export function galatNominalKonfirmasi(
  teks: string,
  jumlahGatewayRp: number | null,
): string | null {
  const n = rupiahDariIsian(teks);
  if (n === null) return "Isi nominal yang diterima dalam rupiah, mis. 150.500.";
  if (jumlahGatewayRp !== null && n !== jumlahGatewayRp) {
    return "Nominal tidak sama dengan nominal yang diterima Xendit. Periksa lagi di dasbor Xendit.";
  }
  return null;
}
