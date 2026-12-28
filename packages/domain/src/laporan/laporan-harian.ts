// Laporan harian owner (T-041; T-010 §4.3 J-16, N-09, N-11). Fungsi MURNI: tanggal WIB, penyusun KPI dari
// agregat mentah (repo), ringkasan WA (hitungan saja), CSV aman. Definisi tiap metrik: docs/spec/T-041 §3.
//
// Aturan:
// - Semua hitungan bilangan bulat ≥ 0 (dicek); rasio dalam basis poin (1 bp = 0,01%) dihitung dengan BigInt,
//   dibulatkan ke bawah, `null` bila penyebut 0 (bukan 0% palsu).
// - Nominal Rupiah memakai BigInt dan disimpan sebagai string desimal (aman untuk jsonb, tanpa float).
// - Nominal uang TERPISAH dari hitungan: `HitunganLaporanHarian` tidak pernah memuat Rupiah, sehingga WA, daftar
//   panel, dan ringkasan tanpa TOTP tidak bisa membocorkan uang (N-11).
// - Agen tidak mengisi target/ambang KPI: laporan hanya mencatat angka, tanpa status "baik/buruk".

import { barisCsv } from "@nekat/shared";

/**
 * Versi snapshot yang DITULIS laporan baru. v2 (T-070, LH-03/PK-14): `biayaKirimPerOrder` bisa TERSEDIA. Laporan
 * lama (v1) tidak pernah diubah (trigger snapshot) dan tetap dibaca apa adanya.
 */
export const VERSI_LAPORAN_HARIAN = 2 as const;
/** Versi snapshot yang dikenal pembaca (panel, CSV). */
export const VERSI_LAPORAN_DIKENAL: readonly number[] = [1, 2];
export type VersiLaporanHarian = 1 | 2;
/** Jendela repeat rate (T-010 §4.3: "pesanan selesai > 1 dalam 30 hari"). */
export const JENDELA_REPEAT_HARI = 30;

const JAM_MS = 3_600_000;
const HARI_MS = 24 * JAM_MS;
const WIB_MS = 7 * JAM_MS;
const POLA_TANGGAL = /^(\d{4})-(\d{2})-(\d{2})$/;

// ---------------------------------------------------------------- tanggal WIB

/** true bila `s` = tanggal kalender sah `YYYY-MM-DD` (tahun 2000–2999). */
export function tanggalWibSah(s: unknown): s is string {
  if (typeof s !== "string") return false;
  const m = POLA_TANGGAL.exec(s);
  if (!m) return false;
  const [th, bl, hr] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (th < 2000 || th > 2999) return false;
  const d = new Date(Date.UTC(th, bl - 1, hr));
  return d.getUTCFullYear() === th && d.getUTCMonth() === bl - 1 && d.getUTCDate() === hr;
}

function wajibTanggal(s: string): void {
  if (!tanggalWibSah(s)) throw new RangeError(`tanggal WIB tidak sah: ${JSON.stringify(s)}`);
}

/** Tanggal WIB (YYYY-MM-DD) dari sebuah instan. Server tetap UTC (ADR §3.3 butir 4). */
export function tanggalWibDari(t: Date): string {
  return new Date(t.getTime() + WIB_MS).toISOString().slice(0, 10);
}

/** Geser tanggal kalender sebanyak `hari` (boleh negatif). */
export function geserTanggalWib(tanggal: string, hari: number): string {
  wajibTanggal(tanggal);
  return new Date(Date.parse(`${tanggal}T00:00:00Z`) + hari * HARI_MS).toISOString().slice(0, 10);
}

/** Jendela [00.00, 24.00) WIB sebuah tanggal sebagai instan UTC. WIB tanpa DST: selalu 24 jam. */
export function jendelaHariWib(tanggal: string): { readonly mulai: Date; readonly akhir: Date } {
  wajibTanggal(tanggal);
  const mulai = Date.parse(`${tanggal}T00:00:00+07:00`);
  return { mulai: new Date(mulai), akhir: new Date(mulai + HARI_MS) };
}

