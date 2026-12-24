// Pilihan cara terima barang "Beli sendiri" (T-052a): ambil di drop point zona terpilih atau antar ke rumah
// (alamat tersimpan di zona yang sama, atau tambah alamat baru). Bayar di tempat (COD) hanya untuk antar
// rumah (K-59); opsi COD tetap diputuskan server lewat pratinjau.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { FormAlamat } from "../alamat/FormAlamat";
import { apiAlamat, type AlamatPembeli } from "../alamat/api";
import { bagiAlamat, ringkasAlamat, T_ALAMAT as T, type CaraTerima } from "../alamat/logika";
import { GalatGrup } from "../grup/api";
import type { ZonaTerpilih } from "../zona/simpanan";

export const KUNCI_QUERY_ALAMAT = ["alamat"] as const;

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
}

export function PilihCaraTerima(p: PropsPilihCaraTerima) {
  const qc = useQueryClient();
  const idAlamat = useId();
  const [tambahBuka, setTambahBuka] = useState(false);
  const [yakinHapus, setYakinHapus] = useState<string | null>(null);
  const [galatHapus, setGalatHapus] = useState<string | null>(null);
  const bagi = p.daftar ? bagiAlamat(p.daftar, p.zona.zonaKode) : null;
  const tampilForm = tambahBuka || bagi?.bisa.length === 0;

  const hapus = useMutation({
    mutationFn: apiAlamat.hapus,
    onSuccess: () => {
      setYakinHapus(null);
      void qc.invalidateQueries({ queryKey: KUNCI_QUERY_ALAMAT });
    },
    onError: (e) => {
      setGalatHapus(e instanceof GalatGrup ? e.message : "Terjadi gangguan. Coba lagi.");
      void qc.invalidateQueries({ queryKey: KUNCI_QUERY_ALAMAT });
    },
  });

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
            onChange={() => {
              p.onCara("ANTAR_RUMAH");
            }}
          />{" "}
          <strong>{T.antar}</strong>
          <br />
          <span>{T.antarKet}</span>
        </label>
      </fieldset>

      {p.cara === "ANTAR_RUMAH" && (
        <section className="card l-stack" aria-labelledby={idAlamat} aria-busy={p.memuat}>
          <h2 id={idAlamat}>{T.pilihAlamat}</h2>
          {p.memuat && <p role="status">{T.memuatAlamat}</p>}
          {p.galat && (
            <p className="checkout__galat" role="alert">
              {p.galat}
            </p>
          )}
          {bagi?.bisa.length === 0 && <p>{T.belumAdaAlamat}</p>}
          {bagi && bagi.bisa.length > 0 && (
            <ul className="l-stack l-stack--sm alamat__daftar" aria-label={T.pilihAlamat}>
              {bagi.bisa.map((a) => {
                const r = ringkasAlamat(a);
                return (
                  <li key={a.id} className="l-stack l-stack--sm">
                    <label>
                      <input
                        type="radio"
                        name="alamat"
                        checked={p.alamatId === a.id}
                        onChange={() => {
                          p.onAlamat(a.id);
                        }}
                      />{" "}
                      <strong>{r.judul}</strong>
                      {r.detail && (
                        <>
                          <br />
                          <span>{r.detail}</span>
                        </>
                      )}
                    </label>
                    {yakinHapus === a.id ? (
                      <div className="alamat__aksi" role="group" aria-label={T.hapusYakin}>
                        <span>{T.hapusYakin}</span>
                        <button
                          type="button"
                          className="btn btn--secondary"
                          disabled={hapus.isPending}
                          aria-busy={hapus.isPending || undefined}
                          onClick={() => {
                            setGalatHapus(null);
                            hapus.mutate(a.id);
                          }}
                        >
                          {T.hapusYa}
                        </button>
                        <button
                          type="button"
                          className="btn btn--ghost"
                          onClick={() => {
                            setYakinHapus(null);
                          }}
                        >
                          {T.hapusBatal}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn btn--ghost alamat__hapus"
                        aria-label={`${T.hapus} ${r.judul}`}
                        onClick={() => {
                          setYakinHapus(a.id);
                        }}
                      >
                        {T.hapus}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {galatHapus && (
            <p className="checkout__galat" role="alert">
              {galatHapus}
            </p>
          )}
          {bagi && bagi.tanpaTitik.length > 0 && (
            <p className="checkout__catatan">
              {bagi.tanpaTitik.map((a) => ringkasAlamat(a).judul).join(", ")}: {T.tanpaTitik}
            </p>
          )}
          {bagi && bagi.zonaLain > 0 && (
            <p className="checkout__catatan">
              {T.alamatZonaLain(bagi.zonaLain, p.zona.namaKelurahan)}
            </p>
          )}
          {bagi &&
            (tampilForm ? (
              <FormAlamat
                zonaKode={p.zona.zonaKode}
                onTersimpan={(a) => {
                  setTambahBuka(false);
                  // Langsung tampil & terpilih; daftar server dimuat ulang di belakang.
                  qc.setQueryData<{ alamat: AlamatPembeli[] }>(KUNCI_QUERY_ALAMAT, (lama) => ({
                    alamat: [...(lama?.alamat ?? []).filter((x) => x.id !== a.id), a],
                  }));
                  p.onAlamat(a.id);
                  void qc.invalidateQueries({ queryKey: KUNCI_QUERY_ALAMAT });
                }}
                {...(bagi.bisa.length > 0
                  ? {
                      onBatal: () => {
                        setTambahBuka(false);
                      },
                    }
                  : {})}
              />
            ) : (
              <button
                type="button"
                className="btn btn--secondary btn--block"
                onClick={() => {
                  setTambahBuka(true);
                }}
              >
                {T.tambah}
              </button>
            ))}
        </section>
      )}
    </>
  );
}
