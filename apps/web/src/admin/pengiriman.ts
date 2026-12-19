// Logika murni panel "Picking & antar" (T-040): format berat, ringkasan hitungan, peringatan slot.
import { LABEL_STATUS_PAKET, type DetailPengirimanWeb } from "./api";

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