/** Tanggal laporan bawaan J-16 = kemarin menurut WIB (T-010 §4.3). */
export function tanggalLaporanBawaan(sekarang: Date): string {
  return geserTanggalWib(tanggalWibDari(sekarang), -1);
}

const BULAN = ["Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des"];

/** "19 Des 2026" (variabel {{1}} WA-30). */
export function formatTanggalLaporan(tanggal: string): string {
  wajibTanggal(tanggal);
  const [th, bl, hr] = tanggal.split("-").map(Number) as [number, number, number];
  return `${String(hr)} ${BULAN[bl - 1] ?? ""} ${String(th)}`;
}

// ---------------------------------------------------------------- agregat mentah (diisi repo)

export interface BarisStatusGrup {
  /** `grup.status` saat laporan disusun. */
  readonly status: string;
  /** `grup.alasan_status` (kode saja). */
  readonly alasan: string | null;
  readonly jumlah: number;
}

export interface BarisJenisJumlah {
  readonly jenis: string;
  readonly jumlah: number;
}

export interface BarisKreditSaldo extends BarisJenisJumlah {
  readonly totalRp: bigint;
}

/** Agregat mentah satu tanggal WIB (tanpa PII). Lihat spes §3 untuk sumber setiap angka. */
export interface MentahLaporanHarian {
  readonly grupDibuka: number;
  /** Kohort "grup tutup": grup yang cut-off slotnya jatuh di tanggal itu, per status & alasan saat ini. */
  readonly grupDitutup: readonly BarisStatusGrup[];
  readonly pesertaGrupTercapai: number;
  readonly tagihanLunas: number;
  readonly pesananLunas: number;
  readonly pembeliUnik: number;
  readonly pesananSelesai: number;
  readonly repeat: { readonly pembeli: number; readonly pembeliBerulang: number };
  readonly uangTagihanLunas: {
    readonly totalRp: bigint;
    readonly saldoDipakaiRp: bigint;
    readonly ongkirRp: bigint;
    readonly subsidiOngkirRp: bigint;
    readonly biayaAdminRp: bigint;
  };
  readonly kreditSaldo: readonly BarisKreditSaldo[];
  readonly tinjauanTerbuka: readonly BarisJenisJumlah[];
  readonly grupDitahanTerbuka: number;
  readonly outboxGagal: readonly BarisJenisJumlah[];
  /** Baris `rekonsiliasi_harian` tanggal itu; null = J-12 belum pernah menulis (gateway mati / belum jalan). */
  readonly rekonsiliasi: {
    readonly selesai: boolean;
    readonly dicek: number;
    readonly beda: number;
    readonly galat: number;
  } | null;
  /**
   * T-052c pesanan individu ("Beli sendiri"). Opsional agar sumber lama tetap sah; laporan baru selalu mengisinya.
   * `lunas` = invoice INDIVIDU LUNAS di D (Xendit/saldo, dan COD yang tunainya dikonfirmasi di D); `codTerbit` =
   * invoice COD terbit di D; `selesai` = paket individu diterima / tidak diambil di D; `codLewatSlot` = snapshot
   * invoice COD masih DITERBITKAN yang slot antarnya berakhir sebelum akhir D (pembayaran.md §10.3).
   */
  readonly individu?: {
    readonly lunas: number;
    readonly codTerbit: number;
    readonly selesai: number;
    readonly codLewatSlot: number;
  };
  /**
   * T-070 (LH-03, PK-14, O-13): biaya kirim kohort grup tercapai (cut-off di D). `biayaKirimRp` = Σ
   * `kuotasi_ongkir.ongkir_rp` (biaya armada hasil tarif, unit yang dipakai tagihan); `pesananLunas` = peserta
   * berbeda dengan tagihan aktif LUNAS di grup itu (pembagi LH-03); `grupTanpaKuotasi` = grup tercapai yang punya
   * peserta antar rumah lunas tetapi tanpa kuotasi (tagihan terbit sebelum 0035 → biaya kurang tercatat);
   * `penanggungan` = Σ `penanggungan_ongkir` kohort per alasan. Opsional: tanpa ini → BELUM_TERSEDIA.
   */
  readonly biayaKirim?: {
    readonly biayaKirimRp: bigint;
    readonly pesananLunas: number;
    readonly grupTercapai: number;
    readonly grupTanpaKuotasi: number;
    readonly penanggungan: readonly BarisKreditSaldo[];
  };
  /** Jumlah admin penerima WA-30 yang ditemukan dari konfigurasi (NG-19: 0 → hanya panel). */
  readonly penerimaWa: number;
}

