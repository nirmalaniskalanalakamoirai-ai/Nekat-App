// Klien & logika murni panel penyelesaian pesanan COD (T-052b; API T-051 `apps/api/src/admin/rute-cod-pesanan.ts`,
// docs/flow/pembayaran.md §10.3, §12.4). Server menegakkan SEMUA aturan (izin, TOTP sekali pakai, versi, alasan,
// four-eyes K-60, jumlah = sisa bayar); fungsi di sini hanya format, penyaring tampilan, dan penjelasan.
// Web tidak boleh mengimpor @nekat/domain (ADR-0001 §3.1): pola nomor bukti & aturan tampilan disalin dan
// dikunci tes (cod-pesanan.test.ts).
import { GalatAdmin, minta, qs } from "./api";

// ---------- Tipe respons (selaras dtoPesanan / dtoKonfirmasi di rute-cod-pesanan.ts) ----------

export type StatusKonfirmasiTunai = "MENUNGGU_PERSETUJUAN" | "DISETUJUI" | "DITOLAK";
export type JenisKejadianAntar = "GAGAL_ANTAR" | "DITOLAK";

export interface KonfirmasiTunaiWeb {
  id: string;
  jumlahRp: number;
  nomorBukti: string;
  status: string;
  perluPersetujuan: boolean;
  dicatatOlehNama: string | null;
  dicatatPada: string;
  /** true bila admin sesi ini yang mencatat (server tidak mengirim id pencatat). */
  dicatatOlehSaya: boolean;
  diputusOlehNama: string | null;
  diputusPada: string | null;
}

export interface KejadianAntarWeb {
  percobaanKe: number;
  jenis: string;
  alasan: string;
  membatalkan: boolean;
  adminNama: string | null;
  dibuatPada: string;
}

export interface PesananCodWeb {
  invoiceId: string;
  nomor: string;
  status: string;
  totalRp: number;
  saldoDipakaiRp: number;
  sisaBayarRp: number;
  diterbitkanPada: string;
  slot: { tanggal: string; mulai: string; selesai: string };
  jumlahGagalAntar: number;
  versi: string;
  konfirmasiMenunggu: KonfirmasiTunaiWeb | null;
}

// ---------- T-063 (keputusan.md §17 sementara): jadwal ulang, barang kembali, selisih tunai ----------

export type JenisSelisihTunai = "PIUTANG" | "KERUGIAN";

export interface SlotPascaKirimWeb {
  id: string;
  tanggal: string;
  mulai: string;
  selesai: string;
  status: string;
}

export interface SelisihTunaiWeb {
  id: string;
  sisaBayarRp: number;
  jumlahDiterimaRp: number;
  selisihRp: number;
  jenis: string;
  nomorBukti: string;
  status: string;
  dicatatOlehNama: string | null;
  /** true bila admin sesi ini yang mencatat (server tidak mengirim id pencatat). */
  dicatatOlehSaya: boolean;
  dicatatPada: string;
  diputusOlehNama: string | null;
  diputusPada: string | null;
}

export interface PascaKirimWeb {
  jumlahJadwalUlang: number;
  dibatalkanPada: string | null;
  paket: {
    id: string;
    status: string;
    caraKirim: string;
    antarGagal: boolean;
    kembaliPada: string | null;
  } | null;
  jadwalUlang: {
    ke: number;
    slotAsal: SlotPascaKirimWeb;
    slotTujuan: SlotPascaKirimWeb;
    adminNama: string | null;
    alasan: string;
    dibuatPada: string;
  }[];
  retur: {
    sumberStok: string;
    stokDikembalikan: boolean;
    adminNama: string | null;
    alasan: string;
    dibuatPada: string;
  } | null;
  selisih: SelisihTunaiWeb[];
  selisihMenunggu: SelisihTunaiWeb | null;
  /** LOKAL = stok NEKAT ditambah saat retur; GUDANG = stok Gudang dikoreksi manual (tinjauan). */
  sumberStokRetur: "LOKAL" | "GUDANG";
}

