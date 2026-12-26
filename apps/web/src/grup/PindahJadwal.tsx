// O-09 (DIPUTUSKAN 2026-12-24 sementara; T-068): host memindah jadwal kirim grup sebelum tagihan terbit.
// Pilihan slot = slot zona grup yang masih boleh dipakai membuat grup (GET /api/grup/slot-kirim), selain slot
// sekarang. Server memeriksa ulang di dalam kunci: host, zona, batas grup baru, U-03 semua anggota, kapasitas
// slot (CD-06). Setelah pindah, Siap semua anggota dicabut dan anggota lain diberi tahu lewat WA.
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { apiGrup, GalatGrup, type GrupAnggota } from "./api";
import { hariRelatif, jamSlot } from "./link";
import { pilihanPindahJadwal } from "./tampilan";

export function PindahJadwal({
  grup,
  online,
  onBerhasil,
}: {
  grup: GrupAnggota["grup"];
  online: boolean;
  onBerhasil: (k: Omit<GrupAnggota, "jenis">) => void;
}) {
  const [buka, setBuka] = useState(false);
  const [pilih, setPilih] = useState<string>("");
  const [dibukaMs] = useState(() => Date.now());
  const zonaKode = grup.zonaKode ?? "";
  const slotQ = useQuery({
    queryKey: ["grup", "slot", zonaKode],
    queryFn: () => apiGrup.slotKirim(zonaKode),
    enabled: buka && zonaKode !== "",
    retry: false,
    refetchOnWindowFocus: false,
  });
  const pilihan = pilihanPindahJadwal(slotQ.data ?? [], grup.slot.id);
  const m = useMutation({
    mutationFn: (slotId: string) => apiGrup.pindahSlot(grup.kode, slotId),
    onSuccess: (k) => {
      setBuka(false);
      setPilih("");
      onBerhasil(k);
    },
  });
  if (zonaKode === "") return null;
  const galat =
    m.error instanceof GalatGrup
      ? m.error.message || "Jadwal gagal dipindah. Coba lagi."
      : m.error
        ? "Jadwal gagal dipindah. Coba lagi."
        : null;

  if (!buka) {
    return (
      <button
        type="button"
        className="btn btn--ghost btn--block"
        onClick={() => {
          setBuka(true);
        }}
        disabled={!online}
      >
        Pindah jadwal kirim
      </button>
    );
  }
  return (
    <div className="card l-stack l-stack--sm" role="group" aria-label="Pindah jadwal kirim">
      <p>
        Pindahkan grup ke jadwal kirim lain sebelum tagihan terbit. Semua anggota perlu menekan Siap
        lagi dan diberi tahu lewat WhatsApp.
      </p>
      {slotQ.isPending ? (
        <p className="text-muted">Memuat jadwal…</p>
      ) : pilihan.length === 0 ? (
        <p className="text-muted">Belum ada jadwal lain yang bisa dipilih.</p>
      ) : (
        <label className="l-stack l-stack--xs">
          <span>Jadwal baru</span>
          <select
            className="input"
            value={pilih}
            onChange={(e) => {
              setPilih(e.target.value);
            }}
          >
            <option value="">Pilih jadwal</option>
            {pilihan.map((s) => (
              <option key={s.id} value={s.id}>
                {`${hariRelatif(s.tanggal, dibukaMs)} ${jamSlot(s.mulai)}–${jamSlot(s.selesai)} WIB`}
              </option>
            ))}
          </select>
        </label>
      )}
      {galat && (
        <p role="alert" className="text-danger">
          {galat}
        </p>
      )}
      <div className="l-cluster">
        <button
          type="button"
          className="btn btn--primary"
          disabled={!online || pilih === "" || m.isPending}
          onClick={() => {
            m.mutate(pilih);
          }}
        >
          {m.isPending ? "Memproses…" : "Pindahkan"}
        </button>
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => {
            setBuka(false);
            m.reset();
          }}
        >
          Batal
        </button>
      </div>
    </div>
  );
}
