// `KartuProduk` (T-008 §1) untuk katalog (T-026, final T-027).
// Data = respons nyata GET /api/katalog/produk (T-025). Tidak ada harga dihitung di klien: blok `Harga`
// menerima `tampilanSatuan(satuan)`, fungsi yang SAMA dengan detail (PG-6). Promo = chip terpisah di
// luar `Harga`. Progres grup = chip pendek dari induk (`chipKartu`, T-008 §1.6 / U-02).
//
// T-064 (KP-01): harga kartu = konteks SESI dari server (harga grup + coret harga satuan bila tepat satu
// grup berjalan yang syaratnya terpenuhi; selain itu konteks KATALOG), lewat `tampilanSatuan` yang sama
// dengan detail. "+" mengikuti U-03 (induk: keranjang biasa / grup / lembar "Masukkan ke mana?").
//
// - Tautan memakai slug produk (DP-01; id bila belum ada slug). `foto.alt` belum ada → foto dekoratif.
// - Stok `TERBATAS`/`sisa` belum ada → baris "Sisa {n}" tidak dirender.
// - `TIDAK_DIKETAHUI` (IG-02): chip "Stok sedang dicek", tombol "+" TETAP aktif (tagihan ditahan sampai
//   stok terkonfirmasi); foto tidak diabukan (bukan stok habis).
import { useEffect, useId, useRef, type ReactNode } from "react";
import { Link } from "react-router";
import type { ChipProgres as DataChip } from "../../grup/progres";
import { labelSatuan, satuanPendek } from "../../harga/format";
import { tampilanSatuan, type KartuProdukApi } from "../../katalog/api";
import { pathDetail } from "../../katalog/detail";
import { Ikon } from "../../layout/Ikon";
import { QTY_MAKS } from "../../keranjang/keranjang";
import { TEKS } from "../../teks/id";
import { Harga } from "../Harga/Harga";
import { ChipProgres } from "../ProgresGrup/ProgresGrup";
import { Stepper } from "../Stepper/Stepper";
import { putuskanKartu, teksPromo } from "./tampilan";
import "./kartu-produk.css";

export interface KartuProdukProps {
  readonly data: KartuProdukApi;
  /** Jumlah satuan ini di keranjang (sementara) zona aktif. */
  readonly qty: number;
  readonly online: boolean;
  /**
   * id elemen yang menjelaskan alasan tingkat halaman tombol beli nonaktif (mis. zona belum
   * dipilih); null = tidak ada alasan halaman.
   */
  readonly alasanHalaman: string | null;
  readonly onTambah: (data: KartuProdukApi) => void;
  readonly onUbahQty: (data: KartuProdukApi, qty: number) => void;
  /** Chip progres grup (T-008 §1.6); null = netral (tanpa login / tanpa grup / tidak relevan). */
  readonly chipProgres?: DataChip | null;
  /** Waktu acuan "s.d. hari ini/besok" promo (dari induk; render tetap murni). */
  readonly sekarangMs: number;
  /** T-064: barang ini sedang dikirim ke grup → "+" sementara nonaktif (cegah tambah ganda). */
  readonly sedangMenambah?: boolean;
  /** T-064 (U-03): tujuan "+" untuk nama aksesibel tombol (keranjang biasa / Grupmu / pilih). */
  readonly tujuanTambah?: "KERANJANG" | "GRUP" | "PILIH";
}

