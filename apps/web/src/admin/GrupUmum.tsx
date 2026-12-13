// Komponen & format bersama panel grup & pesanan (T-039).
import { useState } from "react";
import { GalatAdmin, nilaiForm, type TindakanUangGrup } from "./api";

export const fmtWaktu = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});
const fmtRp = new Intl.NumberFormat("id-ID");

export const waktu = (v: string | null) => (v ? fmtWaktu.format(new Date(v)) : "—");
export const rupiah = (v: number | null) => (v === null ? "—" : `Rp${fmtRp.format(v)}`);
export const jadwalSlot = (s: { tanggal: string; mulai: string; selesai: string }) =>
  `${s.tanggal.split("-").reverse().join("-")} · ${s.mulai}–${s.selesai} WIB`;

export function pesanGalat(e: unknown, cadangan: string): string {
  return e instanceof GalatAdmin ? e.message : cadangan;
}

/**
 * Form tindakan berisiko (uang / slot): alasan wajib + kode authenticator BARU + centang konfirmasi.
 * Server tetap menegakkan semuanya (izin, TOTP sekali pakai, versi, aturan dokumen).
 */
export function FormTindakanUang({
  id,
  judul,
  penjelasan,
  labelTombol,
  bahaya,
  sibuk,
  galat,
  onKirim,
  children,
}: {
  id: string;
  judul: string;
  penjelasan: string;
  labelTombol: string;
  bahaya?: boolean;
  sibuk: boolean;
  galat: string | null;
  onKirim: (d: Omit<TindakanUangGrup, "versiSebelum">, f: FormData) => void;
  children?: React.ReactNode;
}) {
  const [yakin, setYakin] = useState(false);
  return (
    <form
      className="card l-stack adm-kartu"
      aria-labelledby={`${id}-judul`}
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        onKirim({ alasan: nilaiForm(f, "alasan"), kodeTotp: nilaiForm(f, "kodeTotp") }, f);
      }}
    >
      <h3 id={`${id}-judul`}>{judul}</h3>
      <p className="adm-catatan">{penjelasan}</p>
      {children}
      <label className="adm-field">
        <span>Alasan (wajib, tercatat di log)</span>
        <textarea
          className="input adm-textarea"
          name="alasan"
          required
          minLength={3}
          maxLength={500}
        />
      </label>
      <label className="adm-field">
        <span>Kode authenticator (6 digit, kode baru)</span>
        <input
          className="input adm-angka"
          name="kodeTotp"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="\d{6}"
          maxLength={6}
          required
        />
      </label>
      <label className="adm-centang">
        <input
          type="checkbox"
          checked={yakin}
          onChange={(e) => {
            setYakin(e.target.checked);
          }}
        />
        <span>Saya sudah memeriksa data di atas</span>
      </label>
      {galat && (
        <p className="adm-galat" role="alert">
          {galat}
        </p>
      )}
      <button
        className={bahaya ? "btn btn--danger" : "btn btn--primary"}
        disabled={!yakin || sibuk}
      >
        {sibuk ? "Memproses…" : labelTombol}
      </button>
    </form>
  );
}
