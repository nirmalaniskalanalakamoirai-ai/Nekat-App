// `TombolAjakWhatsApp` + `LembarBagikan` (T-008 §4, T-024). Lembar = <dialog> bawaan (modal: fokus
// terjebak, Esc menutup, fokus kembali ke pemicu). Pesan tanpa harga & tanpa data anggota.
import { useEffect, useId, useRef, useState } from "react";
import { dataBagikan, teksAjakan, urlWhatsApp, type SlotAjakan, type SyaratAjakan } from "./link";

const MAKS_PESAN = 500;

export interface AjakTetanggaProps {
  link: string;
  syarat: SyaratAjakan;
  slot: SlotAjakan;
  online: boolean;
  varian: "utama" | "sekunder";
  /** T-076: lembar langsung dibuka saat komponen muncul (hasil "Belanja Bareng lagi", spec T-074 §9). */
  bukaSaatMuncul?: boolean;
}

export function AjakTetangga({
  link,
  syarat,
  slot,
  online,
  varian,
  bukaSaatMuncul = false,
}: AjakTetanggaProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const kotakLink = useRef<HTMLInputElement>(null);
  const tombolKirim = useRef<HTMLButtonElement>(null);
  const idJudul = useId();
  const idPesan = useId();
  const [isi, setIsi] = useState("");
  const [info, setInfo] = useState<string | null>(null);
  const bisaShare = typeof navigator !== "undefined" && typeof navigator.share === "function";

  const buka = () => {
    setIsi(teksAjakan(syarat, slot, Date.now()));
    setInfo(null);
    dialog.current?.showModal();
    // Fokus pertama ke "Kirim lewat WhatsApp" (T-008 §4.7), bukan ke textarea.
    tombolKirim.current?.focus();
  };

  const kirimWa = () => {
    // location.href (bukan window.open) agar tidak diblokir in-app browser (T-008 §4.5).
    window.location.href = urlWhatsApp(isi, link);
  };

  const salin = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setInfo("Link disalin");
    } catch {
      kotakLink.current?.select();
      setInfo("Tekan lama untuk menyalin");
    }
  };

  const bagikan = async () => {
    try {
      await navigator.share(dataBagikan(isi, link));
    } catch {
      // Dibatalkan pengguna / tidak didukung: tidak perlu pesan.
    }
  };

  const sisa = MAKS_PESAN - isi.length;

  // Sekali saat muncul (bukan setiap render); `buka` membaca props terbaru.
  const sudahDibuka = useRef(false);
  useEffect(() => {
    if (!bukaSaatMuncul || sudahDibuka.current) return;
    sudahDibuka.current = true;
    if (dialog.current?.open !== true) buka();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bukaSaatMuncul]);

  return (
    <>
      <button
        type="button"
        className={`btn btn--block ${varian === "utama" ? "btn--primary" : "btn--secondary"}`}
        onClick={buka}
        disabled={!online}
        aria-describedby={online ? undefined : `${idPesan}-offline`}
      >
        Ajak tetangga lewat WhatsApp
      </button>
      {!online && (
        <p id={`${idPesan}-offline`} className="grup__catatan">
          Sambungkan internet untuk mengajak tetangga
        </p>
      )}

      <dialog
        ref={dialog}
        className="lembar"
        aria-labelledby={idJudul}
        onClick={(e) => {
          // Ketuk latar (di luar kotak lembar) menutup lembar; Esc sudah bawaan <dialog>.
          const d = dialog.current;
          if (!d || e.target !== d) return;
          const r = d.getBoundingClientRect();
          const diLuar =
            e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
          if (diLuar) d.close();
        }}
      >
        <div className="l-stack">
          <h2 id={idJudul}>Ajak tetangga</h2>
          <label htmlFor={idPesan} className="grup__label">
            Pesan ajakan (bisa diubah)
          </label>
          <textarea
            id={idPesan}
            className="input lembar__pesan"
            rows={6}
            maxLength={MAKS_PESAN}
            value={isi}
            onChange={(e) => {
              setIsi(e.target.value);
            }}
          />
          {sisa <= 50 && (
            <p className="grup__catatan" aria-live="polite">
              Sisa {sisa} huruf
            </p>
          )}
          <label className="grup__label">
            Link grup (ditambahkan di akhir pesan)
            <input ref={kotakLink} className="input" readOnly value={link} />
          </label>
          <button
            type="button"
            className="btn btn--primary btn--block"
            onClick={kirimWa}
            ref={tombolKirim}
          >
            Kirim lewat WhatsApp
          </button>
          <button
            type="button"
            className="btn btn--secondary btn--block"
            onClick={() => void salin()}
          >
            Salin link
          </button>
          {bisaShare && (
            <button
              type="button"
              className="btn btn--ghost btn--block"
              onClick={() => void bagikan()}
            >
              Bagikan lainnya
            </button>
          )}
          <p className="grup__catatan" role="status" aria-live="polite">
            {info ?? ""}
          </p>
          <button
            type="button"
            className="btn btn--ghost btn--block"
            onClick={() => dialog.current?.close()}
          >
            Tutup
          </button>
        </div>
      </dialog>
    </>
  );
}
