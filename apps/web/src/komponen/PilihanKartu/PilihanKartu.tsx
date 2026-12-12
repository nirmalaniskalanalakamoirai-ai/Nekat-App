// Grup radio berbentuk kartu (T-033c): drop point, slot kirim, cara bayar. `fieldset` + `legend` (T-007
// H-09 a11y), radio asli tetap fokusable & terbaca; tanda terpilih berupa titik (tidak hanya warna).
import { useId, type ReactNode } from "react";
import "./pilihan-kartu.css";

export interface OpsiKartu {
  readonly nilai: string;
  readonly judul: string;
  readonly keterangan?: ReactNode;
  readonly nonaktif?: boolean;
}

export function PilihanKartu({
  legend,
  opsi,
  terpilih,
  onPilih,
  nonaktif = false,
  catatan,
}: {
  legend: string;
  opsi: readonly OpsiKartu[];
  terpilih: string | null;
  onPilih: (nilai: string) => void;
  nonaktif?: boolean;
  catatan?: ReactNode;
}) {
  const nama = useId();
  const idCatatan = useId();
  return (
    <fieldset className="pilihan" aria-describedby={catatan ? idCatatan : undefined}>
      <legend className="pilihan__legend">{legend}</legend>
      <div className="pilihan__daftar">
        {opsi.map((o) => {
          const mati = nonaktif || o.nonaktif === true;
          const dipilih = terpilih === o.nilai;
          return (
            <label
              key={o.nilai}
              className={[
                "pilihan__opsi",
                dipilih ? "pilihan__opsi--dipilih" : "",
                mati ? "pilihan__opsi--nonaktif" : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <input
                type="radio"
                className="pilihan__radio"
                name={nama}
                value={o.nilai}
                checked={dipilih}
                disabled={mati}
                onChange={() => {
                  onPilih(o.nilai);
                }}
              />
              <span className="pilihan__tanda" aria-hidden="true" />
              <span className="pilihan__isi">
                <span className="pilihan__judul">{o.judul}</span>
                {o.keterangan && <span className="pilihan__ket">{o.keterangan}</span>}
              </span>
            </label>
          );
        })}
      </div>
      {catatan && (
        <p id={idCatatan} className="pilihan__catatan">
          {catatan}
        </p>
      )}
    </fieldset>
  );
}
