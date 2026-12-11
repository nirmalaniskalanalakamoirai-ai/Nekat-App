// `PemilihSatuan` (T-008 §2) untuk detail produk H-03 (T-028). Radio native di dalam fieldset: panah
// memindah pilihan, opsi nonaktif dilewati (TC-UI-27). Harga tiap opsi lewat `Harga` + `tampilanSatuan`
// (fungsi yang SAMA dengan kartu, PG-6). Tanpa chip promo di opsi (promo tampil sekali di detail).
//
// Belum ada di API (dicatat di spes T-028): `setaraPerPcs` (U-01) → baris "setara" tidak dirender;
// stok `TERBATAS`/`sisa` → baris "Sisa {n}" tidak dirender.
import { useId } from "react";
import { tampilanSatuan } from "../../katalog/api";
import type { OpsiSatuan } from "../../katalog/detail";
import { TEKS } from "../../teks/id";
import { Harga } from "../Harga/Harga";
import "./pemilih-satuan.css";

export interface PemilihSatuanProps {
  readonly opsi: readonly OpsiSatuan[];
  readonly terpilih: string | null;
  readonly onPilih: (idSatuan: string) => void;
  /** Offline: harga "—" (T-008 §2.4), pilihan tetap bisa diganti. */
  readonly online: boolean;
}

export function PemilihSatuan({ opsi, terpilih, onPilih, online }: PemilihSatuanProps) {
  const nama = useId();
  const idLegend = useId();
  const tunggal = opsi.length === 1 ? opsi[0] : undefined;
  if (opsi.length === 0) return null;
  if (tunggal) {
    // TC-UI-24: satu opsi → teks statis, tanpa radiogroup.
    return <p className="pilih-satuan__tunggal">{TEKS.satuanTunggal(tunggal.label)}</p>;
  }
  const semuaHabis = opsi.every((o) => o.nonaktif);
  return (
    <fieldset className="pilih-satuan" disabled={semuaHabis}>
      <legend id={idLegend} className="pilih-satuan__legend">
        {TEKS.satuanLegend}
      </legend>
      <div className="pilih-satuan__daftar" role="radiogroup" aria-labelledby={idLegend}>
        {opsi.map((o) => {
          const s = o.satuan;
          const dipilih = s.id === terpilih;
          const stok = o.nonaktif
            ? TEKS.satuanHabis
            : s.statusStok === "TIDAK_DIKETAHUI"
              ? TEKS.satuanDicek
              : null;
          return (
            <label
              key={s.id}
              className={[
                "opsi",
                dipilih ? "opsi--dipilih" : "",
                o.nonaktif ? "opsi--nonaktif" : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <input
                type="radio"
                className="opsi__radio"
                name={nama}
                value={s.id}
                checked={dipilih}
                disabled={o.nonaktif}
                onChange={() => {
                  onPilih(s.id);
                }}
              />
              <span className="opsi__isi">
                <span className="opsi__nama">{o.label}</span>
                <Harga tampilan={online ? tampilanSatuan(s) : null} kode={s.kode} varian="baris" />
                {stok !== null && <span className="opsi__stok">{stok}</span>}
              </span>
              <span className="opsi__tanda" aria-hidden="true" />
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
