// Logika murni halaman checkout grup (T-033c, T-007 H-09). TIDAK ADA hitungan uang di sini: semua angka
// berasal dari pratinjau server (T-033b) dan hanya dipetakan ke label. Total yang dikirim saat Siap /
// terbit = total yang SEDANG DITAMPILKAN (probe R4), bukan hasil hitungan klien.
import { akunTidakAktif, PESAN_AKUN_TIDAK_AKTIF, type GalatRingkas } from "../grup/tampilan";
import type {
  BodyTerbit,
  CaraBayar,
  CaraKirim,
  JenisHargaBaris,
  Pratinjau,
  TagihanRingkas,
  UangCheckout,
} from "./api";
import { T } from "./teks";

// ---- Keadaan halaman ----

export type TampilanCheckout =
  | { jenis: "MEMUAT" }
  | { jenis: "TIDAK_DITEMUKAN" }
  | { jenis: "BELUM_MASUK" }
  | { jenis: "AKUN_TIDAK_AKTIF"; pesan: string }
  | { jenis: "TERLALU_SERING"; detik: number | null }
  /** 503: checkout belum dikonfigurasi, katalog/stok dicek, grup sibuk. */
  | { jenis: "BELUM_TERSEDIA"; pesan: string; detik: number | null }
  | { jenis: "OFFLINE" }
  | { jenis: "GALAT"; pesan: string }
  | { jenis: "TERBIT"; data: Pratinjau }
  | { jenis: "PENGUMPULAN"; data: Pratinjau };

export interface MasukanTampilanCheckout {
  readonly kodeValid: boolean;
  readonly data: Pratinjau | undefined;
  readonly galat: GalatRingkas | null;
  readonly online: boolean;
}

export function putuskanTampilanCheckout(m: MasukanTampilanCheckout): TampilanCheckout {
  if (!m.kodeValid) return { jenis: "TIDAK_DITEMUKAN" };
  if (!m.online && !m.data) return { jenis: "OFFLINE" };
  if (m.galat && !m.data) {
    const g = m.galat;
    if (g.status === 404) return { jenis: "TIDAK_DITEMUKAN" };
    if (g.status === 401) return { jenis: "BELUM_MASUK" };
    if (g.status === 403 && akunTidakAktif(g.kode))
      return { jenis: "AKUN_TIDAK_AKTIF", pesan: PESAN_AKUN_TIDAK_AKTIF[g.kode] ?? g.pesan };
    if (g.status === 429) return { jenis: "TERLALU_SERING", detik: g.cobaLagiDetik };
    if (g.status === 503)
      return { jenis: "BELUM_TERSEDIA", pesan: g.pesan, detik: g.cobaLagiDetik };
    if (g.status === 0) return { jenis: "OFFLINE" };
    return { jenis: "GALAT", pesan: g.pesan };
  }
  const d = m.data;
  if (!d) return { jenis: "MEMUAT" };
  if (d.grup.tagihanTerbit) return { jenis: "TERBIT", data: d };
  return { jenis: "PENGUMPULAN", data: d };
}

// ---- Rincian biaya (pemetaan label, tanpa aritmetika) ----

export interface BarisRincian {
  readonly kunci: string;
  readonly label: string;
  readonly nilaiRp: number;
  /** true = mengurangi (ditampilkan "−Rp…"). */
  readonly kurang: boolean;
  readonly catatan?: string;
}

/**
 * Baris rincian dari angka server. Diskon & subsidi hanya tampil bila ada (K-21: satu baris total
 * potongan, label saja U-09). Ongkir selalu berlabel "perkiraan" sebelum terbit (ONG-04).
 */
export function barisRincian(u: UangCheckout, caraKirim: CaraKirim | null): BarisRincian[] {
  const r: BarisRincian[] = [
    { kunci: "subtotal", label: T.subtotal, nilaiRp: u.subtotalBarangRp, kurang: false },
  ];
  if (u.potonganRp > 0)
    r.push({ kunci: "diskon", label: T.diskon, nilaiRp: u.potonganRp, kurang: true });
  if (u.biayaAdminRp > 0)
    r.push({ kunci: "admin", label: T.biayaAdmin, nilaiRp: u.biayaAdminRp, kurang: false });
  r.push(
    caraKirim === "DROP_POINT"
      ? { kunci: "ongkir", label: T.ongkirDropPoint, nilaiRp: u.ongkirRp, kurang: false }
      : {
          kunci: "ongkir",
          label: T.ongkirPerkiraan,
          nilaiRp: u.ongkirRp,
          kurang: false,
          catatan: T.ongkirFinal,
        },
  );
  if (u.subsidiOngkirRp > 0)
    r.push({ kunci: "subsidi", label: T.gratisOngkir, nilaiRp: u.subsidiOngkirRp, kurang: true });
  return r;
}