// ---------------------------------------------------------------- hasil

/** Status grup yang dihitung "tercapai" (harga grup terkunci, T-002 G4/G12/G13). */
export const STATUS_GRUP_TERCAPAI = ["HARGA_TERKUNCI", "DIPROSES", "SELESAI"] as const;
/** Grup gagal / dibatalkan (F-02, F-29, K-11, K-12, F-13, F-21). */
export const STATUS_GRUP_BATAL = ["BATAL", "GAGAL"] as const;
/** Masih di tahap sebelum hasil cut-off (job tertinggal atau data lama). */
export const STATUS_GRUP_BELUM_DIEVALUASI = ["DIBUKA", "AKTIF", "TAGIHAN_TERBIT", "CUT_OFF"] as const;

export type StatusTidakTersedia = "BELUM_TERSEDIA";

/** Metrik yang datanya belum ada (v1 selalu; v2 bila sumber tidak mengisi). */
export interface MetrikBelumTersedia {
  readonly status: StatusTidakTersedia;
  readonly alasan: string;
}

/** v2: hitungan biaya kirim (TANPA Rupiah, N-11). */
export interface HitunganBiayaKirim {
  readonly status: "TERSEDIA";
  /** Pembagi LH-03: pesanan lunas kohort grup tercapai. */
  readonly pesananLunas: number;
  readonly grupTercapai: number;
  readonly grupTanpaKuotasi: number;
  /** Jumlah baris penanggungan ongkir per alasan. */
  readonly penanggungan: Readonly<Record<string, number>>;
}

/** v2: nominal biaya kirim (hanya panel ber-TOTP). */
export interface NominalBiayaKirim {
  readonly status: "TERSEDIA";
  readonly biayaKirimRp: TeksRupiah;
  /** ⌊biaya kirim ÷ pesanan lunas⌋; null bila pembagi 0. */
  readonly perOrderRp: TeksRupiah | null;
  readonly penanggunganOngkirRp: Readonly<Record<string, TeksRupiah>>;
  readonly penanggunganTotalRp: TeksRupiah;
}

