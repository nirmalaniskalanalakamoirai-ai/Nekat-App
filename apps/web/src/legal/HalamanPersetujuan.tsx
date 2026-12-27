// H-08 Persetujuan S&K & Kebijakan Privasi — `/persetujuan?kembali=…` (T-007 §H-08, T-017, F-23).
// Wajib login. Tidak perlu setuju → langsung ke tujuan. Kotak wajib TIDAK dicentang bawaan; dokumen
// bisa dibaca dulu di lembar (bukan pindah halaman). Teks diminta PER VERSI status (`?versi=`) dan
// dimuat di awal; tombol setuju baru aktif bila teks kedua dokumen termuat dengan versi yang sama
// dengan status. Yang dikirim = versi + hash teks yang termuat; server menolak (409) bila berubah.
import { slugDariJenisLegal, TEKS_PERSETUJUAN_WAJIB, type SlugLegal } from "@nekat/shared";
import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState, type SyntheticEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { apiAkun } from "../akun/api";
import { butirRingkasanH08, JUDUL_H08 } from "../akun/teks";
import { GalatMasuk, PESAN_JARINGAN } from "../masuk/api";
import { linkMasuk } from "../masuk/tujuan";
import {
  ambilStatusPersetujuan,
  apiLegal,
  KUNCI_STATUS_PERSETUJUAN,
  type DokumenLegal,
} from "./api";
import { GalatDokumen, MetaDokumen, useDokumenLegal } from "./HalamanLegal";
import {
  akunTidakAktif,
  kesiapanSetuju,
  PESAN_AKUN_TIDAK_AKTIF,
  PESAN_BELUM_SIAP,
  tindakanSetelahGagal,
} from "./keputusan";
import { DokumenMarkdown } from "./Markdown";
import { tujuanSetelahSetuju } from "./tujuan";
import "./legal.css";

const KUNCI_STATUS = KUNCI_STATUS_PERSETUJUAN;

