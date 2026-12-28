// Penyusunan tagihan anggota grup (T-033b). Fungsi murni, deterministik, waktu sebagai argumen.
// Spesifikasi: docs/spec/T-033b-checkout-tagihan.md §3.
//
// Urutan per peserta berbarang:
//   1. Snapshot baris (K-15/P-08): `jenisHargaBaris` engine T-020 atas TabelHarga snapshot katalog yang
//      sama dengan kartu (PG-6) dengan syarat grup saat terbit (K-09/K-14/K-18/P-05/K-27/P-21).
//   2. Ongkir grup (O-03) dibagi `bagiOngkir` ke peserta ANTAR_RUMAH (K-25; K-44 & O-04 DIPUTUSKAN 24 Des 2026 sementara).
//   3. Diskon & gratis ongkir lewat engine T-032 per akun (engine-harga §6.1.5): P-15 tidak menumpuk,
//      P-13 minimal belanja sesudah diskon, P-20 subsidi per harga barang, PG-3 dengan β (K-16).
//   4. Biaya admin per akun (K-06/K-26; kosong = tidak ditagih), total.
// Semua uang BigInt; hasil wajib bilangan bulat aman. Tidak ada baris di bawah modal: PG-1 tanpa PPN
// (K-28) dan nilai bersih setelah promo ≥ modal × (1 + β) diperiksa ulang (pertahanan berlapis).
import { keRupiah, RupiahTidakValidError, type Rupiah } from "@nekat/shared";
import { hitungSyaratGrup, type BarisKeranjangGrup } from "../grup/keranjang.js";
import { STATUS_PENGUMPULAN } from "../grup/tipe.js";
import { jenisHargaBaris } from "../harga/baris.js";
import { cekKesegaranModal, kunciVersiHargaTabel } from "../harga/hitung.js";
import type { Rasional } from "../harga/tipe.js";
import type { InfoSatuanKatalog } from "../katalog/tipe.js";
import { bagiOngkir, tentukanPenerimaSisa } from "../ongkir/hitung.js";
import { evaluasiDiskon, evaluasiGratisOngkir } from "../promo/evaluasi.js";
import { batasBawahValid, lolosPagarPromo } from "../promo/pagar.js";
import type { BarisPromo } from "../promo/tipe.js";
import {
  GalatCheckout,
  type BarisBarangRencana,
  type HasilSusunTagihan,
  type MasukanSusunTagihan,
  type PesertaCheckout,
  type RincianPeserta,
  type RingkasanUang,
} from "./tipe.js";

const MAKS = BigInt(Number.MAX_SAFE_INTEGER);
const SATU: Rasional = { pembilang: 1, penyebut: 1 };

const banding = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** BigInt → Rupiah; di luar batas aman → galat NOMINAL_TIDAK_VALID (tidak pernah dipotong diam-diam). */
function rp(v: bigint): Rupiah {
  if (v < 0n || v > MAKS) throw new GalatCheckout("NOMINAL_TIDAK_VALID");
  return keRupiah(Number(v));
}

function gagal(e: unknown): HasilSusunTagihan {
  if (e instanceof GalatCheckout) return { ok: false, galat: e };
  // T-032 §5a.4: nilai promo di luar integer aman → galat bisnis jelas, bukan 500.
  if (e instanceof RupiahTidakValidError) {
    return { ok: false, galat: new GalatCheckout("NOMINAL_TIDAK_VALID") };
  }
  throw e;
}

const barisBerbarang = (p: PesertaCheckout) =>
  p.baris.filter((b) => Number.isSafeInteger(b.qty) && b.qty > 0);

function namaSnapshot(info: InfoSatuanKatalog): string {
  const varian = info.namaVarian ? ` ${info.namaVarian}` : "";
  return `${info.namaProduk}${varian} · ${info.satuan.label}`;
}

/** Bagian masukan yang dibutuhkan snapshot baris (dipakai juga pesanan individu T-051). */
export interface KonteksSnapshotBaris {
  readonly konfig: Pick<MasukanSusunTagihan["konfig"], "harga" | "batasUsiaModalMenit">;
  readonly sekarang: Date;
}

/**
 * Snapshot satu baris (langkah 1). Melempar GalatCheckout bila tidak bisa dijual tanpa melanggar pagar.
 * `syaratTerpenuhi = false` = harga di luar grup (pesanan individu F-27: SATUAN, atau GROSIR_MOQ bila qty ≥ MOQ
 * Mitra Grosir sesuai engine T-020/P-05 — jalur yang sama dengan kartu produk).
 */
