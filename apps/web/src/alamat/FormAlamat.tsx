// Form tambah alamat rumah (T-052a). Titik lokasi WAJIB (ongkir antar rumah dihitung dari titik) dan hanya
// diminta saat tombol ditekan. Titik disimpan di state komponen saja (tidak di localStorage).
// Zona alamat ditentukan server; titik di zona lain / di luar layanan → pesan galat server ditampilkan.
import { useMutation } from "@tanstack/react-query";
import { useId, useState, type SyntheticEvent } from "react";
import { GalatGrup } from "../grup/api";
import { apiAlamat, type AlamatPembeli } from "./api";
import {
  BATAS_ALAMAT,
  FORM_ALAMAT_KOSONG,
  keDataAlamat,
  periksaAkurasi,
  periksaFormAlamat,
  pesanGagalTitik,
  T_ALAMAT as T,
  type FormAlamat as DataForm,
  type GalatFormAlamat,
} from "./logika";

const BATAS_GPS_MS = 15_000;

/** Salinan galat tanpa satu kunci (exactOptionalPropertyTypes: tidak boleh diisi undefined). */
function tanpa(g: GalatFormAlamat, k: keyof GalatFormAlamat): GalatFormAlamat {
  return Object.fromEntries(Object.entries(g).filter(([x]) => x !== k));
}

function ambilPosisi(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) {
      reject(new Error("TIDAK_DIDUKUNG"));
      return;
    }
    navigator.geolocation.getCurrentPosition(resolve, reject, {
      enableHighAccuracy: true,
      timeout: BATAS_GPS_MS,
      // 0: "ambil ulang titik" harus benar-benar posisi baru, bukan posisi tersimpan browser.
      maximumAge: 0,
    });
  });
}

export interface PropsFormAlamat {
  readonly zonaKode: string;
  readonly onTersimpan: (a: AlamatPembeli) => void;
  /** Tidak ada = tombol Batal disembunyikan (mis. belum ada alamat sama sekali). */
  readonly onBatal?: () => void;
}