/** Lembar baca dokumen (native <dialog>: fokus terkurung & Esc menutup). */
function LembarDokumen({
  slug,
  q,
  terbuka,
  tutup,
}: {
  slug: SlugLegal;
  q: UseQueryResult<DokumenLegal>;
  terbuka: boolean;
  tutup: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const idJudul = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (terbuka && !d.open) d.showModal();
    if (!terbuka && d.open) d.close();
  }, [terbuka]);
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
  const [akunBeku, setAkunBeku] = useState(false);
  const [alasanTampil, setAlasanTampil] = useState(false);
  const [lembar, setLembar] = useState<SlugLegal | null>(null);
  const idCentang = useId();
  const idAlasan = useId();
  const idGalat = useId();
  const centangRef = useRef<HTMLInputElement>(null);

  const status = useQuery({
    queryKey: KUNCI_STATUS,
    // Pastikan token CSRF ada di memori (muat ulang halaman) sebelum POST nanti.
    queryFn: ambilStatusPersetujuan,
    retry: 1,
    staleTime: 0,
  });
  // SK-08 (d): angka ringkasan dari konfigurasi; galat → teks netral (tidak menghalangi persetujuan).
  const qAturan = useQuery({
    queryKey: ["akun", "ringkasan-aturan"],
    queryFn: apiAkun.ringkasanAturan,
    retry: false,
    staleTime: 5 * 60_000,
  });

  const data = status.data;
  const s = data && data !== "BELUM_MASUK" && data.perluSetuju ? data : null;
  const versi = (slug: SlugLegal) =>
    s?.dokumen.find((d) => slugDariJenisLegal(d.jenis) === slug)?.versiBerlaku ?? undefined;
  const vSk = versi("syarat");
  const vKp = versi("privasi");
  // Teks dimuat di awal (bukan saat lembar dibuka) agar hash yang dikirim = teks versi status.
  const qSk = useDokumenLegal("syarat", vSk !== undefined, vSk);
  const qKp = useDokumenLegal("privasi", vKp !== undefined, vKp);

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
  // T-016c: akun DIBEKUKAN/DIHAPUS ditolak 403 di semua rute pembeli. Itu bukan masalah dokumen:
  // pesan sendiri + jalan keluar ke katalog (T-007 §4.1 "Akun dibekukan").
  const kodeGalatStatus = status.error instanceof GalatMasuk ? status.error.kode : "";
  if (akunBeku || akunTidakAktif(kodeGalatStatus)) {
    return (
      <section className="legal l-stack" aria-labelledby="judul-persetujuan">
        <h1 id="judul-persetujuan">Syarat & privasi</h1>
        <div className="card" role="alert">
          <p className="legal-galat">{PESAN_AKUN_TIDAK_AKTIF}</p>
        </div>
        <p>
          <Link to="/" className="btn btn--secondary">
            Lihat katalog
          </Link>
        </p>
      </section>
    );
  }
  if (status.isError || !s) {
    return (
      <section className="legal l-stack" aria-labelledby="judul-persetujuan">
        <h1 id="judul-persetujuan">Syarat & privasi</h1>
        <GalatDokumen err={status.error} ulang={() => void status.refetch()} />
      </section>
    );
  }

  const belumAda = s.dokumen.some((d) => d.versiBerlaku === null);
  const pembaruan = s.dokumen.some((d) => d.alasan === "VERSI_BARU");
  // Versi di status sudah tidak berlaku saat teks diminta (409) → perlu muat ulang status.
  const versiBerganti = [qSk.error, qKp.error].some(
    (e) => e instanceof GalatMasuk && e.kode === "VERSI_BERUBAH",
  );
  const teksGagal = !versiBerganti && (qSk.isError || qKp.isError);
  const kesiapan = kesiapanSetuju({
    centang,
    sibuk,
    status: s.dokumen,
    teks: [qSk.data, qKp.data],
    teksGagal,
  });
  const alasanTombol = kesiapan.siap ? null : PESAN_BELUM_SIAP[kesiapan.alasan];

  async function kirim(e: SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!kesiapan.siap) {
      setAlasanTampil(true);
      if (!centang) centangRef.current?.focus();
      return;
    }
    setSibuk(true);
    setGalat(null);
    try {
      await apiLegal.setujui(kesiapan.dikirim);
      void navigate(tujuan, { replace: true });
    } catch (err) {
      const t = err instanceof GalatMasuk ? tindakanSetelahGagal(err) : "GALAT";
      if (t === "MASUK") {
        void navigate(linkMasuk(tujuan), { replace: true });
        return;
      }
      if (t === "AKUN_TIDAK_AKTIF") {
        setAkunBeku(true);
        return;
      }
      if (t === "MUAT_ULANG") {
        setGalat("Ada pembaruan dokumen. Baca versi terbaru lalu centang lagi.");
        muatUlang();
      } else {
        setGalat(t === "JARINGAN" ? PESAN_JARINGAN : "Persetujuan belum tersimpan. Coba lagi.");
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
      <h1 id="judul-persetujuan">{pembaruan ? "Ada pembaruan Syarat & Ketentuan" : JUDUL_H08}</h1>
      {pembaruan ? (
        <p className="legal-meta">
          Kami memperbarui dokumen. Baca dan setujui versi terbaru untuk ikut grup berikutnya.
        </p>
      ) : null}

      {/* SK-08 (d): angka dari konfigurasi server; kosong / belum termuat → kalimat tanpa angka. */}
      <ul className="persetujuan__ringkas">
        {butirRingkasanH08(qAturan.data ?? null).map((t) => (
          <li key={t}>{t}</li>
        ))}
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

      {versiBerganti || (!kesiapan.siap && kesiapan.alasan === "VERSI_BEDA") ? (
        <div className="card l-stack l-stack--sm" role="alert">
          <p className="legal-galat">{PESAN_BELUM_SIAP.VERSI_BEDA}</p>
          <button type="button" className="btn btn--secondary" onClick={muatUlang}>
            Muat ulang
          </button>
        </div>
      ) : teksGagal ? (
        <GalatDokumen
          err={qSk.error ?? qKp.error}
          ulang={() => {
            void qSk.refetch();
            void qKp.refetch();
          }}
        />
      ) : null}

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
              {alasanTombol ?? ""}
            </p>
            <button
              className="btn btn--primary btn--block"
              aria-disabled={!kesiapan.siap || undefined}
              aria-describedby={alasanTombol ? idAlasan : galat ? idGalat : undefined}
              aria-busy={sibuk || undefined}
            >
              {sibuk ? "Menyimpan…" : "Setuju & lanjut"}
            </button>
          </div>
        </div>
      </form>

      <LembarDokumen
        slug="syarat"
        q={qSk}
        terbuka={lembar === "syarat"}
        tutup={() => {
          setLembar(null);
        }}
      />
      <LembarDokumen
        slug="privasi"
        q={qKp}
        terbuka={lembar === "privasi"}
        tutup={() => {
          setLembar(null);
        }}
      />
    </section>
  );
}
