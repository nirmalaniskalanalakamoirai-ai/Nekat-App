// Diskon & Gratis Ongkir (T-032, keputusan §4, P-07/K-16, P-13, P-15, K-21, P-27, U-09).
// Semua angka diisi admin; isian kosong = null (belum diisi), tidak pernah diganti 0. Alasan wajib dan
// tercatat di log perubahan. Aturan hanya bisa AKTIF setelah pemilik mengatur batas bawah margin promo
// (K-16). Mengaktifkan diskon menjalankan pratinjau dampak: barang yang terpotong pagar modal tampil
// sebagai peringatan; bila SEMUA barang terdampak terblokir, server menolak.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import {
  apiAdmin,
  GalatAdmin,
  nilaiForm,
  type AturanDiskonAdmin,
  type AturanGratisOngkirAdmin,
  type DampakPromo,
  type DataPromo,
} from "./api";
import { InputKodeTotp } from "./KodeTotp";
import { bacaAngkaAtauKosong, tampilAngka } from "./ongkir";
import {
  bacaDaftarId,
  bacaPositifAtauKosong,
  bpKeTeks,
  LABEL_CAKUPAN,
  LABEL_LEVEL_MEMBER,
  LABEL_STATUS_DAMPAK,
  persenKeBp,
  persenKeBpBatas,
  wibKeIso,
} from "./promo";
import { kodeTotpDariForm, kosongkanKodeTotp } from "./totp";

const KUNCI = ["admin", "promo"] as const;
const fmtWaktu = new Intl.DateTimeFormat("id-ID", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Asia/Jakarta",
});
const pesanGalat = (e: unknown, cadangan: string) =>
  e instanceof GalatAdmin ? e.message : cadangan;

class GalatIsian extends Error {}
function wajib<T>(h: { ok: true; nilai: T } | { ok: false; pesan: string }, label: string): T {
  if (!h.ok) throw new GalatIsian(`${label}: ${h.pesan}`);
  return h.nilai;
}

export function HalamanPromo({ bolehUbahBatas }: { bolehUbahBatas: boolean }) {
  const data = useQuery({ queryKey: KUNCI, queryFn: apiAdmin.promo });
  return (
    <section className="l-stack" aria-labelledby="judul-promo">
      <h1 id="judul-promo">Diskon & Gratis Ongkir</h1>
      <p className="adm-catatan">
        Diskon tidak menumpuk: satu tagihan memakai satu diskon (potongan terbesar) yang dihitung
        atas total belanja dalam cakupan, lalu dibagi ke barang hanya untuk cek modal. Harga setelah
        promo tidak pernah di bawah modal × (1 + batas bawah); bila melanggar, potongan dikurangi
        otomatis. Minimal belanja gratis ongkir dihitung sesudah diskon. Di kartu produk hanya
        tampil label promo dan tanggal akhir, tanpa nominal.
      </p>
      {data.isPending && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {data.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(data.error, "Gagal memuat data promo.")}
        </p>
      )}
      {data.data && (
        <>
          <KartuBatas d={data.data} boleh={bolehUbahBatas} />
          <FormDiskon key="diskon-baru" />
          <h2>Aturan diskon</h2>
          {data.data.diskon.length === 0 && <p>Belum ada aturan diskon.</p>}
          {data.data.diskon.map((a) => (
            <KartuDiskon key={`${a.id}-${a.versi}`} a={a} />
          ))}
          <FormGratisOngkir key="gratis-baru" />
          <h2>Aturan gratis ongkir</h2>
          {data.data.gratisOngkir.length === 0 && <p>Belum ada aturan gratis ongkir.</p>}
          {data.data.gratisOngkir.map((a) => (
            <KartuGratis key={`${a.id}-${a.versi}`} a={a} />
          ))}
        </>
      )}
    </section>
  );
}

