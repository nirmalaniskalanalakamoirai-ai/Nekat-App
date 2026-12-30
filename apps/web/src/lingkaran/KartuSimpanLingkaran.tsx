// H-05 kartu "Simpan sebagai Lingkaran" (WF-1; spec T-074 §5.1, §9). Hanya host grup berhasil
// (HARGA_TERKUNCI/DIPROSES/SELESAI) dan flag aktif; selain itu tidak dirender. Simpan idempoten di server
// (200 = sudah tersimpan). API grup belum memuat tautan lingkaran → keadaan "sudah tersimpan" diingat HP ini.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link } from "react-router";
import { GalatGrup } from "../grup/api";
import { useOnline } from "../jaringan/online";
import { apiLingkaran, type RingkasanLingkaran } from "./api";
import {
  ingatLingkaranGrup,
  lingkaranUntukGrup,
  ringkasGalat,
  segarkanLingkaran,
  useFiturLingkaran,
} from "./kueri";
import {
  judulLingkaran,
  MAKS_NAMA_LINGKARAN,
  namaDariIsian,
  pesanGalatLingkaran,
  STATUS_GRUP_BERHASIL,
} from "./logika";
import { PesanGalatLingkaranKotak } from "./PesanGalat";
import "./lingkaran.css";

export function KartuSimpanLingkaran({
  kode,
  statusGrup,
  host,
  samaranSaya,
}: {
  kode: string;
  statusGrup: string;
  host: boolean;
  /** Samaran host (placeholder nama bawaan "Lingkaran {samaran}"). */
  samaranSaya: string | null;
}) {
  const layak = host && STATUS_GRUP_BERHASIL.has(statusGrup);
  const fitur = useFiturLingkaran(layak);
  if (!layak || fitur !== "AKTIF") return null;
  return <IsiKartu kode={kode} samaranSaya={samaranSaya} />;
}

function IsiKartu({ kode, samaranSaya }: { kode: string; samaranSaya: string | null }) {
  const qc = useQueryClient();
  const online = useOnline();
  const idJudul = useId();
  const idNama = useId();
  const [idTersimpan] = useState(() => lingkaranUntukGrup(kode));
  const [nama, setNama] = useState("");
  const [tersimpan, setTersimpan] = useState<RingkasanLingkaran | null>(null);
  const [netral, setNetral] = useState<string | null>(null);

  const detailQ = useQuery({
    queryKey: ["lingkaran", "grup", kode, idTersimpan ?? ""],
    queryFn: async () => {
      try {
        return await apiLingkaran.detail(idTersimpan ?? "");
      } catch (e) {
        // Lingkaran yang diingat sudah tidak ada / bukan milik akun ini → lupakan; tombol simpan tampil lagi.
        if (e instanceof GalatGrup && e.status === 404) {
          ingatLingkaranGrup(kode, null);
          return null;
        }
        throw e;
      }
    },
    enabled: idTersimpan !== null && tersimpan === null,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const simpan = useMutation({
    mutationFn: () => apiLingkaran.simpan(kode, namaDariIsian(nama)),
    onSuccess: (l) => {
      ingatLingkaranGrup(kode, l.id);
      setTersimpan(l);
      void segarkanLingkaran(qc);
    },
    onError: (e) => {
      const p = pesanGalatLingkaran(ringkasGalat(e));
      if (p.aksi === "SEMBUNYIKAN") setNetral(p.pesan);
    },
  });

  const info =
    tersimpan ??
    (detailQ.data
      ? {
          id: detailQ.data.id,
          nama: detailQ.data.nama,
          jumlahAnggota: detailQ.data.jumlahAnggota,
        }
      : null);

  if (info) {
    return (
      <section className="card l-stack l-stack--sm" aria-labelledby={idJudul}>
        <h2 id={idJudul}>Lingkaran Belanja</h2>
        <p role="status">
          Tersimpan di {judulLingkaran(info.nama)} · {String(info.jumlahAnggota)} anggota
        </p>
        <Link
          to={`/lingkaran/${encodeURIComponent(info.id)}`}
          className="btn btn--secondary btn--block"
        >
          Buka lingkaran
        </Link>
      </section>
    );
  }
  if (idTersimpan !== null && detailQ.isPending && tersimpan === null) return null;
  if (netral) {
    return (
      <section className="card l-stack l-stack--sm" aria-labelledby={idJudul}>
        <h2 id={idJudul}>Lingkaran Belanja</h2>
        <p className="grup__netral" role="status">
          {netral}
        </p>
        <Link to="/lingkaran" className="btn btn--ghost btn--block">
          Lihat lingkaranku
        </Link>
      </section>
    );
  }

  const galat = simpan.error && !netral ? pesanGalatLingkaran(ringkasGalat(simpan.error)) : null;
  const sibuk = simpan.isPending || !online;
  return (
    <section className="card l-stack l-stack--sm" aria-labelledby={idJudul}>
      <h2 id={idJudul}>Simpan sebagai Lingkaran</h2>
      <p className="grup__catatan">
        Simpan grup ini supaya kamu bisa mengajak anggotanya Belanja Bareng lagi. Anggota memilih
        sendiri mau bergabung atau tidak.
      </p>
      <label htmlFor={idNama} className="grup__label">
        Nama lingkaran (opsional)
      </label>
      <input
        id={idNama}
        className="input"
        maxLength={MAKS_NAMA_LINGKARAN}
        placeholder={samaranSaya ? `Lingkaran ${samaranSaya}` : "Lingkaran Belanja"}
        value={nama}
        onChange={(e) => {
          setNama(e.target.value);
        }}
        disabled={simpan.isPending}
      />
      {galat && (
        <PesanGalatLingkaranKotak
          key={simpan.submittedAt}
          p={galat}
          asal={`/g/${kode}`}
          onCobaLagi={() => {
            simpan.reset();
          }}
        />
      )}
      <button
        type="button"
        className="btn btn--primary btn--block"
        aria-disabled={sibuk || undefined}
        aria-busy={simpan.isPending || undefined}
        onClick={() => {
          if (!sibuk) simpan.mutate();
        }}
      >
        {simpan.isPending ? "Menyimpan…" : "Simpan sebagai Lingkaran"}
      </button>
    </section>
  );
}
