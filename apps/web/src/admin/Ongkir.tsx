// Ongkir & armada (T-031, keputusan §4): kapasitas + aktif per armada, tarif cadangan panel admin
// (tarif dasar, tarif/kg, tarif/km). Semua field KOSONG bawaan; isian kosong dikirim sebagai null
// (= belum diatur), tidak pernah diganti angka. Alasan wajib, tercatat di log perubahan.
// Armada aktif wajib punya kapasitas & tarif lengkap (server menolak bila tidak).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiAdmin, GalatAdmin, nilaiForm, type ArmadaOngkir } from "./api";
import { bacaAngkaAtauKosong, tampilAngka } from "./ongkir";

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
        <KartuArmada key={a.kode} a={a} batas={data.data.batas} />
      ))}
    </section>
  );
}

function KartuArmada({
  a,
  batas,
}: {
  a: ArmadaOngkir;
  batas: { kapasitasGramMaks: number; tarifRpMaks: number };
}) {
  const qc = useQueryClient();
  const [galatIsian, setGalatIsian] = useState<string | null>(null);
  const segarkan = () => qc.invalidateQueries({ queryKey: KUNCI });
  const ubah = useMutation({
    mutationFn: (d: Parameters<typeof apiAdmin.ubahArmada>[1]) => apiAdmin.ubahArmada(a.kode, d),
    onSuccess: segarkan,
  });
  const tarif = useMutation({
    mutationFn: (d: Parameters<typeof apiAdmin.simpanTarif>[1]) => apiAdmin.simpanTarif(a.kode, d),
    onSuccess: segarkan,
  });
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
        <dd>{tampilAngka(a.kapasitasGram, "gram")}</dd>
        <dt>Tarif dasar</dt>
        <dd>{tampilAngka(t?.tarifDasarRp ?? null, "rupiah")}</dd>
        <dt>Tarif per kg</dt>
        <dd>{tampilAngka(t?.tarifPerKgRp ?? null, "rupiah")}</dd>
        <dt>Tarif per km</dt>
        <dd>{tampilAngka(t?.tarifPerKmRp ?? null, "rupiah")}</dd>
        <dt>Tarif berlaku sejak</dt>
        <dd>{t ? fmtWaktu.format(new Date(t.berlakuMulai)) : "—"}</dd>
      </dl>

      {/* key: isian tak terkendali dimuat ulang dari data terbaru setelah simpan. */}
      <form
        key={`armada-${a.diubahPada}`}
        className="l-cluster"
        aria-label={`Kapasitas & status ${a.nama}`}
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const kap = bacaAngkaAtauKosong(nilaiForm(f, "kapasitas"), batas.kapasitasGramMaks, 1);
          if (!kap.ok) {
            setGalatIsian(`Kapasitas: ${kap.pesan}`);
            return;
          }
          setGalatIsian(null);
          ubah.mutate({
            kapasitasGram: kap.nilai,
            aktif: f.get("aktif") === "on",
            // Kunci optimistik: nilai yang sedang dilihat (409 bila sudah diubah admin lain).
            sebelum: { kapasitasGram: a.kapasitasGram, aktif: a.aktif },
            alasan: nilaiForm(f, "alasan"),
          });
        }}
      >
        <label className="adm-field">
          <span>Kapasitas (gram)</span>
          <input
            className="input adm-angka"
            name="kapasitas"
            inputMode="numeric"
            defaultValue={a.kapasitasGram ?? ""}
            placeholder="Kosong"
          />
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
        <button className="btn btn--secondary" disabled={ubah.isPending}>
          Simpan armada
        </button>
        <span role="status" aria-live="polite" className="adm-catatan">
          {ubah.isSuccess ? "Tersimpan." : ""}
        </span>
        {ubah.error && (
          <span className="adm-galat" role="alert">
            {pesanGalat(ubah.error, "Gagal menyimpan.")}
          </span>
        )}
      </form>

      <form
        key={`tarif-${t?.id ?? "kosong"}`}
        className="l-cluster"
        aria-label={`Tarif ${a.nama}`}
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const isian = (["dasar", "perKg", "perKm"] as const).map((n) =>
            bacaAngkaAtauKosong(nilaiForm(f, n), batas.tarifRpMaks),
          );
          const salah = isian.find((i) => !i.ok);
          if (salah !== undefined) {
            setGalatIsian(`Tarif: ${salah.pesan}`);
            return;
          }
          setGalatIsian(null);
          const nilai = isian.map((i) => (i.ok ? i.nilai : null));
          tarif.mutate({
            tarifDasarRp: nilai[0] ?? null,
            tarifPerKgRp: nilai[1] ?? null,
            tarifPerKmRp: nilai[2] ?? null,
            tarifIdSebelum: t?.id ?? null,
            alasan: nilaiForm(f, "alasan"),
          });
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
        <button className="btn btn--secondary" disabled={tarif.isPending}>
          Simpan tarif
        </button>
        <span role="status" aria-live="polite" className="adm-catatan">
          {tarif.isSuccess ? "Tersimpan sebagai versi tarif baru." : ""}
        </span>
        {tarif.error && (
          <span className="adm-galat" role="alert">
            {pesanGalat(tarif.error, "Gagal menyimpan.")}
          </span>
        )}
      </form>
      {galatIsian && (
        <p className="adm-galat" role="alert">
          {galatIsian}
        </p>
      )}
    </article>
  );
}