export interface DetailPesananCodWeb extends PesananCodWeb {
  konfirmasi: KonfirmasiTunaiWeb[];
  kejadian: KejadianAntarWeb[];
  /** T-063; null bila server belum menyediakan. */
  pascaKirim?: PascaKirimWeb | null;
  /** null = ambang kosong → SETIAP konfirmasi tunai butuh admin kedua (K-60). */
  ambangFourEyesRp: number | null;
  /** null = kosong → gagal antar tidak pernah membatalkan otomatis (§10.3). */
  maksJadwalUlang: number | null;
}

export interface ResponsDetailCod {
  pesanan: DetailPesananCodWeb;
  bolehCatatTunai: boolean;
  bolehPutuskanTunai: boolean;
  bolehCatatAntar: boolean;
  // T-063 (opsional: server lama tidak mengirim → tombol tidak tampil).
  bolehJadwalUlang?: boolean;
  calonSlotJadwalUlang?: SlotPascaKirimWeb[];
  bolehRetur?: boolean;
  bolehCatatSelisih?: boolean;
  bolehPutuskanSelisih?: boolean;
  /** T-072 K-54 (opsional: server lama tidak mengirim → tombol tidak tampil). */
  bolehBatalkan?: boolean;
}

export interface HasilTindakanCodWeb {
  statusInvoice: string;
  versi: string;
  statusKonfirmasi?: string;
  saldoBalikRp?: number;
  // T-063
  statusPaket?: string;
  statusSelisih?: string;
  stokDikembalikan?: boolean;
}

interface TindakanDasar {
  versiSebelum: string;
  alasan: string;
  kodeTotp: string;
}

/** Ukuran halaman daftar: maksimum server (penyaring tampilan bekerja di halaman yang dimuat). */
export const PER_HALAMAN_COD = 100;

export const apiCodPesanan = {
  daftar: (halaman: number) =>
    minta<{ total: number; pesanan: PesananCodWeb[] }>(
      "GET",
      `/cod/pesanan${qs({ halaman, perHalaman: PER_HALAMAN_COD })}`,
    ),
  detail: (id: string) => minta<ResponsDetailCod>("GET", `/cod/pesanan/${encodeURIComponent(id)}`),
  catatTunai: (id: string, d: TindakanDasar & { jumlahRp: number; nomorBukti: string }) =>
    minta<HasilTindakanCodWeb>("POST", `/cod/pesanan/${encodeURIComponent(id)}/tunai`, d),
  putuskanTunai: (id: string, d: TindakanDasar & { konfirmasiId: string; setuju: boolean }) =>
    minta<HasilTindakanCodWeb>("POST", `/cod/pesanan/${encodeURIComponent(id)}/tunai/putuskan`, d),
  catatAntar: (id: string, d: TindakanDasar & { jenis: JenisKejadianAntar }) =>
    minta<HasilTindakanCodWeb>("POST", `/cod/pesanan/${encodeURIComponent(id)}/antar`, d),
  /** T-072 K-54: batal manual pesanan COD (alasan + kode authenticator baru). */
  batalkan: (id: string, d: TindakanDasar) =>
    minta<HasilTindakanCodWeb>("POST", `/cod/pesanan/${encodeURIComponent(id)}/batalkan`, d),
  // T-063
  perluRetur: () =>
    minta<{
      pesanan: {
        invoiceId: string;
        nomor: string;
        metodeBayar: string;
        statusPaket: string;
        slot: SlotPascaKirimWeb;
        dibatalkanPada: string | null;
      }[];
    }>("GET", "/cod/retur"),
  jadwalUlang: (id: string, d: TindakanDasar & { slotTujuanId: string }) =>
    minta<HasilTindakanCodWeb>("POST", `/cod/pesanan/${encodeURIComponent(id)}/jadwal-ulang`, d),
  retur: (id: string, d: TindakanDasar) =>
    minta<HasilTindakanCodWeb>("POST", `/cod/pesanan/${encodeURIComponent(id)}/retur`, d),
  catatSelisih: (
    id: string,
    d: TindakanDasar & { jumlahDiterimaRp: number; jenis: JenisSelisihTunai; nomorBukti: string },
  ) => minta<HasilTindakanCodWeb>("POST", `/cod/pesanan/${encodeURIComponent(id)}/selisih`, d),
  putuskanSelisih: (id: string, d: TindakanDasar & { selisihId: string; setuju: boolean }) =>
    minta<HasilTindakanCodWeb>(
      "POST",
      `/cod/pesanan/${encodeURIComponent(id)}/selisih/putuskan`,
      d,
    ),
};

