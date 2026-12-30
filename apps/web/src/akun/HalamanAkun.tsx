// H-13 Akun `/akun` (T-071; keputusan.md §17 W-05, N-10, SK-08 c). Pengaturan dari server: opt-in WhatsApp
// (pencabutan HANYA di sini, W-05) dan pengingat "ajak teman" (N-10). Tautan Saldo, Syarat & Ketentuan,
// Kebijakan Privasi. Tema disimpan di HP (preferensi tampilan, bukan data akun). Tanpa sesi → /masuk.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { GalatGrup } from "../grup/api";
import { useOnline } from "../jaringan/online";
import { jumlahUndanganBaru } from "../lingkaran/logika";
import { useFiturLingkaran, useUndangan } from "../lingkaran/kueri";
import { apiMasuk } from "../masuk/api";
import { tujuanBilaBelumMasuk } from "../masuk/tujuan";
import { atributTema, type PilihanTema } from "../rute";
import { apiAkun, type PengaturanAkun } from "./api";
import { T_AKUN as T } from "./teks";
import "./akun.css";

export const KUNCI_PENGATURAN = ["akun", "pengaturan"] as const;
const KUNCI_TEMA = "nekat:tema";

function bacaTema(): PilihanTema {
  try {
    const v = typeof localStorage === "undefined" ? null : localStorage.getItem(KUNCI_TEMA);
    return v === "terang" || v === "gelap" ? v : "ikuti-hp";
  } catch {
    return "ikuti-hp";
  }
}

function simpanTema(p: PilihanTema) {
  try {
    if (p === "ikuti-hp") localStorage.removeItem(KUNCI_TEMA);
    else localStorage.setItem(KUNCI_TEMA, p);
  } catch {
    // Penyimpanan tidak tersedia: tema tetap berlaku untuk sesi halaman ini.
  }
  const attr = atributTema(p);
  if (attr) document.documentElement.setAttribute("data-theme", attr);
  else document.documentElement.removeAttribute("data-theme");
}

function Saklar({
  label,
  ket,
  nyala,
  nonaktif,
  onUbah,
}: {
  label: string;
  ket: string;
  nyala: boolean;
  nonaktif: boolean;
  onUbah: (v: boolean) => void;
}) {
  const id = useId();
  const idKet = useId();
  return (
    <div className="akun__saklar">
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={nyala}
        disabled={nonaktif}
        aria-describedby={idKet}
        onChange={(e) => {
          onUbah(e.target.checked);
        }}
      />
      <label htmlFor={id} className="l-stack l-stack--sm">
        <span className="akun__tebal">{label}</span>
        <span id={idKet} className="akun__catatan">
          {ket}
        </span>
      </label>
    </div>
  );
}