export interface HitunganLaporanHarian {
  readonly versi: VersiLaporanHarian;
  readonly tanggal: string;
  readonly grup: {
    readonly dibuka: number;
    readonly ditutup: number;
    readonly tercapai: number;
    readonly lanjutSatuan: number;
    readonly ditahan: number;
    readonly batal: number;
    readonly belumDievaluasi: number;
    /** Kode `alasan_status` → jumlah (grup BATAL/GAGAL kohort). Alasan kosong → `TANPA_ALASAN`. */
    readonly batalPerAlasan: Readonly<Record<string, number>>;
    readonly tingkatTercapaiBp: number | null;
    readonly pesertaGrupTercapai: number;
  };
  readonly pesanan: {
    readonly tagihanLunas: number;
    /** Pesanan GRUP (peserta tercakup tagihan lunas); pesanan individu ada di `individu`. */
    readonly pesananLunas: number;
    readonly pembeliUnik: number;
    readonly pesananSelesai: number;
    /**
     * T-052c, tambahan tanpa menaikkan versi (field baru opsional; laporan lama tidak punya dan tidak diubah).
     * `tagihanLunas` sudah mencakup invoice individu sejak T-051; `pesananLunas`/`pembeliUnik`/`pesananSelesai`
     * tetap definisi grup §3.2 agar sebanding antar tanggal.
     */
    readonly individu?: {
      readonly lunas: number;
      readonly codTerbit: number;
      readonly selesai: number;
    };
  };
  readonly repeat: {
    readonly jendelaHari: number;
    readonly dari: string;
    readonly sampai: string;
    readonly pembeli: number;
    readonly pembeliBerulang: number;
    readonly repeatRateBp: number | null;
  };
  /** Jumlah entri kredit saldo per jenis ledger (refund/selisih). Nominalnya hanya di `NominalLaporanHarian`. */
  readonly kreditSaldo: Readonly<Record<string, number>>;
  readonly biayaKirimPerOrder: MetrikBelumTersedia | HitunganBiayaKirim;
  readonly operasional: {
    readonly tinjauanTerbuka: Readonly<Record<string, number>>;
    readonly tinjauanTerbukaTotal: number;
    readonly grupDitahanTerbuka: number;
    readonly outboxGagal: Readonly<Record<string, number>>;
    readonly outboxGagalTotal: number;
    readonly rekonsiliasi: {
      readonly status: "SELESAI" | "BELUM_SELESAI" | "TIDAK_ADA";
      readonly dicek: number;
      readonly beda: number;
      readonly galat: number;
    };
    readonly cekSaldo: { readonly status: StatusTidakTersedia; readonly alasan: string };
    /** T-052c: snapshot invoice COD DITERBITKAN yang slot antarnya sudah lewat (opsional, laporan baru). */
    readonly codLewatSlot?: number;
  };
  /** Isi WA-30 (hanya hitungan, N-11). */
  readonly wa: {
    readonly grupTutup: number;
    readonly pesanan: number;
    readonly butirPerluTindakan: number;
    readonly penerima: number;
  };
}

/** Rupiah sebagai string desimal bilangan bulat (bisa negatif hanya bila sumbernya negatif; tidak terjadi). */
export type TeksRupiah = string;

export interface NominalLaporanHarian {
  readonly versi: VersiLaporanHarian;
  readonly tagihanLunas: {
    readonly totalRp: TeksRupiah;
    readonly saldoDipakaiRp: TeksRupiah;
    readonly ongkirDitagihRp: TeksRupiah;
    readonly subsidiOngkirRp: TeksRupiah;
    readonly biayaAdminRp: TeksRupiah;
  };
  readonly kreditSaldoRp: Readonly<Record<string, TeksRupiah>>;
  readonly biayaKirimPerOrder: MetrikBelumTersedia | NominalBiayaKirim;
}

export interface LaporanHarian {
  readonly hitungan: HitunganLaporanHarian;
  readonly nominal: NominalLaporanHarian;
}

/** Alasan tetap (kode) untuk metrik yang datanya belum ada. */
export const ALASAN_BELUM_TERSEDIA = {
  /** `penanggungan_ongkir` & biaya armada aktual belum dicatat (PK-14, K-44, O-13). */
  BIAYA_KIRIM: "PENANGGUNGAN_ONGKIR_BELUM_DICATAT",
  /** J-14 `saldo_cek_harian` belum dibangun (T-021 lanjutan). */
  CEK_SALDO: "J14_BELUM_DIBANGUN",
} as const;

// ---------------------------------------------------------------- penyusun

function bulat(nama: string, n: number): number {
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new RangeError(`hitungan ${nama} harus bilangan bulat >= 0, dapat ${String(n)}`);
  }
  return n;
}

function rupiah(nama: string, n: bigint): TeksRupiah {
  if (typeof n !== "bigint") throw new TypeError(`nominal ${nama} harus bigint`);
  return n.toString();
}

/** Rasio basis poin (×10.000, dibulatkan ke bawah) dengan BigInt; null bila penyebut 0. */
export function rasioBp(pembilang: number, penyebut: number): number | null {
  bulat("pembilang", pembilang);
  bulat("penyebut", penyebut);
  if (penyebut === 0) return null;
  if (pembilang > penyebut) throw new RangeError("pembilang rasio melebihi penyebut");
  return Number((BigInt(pembilang) * 10_000n) / BigInt(penyebut));
}

