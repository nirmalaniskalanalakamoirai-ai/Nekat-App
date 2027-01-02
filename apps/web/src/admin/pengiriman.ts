// Logika murni panel "Picking & antar" (T-040): format berat, ringkasan hitungan, peringatan slot.
import {
  GalatAdmin,
  LABEL_STATUS_GRUP,
  LABEL_STATUS_PAKET,
  type DetailPengirimanWeb,
  type PaketWeb,
} from "./api";

const fmtAngka = new Intl.NumberFormat("id-ID", { maximumFractionDigits: 3 });

/** Gram → "1,25 kg" (tampilan saja; berat disimpan gram). < 1 kg tetap gram. */
export function formatBerat(gram: number): string {
  if (gram < 1000) return `${fmtAngka.format(gram)} g`;
  return `${fmtAngka.format(gram / 1000)} kg`;
}

/** {"DIKEMAS": 2, "DITERIMA": 1} → "2 Dikemas · 1 Diterima" (urutan label tetap). */
export function ringkasHitungan(
  h: Record<string, number>,
  label: Record<string, string> = LABEL_STATUS_PAKET,
): string {
  const urut = [
    ...Object.keys(label),
    ...Object.keys(h)
      .filter((k) => !(k in label))
      .sort(),
  ];
  const isi = urut.filter((k) => (h[k] ?? 0) > 0).map((k) => `${String(h[k])} ${label[k] ?? k}`);
  return isi.length > 0 ? isi.join(" · ") : "—";
}

/** Peringatan operasional slot (tanpa PII): tampil di atas detail. */
export function peringatanSlot(d: DetailPengirimanWeb): string[] {
  const p: string[] = [];
  if (d.slot.menitSiapPicking === null) {
    p.push(
      "Waktu siap picking slot ini belum diisi: batas tahan & alert picking memakai jam mulai slot (AG-11).",
    );
  }
  const gagal = d.picking.filter((x) => x.status === "GAGAL").length;
  if (gagal > 0) {
    p.push(
      `${String(gagal)} permintaan picking GAGAL setelah dicoba ulang. Tangani di Antrean tinjauan (Picking gagal).`,
    );
  }
  const menunggu = d.picking.filter((x) => x.status === "MENUNGGU").length;
  if (menunggu > 0) {
    p.push(`${String(menunggu)} permintaan picking masih dikirim ulang otomatis ke gudang.`);
  }
  if (d.picking.some((x) => x.jadwalBeda)) {
    p.push(
      "Ada grup yang dipindah slot setelah permintaan picking dibuat; jadwal di permintaan gudang masih jadwal lama (AG-05).",
    );
  }
  if (d.paket.some((x) => x.beratTidakLengkap)) {
    p.push(
      "Ada paket dengan berat barang belum diisi; muatan armada bisa lebih besar dari usulan.",
    );
  }
  if (d.daftarAntar && d.daftarAntar.tanpaArmada.length > 0) {
    p.push(
      `${String(d.daftarAntar.tanpaArmada.length)} paket belum mendapat armada (armada belum diatur atau paket terlalu berat). Atur manual.`,
    );
  }
  return p;
}

/** Nama berkas unduhan; `kontak` ditandai jelas agar tidak tertukar dengan versi tanpa kontak. T-080a: + gudang. */
export function namaBerkas(
  jenis: "picking" | "daftar-antar",
  tanggal: string,
  kontak = false,
  kodeGudang?: string | null,
): string {
  const g = kodeGudang ? `-${kodeGudang.replace(/[^A-Za-z0-9_-]/g, "_")}` : "";
  return `${jenis}-${tanggal}${g}${kontak ? "-BERISI-KONTAK" : ""}.csv`;
}

/**
 * T-080a: unduh/cetak picking & daftar antar hanya per gudang. Slot > 1 gudang terlihat tanpa gudang dipilih →
 * tombol dikunci (server menjawab 422 GUDANG_WAJIB).
 */
export function bolehUnduhPerGudang(d: DetailPengirimanWeb): boolean {
  return (d.gudang?.length ?? 0) <= 1 || (d.gudangDipilih ?? null) !== null;
}

/**
 * T-052c: tanda COD di lembar kurir, mis. "Bayar tunai Rp125.000" (titik ribuan, tanpa pembulatan). Salinan
 * `teksBayarTunai` @nekat/domain (web tidak mengimpor domain, ADR-0001); dijaga tes yang sama.
 */
export function teksBayarTunai(rp: number): string {
  const s = String(rp).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return `Bayar tunai Rp${s}`;
}

/** Tanda COD untuk sel tabel/cetak: "" bila tidak ada tagihan tunai. */
export function selBayarTunai(rp: number | null | undefined): string {
  return rp === null || rp === undefined || !Number.isSafeInteger(rp) || rp <= 0
    ? ""
    : teksBayarTunai(rp);
}

