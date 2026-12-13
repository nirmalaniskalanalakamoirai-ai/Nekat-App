// Pilihan tempat ambil (drop point) untuk Ikut grup, Buat grup, dan checkout (T-033c, LG-01/CK-01).
// Bawaan = drop point pusat zona (pertama di daftar). Antar ke rumah tampil nonaktif sampai API alamat ada.
import { T } from "../checkout/teks";
import { PilihanKartu, type OpsiKartu } from "../komponen/PilihanKartu/PilihanKartu";
import type { OpsiDropPoint } from "./tujuan";

export const NILAI_ANTAR_RUMAH = "__antar_rumah__";

export function PilihDropPoint({
  o,
  terpilih,
  onPilih,
  nonaktif = false,
  sibuk = false,
  denganAntarRumah = false,
  catatan,
  legend = T.ambilDi,
}: {
  o: OpsiDropPoint;
  terpilih: string | null;
  onPilih: (kode: string) => void;
  nonaktif?: boolean;
  sibuk?: boolean;
  denganAntarRumah?: boolean;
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
      keterangan: T.antarRumahSegera,
      nonaktif: true,
    });
  }
  return (
    <PilihanKartu
      legend={legend}
      opsi={opsi}
      terpilih={terpilih}
      onPilih={(v) => {
        if (v !== NILAI_ANTAR_RUMAH) onPilih(v);
      }}
      nonaktif={nonaktif}
      sibuk={sibuk}
      catatan={catatan}
    />
  );
}
