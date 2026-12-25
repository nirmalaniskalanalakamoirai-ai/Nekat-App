// Lembar "Masukkan ke mana?" (T-064; U-03 / DP-04): dibuka saat pengguna punya > 1 grup berjalan dan
// menekan tombol tambah / "Belanja Bareng". Opsi: setiap grup berjalan (jadwal kirim + ringkasan syarat
// dari server) dan "Keranjang biasa". Grup bertagihan tidak pernah tampil (sudah dibuang `grupBerjalan`).
//
// <dialog> modal native: fokus terkurung, Esc menutup. Fokus awal = pilihan terakhir di sesi ini (U-03
// "pilihan diingat selama sesi"), selain itu grup pertama (cut-off terdekat).
import { useId, type RefObject } from "react";
import type { GrupSaya } from "../../grup/api";
import { teksJadwal, teksPita } from "../../grup/progres";
import { OPSI_KERANJANG, type PilihanTambah } from "../../grup/tambah";
import { TEKS } from "../../teks/id";
import "../../grup/grup.css";
import "./lembar-tujuan.css";

export interface LembarTujuanProps {
  readonly refDialog: RefObject<HTMLDialogElement | null>;
  readonly grup: readonly GrupSaya[];
  readonly sekarangMs: number;
  /** Kode grup / OPSI_KERANJANG yang difokuskan & ditandai "terakhir dipilih"; null = tanpa tanda. */
  readonly awal: string | null;
  readonly onPilih: (p: PilihanTambah) => void;
}

/** Buka lembar & fokuskan opsi awal (dipanggil induk setelah `awal` diperbarui). */
export function bukaLembarTujuan(dl: HTMLDialogElement | null, awal: string): void {
  if (!dl) return;
  if (!dl.open) dl.showModal();
  const opsi = dl.querySelector<HTMLButtonElement>(`[data-opsi="${CSS.escape(awal)}"]`);
  (opsi ?? dl.querySelector<HTMLElement>("h2"))?.focus();
}

export function LembarTujuan({ refDialog, grup, sekarangMs, awal, onPilih }: LembarTujuanProps) {
  const idJudul = useId();
  const idInfo = useId();
  const pilih = (p: PilihanTambah) => {
    refDialog.current?.close();
    onPilih(p);
  };
  return (
    <dialog
      ref={refDialog}
      className="lembar"
      aria-labelledby={idJudul}
      aria-describedby={idInfo}
      onClick={(e) => {
        const dl = refDialog.current;
        if (!dl || e.target !== dl) return;
        const r = dl.getBoundingClientRect();
        if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
          dl.close();
      }}
    >
      <div className="l-stack">
        <h2 id={idJudul} tabIndex={-1}>
          {TEKS.masukkanKeMana}
        </h2>
        <p id={idInfo}>{TEKS.masukkanKeManaInfo}</p>
        <ul className="lembar-tujuan__daftar">
          {grup.map((g) => (
            <li key={g.kode}>
              <button
                type="button"
                className="lembar-tujuan__opsi"
                data-opsi={g.kode}
                onClick={() => {
                  pilih({ jenis: "GRUP", kode: g.kode });
                }}
              >
                <span className="lembar-tujuan__nama">
                  {TEKS.grupmuKirim(teksJadwal(g.slot, sekarangMs))}
                  {awal === g.kode && (
                    <span className="lembar-tujuan__tanda"> · {TEKS.terakhirDipilih}</span>
                  )}
                </span>
                <span className="lembar-tujuan__ket">{teksPita(g, false, sekarangMs)}</span>
              </button>
            </li>
          ))}
          <li>
            <button
              type="button"
              className="lembar-tujuan__opsi"
              data-opsi={OPSI_KERANJANG}
              onClick={() => {
                pilih({ jenis: "KERANJANG" });
              }}
            >
              <span className="lembar-tujuan__nama">
                {TEKS.keranjangBiasa}
                {awal === OPSI_KERANJANG && (
                  <span className="lembar-tujuan__tanda"> · {TEKS.terakhirDipilih}</span>
                )}
              </span>
              <span className="lembar-tujuan__ket">{TEKS.keranjangBiasaInfo}</span>
            </button>
          </li>
        </ul>
        <button
          type="button"
          className="btn btn--ghost btn--block"
          onClick={() => refDialog.current?.close()}
        >
          {TEKS.tutup}
        </button>
      </div>
    </dialog>
  );
}
