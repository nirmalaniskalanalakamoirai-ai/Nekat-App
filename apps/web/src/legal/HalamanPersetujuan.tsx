// H-08 Persetujuan S&K & Kebijakan Privasi — `/persetujuan?kembali=…` (T-007 §H-08, T-017, F-23).
// Wajib login. Tidak perlu setuju → langsung ke tujuan. Kotak wajib TIDAK dicentang bawaan; dokumen
// bisa dibaca dulu di lembar (bukan pindah halaman). Versi yang dikirim = versi yang ditampilkan;
// server menolak (409) bila versi berlaku berubah di tengah jalan → status dimuat ulang.
import { slugDariJenisLegal, TEKS_PERSETUJUAN_WAJIB, type SlugLegal } from "@nekat/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type SyntheticEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { apiMasuk, GalatMasuk, PESAN_JARINGAN } from "../masuk/api";
import { linkMasuk } from "../masuk/tujuan";
import { apiLegal, type StatusPersetujuan } from "./api";
import { GalatDokumen, MetaDokumen, useDokumenLegal } from "./HalamanLegal";
import { DokumenMarkdown } from "./Markdown";
import { tujuanSetelahSetuju } from "./tujuan";
import "./legal.css";

const KUNCI_STATUS = ["persetujuan"] as const;

/** Lembar baca dokumen (native <dialog>: fokus terkurung & Esc menutup). */
function LembarDokumen({
  slug,
  terbuka,
  tutup,
  versiDiharapkan,
  versiBerubah,
}: {
  slug: SlugLegal;
  terbuka: boolean;
  tutup: () => void;
  versiDiharapkan: string | null;
  versiBerubah: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const idJudul = useId();
  const q = useDokumenLegal(slug, terbuka);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (terbuka && !d.open) d.showModal();
    if (!terbuka && d.open) d.close();
  }, [terbuka]);
  // Teks yang dibaca harus versi yang akan disetujui. Beda (mis. cache server 60 dtk saat pergantian
  // versi) → beri tahu; pengguna memuat ulang sendiri (tanpa putaran muat-ulang otomatis).
  const beda = q.data !== undefined && versiDiharapkan !== null && q.data.versi !== versiDiharapkan;
  return (
    <dialog ref={ref} className="lembar" aria-labelledby={idJudul} onClose={tutup}>
      <div className="lembar__kepala">
        <h2 id={idJudul}>{slug === "syarat" ? "Syarat & Ketentuan" : "Kebijakan Privasi"}</h2>
        <button type="button" className="btn btn--ghost tap" onClick={tutup}>
          Tutup
        </button>
      </div>
      <div className="lembar__isi">
        {q.isPending ? (
          <p className="legal-meta" role="status">
            Memuat dokumen…
          </p>
        ) : q.isError ? (
          <GalatDokumen err={q.error} ulang={() => void q.refetch()} />
        ) : (
          <>
            {beda ? (
              <div className="card l-stack l-stack--sm" role="alert">
                <p className="legal-galat">
                  Dokumen baru saja diperbarui. Muat ulang untuk versi terbaru.
                </p>
                <button type="button" className="btn btn--secondary" onClick={versiBerubah}>
                  Muat ulang
                </button>
              </div>
            ) : null}
            <MetaDokumen d={q.data} />
            <DokumenMarkdown isi={q.data.isi} turunJudul={1} />
          </>
        )}
      </div>
    </dialog>
  );
}

