// Detail pesanan "Beli sendiri" `/pesanan/sendiri/:id` (T-053a; pola H-11 T-035). Data dari
// `GET /api/pesanan-individu/:id` (bukan milik → 404). Garis waktu hanya dari data server (`langkahIndividu`):
// invoice + paket individu T-052c (dikemas → dikirim / siap diambil → diterima).
import { useQuery } from "@tanstack/react-query";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { GalatGrup } from "../grup/api";
import { tujuanBilaBelumMasuk } from "../masuk/tujuan";
import { KartuKodeAmbil } from "../pesanan/KartuKodeAmbil";
import { jamSlot, tanggalSlot, waktuSingkat } from "../pesanan/teks";
import { rupiah } from "../tagihan/format";
import { apiBeliSendiri, type PesananIndividuDetail } from "./api";
import {
  catatanStatusIndividu,
  langkahIndividu,
  T_BELI_SENDIRI as T,
  teksStatusIndividu,
  tujuanSetelahTerbit,
} from "./logika";
import "../pesanan/pesanan.css";

export function HalamanDetailBeliSendiri() {
  const { id = "" } = useParams();
  const { pathname } = useLocation();
  const q = useQuery({
    queryKey: ["pesanan-individu", id],
    queryFn: () => apiBeliSendiri.detail(id),
    retry: (n, e) => !(e instanceof GalatGrup && [400, 401, 403, 404].includes(e.status)) && n < 2,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });

  if (q.isPending) {
    return (
      <section className="pesanan l-stack" aria-busy="true" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.detailJudul}</h1>
        <div className="skeleton pesanan__skeleton pesanan__skeleton--besar" />
      </section>
    );
  }
  if (q.isError) {
    const e = q.error;
    const status = e instanceof GalatGrup ? e.status : null;
    const tujuan = tujuanBilaBelumMasuk(status, pathname);
    if (tujuan) return <Navigate to={tujuan} replace />;
    const tidakAda = status === 404 || status === 400;
    return (
      <section className="pesanan l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.detailJudul}</h1>
        <p className="pesanan__galat" role="alert">
          {tidakAda ? T.tidakDitemukan : status === 403 ? e.message : T.gangguan}
        </p>
        {!tidakAda && status !== 403 && (
          <button type="button" className="btn btn--secondary" onClick={() => void q.refetch()}>
            {T.cobaLagi}
          </button>
        )}
        <Link to="/pesanan" className="btn btn--ghost">
          {T.kembali}
        </Link>
      </section>
    );
  }
  return <Detail p={q.data} />;
}

function Detail({ p }: { p: PesananIndividuDetail }) {
  const bayar = tujuanSetelahTerbit(p);
  const codTerbuka = p.metodeBayar === "COD" && p.status === "DITERBITKAN";
  const catatan = catatanStatusIndividu(p);
  return (
    <section className="pesanan l-stack" aria-labelledby="judul-halaman">
      <Link to="/pesanan" className="pesanan__kembali">
        ← {T.kembali}
      </Link>
      <h1 id="judul-halaman">{T.detailJudul}</h1>

      <div className="card pesanan__status-besar pesanan__status-besar--netral">
        <p className="pesanan__status-teks" role="status">
          {teksStatusIndividu(p)}
        </p>
        <p className="pesanan__jadwal">
          {p.nomor} · {T.daftarJudul}
        </p>
        <p className="pesanan__jadwal">
          {T.jadwal}: {tanggalSlot(p.slot.tanggal)} · {jamSlot(p.slot.mulai, p.slot.selesai)} WIB
        </p>
        {codTerbuka && <p className="pesanan__jadwal">{T.tunaiDisiapkan(rupiah(p.sisaBayarRp))}</p>}
        {catatan && <p className="pesanan__jadwal">{catatan}</p>}
      </div>

      {/* T-062: kode ambil drop point (paket SIAP_DIAMBIL; server hanya untuk pemilik) */}
      {p.paket?.status === "SIAP_DIAMBIL" && (
        <KartuKodeAmbil
          url={`/api/pesanan-individu/${encodeURIComponent(p.invoiceId)}/kode-ambil`}
        />
      )}

      {bayar && (
        <Link to={bayar} className="btn btn--primary btn--block">
          {T.bayarSekarang}
        </Link>
      )}

      <section className="card l-stack" aria-labelledby="judul-garis-waktu">
        <h2 id="judul-garis-waktu">{T.garisWaktu}</h2>
        <ol className="garis-waktu">
          {langkahIndividu(p).map((l) => (
            <li
              key={l.kode}
              className={`garis-waktu__langkah garis-waktu__langkah--${l.keadaan}`}
              aria-current={l.keadaan === "aktif" ? "step" : undefined}
            >
              <span className="garis-waktu__titik" aria-hidden="true" />
              <span className="garis-waktu__label">
                {l.label}
                <span className="sr-only">
                  {l.keadaan === "selesai"
                    ? " (selesai)"
                    : l.keadaan === "aktif"
                      ? " (sekarang)"
                      : l.keadaan === "berhenti"
                        ? " (berhenti)"
                        : " (belum)"}
                </span>
              </span>
              {l.waktu && <span className="garis-waktu__waktu num">{waktuSingkat(l.waktu)}</span>}
            </li>
          ))}
        </ol>
      </section>

      <section className="card l-stack" aria-labelledby="judul-barang">
        <h2 id="judul-barang">{T.barang}</h2>
        <ul className="l-stack">
          {p.baris.map((b, i) => (
            <li key={`${b.nama}-${String(i)}`} className="pesanan__baris">
              <span>
                {b.nama} × {b.qty}
                {b.dibatalkan && <span className="chip"> {T.status["DIBATALKAN"]}</span>}
              </span>
              <span className="num">{rupiah(b.subtotalRp)}</span>
            </li>
          ))}
        </ul>
        {p.potonganRp > 0 && (
          <p className="pesanan__baris">
            <span>{T.diskon}</span>
            <span className="num">−{rupiah(p.potonganRp)}</span>
          </p>
        )}
        {p.ongkirRp > 0 && (
          <p className="pesanan__baris">
            <span>{T.ongkir}</span>
            <span className="num">{rupiah(p.ongkirRp)}</span>
          </p>
        )}
        {p.subsidiOngkirRp > 0 && (
          <p className="pesanan__baris">
            <span>{T.gratisOngkir}</span>
            <span className="num">−{rupiah(p.subsidiOngkirRp)}</span>
          </p>
        )}
        <p className="pesanan__baris">
          <strong>{T.total}</strong>
          <strong className="num">{rupiah(p.totalRp)}</strong>
        </p>
      </section>
    </section>
  );
}
