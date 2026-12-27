// Pilihan cara terima barang "Beli sendiri" (T-052a): ambil di drop point zona terpilih atau antar ke rumah
// (alamat tersimpan di zona yang sama, atau tambah alamat baru). Bayar di tempat (COD) hanya untuk antar
// rumah (K-59); opsi COD tetap diputuskan server lewat pratinjau.
import type { AlamatPembeli } from "../alamat/api";
import { T_ALAMAT as T, type CaraTerima } from "../alamat/logika";
import { PilihAlamat } from "../alamat/PilihAlamat";
import type { ZonaTerpilih } from "../zona/simpanan";

export { KUNCI_QUERY_ALAMAT } from "../alamat/PilihAlamat";

export interface PropsPilihCaraTerima {
  readonly zona: ZonaTerpilih;
  readonly cara: CaraTerima;
  readonly onCara: (c: CaraTerima) => void;
  /** undefined = belum dimuat. */
  readonly daftar: readonly AlamatPembeli[] | undefined;
  readonly memuat: boolean;
  readonly galat: string | null;
  /** Alamat terpilih yang SAH (sudah disaring zona + titik). */
  readonly alamatId: string | null;
  readonly onAlamat: (id: string) => void;
  /**
   * AL-02: false = ongkir minimum zona belum diisi → antar rumah nonaktif + pesan jelas; null = belum diketahui
   * (server tetap menolak bila tidak tersedia).
   */
  readonly antarTersedia?: boolean | null;
}

export function PilihCaraTerima(p: PropsPilihCaraTerima) {
  return (
    <>
      <fieldset className="card l-stack">
        <legend>{T.caraTerima}</legend>
        <label>
          <input
            type="radio"
            name="cara-terima"
            checked={p.cara === "DROP_POINT"}
            onChange={() => {
              p.onCara("DROP_POINT");
            }}
          />{" "}
          <strong>{T.ambilDp(p.zona.dropPointNama)}</strong>
          <br />
          <span>{T.ambilDpKet}</span>
        </label>
        <label>
          <input
            type="radio"
            name="cara-terima"
            checked={p.cara === "ANTAR_RUMAH"}
            disabled={p.antarTersedia === false && p.cara !== "ANTAR_RUMAH"}
            onChange={() => {
              p.onCara("ANTAR_RUMAH");
            }}
          />{" "}
          <strong>{T.antar}</strong>
          <br />
          <span>{p.antarTersedia === false ? T.antarTidakTersedia : T.antarKet}</span>
        </label>
      </fieldset>

      {p.cara === "ANTAR_RUMAH" && p.antarTersedia !== false && (
        <PilihAlamat
          zona={p.zona}
          daftar={p.daftar}
          memuat={p.memuat}
          galat={p.galat}
          alamatId={p.alamatId}
          onAlamat={p.onAlamat}
        />
      )}
    </>
  );
}