export const LABEL_JENIS_SELISIH: Record<JenisSelisihTunai, string> = {
  PIUTANG: "Piutang (ditagih ke petugas/kurir)",
  KERUGIAN: "Kerugian (ditanggung operasional)",
};

export const LABEL_STATUS_PAKET_COD: Record<string, string> = {
  DIKEMAS: "Dikemas",
  DIKIRIM: "Sedang diantar",
  SIAP_DIAMBIL: "Siap diambil",
  DITERIMA: "Diterima",
  TIDAK_DIAMBIL: "Tidak diambil",
  KEMBALI: "Kembali ke gudang",
};

/** "Sab, 2 Jan 2030 · 09:00–12:00" sederhana tanpa Intl hari (tampilan saja). */
export function labelSlotPasca(
  s: Pick<SlotPascaKirimWeb, "tanggal" | "mulai" | "selesai">,
): string {
  return `${s.tanggal} · ${s.mulai}–${s.selesai}`;
}

// ---------- Label ----------

export const LABEL_STATUS_INVOICE_COD: Record<string, string> = {
  DITERBITKAN: "Menunggu pembayaran tunai",
  LUNAS: "Lunas",
  DIBATALKAN: "Dibatalkan",
};

export const LABEL_STATUS_KONFIRMASI: Record<StatusKonfirmasiTunai, string> = {
  MENUNGGU_PERSETUJUAN: "Menunggu persetujuan admin kedua",
  DISETUJUI: "Disetujui",
  DITOLAK: "Ditolak",
};

export const LABEL_JENIS_KEJADIAN: Record<JenisKejadianAntar, string> = {
  GAGAL_ANTAR: "Gagal antar",
  DITOLAK: "Ditolak pembeli saat diantar",
};

export const labelDari = (peta: Record<string, string>, k: string) => peta[k] ?? k;

// ---------- Penyaring daftar (tampilan saja) ----------

export const SARINGAN_COD = [
  "SEMUA",
  "MENUNGGU_PERSETUJUAN",
  "BELUM_DICATAT",
  "PERNAH_GAGAL",
] as const;
export type SaringanCod = (typeof SARINGAN_COD)[number];

export const LABEL_SARINGAN_COD: Record<SaringanCod, string> = {
  SEMUA: "Semua pesanan terbuka",
  MENUNGGU_PERSETUJUAN: "Menunggu persetujuan admin kedua",
  BELUM_DICATAT: "Tunai belum dicatat",
  PERNAH_GAGAL: "Pernah gagal antar",
};

/** Saring baris yang sudah dimuat; `cari` = potongan nomor pesanan (tanpa beda huruf besar/kecil). */
export function saringPesananCod(
  daftar: readonly PesananCodWeb[],
  saringan: SaringanCod,
  cari = "",
): PesananCodWeb[] {
  const c = cari.trim().toUpperCase();
  return daftar.filter((p) => {
    if (c && !p.nomor.toUpperCase().includes(c)) return false;
    switch (saringan) {
      case "MENUNGGU_PERSETUJUAN":
        return p.konfirmasiMenunggu !== null;
      case "BELUM_DICATAT":
        return p.konfirmasiMenunggu === null;
      case "PERNAH_GAGAL":
        return p.jumlahGagalAntar > 0;
      case "SEMUA":
        return true;
    }
  });
}

