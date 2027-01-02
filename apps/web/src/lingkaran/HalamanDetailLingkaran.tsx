// Detail Lingkaran `/lingkaran/:id` (T-076; spec T-074 §5.3, §9). Nama samaran SAJA (tanpa id akun, HP, alamat).
// Pemilik: ubah nama, daftar samaran, jumlah, "Belanja Bareng lagi", keluar (konfirmasi menyebut perpindahan
// pemilik). Anggota: daftar samaran + keluar. Calon (tawaran / pernah menolak): nama, samaran pemilik, jumlah,
// teks persetujuan + "Gabung" — TANPA daftar anggota. 404 = "Lingkaran tidak ditemukan" untuk semua sebab.
// Akun beku: bisa membaca & keluar; aksi lain nonaktif dengan pesan CS (H-B03, LB-E-08).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
import { Link, Navigate, useLocation, useNavigate, useParams } from "react-router";
import type { BacaGrup } from "../grup/api";
import { GalatGrup } from "../grup/api";
import { AjakTetangga } from "../grup/AjakTetangga";
import { linkGrup } from "../grup/link";
import { segarkanGrupSaya } from "../grup/sesi";
import { useOnline } from "../jaringan/online";
import { baseUrlLinkGrup } from "../konfig";
import { linkPersetujuan } from "../legal/tujuan";
import { tujuanBilaBelumMasuk } from "../masuk/tujuan";
import { apiLingkaran, type DetailLingkaran, type HasilBelanjaLagi } from "./api";
import {
  ingatLingkaranGrup,
  ingatPeran,
  kunciDetail,
  petaPeranTerlihat,
  ringkasGalat,
  segarkanLingkaran,
} from "./kueri";
import { LembarBelanjaLagi } from "./LembarBelanjaLagi";
import {
  jadiPemilikBaru,
  judulLingkaran,
  MAKS_NAMA_LINGKARAN,
  namaDariIsian,
  pesanGalatLingkaran,
  teksAlasanTidakBisa,
  teksKonfirmasiKeluar,
  teksPersetujuan,
  teksRingkasanUndangan,
  teksSetelahKeluar,
} from "./logika";
import { PesanGalatLingkaranKotak } from "./PesanGalat";
import "../grup/grup.css";
import "./lingkaran.css";

export function HalamanDetailLingkaran() {
  const { id = "" } = useParams();
  // Pindah ke lingkaran lain = keadaan halaman baru (banner, konfirmasi, hasil).
  return <IsiDetail key={id} id={id} />;
}