/**
 * Cara kirim untuk label ongkir rincian GABUNGAN (bayar semua). `bayarSemua` tidak memuat cara kirim per
 * anggota; ongkir drop point selalu Rp0 dan ongkir grup > 0 hanya bila ada peserta antar rumah (O-03,
 * susun.ts langkah 2). Jadi ongkir gabungan Rp0 = semua ambil di drop point (bukan perkiraan); selebihnya
 * ada yang diantar → "Ongkir (perkiraan)" (ONG-04).
 */
export function caraKirimGabungan(u: UangCheckout): CaraKirim | null {
  return u.ongkirRp === 0 ? "DROP_POINT" : null;
}

export function teksPpn(status: "BEBAS_PPN" | "MENUNGGU_KONSULTAN"): string {
  return status === "BEBAS_PPN" ? T.ppnBebas : T.ppnTermasuk;
}

export function teksJenisHarga(j: JenisHargaBaris): string {
  if (j === "GRUP") return T.hargaGrup;
  if (j === "GROSIR_MOQ") return T.hargaGrosir;
  return T.hargaSatuan;
}

// ---- Aksi anggota (Siap) ----

export type AksiAnggota =
  | { jenis: "TANPA_BARANG" }
  | { jenis: "MASALAH"; pesan: string }
  | { jenis: "BELUM_PILIH_TUJUAN" }
  | { jenis: "BISA_SIAP"; totalRp: number }
  | { jenis: "SUDAH_SIAP"; totalDisetujuiRp: number | null };

export function aksiAnggota(p: Pratinjau): AksiAnggota {
  if (p.siap.saya) return { jenis: "SUDAH_SIAP", totalDisetujuiRp: p.siap.totalDisetujuiRp };
  if (p.tujuanSaya.caraKirim === null) return { jenis: "BELUM_PILIH_TUJUAN" };
  if (p.tagihanSaya) return { jenis: "BISA_SIAP", totalRp: p.tagihanSaya.totalRp };
  if (p.masalah) return { jenis: "MASALAH", pesan: p.masalah.pesan };
  return { jenis: "TANPA_BARANG" };
}

// ---- Aksi host (terbitkan) ----

/** Total yang disetujui host: tagihan gabungan (HOST, dari `?mode=HOST`) atau tagihannya sendiri. */
export function totalHost(
  p: Pratinjau,
  pHost: Pratinjau | undefined,
  caraBayar: CaraBayar,
): number | null {
  if (caraBayar === "HOST") return pHost?.bayarSemua?.totalRp ?? null;
  return p.tagihanSaya?.totalRp ?? null;
}

export type StatusTerbit =
  { boleh: true; totalRp: number | null } | { boleh: false; alasan: string };

/**
 * Tombol "Terbitkan tagihan" (K-22: semua anggota berbarang selain host sudah Siap). Server tetap
 * memutuskan; ini hanya mencegah klik yang pasti ditolak.
 */
export function statusTerbit(
  p: Pratinjau,
  pHost: Pratinjau | undefined,
  caraBayar: CaraBayar,
  pakaiSaldo: boolean,
): StatusTerbit {
  if (p.grup.peranSaya !== "HOST") return { boleh: false, alasan: T.hanyaHost };
  if (p.masalah) return { boleh: false, alasan: p.masalah.pesan };
  if (p.tujuanSaya.caraKirim === null) return { boleh: false, alasan: T.pilihTujuanDulu };
  if (p.siap.belumSiap > 0) return { boleh: false, alasan: T.menungguSiap(p.siap.belumSiap) };
  const total = totalHost(p, pHost, caraBayar);
  const wajibTotal = caraBayar === "HOST" || pakaiSaldo;
  if (wajibTotal && total === null) return { boleh: false, alasan: T.totalBelumTersedia };
  // Putaran 2 (CK-14): total hanya ditampilkan di tombol bila server menegakkannya (`totalDisetujuiRp`
  // dikirim = HOST atau pakai saldo). Mode SENDIRI tanpa saldo → tanpa nominal.
  return { boleh: true, totalRp: wajibTotal ? total : null };
}

/**
 * Perkiraan saldo dari server hanya ditampilkan bila server menghitungnya DENGAN saldo dipakai (CU-05):
 * bayar semua (host) dengan saldo, pilihan Siap tersimpan dengan saldo, atau pratinjau yang diminta dengan
 * `?pakaiSaldo=1` dan datanya memang hasil permintaan itu (bukan data lama sementara memuat).
 */
export function saldoDihitungServer(m: {
  readonly host: boolean;
  readonly caraBayar: CaraBayar;
  readonly pakaiSaldo: boolean;
  readonly tersimpanPakaiSaldo: boolean;
  readonly dimintaDenganSaldo: boolean;
}): boolean {
  if (!m.pakaiSaldo) return false;
  if (m.host && m.caraBayar === "HOST") return true;
  return m.tersimpanPakaiSaldo || m.dimintaDenganSaldo;
}