export function snapshotBaris(
  info: InfoSatuanKatalog | undefined,
  satuanJualId: string,
  qty: number,
  syaratTerpenuhi: boolean,
  m: KonteksSnapshotBaris,
): Omit<BarisBarangRencana, "potonganRp" | "subsidiOngkirRp"> {
  if (!info) throw new GalatCheckout("PRODUK_TIDAK_TAYANG", { satuanJualIds: [satuanJualId] });
  const h = jenisHargaBaris(info.tabel, qty, syaratTerpenuhi);
  const modal = info.tabel.modal;
  if (!h.ok || modal === null) {
    throw new GalatCheckout("PRODUK_TIDAK_TAYANG", { satuanJualIds: [satuanJualId] });
  }
  // P-10 (H14): modal snapshot harus segar saat tagihan terbit (katalog sengaja tidak memeriksanya).
  if (
    m.konfig.batasUsiaModalMenit !== null &&
    cekKesegaranModal(
      info.tabel,
      { ...m.konfig.harga, batasUsiaModalMenit: m.konfig.batasUsiaModalMenit },
      m.sekarang,
    ).length > 0
  ) {
    throw new GalatCheckout("STOK_SEDANG_DICEK", { satuanJualIds: [satuanJualId] });
  }
  const phi = info.bebasPpn ? SATU : m.konfig.harga.ppnFaktor;
  // Produk kena PPN tanpa φ tidak pernah tayang (PPN_BELUM_DIKONFIGURASI); tetap gagal tertutup.
  if (phi === null || phi.penyebut <= 0 || phi.pembilang < phi.penyebut) {
    throw new GalatCheckout("PRODUK_TIDAK_TAYANG", { satuanJualIds: [satuanJualId] });
  }
  const D = BigInt(h.nilai.harga);
  // PG-1 tanpa PPN (K-28, P-16): D × φ_penyebut > M × φ_pembilang.
  if (!(D * BigInt(phi.penyebut) > BigInt(modal) * BigInt(phi.pembilang))) {
    throw new GalatCheckout("DI_BAWAH_MODAL", { satuanJualIds: [satuanJualId] });
  }
  return {
    idBaris: satuanJualId,
    satuanJualId,
    produkId: info.produkId,
    skuId: info.satuan.skuId,
    isiSatuanDasar: info.satuan.isi,
    namaSnapshot: namaSnapshot(info),
    qty,
    jenisHarga: h.nilai.jenis,
    levelHarga: h.nilai.jenis === "SATUAN" ? "SATUAN" : "MITRA_GROSIR",
    hargaRp: h.nilai.harga,
    modalRp: keRupiah(modal),
    bebasPpn: info.bebasPpn,
    phi,
    nilaiRp: rp(D * BigInt(qty)),
    kanonikVersi: kunciVersiHargaTabel(
      info.tabel,
      { bebasPpn: info.bebasPpn, kategoriIds: info.kategoriIds },
      m.konfig.harga,
    ),
  };
}

/** Lantai keras per baris setelah promo (pertahanan berlapis atas engine T-032). */
export function cekLantaiBaris(b: BarisBarangRencana, batasBawahBp: number | null): void {
  const bersih = BigInt(b.nilaiRp) - BigInt(b.potonganRp) - BigInt(b.subsidiOngkirRp);
  const kanan = BigInt(b.modalRp) * BigInt(b.qty) * BigInt(b.phi.pembilang);
  const lolosModal = bersih >= 0n && bersih * BigInt(b.phi.penyebut) >= kanan;
  const pakaiPromo = b.potonganRp > 0 || b.subsidiOngkirRp > 0;
  const lolosBeta =
    !pakaiPromo ||
    (batasBawahValid(batasBawahBp) &&
      lolosPagarPromo(
        { hargaRp: b.hargaRp, qty: b.qty, modalRp: b.modalRp, phi: b.phi },
        BigInt(b.potonganRp) + BigInt(b.subsidiOngkirRp),
        batasBawahBp,
      ));
  if (!lolosModal || !lolosBeta) {
    throw new GalatCheckout("DI_BAWAH_MODAL", { satuanJualIds: [b.satuanJualId] });
  }
}