function petaJumlah(baris: readonly BarisJenisJumlah[], nama: string): Record<string, number> {
  const hasil: Record<string, number> = {};
  for (const b of [...baris].sort((a, c) => a.jenis.localeCompare(c.jenis))) {
    if (!/^[A-Z0-9_]{1,60}$/.test(b.jenis)) throw new RangeError(`kode ${nama} tidak sah`);
    hasil[b.jenis] = (hasil[b.jenis] ?? 0) + bulat(`${nama}.${b.jenis}`, b.jumlah);
  }
  return hasil;
}

const jumlahkan = (r: Readonly<Record<string, number>>) =>
  Object.values(r).reduce((a, b) => a + b, 0);

/**
 * Susun laporan satu tanggal dari agregat mentah. Deterministik: urutan baris masukan tidak memengaruhi hasil.
 * Melempar RangeError bila agregat tidak masuk akal (mis. pembeli berulang > pembeli) — lebih baik job gagal
 * dan diulang daripada menyimpan laporan salah.
 */
export function susunLaporanHarian(tanggal: string, m: MentahLaporanHarian): LaporanHarian {
  wajibTanggal(tanggal);
  const tercapaiSet = new Set<string>(STATUS_GRUP_TERCAPAI);
  const batalSet = new Set<string>(STATUS_GRUP_BATAL);
  const belumSet = new Set<string>(STATUS_GRUP_BELUM_DIEVALUASI);
  let ditutup = 0;
  let tercapai = 0;
  let lanjutSatuan = 0;
  let ditahan = 0;
  let batal = 0;
  let belum = 0;
  const batalPerAlasan: Record<string, number> = {};
  for (const b of m.grupDitutup) {
    const n = bulat(`grupDitutup.${b.status}`, b.jumlah);
    ditutup += n;
    if (tercapaiSet.has(b.status)) tercapai += n;
    else if (b.status === "LANJUT_SATUAN") lanjutSatuan += n;
    else if (b.status === "DITAHAN") ditahan += n;
    else if (batalSet.has(b.status)) {
      batal += n;
      const kode = b.alasan !== null && /^[A-Z0-9_]{1,60}$/.test(b.alasan) ? b.alasan : "TANPA_ALASAN";
      batalPerAlasan[kode] = (batalPerAlasan[kode] ?? 0) + n;
    } else if (belumSet.has(b.status)) belum += n;
    else throw new RangeError(`status grup tidak dikenal: ${b.status}`);
  }
  const batalUrut = Object.fromEntries(
    Object.entries(batalPerAlasan).sort(([a], [c]) => a.localeCompare(c)),
  );

  const pembeli = bulat("repeat.pembeli", m.repeat.pembeli);
  const berulang = bulat("repeat.pembeliBerulang", m.repeat.pembeliBerulang);
  if (berulang > pembeli) throw new RangeError("pembeli berulang melebihi pembeli");
  const pesananLunas = bulat("pesananLunas", m.pesananLunas);
  const pembeliUnik = bulat("pembeliUnik", m.pembeliUnik);
  if (pembeliUnik > pesananLunas) throw new RangeError("pembeli unik melebihi pesanan lunas");

  const tinjauan = petaJumlah(m.tinjauanTerbuka, "tinjauanTerbuka");
  const outbox = petaJumlah(m.outboxGagal, "outboxGagal");
  const kreditJumlah = petaJumlah(m.kreditSaldo, "kreditSaldo");
  const kreditRp: Record<string, TeksRupiah> = {};
  const totalKredit = new Map<string, bigint>();
  for (const b of m.kreditSaldo) {
    totalKredit.set(b.jenis, (totalKredit.get(b.jenis) ?? 0n) + b.totalRp);
  }
  for (const jenis of Object.keys(kreditJumlah)) {
    kreditRp[jenis] = rupiah(`kreditSaldo.${jenis}`, totalKredit.get(jenis) ?? 0n);
  }

  const r = m.rekonsiliasi;
  const rekonsiliasi = r
    ? {
        status: r.selesai ? ("SELESAI" as const) : ("BELUM_SELESAI" as const),
        dicek: bulat("rekonsiliasi.dicek", r.dicek),
        beda: bulat("rekonsiliasi.beda", r.beda),
        galat: bulat("rekonsiliasi.galat", r.galat),
      }
    : { status: "TIDAK_ADA" as const, dicek: 0, beda: 0, galat: 0 };

  const tinjauanTotal = jumlahkan(tinjauan);
  const outboxTotal = jumlahkan(outbox);
  // Butir perlu tindakan (WA-30 {{4}}): tinjauan terbuka + SEMUA outbox yang masih GAGAL (snapshot) + 1 bila rekonsiliasi tidak
  // SELESAI (spes §3.6). Grup DITAHAN sudah tercakup tinjauan GRUP_DITAHAN.
  const butir = tinjauanTotal + outboxTotal + (rekonsiliasi.status === "SELESAI" ? 0 : 1);
  const u = m.uangTagihanLunas;
  const biayaBelum: MetrikBelumTersedia = {
    status: "BELUM_TERSEDIA",
    alasan: ALASAN_BELUM_TERSEDIA.BIAYA_KIRIM,
  };
  let biayaKirimHitungan: MetrikBelumTersedia | HitunganBiayaKirim = biayaBelum;
  let biayaKirimNominal: MetrikBelumTersedia | NominalBiayaKirim = biayaBelum;
  if (m.biayaKirim) {
    const bk = m.biayaKirim;
    const pembagi = bulat("biayaKirim.pesananLunas", bk.pesananLunas);
    const grupTercapai = bulat("biayaKirim.grupTercapai", bk.grupTercapai);
    const tanpaKuotasi = bulat("biayaKirim.grupTanpaKuotasi", bk.grupTanpaKuotasi);
    if (tanpaKuotasi > grupTercapai) throw new RangeError("grup tanpa kuotasi melebihi grup tercapai");
    if (typeof bk.biayaKirimRp !== "bigint" || bk.biayaKirimRp < 0n) {
      throw new RangeError("biaya kirim harus bigint >= 0");
    }
    const jumlahTanggung = petaJumlah(bk.penanggungan, "penanggungan");
    const rpTanggung: Record<string, TeksRupiah> = {};
    let totalTanggung = 0n;
    for (const jenis of Object.keys(jumlahTanggung)) {
      const t = bk.penanggungan.filter((b) => b.jenis === jenis).reduce((a, b) => a + b.totalRp, 0n);
      if (t < 0n) throw new RangeError(`penanggungan ${jenis} negatif`);
      rpTanggung[jenis] = rupiah(`penanggungan.${jenis}`, t);
      totalTanggung += t;
    }
    biayaKirimHitungan = {
      status: "TERSEDIA",
      pesananLunas: pembagi,
      grupTercapai,
      grupTanpaKuotasi: tanpaKuotasi,
      penanggungan: jumlahTanggung,
    };
    biayaKirimNominal = {
      status: "TERSEDIA",
      biayaKirimRp: rupiah("biayaKirimRp", bk.biayaKirimRp),
      // LH-03: pembagi = pesanan lunas; dibulatkan ke bawah (BigInt), null bila 0 (bukan Rp0 palsu).
      perOrderRp: pembagi === 0 ? null : (bk.biayaKirimRp / BigInt(pembagi)).toString(),
      penanggunganOngkirRp: rpTanggung,
      penanggunganTotalRp: totalTanggung.toString(),
    };
  }

  return {
    hitungan: {
      versi: VERSI_LAPORAN_HARIAN,
      tanggal,
      grup: {
        dibuka: bulat("grupDibuka", m.grupDibuka),
        ditutup,
        tercapai,
        lanjutSatuan,
        ditahan,
        batal,
        belumDievaluasi: belum,
        batalPerAlasan: batalUrut,
        tingkatTercapaiBp: rasioBp(tercapai, ditutup),
        pesertaGrupTercapai: bulat("pesertaGrupTercapai", m.pesertaGrupTercapai),
      },
      pesanan: {
        tagihanLunas: bulat("tagihanLunas", m.tagihanLunas),
        pesananLunas,
        pembeliUnik,
        pesananSelesai: bulat("pesananSelesai", m.pesananSelesai),
        ...(m.individu
          ? {
              individu: {
                lunas: bulat("individu.lunas", m.individu.lunas),
                codTerbit: bulat("individu.codTerbit", m.individu.codTerbit),
                selesai: bulat("individu.selesai", m.individu.selesai),
              },
            }
          : {}),
      },
      repeat: {
        jendelaHari: JENDELA_REPEAT_HARI,
        dari: geserTanggalWib(tanggal, -(JENDELA_REPEAT_HARI - 1)),
        sampai: tanggal,
        pembeli,
        pembeliBerulang: berulang,
        repeatRateBp: rasioBp(berulang, pembeli),
      },
      kreditSaldo: kreditJumlah,
      biayaKirimPerOrder: biayaKirimHitungan,
      operasional: {
        tinjauanTerbuka: tinjauan,
        tinjauanTerbukaTotal: tinjauanTotal,
        grupDitahanTerbuka: bulat("grupDitahanTerbuka", m.grupDitahanTerbuka),
        outboxGagal: outbox,
        outboxGagalTotal: outboxTotal,
        rekonsiliasi,
        cekSaldo: { status: "BELUM_TERSEDIA", alasan: ALASAN_BELUM_TERSEDIA.CEK_SALDO },
        ...(m.individu
          ? { codLewatSlot: bulat("individu.codLewatSlot", m.individu.codLewatSlot) }
          : {}),
      },
      wa: {
        grupTutup: ditutup,
        pesanan: pesananLunas,
        butirPerluTindakan: butir,
        penerima: bulat("penerimaWa", m.penerimaWa),
      },
    },
    nominal: {
      versi: VERSI_LAPORAN_HARIAN,
      tagihanLunas: {
        totalRp: rupiah("totalRp", u.totalRp),
        saldoDipakaiRp: rupiah("saldoDipakaiRp", u.saldoDipakaiRp),
        ongkirDitagihRp: rupiah("ongkirRp", u.ongkirRp),
        subsidiOngkirRp: rupiah("subsidiOngkirRp", u.subsidiOngkirRp),
        biayaAdminRp: rupiah("biayaAdminRp", u.biayaAdminRp),
      },
      kreditSaldoRp: kreditRp,
      biayaKirimPerOrder: biayaKirimNominal,
    },
  };
}

