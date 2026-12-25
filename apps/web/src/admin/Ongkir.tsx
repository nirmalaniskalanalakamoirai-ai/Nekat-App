// Ongkir & armada (T-031, keputusan §4): kapasitas + aktif per armada, tarif cadangan panel admin
// (tarif dasar, tarif/kg, tarif/km). Semua field KOSONG bawaan; isian kosong dikirim sebagai null
// (= belum diatur), tidak pernah diganti angka. Alasan wajib, tercatat di log perubahan.
// Armada aktif wajib punya kapasitas & tarif lengkap (server menolak bila tidak).
// Galat isian ditampilkan per form; menonaktifkan armada aktif terakhir minta konfirmasi.
// T-057: setiap simpan wajib kode authenticator baru (TOTP ulang, tindakan yang memengaruhi uang).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiAdmin, GalatAdmin, nilaiForm, type ArmadaOngkir } from "./api";
import { InputKodeTotp } from "./KodeTotp";
import { bacaAngkaAtauKosong, menonaktifkanTerakhir, pratinjauKg, tampilAngka } from "./ongkir";
import { GalatKodeTotp, kodeTotpDariForm, kosongkanKodeTotp } from "./totp";

const KUNCI = ["admin", "ongkir"] as const;

const fmtWaktu = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});

const pesanGalat = (e: unknown, cadangan: string) =>
  e instanceof GalatAdmin ? e.message : cadangan;

export function HalamanOngkir() {
  const data = useQuery({ queryKey: KUNCI, queryFn: apiAdmin.ongkir });
  return (
    <section className="l-stack" aria-labelledby="judul-ongkir">
      <h1 id="judul-ongkir">Ongkir & Armada</h1>
      <p className="adm-catatan">
        Ongkir antar rumah = tarif dasar + (berat kg × tarif/kg) + (jarak km × tarif/km); sistem
        memilih armada terkecil yang cukup. Tarif di sini adalah tarif dari panel admin (cadangan
        sebelum aplikasi tarif eksternal tersambung). Kolom kosong = belum diatur. Selama tarif
        armada aktif belum lengkap, antar rumah tidak tersedia; ambil di drop point tetap Rp0.
      </p>
      {data.isPending && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {data.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(data.error, "Gagal memuat data ongkir.")}
        </p>
      )}
      {data.data && !data.data.armada.some((a) => a.siapDipakai) && (
        <p className="adm-peringatan" role="status">
          Belum ada armada aktif dengan kapasitas & tarif lengkap: antar ke rumah belum tersedia.
        </p>
      )}
      {data.data?.armada.map((a) => (
        <KartuArmada key={a.kode} a={a} batas={data.data.batas} daftar={data.data.armada} />
      ))}
    </section>
  );
}

interface Batas {
  kapasitasGramMaks: number;
  tarifRpMaks: number;
}

function KartuArmada({
  a,
  batas,
  daftar,
}: {
  a: ArmadaOngkir;
  batas: Batas;
  daftar: readonly ArmadaOngkir[];
}) {
  const t = a.tarif;
  const idJudul = `armada-${a.kode}`;
  return (
    <article className="adm-kartu l-stack" aria-labelledby={idJudul}>
      <header className="l-cluster">
        <h2 id={idJudul}>{a.nama}</h2>
        <span className={a.aktif ? "chip chip--success" : "chip"}>
          {a.aktif ? "Aktif" : "Nonaktif"}
        </span>
        {!a.siapDipakai && a.aktif && <span className="chip chip--danger">Belum lengkap</span>}
      </header>
      <dl className="adm-ringkas">
        <dt>Kapasitas</dt>
        <dd>
          {tampilAngka(a.kapasitasGram, "gram")}
          {a.kapasitasGram !== null && ` (${pratinjauKg(String(a.kapasitasGram))})`}
        </dd>
        <dt>Tarif dasar</dt>
        <dd>{tampilAngka(t?.tarifDasarRp ?? null, "rupiah")}</dd>
        <dt>Tarif per kg</dt>
        <dd>{tampilAngka(t?.tarifPerKgRp ?? null, "rupiah")}</dd>
        <dt>Tarif per km</dt>
        <dd>{tampilAngka(t?.tarifPerKmRp ?? null, "rupiah")}</dd>
        <dt>Tarif berlaku sejak</dt>
        <dd>{t ? fmtWaktu.format(new Date(t.berlakuMulai)) : "—"}</dd>
      </dl>
      {/* key: form dimuat ulang dari data terbaru setelah simpan (isian & galat lokal direset). */}
      <FormArmada key={`armada-${a.versi}`} a={a} batas={batas} daftar={daftar} />
      <FormTarif key={`tarif-${t?.id ?? "kosong"}`} a={a} batas={batas} />
    </article>
  );
}