function jumlah(daftar: readonly RingkasanUang[]): RingkasanUang {
  const s = (f: (x: RingkasanUang) => number) => rp(daftar.reduce((t, x) => t + BigInt(f(x)), 0n));
  return {
    subtotalBarangRp: s((x) => x.subtotalBarangRp),
    potonganRp: s((x) => x.potonganRp),
    biayaAdminRp: s((x) => x.biayaAdminRp),
    ongkirRp: s((x) => x.ongkirRp),
    subsidiOngkirRp: s((x) => x.subsidiOngkirRp),
    totalRp: s((x) => x.totalRp),
  };
}

/**
 * Susun rencana tagihan seluruh grup. Dipakai SAMA oleh pratinjau (tanpa kunci) dan penerbitan (di dalam
 * transaksi berkunci, data dibaca ulang). Tidak memeriksa "Siap", status grup, slot, atau stok
 * (`cekBolehTerbit` & repo).
 */
export function susunTagihanGrup(m: MasukanSusunTagihan): HasilSusunTagihan {
  try {
    return { ok: true, rencana: susun(m) };
  } catch (e) {
    return gagal(e);
  }
}

function susun(m: MasukanSusunTagihan) {
  const peserta = [...m.peserta].sort((a, b) => banding(a.pesertaId, b.pesertaId));

  // Baris tidak tayang dikumpulkan lebih dulu (host melihat daftar lengkap, bukan satu per satu).
  const tidakTayang = new Set<string>();
  for (const p of peserta) {
    for (const b of barisBerbarang(p))
      if (!m.satuan.has(b.satuanJualId)) tidakTayang.add(b.satuanJualId);
  }
  if (tidakTayang.size > 0) {
    throw new GalatCheckout("PRODUK_TIDAK_TAYANG", {
      satuanJualIds: [...tidakTayang].sort(banding),
    });
  }

  // K-23/K-17: syarat dihitung ulang dari baris (bukan cache grup), BigInt (T-022a §1).
  const semua: BarisKeranjangGrup[] = peserta.flatMap((p) =>
    barisBerbarang(p).map((b) => ({ akunId: p.akunId, satuanJualId: b.satuanJualId, qty: b.qty })),
  );
  const syarat = hitungSyaratGrup(semua, m.satuan, {
    minAkun: m.grup.minAkun,
    minTotalRp: m.konfig.minTotalRp,
  });
  if (syarat.totalJenuh) throw new GalatCheckout("NOMINAL_TIDAK_VALID");
  const paksaSatuan = m.hargaSatuanPaksa === true;
  if (syarat.kurangAkun > 0 && !paksaSatuan) {
    throw new GalatCheckout("KURANG_AKUN", { jumlah: syarat.kurangAkun });
  }
  // K-11 lanjut harga satuan (T-069): harga grup tidak berlaku walau syarat total terpenuhi.
  const syaratHarga = syarat.terpenuhi && !paksaSatuan;

  const berbarang = peserta.filter((p) => barisBerbarang(p).length > 0);
  const tanpaBarang = peserta.filter((p) => barisBerbarang(p).length === 0).map((p) => p.pesertaId);
  const belumPilih = berbarang.filter((p) => p.caraKirim === null).length;
  if (belumPilih > 0) throw new GalatCheckout("TUJUAN_BELUM_DIPILIH", { jumlah: belumPilih });

  // Langkah 2: pembagian ongkir grup (K-25/K-44/O-04).
  const antar = berbarang.filter((p) => p.caraKirim === "ANTAR_RUMAH");
  if (!Number.isSafeInteger(m.ongkirGrupRp) || m.ongkirGrupRp < 0) {
    throw new GalatCheckout("NOMINAL_TIDAK_VALID");
  }
  if (antar.length === 0 && m.ongkirGrupRp !== 0) {
    throw new GalatCheckout("ONGKIR_TIDAK_TERSEDIA", { kodeOngkir: "TIDAK_ADA_PESERTA_ANTAR" });
  }
  const hostPeserta = peserta.find((p) => p.akunId === m.grup.hostAkunId);
  const penerimaSisa = tentukanPenerimaSisa(
    hostPeserta?.pesertaId ?? "",
    antar.map((p) => ({ pesertaId: p.pesertaId, bergabungPada: p.bergabungPada })),
  );
  const bagi = bagiOngkir(
    m.ongkirGrupRp,
    antar.map((p) => p.pesertaId),
    penerimaSisa,
  );
  if (!bagi.ok) throw new GalatCheckout("ONGKIR_TIDAK_TERSEDIA", { kodeOngkir: bagi.kode });

  const biayaAdmin = m.konfig.biayaAdminRp ?? keRupiah(0);
  const beta = m.konfig.promo.batasBawahBp;

  const rincian: RincianPeserta[] = berbarang.map((p) => {
    const dasar = barisBerbarang(p).map((b) =>
      snapshotBaris(m.satuan.get(b.satuanJualId), b.satuanJualId, b.qty, syaratHarga, m),
    );
    const barisPromo: BarisPromo[] = dasar.map((b) => {
      const info = m.satuan.get(b.satuanJualId);
      return {
        idBaris: b.idBaris,
        idSatuanJual: b.satuanJualId,
        idProduk: b.produkId,
        kategoriIds: info?.kategoriIds ?? [],
        hargaRp: b.hargaRp,
        qty: b.qty,
        modalRp: b.modalRp,
        phi: b.phi,
      };
    });
    const bolehPromo = (id: string) => !m.promo.dikecualikan.has(`${p.akunId}:${id}`);
    const konteks = {
      sekarang: m.sekarang,
      zonaId: m.grup.zonaId,
      levelAkun: p.levelAkun ?? "SATUAN",
      pemakaianAkun: m.promo.pemakaianAkun.get(p.akunId) ?? new Map<string, number>(),
    };
    // Level akun tak dikenal → tanpa promo (gagal tertutup, DS-03).
    const diskon = evaluasiDiskon(
      barisPromo,
      p.levelAkun === null ? [] : m.promo.diskon.filter((a) => bolehPromo(a.id)),
      konteks,
      m.konfig.promo,
    );
    const ongkirBagian = bagi.bagian.get(p.pesertaId) ?? 0;
    const gratis = evaluasiGratisOngkir(
      barisPromo,
      diskon.baris,
      ongkirBagian,
      p.levelAkun === null ? [] : m.promo.gratisOngkir.filter((a) => bolehPromo(a.id)),
      konteks,
      m.konfig.promo,
    );
    const potPerBaris = new Map(diskon.baris.map((x) => [x.idBaris, x.potonganRp]));
    const subPerBaris = new Map(
      gratis.status === "BERLAKU" ? gratis.baris.map((x) => [x.idBaris, x.subsidiRp]) : [],
    );
    const baris: BarisBarangRencana[] = dasar.map((b) => {
      const lengkap = {
        ...b,
        potonganRp: potPerBaris.get(b.idBaris) ?? keRupiah(0),
        subsidiOngkirRp: subPerBaris.get(b.idBaris) ?? keRupiah(0),
      };
      cekLantaiBaris(lengkap, beta);
      return lengkap;
    });
    const subtotal = baris.reduce((s, b) => s + BigInt(b.nilaiRp), 0n);
    const potongan = baris.reduce((s, b) => s + BigInt(b.potonganRp), 0n);
    const subsidi = baris.reduce((s, b) => s + BigInt(b.subsidiOngkirRp), 0n);
    const ongkir = BigInt(ongkirBagian);
    if (potongan > subtotal || subsidi > ongkir) throw new GalatCheckout("NOMINAL_TIDAK_VALID");
    const total = subtotal - potongan + BigInt(biayaAdmin) + ongkir - subsidi;
    return {
      pesertaId: p.pesertaId,
      akunId: p.akunId,
      peran: p.peran,
      caraKirim: p.caraKirim ?? "DROP_POINT",
      baris,
      subtotalBarangRp: rp(subtotal),
      potonganRp: rp(potongan),
      biayaAdminRp: biayaAdmin,
      ongkirRp: rp(ongkir),
      subsidiOngkirRp: rp(subsidi),
      totalRp: rp(total),
      diskonAturanId: diskon.totalPotonganRp > 0 ? diskon.aturanId : null,
      gratisOngkir: {
        status: gratis.status,
        aturanId: gratis.status === "BERLAKU" ? gratis.aturanId : null,
        alasan: gratis.alasan,
        jalanKeluar: gratis.jalanKeluar,
      },
      statusPpn: baris.every((b) => b.bebasPpn) ? "BEBAS_PPN" : "MENUNGGU_KONSULTAN",
      peringatanAdmin: [...diskon.peringatanAdmin, ...gratis.peringatanAdmin],
    };
  });

  return {
    syarat,
    jenisHargaGrup: syaratHarga ? ("GRUP" as const) : ("SATUAN" as const),
    peserta: rincian,
    tanpaBarang,
    ongkir: { grupRp: rp(BigInt(m.ongkirGrupRp)), penerimaSisaPesertaId: penerimaSisa },
    gabungan: jumlah(rincian),
  };
}

