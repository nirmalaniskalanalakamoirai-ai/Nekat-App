// T-069 J-04 terbit otomatis tagihan grup (K-39). Fungsi murni, waktu sebagai argumen.
// Spesifikasi: docs/spec/T-069-terbit-otomatis.md, T-010 §4.3 J-04. Keputusan (keputusan.md §17, SEMENTARA):
//   CO-01  pilihan K-11 "lanjut harga satuan / batal" ditawarkan SEBELUM batas terbit (bukan saat cut-off).
//   GR-02  syarat dihitung ulang saat terbit dari akun yang siap bayar (sesudah pengeluaran anggota belum Siap).
//   N-06   host berbarang yang belum Siap dikeluarkan seperti anggota lain; peran host pindah (pola K-33).
//   N-07   kedaluwarsa = cut-off; retry dalam satu run ≤ batas detik teknis, lalu BATAL TERBIT_OTOMATIS_GAGAL.
//   O-08   tanpa tarif ongkir (atau ongkir minimum zona kosong, AL-02): peserta antar rumah → drop point + WA.
//   CK-12  anggota yang Siap-nya dicabut perubahan ORANG LAIN dalam N menit terakhir tidak dikeluarkan; N kosong →
//          perlindungan berlaku penuh (gagal tertutup).
// Angka yang dipakai: 5 menit peringatan (K-39, diputuskan). N menit perlindungan = angka pemilik (konfigurasi).
import { pilihHostPengganti } from "./aturan.js";
import { galatGrup } from "./tipe.js";

/** K-39 (diputuskan 19 Nov): peringatan 5 menit sebelum anggota yang belum Siap dikeluarkan. */
export const MENIT_PERINGATAN_KELUAR = 5;

/** Penyebab pencabutan Siap (kolom `keranjang.siap_dicabut_penyebab`). */
export type PenyebabSiapDicabut =
  "SENDIRI" | "KERANJANG" | "GABUNG" | "KELUAR" | "TUJUAN" | "PINDAH_SLOT" | "ADMIN";

/** Alasan grup batal oleh J-04 (`grup.alasan_status`, juga kode `{{alasan}}` WA-08b). */
export type AlasanBatalTerbitOtomatis =
  "TERBIT_OTOMATIS_GAGAL" | "SYARAT_GRUP_TIDAK_TERPENUHI" | "TIDAK_ADA_HOST_AKTIF";

/** Batas terbit tagihan = cut_off − TTL (A-04, K-39; T-010 §2.2). */
export function batasTerbit(cutOffPada: Date, ttlMenit: number): Date {
  return new Date(cutOffPada.getTime() - ttlMenit * 60_000);
}

/** Awal jendela peringatan WA-06c = batas − 5 menit. */
export function mulaiPeringatan(batas: Date): Date {
  return new Date(batas.getTime() - MENIT_PERINGATAN_KELUAR * 60_000);
}

/**
 * A-04/K-39: setelah batas terbit, isi grup dibekukan (keranjang, Siap, tujuan, gabung/keluar, pindah slot) agar
 * keputusan J-04 tidak bisa digeser anggota. TTL kosong → batas tidak diketahui → tidak dibekukan (J-04 juga tidak
 * berjalan; cut-off membatalkan grup tanpa tagihan, CO-01 default).
 */
export function sudahLewatBatasTerbit(
  cutOffPada: Date,
  ttlMenit: number | null,
  sekarang: Date,
): boolean {
  if (ttlMenit === null || !Number.isSafeInteger(ttlMenit) || ttlMenit <= 0) return false;
  return sekarang.getTime() >= batasTerbit(cutOffPada, ttlMenit).getTime();
}

/** Penjaga API: tolak perubahan isi grup setelah batas terbit (`MELEWATI_BATAS_CHECKOUT`, 409). */
export function cekBelumLewatBatasTerbit(
  cutOffPada: Date,
  ttlMenit: number | null,
  sekarang: Date,
): void {
  if (sudahLewatBatasTerbit(cutOffPada, ttlMenit, sekarang)) {
    throw galatGrup("MELEWATI_BATAS_CHECKOUT");
  }
}