function KartuBatas({ d, boleh }: { d: DataPromo; boleh: boolean }) {
  const qc = useQueryClient();
  const k = d.konfigurasi;
  const [galat, setGalat] = useState<string | null>(null);
  const simpan = useMutation({
    mutationFn: apiAdmin.aturBatasPromo,
    onSuccess: () => qc.invalidateQueries({ queryKey: KUNCI }),
  });
  return (
    <article className="adm-kartu l-stack" aria-labelledby="judul-batas">
      <h2 id="judul-batas">Batas bawah margin promo (K-16)</h2>
      <p>
        {k.batasBawahBp === null
          ? "Belum diatur pemilik: semua aturan hanya bisa disimpan nonaktif dan tidak diterapkan."
          : `Harga setelah promo ≥ modal × (1 + ${bpKeTeks(k.batasBawahBp)} %).`}
        {k.rusak && " Nilai tersimpan rusak dan diabaikan; isi ulang."}
      </p>
      {boleh && (
        <form
          className="l-cluster"
          onSubmit={(e) => {
            e.preventDefault();
            const form = e.currentTarget;
            const f = new FormData(form);
            try {
              const persen = nilaiForm(f, "persen").trim();
              const bp = persen === "" ? null : wajib(persenKeBpBatas(persen), "Batas bawah");
              setGalat(null);
              simpan.mutate(
                {
                  batasBawahBp: bp,
                  versiSebelum: k.versi,
                  alasan: nilaiForm(f, "alasan"),
                  kodeTotp: kodeTotpDariForm(f),
                },
                {
                  onSuccess: () => {
                    kosongkanKodeTotp(form);
                  },
                  onError: (err) => {
                    setGalat(pesanGalat(err, "Gagal menyimpan."));
                  },
                },
              );
            } catch (err) {
              setGalat(err instanceof Error ? err.message : "Isian tidak valid.");
            }
          }}
        >
          <label>
            Batas bawah (%)
            <input name="persen" inputMode="decimal" defaultValue={bpKeTeks(k.batasBawahBp)} />
          </label>
          <label>
            Alasan
            <input name="alasan" required minLength={3} maxLength={500} />
          </label>
          <InputKodeTotp />
          <button type="submit" className="btn" disabled={simpan.isPending}>
            Simpan
          </button>
          {galat && (
            <p className="adm-galat" role="alert">
              {galat}
            </p>
          )}
        </form>
      )}
    </article>
  );
}

function TampilDampak({ d }: { d: DampakPromo }) {
  return (
    <div className="l-stack" role="status">
      <p>
        {d.jumlahTerdampak} satuan × level harga terdampak: {d.aman} aman, {d.dibatasi} dipotong
        pagar modal, {d.terblokir} tidak dapat diskon.
      </p>
      {d.peringatan.length > 0 && (
        <ul className="adm-peringatan">
          {d.peringatan.map((p) => (
            <li key={`${p.idSatuanJual}-${p.level}`}>
              {p.namaProduk} ({p.labelSatuan},{" "}
              {p.level === "SATUAN" ? "harga satuan" : "Belanja Bareng"}):{" "}
              {LABEL_STATUS_DAMPAK[p.status]}
            </li>
          ))}
          {d.peringatanTerpotong && <li>… dan lainnya.</li>}
        </ul>
      )}
    </div>
  );
}