// ---------------------------------------------------------------------------------------------
// Guard penerbitan (K-22, A-04, G2) — dicek di dalam kunci grup oleh repo.
// ---------------------------------------------------------------------------------------------

export interface MasukanCekTerbit {
  readonly akunSesiId: string;
  readonly hostAkunId: string;
  readonly statusGrup: string;
  readonly statusSlot: string;
  readonly cutOffPada: Date;
  /** `invoice.ttl_menit` (F-26). null = belum diisi → gagal tertutup (TT-02). */
  readonly ttlMenit: number | null;
  readonly sekarang: Date;
  readonly peserta: readonly PesertaCheckout[];
}

/**
 * K-22: hanya host; grup masih mengumpulkan; slot DIBUKA; A-04 `sekarang + TTL ≤ cut-off`; semua anggota
 * berbarang selain host sudah "Siap" (host menekan "Terbitkan" = siap). Melempar GalatCheckout.
 */
export function cekBolehTerbit(m: MasukanCekTerbit): void {
  if (m.akunSesiId !== m.hostAkunId) throw new GalatCheckout("BUKAN_HOST");
  if (!(STATUS_PENGUMPULAN as readonly string[]).includes(m.statusGrup)) {
    throw new GalatCheckout("GRUP_TUTUP");
  }
  if (m.statusSlot !== "DIBUKA") throw new GalatCheckout("SLOT_DITUTUP");
  if (m.ttlMenit === null || !Number.isSafeInteger(m.ttlMenit) || m.ttlMenit <= 0) {
    throw new GalatCheckout("KONFIGURASI_BELUM_SIAP");
  }
  if (m.sekarang.getTime() + m.ttlMenit * 60_000 > m.cutOffPada.getTime()) {
    throw new GalatCheckout("MELEWATI_BATAS_TERBIT");
  }
  const belum = m.peserta.filter(
    (p) => p.akunId !== m.hostAkunId && barisBerbarang(p).length > 0 && !p.siap,
  ).length;
  if (belum > 0) throw new GalatCheckout("ANGGOTA_BELUM_SIAP", { jumlah: belum });
}

