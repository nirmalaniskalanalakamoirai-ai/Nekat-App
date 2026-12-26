// T-062 (PK-11): kartu kode ambil drop point di halaman pesanan (H-11 grup & Beli sendiri). Hanya dirender saat
// pesanan SIAP_DIAMBIL; server hanya mengisi kode untuk pemilik paket. Tidak disimpan di cache offline
// (no-store) dan tidak dicatat.
import { useQuery } from "@tanstack/react-query";
import { GalatPesanan } from "./api";
import {
  ambilKodeAmbil,
  ejaKodeAmbil,
  pesanGalatKodeAmbil,
  T_KODE,
  tampilKodeAmbil,
} from "./kode-ambil";

export function KartuKodeAmbil({ url }: { url: string }) {
  const q = useQuery({
    queryKey: ["kode-ambil", url],
    queryFn: () => ambilKodeAmbil(url),
    retry: (n, e) =>
      !(e instanceof GalatPesanan && [401, 403, 404, 503].includes(e.status)) && n < 2,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    gcTime: 0,
  });
  if (q.isPending) {
    return (
      <section className="card kode-ambil" aria-busy="true" aria-labelledby="judul-kode-ambil">
        <h2 id="judul-kode-ambil">{T_KODE.judul}</h2>
        <p className="pesanan__catatan">{T_KODE.memuat}</p>
      </section>
    );
  }
  if (q.isError) {
    return (
      <section className="card kode-ambil l-stack" aria-labelledby="judul-kode-ambil">
        <h2 id="judul-kode-ambil">{T_KODE.judul}</h2>
        <p className="pesanan__galat" role="alert">
          {pesanGalatKodeAmbil(q.error)}
        </p>
        <button type="button" className="btn btn--secondary" onClick={() => void q.refetch()}>
          {T_KODE.cobaLagi}
        </button>
      </section>
    );
  }
  const d = q.data;
  if (!d.kode) return null;
  return (
    <section className="card kode-ambil l-stack" aria-labelledby="judul-kode-ambil">
      <h2 id="judul-kode-ambil">{T_KODE.judul}</h2>
      <p className="kode-ambil__kode num" aria-label={ejaKodeAmbil(d.kode)}>
        {tampilKodeAmbil(d.kode)}
      </p>
      <p>{T_KODE.tunjukkan(d.namaDropPoint)}</p>
      {d.terkunciSampai && (
        <p className="pesanan__info" role="status">
          {T_KODE.terkunci(d.terkunciSampai)}
        </p>
      )}
      <p className="pesanan__catatan">{T_KODE.rahasia}</p>
    </section>
  );
}
