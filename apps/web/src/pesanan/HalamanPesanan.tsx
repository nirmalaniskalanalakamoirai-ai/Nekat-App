// H-11 Status pesanan — daftar `/pesanan` (T-007 §5 H-11, T-035). Tab Berjalan / Selesai / Batal; kartu:
// grup · jadwal slot · status (teks + chip) · total. Status SELALU dari server; tanpa hitungan harga di klien.
import { useQuery } from "@tanstack/react-query";
import type { KelompokPesanan, RingkasanPesanan } from "@nekat/shared";
import { useState } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { DaftarBeliSendiri } from "../beli-sendiri/DaftarBeliSendiri";
import { KartuCod } from "../cod/KartuCod";
import { useOnline } from "../jaringan/online";
import { tujuanBilaBelumMasuk } from "../masuk/tujuan";
import { rupiah } from "../tagihan/format";
import { ambilDaftarPesanan, GalatPesanan } from "./api";
import { jamSlot, nadaStatus, T, tanggalSlot, teksStatus } from "./teks";
import "./pesanan.css";

const TAB: readonly KelompokPesanan[] = ["BERJALAN", "SELESAI", "BATAL"];

export function HalamanPesanan() {
  const { pathname } = useLocation();
  const online = useOnline();
  const [tab, setTab] = useState<KelompokPesanan>("BERJALAN");
  const q = useQuery({
    queryKey: ["pesanan"],
    queryFn: ambilDaftarPesanan,
    retry: (n, e) => !(e instanceof GalatPesanan && [401, 403].includes(e.status)) && n < 2,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });

  if (q.isPending) {
    return (
      <section className="pesanan l-stack" aria-busy="true" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judul}</h1>
        <div className="skeleton pesanan__skeleton" />
        <div className="skeleton pesanan__skeleton" />
        <p className="sr-only">{T.memuat}</p>
      </section>
    );
  }
  if (q.isError) {
    const e = q.error;
    const tujuan = tujuanBilaBelumMasuk(e instanceof GalatPesanan ? e.status : null, pathname);
    if (tujuan) return <Navigate to={tujuan} replace />;
    const ditolak = e instanceof GalatPesanan && e.status === 403;
    return (
      <section className="pesanan l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judul}</h1>
        <p className="pesanan__galat" role="alert">
          {ditolak ? e.message : !online ? T.offlineGagal : T.gangguan}
        </p>
        {!ditolak && (
          <button type="button" className="btn btn--secondary" onClick={() => void q.refetch()}>
            {T.cobaLagi}
          </button>
        )}
      </section>
    );
  }

  const semua = q.data.pesanan;
  const isi = semua.filter((p) => p.kelompok === tab);
  return (
    <section className="pesanan l-stack" aria-labelledby="judul-halaman">
      <h1 id="judul-halaman">{T.judul}</h1>
      {!online && (
        <p className="pesanan__info" role="status">
          {T.offline}
        </p>
      )}
      {/* T-034: hanya tampil untuk akun yang layak bayar di tempat. */}
      <KartuCod />
      {/* T-051: pesanan "Beli sendiri" (tidak tampil bila kosong). */}
      <DaftarBeliSendiri />
      {semua.length === 0 ? (
        <div className="card pesanan__kosong l-stack">
          <p>{T.kosong}</p>
          <Link to="/" className="btn btn--primary">
            {T.mulaiBelanja}
          </Link>
        </div>
      ) : (
        <>
          <div className="l-cluster pesanan__tab" role="tablist" aria-label={T.judul}>
            {TAB.map((k) => {
              const n = semua.filter((p) => p.kelompok === k).length;
              return (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  id={`tab-${k}`}
                  aria-controls="panel-pesanan"
                  aria-selected={tab === k}
                  className="tab"
                  onClick={() => {
                    setTab(k);
                  }}
                >
                  {T.tab[k]} <span className="num">({n})</span>
                </button>
              );
            })}
          </div>
          <div id="panel-pesanan" role="tabpanel" aria-labelledby={`tab-${tab}`}>
            {isi.length === 0 ? (
              <p className="pesanan__catatan">{T.kosongTab}</p>
            ) : (
              <ul className="pesanan__daftar l-stack">
                {isi.map((p) => (
                  <li key={p.id}>
                    <KartuPesanan p={p} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function KartuPesanan({ p }: { p: RingkasanPesanan }) {
  const nada = nadaStatus(p.status);
  return (
    <Link to={`/pesanan/${p.id}`} className="card pesanan__kartu" aria-label={undefined}>
      <span className="pesanan__baris">
        <span className="pesanan__judul">
          {T.grup}
          {p.peran === "HOST" && <span className="chip chip--group">{T.host}</span>}
        </span>
        <span className="pesanan__total num">{p.totalRp !== null ? rupiah(p.totalRp) : ""}</span>
      </span>
      <span className="pesanan__jadwal">
        {tanggalSlot(p.slot.tanggal)} · {jamSlot(p.slot.mulai, p.slot.selesai)} WIB
      </span>
      <span className={`chip ${nada ? `chip--${nada}` : ""} pesanan__status`}>
        {teksStatus(p.status, {
          kedaluwarsaPada: p.kedaluwarsaPada,
          cutOffPada: p.slot.cutOffPada,
        })}
      </span>
    </Link>
  );
}
