// Logika murni panel "Picking & antar" (T-040): format berat, ringkasan hitungan, peringatan slot.
import { LABEL_STATUS_GRUP, LABEL_STATUS_PAKET, type DetailPengirimanWeb } from "./api";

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

/** Nama berkas unduhan; `kontak` ditandai jelas agar tidak tertukar dengan versi tanpa kontak. */
export function namaBerkas(
  jenis: "picking" | "daftar-antar",
  tanggal: string,
  kontak = false,
): string {
  return `${jenis}-${tanggal}${kontak ? "-BERISI-KONTAK" : ""}.csv`;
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
