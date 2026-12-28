// Aturan murni "anggota minta batal" setelah slot dibatalkan operasional (T-067, AG-09; F-21 langkah 4,
// docs/flow/ongkir-slot.md §5.4). Keputusan: keputusan-terbuka.md AG-09 (DIPUTUSKAN 24 Des 2026 sementara,
// keputusan.md §17): "task terpisah: halaman pesanan pembeli + tombol dari WA-16, nominal = dana peserta tersisa,
// dijaga pagar ledger per peserta". Tidak ada angka bisnis di sini.
//
// - Hanya untuk grup yang DIPINDAH slot oleh F-21 dan masih di slot pengganti itu (catatan `pindah_slot_grup`
//   terakhir: slot tujuan = slot grup sekarang). Kunci ledger `refund:{peserta}:SLOT_BATAL:{slot_batal}`
//   (pembayaran.md §8.2) memakai slot yang DIBATALKAN (slot asal pindah terakhir).
// - Batas: grup masih HARGA_TERKUNCI (picking belum diterima → belum DIPROSES), slot pengganti masih DIBUKA dan
//   sekarang < cut-off slot pengganti.
// - Nominal = dana peserta tersisa pada tagihan aktifnya: Σ nilai SEMUA baris peserta (barang + biaya admin +
//   ongkir − subsidi − diskon; termasuk baris K-29 yang sudah ditandai batal) − Σ kredit yang sudah kembali dan
//   bisa diatribusikan ke peserta itu (REFUND/REFUND_ONGKIR/SELISIH_HARGA ber-referensi baris miliknya atau
//   peserta_grup = dia). Data yang tidak bisa diatribusikan (kredit tanpa pemilik, Σ baris ≠ total tagihan, dana
//   negatif) = DATA_TIDAK_KONSISTEN: tidak ada uang yang bergerak, admin memeriksa (tidak menebak pembagian).
// - T-070 (review 1): peserta yang kredit cut-off-nya DITAHAN (`dana_ditahan`, CO-05/L-02) TIDAK boleh minta batal
//   sampai admin melepas dana itu (halangan DANA_DITAHAN): pelepasan menulis kredit dengan kunci asli cut-off, jadi
//   refund SLOT_BATAL lebih dulu akan membayar bagian yang sama dua kali. Lapis kedua: rincian `kredit_tertahan`
//   yang belum dilepas ikut dihitung sebagai kredit (pemanggil memasukkannya ke `kredit`), dan pagar ledger
//   per peserta di `kredit()` menolak kelebihan apa pun urutannya.
// - Kelangsungan grup: ongkir-slot §5.4 langkah 4 "Sisa grup tetap jalan walau < 3 (harga sudah
//   terkunci/terbayar)". Bila TIDAK ada peserta TERKUNCI tersisa, grup BATAL (tidak ada yang dikirim).

/** Alasan permintaan batal ditolak (kode stabil; teks di `TEKS_HALANGAN_MINTA_BATAL`). */
export type HalanganMintaBatal =
  | "TIDAK_DIPINDAH_SLOT"
  | "GRUP_TIDAK_AKTIF"
  | "SUDAH_DIPROSES"
  | "LEWAT_BATAS"
  | "PESERTA_TIDAK_TERKUNCI"
  | "DANA_DITAHAN"
  | "TAGIHAN_TIDAK_LUNAS"
  | "DATA_TIDAK_KONSISTEN";

/** Teks Bahasa Indonesia untuk pembeli (tanpa angka bisnis). */
export const TEKS_HALANGAN_MINTA_BATAL: Readonly<Record<HalanganMintaBatal, string>> = {
  TIDAK_DIPINDAH_SLOT:
    "Pesanan ini tidak bisa dibatalkan: jadwal kirimnya tidak dipindah oleh NEKAT.",
  GRUP_TIDAK_AKTIF: "Grup ini sudah tidak berjalan.",
  SUDAH_DIPROSES: "Pesanan sudah disiapkan gudang, jadi tidak bisa dibatalkan lagi.",
  LEWAT_BATAS: "Batas waktu membatalkan sudah lewat. Pesanan tetap dikirim di jadwal baru.",
  PESERTA_TIDAK_TERKUNCI: "Pesanan ini tidak dalam status yang bisa dibatalkan.",
  DANA_DITAHAN:
    "Dana pesanan ini sedang ditahan untuk pemeriksaan akun. Hubungi CS NEKAT untuk pembatalan.",
  TAGIHAN_TIDAK_LUNAS:
    "Tagihan pesanan ini belum lunas, jadi tidak ada dana yang bisa dikembalikan.",
  DATA_TIDAK_KONSISTEN:
    "Pembatalan perlu diperiksa tim NEKAT dulu. Hubungi CS NEKAT dan sebutkan pesanan ini.",
};

