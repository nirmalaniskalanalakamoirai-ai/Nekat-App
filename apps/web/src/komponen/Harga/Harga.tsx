// Komponen `Harga` (T-008 §1.4). Satu-satunya tempat angka harga dirender, agar harga kartu = harga
// detail = baris keranjang = halaman grup (PG-6, CLAUDE.md). Masukan hanya `TampilanHargaKartu` dari
// server (lewat `tampilanDariKatalog` untuk katalog); komponen tidak menghitung dan tidak menebak dari
// syarat grup. Promo TIDAK PERNAH dirender di sini (aturan §1.4 no. 7): induk merender chip promo.
//
// Pembaca layar (§1.9): SATU `.sr-only` berisi kalimat utuh di awal blok; semua angka & label visual
// `aria-hidden` agar harga dibaca tepat sekali (TC-UI-12h).
import {
  TEKS_HARGA,
  teksHarga,
  type KodeSatuan,
  type TampilanHargaKartu,
} from "../../harga/format";
import { TEKS } from "../../teks/id";
import "./harga.css";

export type VarianHarga = "kartu" | "detail" | "baris";

export interface HargaProps {
  /** null = harga tidak boleh tampil (offline): diganti "—". */
  readonly tampilan: TampilanHargaKartu | null;
  readonly kode: KodeSatuan;
  readonly varian: VarianHarga;
}

const KELAS_ANGKA: Record<VarianHarga, string> = {
  kartu: "price price--card",
  detail: "price price--detail",
  baris: "price harga__baris",
};

export function Harga({ tampilan, kode, varian }: HargaProps) {
  const teks = tampilan === null ? null : teksHarga(tampilan, kode);
  const kelasAngka = KELAS_ANGKA[varian];
  if (teks === null) {
    return (
      <div className={`harga harga--${varian}`}>
        <span className="sr-only">{TEKS.hargaOfflineSr}</span>
        <span className={kelasAngka} aria-hidden="true">
          —
        </span>
      </div>
    );
  }
  return (
    <div className={`harga harga--${varian}`}>
      <span className="sr-only">{teks.kalimat}</span>
      {teks.labelGrup !== null && (
        <span className="harga__label-grup" aria-hidden="true">
          {teks.labelGrup}
        </span>
      )}
      {/* Aturan 1: coret SEBELUM harga aktif. */}
      {teks.coret !== null && (
        <s className="price--strike" aria-hidden="true">
          {teks.coret}
        </s>
      )}
      <span className={kelasAngka} aria-hidden="true">
        {teks.aktif}
        <span className="harga__per">{teks.perSatuan}</span>
      </span>
      {/* Dua baris terkendali (label / nominal): di kartu 390 px chip tidak patah di tengah frasa. */}
      {teks.nominalGrup !== null && (
        <span className="chip chip--group harga__grup" aria-hidden="true">
          <span className="harga__grup-label">{TEKS_HARGA.belanjaBareng}</span>{" "}
          <span className="harga__grup-nominal">{teks.nominalGrup}</span>
        </span>
      )}
      {teks.catatan !== null && (
        <span className="harga__catatan" aria-hidden="true">
          {teks.catatan}
        </span>
      )}
    </div>
  );
}