/**
 * T-069 J-04 (K-39, N-07): penerbitan otomatis oleh SISTEM. Tanpa syarat host/Siap (pengeluaran anggota belum Siap
 * sudah dilakukan J-04 di transaksi sebelumnya; anggota dilindungi CK-12 ikut ditagih). Grup masih mengumpulkan,
 * slot DIBUKA, TTL terisi, dan SEBELUM cut-off: tagihan kedaluwarsa tepat di cut-off (A-04 tidak dilonggarkan).
 */
export function cekBolehTerbitOtomatis(m: {
  readonly statusGrup: string;
  readonly statusSlot: string;
  readonly cutOffPada: Date;
  readonly ttlMenit: number | null;
  readonly sekarang: Date;
}): void {
  if (!(STATUS_PENGUMPULAN as readonly string[]).includes(m.statusGrup)) {
    throw new GalatCheckout("GRUP_TUTUP");
  }
  if (m.statusSlot !== "DIBUKA") throw new GalatCheckout("SLOT_DITUTUP");
  if (m.ttlMenit === null || !Number.isSafeInteger(m.ttlMenit) || m.ttlMenit <= 0) {
    throw new GalatCheckout("KONFIGURASI_BELUM_SIAP");
  }
  if (m.sekarang.getTime() >= m.cutOffPada.getTime()) {
    throw new GalatCheckout("MELEWATI_BATAS_TERBIT");
  }
}

const barisSidik = (p: PesertaCheckout) =>
  [...barisBerbarang(p)]
    .sort((a, b) => banding(a.satuanJualId, b.satuanJualId))
    .map((b) => [b.satuanJualId, b.qty]);

/**
 * Sidik data yang memengaruhi tagihan (peserta, tujuan, isi keranjang, level, Siap, pakai saldo, total
 * disetujui). Pratinjau & ongkir dihitung di luar transaksi; di dalam kunci sidik dihitung ulang dan harus
 * sama, selain itu transaksi diulang dari awal (data berubah di antara dua langkah).
 */