// ---------------------------------------------------------------- WA-30 (hitungan saja)

/** Parameter outbox WA-30 `admin_laporan_harian` (T-010 §1.6). Tanpa nominal & PII (N-11). */
export interface ParameterWaLaporanHarian {
  readonly tanggal: string;
  readonly grupTutup: number;
  readonly pesanan: number;
  readonly butir: number;
}

export function parameterWaLaporanHarian(h: HitunganLaporanHarian): ParameterWaLaporanHarian {
  return {
    tanggal: h.tanggal,
    grupTutup: h.wa.grupTutup,
    pesanan: h.wa.pesanan,
    butir: h.wa.butirPerluTindakan,
  };
}

/** Kunci outbox WA-30 (T-010 §2.1 J-16): `wa:admin_laporan_harian:laporan:{YYYYMMDD}:{admin_id}`. */
export function kunciWaLaporanHarian(tanggal: string, adminId: string): string {
  wajibTanggal(tanggal);
  return `wa:admin_laporan_harian:laporan:${tanggal.replace(/-/g, "")}:${adminId}`;
}

// ---------------------------------------------------------------- CSV panel (selCsv, CWE-1236)

export const KOLOM_CSV_LAPORAN = [
  "tanggal",
  "grup_dibuka",
  "grup_ditutup",
  "grup_tercapai",
  "grup_lanjut_satuan",
  "grup_ditahan",
  "grup_batal",
  "grup_belum_dievaluasi",
  "tingkat_tercapai_bp",
  "peserta_grup_tercapai",
  "tagihan_lunas",
  "pesanan_lunas",
  "pembeli_unik",
  "pesanan_selesai",
  "repeat_pembeli_30h",
  "repeat_berulang_30h",
  "repeat_rate_bp",
  "kredit_saldo_entri",
  "tinjauan_terbuka",
  "grup_ditahan_terbuka",
  "outbox_gagal",
  "rekonsiliasi",
  "biaya_kirim_per_order",
] as const;

