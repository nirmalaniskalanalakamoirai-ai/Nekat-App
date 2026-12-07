// Jembatan snapshot katalog (T-025) → masukan promo (T-032). Hanya satuan TAYANG dengan harga sel
// VALID yang dipakai (sumber harga yang sama dengan kartu & detail, PG-6). Data internal server:
// modal & φ tidak pernah dikirim ke klien.
import type { KonfigurasiHarga, Rasional } from "../harga/tipe.js";
import type { InfoSatuanKatalog, ProdukTampil, SnapshotKatalog } from "../katalog/tipe.js";
import { promoUntukProduk, type PromoKartu, type SatuanDampak } from "./dampak.js";
import type { AturanDiskon, KonfigurasiPromo } from "./tipe.js";

const PHI_BEBAS: Rasional = { pembilang: 1, penyebut: 1 };

/** null bila satuan tidak bisa dinilai (modal kosong, PPN belum dikonfigurasi, tanpa harga valid). */
export function satuanDampakDariKatalog(
  info: InfoSatuanKatalog,
  k: KonfigurasiHarga,
): SatuanDampak | null {
  const t = info.tabel;
  if (t.modal === null) return null;
  const phi = info.bebasPpn ? PHI_BEBAS : k.ppnFaktor;
  if (phi === null) return null;
  const harga: SatuanDampak["harga"][number][] = [];
  if (t.sel.SATUAN.valid && t.sel.SATUAN.harga !== null) {
    harga.push({ level: "SATUAN", hargaRp: t.sel.SATUAN.harga });
  }
  // Harga Belanja Bareng hanya bila memang tampil (sama dengan kartu: hargaBelanjaBareng ≠ null).
  if (info.satuan.harga.hargaBelanjaBareng !== null) {
    harga.push({ level: "MITRA_GROSIR", hargaRp: info.satuan.harga.hargaBelanjaBareng });
  }
  if (harga.length === 0) return null;
  return {
    idSatuanJual: info.satuan.id,
    idProduk: info.produkId,
    kategoriIds: info.kategoriIds,
    modalRp: t.modal,
    phi,
    harga,
  };
}

/** Semua satuan tayang di snapshot (pratinjau dampak panel admin). */
export function semuaSatuanDampak(s: SnapshotKatalog, k: KonfigurasiHarga): SatuanDampak[] {
  const hasil: SatuanDampak[] = [];
  for (const info of s.satuanPerId.values()) {
    const x = satuanDampakDariKatalog(info, k);
    if (x) hasil.push(x);
  }
  return hasil;
}

/**
 * Promo kartu/detail untuk satu produk tayang (U-09). SATU fungsi untuk kartu & detail (PG-6);
 * harga tidak disentuh.
 */
export function promoProdukKatalog(
  p: ProdukTampil,
  s: SnapshotKatalog,
  aturan: readonly AturanDiskon[],
  konteks: { readonly sekarang: Date; readonly zonaId: string | null },
  hargaK: KonfigurasiHarga,
  promoK: KonfigurasiPromo,
): PromoKartu | null {
  if (aturan.length === 0) return null;
  const info: InfoSatuanKatalog[] = [];
  for (const v of p.varian) {
    for (const x of v.satuan) {
      const i = s.satuanPerId.get(x.id);
      if (i) info.push(i);
    }
  }
  const pertama = info[0];
  if (!pertama) return null;
  const satuan = info
    .map((i) => satuanDampakDariKatalog(i, hargaK))
    .filter((x): x is SatuanDampak => x !== null);
  return promoUntukProduk(
    aturan,
    { idProduk: p.id, kategoriIds: pertama.kategoriIds, satuan },
    konteks,
    promoK,
  );
}