export function sidikCheckout(peserta: readonly PesertaCheckout[]): string {
  return JSON.stringify(
    [...peserta]
      .sort((a, b) => banding(a.pesertaId, b.pesertaId))
      .map((p) => [
        p.pesertaId,
        p.akunId,
        p.peran,
        p.levelAkun,
        p.caraKirim,
        p.tujuanId,
        p.siap,
        p.pakaiSaldo,
        p.totalDisetujuiRp,
        barisSidik(p),
      ]),
  );
}

/**
 * Sidik ISI grup tanpa status persetujuan (Siap / pakai saldo / total disetujui): dipakai saat anggota menekan
 * Siap — total yang ia setujui dihitung dari isi ini dan wajib masih sama di dalam kunci (CK-11).
 */
export function sidikIsiCheckout(peserta: readonly PesertaCheckout[]): string {
  return JSON.stringify(
    [...peserta]
      .sort((a, b) => banding(a.pesertaId, b.pesertaId))
      .map((p) => [
        p.pesertaId,
        p.akunId,
        p.peran,
        p.levelAkun,
        p.caraKirim,
        p.tujuanId,
        barisSidik(p),
      ]),
  );
}

/**
 * CK-11: saldo anggota hanya dipakai bila ia memilih pakai saldo DAN total tagihannya saat terbit tidak melebihi
 * total yang ia setujui saat menekan Siap. Selain itu tagihan terbit tanpa saldo (anggota membayar sendiri).
 */
export function bolehDebitSaldoAnggota(p: PesertaCheckout, totalTerbitRp: number): boolean {
  return p.pakaiSaldo && p.totalDisetujuiRp !== null && totalTerbitRp <= p.totalDisetujuiRp;
}

/** Pola kunci idempotensi dari klien (teknis): 8–100 karakter aman. */
export const POLA_KUNCI_TERBIT = /^[A-Za-z0-9_:-]{8,100}$/;

/** Kunci deterministik bila klien tidak mengirim kunci: satu penerbitan per grup (K-22). */
export const kunciTerbitBawaan = (grupId: string) => `terbit:${grupId}`;

/** Kunci outbox WA-04 (T-010 §2.1). */
export const kunciWaTagihanTerbit = (invoiceId: string, akunId: string) =>
  `wa:tagihan_terbit:invoice:${invoiceId}:${akunId}`;

/** Kunci outbox WA-04b (mode HOST, anggota non-host). */
export const kunciWaTagihanDibayarHost = (invoiceId: string, akunId: string) =>
  `wa:tagihan_dibayar_host:invoice:${invoiceId}:${akunId}`;

// ---------------------------------------------------------------------------------------------
// Ongkir grup (O-03, CK-02)
// ---------------------------------------------------------------------------------------------

export interface MuatanPesertaAntar {
  readonly pesertaId: string;
  /** Σ berat × qty (gram) keranjang peserta. */
  readonly beratGram: number;
  /** Berat satu unit terberat (gram). */
  readonly beratUnitTerberatGram: number;
  /** Jarak gudang penerima → alamat peserta (meter). */
  readonly jarakMeter: number;
}

/**
 * O-03 (rekomendasi: ongkir per grup, satu rute) tanpa sumber rute multi-titik (O-02): satu kiriman dengan
 * berat = Σ berat semua peserta antar rumah dan jarak = jarak TERJAUH dari gudang penerima (CK-02 DEFAULT).
 * null bila masukan tidak valid / tidak ada peserta.
 */
export function rangkumMuatanGrup(
  muatan: readonly MuatanPesertaAntar[],
): { beratGram: number; beratUnitTerberatGram: number; jarakMeter: number } | null {
  if (muatan.length === 0) return null;
  let berat = 0n;
  let terberat = 0;
  let jarak = 0;
  for (const x of muatan) {
    if (
      ![x.beratGram, x.beratUnitTerberatGram, x.jarakMeter].every(
        (n) => Number.isSafeInteger(n) && n >= 0,
      )
    ) {
      return null;
    }
    berat += BigInt(x.beratGram);
    terberat = Math.max(terberat, x.beratUnitTerberatGram);
    jarak = Math.max(jarak, x.jarakMeter);
  }
  if (berat > MAKS) return null;
  return { beratGram: Number(berat), beratUnitTerberatGram: terberat, jarakMeter: jarak };
}