/** Body POST tagihan. `totalDisetujuiRp` hanya bila diwajibkan kontrak (HOST atau pakai saldo). */
export function bodyTerbit(
  caraBayar: CaraBayar,
  pakaiSaldo: boolean,
  kunciIdempotensi: string,
  totalRp: number | null,
): BodyTerbit | null {
  const wajib = caraBayar === "HOST" || pakaiSaldo;
  if (wajib && totalRp === null) return null;
  return wajib && totalRp !== null
    ? { caraBayar, pakaiSaldo, kunciIdempotensi, totalDisetujuiRp: totalRp }
    : { caraBayar, pakaiSaldo, kunciIdempotensi };
}

/** Kunci idempotensi penerbitan (pola server `[A-Za-z0-9_:-]{8,100}`). Satu kunci per niat terbit. */
export function kunciIdempotensiBaru(acak: (n: number) => Uint8Array): string {
  const hex = Array.from(acak(12), (b) => b.toString(16).padStart(2, "0")).join("");
  return `web:${hex}`;
}

/** Tagihan tujuan setelah terbit: gabungan lebih dulu, lalu yang masih harus dibayar. */
export function tagihanTujuan(t: readonly TagihanRingkas[]): TagihanRingkas | null {
  return t.find((x) => x.gabungan) ?? t.find((x) => x.sisaBayarRp > 0) ?? t[0] ?? null;
}

// ---- 409 CHECKOUT_BERUBAH (probe R4) ----

export interface TotalBerubah {
  readonly aksi: "SIAP" | "TERBIT";
  readonly dilihatRp: number;
  /** `rincian.totalTerbaruRp` server; null bila tidak dikirim (isi grup berubah). */
  readonly terbaruRp: number | null;
  /** Jam HP saat 409 diterima: data pratinjau yang lebih tua dari ini tidak dipakai kartu. */
  readonly padaMs: number;
}

export function totalBerubahDari(
  g: GalatRingkas & { rincian?: Readonly<Record<string, unknown>> | null },
  aksi: TotalBerubah["aksi"],
  dilihatRp: number,
  padaMs: number,
): TotalBerubah | null {
  if (g.status !== 409 || g.kode !== "CHECKOUT_BERUBAH") return null;
  const t = g.rincian?.["totalTerbaruRp"];
  return {
    aksi,
    dilihatRp,
    terbaruRp: Number.isSafeInteger(t) && (t as number) >= 0 ? (t as number) : null,
    padaMs,
  };
}

// ---- Galat aksi (PUT tujuan / Siap, POST tagihan) ----

export type AksiGalatCheckout = "MASUK" | "MUAT_ULANG" | "COBA_LAGI" | "KE_GRUP" | null;

export interface PesanGalatCheckout {
  readonly pesan: string;
  readonly aksi: AksiGalatCheckout;
  readonly detik: number | null;
}

/** Pesan server sudah Bahasa Indonesia & aman; beberapa diberi aksi lanjutan. */
export function pesanGalatCheckout(g: GalatRingkas): PesanGalatCheckout {
  const p = (pesan: string, aksi: AksiGalatCheckout, detik: number | null = null) => ({
    pesan,
    aksi,
    detik,
  });
  if (g.status === 0) return p(T.gagalTerhubung, "COBA_LAGI");
  if (g.status === 401) return p(T.sesiHabis, "MASUK");
  if (akunTidakAktif(g.kode)) return p(PESAN_AKUN_TIDAK_AKTIF[g.kode] ?? g.pesan, null);
  switch (g.kode) {
    case "CSRF_TIDAK_VALID":
      return p(T.csrf, "MUAT_ULANG");
    case "STOK_KURANG":
    case "PRODUK_TIDAK_TAYANG":
    case "BERAT_BELUM_DIISI":
    case "KURANG_AKUN":
      return p(g.pesan, "KE_GRUP");
    case "TAGIHAN_SUDAH_TERBIT":
    case "GRUP_TUTUP":
    case "ANGGOTA_BELUM_SIAP":
    case "TUJUAN_BELUM_DIPILIH":
    case "CHECKOUT_BERUBAH":
      return p(g.pesan, "MUAT_ULANG");
    case "ZONA_BERBEDA":
    case "LUAR_ZONA":
      return p(T.zonaBerbeda, null);
    default:
      break;
  }
  if (g.status === 429) return p(T.terlaluSering, "COBA_LAGI", g.cobaLagiDetik);
  if (g.status === 503) return p(g.pesan, "COBA_LAGI", g.cobaLagiDetik);
  return p(g.pesan, null);
}