/** Ringkasan keadaan satu baris daftar. */
export function keadaanBaris(p: PesananCodWeb): string {
  if (p.konfirmasiMenunggu) {
    return p.konfirmasiMenunggu.dicatatOlehSaya
      ? "Menunggu admin kedua (kamu yang mencatat)"
      : "Menunggu persetujuan admin kedua";
  }
  if (p.jumlahGagalAntar > 0)
    return `Gagal antar ${String(p.jumlahGagalAntar)}×, tunai belum dicatat`;
  return "Tunai belum dicatat";
}

// ---------- Garis waktu detail ----------

export interface ButirGarisWaktu {
  kunci: string;
  waktu: string;
  judul: string;
  rincian: string;
  oleh: string;
  nada: "netral" | "menunggu" | "sukses" | "bahaya";
}

/** Gabung konfirmasi tunai + kejadian antar, urut waktu naik (stabil untuk waktu sama). */
export function garisWaktuCod(
  d: Pick<DetailPesananCodWeb, "konfirmasi" | "kejadian"> & {
    pascaKirim?: PascaKirimWeb | null | undefined;
  },
) {
  const butir: ButirGarisWaktu[] = [];
  const rp = (n: number) => `Rp${new Intl.NumberFormat("id-ID").format(n)}`;
  for (const j of d.pascaKirim?.jadwalUlang ?? []) {
    butir.push({
      kunci: `jadwal-${String(j.ke)}`,
      waktu: j.dibuatPada,
      judul: `Dijadwalkan ulang (ke-${String(j.ke)})`,
      rincian: `${labelSlotPasca(j.slotAsal)} → ${labelSlotPasca(j.slotTujuan)} · ${j.alasan}`,
      oleh: j.adminNama ?? "admin",
      nada: "netral",
    });
  }
  const r = d.pascaKirim?.retur;
  if (r) {
    butir.push({
      kunci: "retur",
      waktu: r.dibuatPada,
      judul: "Barang kembali ke gudang",
      rincian: `${r.stokDikembalikan ? "Stok dikembalikan" : r.sumberStok === "GUDANG" ? "Stok Gudang dikoreksi manual (tinjauan)" : "Stok dihitung ulang di menu Stok (tinjauan)"} · ${r.alasan}`,
      oleh: r.adminNama ?? "admin",
      nada: "netral",
    });
  }
  for (const s of d.pascaKirim?.selisih ?? []) {
    butir.push({
      kunci: `selisih-${s.id}`,
      waktu: s.dicatatPada,
      judul: "Selisih tunai dicatat",
      rincian: `Diterima ${rp(s.jumlahDiterimaRp)} dari ${rp(s.sisaBayarRp)} · selisih ${rp(s.selisihRp)} · ${labelDari(LABEL_JENIS_SELISIH, s.jenis)} · bukti ${s.nomorBukti}`,
      oleh: s.dicatatOlehNama ?? "admin",
      nada: s.status === "MENUNGGU_PERSETUJUAN" ? "menunggu" : "netral",
    });
    if (s.diputusPada && s.status !== "MENUNGGU_PERSETUJUAN") {
      butir.push({
        kunci: `selisih-putus-${s.id}`,
        waktu: s.diputusPada,
        judul: s.status === "DISETUJUI" ? "Selisih tunai disetujui owner" : "Selisih tunai ditolak",
        rincian: s.status === "DISETUJUI" ? "Pesanan lunas" : "Tunai perlu dicatat ulang",
        oleh: s.diputusOlehNama ?? "owner",
        nada: s.status === "DISETUJUI" ? "sukses" : "bahaya",
      });
    }
  }
  for (const k of d.kejadian) {
    butir.push({
      kunci: `antar-${String(k.percobaanKe)}`,
      waktu: k.dibuatPada,
      judul: `${labelDari(LABEL_JENIS_KEJADIAN, k.jenis)} (percobaan ke-${String(k.percobaanKe)})`,
      rincian: k.membatalkan ? `${k.alasan} · pesanan dibatalkan` : k.alasan,
      oleh: k.adminNama ?? "admin",
      nada: k.membatalkan ? "bahaya" : "netral",
    });
  }
  for (const k of d.konfirmasi) {
    const bukti = `Bukti ${k.nomorBukti} · Rp${new Intl.NumberFormat("id-ID").format(k.jumlahRp)}`;
    butir.push({
      kunci: `tunai-${k.id}`,
      waktu: k.dicatatPada,
      judul: "Tunai dicatat diterima",
      rincian: k.perluPersetujuan ? `${bukti} · butuh persetujuan admin kedua` : bukti,
      oleh: k.dicatatOlehNama ?? "admin",
      nada: k.status === "MENUNGGU_PERSETUJUAN" ? "menunggu" : "netral",
    });
    if (k.diputusPada && (k.status === "DISETUJUI" || k.status === "DITOLAK")) {
      butir.push({
        kunci: `putus-${k.id}`,
        waktu: k.diputusPada,
        judul: k.status === "DISETUJUI" ? "Konfirmasi tunai disetujui" : "Konfirmasi tunai ditolak",
        rincian: k.status === "DISETUJUI" ? "Pesanan lunas" : "Tunai perlu dicatat ulang",
        oleh: k.diputusOlehNama ?? "admin",
        nada: k.status === "DISETUJUI" ? "sukses" : "bahaya",
      });
    }
  }
  return butir
    .map((b, i) => ({ b, i, t: Date.parse(b.waktu) }))
    .sort((x, y) => x.t - y.t || x.i - y.i)
    .map((x) => x.b);
}