export interface BarisDanaPeserta {
  readonly id: string;
  readonly pesertaId: string | null;
  /** `baris_invoice.nilai_rp` (bertanda: DISKON/SUBSIDI_ONGKIR negatif). */
  readonly nilaiRp: number;
}

export interface KreditDanaPeserta {
  readonly jenis: string;
  readonly referensiJenis: string;
  readonly referensiId: string;
  readonly jumlahRp: number;
}

export interface DataMintaBatal {
  readonly pesertaId: string;
  readonly statusPeserta: string;
  /** `peserta_grup.dana_ditahan` (kredit cut-off ditahan, CO-05/L-02). */
  readonly danaDitahan: boolean;
  readonly statusGrup: string;
  /** Slot grup sekarang. */
  readonly slot: { readonly id: string; readonly status: string; readonly cutOffPada: Date };
  /** Pindah slot F-21 TERAKHIR grup ini (null = tidak pernah dipindah). */
  readonly pindah: { readonly slotAsalId: string; readonly slotTujuanId: string } | null;
  /** Tagihan aktif peserta (`invoice_peserta.aktif`). */
  readonly invoice: {
    readonly id: string;
    readonly status: string;
    readonly totalRp: number;
    readonly pembayarAkunId: string;
  } | null;
  /** SEMUA baris tagihan aktif (semua peserta di tagihan itu, termasuk yang dibatalkan). */
  readonly baris: readonly BarisDanaPeserta[];
  /**
   * Kredit REFUND / REFUND_ONGKIR / SELISIH_HARGA yang sudah tercatat untuk tagihan itu, DITAMBAH rincian
   * `kredit_tertahan` yang belum dilepas (dipetakan ke jenis & referensi ledger aslinya; T-070).
   */
  readonly kredit: readonly KreditDanaPeserta[];
  /** Peserta yang tautan tagihannya aktif ke tagihan itu. */
  readonly pesertaTagihan: readonly string[];
}

export type HasilEvaluasiMintaBatal =
  | {
      readonly ok: true;
      /** Dana peserta tersisa (≥ 0; 0 = batal tanpa entri ledger). */
      readonly jumlahRp: number;
      /** Slot yang dibatalkan F-21 (identitas kunci ledger). */
      readonly slotBatalId: string;
      readonly invoiceId: string;
      readonly pembayarAkunId: string;
    }
  | { readonly ok: false; readonly halangan: HalanganMintaBatal };

/** Status grup tempat permintaan batal anggota masih dilayani (picking belum diterima). */
export const STATUS_GRUP_BOLEH_MINTA_BATAL: readonly string[] = ["HARGA_TERKUNCI"];
const STATUS_GRUP_AKHIR: readonly string[] = ["BATAL", "GAGAL"];
const JENIS_KREDIT_DANA: readonly string[] = ["REFUND", "REFUND_ONGKIR", "SELISIH_HARGA"];

class DataRusak extends Error {}

const big = (n: number): bigint => {
  if (!Number.isSafeInteger(n)) throw new DataRusak("angka tidak aman");
  return BigInt(n);
};

/**
 * Dana tersisa per peserta pada satu tagihan. null = data tidak konsisten (lihat kepala berkas).
 * Dihitung BigInt; hasil number hanya bila dalam batas aman.
 */