function dataDiskonDariForm(f: FormData): Record<string, unknown> {
  const jenis = nilaiForm(f, "jenis") === "NOMINAL" ? "NOMINAL" : "PERSEN";
  const nilaiTeks = nilaiForm(f, "nilai");
  const cakupanJenis = nilaiForm(f, "cakupanJenis") || "SEMUA";
  const level = nilaiForm(f, "level");
  const mulai = wibKeIso(nilaiForm(f, "berlakuMulai"));
  const sampai = wibKeIso(nilaiForm(f, "berlakuSampai"));
  if (!mulai || !sampai) throw new GalatIsian("Isi awal & akhir periode.");
  const label = nilaiForm(f, "labelTampil").trim();
  return {
    nama: nilaiForm(f, "nama").trim(),
    labelTampil: label === "" ? null : label,
    jenis,
    nilaiBp: jenis === "PERSEN" ? wajib(persenKeBp(nilaiTeks), "Nilai") : null,
    nilaiRp:
      jenis === "NOMINAL"
        ? wajib(bacaPositifAtauKosong(nilaiTeks, 1_000_000_000_000), "Nilai")
        : null,
    cakupanJenis,
    cakupanIds: ["PRODUK", "KATEGORI", "ZONA"].includes(cakupanJenis)
      ? bacaDaftarId(nilaiForm(f, "cakupanIds"))
      : [],
    level: level === "" ? null : level,
    minimalBelanjaRp: wajib(
      bacaPositifAtauKosong(nilaiForm(f, "minimalBelanja"), 1_000_000_000_000),
      "Minimal belanja",
    ),
    berlakuMulai: mulai,
    berlakuSampai: sampai,
    kuota: wajib(bacaPositifAtauKosong(nilaiForm(f, "kuota"), 100_000_000), "Kuota"),
    maksPerAkun: wajib(
      bacaPositifAtauKosong(nilaiForm(f, "maksPerAkun"), 100_000_000),
      "Maks per akun",
    ),
    aktif: f.get("aktif") === "on",
  };
}

function FormDiskon() {
  const qc = useQueryClient();
  const [galat, setGalat] = useState<string | null>(null);
  const [dampak, setDampak] = useState<DampakPromo | null>(null);
  const buat = useMutation({
    mutationFn: apiAdmin.buatDiskon,
    onSuccess: (r) => {
      setDampak(r.dampak);
      void qc.invalidateQueries({ queryKey: KUNCI });
    },
  });
  const pratinjau = useMutation({ mutationFn: apiAdmin.pratinjauDiskon, onSuccess: setDampak });
  return (
    <article className="adm-kartu l-stack" aria-labelledby="judul-diskon-baru">
      <h2 id="judul-diskon-baru">Buat aturan diskon</h2>
      <form
        className="l-stack"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = new FormData(form);
          const pratinjauSaja = e.nativeEvent.submitter?.getAttribute("value") === "pratinjau";
          try {
            const d = dataDiskonDariForm(f);
            setGalat(null);
            const gagal = (err: unknown) => {
              setGalat(pesanGalat(err, "Gagal menyimpan."));
            };
            if (pratinjauSaja) {
              pratinjau.mutate(
                {
                  jenis: d["jenis"],
                  nilaiBp: d["nilaiBp"],
                  nilaiRp: d["nilaiRp"],
                  cakupanJenis: d["cakupanJenis"],
                  cakupanIds: d["cakupanIds"],
                },
                { onError: gagal },
              );
            } else {
              buat.mutate(
                { ...d, alasan: nilaiForm(f, "alasan"), kodeTotp: kodeTotpDariForm(f) },
                {
                  onSuccess: () => {
                    kosongkanKodeTotp(form);
                  },
                  onError: gagal,
                },
              );
            }
          } catch (err) {
            setGalat(err instanceof Error ? err.message : "Isian tidak valid.");
          }
        }}
      >
        <label>
          Nama (internal)
          <input name="nama" required minLength={3} maxLength={100} />
        </label>
        <label>
          Label di kartu produk (opsional, tanpa nominal)
          <input name="labelTampil" maxLength={40} />
        </label>
        <div className="l-cluster">
          <label>
            Jenis
            <select name="jenis" defaultValue="PERSEN">
              <option value="PERSEN">Persen</option>
              <option value="NOMINAL">Nominal (Rp)</option>
            </select>
          </label>
          <label>
            Nilai (kosong = belum diisi)
            <input name="nilai" inputMode="decimal" />
          </label>
        </div>
        <div className="l-cluster">
          <label>
            Cakupan
            <select name="cakupanJenis" defaultValue="SEMUA">
              {Object.entries(LABEL_CAKUPAN).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label>
            Level member
            <select name="level" defaultValue="">
              <option value="">Semua level</option>
              {Object.entries(LABEL_LEVEL_MEMBER).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label>
          ID produk/kategori/zona (untuk cakupan tertentu; pisahkan dengan koma)
          <textarea name="cakupanIds" rows={2} />
        </label>
        <div className="l-cluster">
          <label>
            Mulai (WIB)
            <input name="berlakuMulai" type="datetime-local" required />
          </label>
          <label>
            Sampai (WIB)
            <input name="berlakuSampai" type="datetime-local" required />
          </label>
        </div>
        <div className="l-cluster">
          <label>
            Minimal belanja dalam cakupan (Rp, sebelum diskon)
            <input name="minimalBelanja" inputMode="numeric" />
          </label>
          <label>
            Kuota (jumlah tagihan)
            <input name="kuota" inputMode="numeric" />
          </label>
          <label>
            Maks per akun
            <input name="maksPerAkun" inputMode="numeric" />
          </label>
        </div>
        <label className="l-cluster">
          <input type="checkbox" name="aktif" /> Aktifkan sekarang
        </label>
        <label>
          Alasan
          <input name="alasan" required minLength={3} maxLength={500} />
        </label>
        <InputKodeTotp label="Kode authenticator (6 digit, kode baru; tidak perlu untuk pratinjau)" />
        <div className="l-cluster">
          <button type="submit" value="pratinjau" className="btn btn--secondary" formNoValidate>
            Pratinjau dampak
          </button>
          <button type="submit" value="simpan" className="btn" disabled={buat.isPending}>
            Simpan
          </button>
        </div>
        {galat && (
          <p className="adm-galat" role="alert">
            {galat}
          </p>
        )}
        {dampak && <TampilDampak d={dampak} />}
      </form>
    </article>
  );
}