function IsiDetail({ id }: { id: string }) {
  const { pathname } = useLocation();
  const online = useOnline();
  const [keluarInfo, setKeluarInfo] = useState<string | null>(null);
  // Peran yang terakhir terlihat di HP ini dibaca SEKALI saat halaman dibuka (banner pemilik baru, WF-4).
  const [peranSebelum] = useState(() => petaPeranTerlihat()[id]);

  const q = useQuery({
    queryKey: kunciDetail(id),
    queryFn: async () => {
      const d = await apiLingkaran.detail(id);
      ingatPeran(d.id, d.jenis === "CALON" ? "CALON" : d.peranSaya);
      return d;
    },
    retry: (n, e) => !(e instanceof GalatGrup && e.status >= 400 && e.status < 500) && n < 1,
    refetchOnWindowFocus: false,
  });

  if (keluarInfo) {
    return (
      <Kerangka judul="Lingkaran Belanja">
        <p className="grup__info" role="status">
          {keluarInfo}
        </p>
        <Link to="/lingkaran" className="btn btn--secondary btn--block">
          Ke daftar lingkaran
        </Link>
      </Kerangka>
    );
  }

  if (q.isPending) {
    return (
      <Kerangka judul="Lingkaran Belanja" sibuk>
        <p className="sr-only" role="status">
          Memuat lingkaran…
        </p>
        <div className="skeleton grup__skeleton" />
      </Kerangka>
    );
  }
  if (q.isError) {
    const e = q.error;
    const tujuan = tujuanBilaBelumMasuk(e instanceof GalatGrup ? e.status : null, pathname);
    if (tujuan) return <Navigate to={tujuan} replace />;
    if (e instanceof GalatGrup && e.status === 404) {
      return (
        <Kerangka judul="Lingkaran tidak ditemukan">
          <div className="card l-stack l-stack--sm" role="alert">
            <p>Lingkaran ini tidak ada atau kamu tidak punya akses.</p>
            <Link to="/lingkaran" className="btn btn--secondary btn--block">
              Ke daftar lingkaran
            </Link>
          </div>
        </Kerangka>
      );
    }
    return (
      <Kerangka judul="Lingkaran Belanja">
        <div className="card l-stack l-stack--sm" role="alert">
          <p>
            {!online || (e instanceof GalatGrup && e.status === 0)
              ? "Gagal terhubung. Periksa sinyal lalu coba lagi."
              : pesanGalatLingkaran(ringkasGalat(e)).pesan}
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
      </Kerangka>
    );
  }

  const d = q.data;
  if (d.jenis === "CALON") return <TampilanCalon d={d} asal={pathname} />;
  return (
    <TampilanPenuh
      d={d}
      asal={pathname}
      pemilikBaru={jadiPemilikBaru(peranSebelum, d.peranSaya)}
      onKeluar={setKeluarInfo}
    />
  );
}

function Kerangka({
  judul,
  children,
  sibuk = false,
}: {
  judul: string;
  children: ReactNode;
  sibuk?: boolean;
}) {
  return (
    <section
      className="grup lingkaran l-stack"
      aria-labelledby="judul-halaman"
      aria-busy={sibuk || undefined}
    >
      <Link to="/lingkaran" className="lingkaran__kembali">
        ← Lingkaran Belanja
      </Link>
      <h1 id="judul-halaman">{judul}</h1>
      {children}
    </section>
  );
}

function DaftarSamaran({ pemilik, anggota }: { pemilik: string; anggota: readonly string[] }) {
  return (
    <ul className="grup__anggota" aria-label="Anggota lingkaran">
      <li>
        <span className="grup__avatar" aria-hidden="true">
          {Array.from(pemilik)[0] ?? "?"}
        </span>
        <span>{pemilik}</span>
        <span className="chip chip--group">Pemilik</span>
      </li>
      {anggota.map((s, i) => (
        <li key={`${s}-${String(i)}`}>
          <span className="grup__avatar" aria-hidden="true">
            {Array.from(s)[0] ?? "?"}
          </span>
          <span>{s}</span>
        </li>
      ))}
    </ul>
  );
}