// ---------- Penjelasan tindakan (tampilan saja; server tetap memutus) ----------

/** K-60 (salinan tampilan perluPersetujuanKeduaCod): ambang kosong = semua butuh admin kedua. */
export function perluAdminKedua(jumlahRp: number, ambangRp: number | null): boolean {
  return ambangRp === null || jumlahRp > ambangRp;
}

/** §10.3 (salinan tampilan putuskanGagalAntar): gagal antar ke-n membatalkan bila n > maks. */
export function gagalAntarMembatalkan(jumlahGagalSebelum: number, maks: number | null): boolean {
  return maks !== null && jumlahGagalSebelum + 1 > maks;
}

export interface IzinCod {
  catatTunai: boolean;
  setujuiTunai: boolean;
  catatAntar: boolean;
}

/**
 * Pesan keadaan detail untuk admin: kenapa sebuah tindakan tidak tersedia. Urutan: pesanan tertutup →
 * menunggu admin kedua (pencatat sendiri / tanpa izin / bisa memutus) → tanpa izin mencatat.
 */
export function pesanKeadaanCod(r: ResponsDetailCod, izin: IzinCod): string[] {
  const p = r.pesanan;
  if (p.status !== "DITERBITKAN") {
    const status = labelDari(LABEL_STATUS_INVOICE_COD, p.status).toLowerCase();
    if (r.bolehRetur === true) {
      return [
        `Pesanan ini sudah ${status}, tetapi barangnya sudah dikemas/diantar. Catat barang kembali ke gudang setelah diterima petugas.`,
      ];
    }
    return [`Pesanan ini sudah ${status}. Tidak ada tindakan lagi.`];
  }
  const s = p.pascaKirim?.selisihMenunggu ?? null;
  if (s) {
    if (s.dicatatOlehSaya) {
      return [
        "Selisih tunai menunggu persetujuan owner. Kamu yang mencatatnya, jadi keputusan harus diambil owner lain.",
      ];
    }
    return r.bolehPutuskanSelisih === true
      ? [`Selisih tunai dicatat oleh ${s.dicatatOlehNama ?? "admin lain"} menunggu keputusanmu.`]
      : ["Selisih tunai menunggu persetujuan owner. Peranmu tidak punya izin memutusnya."];
  }
  const m = p.konfirmasiMenunggu;
  if (m) {
    const siapa = m.dicatatOlehNama ?? "admin lain";
    if (m.dicatatOlehSaya) {
      return [
        "Menunggu persetujuan admin kedua. Kamu yang mencatat tunai ini, jadi keputusan harus diambil admin lain (aturan empat mata K-60).",
      ];
    }
    if (!r.bolehPutuskanTunai) {
      return [
        `Menunggu persetujuan admin kedua. Tunai dicatat oleh ${siapa}; peranmu tidak punya izin menyetujui konfirmasi tunai.`,
      ];
    }
    return [
      `Menunggu persetujuanmu. Tunai dicatat oleh ${siapa}; periksa nomor bukti sebelum memutus.`,
    ];
  }
  const pesan: string[] = [];
  if (!izin.catatTunai) pesan.push("Peranmu tidak punya izin mencatat tunai diterima.");
  if (!izin.catatAntar) pesan.push("Peranmu tidak punya izin mencatat gagal antar / penolakan.");
  return pesan;
}