function TombolStatus({
  aktif,
  ubah,
}: {
  aktif: boolean;
  ubah: (aktif: boolean, alasan: string, kodeTotp: string) => Promise<unknown>;
}) {
  const [galat, setGalat] = useState<string | null>(null);
  const [sibuk, setSibuk] = useState(false);
  return (
    <form
      className="l-cluster"
      onSubmit={(e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const f = new FormData(form);
        let kodeTotp: string;
        try {
          kodeTotp = kodeTotpDariForm(f);
        } catch (err) {
          setGalat(err instanceof Error ? err.message : "Isian tidak valid.");
          return;
        }
        setSibuk(true);
        ubah(!aktif, nilaiForm(f, "alasan"), kodeTotp)
          .then(() => {
            setGalat(null);
            kosongkanKodeTotp(form);
          })
          .catch((err: unknown) => {
            setGalat(pesanGalat(err, "Gagal mengubah status."));
          })
          .finally(() => {
            setSibuk(false);
          });
      }}
    >
      <label>
        Alasan
        <input name="alasan" required minLength={3} maxLength={500} />
      </label>
      <InputKodeTotp />
      <button type="submit" className="btn btn--secondary" disabled={sibuk}>
        {aktif ? "Nonaktifkan" : "Aktifkan"}
      </button>
      {galat && (
        <p className="adm-galat" role="alert">
          {galat}
        </p>
      )}
    </form>
  );
}

function Periode({ mulai, sampai }: { mulai: string; sampai: string }) {
  return (
    <>
      {fmtWaktu.format(new Date(mulai))} – {fmtWaktu.format(new Date(sampai))}
    </>
  );
}

