// Pengaturan → Lingkaran `/lingkaran` (T-076; spec T-074 §9). Bagian "Lingkaranku" (dimiliki), "Aku anggota",
// "Pernah kamu tolak" (tombol "Gabung" → tampilan calon). Memuat / kosong / galat / offline. Flag mati → fitur
// belum tersedia (pintu masuk di Akun & navigasi juga hilang). Tanpa sesi → /masuk.
import { Link, Navigate, useLocation } from "react-router";
import { GalatGrup } from "../grup/api";
import { useOnline } from "../jaringan/online";
import { tujuanBilaBelumMasuk } from "../masuk/tujuan";
import type { RingkasanLingkaran } from "./api";
import { ringkasGalat, useDaftarLingkaran } from "./kueri";
import { judulLingkaran, pesanGalatLingkaran } from "./logika";
import "../grup/grup.css";
import "./lingkaran.css";

export function HalamanLingkaran() {
  const { pathname } = useLocation();
  const online = useOnline();
  const q = useDaftarLingkaran();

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
          Memuat lingkaran…
        </p>
        <div className="skeleton grup__skeleton" />
      </>
    );
  } else if (q.isError) {
    const e = q.error;
    const g = ringkasGalat(e);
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
  } else {
    const d = q.data;
    const kosong = d.dimiliki.length + d.anggota.length + d.ditolak.length === 0;
    isi = kosong ? (
      <div className="card l-stack l-stack--sm">
        <p>Belum ada lingkaran.</p>
        <p className="grup__catatan">
          Setelah Belanja Bareng berhasil, host bisa menyimpan grupnya sebagai Lingkaran supaya
          mudah belanja bareng lagi.
        </p>
      </div>
    ) : (
      <>
        <Bagian judul="Lingkaranku" daftar={d.dimiliki} />
        <Bagian judul="Aku anggota" daftar={d.anggota} />
        <Bagian judul="Pernah kamu tolak" daftar={d.ditolak} tombol="Gabung" />
      </>
    );
  }

  return (
    <section className="grup lingkaran l-stack" aria-labelledby="judul-halaman">
      <Link to="/akun" className="lingkaran__kembali">
        ← Akun
      </Link>
      <h1 id="judul-halaman">Lingkaran Belanja</h1>
      <p className="grup__catatan">
        Anggota hanya terlihat dengan nama samaran. Kamu bisa keluar kapan saja.
      </p>
      {isi}
      <Link to="/undangan" className="btn btn--secondary btn--block">
        Kotak Undangan
      </Link>
    </section>
  );
}

function Bagian({
  judul,
  daftar,
  tombol,
}: {
  judul: string;
  daftar: readonly RingkasanLingkaran[];
  tombol?: string;
}) {
  if (daftar.length === 0) return null;
  const id = `bagian-${judul.replace(/\s+/g, "-").toLowerCase()}`;
  return (
    <section className="card l-stack l-stack--sm" aria-labelledby={id}>
      <h2 id={id}>{judul}</h2>
      <ul className="lingkaran__daftar">
        {daftar.map((l) => (
          <li key={l.id} className="lingkaran__item">
            <div>
              <p className="lingkaran__nama">{judulLingkaran(l.nama)}</p>
              <p className="grup__catatan">
                Pemilik {l.samaranPemilik} · {String(l.jumlahAnggota)} anggota
              </p>
            </div>
            <Link
              to={`/lingkaran/${encodeURIComponent(l.id)}`}
              className={tombol ? "btn btn--secondary" : "btn btn--ghost"}
              aria-label={`${tombol ?? "Buka"} ${judulLingkaran(l.nama)}`}
            >
              {tombol ?? "Buka"}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