function FormArmada({
  a,
  batas,
  daftar,
}: {
  a: ArmadaOngkir;
  batas: Batas;
  daftar: readonly ArmadaOngkir[];
}) {
  const qc = useQueryClient();
  const [kapasitas, setKapasitas] = useState(
    a.kapasitasGram === null ? "" : String(a.kapasitasGram),
  );
  const [galat, setGalat] = useState<string | null>(null);
  const ubah = useMutation({
    mutationFn: (d: Parameters<typeof apiAdmin.ubahArmada>[1]) => apiAdmin.ubahArmada(a.kode, d),
    onSuccess: () => qc.invalidateQueries({ queryKey: KUNCI }),
  });
  const idGalat = `galat-armada-${a.kode}`;
  return (
    <form
      className="l-cluster"
      aria-label={`Kapasitas & status ${a.nama}`}
      aria-describedby={galat ? idGalat : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = new FormData(form);
        const kap = bacaAngkaAtauKosong(kapasitas, batas.kapasitasGramMaks, 1);
        if (!kap.ok) {
          setGalat(`Kapasitas: ${kap.pesan}`);
          return;
        }
        let kodeTotp: string;
        try {
          kodeTotp = kodeTotpDariForm(f);
        } catch (err) {
          setGalat(err instanceof GalatKodeTotp ? err.message : "Isian tidak valid.");
          return;
        }
        const aktif = f.get("aktif") === "on";
        if (
          menonaktifkanTerakhir(daftar, a.kode, aktif) &&
          !window.confirm(
            `${a.nama} adalah armada aktif terakhir. Bila dinonaktifkan, antar ke rumah tidak tersedia untuk semua pembeli (hanya ambil di drop point). Lanjutkan?`,
          )
        ) {
          return;
        }
        setGalat(null);
        ubah.mutate(
          {
            kapasitasGram: kap.nilai,
            aktif,
            // Kunci optimistik versi baris (409 bila sudah diubah admin lain, termasuk A→B→A).
            versiSebelum: a.versi,
            alasan: nilaiForm(f, "alasan"),
            kodeTotp,
          },
          {
            onSuccess: () => {
              kosongkanKodeTotp(form);
            },
          },
        );
      }}
    >
      <label className="adm-field">
        <span>Kapasitas (gram)</span>
        <input
          className="input adm-angka"
          name="kapasitas"
          inputMode="numeric"
          value={kapasitas}
          onChange={(e) => {
            setKapasitas(e.target.value);
          }}
          placeholder="Kosong"
          aria-describedby={`kg-${a.kode}`}
        />
        <span id={`kg-${a.kode}`} className="adm-catatan" aria-live="polite">
          {pratinjauKg(kapasitas)}
        </span>
      </label>
      <label className="adm-centang">
        <input type="checkbox" name="aktif" defaultChecked={a.aktif} />
        <span>Aktif</span>
      </label>
      <input
        className="input"
        name="alasan"
        required
        minLength={3}
        maxLength={500}
        placeholder="Alasan perubahan"
        aria-label={`Alasan ubah armada ${a.nama}`}
      />
      <InputKodeTotp />
      <button className="btn btn--secondary" disabled={ubah.isPending}>
        Simpan armada
      </button>
      <span role="status" aria-live="polite" className="adm-catatan">
        {ubah.isSuccess ? "Tersimpan." : ""}
      </span>
      {(galat ?? ubah.error) && (
        <span id={idGalat} className="adm-galat" role="alert">
          {galat ?? pesanGalat(ubah.error, "Gagal menyimpan.")}
        </span>
      )}
    </form>
  );
}