/** Status tagihan pesanan individu (bahasa admin). */
export const LABEL_STATUS_TAGIHAN_INDIVIDU: Record<string, string> = {
  DITERBITKAN: "Belum lunas (bayar di tempat)",
  LUNAS: "Lunas",
  KEDALUWARSA: "Kedaluwarsa",
  DIBATALKAN: "Dibatalkan",
};

/** Label baris permintaan picking: grup → "Grup KODE · status grup"; individu → "Pesanan individu NKT-… · status". */
export function labelPemilikPicking(p: {
  readonly jenis?: "GRUP" | "INDIVIDU";
  readonly kodeGrup: string;
  readonly statusGrup: string;
}): { readonly jenis: string; readonly kode: string; readonly status: string } {
  if (p.jenis === "INDIVIDU") {
    return {
      jenis: "Pesanan individu",
      kode: p.kodeGrup,
      status: LABEL_STATUS_TAGIHAN_INDIVIDU[p.statusGrup] ?? p.statusGrup,
    };
  }
  return {
    jenis: "Grup",
    kode: p.kodeGrup,
    status: LABEL_STATUS_GRUP[p.statusGrup] ?? p.statusGrup,
  };
}

// ---------- T-062 kode ambil drop point (salinan aturan domain; web tidak mengimpor @nekat/domain) ----------

/** Alfabet tanpa karakter ambigu (0/O, 1/I/L), 6 simbol. */
const POLA_KODE_AMBIL = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;

/** Huruf besar, tanpa spasi/tanda hubung (sama dengan domain `normalisasiKodeAmbil`). */
export function normalisasiKodeAmbil(masukan: string): string {
  return masukan.replace(/[\s-]/g, "").toUpperCase();
}

/** 6 simbol tanpa karakter ambigu (0/O, 1/I/L). */
export function kodeAmbilSah(masukan: string): boolean {
  return POLA_KODE_AMBIL.test(normalisasiKodeAmbil(masukan));
}

/**
 * Perubahan status yang butuh TOTP ulang: tidak diambil (F-28), dan serah di drop point TANPA kode ambil
 * (SIAP_DIAMBIL → DITERIMA lewat form status). Serah dengan kode memakai form terpisah.
 */
export function statusButuhTotp(paket: Pick<PaketWeb, "status">, ke: string): boolean {
  return ke === "TIDAK_DIAMBIL" || (paket.status === "SIAP_DIAMBIL" && ke === "DITERIMA");
}

/** Paket menunggu diserahkan di drop point (tombol "Serah dengan kode"). */
export function bisaSerahKode(paket: Pick<PaketWeb, "status" | "dropPoint">): boolean {
  return paket.status === "SIAP_DIAMBIL" && paket.dropPoint !== null;
}

const jamWib = (iso: string) =>
  new Intl.DateTimeFormat("id-ID", {
    timeZone: "Asia/Jakarta",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));

/** Keterangan kode ambil untuk operator (tanpa kode). */
export function keteranganKodeAmbil(paket: Pick<PaketWeb, "kodeAmbil">): string {
  const k = paket.kodeAmbil;
  if (!k) return "Pembeli belum membuka kode ambil di aplikasi.";
  if (k.dipakai) return "Kode ambil sudah dipakai.";
  if (k.diblokir) {
    return "Kode salah terlalu sering: serah dengan kode diblokir. Cocokkan identitas lalu serah dengan TOTP.";
  }
  if (k.terkunciSampai) {
    return `Kode salah berulang: serah dengan kode dikunci sampai ${jamWib(k.terkunciSampai)} WIB.`;
  }
  return "Kode ambil siap dicocokkan.";
}

/** Pesan hasil serah-kode yang gagal (sisa percobaan / terkunci); selain itu pesan server. */
export function pesanSerahKode(e: unknown): string {
  if (!(e instanceof GalatAdmin)) return "Gagal menyerahkan paket.";
  const r = e.rincian as { sisaPercobaan?: unknown; terkunciSampai?: unknown } | null;
  if (e.kode === "KODE_AMBIL_SALAH" && typeof r?.sisaPercobaan === "number") {
    return `Kode ambil salah. Sisa ${String(r.sisaPercobaan)} percobaan sebelum dikunci sementara.`;
  }
  if (e.kode === "KODE_AMBIL_TERKUNCI" && typeof r?.terkunciSampai === "string") {
    return `Kode salah berulang: serah dengan kode dikunci sampai ${jamWib(r.terkunciSampai)} WIB dan dicatat untuk ditinjau. Cocokkan identitas penerima lalu pakai "Ubah status" (serah tanpa kode + kode authenticator).`;
  }
  return e.message;
}
