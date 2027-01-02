// Kotak Undangan `/undangan` (WF-5; spec T-074 §6.5, §9). Kartu BARU: nama lingkaran, samaran pemilik, jadwal,
// jam tutup, "Lihat grup" (→ H-05, alur gabung T-022a yang sudah ada) + "Tolak". DITERIMA: "Kamu sudah ikut" +
// "Buka grup". KEDALUWARSA: abu-abu "Undangan ini sudah tidak berlaku". BENTROK_SLOT: "Kamu sudah ikut grup lain di
// jadwal ini". `lingkaran: null` (lingkaran sudah dihapus) tetap ditampilkan dengan nama netral.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { GalatGrup } from "../grup/api";
import { hariRelatif, jamSlot, jamWibDariIso, tanggalWib } from "../grup/link";
import { useOnline } from "../jaringan/online";
import { tujuanBilaBelumMasuk } from "../masuk/tujuan";
import { apiLingkaran, type Undangan } from "./api";
import { ringkasGalat, segarkanLingkaran, useUndangan } from "./kueri";
import { judulLingkaran, pesanGalatLingkaran, teksKeadaanUndangan } from "./logika";
import { PesanGalatLingkaranKotak } from "./PesanGalat";
import "../grup/grup.css";
import "./lingkaran.css";

export function HalamanUndangan() {
  const { pathname } = useLocation();
  const online = useOnline();
  const q = useUndangan();

  if (q.isError) {
    const e = q.error;
    const tujuan = tujuanBilaBelumMasuk(e instanceof GalatGrup ? e.status : null, pathname);
    if (tujuan) return <Navigate to={tujuan} replace />;
  }

  let isi;
  if (q.isPending) {
    isi = (
      <>
        <p className="sr-only" role="status">
          Memuat undangan…
        </p>
        <div className="skeleton grup__skeleton" />
      </>
    );
  } else if (q.isError) {
    const g = ringkasGalat(q.error);
    isi =
      g.status === 404 || g.status === 503 ? (
        <p className="grup__netral" role="status">
          Lingkaran Belanja belum tersedia.
        </p>
      ) : (
        <div className="card l-stack l-stack--sm" role="alert">
          <p>
            {!online || g.status === 0
              ? "Gagal terhubung. Periksa sinyal lalu coba lagi."
              : pesanGalatLingkaran(g).pesan}
          </p>
          <button
            type="button"
            className="btn btn--primary btn--block"
            onClick={() => void q.refetch()}
            disabled={q.isFetching}
          >
            Coba lagi
          </button>
        </div>
      );
  } else if (q.data.length === 0) {
    isi = (
      <div className="card">
        <p>Belum ada undangan.</p>
      </div>
    );
  } else {
    const sekarang = q.dataUpdatedAt;
    isi = (
      <ul className="lingkaran__undangan" aria-label="Daftar undangan">
        {q.data.map((u) => (
          <li key={u.id}>
            <KartuUndangan u={u} sekarang={sekarang} asal={pathname} />
          </li>
        ))}
      </ul>
    );
  }

  return (
    <section className="grup lingkaran l-stack" aria-labelledby="judul-halaman">
      <Link to="/akun" className="lingkaran__kembali">
        ← Akun
      </Link>
      <h1 id="judul-halaman">Undangan</h1>
      <p className="grup__catatan">
        Undangan Belanja Bareng dari Lingkaran Belanja yang kamu ikuti.
      </p>
      {isi}
    </section>
  );
}

function KartuUndangan({ u, sekarang, asal }: { u: Undangan; sekarang: number; asal: string }) {
  const qc = useQueryClient();
  const online = useOnline();
  const idJudul = useId();
  const tolak = useMutation({
    mutationFn: () => apiLingkaran.tolakUndangan(u.id),
    onSuccess: () => {
      void segarkanLingkaran(qc);
    },
  });
  const galat = tolak.error ? pesanGalatLingkaran(ringkasGalat(tolak.error)) : null;
  const judul = u.lingkaran ? judulLingkaran(u.lingkaran.nama) : "Lingkaran Belanja";
  const keterangan = teksKeadaanUndangan(u.keadaan);
  const s = u.grup.slot;
  const cut = Date.parse(u.grup.jamTutup);
  const pathGrup = `/g/${encodeURIComponent(u.grup.kode)}`;
  const mati = u.keadaan === "KEDALUWARSA";

  return (
    <article
      className={`card l-stack l-stack--sm${mati ? " lingkaran__undangan--mati" : ""}`}
      aria-labelledby={idJudul}
    >
      <h2 id={idJudul}>{judul}</h2>
      {u.lingkaran ? (
        <p className="grup__catatan">Dari {u.lingkaran.samaranPemilik}</p>
      ) : (
        <p className="grup__catatan">Lingkaran ini sudah tidak aktif.</p>
      )}
      <dl className="grup__kepala">
        <div>
          <dt>Dikirim</dt>
          <dd>
            {hariRelatif(s.tanggal, sekarang)} {jamSlot(s.mulai)}–{jamSlot(s.selesai)} WIB
          </dd>
        </div>
        {!Number.isNaN(cut) && (
          <div>
            <dt>Grup tutup</dt>
            <dd>
              {hariRelatif(tanggalWib(cut), sekarang)} {jamWibDariIso(u.grup.jamTutup)} WIB
            </dd>
          </div>
        )}
      </dl>
      {keterangan && (
        <p className={u.keadaan === "DITERIMA" ? "chip chip--success" : "grup__netral"}>
          {keterangan}
        </p>
      )}
      {tolak.isSuccess && (
        <p className="grup__netral" role="status">
          Undangan ditolak.
        </p>
      )}
      {galat && <PesanGalatLingkaranKotak key={tolak.submittedAt} p={galat} asal={asal} />}
      {u.keadaan === "BARU" && !tolak.isSuccess && (
        <div className="l-cluster">
          <Link to={pathGrup} className="btn btn--primary">
            Lihat grup
          </Link>
          <button
            type="button"
            className="btn btn--ghost"
            aria-disabled={tolak.isPending || !online || undefined}
            onClick={() => {
              if (!tolak.isPending && online) tolak.mutate();
            }}
          >
            {tolak.isPending ? "Memproses…" : "Tolak"}
          </button>
        </div>
      )}
      {u.keadaan === "DITERIMA" && (
        <Link to={pathGrup} className="btn btn--secondary btn--block">
          Buka grup
        </Link>
      )}
    </article>
  );
}