export function HalamanPersetujuan() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const tujuan = tujuanSetelahSetuju(params.get("kembali"));
  const qc = useQueryClient();

  const [centang, setCentang] = useState(false);
  const [sibuk, setSibuk] = useState(false);
  const [galat, setGalat] = useState<string | null>(null);
  const [alasanTampil, setAlasanTampil] = useState(false);
  const [lembar, setLembar] = useState<SlugLegal | null>(null);
  const idCentang = useId();
  const idAlasan = useId();
  const idGalat = useId();
  const centangRef = useRef<HTMLInputElement>(null);

  const status = useQuery<StatusPersetujuan | "BELUM_MASUK">({
    queryKey: KUNCI_STATUS,
    queryFn: async () => {
      // Pastikan token CSRF ada di memori (muat ulang halaman) sebelum POST nanti.
      if (!(await apiMasuk.saya())) return "BELUM_MASUK";
      return apiLegal.status();
    },
    retry: 1,
    staleTime: 0,
  });

  const data = status.data;
  useEffect(() => {
    if (data === "BELUM_MASUK") void navigate(linkMasuk(tujuan), { replace: true });
    else if (data && !data.perluSetuju) void navigate(tujuan, { replace: true });
  }, [data, navigate, tujuan]);

  const muatUlang = () => {
    setCentang(false);
    setLembar(null);
    void qc.invalidateQueries({ queryKey: KUNCI_STATUS });
    void qc.invalidateQueries({ queryKey: ["legal"] });
  };

  if (status.isPending || data === "BELUM_MASUK" || (data && !data.perluSetuju)) {
    return (
      <section className="legal l-stack" aria-busy="true">
        <p className="legal-meta" role="status">
          Memuat…
        </p>
      </section>
    );
  }
  if (status.isError) {
    return (
      <section className="legal l-stack" aria-labelledby="judul-persetujuan">
        <h1 id="judul-persetujuan">Syarat & privasi</h1>
        <GalatDokumen err={status.error} ulang={() => void status.refetch()} />
      </section>
    );
  }

  const s = data;
  if (!s) return null;
  // Versi yang DITAMPILKAN saat ini = versi yang dikirim (server menolak bila sudah berubah).
  const dikirim = s.dokumen.flatMap((d) =>
    d.versiBerlaku ? [{ jenis: d.jenis, versi: d.versiBerlaku }] : [],
  );
  const belumAda = s.dokumen.some((d) => d.versiBerlaku === null);
  const pembaruan = s.dokumen.some((d) => d.alasan === "VERSI_BARU");
  const versi = (slug: SlugLegal) =>
    s.dokumen.find((d) => slugDariJenisLegal(d.jenis) === slug)?.versiBerlaku ?? null;

  async function kirim(e: SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!centang) {
      setAlasanTampil(true);
      centangRef.current?.focus();
      return;
    }
    if (sibuk) return;
    setSibuk(true);
    setGalat(null);
    try {
      await apiLegal.setujui(dikirim);
      void navigate(tujuan, { replace: true });
    } catch (err) {
      if (err instanceof GalatMasuk && err.status === 401) {
        void navigate(linkMasuk(tujuan), { replace: true });
        return;
      }
      if (err instanceof GalatMasuk && err.kode === "VERSI_BERUBAH") {
        setGalat("Ada pembaruan dokumen. Baca versi terbaru lalu centang lagi.");
        muatUlang();
      } else {
        setGalat(
          err instanceof GalatMasuk && err.status === 0
            ? PESAN_JARINGAN
            : "Persetujuan belum tersimpan. Coba lagi.",
        );
      }
    } finally {
      setSibuk(false);
    }
  }

  if (belumAda) {
    return (
      <section className="legal l-stack" aria-labelledby="judul-persetujuan">
        <h1 id="judul-persetujuan">Syarat & privasi</h1>
        <div className="card" role="alert">
          <p className="legal-galat">Dokumen belum tersedia. Coba lagi nanti.</p>
        </div>
        <p>
          <Link to="/" className="btn btn--secondary">
            Lihat katalog
          </Link>
        </p>
      </section>
    );
  }

  return (
    <section className="legal persetujuan l-stack" aria-labelledby="judul-persetujuan">
      <h1 id="judul-persetujuan">
        {pembaruan ? "Ada pembaruan Syarat & Ketentuan" : "Sebelum ikut grup"}
      </h1>
      {pembaruan ? (
        <p className="legal-meta">
          Kami memperbarui dokumen. Baca dan setujui versi terbaru untuk ikut grup berikutnya.
        </p>
      ) : null}

      <ul className="persetujuan__ringkas">
        <li>Grup jalan bila minimal 3 orang ikut.</li>
        <li>Tagihan harus dibayar dalam 60 menit sejak terbit.</li>
        <li>Selisih harga dan pengembalian dana masuk ke Saldo NEKAT.</li>
      </ul>

      <div className="l-stack l-stack--sm">
        <button
          type="button"
          className="btn btn--secondary btn--block"
          onClick={() => {
            setLembar("syarat");
          }}
        >
          Baca Syarat & Ketentuan
        </button>
        <button
          type="button"
          className="btn btn--secondary btn--block"
          onClick={() => {
            setLembar("privasi");
          }}
        >
          Baca Kebijakan Privasi
        </button>
      </div>

      <form className="l-stack" onSubmit={(e) => void kirim(e)} noValidate>
        <div className="persetujuan__kotak">
          <input
            id={idCentang}
            ref={centangRef}
            type="checkbox"
            className="persetujuan__centang"
            checked={centang}
            onChange={(e) => {
              setCentang(e.target.checked);
              if (e.target.checked) setAlasanTampil(false);
            }}
            aria-describedby={alasanTampil ? idAlasan : undefined}
          />
          <label htmlFor={idCentang}>{TEKS_PERSETUJUAN_WAJIB}</label>
        </div>

        {galat ? (
          <p id={idGalat} className="legal-galat" role="alert">
            {galat}
          </p>
        ) : null}

        <p className="persetujuan__lain">
          Kamu tetap bisa melihat katalog. Untuk ikut grup, persetujuan diperlukan.{" "}
          <Link to="/">Lihat katalog</Link>
        </p>

        <div className="l-cta-bar">
          <div className="l-stack l-stack--sm persetujuan__cta">
            <p
              id={idAlasan}
              className={alasanTampil ? "persetujuan__alasan" : "sr-only"}
              aria-live="polite"
            >
              {centang ? "" : "Centang persetujuan untuk lanjut."}
            </p>
            <button
              className="btn btn--primary btn--block"
              aria-disabled={!centang || sibuk || undefined}
              aria-describedby={!centang ? idAlasan : galat ? idGalat : undefined}
              aria-busy={sibuk || undefined}
            >
              {sibuk ? "Menyimpan…" : "Setuju & lanjut"}
            </button>
          </div>
        </div>
      </form>

      {(["syarat", "privasi"] as const).map((slug) => (
        <LembarDokumen
          key={slug}
          slug={slug}
          terbuka={lembar === slug}
          tutup={() => {
            setLembar(null);
          }}
          versiDiharapkan={versi(slug)}
          versiBerubah={muatUlang}
        />
      ))}
    </section>
  );
}