export function danaPesertaTagihan(
  totalRp: number,
  baris: readonly BarisDanaPeserta[],
  kredit: readonly KreditDanaPeserta[],
  pesertaTagihan: readonly string[],
): ReadonlyMap<string, number> | null {
  try {
    const aktif = new Set(pesertaTagihan);
    const pemilikBaris = new Map<string, string>();
    const dana = new Map<string, bigint>();
    let totalBaris = 0n;
    for (const b of baris) {
      // Baris tagihan grup selalu milik peserta yang tautannya aktif di tagihan aktif.
      if (b.pesertaId === null || !aktif.has(b.pesertaId)) return null;
      pemilikBaris.set(b.id, b.pesertaId);
      const n = big(b.nilaiRp);
      totalBaris += n;
      dana.set(b.pesertaId, (dana.get(b.pesertaId) ?? 0n) + n);
    }
    // Σ nilai baris WAJIB = total tagihan (K-29 tidak mengubah total; baris dibatalkan tetap dihitung).
    if (totalBaris !== big(totalRp)) return null;
    for (const k of kredit) {
      if (!JENIS_KREDIT_DANA.includes(k.jenis)) continue;
      const pemilik =
        k.referensiJenis === "BARIS_INVOICE"
          ? pemilikBaris.get(k.referensiId)
          : k.referensiJenis === "PESERTA_GRUP" && dana.has(k.referensiId)
            ? k.referensiId
            : undefined;
      if (pemilik === undefined) return null;
      const n = big(k.jumlahRp);
      if (n <= 0n) return null;
      dana.set(pemilik, (dana.get(pemilik) ?? 0n) - n);
    }
    const hasil = new Map<string, number>();
    for (const [p, n] of dana) {
      if (n < 0n || n > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      hasil.set(p, Number(n));
    }
    return hasil;
  } catch (e) {
    if (e instanceof DataRusak) return null;
    throw e;
  }
}

/** Halangan non-uang (dipakai juga untuk tampilan halaman pesanan, di luar kunci). */
export function halanganMintaBatal(
  d: Pick<DataMintaBatal, "statusPeserta" | "danaDitahan" | "statusGrup" | "slot" | "pindah">,
  sekarang: Date,
): HalanganMintaBatal | null {
  if (d.pindah?.slotTujuanId !== d.slot.id) return "TIDAK_DIPINDAH_SLOT";
  if (STATUS_GRUP_AKHIR.includes(d.statusGrup)) return "GRUP_TIDAK_AKTIF";
  if (!STATUS_GRUP_BOLEH_MINTA_BATAL.includes(d.statusGrup)) return "SUDAH_DIPROSES";
  if (d.slot.status !== "DIBUKA" || sekarang.getTime() >= d.slot.cutOffPada.getTime()) {
    return "LEWAT_BATAS";
  }
  if (d.statusPeserta !== "TERKUNCI") return "PESERTA_TIDAK_TERKUNCI";
  if (d.danaDitahan) return "DANA_DITAHAN";
  return null;
}

/** Evaluasi lengkap (di dalam kunci): halangan, lalu nominal dana peserta tersisa. */
export function evaluasiMintaBatal(d: DataMintaBatal, sekarang: Date): HasilEvaluasiMintaBatal {
  const h = halanganMintaBatal(d, sekarang);
  if (h) return { ok: false, halangan: h };
  const pindah = d.pindah;
  const inv = d.invoice;
  if (pindah === null) return { ok: false, halangan: "TIDAK_DIPINDAH_SLOT" };
  if (inv?.status !== "LUNAS") return { ok: false, halangan: "TAGIHAN_TIDAK_LUNAS" };
  if (!d.pesertaTagihan.includes(d.pesertaId))
    return { ok: false, halangan: "DATA_TIDAK_KONSISTEN" };
  const dana = danaPesertaTagihan(inv.totalRp, d.baris, d.kredit, d.pesertaTagihan);
  const jumlah = dana?.get(d.pesertaId);
  if (dana === null || jumlah === undefined) {
    return { ok: false, halangan: "DATA_TIDAK_KONSISTEN" };
  }
  return {
    ok: true,
    jumlahRp: jumlah,
    slotBatalId: pindah.slotAsalId,
    invoiceId: inv.id,
    pembayarAkunId: inv.pembayarAkunId,
  };
}