function TampilanCalon({
  d,
  asal,
}: {
  d: Extract<DetailLingkaran, { jenis: "CALON" }>;
  asal: string;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const online = useOnline();
  const idTeks = useId();
  const gabung = useMutation({
    mutationFn: () => apiLingkaran.persetujuan(d.id, true, "PENGATURAN"),
    onSuccess: () => {
      void segarkanLingkaran(qc);
    },
    onError: (e) => {
      const p = pesanGalatLingkaran(ringkasGalat(e));
      if (p.aksi === "SETUJU_SK") void navigate(linkPersetujuan(asal));
    },
  });
  const galat = gabung.error ? pesanGalatLingkaran(ringkasGalat(gabung.error)) : null;
  const sibuk = gabung.isPending || !online;
  return (
    <Kerangka judul={judulLingkaran(d.nama)}>
      <div className="card l-stack l-stack--sm">
        <p>
          Pemilik: <strong>{d.samaranPemilik}</strong>
        </p>
        <p>{String(d.jumlahAnggota)} anggota</p>
        <p id={idTeks} className="lingkaran__persetujuan">
          {teksPersetujuan(d.samaranPemilik)}
        </p>
        {galat && galat.aksi !== "SETUJU_SK" && (
          <PesanGalatLingkaranKotak
            key={gabung.submittedAt}
            p={galat}
            asal={asal}
            onCobaLagi={() => {
              gabung.reset();
            }}
          />
        )}
        <button
          type="button"
          className="btn btn--primary btn--block"
          aria-describedby={idTeks}
          aria-disabled={sibuk || undefined}
          onClick={() => {
            if (!sibuk) gabung.mutate();
          }}
        >
          {gabung.isPending ? "Memproses…" : "Gabung"}
        </button>
      </div>
    </Kerangka>
  );
}

function TampilanPenuh({
  d,
  asal,
  pemilikBaru,
  onKeluar,
}: {
  d: Extract<DetailLingkaran, { jenis: "PENUH" }>;
  asal: string;
  pemilikBaru: boolean;
  onKeluar: (pesan: string) => void;
}) {
  const qc = useQueryClient();
  const online = useOnline();
  const idAlasan = useId();
  const [hasil, setHasil] = useState<{ h: HasilBelanjaLagi; ke: number } | null>(null);
  const [konfirmasi, setKonfirmasi] = useState(false);
  const pemilik = d.peranSaya === "PEMILIK";
  const beku = d.alasanTidakBisa === "AKUN_DIBEKUKAN";

  const keluar = useMutation({
    mutationFn: () => apiLingkaran.keluar(d.id),
    onSuccess: (h) => {
      setKonfirmasi(false);
      void segarkanLingkaran(qc);
      onKeluar(teksSetelahKeluar(h));
    },
  });
  const galatKeluar = keluar.error ? pesanGalatLingkaran(ringkasGalat(keluar.error)) : null;
  const alasan = teksAlasanTidakBisa(d.alasanTidakBisa);

  return (
    <Kerangka judul={judulLingkaran(d.nama)}>
      {pemilikBaru && (
        <p className="grup__info" role="status">
          Kamu sekarang pemilik {judulLingkaran(d.nama)}.
        </p>
      )}
      {pemilik && <UbahNama d={d} asal={asal} beku={beku} />}

      <div className="card l-stack l-stack--sm">
        <h2>Anggota ({String(d.jumlahAnggota)} orang)</h2>
        <p className="grup__catatan">
          Nama disamarkan. Nomor HP, alamat, dan isi belanja tidak ditampilkan.
        </p>
        <DaftarSamaran pemilik={d.samaranPemilik} anggota={d.anggota} />
      </div>

      {pemilik && (
        <div className="l-stack l-stack--sm">
          {alasan && (
            <p id={idAlasan} className="grup__netral">
              {alasan}
            </p>
          )}
          <LembarBelanjaLagi
            lingkaranId={d.id}
            asal={asal}
            nonaktif={!d.bisaBelanjaLagi || !online}
            idAlasan={alasan ? idAlasan : undefined}
            onBerhasil={(h) => {
              const kode = h.grup.grup.kode;
              ingatLingkaranGrup(kode, d.id);
              qc.setQueryData<BacaGrup>(["grup", kode], { ...h.grup, jenis: "ANGGOTA" });
              void segarkanGrupSaya(qc);
              setHasil((x) => ({ h, ke: (x?.ke ?? 0) + 1 }));
            }}
          />
        </div>
      )}
      {hasil && <HasilBelanja key={hasil.ke} h={hasil.h} online={online} />}

      <div className="l-stack l-stack--sm">
        {galatKeluar && (
          <PesanGalatLingkaranKotak key={keluar.submittedAt} p={galatKeluar} asal={asal} />
        )}
        {konfirmasi ? (
          <div className="card l-stack l-stack--sm" role="group" aria-label="Konfirmasi keluar">
            <p>{teksKonfirmasiKeluar(d.peranSaya)}</p>
            <div className="l-cluster">
              <button
                type="button"
                className="btn btn--danger"
                aria-disabled={keluar.isPending || undefined}
                onClick={() => {
                  if (!keluar.isPending) keluar.mutate();
                }}
              >
                {keluar.isPending ? "Memproses…" : "Ya, keluar"}
              </button>
              <button
                type="button"
                className="btn btn--ghost"
                onClick={() => {
                  setKonfirmasi(false);
                }}
              >
                Batal
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            className="btn btn--ghost btn--block"
            disabled={!online}
            onClick={() => {
              setKonfirmasi(true);
            }}
          >
            {pemilik ? "Keluar" : "Keluar dari lingkaran"}
          </button>
        )}
      </div>
    </Kerangka>
  );
}

function HasilBelanja({ h, online }: { h: HasilBelanjaLagi; online: boolean }) {
  const g = h.grup.grup;
  const link = linkGrup(baseUrlLinkGrup(), g.kode, h.pathLink);
  return (
    <div className="card l-stack l-stack--sm">
      <h2>Grup baru siap</h2>
      <p role="status">
        {h.hasil === "SUDAH_ADA" && "Grup dari lingkaran ini sudah ada. "}
        {teksRingkasanUndangan(h.undangan)}
      </p>
      {h.undangan.diundang.length > 0 && (
        <p className="grup__catatan">Diundang: {h.undangan.diundang.join(", ")}</p>
      )}
      {link && (
        <AjakTetangga
          link={link}
          syarat={g.syarat}
          slot={g.slot}
          online={online}
          varian="sekunder"
          bukaSaatMuncul
        />
      )}
      <Link to={`/g/${encodeURIComponent(g.kode)}`} className="btn btn--ghost btn--block">
        Buka grup
      </Link>
    </div>
  );
}

function UbahNama({
  d,
  asal,
  beku,
}: {
  d: Extract<DetailLingkaran, { jenis: "PENUH" }>;
  asal: string;
  beku: boolean;
}) {
  const qc = useQueryClient();
  const online = useOnline();
  const idNama = useId();
  const [buka, setBuka] = useState(false);
  const [isi, setIsi] = useState("");
  const ubah = useMutation({
    mutationFn: (nama: string | null) => apiLingkaran.ubahNama(d.id, nama),
    onSuccess: () => {
      setBuka(false);
      void segarkanLingkaran(qc);
    },
  });
  const galat = ubah.error ? pesanGalatLingkaran(ringkasGalat(ubah.error)) : null;
  const sibuk = ubah.isPending || !online;
  if (!buka) {
    return (
      <div className="l-stack l-stack--sm">
        {ubah.isSuccess && (
          <p className="grup__info" role="status">
            Nama lingkaran disimpan.
          </p>
        )}
        <button
          type="button"
          className="btn btn--ghost"
          aria-disabled={beku || undefined}
          onClick={() => {
            if (beku) return;
            setIsi(d.nama);
            setBuka(true);
          }}
        >
          Ubah nama
        </button>
      </div>
    );
  }
  return (
    <form
      className="card l-stack l-stack--sm"
      onSubmit={(e) => {
        e.preventDefault();
        if (!sibuk) ubah.mutate(namaDariIsian(isi));
      }}
    >
      <label htmlFor={idNama} className="grup__label">
        Nama lingkaran
      </label>
      <input
        id={idNama}
        className="input"
        maxLength={MAKS_NAMA_LINGKARAN}
        value={isi}
        onChange={(e) => {
          setIsi(e.target.value);
        }}
      />
      <p className="grup__catatan">Kosongkan untuk memakai nama bawaan.</p>
      {galat && <PesanGalatLingkaranKotak key={ubah.submittedAt} p={galat} asal={asal} />}
      <div className="l-cluster">
        <button type="submit" className="btn btn--primary" aria-disabled={sibuk || undefined}>
          {ubah.isPending ? "Menyimpan…" : "Simpan nama"}
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => {
            setBuka(false);
            ubah.reset();
          }}
        >
          Batal
        </button>
      </div>
    </form>
  );
}
