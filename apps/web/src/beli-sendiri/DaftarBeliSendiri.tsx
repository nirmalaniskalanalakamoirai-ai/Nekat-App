// Daftar pesanan "Beli sendiri" (T-051) di halaman /pesanan. Tidak merender apa pun bila kosong / gagal dimuat
// (daftar pesanan grup tetap tampil). Status & nominal dari server; tagihan QRIS/VA yang belum dibayar
// ditautkan ke halaman tagihan yang sama dengan grup.
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { jamSlot, tanggalSlot } from "../pesanan/teks";
import { rupiah } from "../tagihan/format";
import { apiBeliSendiri } from "./api";
import {
  linkDetailIndividu,
  T_BELI_SENDIRI as T,
  teksStatusIndividu,
  tujuanSetelahTerbit,
} from "./logika";

export function DaftarBeliSendiri() {
  const q = useQuery({
    queryKey: ["pesanan-individu"],
    queryFn: apiBeliSendiri.daftar,
    retry: false,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const daftar = q.data?.pesanan ?? [];
  if (daftar.length === 0) return null;
  return (
    <section className="l-stack" aria-labelledby="judul-beli-sendiri">
      <h2 id="judul-beli-sendiri">{T.daftarJudul}</h2>
      <ul className="pesanan__daftar l-stack">
        {daftar.map((p) => {
          const bayar = tujuanSetelahTerbit(p);
          return (
            <li key={p.invoiceId} className="card pesanan__kartu">
              <span className="pesanan__baris">
                <span className="pesanan__judul">{p.nomor}</span>
                <span className="pesanan__total num">{rupiah(p.totalRp)}</span>
              </span>
              <span className="pesanan__jadwal">
                {tanggalSlot(p.slot.tanggal)} · {jamSlot(p.slot.mulai, p.slot.selesai)} WIB
              </span>
              <span className="chip pesanan__status">{teksStatusIndividu(p)}</span>
              {bayar && (
                <Link to={bayar} className="btn btn--primary">
                  {T.bayarSekarang}
                </Link>
              )}
              <Link to={linkDetailIndividu(p.invoiceId)} className="btn btn--ghost">
                {T.lihatDetail}
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