export const KOLOM_CSV_LAPORAN_NOMINAL = [
  "nilai_tagihan_lunas_rp",
  "saldo_dipakai_rp",
  "ongkir_ditagih_rp",
  "subsidi_ongkir_rp",
  "biaya_admin_rp",
  "kredit_saldo_rp",
  "biaya_kirim_rp",
  "biaya_kirim_per_order_rp",
  "penanggungan_ongkir_rp",
] as const;

export interface BarisCsvLaporan {
  readonly hitungan: HitunganLaporanHarian;
  readonly nominal?: NominalLaporanHarian | null;
}


/** CSV riwayat laporan. `denganNominal` = kolom Rupiah ikut (pemanggil wajib sudah memeriksa izin + TOTP). */
export function csvLaporanHarian(daftar: readonly BarisCsvLaporan[], denganNominal: boolean): string {
  let isi = barisCsv(
    denganNominal ? [...KOLOM_CSV_LAPORAN, ...KOLOM_CSV_LAPORAN_NOMINAL] : KOLOM_CSV_LAPORAN,
  );
  for (const { hitungan: h, nominal } of daftar) {
    const dasar: (string | number | null)[] = [
      h.tanggal,
      h.grup.dibuka,
      h.grup.ditutup,
      h.grup.tercapai,
      h.grup.lanjutSatuan,
      h.grup.ditahan,
      h.grup.batal,
      h.grup.belumDievaluasi,
      h.grup.tingkatTercapaiBp,
      h.grup.pesertaGrupTercapai,
      h.pesanan.tagihanLunas,
      h.pesanan.pesananLunas,
      h.pesanan.pembeliUnik,
      h.pesanan.pesananSelesai,
      h.repeat.pembeli,
      h.repeat.pembeliBerulang,
      h.repeat.repeatRateBp,
      jumlahkan(h.kreditSaldo),
      h.operasional.tinjauanTerbukaTotal,
      h.operasional.grupDitahanTerbuka,
      h.operasional.outboxGagalTotal,
      h.operasional.rekonsiliasi.status,
      h.biayaKirimPerOrder.status,
    ];
    if (!denganNominal) {
      isi += barisCsv(dasar);
      continue;
    }
    if (!nominal) throw new Error(`nominal tanggal ${h.tanggal} tidak tersedia`);
    const t = nominal.tagihanLunas;
    const kredit = Object.values(nominal.kreditSaldoRp).reduce((a, b) => a + BigInt(b), 0n);
    const bk = nominal.biayaKirimPerOrder.status === "TERSEDIA" ? nominal.biayaKirimPerOrder : null;
    isi += barisCsv([
      ...dasar,
      t.totalRp,
      t.saldoDipakaiRp,
      t.ongkirDitagihRp,
      t.subsidiOngkirRp,
      t.biayaAdminRp,
      kredit.toString(),
      bk?.biayaKirimRp ?? null,
      bk?.perOrderRp ?? null,
      bk?.penanggunganTotalRp ?? null,
    ]);
  }
  return isi;
}

// ---------------------------------------------------------------- pembacaan kembali dari DB

/** Pastikan jsonb dari DB berbentuk laporan versi yang dikenal (galat jelas, bukan data rusak diam-diam). */
export function periksaVersiLaporan(nilai: unknown): void {
  const v =
    nilai !== null && typeof nilai === "object" ? (nilai as Record<string, unknown>)["versi"] : null;
  if (typeof v !== "number" || !VERSI_LAPORAN_DIKENAL.includes(v)) {
    throw new Error(`versi laporan harian tidak dikenal: ${JSON.stringify(v)}`);
  }
}