export interface AnggotaTerbitOtomatis {
  readonly pesertaId: string;
  readonly akunId: string;
  readonly peran: "HOST" | "ANGGOTA";
  readonly bergabungPada: Date;
  /** `akun.status = 'AKTIF'` (akun beku tidak ditagih dan tidak dikeluarkan otomatis, B-13.2). */
  readonly akunAktif: boolean;
  /** Ada baris keranjang qty > 0. */
  readonly berbarang: boolean;
  /** `keranjang.siap_pada IS NOT NULL`. */
  readonly siap: boolean;
  readonly siapDicabut: {
    readonly pada: Date;
    readonly penyebab: string;
    /** Akun yang perubahannya mencabut Siap; null = sistem/admin. */
    readonly olehAkunId: string | null;
  } | null;
  /** `peserta_grup.pilihan_saat_gagal` (K-11). */
  readonly pilihanSaatGagal: string;
  /** `peserta_grup.diperingatkan_pada IS NOT NULL` (WA-06c sudah diantre). */
  readonly diperingatkan: boolean;
}

/**
 * CK-12: Siap dicabut oleh perubahan ORANG LAIN (bukan pemilik keranjang) dan belum Siap lagi. `menitPerlindungan`
 * null (angka pemilik belum diisi) → perlindungan berlaku penuh tanpa batas waktu; terisi → hanya bila pencabutan
 * terjadi dalam N menit terakhir sebelum `acuan` (saat pengeluaran = batas terbit).
 */
export function terlindungCk12(
  a: Pick<AnggotaTerbitOtomatis, "akunId" | "siap" | "siapDicabut">,
  acuan: Date,
  menitPerlindungan: number | null,
): boolean {
  if (a.siap || a.siapDicabut === null) return false;
  const d = a.siapDicabut;
  if (d.penyebab === "SENDIRI") return false;
  if (d.olehAkunId !== null && d.olehAkunId === a.akunId) return false;
  if (menitPerlindungan === null) return true;
  return d.pada.getTime() > acuan.getTime() - menitPerlindungan * 60_000;
}

/** K-39 + N-06: akan dikeluarkan di batas (akun AKTIF, berbarang, belum Siap, tidak dilindungi CK-12). */
export function akanDikeluarkan(
  a: AnggotaTerbitOtomatis,
  acuan: Date,
  menitPerlindungan: number | null,
): boolean {
  return a.akunAktif && a.berbarang && !a.siap && !terlindungCk12(a, acuan, menitPerlindungan);
}

/** GR-02: akun siap bayar = akun AKTIF berbarang yang tidak dikeluarkan (Siap, atau dilindungi CK-12). */
function siapBayar(
  anggota: readonly AnggotaTerbitOtomatis[],
  acuan: Date,
  menitPerlindungan: number | null,
): AnggotaTerbitOtomatis[] {
  return anggota.filter(
    (a) => a.akunAktif && a.berbarang && !akanDikeluarkan(a, acuan, menitPerlindungan),
  );
}

const jumlahAkun = (xs: readonly AnggotaTerbitOtomatis[]) => new Set(xs.map((a) => a.akunId)).size;

export interface MasukanPeringatan {
  readonly anggota: readonly AnggotaTerbitOtomatis[];
  readonly batas: Date;
  readonly minAkun: number;
  readonly menitPerlindungan: number | null;
  readonly pilihanGagalSudahDibuka: boolean;
}

export interface RencanaPeringatan {
  /** WA-06c (sekali per akun): akan dikeluarkan di batas dan belum diperingatkan. */
  readonly peringatkan: readonly string[];
  /**
   * CO-01: perkiraan syarat akun (dari akun siap bayar) belum terpenuhi → buka pilihan K-11 (WA-08c ke semua
   * anggota berbarang AKTIF). Sekali per grup.
   */
  readonly bukaPilihanGagal: boolean;
  /** Penerima WA-08c (peserta berbarang AKTIF) bila `bukaPilihanGagal`. */
  readonly penerimaPilihanGagal: readonly string[];
}