export function HalamanAkun() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const online = useOnline();
  const qc = useQueryClient();
  const [info, setInfo] = useState<string | null>(null);
  const [galat, setGalat] = useState<string | null>(null);
  const [tema, setTema] = useState<PilihanTema>(bacaTema);
  const idTema = useId();
  // T-076: Pengaturan → Lingkaran (flag mati / belum masuk → tautan tidak dirender, LB-E-09).
  const fiturLingkaran = useFiturLingkaran();
  const undanganQ = useUndangan(fiturLingkaran === "AKTIF");
  const nUndangan = jumlahUndanganBaru(undanganQ.data);

  const q = useQuery({
    queryKey: KUNCI_PENGATURAN,
    queryFn: apiAkun.pengaturan,
    retry: (n, e) => !(e instanceof GalatGrup && [401, 403].includes(e.status)) && n < 2,
    refetchOnWindowFocus: false,
  });
  const ubah = useMutation({
    mutationFn: apiAkun.ubah,
    onMutate: () => {
      setInfo(null);
      setGalat(null);
    },
    onSuccess: (p: PengaturanAkun) => {
      qc.setQueryData(KUNCI_PENGATURAN, p);
      setInfo(T.tersimpan);
    },
    onError: (e) => {
      setGalat(
        e instanceof GalatGrup && e.status !== 0 && e.status < 500 ? e.message : T.gagalSimpan,
      );
      void qc.invalidateQueries({ queryKey: KUNCI_PENGATURAN });
    },
  });
  const keluar = useMutation({
    mutationFn: apiMasuk.keluar,
    onSuccess: () => {
      qc.clear();
      void navigate("/", { replace: true });
    },
    onError: () => {
      setGalat(T.keluarGagal);
    },
  });

  if (q.isError) {
    const e = q.error;
    const tujuan = tujuanBilaBelumMasuk(e instanceof GalatGrup ? e.status : null, pathname);
    if (tujuan) return <Navigate to={tujuan} replace />;
  }

  const p = q.data;
  const sibuk = ubah.isPending || !online;
  return (
    <section className="akun l-stack" aria-labelledby="judul-halaman">
      <h1 id="judul-halaman">{T.judul}</h1>
      {info && (
        <p className="akun__info" role="status">
          {info}
        </p>
      )}
      {galat && (
        <p className="akun__galat" role="alert">
          {galat}
        </p>
      )}

      <section className="card l-stack" aria-labelledby="judul-notifikasi" aria-busy={q.isPending}>
        <h2 id="judul-notifikasi">{T.notifikasi}</h2>
        {q.isPending && <p role="status">{T.memuat}</p>}
        {q.isError && (
          <>
            <p className="akun__galat" role="alert">
              {q.error instanceof GalatGrup && q.error.status === 403
                ? q.error.message
                : T.gangguan}
            </p>
            <button type="button" className="btn btn--secondary" onClick={() => void q.refetch()}>
              {T.cobaLagi}
            </button>
          </>
        )}
        {p && (
          <>
            <Saklar
              label={T.waOptin}
              ket={p.waOptin ? T.waOptinKet : T.waOptinMati}
              nyala={p.waOptin}
              nonaktif={sibuk}
              onUbah={(v) => {
                ubah.mutate({ waOptin: v });
              }}
            />
            <Saklar
              label={T.pengingatAjak}
              ket={T.pengingatAjakKet}
              nyala={p.pengingatAjak}
              nonaktif={sibuk}
              onUbah={(v) => {
                ubah.mutate({ pengingatAjak: v });
              }}
            />
          </>
        )}
      </section>

      <fieldset className="card l-stack l-stack--sm akun__tema">
        <legend id={idTema}>{T.tampilan}</legend>
        {(["ikuti-hp", "terang", "gelap"] as const).map((t) => (
          <label key={t} className="akun__pilihan">
            <input
              type="radio"
              name="tema"
              checked={tema === t}
              onChange={() => {
                setTema(t);
                simpanTema(t);
              }}
            />{" "}
            {T.tema[t]}
          </label>
        ))}
      </fieldset>

      <nav className="card l-stack l-stack--sm" aria-label={T.lainnya}>
        <h2>{T.lainnya}</h2>
        <ul className="akun__tautan">
          <li>
            <Link to="/saldo">{T.saldo}</Link>
          </li>
          {fiturLingkaran === "AKTIF" && (
            <>
              <li>
                <Link to="/lingkaran">Lingkaran Belanja</Link>
              </li>
              <li>
                <Link to="/undangan">
                  Undangan
                  {nUndangan > 0 && (
                    <>
                      {" "}
                      <span className="lencana num" aria-hidden="true">
                        {nUndangan}
                      </span>
                      <span className="sr-only">, {String(nUndangan)} undangan baru</span>
                    </>
                  )}
                </Link>
              </li>
            </>
          )}
          <li>
            <Link to="/legal/syarat">{T.syarat}</Link>
          </li>
          <li>
            <Link to="/legal/privasi">{T.privasi}</Link>
          </li>
        </ul>
      </nav>

      <button
        type="button"
        className="btn btn--secondary btn--block"
        disabled={keluar.isPending}
        aria-busy={keluar.isPending || undefined}
        onClick={() => {
          setGalat(null);
          keluar.mutate();
        }}
      >
        {T.keluar}
      </button>
    </section>
  );
}
