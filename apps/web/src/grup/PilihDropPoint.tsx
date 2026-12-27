// Pilihan tempat ambil (drop point) untuk Ikut grup, Buat grup, dan checkout (T-033c, LG-01/CK-01).
// Bawaan = drop point pusat zona (pertama di daftar). Antar ke rumah: aktif di checkout grup (CU-03, alamat
// dipilih di bawahnya lewat API alamat T-052a); di Ikut/Buat grup tetap nonaktif "Segera hadir".
import { T } from "../checkout/teks";
import { PilihanKartu, type OpsiKartu } from "../komponen/PilihanKartu/PilihanKartu";
import { NILAI_ANTAR_RUMAH, type OpsiDropPoint } from "./tujuan";

export { NILAI_ANTAR_RUMAH } from "./tujuan";

export function PilihDropPoint({
  o,
  terpilih,
  onPilih,
  nonaktif = false,
  sibuk = false,
  denganAntarRumah = false,
  antarRumahAktif = false,
  antarRumahKet,
  catatan,
  legend = T.ambilDi,
}: {
  o: OpsiDropPoint;
  terpilih: string | null;
  onPilih: (kode: string) => void;
  nonaktif?: boolean;
  sibuk?: boolean;
  denganAntarRumah?: boolean;
  /** CU-03: opsi antar ke rumah bisa dipilih (`onPilih(NILAI_ANTAR_RUMAH)`). */
  antarRumahAktif?: boolean;
  /** Keterangan pengganti opsi antar rumah (mis. AL-02 "belum tersedia di zona ini"). */
  antarRumahKet?: string;
  catatan?: string;
  legend?: string;
}) {
  const opsi: OpsiKartu[] = o.opsi.map((d) => {
    const ket = [
      d.kode === o.bawaan && o.opsi.length > 1 ? T.dropPointPusat : null,
      d.alamatPublik,
      d.jamAmbil ? T.jamAmbil(d.jamAmbil) : null,
    ].filter((x): x is string => x !== null && x !== "");
    return {
      nilai: d.kode,
      judul: d.nama,
      keterangan: ket.length > 0 ? ket.join(" · ") : undefined,
    };
  });
  if (denganAntarRumah) {
    opsi.push({
      nilai: NILAI_ANTAR_RUMAH,
      judul: T.antarRumah,
      keterangan: antarRumahKet ?? (antarRumahAktif ? T.antarRumahKet : T.antarRumahSegera),
      nonaktif: !antarRumahAktif,
    });
  }
  return (
    <PilihanKartu
      legend={legend}
      opsi={opsi}
      terpilih={terpilih}
      onPilih={(v) => {
        if (v !== NILAI_ANTAR_RUMAH || antarRumahAktif) onPilih(v);
      }}
      nonaktif={nonaktif}
      sibuk={sibuk}
      catatan={catatan}
    />
  );
}