/**
 * Fase `batas − 5 mnt ≤ sekarang < batas`. Perlindungan CK-12 dievaluasi pada acuan = batas (saat pengeluaran),
 * agar yang diperingatkan = yang akan dikeluarkan bila tidak ada yang berubah.
 */
export function rencanaPeringatan(m: MasukanPeringatan): RencanaPeringatan {
  const kurang = m.minAkun - jumlahAkun(siapBayar(m.anggota, m.batas, m.menitPerlindungan));
  // Syarat diperkirakan gagal: anggota grup < minimum tidak bisa menekan Siap (tagihan tidak terhitung, KURANG_AKUN),
  // jadi yang relevan adalah pilihan K-11 (WA-08c), bukan "tekan Siap" (WA-06c).
  const peringatkan =
    kurang > 0
      ? []
      : m.anggota
          .filter((a) => !a.diperingatkan && akanDikeluarkan(a, m.batas, m.menitPerlindungan))
          .map((a) => a.pesertaId);
  const buka = !m.pilihanGagalSudahDibuka && kurang > 0;
  return {
    peringatkan,
    bukaPilihanGagal: buka,
    penerimaPilihanGagal: buka
      ? m.anggota.filter((a) => a.akunAktif && a.berbarang).map((a) => a.pesertaId)
      : [],
  };
}

export interface MasukanPersiapan {
  readonly anggota: readonly AnggotaTerbitOtomatis[];
  readonly hostAkunId: string;
  readonly minAkun: number;
  readonly batas: Date;
  readonly menitPerlindungan: number | null;
  /** CO-01: pilihan K-11 sudah ditawarkan (`grup.pilihan_gagal_dibuka_pada`). */
  readonly pilihanGagalDibuka: boolean;
}

export type HasilPersiapan =
  /** Syarat akun terpenuhi dari akun siap bayar → terbit (harga grup/satuan ditentukan susun, K-18). */
  | { readonly jenis: "TERBIT" }
  /** K-11: grup gagal, anggota LANJUT_SATUAN dilanjutkan dengan harga satuan. */
  | { readonly jenis: "TERBIT_SATUAN" }
  /** K-11 default: tidak ada yang memilih lanjut (atau pilihan belum pernah ditawarkan) → grup batal. */
  | { readonly jenis: "BATAL"; readonly alasan: AlasanBatalTerbitOtomatis };

export interface RencanaPersiapan {
  /** K-39/N-06: DIKELUARKAN alasan BELUM_SIAP (+ WA-06d). */
  readonly dikeluarkan: readonly string[];
  /** K-11: anggota berbarang yang tidak memilih lanjut saat grup dilanjutkan harga satuan → BATAL. */
  readonly batalK11: readonly string[];
  /** Host baru (pola K-33) bila host lama dikeluarkan/batal; null = host tetap. */
  readonly hostBaru: { readonly pesertaId: string; readonly akunId: string } | null;
  readonly hasil: HasilPersiapan;
  /** Akun berbarang siap bayar sesudah pengeluaran (GR-02). */
  readonly akunSiapBayar: number;
}

/**
 * Fase `sekarang ≥ batas` (dalam kunci grup): pengeluaran K-39/N-06, hitung ulang syarat akun dari akun siap bayar
 * (GR-02), lalu K-11 bila tidak terpenuhi. Peserta tanpa barang tidak dikeluarkan dan tidak ditagih.
 */
