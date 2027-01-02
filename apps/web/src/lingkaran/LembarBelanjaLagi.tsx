// Lembar "Belanja Bareng lagi" (WF-3; spec T-074 §6.3, §9). <dialog> modal bawaan: fokus pertama ke tombol utama,
// Esc menutup, fokus kembali ke pemicu (pola T-024). Tujuan = drop point zona di HP (pola `PilihDropPoint`), jadwal
// = "terdekat" (tanpa `slotKirimId`, server memilih) atau slot dari `GET /api/grup/slot-kirim` (pratinjau).
// Mengirim: tombol `aria-disabled` + "Membuat grup…"; ketuk ganda diabaikan di klien dan idempoten di server
// (200 SUDAH_ADA, H-B08). Galat → pesan khusus + aksi (pilih jadwal lain / tutup / hitung mundur Retry-After).
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Link } from "react-router";
import { apiGrup } from "../grup/api";
import { hariRelatif, jamSlot, jamWibDariIso, tanggalWib } from "../grup/link";
import { PilihDropPoint } from "../grup/PilihDropPoint";
import { kodeTerpilih, opsiDropPoint, tujuanDropPoint } from "../grup/tujuan";
import { useOnline } from "../jaringan/online";
import { PilihanKartu } from "../komponen/PilihanKartu/PilihanKartu";
import { ambilDaftarZona } from "../zona/api";
import { useZonaTerpilih } from "../zona/simpanan";
import { apiLingkaran, type HasilBelanjaLagi } from "./api";
import { ringkasGalat } from "./kueri";
import { pesanGalatLingkaran } from "./logika";
import { PesanGalatLingkaranKotak } from "./PesanGalat";

const TERDEKAT = "__terdekat__";

