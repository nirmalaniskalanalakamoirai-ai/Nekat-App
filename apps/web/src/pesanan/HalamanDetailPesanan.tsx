// H-11 Status pesanan — detail `/pesanan/:id` (T-007 §5 H-11, T-035). Urutan: status besar → garis waktu →
// kartu aksi → barang → tagihan → kredit Poin NEKAT → bantuan. Garis waktu = daftar berurutan dengan
// langkah aktif `aria-current="step"`; status tidak hanya warna.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DetailPesanan, SlotDipindahPesanan } from "@nekat/shared";
import { useState } from "react";
import { Link, Navigate, useLocation, useParams } from "react-router";
import { useOnline } from "../jaringan/online";
import { AjakanGabungLingkaran } from "../lingkaran/AjakanGabung";
import { tujuanBilaBelumMasuk } from "../masuk/tujuan";
import { rupiah } from "../tagihan/format";
import { ambilDetailPesanan, GalatPesanan, mintaBatalPesanan } from "./api";
import { KartuKodeAmbil } from "./KartuKodeAmbil";
import {
  jamSlot,
  labelLangkah,
  nadaStatus,
  T,
  tanggalSlot,
  teksSlotDipindah,
  teksStatus,
  TS,
  waktuSingkat,
} from "./teks";
import "./pesanan.css";