function FormTarif({ a, batas }: { a: ArmadaOngkir; batas: Batas }) {
  const qc = useQueryClient();
  const [galat, setGalat] = useState<string | null>(null);
  const tarif = useMutation({
    mutationFn: (d: Parameters<typeof apiAdmin.simpanTarif>[1]) => apiAdmin.simpanTarif(a.kode, d),
    onSuccess: () => qc.invalidateQueries({ queryKey: KUNCI }),
  });
  const t = a.tarif;
  const idGalat = `galat-tarif-${a.kode}`;
  return (
    <form
      className="l-cluster"
      aria-label={`Tarif ${a.nama}`}
      aria-describedby={galat ? idGalat : undefined}
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = new FormData(form);
        const label = { dasar: "Tarif dasar", perKg: "Tarif per kg", perKm: "Tarif per km" };
        const nilai: (number | null)[] = [];
        for (const n of ["dasar", "perKg", "perKm"] as const) {
          const h = bacaAngkaAtauKosong(nilaiForm(f, n), batas.tarifRpMaks);
          if (!h.ok) {
            setGalat(`${label[n]}: ${h.pesan}`);
            return;
          }
          nilai.push(h.nilai);
        }
        let kodeTotp: string;
        try {
          kodeTotp = kodeTotpDariForm(f);
        } catch (err) {
          setGalat(err instanceof GalatKodeTotp ? err.message : "Isian tidak valid.");
          return;
        }
        setGalat(null);
        tarif.mutate(
          {
            tarifDasarRp: nilai[0] ?? null,
            tarifPerKgRp: nilai[1] ?? null,
            tarifPerKmRp: nilai[2] ?? null,
            tarifIdSebelum: t?.id ?? null,
            alasan: nilaiForm(f, "alasan"),
            kodeTotp,
          },
          {
            onSuccess: () => {
              kosongkanKodeTotp(form);
            },
          },
        );
      }}
    >
      {(
        [
          ["dasar", "Tarif dasar (Rp)", t?.tarifDasarRp],
          ["perKg", "Tarif per kg (Rp)", t?.tarifPerKgRp],
          ["perKm", "Tarif per km (Rp)", t?.tarifPerKmRp],
        ] as const
      ).map(([nama, label, nilai]) => (
        <label key={nama} className="adm-field">
          <span>{label}</span>
          <input
            className="input adm-angka"
            name={nama}
            inputMode="numeric"
            defaultValue={nilai ?? ""}
            placeholder="Kosong"
          />
        </label>
      ))}
      <input
        className="input"
        name="alasan"
        required
        minLength={3}
        maxLength={500}
        placeholder="Alasan perubahan"
        aria-label={`Alasan ubah tarif ${a.nama}`}
      />
      <InputKodeTotp />
      <button className="btn btn--secondary" disabled={tarif.isPending}>
        Simpan tarif
      </button>
      <span role="status" aria-live="polite" className="adm-catatan">
        {tarif.isSuccess ? "Tersimpan sebagai versi tarif baru." : ""}
      </span>
      {(galat ?? tarif.error) && (
        <span id={idGalat} className="adm-galat" role="alert">
          {galat ?? pesanGalat(tarif.error, "Gagal menyimpan.")}
        </span>
      )}
    </form>
  );
}
