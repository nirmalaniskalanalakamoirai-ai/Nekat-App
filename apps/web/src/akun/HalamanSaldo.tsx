// H-12 Saldo NEKAT `/saldo` (T-071, baca saja): saldo + riwayat dari GET /api/saldo (T-021). Semua nominal &
// label dari server; klien hanya memformat. Akun DIBEKUKAN tetap boleh membaca (C16-01). Tanpa sesi → /masuk.
// Pencairan saldo (`/saldo/cairkan`) belum dibuka di task ini.
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, Navigate, useLocation } from "react-router";
import { GalatGrup } from "../grup/api";
import { useOnline } from "../jaringan/online";
import { tujuanBilaBelumMasuk } from "../masuk/tujuan";
import { rupiah } from "../tagihan/format";
import { apiAkun } from "./api";
import { arahMutasi, T_SALDO as T, waktuWib } from "./teks";
import "./akun.css";

export function HalamanSaldo() {
  const { pathname } = useLocation();
  const online = useOnline();
  const q = useInfiniteQuery({
    queryKey: ["saldo", "riwayat"],
    queryFn: ({ pageParam }) => apiAkun.saldo(pageParam),
    initialPageParam: null as string | null,
    getNextPageParam: (h) => h.cursorBerikut,
    retry: (n, e) => !(e instanceof GalatGrup && [401, 403].includes(e.status)) && n < 2,
    refetchOnWindowFocus: false,
  });

  if (q.isPending) {
    return (
      <section className="akun l-stack" aria-busy="true" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judul}</h1>
        <div className="skeleton akun__skeleton" />
        <p className="sr-only">{T.memuat}</p>
      </section>
    );
  }
  if (q.isError) {
    const e = q.error;
    const tujuan = tujuanBilaBelumMasuk(e instanceof GalatGrup ? e.status : null, pathname);
    if (tujuan) return <Navigate to={tujuan} replace />;
    return (
      <section className="akun l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judul}</h1>
        <p className="akun__galat" role="alert">
          {e instanceof GalatGrup && e.status === 403 ? e.message : T.gangguan}
        </p>
        <button
          type="button"
          className="btn btn--secondary"
          disabled={!online}
          onClick={() => void q.refetch()}
        >
          {T.cobaLagi}
        </button>
      </section>
    );
  }

  const halaman = q.data.pages;
  const saldo = halaman[0]?.saldoRp ?? 0;
  const entri = halaman.flatMap((h) => h.entri);
  return (
    <section className="akun l-stack" aria-labelledby="judul-halaman">
      <h1 id="judul-halaman">{T.judul}</h1>
      <div className="card l-stack l-stack--sm">
        <p className="akun__catatan">{T.saldoKamu}</p>
        <p className="akun__saldo num">{rupiah(saldo)}</p>
        <p className="akun__catatan">{T.ket}</p>
      </div>
      <section className="card l-stack l-stack--sm" aria-labelledby="judul-riwayat">
        <h2 id="judul-riwayat">{T.riwayat}</h2>
        {entri.length === 0 ? (
          <p>{T.kosong}</p>
        ) : (
          <ul className="akun__riwayat">
            {entri.map((e) => {
              const arah = arahMutasi(e.jumlahRp);
              return (
                <li key={e.id}>
                  <span className="l-stack l-stack--sm">
                    <span className="akun__tebal">{e.jenisTampil}</span>
                    <span className="akun__catatan">
                      {waktuWib(e.waktu)}
                      {e.referensiTampil ? ` · ${e.referensiTampil}` : ""}
                    </span>
                  </span>
                  <span className="l-stack l-stack--sm akun__nominal">
                    <span className={`num akun__mutasi akun__mutasi--${arah}`}>
                      {arah === "masuk" ? "+" : arah === "keluar" ? "−" : ""}
                      {rupiah(Math.abs(e.jumlahRp))}
                    </span>
                    <span className="akun__catatan num">{T.sesudah(rupiah(e.saldoSesudahRp))}</span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {q.hasNextPage && (
          <button
            type="button"
            className="btn btn--secondary btn--block"
            disabled={q.isFetchingNextPage || !online}
            aria-busy={q.isFetchingNextPage || undefined}
            onClick={() => void q.fetchNextPage()}
          >
            {T.muatLagi}
          </button>
        )}
      </section>
      <Link to="/akun" className="btn btn--ghost btn--block">
        Kembali ke Akun
      </Link>
    </section>
  );
}