export function HalamanDetailPesanan() {
  const { id = "" } = useParams();
  const { pathname } = useLocation();
  const online = useOnline();
  const q = useQuery({
    queryKey: ["pesanan", id],
    queryFn: () => ambilDetailPesanan(id),
    retry: (n, e) => !(e instanceof GalatPesanan && [401, 403, 404].includes(e.status)) && n < 2,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });

  if (q.isPending) {
    return (
      <section className="pesanan l-stack" aria-busy="true" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judulDetail}</h1>
        <div className="skeleton pesanan__skeleton pesanan__skeleton--besar" />
        <p className="sr-only">{T.memuat}</p>
      </section>
    );
  }
  if (q.isError) {
    const e = q.error;
    const tujuan = tujuanBilaBelumMasuk(e instanceof GalatPesanan ? e.status : null, pathname);
    if (tujuan) return <Navigate to={tujuan} replace />;
    const tidakAda = e instanceof GalatPesanan && e.status === 404;
    const ditolak = e instanceof GalatPesanan && e.status === 403;
    return (
      <section className="pesanan l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judulDetail}</h1>
        <p className="pesanan__galat" role="alert">
          {ditolak
            ? e.message
            : tidakAda
              ? T.tidakDitemukan
              : !online
                ? T.offlineGagal
                : T.gangguan}
        </p>
        {!ditolak && !tidakAda && (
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
  return <Detail d={q.data} online={online} />;
}

function Detail({ d, online }: { d: DetailPesanan; online: boolean }) {
  const r = d.ringkasan;
  const nada = nadaStatus(r.status);
  const t = d.tagihan;
  return (
    <section className="pesanan l-stack" aria-labelledby="judul-halaman">
      <Link to="/pesanan" className="pesanan__kembali">
        ← {T.kembali}
      </Link>
      <h1 id="judul-halaman">{T.judulDetail}</h1>
      {!online && (
        <p className="pesanan__info" role="status">
          {T.offline}
        </p>
      )}

      <div className={`card pesanan__status-besar pesanan__status-besar--${nada || "netral"}`}>
        <p className="pesanan__status-teks" role="status">
          {d.slotDipindah?.dibatalkanPada
            ? TS.statusBatal
            : teksStatus(r.status, {
                kedaluwarsaPada: r.kedaluwarsaPada,
                cutOffPada: r.slot.cutOffPada,
                kreditSaldoRp: d.kreditSaldoRp,
                namaDropPoint: d.namaDropPoint,
              })}
        </p>
        <p className="pesanan__jadwal">
          {T.jadwal}: {tanggalSlot(r.slot.tanggal)} · {jamSlot(r.slot.mulai, r.slot.selesai)} WIB
        </p>
        <p className="pesanan__jadwal">
          {d.caraKirim === "DROP_POINT" && d.namaDropPoint
            ? T.ambilDi(d.namaDropPoint)
            : d.caraKirim === "ANTAR_RUMAH"
              ? T.antarRumah
              : ""}
        </p>
      </div>

      {d.slotDipindah && <KartuSlotDipindah pesertaId={r.id} s={d.slotDipindah} online={online} />}

      {/* T-062: kode ambil drop point (hanya pemilik paket; server yang memutuskan) */}
      {r.status === "SIAP_DIAMBIL" && (
        <KartuKodeAmbil url={`/api/pesanan/${encodeURIComponent(r.id)}/kode-ambil`} />
      )}

      {/* Kartu aksi sesuai status */}
      {t?.bisaDibayar && t.id && (
        <Link to={`/tagihan/${t.id}`} className="btn btn--primary btn--block">
          {T.bayarSekarang}
        </Link>
      )}
      {d.kodeGrup && (
        <Link to={`/g/${d.kodeGrup}`} className="btn btn--secondary btn--block">
          {T.lihatGrup}
        </Link>
      )}

      <section className="card l-stack" aria-labelledby="judul-garis-waktu">
        <h2 id="judul-garis-waktu">{T.garisWaktu}</h2>
        <ol className="garis-waktu">
          {d.langkah.map((l) => (
            <li
              key={l.kode}
              className={`garis-waktu__langkah garis-waktu__langkah--${l.keadaan}`}
              aria-current={l.keadaan === "aktif" ? "step" : undefined}
            >
              <span className="garis-waktu__titik" aria-hidden="true" />
              <span className="garis-waktu__label">
                {labelLangkah(l.kode, r.status)}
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
        {d.barang.length === 0 ? (
          <p className="pesanan__catatan">{T.belumAdaBarang}</p>
        ) : (
          <ul className="pesanan__barang">
            {d.barang.map((b, i) => (
              <li key={`${b.nama}-${String(i)}`}>
                <span>{b.nama}</span>
                <span className="num">
                  {b.dibatalkan
                    ? T.dibatalkan
                    : b.qtyTeralokasi !== null && b.qtyTeralokasi < b.qty
                      ? T.tersedia(b.qtyTeralokasi, b.qty)
                      : `× ${String(b.qty)}`}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {t && (
        <section className="card l-stack" aria-labelledby="judul-tagihan">
          <h2 id="judul-tagihan">{T.rincianBayar}</h2>
          {t.sayaPembayar ? (
            <dl className="pesanan__rincian">
              <div>
                <dt>Status</dt>
                <dd>{T.statusTagihan[t.status]}</dd>
              </div>
              {t.totalRp !== null && (
                <div>
                  <dt>{T.total}</dt>
                  <dd className="num">{rupiah(t.totalRp)}</dd>
                </div>
              )}
              {t.saldoDipakaiRp !== null && t.saldoDipakaiRp > 0 && (
                <div>
                  <dt>{T.saldoDipakai}</dt>
                  <dd className="num">−{rupiah(t.saldoDipakaiRp)}</dd>
                </div>
              )}
              {t.status === "DITERBITKAN" && t.sisaBayarRp !== null && (
                <div>
                  <dt>{T.sisaBayar}</dt>
                  <dd className="num">{rupiah(t.sisaBayarRp)}</dd>
                </div>
              )}
            </dl>
          ) : (
            <p className="pesanan__catatan">{T.tagihanHost}</p>
          )}
          {t.id && !t.bisaDibayar && (
            <Link to={`/tagihan/${t.id}`} className="btn btn--ghost">
              {T.lihatTagihan}
            </Link>
          )}
        </section>
      )}

      {/* T-076: ajakan Lingkaran Belanja dari grup yang berhasil (spec T-074 §9, H-11). */}
      <AjakanGabungLingkaran sumber="STATUS_PESANAN" aktif={d.kodeGrup !== null} />

      {d.kreditSaldoRp > 0 && (
        <div className="card pesanan__kredit">
          <span>{T.kreditSaldo}</span>
          <span className="num">+{rupiah(d.kreditSaldoRp)}</span>
        </div>
      )}

      <p className="pesanan__catatan">{T.bantuan}</p>
    </section>
  );
}

/**
 * T-067 (AG-09): tujuan tombol WA-16 "Pilih tetap kirim atau batalkan di aplikasi". "Tetap kirim" tidak
 * mengirim apa pun ke server (pesanan memang tetap dikirim); "Batalkan pesanan" minta konfirmasi dulu, lalu
 * POST idempoten (tombol dikunci selama memproses; ketuk ganda tetap aman di server).
 */
function KartuSlotDipindah({
  pesertaId,
  s,
  online,
}: {
  pesertaId: string;
  s: SlotDipindahPesanan;
  online: boolean;
}) {
  const qc = useQueryClient();
  const [tahap, setTahap] = useState<"pilih" | "konfirmasi" | "tetap">("pilih");
  const m = useMutation({
    mutationFn: () => mintaBatalPesanan(pesertaId),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["pesanan"] });
    },
  });
  const t = teksSlotDipindah(s);
  return (
    <section className="card l-stack pesanan__pindah" aria-labelledby="judul-slot-dipindah">
      <h2 id="judul-slot-dipindah">{t.judul}</h2>
      <p>{t.isi}</p>
      {t.dana && <p className="pesanan__catatan">{t.dana}</p>}
      {m.isSuccess && (
        <p className="pesanan__info" role="status">
          {TS.berhasil}
        </p>
      )}
      {m.isError && (
        <p className="pesanan__galat" role="alert">
          {m.error instanceof GalatPesanan ? m.error.message : T.gangguan}
        </p>
      )}
      {s.bisaBatal && !m.isSuccess && tahap === "pilih" && (
        <div className="l-stack">
          <button
            type="button"
            className="btn btn--secondary btn--block"
            onClick={() => {
              setTahap("tetap");
            }}
          >
            {TS.tetapKirim}
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--block"
            onClick={() => {
              setTahap("konfirmasi");
            }}
          >
            {TS.batalkan}
          </button>
        </div>
      )}
      {s.bisaBatal && tahap === "tetap" && (
        <p className="pesanan__info" role="status">
          {TS.tetapKirimInfo}
        </p>
      )}
      {s.bisaBatal && !m.isSuccess && tahap === "konfirmasi" && (
        <div className="l-stack" role="group" aria-labelledby="judul-konfirmasi-batal">
          <h3 id="judul-konfirmasi-batal">{TS.konfirmasiJudul}</h3>
          <p>{TS.konfirmasiIsi}</p>
          <button
            type="button"
            className="btn btn--primary btn--block"
            disabled={m.isPending || !online}
            onClick={() => {
              m.mutate();
            }}
          >
            {m.isPending ? TS.memproses : TS.yaBatalkan}
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--block"
            disabled={m.isPending}
            onClick={() => {
              setTahap("pilih");
            }}
          >
            {TS.kembali}
          </button>
        </div>
      )}
    </section>
  );
}