export function rencanaPersiapan(m: MasukanPersiapan): RencanaPersiapan {
  const siap = siapBayar(m.anggota, m.batas, m.menitPerlindungan);
  const akunSiapBayar = jumlahAkun(siap);
  let hasil: HasilPersiapan = { jenis: "TERBIT" };
  const keluar = new Set<string>();
  const batalK11 = new Set<string>();
  if (akunSiapBayar >= m.minAkun) {
    // K-39 / N-06: syarat terpenuhi → anggota berbarang yang belum Siap (tidak dilindungi) dikeluarkan.
    for (const a of m.anggota) {
      if (akanDikeluarkan(a, m.batas, m.menitPerlindungan)) keluar.add(a.pesertaId);
    }
  } else {
    // K-11 (grup < minimum, KURANG_AKUN): Siap tidak mungkin ditekan (tagihan tidak terhitung) dan WA-06c tidak
    // dikirim (lihat `rencanaPeringatan`), jadi TIDAK ADA yang dikeluarkan BELUM_SIAP. Memilih "lanjut harga satuan"
    // = persetujuan ditagih dengan harga satuan; selain itu pesanan dibatalkan (WA-08b).
    const lanjut = m.anggota.filter(
      (a) => a.akunAktif && a.berbarang && a.pilihanSaatGagal === "LANJUT_SATUAN",
    );
    if (!m.pilihanGagalDibuka || lanjut.length === 0) {
      hasil = { jenis: "BATAL", alasan: "SYARAT_GRUP_TIDAK_TERPENUHI" };
    } else {
      hasil = { jenis: "TERBIT_SATUAN" };
      for (const a of m.anggota) {
        if (a.akunAktif && a.berbarang && a.pilihanSaatGagal !== "LANJUT_SATUAN") {
          batalK11.add(a.pesertaId);
        }
      }
    }
  }
  let hostBaru: RencanaPersiapan["hostBaru"] = null;
  if (hasil.jenis !== "BATAL") {
    const host = m.anggota.find((a) => a.akunId === m.hostAkunId && a.peran === "HOST");
    const hostPergi = !host || keluar.has(host.pesertaId) || batalK11.has(host.pesertaId);
    if (hostPergi) {
      // K-33: anggota hidup paling awal bergabung, akun AKTIF. Untuk grup lanjut satuan host harus ikut ditagih.
      const sisa = m.anggota.filter(
        (a) =>
          !keluar.has(a.pesertaId) &&
          !batalK11.has(a.pesertaId) &&
          (hasil.jenis !== "TERBIT_SATUAN" || a.pilihanSaatGagal === "LANJUT_SATUAN"),
      );
      const baru = pilihHostPengganti(
        sisa.map((a) => ({
          id: a.pesertaId,
          akunId: a.akunId,
          peran: a.peran,
          bergabungPada: a.bergabungPada,
          akunAktif: a.akunAktif,
        })),
      );
      if (baru === null) hasil = { jenis: "BATAL", alasan: "TIDAK_ADA_HOST_AKTIF" };
      else hostBaru = { pesertaId: baru.id, akunId: baru.akunId };
    }
  }
  return {
    dikeluarkan: [...keluar].sort(),
    batalK11: hasil.jenis === "TERBIT_SATUAN" ? [...batalK11].sort() : [],
    hostBaru,
    hasil,
    akunSiapBayar,
  };
}

/**
 * O-08 / AL-02: kode `ONGKIR_TIDAK_TERSEDIA.kodeOngkir` yang boleh dialihkan ke drop point saat terbit otomatis —
 * HANYA tarif/ongkir minimum yang tidak tersedia (masalah konfigurasi, berlaku untuk semua peserta antar). Masalah
 * data per peserta/barang (ALAMAT_BUTUH_TITIK, ZONA_BERBEDA, BERAT_BELUM_DIISI, jarak, armada tidak cukup, dst.)
 * tidak dialihkan diam-diam: penerbitan gagal → N-07.
 */
const KODE_ONGKIR_BOLEH_DIALIHKAN: ReadonlySet<string> = new Set([
  "ONGKIR_TIDAK_TERSEDIA",
  "ONGKIR_MINIMUM_KOSONG",
  "ARMADA_KOSONG",
  "TARIF_TIDAK_VALID",
]);