export function LembarBelanjaLagi({
  lingkaranId,
  asal,
  nonaktif,
  idAlasan,
  onBerhasil,
}: {
  lingkaranId: string;
  /** Path halaman pemicu (kembali setelah pilih zona / H-08). */
  asal: string;
  /** Petunjuk server (`bisaBelanjaLagi=false`) atau offline: tombol `aria-disabled` + alasan. */
  nonaktif: boolean;
  idAlasan?: string | undefined;
  onBerhasil: (h: HasilBelanjaLagi) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const tombolUtama = useRef<HTMLButtonElement>(null);
  const idJudul = useId();
  const idStatus = useId();
  const online = useOnline();
  const zona = useZonaTerpilih();
  const [terbuka, setTerbuka] = useState(false);
  const [dibukaMs, setDibukaMs] = useState(0);
  const [pilihSlot, setPilihSlot] = useState<string>(TERDEKAT);
  const [pilihDp, setPilihDp] = useState<string | null>(null);
  // Penjaga ketuk ganda sinkron (sebelum React merender ulang `isPending`).
  const sedangKirim = useRef(false);

  const zonaQ = useQuery({
    queryKey: ["zona"],
    queryFn: ambilDaftarZona,
    enabled: terbuka && zona !== null,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const slotQ = useQuery({
    queryKey: ["grup", "slot", zona?.zonaKode ?? ""],
    queryFn: () => apiGrup.slotKirim(zona?.zonaKode ?? ""),
    enabled: terbuka && zona !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const opsiDp = opsiDropPoint(zonaQ.data?.zona, zona);
  const kodeDp = kodeTerpilih(opsiDp, pilihDp);
  const slotSah =
    pilihSlot === TERDEKAT || (slotQ.data ?? []).some((s) => s.id === pilihSlot)
      ? pilihSlot
      : TERDEKAT;

  const kirim = useMutation({
    mutationFn: (v: { kodeDp: string; slot: string }) => {
      const t = tujuanDropPoint(v.kodeDp);
      if (!t) throw new Error("tujuan kosong");
      return apiLingkaran.belanjaLagi(lingkaranId, t, v.slot === TERDEKAT ? null : v.slot);
    },
    onSuccess: (h) => {
      dialog.current?.close();
      onBerhasil(h);
    },
    onError: (e) => {
      const p = pesanGalatLingkaran(ringkasGalat(e));
      if (p.aksi === "PILIH_JADWAL") void slotQ.refetch();
    },
    onSettled: () => {
      sedangKirim.current = false;
    },
  });
  const galat = kirim.error ? pesanGalatLingkaran(ringkasGalat(kirim.error)) : null;

  const buka = () => {
    if (nonaktif) return;
    kirim.reset();
    setTerbuka(true);
    setDibukaMs(Date.now());
    dialog.current?.showModal();
    tombolUtama.current?.focus();
  };

  const mati = kirim.isPending || !online || zona === null || kodeDp === null;
  const sekarang = slotQ.dataUpdatedAt || dibukaMs;

  return (
    <>
      <button
        type="button"
        className="btn btn--primary btn--block"
        aria-disabled={nonaktif || undefined}
        aria-describedby={nonaktif ? idAlasan : undefined}
        onClick={buka}
      >
        Belanja Bareng lagi
      </button>
      <dialog
        ref={dialog}
        className="lembar"
        aria-labelledby={idJudul}
        onClose={() => {
          setTerbuka(false);
        }}
        onClick={(e) => {
          const d = dialog.current;
          if (!d || e.target !== d || kirim.isPending) return;
          const r = d.getBoundingClientRect();
          const diLuar =
            e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
          if (diLuar) d.close();
        }}
        onCancel={(e) => {
          // Esc saat mengirim: tahan sampai jawaban server datang (hasil tidak hilang).
          if (kirim.isPending) e.preventDefault();
        }}
      >
        <div className="l-stack">
          <h2 id={idJudul}>Belanja Bareng lagi</h2>
          <p className="grup__catatan">
            Grup baru dibuat atas namamu, lalu anggota lingkaran di zonamu diundang lewat kotak
            Undangan.
          </p>
          {zona === null ? (
            <div className="l-stack l-stack--sm">
              <p>Pilih zonamu dulu supaya kami tahu jadwal kirim dan tempat ambil.</p>
              <Link
                to={`/zona?kembali=${encodeURIComponent(asal)}`}
                className="btn btn--secondary btn--block"
              >
                Pilih zona
              </Link>
            </div>
          ) : (
            <>
              {opsiDp.opsi.length > 0 ? (
                <PilihDropPoint
                  o={opsiDp}
                  terpilih={kodeDp}
                  onPilih={setPilihDp}
                  sibuk={kirim.isPending}
                  catatan="Tiap orang bisa pilih sendiri di checkout."
                />
              ) : (
                zonaQ.isPending && <div className="skeleton grup__skeleton-dp" />
              )}
              <PilihanKartu
                legend="Jadwal kirim"
                opsi={[
                  {
                    nilai: TERDEKAT,
                    judul: "Jadwal terdekat yang tersedia",
                    keterangan: "Kami pilihkan jadwal terdekat yang masih bisa dipakai.",
                  },
                  ...(slotQ.data ?? []).map((s) => {
                    const cut = Date.parse(s.cutOffPada);
                    return {
                      nilai: s.id,
                      judul: `${hariRelatif(s.tanggal, sekarang)} ${jamSlot(s.mulai)}–${jamSlot(s.selesai)} WIB`,
                      keterangan: Number.isNaN(cut)
                        ? undefined
                        : `Grup tutup ${hariRelatif(tanggalWib(cut), sekarang)} ${jamWibDariIso(s.cutOffPada)} WIB`,
                    };
                  }),
                ]}
                terpilih={slotSah}
                onPilih={setPilihSlot}
                sibuk={kirim.isPending}
              />
            </>
          )}
          {galat && (
            <PesanGalatLingkaranKotak
              key={kirim.submittedAt}
              p={galat}
              asal={asal}
              onCobaLagi={() => {
                kirim.reset();
              }}
            />
          )}
          <p id={idStatus} className="sr-only" role="status">
            {kirim.isPending ? "Membuat grup…" : ""}
          </p>
          <button
            ref={tombolUtama}
            type="button"
            className="btn btn--primary btn--block"
            aria-disabled={mati || undefined}
            aria-busy={kirim.isPending || undefined}
            onClick={() => {
              if (mati || sedangKirim.current) return;
              sedangKirim.current = true;
              kirim.mutate({ kodeDp, slot: slotSah });
            }}
          >
            {kirim.isPending ? "Membuat grup…" : "Buat grup & undang anggota"}
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--block"
            aria-disabled={kirim.isPending || undefined}
            onClick={() => {
              if (!kirim.isPending) dialog.current?.close();
            }}
          >
            Tutup
          </button>
        </div>
      </dialog>
    </>
  );
}
