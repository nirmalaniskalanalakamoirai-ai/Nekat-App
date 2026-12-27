// T-072 AG-06: tombol "Tampilkan kontak penuh" per peserta / paket. Bawaan panel tersamar; data penuh hanya diminta
// lewat tombol ini (izin pii.lihat + alasan + kode authenticator baru) dan SETIAP tampilan tercatat di log_admin.
// Data disimpan di state komponen saja (tidak di cache query, tidak di URL/penyimpanan browser) dan hilang saat
// "Sembunyikan" atau saat halaman ditinggalkan.
import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { nilaiForm, type KontakPenuhWeb } from "./api";
import { pesanGalat } from "./GrupUmum";
import { InputKodeTotp } from "./KodeTotp";
import { GalatKodeTotp, kodeTotpDariForm } from "./totp";

export function KontakPenuh({
  id,
  muat,
}: {
  /** Unik per baris (dipakai id elemen). */
  id: string;
  muat: (d: { alasan: string; kodeTotp: string }) => Promise<{ kontak: KontakPenuhWeb }>;
}) {
  const [buka, setBuka] = useState(false);
  const [galatForm, setGalatForm] = useState<string | null>(null);
  const m = useMutation({ mutationFn: muat });
  const tutup = () => {
    setBuka(false);
    setGalatForm(null);
    m.reset();
  };
  if (m.data) {
    const k = m.data.kontak;
    return (
      <div className="card l-stack adm-kartu" aria-labelledby={`${id}-judul`}>
        <h4 id={`${id}-judul`}>Kontak penuh (tercatat)</h4>
        <dl className="adm-ringkas">
          <dt>Nama</dt>
          <dd>{k.nama ?? "—"}</dd>
          <dt>Nomor HP</dt>
          <dd>{k.hp ? <a href={`tel:${k.hp}`}>{k.hp}</a> : "—"}</dd>
          <dt>Alamat</dt>
          <dd>{k.alamat ?? (k.caraKirim === "DROP_POINT" ? "Ambil di drop point" : "—")}</dd>
          {k.patokan && (
            <>
              <dt>Patokan</dt>
              <dd>{k.patokan}</dd>
            </>
          )}
          {k.catatanKurir && (
            <>
              <dt>Catatan kurir</dt>
              <dd>{k.catatanKurir}</dd>
            </>
          )}
        </dl>
        <button type="button" className="btn btn--ghost" onClick={tutup}>
          Sembunyikan
        </button>
      </div>
    );
  }
  if (!buka) {
    return (
      <button
        type="button"
        className="btn btn--ghost"
        onClick={() => {
          setBuka(true);
        }}
      >
        Tampilkan kontak penuh
      </button>
    );
  }
  return (
    <form
      className="card l-stack adm-kartu"
      aria-labelledby={`${id}-form`}
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        try {
          setGalatForm(null);
          m.mutate({ alasan: nilaiForm(f, "alasan"), kodeTotp: kodeTotpDariForm(f) });
        } catch (err) {
          if (err instanceof GalatKodeTotp) setGalatForm(err.message);
          else throw err;
        }
      }}
    >
      <h4 id={`${id}-form`}>Tampilkan kontak penuh</h4>
      <p className="adm-catatan">
        Nama, nomor HP, dan alamat lengkap. Setiap tampilan tercatat (siapa, kapan, alasan).
      </p>
      <label className="adm-field">
        <span>Alasan (wajib, tercatat di log)</span>
        <input className="input" name="alasan" required minLength={3} maxLength={500} />
      </label>
      <InputKodeTotp />
      {(galatForm ?? m.error) && (
        <p className="adm-galat" role="alert">
          {galatForm ?? pesanGalat(m.error, "Gagal menampilkan kontak.")}
        </p>
      )}
      <div className="l-cluster">
        <button type="submit" className="btn btn--primary" disabled={m.isPending}>
          {m.isPending ? "Memuat…" : "Tampilkan"}
        </button>
        <button type="button" className="btn btn--ghost" onClick={tutup}>
          Batal
        </button>
      </div>
    </form>
  );
}