export function bolehAlihkanKeDropPoint(kodeOngkir: string | undefined): boolean {
  return kodeOngkir !== undefined && KODE_ONGKIR_BOLEH_DIALIHKAN.has(kodeOngkir);
}

/** Kelas galat penerbitan otomatis (N-07). */
export type KelasGalatTerbitOtomatis =
  /** Grup sudah ditutup/diterbitkan pihak lain (host, cut-off, admin) → tanpa efek. */
  | "TUTUP"
  /** Teknis sementara → diulang dalam run yang sama selama sisa jendela. */
  | "SEMENTARA"
  /** Tidak akan berhasil dengan mengulang → BATAL TERBIT_OTOMATIS_GAGAL. */
  | "FINAL";

export function kelasGalatTerbitOtomatis(kode: string): KelasGalatTerbitOtomatis {
  switch (kode) {
    case "GRUP_TUTUP":
    case "SLOT_DITUTUP":
    case "TAGIHAN_SUDAH_TERBIT":
    case "MELEWATI_BATAS_TERBIT": // cut-off lewat: J-05 membatalkan grup tanpa tagihan (CO-01)
      return "TUTUP";
    case "CHECKOUT_BERUBAH":
    case "STOK_SEDANG_DICEK":
    case "KATALOG_TIDAK_TERSEDIA":
    case "DB_SEMENTARA":
      return "SEMENTARA";
    default:
      return "FINAL";
  }
}

/** Batas percobaan dalam satu run (T-010 J-04 langkah 5: maks 3 percobaan). */
export const PERCOBAAN_TERBIT_OTOMATIS_MAKS = 3;

/**
 * N-07: boleh mencoba lagi? Percobaan ke-(n+1) hanya bila belum 3 kali dan masih di dalam jendela
 * `maksDetik` (DEFAULT teknis 60) sejak percobaan pertama, dan sebelum cut-off.
 */
export function bolehUlangTerbitOtomatis(m: {
  readonly percobaan: number;
  readonly mulai: Date;
  readonly sekarang: Date;
  readonly maksDetik: number;
  readonly cutOffPada: Date;
}): boolean {
  return (
    m.percobaan < PERCOBAAN_TERBIT_OTOMATIS_MAKS &&
    m.sekarang.getTime() - m.mulai.getTime() < m.maksDetik * 1_000 &&
    m.sekarang.getTime() < m.cutOffPada.getTime()
  );
}

/**
 * O-08: drop point pengganti untuk peserta antar rumah. Drop point yang paling banyak dipakai peserta grup
 * (seri → kode terkecil), selain itu drop point aktif zona dengan kode terkecil. null = zona tanpa drop point aktif.
 */
export function pilihDropPointPengalihan(
  dipakaiPeserta: readonly { readonly id: string; readonly kode: string }[],
  aktifZona: readonly { readonly id: string; readonly kode: string }[],
): { readonly id: string; readonly kode: string } | null {
  const aktif = new Map(aktifZona.map((d) => [d.id, d]));
  const hitung = new Map<string, number>();
  for (const d of dipakaiPeserta) {
    if (aktif.has(d.id)) hitung.set(d.id, (hitung.get(d.id) ?? 0) + 1);
  }
  const kandidat = [...hitung.entries()]
    .map(([id, n]) => ({ d: aktif.get(id), n }))
    .filter((x): x is { d: { id: string; kode: string }; n: number } => x.d !== undefined)
    .sort((a, b) => b.n - a.n || (a.d.kode < b.d.kode ? -1 : a.d.kode > b.d.kode ? 1 : 0));
  if (kandidat[0]) return kandidat[0].d;
  const urut = [...aktifZona].sort((a, b) => (a.kode < b.kode ? -1 : a.kode > b.kode ? 1 : 0));
  return urut[0] ?? null;
}