export function FormAlamat({ zonaKode, onTersimpan, onBatal }: PropsFormAlamat) {
  const [f, setF] = useState<DataForm>(FORM_ALAMAT_KOSONG);
  const [galat, setGalat] = useState<GalatFormAlamat>({});
  const [galatServer, setGalatServer] = useState<string | null>(null);
  const [mencari, setMencari] = useState(false);
  const id = useId();
  const ids = {
    label: `${id}-label`,
    alamatTeks: `${id}-alamat`,
    alamatKet: `${id}-alamat-ket`,
    patokan: `${id}-patokan`,
    catatanKurir: `${id}-catatan`,
    titikKet: `${id}-titik-ket`,
    galat: (k: string) => `${id}-galat-${k}`,
  };

  const simpan = useMutation({
    mutationFn: apiAlamat.tambah,
    onSuccess: (a) => {
      setF(FORM_ALAMAT_KOSONG);
      onTersimpan(a);
    },
    onError: (e) => {
      setGalatServer(e instanceof GalatGrup ? e.message : "Terjadi gangguan. Coba lagi.");
    },
  });

  const ubah = (k: Exclude<keyof DataForm, "titik">) => (v: string) => {
    setF((x) => ({ ...x, [k]: v }));
    if (galat[k]) setGalat((g) => tanpa(g, k));
  };

  const ambilTitik = async () => {
    setMencari(true);
    setGalat((g) => tanpa(g, "titik"));
    try {
      const pos = await ambilPosisi();
      const kurang = periksaAkurasi(pos.coords.accuracy);
      if (kurang) {
        // Titik lama tidak dipakai lagi: pembeli sengaja mengambil ulang.
        setF((x) => ({ ...x, titik: null }));
        setGalat((g) => ({ ...g, titik: kurang }));
        return;
      }
      setF((x) => ({ ...x, titik: { lat: pos.coords.latitude, lng: pos.coords.longitude } }));
      setGalatServer(null);
    } catch (e) {
      const kode = (e as Partial<GeolocationPositionError>).code;
      setGalat((g) => ({ ...g, titik: pesanGagalTitik(typeof kode === "number" ? kode : null) }));
    } finally {
      setMencari(false);
    }
  };

  const kirim = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setGalatServer(null);
    const g = periksaFormAlamat(f);
    setGalat(g);
    const data = keDataAlamat(f, zonaKode);
    if (!data) {
      const pertama = (["alamatTeks", "label", "patokan", "catatanKurir"] as const).find(
        (k) => g[k],
      );
      if (pertama) document.getElementById(ids[pertama])?.focus();
      return;
    }
    simpan.mutate(data);
  };

  const pesan = (k: keyof DataForm) =>
    galat[k] ? (
      <p id={ids.galat(k)} className="checkout__galat" role="alert">
        {galat[k]}
      </p>
    ) : null;
  const terangkan = (k: keyof DataForm, ...lain: string[]) =>
    [...lain, galat[k] ? ids.galat(k) : null].filter(Boolean).join(" ") || undefined;

  return (
    <form className="l-stack l-stack--sm" onSubmit={kirim} noValidate aria-label={T.tambah}>
      <label htmlFor={ids.alamatTeks}>{T.alamatTeks}</label>
      <textarea
        id={ids.alamatTeks}
        className="input alamat__teks"
        name="alamat"
        autoComplete="street-address"
        rows={3}
        maxLength={BATAS_ALAMAT.alamatTeks}
        value={f.alamatTeks}
        onChange={(e) => {
          ubah("alamatTeks")(e.target.value);
        }}
        aria-invalid={galat.alamatTeks ? true : undefined}
        aria-describedby={terangkan("alamatTeks", ids.alamatKet)}
        required
      />
      <p id={ids.alamatKet} className="checkout__catatan">
        {T.alamatTeksKet}
      </p>
      {pesan("alamatTeks")}

      <label htmlFor={ids.patokan}>{T.patokan}</label>
      <input
        id={ids.patokan}
        className="input"
        name="patokan"
        placeholder={T.patokanContoh}
        maxLength={BATAS_ALAMAT.patokan}
        value={f.patokan}
        onChange={(e) => {
          ubah("patokan")(e.target.value);
        }}
        aria-invalid={galat.patokan ? true : undefined}
        aria-describedby={terangkan("patokan")}
      />
      {pesan("patokan")}

      <label htmlFor={ids.label}>{T.label}</label>
      <input
        id={ids.label}
        className="input"
        name="label"
        placeholder={T.labelContoh}
        maxLength={BATAS_ALAMAT.label}
        value={f.label}
        onChange={(e) => {
          ubah("label")(e.target.value);
        }}
        aria-invalid={galat.label ? true : undefined}
        aria-describedby={terangkan("label")}
      />
      {pesan("label")}

      <label htmlFor={ids.catatanKurir}>{T.catatanKurir}</label>
      <input
        id={ids.catatanKurir}
        className="input"
        name="catatanKurir"
        maxLength={BATAS_ALAMAT.catatanKurir}
        value={f.catatanKurir}
        onChange={(e) => {
          ubah("catatanKurir")(e.target.value);
        }}
        aria-invalid={galat.catatanKurir ? true : undefined}
        aria-describedby={terangkan("catatanKurir")}
      />
      {pesan("catatanKurir")}

      <div className="l-stack l-stack--sm" role="group" aria-labelledby={`${id}-titik`}>
        <p id={`${id}-titik`} className="checkout__tebal">
          {T.titik}
        </p>
        <p id={ids.titikKet} className="checkout__catatan">
          {T.titikKet}
        </p>
        {f.titik && (
          <p className="checkout__info" role="status">
            {T.titikAda}
          </p>
        )}
        <button
          type="button"
          className="btn btn--secondary btn--block"
          onClick={() => void ambilTitik()}
          disabled={mencari}
          aria-busy={mencari || undefined}
          aria-describedby={terangkan("titik", ids.titikKet)}
        >
          {mencari ? T.mencariTitik : f.titik ? T.titikUlang : T.ambilTitik}
        </button>
        {pesan("titik")}
      </div>

      {galatServer && (
        <p className="checkout__galat" role="alert">
          {galatServer}
        </p>
      )}
      <button
        type="submit"
        className="btn btn--primary btn--block"
        disabled={simpan.isPending}
        aria-busy={simpan.isPending || undefined}
      >
        {simpan.isPending ? T.menyimpan : T.simpan}
      </button>
      {onBatal && (
        <button type="button" className="btn btn--ghost btn--block" onClick={onBatal}>
          {T.batalTambah}
        </button>
      )}
    </form>
  );
}
