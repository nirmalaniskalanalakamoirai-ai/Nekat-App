// `ProgresGrupRingkas` (T-008 §1.6, T-027): pita lengkap di atas grid katalog + chip pendek di kartu.
// Data dari `GET /api/grup/saya`; teks dari fungsi murni `grup/progres.ts`. Tanpa login / tanpa grup:
// induk tidak merender apa pun (tampilan netral).
import { Link } from "react-router";
import { pathGrup } from "../../grup/kode";
import {
  batangProgres,
  keadaanSyarat,
  teksPita,
  type ChipProgres as DataChip,
  type GrupSaya,
} from "../../grup/progres";
import { Ikon } from "../../layout/Ikon";
import "./progres-grup.css";

export interface PitaGrupProps {
  /** Grup berjalan (`grupBerjalan`), ≥ 1. */
  readonly grup: readonly GrupSaya[];
  readonly sekarangMs: number;
}

/** Pita "Belanja Bareng" di atas grid: satu baris per grup berjalan (F-16: bisa > 1, beda slot). */
export function PitaGrup({ grup, sekarangMs }: PitaGrupProps) {
  if (grup.length === 0) return null;
  const banyak = grup.length > 1;
  return (
    <section className="pita-grup" aria-label="Belanja Bareng kamu">
      {grup.map((g) => {
        const teks = teksPita(g, banyak, sekarangMs);
        const selesai = keadaanSyarat(g.syarat) === "TERPENUHI";
        return (
          <div key={g.kode} className="pita-grup__item">
            <p className="pita-grup__teks">
              {selesai && (
                <span className="pita-grup__ikon">
                  <Ikon nama="centang" ukuran={18} />
                </span>
              )}
              {teks}
            </p>
            {batangProgres(g.syarat).map((b) => (
              <div key={b.label} className="pita-grup__batang">
                <span className="pita-grup__label" aria-hidden="true">
                  {b.label} · {b.teks}
                </span>
                <div
                  className="progress"
                  role="progressbar"
                  aria-label={b.label}
                  aria-valuemin={0}
                  aria-valuemax={b.maks}
                  aria-valuenow={b.nilai}
                  aria-valuetext={b.teks}
                >
                  <span style={{ width: `${String(b.persen)}%` }} />
                </div>
              </div>
            ))}
            {/* `pathGrup` membangun ulang path dari kode (encode), bukan memakai string server mentah. */}
            <Link to={pathGrup(g.kode)} className="btn btn--secondary pita-grup__tautan">
              {banyak ? "Lihat grup ini" : "Lihat grupmu"}
            </Link>
          </div>
        );
      })}
    </section>
  );
}

/** Chip pendek di kartu. Teks biasa (bukan aria-hidden) agar ikut dibaca bersama kartu. */
export function ChipProgres({ chip }: { chip: DataChip }) {
  return (
    <p className={`chip ${chip.nada === "success" ? "chip--success" : "chip--group"} chip-progres`}>
      {chip.nada === "success" && <Ikon nama="centang" ukuran={16} />}
      {chip.teks}
    </p>
  );
}