export function KartuProduk({
  data,
  qty,
  online,
  alasanHalaman,
  onTambah,
  onUbahQty,
  chipProgres = null,
  sekarangMs,
  sedangMenambah = false,
  tujuanTambah = "KERANJANG",
}: KartuProdukProps) {
  const idNama = useId();
  const idStatus = useId();
  const s = data.satuan;
  const pendek = satuanPendek(s.kode);
  const t = putuskanKartu({ data, qty, online, alasanHalaman });
  const labelProduk = t.labelStok;
  const alasan = t.alasanHalaman;
  const bolehBeli = t.bolehBeli;
  const promo = t.tampilHarga ? teksPromo(data.promo, sekarangMs) : null;

  // Fokus tidak hilang saat "+" berganti stepper dan sebaliknya (T-007 AX5).
  const refCepat = useRef<HTMLButtonElement>(null);
  const refStepper = useRef<HTMLButtonElement>(null);
  const pindahFokus = useRef<"stepper" | "cepat" | null>(null);
  useEffect(() => {
    if (pindahFokus.current === "stepper" && qty > 0) refStepper.current?.focus();
    if (pindahFokus.current === "cepat" && qty === 0) refCepat.current?.focus();
    pindahFokus.current = null;
  }, [qty]);

  let aksiCepat: ReactNode = null;
  if (t.aksi !== "STEPPER") {
    if (t.aksi === "TEKS_HABIS") {
      // K-20 / TC-UI-06: bukan tombol, tidak fokusable.
      aksiCepat = <p className="kartu__habis">{TEKS.stokHabisPendek}</p>;
    } else {
      aksiCepat = (
        <button
          ref={refCepat}
          type="button"
          className="kartu__tambah"
          aria-label={
            tujuanTambah === "GRUP"
              ? TEKS.tambahAriaGrup(pendek, data.nama)
              : tujuanTambah === "PILIH"
                ? TEKS.tambahAriaPilih(pendek, data.nama)
                : TEKS.tambahAria(pendek, data.nama)
          }
          disabled={!bolehBeli || sedangMenambah}
          aria-busy={sedangMenambah ? true : undefined}
          aria-describedby={
            bolehBeli ? undefined : (alasan ?? (labelProduk !== null ? idStatus : undefined))
          }
          onClick={() => {
            pindahFokus.current = "stepper";
            onTambah(data);
          }}
        >
          <Ikon nama="tambah" />
        </button>
      );
    }
  }

  return (
    <article className="kartu" aria-labelledby={idNama}>
      <Link to={pathDetail(data)} className="kartu__tautan">
        <figure className={t.fotoAbu ? "kartu__foto kartu__foto--habis" : "kartu__foto"}>
          {data.gambarUrl ? (
            <img
              src={data.gambarUrl}
              alt=""
              width={320}
              height={320}
              loading="lazy"
              decoding="async"
            />
          ) : (
            <span className="kartu__foto-kosong">
              <Ikon nama="gambar" ukuran={32} />
            </span>
          )}
          {labelProduk !== null && t.tampilHarga && (
            <span id={idStatus} className="chip kartu__status">
              {labelProduk}
            </span>
          )}
        </figure>
        <h3 id={idNama} className="kartu__nama">
          {data.nama}
        </h3>
      </Link>
      {aksiCepat !== null && <div className="kartu__aksi">{aksiCepat}</div>}

      <div className="kartu__bawah">
        <p className="kartu__satuan">{TEKS.kartuPer(labelSatuan(s))}</p>
        <Harga tampilan={t.tampilHarga ? tampilanSatuan(s) : null} kode={s.kode} varian="kartu" />
        {/* Promo SELALU elemen terpisah dari `Harga` (CLAUDE.md, TC-UI-03); tanpa promo = tanpa ruang. */}
        {promo !== null && (
          <p className="chip chip--promo kartu__promo">
            <span className="sr-only">Promo: </span>
            {promo}
          </p>
        )}
        {chipProgres !== null && t.tampilHarga && <ChipProgres chip={chipProgres} />}
        {qty > 0 && (
          <Stepper
            nama={data.nama}
            qty={qty}
            bolehTambah={bolehBeli && qty < QTY_MAKS}
            alasanTambahNonaktif={alasan ?? (labelProduk !== null ? idStatus : undefined)}
            refTambah={refStepper}
            onTambah={() => {
              onUbahQty(data, qty + 1);
            }}
            onKurangi={() => {
              if (qty <= 1) pindahFokus.current = "cepat";
              onUbahQty(data, qty - 1);
            }}
          />
        )}
      </div>
    </article>
  );
}