/** Pesan sukses setelah tindakan, dari balasan server. */
export function pesanHasilCod(h: HasilTindakanCodWeb): string {
  if (h.statusSelisih === "MENUNGGU_PERSETUJUAN") {
    return "Selisih tunai tercatat. Menunggu persetujuan owner sebelum pesanan lunas.";
  }
  if (h.statusSelisih === "DITOLAK") {
    return "Catatan selisih tunai ditolak. Pesanan tetap menunggu pembayaran tunai.";
  }
  if (h.statusPaket === "KEMBALI") {
    return h.stokDikembalikan === true
      ? "Barang tercatat kembali ke gudang dan stok sudah dikembalikan."
      : "Barang tercatat kembali ke gudang. Stok tidak ditambah otomatis: hitung ulang stok lalu tutup antrean tinjauan.";
  }
  if (h.statusPaket === "DIKEMAS" && h.statusInvoice === "DITERBITKAN") {
    return "Pesanan dijadwalkan ulang. Paket kembali ke tahap dikemas di slot baru dan pembeli mendapat WA.";
  }
  if (h.statusKonfirmasi === "MENUNGGU_PERSETUJUAN") {
    return "Tunai tercatat. Menunggu persetujuan admin kedua sebelum pesanan lunas.";
  }
  if (h.statusKonfirmasi === "DITOLAK") {
    return "Konfirmasi tunai ditolak. Pesanan tetap menunggu pembayaran tunai.";
  }
  if (h.statusInvoice === "LUNAS") return "Pesanan lunas.";
  if (h.statusInvoice === "DIBATALKAN") {
    const saldo = h.saldoBalikRp ?? 0;
    return saldo > 0
      ? `Pesanan dibatalkan. Saldo Rp${new Intl.NumberFormat("id-ID").format(saldo)} dikembalikan ke pembeli.`
      : "Pesanan dibatalkan.";
  }
  return "Tercatat. Pesanan dijadwalkan ulang.";
}

// ---------- Kunci optimistik ----------

/** 409 (versi berubah / sudah ditutup / sudah ada konfirmasi) atau 404 → data perlu dimuat ulang. */
export function perluMuatUlang(e: unknown): boolean {
  return e instanceof GalatAdmin && (e.status === 409 || e.status === 404);
}

// ---------- Isian ----------

/** Salinan POLA_NOMOR_BUKTI_COD (@nekat/domain): 3–64 karakter huruf, angka, `/._-`. */
export const POLA_NOMOR_BUKTI_COD = /^[A-Za-z0-9/._-]{3,64}$/;

export function nomorBuktiDariIsian(teks: string): string | null {
  const t = teks.trim();
  return POLA_NOMOR_BUKTI_COD.test(t) ? t : null;
}

/** "150000", "150.000", "Rp 150.000", "Rp150.000,00" → 150000. Pecahan selain ",00" / format lain → null. */
export function rupiahDariIsian(teks: string): number | null {
  const t = teks.trim().replace(/^rp\.?\s*/i, "");
  const m = /^(\d{1,3}(?:\.\d{3})+|\d+)(?:,00?)?$/.exec(t);
  if (!m?.[1]) return null;
  const n = Number(m[1].replace(/\./g, ""));
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}