function KartuDiskon({ a }: { a: AturanDiskonAdmin }) {
  const qc = useQueryClient();
  const [dampak, setDampak] = useState<DampakPromo | null>(null);
  return (
    <article className="adm-kartu l-stack" aria-label={a.nama}>
      <header className="l-cluster">
        <h3>{a.nama}</h3>
        <span className={a.aktif ? "chip chip--success" : "chip"}>
          {a.aktif ? "Aktif" : "Nonaktif"}
        </span>
        {a.labelTampil && <span className="chip chip--promo">{a.labelTampil}</span>}
      </header>
      <dl className="adm-ringkas">
        <dt>Nilai</dt>
        <dd>
          {a.jenis === "PERSEN"
            ? a.nilaiBp === null
              ? "Belum diisi"
              : `${bpKeTeks(a.nilaiBp)} %`
            : tampilAngka(a.nilaiRp, "rupiah")}
        </dd>
        <dt>Cakupan</dt>
        <dd>
          {LABEL_CAKUPAN[a.cakupanJenis]}
          {a.cakupanIds.length > 0 && ` (${String(a.cakupanIds.length)})`}
          {a.level && ` · ${LABEL_LEVEL_MEMBER[a.level] ?? a.level}`}
        </dd>
        <dt>Periode</dt>
        <dd>
          <Periode mulai={a.berlakuMulai} sampai={a.berlakuSampai} />
        </dd>
        <dt>Minimal belanja</dt>
        <dd>{tampilAngka(a.minimalBelanjaRp, "rupiah")}</dd>
        <dt>Kuota</dt>
        <dd>
          {a.terpakai} terpakai / {a.kuota ?? "tanpa batas"}
          {a.maksPerAkun !== null && ` · maks ${String(a.maksPerAkun)} per akun`}
        </dd>
      </dl>
      <TombolStatus
        aktif={a.aktif}
        ubah={async (aktif, alasan, kodeTotp) => {
          const r = await apiAdmin.statusDiskon(a.id, {
            aktif,
            versiSebelum: a.versi,
            alasan,
            kodeTotp,
          });
          setDampak(r.dampak);
          await qc.invalidateQueries({ queryKey: KUNCI });
        }}
      />
      {dampak && <TampilDampak d={dampak} />}
    </article>
  );
}

function FormGratisOngkir() {
  const qc = useQueryClient();
  const [galat, setGalat] = useState<string | null>(null);
  const buat = useMutation({
    mutationFn: apiAdmin.buatGratisOngkir,
    onSuccess: () => qc.invalidateQueries({ queryKey: KUNCI }),
  });
  return (
    <article className="adm-kartu l-stack" aria-labelledby="judul-gratis-baru">
      <h2 id="judul-gratis-baru">Buat aturan gratis ongkir</h2>
      <form
        className="l-stack"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = new FormData(form);
          try {
            const mulai = wibKeIso(nilaiForm(f, "berlakuMulai"));
            const sampai = wibKeIso(nilaiForm(f, "berlakuSampai"));
            if (!mulai || !sampai) throw new GalatIsian("Isi awal & akhir periode.");
            const jenis = nilaiForm(f, "subsidiJenis") === "MAKS" ? "MAKS" : "PENUH";
            const zona = nilaiForm(f, "zonaId").trim();
            const level = nilaiForm(f, "level");
            const data = {
              nama: nilaiForm(f, "nama").trim(),
              minimalBelanjaRp: wajib(
                bacaPositifAtauKosong(nilaiForm(f, "minimalBelanja"), 1_000_000_000_000),
                "Minimal belanja",
              ),
              zonaId: zona === "" ? null : zona.toLowerCase(),
              level: level === "" ? null : level,
              berlakuMulai: mulai,
              berlakuSampai: sampai,
              subsidiJenis: jenis,
              subsidiMaksRp:
                jenis === "MAKS"
                  ? wajib(
                      bacaPositifAtauKosong(nilaiForm(f, "subsidiMaks"), 1_000_000_000_000),
                      "Subsidi maks",
                    )
                  : null,
              kuota: wajib(bacaAngkaAtauKosong(nilaiForm(f, "kuota"), 100_000_000, 1), "Kuota"),
              maksPerAkun: wajib(
                bacaAngkaAtauKosong(nilaiForm(f, "maksPerAkun"), 100_000_000, 1),
                "Maks per akun",
              ),
              aktif: f.get("aktif") === "on",
              alasan: nilaiForm(f, "alasan"),
              kodeTotp: kodeTotpDariForm(f),
            };
            setGalat(null);
            buat.mutate(data, {
              onSuccess: () => {
                kosongkanKodeTotp(form);
              },
              onError: (err) => {
                setGalat(pesanGalat(err, "Gagal menyimpan."));
              },
            });
          } catch (err) {
            setGalat(err instanceof Error ? err.message : "Isian tidak valid.");
          }
        }}
      >
        <label>
          Nama
          <input name="nama" required minLength={3} maxLength={100} />
        </label>
        <div className="l-cluster">
          <label>
            Subsidi
            <select name="subsidiJenis" defaultValue="PENUH">
              <option value="PENUH">Ongkir penuh</option>
              <option value="MAKS">Sampai batas (Rp)</option>
            </select>
          </label>
          <label>
            Batas subsidi (Rp)
            <input name="subsidiMaks" inputMode="numeric" />
          </label>
          <label>
            Minimal belanja sesudah diskon (Rp)
            <input name="minimalBelanja" inputMode="numeric" />
          </label>
        </div>
        <div className="l-cluster">
          <label>
            ID zona (kosong = semua zona)
            <input name="zonaId" />
          </label>
          <label>
            Level member
            <select name="level" defaultValue="">
              <option value="">Semua level</option>
              {Object.entries(LABEL_LEVEL_MEMBER).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="l-cluster">
          <label>
            Mulai (WIB)
            <input name="berlakuMulai" type="datetime-local" required />
          </label>
          <label>
            Sampai (WIB)
            <input name="berlakuSampai" type="datetime-local" required />
          </label>
          <label>
            Kuota
            <input name="kuota" inputMode="numeric" />
          </label>
          <label>
            Maks per akun
            <input name="maksPerAkun" inputMode="numeric" />
          </label>
        </div>
        <label className="l-cluster">
          <input type="checkbox" name="aktif" /> Aktifkan sekarang
        </label>
        <label>
          Alasan
          <input name="alasan" required minLength={3} maxLength={500} />
        </label>
        <InputKodeTotp />
        <button type="submit" className="btn" disabled={buat.isPending}>
          Simpan
        </button>
        {galat && (
          <p className="adm-galat" role="alert">
            {galat}
          </p>
        )}
      </form>
    </article>
  );
}

