// Ajakan "Gabung Lingkaran {nama}?" (H-05 & H-11; spec T-074 §5.2, §9). Bawaan TIDAK tergabung: tidak ada pilihan
// terpilih; "Ya" dan "Tidak" sama menonjol. Teks persetujuan wajib (R-03) selalu tampil di atas tombol.
// 403 BELUM_SETUJU_SK / 409 PERLU_SETUJU_KEBIJAKAN_BARU → H-08 lalu kembali ke halaman ini (LB-E-07).
// 409 penuh / batas → pesan netral, ajakan disembunyikan.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { useOnline } from "../jaringan/online";
import { linkPersetujuan } from "../legal/tujuan";
import { apiLingkaran, type SumberPersetujuan, type TawaranLingkaran } from "./api";
import { KUNCI_TAWARAN, ringkasGalat, segarkanLingkaran, useFiturLingkaran } from "./kueri";
import { judulLingkaran, pesanGalatLingkaran, teksPersetujuan } from "./logika";
import { PesanGalatLingkaranKotak } from "./PesanGalat";
import "./lingkaran.css";

export function AjakanGabungLingkaran({
  sumber,
  aktif = true,
}: {
  sumber: SumberPersetujuan;
  /** false = halaman pemanggil memutuskan ajakan tidak relevan (tanpa permintaan API). */
  aktif?: boolean;
}) {
  const fitur = useFiturLingkaran(aktif);
  const q = useQuery({
    queryKey: KUNCI_TAWARAN,
    queryFn: apiLingkaran.tawaran,
    enabled: aktif && fitur === "AKTIF",
    staleTime: 30_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const [selesai, setSelesai] = useState<Record<string, string>>({});
  if (fitur !== "AKTIF" || !q.data) return null;
  const terlihat = q.data.filter((t) => !(t.lingkaranId in selesai));
  const pesanSelesai = Object.entries(selesai);
  if (terlihat.length === 0 && pesanSelesai.length === 0) return null;
  return (
    <div className="l-stack l-stack--sm">
      {pesanSelesai.map(([id, pesan]) => (
        <p key={id} className="grup__netral" role="status">
          {pesan}
        </p>
      ))}
      {terlihat.map((t) => (
        <KartuAjakan
          key={t.lingkaranId}
          t={t}
          sumber={sumber}
          onSelesai={(pesan) => {
            setSelesai((s) => ({ ...s, [t.lingkaranId]: pesan }));
          }}
        />
      ))}
    </div>
  );
}

function KartuAjakan({
  t,
  sumber,
  onSelesai,
}: {
  t: TawaranLingkaran;
  sumber: SumberPersetujuan;
  onSelesai: (pesan: string) => void;
}) {
  const qc = useQueryClient();
  const online = useOnline();
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const asal = `${pathname}${search}`;
  const idJudul = useId();
  const idTeks = useId();
  const judul = judulLingkaran(t.nama);

  const jawab = useMutation({
    mutationFn: (setuju: boolean) => apiLingkaran.persetujuan(t.lingkaranId, setuju, sumber),
    onSuccess: (h) => {
      onSelesai(
        h.statusSaya === "SETUJU"
          ? `Kamu bergabung dengan ${judul}.`
          : `Oke, kamu tidak bergabung dengan ${judul}. Bisa berubah pikiran dari Pengaturan → Lingkaran.`,
      );
      void segarkanLingkaran(qc);
    },
    onError: (e) => {
      const p = pesanGalatLingkaran(ringkasGalat(e));
      if (p.aksi === "SETUJU_SK") void navigate(linkPersetujuan(asal));
      else if (p.aksi === "SEMBUNYIKAN") onSelesai(p.pesan);
    },
  });
  const galat = jawab.error ? pesanGalatLingkaran(ringkasGalat(jawab.error)) : null;
  const sibuk = jawab.isPending;

  return (
    <section
      className="card l-stack l-stack--sm lingkaran__ajakan"
      aria-labelledby={idJudul}
      aria-describedby={idTeks}
    >
      <h2 id={idJudul}>Gabung {judul}?</h2>
      <p className="grup__catatan">
        Pemilik: {t.samaranPemilik} · {String(t.jumlahAnggota)} anggota
      </p>
      <p id={idTeks} className="lingkaran__persetujuan">
        {teksPersetujuan(t.samaranPemilik)}
      </p>
      {galat && galat.aksi !== "SETUJU_SK" && galat.aksi !== "SEMBUNYIKAN" && (
        <PesanGalatLingkaranKotak
          key={jawab.submittedAt}
          p={galat}
          asal={asal}
          onCobaLagi={() => {
            jawab.reset();
          }}
        />
      )}
      <div className="lingkaran__yatidak" role="group" aria-label={`Jawaban untuk ${judul}`}>
        <button
          type="button"
          className="btn btn--secondary"
          aria-disabled={sibuk || !online || undefined}
          onClick={() => {
            if (!sibuk && online) jawab.mutate(true);
          }}
        >
          Ya
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          aria-disabled={sibuk || !online || undefined}
          onClick={() => {
            if (!sibuk && online) jawab.mutate(false);
          }}
        >
          Tidak
        </button>
      </div>
      {sibuk && (
        <p className="grup__catatan" role="status">
          Menyimpan jawaban…
        </p>
      )}
    </section>
  );
}