function KartuGratis({ a }: { a: AturanGratisOngkirAdmin }) {
  const qc = useQueryClient();
  return (
    <article className="adm-kartu l-stack" aria-label={a.nama}>
      <header className="l-cluster">
        <h3>{a.nama}</h3>
        <span className={a.aktif ? "chip chip--success" : "chip"}>
          {a.aktif ? "Aktif" : "Nonaktif"}
        </span>
      </header>
      <dl className="adm-ringkas">
        <dt>Subsidi</dt>
        <dd>
          {a.subsidiJenis === "PENUH"
            ? "Ongkir penuh"
            : `Sampai ${tampilAngka(a.subsidiMaksRp, "rupiah")}`}
        </dd>
        <dt>Minimal belanja (sesudah diskon)</dt>
        <dd>{tampilAngka(a.minimalBelanjaRp, "rupiah")}</dd>
        <dt>Zona / level</dt>
        <dd>
          {a.zonaId === null ? "Semua zona" : "Zona tertentu"} ·{" "}
          {a.level === null ? "Semua level" : (LABEL_LEVEL_MEMBER[a.level] ?? a.level)}
        </dd>
        <dt>Periode</dt>
        <dd>
          <Periode mulai={a.berlakuMulai} sampai={a.berlakuSampai} />
        </dd>
        <dt>Kuota</dt>
        <dd>
          {a.terpakai} terpakai / {a.kuota ?? "tanpa batas"}
        </dd>
      </dl>
      <TombolStatus
        aktif={a.aktif}
        ubah={async (aktif, alasan, kodeTotp) => {
          await apiAdmin.statusGratisOngkir(a.id, {
            aktif,
            versiSebelum: a.versi,
            alasan,
            kodeTotp,
          });
          await qc.invalidateQueries({ queryKey: KUNCI });
        }}
      />
    </article>
  );
}
