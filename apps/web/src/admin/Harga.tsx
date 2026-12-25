// H-14 "Harga & Margin" (T-037, engine-harga §8.1). Semua isian KOSONG sampai pemilik/admin mengisi;
// panel tidak pernah mengisi angka atau menyalin antar level. Isian kosong = satuan tidak tayang.
// Alur simpan: isi → Pratinjau (engine server yang sama dengan katalog: kartu = detail) → periksa galat per
// isian, peringatan, perubahan tayang, dampak promo → konfirmasi → alasan + kode authenticator → Simpan.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { GalatAdmin } from "./api";
import {
  apiHarga,
  LEVEL_HARGA,
  type DetailHarga,
  type FilterStatus,
  type LevelHarga,
  type Pratinjau,
  type SatuanHasil,
} from "./harga-api";
import {
  badanDariForm,
  formDariDetail,
  kunciGalat,
  LABEL_ALASAN,
  LABEL_LEVEL,
  LABEL_STATUS,
  persenDariBp,
  petaGalat,
  rupiah,
  type FormHarga,
  type FormSatuan,
} from "./harga";
import { Paginasi } from "./Paginasi";
import "./harga.css";

const pesanGalat = (e: unknown, cadangan: string) =>
  e instanceof GalatAdmin ? e.message : cadangan;

function LencanaStatus({ status }: { status: string }) {
  const kelas =
    status === "TAYANG"
      ? "chip chip--success"
      : status === "KURANG_LENGKAP"
        ? "chip chip--warning"
        : "chip chip--danger";
  return <span className={kelas}>{LABEL_STATUS[status] ?? status}</span>;
}

function BannerKonteks({ ppn, sumber }: { ppn: boolean; sumber: "local" | "gudang" }) {
  return (
    <>
      <p className="adm-catatan">
        Harga = modal + margin per level (persen atau rupiah). Isian kosong = belum diisi, satuan
        tidak tayang. Tidak ada harga di bawah modal; urutan wajib Harga Satuan ≥ Harga Mitra Grosir
        ≥ Harga Franchise; tanpa pembulatan. Sumber modal:{" "}
        {sumber === "local" ? "isian manual per satuan jual" : "Gudang (timpaan bila perlu)"}.
      </p>
      {!ppn && (
        <p className="adm-peringatan" role="note">
          Tarif & DPP PPN belum dikonfigurasi (K-46): hanya produk bertanda bebas PPN yang bisa
          tayang. Pengisian PPN menunggu keputusan pemilik/konsultan pajak.
        </p>
      )}
    </>
  );
}

const FILTER: { nilai: FilterStatus; label: string }[] = [
  { nilai: "semua", label: "Semua" },
  { nilai: "tidak_tayang", label: "Tidak tayang" },
  { nilai: "kurang_lengkap", label: "Kurang lengkap" },
  { nilai: "tayang", label: "Tayang" },
];

export function HalamanHarga() {
  const [cari, setCari] = useState("");
  const [status, setStatus] = useState<FilterStatus>("tidak_tayang");
  const [halaman, setHalaman] = useState(1);
  const q = useQuery({
    queryKey: ["admin", "harga", cari, status, halaman],
    queryFn: () => apiHarga.daftar(cari, status, halaman),
  });
  const jumlah = q.data?.jumlahStatus;
  const angka = (f: FilterStatus) =>
    !jumlah || f === "semua"
      ? ""
      : ` (${String(
          f === "tidak_tayang"
            ? jumlah.tidakTayang
            : f === "kurang_lengkap"
              ? jumlah.kurangLengkap
              : jumlah.tayang,
        )})`;

  return (
    <section className="l-stack" aria-labelledby="judul-harga">
      <h1 id="judul-harga">Harga & Margin</h1>
      {q.data && (
        <BannerKonteks
          ppn={q.data.konteks.ppnDikonfigurasi}
          sumber={q.data.konteks.sumberInventori}
        />
      )}
      <form
        className="l-cluster"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const v = new FormData(e.currentTarget).get("cari");
          setCari(typeof v === "string" ? v.trim() : "");
          setHalaman(1);
        }}
      >
        <label className="sr-only" htmlFor="cari-harga">
          Cari nama produk atau kode SKU
        </label>
        <input
          id="cari-harga"
          name="cari"
          className="input adm-cari"
          placeholder="Cari nama produk / kode SKU"
          defaultValue={cari}
        />
        <button className="btn btn--secondary">Cari</button>
      </form>
      <div className="l-cluster" role="group" aria-label="Saring status tayang">
        {FILTER.map((f) => (
          <button
            key={f.nilai}
            type="button"
            className={
              status === f.nilai
                ? "chip chip--interactive hrg-filter--aktif"
                : "chip chip--interactive"
            }
            aria-pressed={status === f.nilai}
            onClick={() => {
              setStatus(f.nilai);
              setHalaman(1);
            }}
          >
            {f.label}
            {angka(f.nilai)}
          </button>
        ))}
      </div>
      {q.isPending && <div className="skeleton adm-skeleton" aria-label="Memuat" />}
      {q.error && (
        <p className="adm-galat" role="alert">
          {pesanGalat(q.error, "Gagal memuat daftar harga.")}
        </p>
      )}
      {q.data?.terpotong && (
        <p className="adm-peringatan">Daftar dipotong: persempit pencarian untuk melihat semua.</p>
      )}
      {q.data?.produk.length === 0 && <p>Tidak ada produk untuk saringan ini.</p>}
      {q.data && q.data.produk.length > 0 && (
        <table className="adm-tabel">
          <thead>
            <tr>
              <th scope="col">Produk</th>
              <th scope="col">Status</th>
              <th scope="col">Satuan tayang</th>
              <th scope="col">Alasan</th>
            </tr>
          </thead>
          <tbody>
            {q.data.produk.map((p) => (
              <tr key={p.id}>
                <td data-label="Produk">
                  <Link to={`/admin/harga/${p.id}`} className="adm-tautan">
                    {p.nama}
                  </Link>
                  {!p.bebasPpn && <span className="adm-catatan"> · kena PPN</span>}
                </td>
                <td data-label="Status">
                  <LencanaStatus status={p.status} />
                </td>
                <td data-label="Satuan tayang">
                  {p.satuanTayang} / {p.satuan}
                  {p.tanpaHargaGrup > 0 && (
                    <span className="adm-catatan"> · {p.tanpaHargaGrup} tanpa harga grup</span>
                  )}
                </td>
                <td data-label="Alasan">
                  <span className="l-cluster hrg-alasan">
                    {p.alasan.length === 0 && <span className="adm-catatan">—</span>}
                    {p.alasan.map((a) => (
                      <span key={a} className="chip">
                        {LABEL_ALASAN[a] ?? a}
                      </span>
                    ))}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {q.data && <Paginasi halaman={halaman} total={q.data.total} onGanti={setHalaman} />}
    </section>
  );
}

export function FormHargaProduk() {
  const { id = "" } = useParams();
  const [tersimpan, setTersimpan] = useState(false);
  const q = useQuery({
    queryKey: ["admin", "harga", "detail", id],
    queryFn: () => apiHarga.detail(id),
  });
  if (q.isPending) return <div className="skeleton adm-skeleton" aria-label="Memuat" />;
  if (q.error) {
    return (
      <p className="adm-galat" role="alert">
        {pesanGalat(q.error, "Gagal memuat harga produk.")}
      </p>
    );
  }
  // key = versi: setelah simpan / muat ulang, form diisi ulang dari data tersimpan.
  return (
    <>
      {tersimpan && (
        <p className="adm-peringatan hrg-tersimpan" role="status">
          Tersimpan. Kartu & detail produk memakai harga baru.
        </p>
      )}
      <IsiFormHarga
        key={q.data.versi}
        d={q.data}
        onUbah={() => {
          setTersimpan(false);
        }}
        onTersimpan={() => {
          setTersimpan(true);
        }}
      />
    </>
  );
}

interface HasilSimpan {
  galat?: Record<string, string[]>;
  pesan?: string;
}

function IsiFormHarga({
  d,
  onUbah,
  onTersimpan,
}: {
  d: DetailHarga;
  onUbah: () => void;
  onTersimpan: () => void;
}) {
  const qc = useQueryClient();
  const sumber = d.konteks.sumberInventori;
  const [form, setForm] = useState<FormHarga>(() => formDariDetail(d));
  const [pratinjau, setPratinjau] = useState<{ p: Pratinjau; badan: string } | null>(null);
  const [galatLokal, setGalatLokal] = useState<Record<string, string[]>>({});
  const [konfirmasi, setKonfirmasi] = useState(false);
  const [hasil, setHasil] = useState<HasilSimpan | null>(null);
  const timpaanAwal = useMemo(
    () => Object.fromEntries(d.hasil.sku.flatMap((k) => k.satuan.map((s) => [s.id, s.timpaan]))),
    [d],
  );
  const badan = useMemo(
    () => badanDariForm(form, sumber, timpaanAwal),
    [form, sumber, timpaanAwal],
  );
  const badanTeks = badan.ok ? JSON.stringify(badan.badan) : null;
  const segar = pratinjau !== null && pratinjau.badan === badanTeks;
  const tampil = segar ? pratinjau.p.hasil : d.hasil;
  const galatServer = segar ? petaGalat(pratinjau.p.galat) : {};
  const galat = { ...galatServer, ...galatLokal, ...(hasil?.galat ?? {}) };
  const perluKonfirmasi = segar && pratinjau.p.tandaKonfirmasi !== "";

  const jalankanPratinjau = useMutation({
    mutationFn: (b: string) => apiHarga.pratinjau(d.produk.id, JSON.parse(b) as never),
    onSuccess: (p, b) => {
      setPratinjau({ p, badan: b });
      setKonfirmasi(false);
      setHasil(null);
    },
    onError: (e) => {
      const r = e instanceof GalatAdmin ? (e.rincian as { galat?: [] } | null) : null;
      setHasil({ pesan: pesanGalat(e, "Pratinjau gagal."), galat: petaGalat(r?.galat ?? []) });
    },
  });

  const simpan = useMutation({
    mutationFn: (x: { alasan: string; kodeTotp: string }) => {
      if (!segar || !badan.ok) throw new Error("Pratinjau dulu.");
      return apiHarga.simpan(d.produk.id, {
        ...badan.badan,
        versiSebelum: d.versi,
        alasan: x.alasan,
        kodeTotp: x.kodeTotp,
        tandaKonfirmasi: pratinjau.p.tandaKonfirmasi,
      });
    },
    onSuccess: async () => {
      onTersimpan();
      await qc.invalidateQueries({ queryKey: ["admin", "harga"] });
    },
    onError: (e) => {
      const r = e instanceof GalatAdmin ? (e.rincian as { galat?: [] } | null) : null;
      setHasil({ pesan: pesanGalat(e, "Gagal menyimpan."), galat: petaGalat(r?.galat ?? []) });
      // Konflik / konfirmasi baru: pratinjau ulang agar daftar peringatan & versi terbaru tampil.
      if (e instanceof GalatAdmin && e.kode === "PERLU_KONFIRMASI") setPratinjau(null);
    },
  });

  function ubahSatuan(idS: string, f: (s: FormSatuan) => FormSatuan) {
    onUbah();
    setHasil(null);
    setForm((lama) => {
      const s = lama.satuan[idS];
      return s ? { ...lama, satuan: { ...lama.satuan, [idS]: f(s) } } : lama;
    });
  }

  function minta() {
    if (!badan.ok) {
      setGalatLokal(badan.galat);
      return;
    }
    setGalatLokal({});
    jalankanPratinjau.mutate(JSON.stringify(badan.badan));
  }

  return (
    <div className="l-stack">
      <p>
        <Link to="/admin/harga" className="adm-tautan">
          ← Daftar harga
        </Link>
      </p>
      <div className="adm-judul">
        <h1>{d.produk.nama}</h1>
        <LencanaStatus status={tampil.status} />
      </div>
      <BannerKonteks ppn={d.konteks.ppnDikonfigurasi} sumber={sumber} />
      {!d.produk.aktif && <p className="adm-peringatan">Produk nonaktif: tidak tayang.</p>}
      <label className="adm-centang">
        <input
          type="checkbox"
          checked={form.bebasPpn}
          onChange={(e) => {
            const v = e.currentTarget.checked;
            onUbah();
            setForm((f) => ({ ...f, bebasPpn: v }));
          }}
        />
        Bebas PPN (G-04)
      </label>

      {tampil.sku.map((k) => (
        <section key={k.id} className="l-stack" aria-label={`Varian ${k.namaVarian ?? k.kodeSku}`}>
          <h2 className="hrg-varian">
            {k.namaVarian ?? "Varian utama"} <span className="adm-catatan">· {k.kodeSku}</span>
            {!k.aktif && <span className="chip"> SKU nonaktif</span>}
          </h2>
          {k.satuan.length === 0 && (
            <p className="adm-catatan">Belum ada satuan jual. Tambah di menu Produk.</p>
          )}
          {k.satuan.map((s) => {
            const f = form.satuan[s.id];
            if (!f) return null;
            return (
              <KartuSatuan
                key={s.id}
                s={s}
                f={f}
                sumber={sumber}
                galat={galat}
                levelAktif={d.konteks.levelAktif}
                onUbah={(fn) => {
                  ubahSatuan(s.id, fn);
                }}
              />
            );
          })}
        </section>
      ))}

      <div className="adm-kartu l-stack" aria-live="polite">
        <div className="l-cluster">
          <button
            type="button"
            className="btn btn--secondary"
            disabled={jalankanPratinjau.isPending}
            onClick={minta}
          >
            {jalankanPratinjau.isPending ? "Menghitung…" : "Pratinjau harga"}
          </button>
          {!segar && (
            <span className="adm-catatan">Jalankan pratinjau setelah mengubah isian.</span>
          )}
        </div>
        {segar && <RingkasPratinjau p={pratinjau.p} />}
      </div>

      {hasil?.pesan && (
        <p className="adm-galat" role="alert">
          {hasil.pesan}
        </p>
      )}
      <form
        className="adm-kartu l-stack"
        aria-label="Simpan harga"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          const ambil = (n: string) => {
            const v = fd.get(n);
            return typeof v === "string" ? v.trim() : "";
          };
          simpan.mutate({ alasan: ambil("alasan"), kodeTotp: ambil("kodeTotp") });
        }}
      >
        <h2>Simpan</h2>
        {perluKonfirmasi && (
          <label className="adm-centang hrg-konfirmasi">
            <input
              type="checkbox"
              checked={konfirmasi}
              onChange={(e) => {
                setKonfirmasi(e.currentTarget.checked);
              }}
            />
            Saya sudah memeriksa peringatan & perubahan status tayang di atas.
          </label>
        )}
        <div className="adm-grid">
          <label className="adm-field">
            Alasan perubahan
            <input className="input" name="alasan" required minLength={3} maxLength={500} />
          </label>
          <label className="adm-field">
            Kode authenticator (6 digit)
            <input
              className="input adm-angka"
              name="kodeTotp"
              required
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
            />
          </label>
        </div>
        <button
          type="submit"
          className="btn btn--primary"
          disabled={
            simpan.isPending ||
            !segar ||
            !pratinjau.p.bisaDisimpan ||
            (perluKonfirmasi && !konfirmasi)
          }
        >
          {simpan.isPending ? "Menyimpan…" : "Simpan harga"}
        </button>
        {segar && !pratinjau.p.bisaDisimpan && (
          <p className="adm-galat">Perbaiki isian yang ditandai merah sebelum menyimpan.</p>
        )}
      </form>
    </div>
  );
}

function GalatField({ pesan, id }: { pesan: string[] | undefined; id: string }) {
  if (!pesan || pesan.length === 0) return null;
  return (
    <span id={id} className="hrg-galat-field" role="alert">
      {pesan.join(" ")}
    </span>
  );
}

function KartuSatuan({
  s,
  f,
  sumber,
  galat,
  levelAktif,
  onUbah,
}: {
  s: SatuanHasil;
  f: FormSatuan;
  sumber: "local" | "gudang";
  galat: Record<string, string[]>;
  levelAktif: LevelHarga[];
  onUbah: (fn: (s: FormSatuan) => FormSatuan) => void;
}) {
  const g = (bagian: string) => galat[kunciGalat(s.id, bagian)];
  const idG = (bagian: string) => `galat-${s.id}-${bagian}`;
  return (
    <article className="adm-kartu l-stack hrg-satuan" aria-label={`Satuan ${s.label}`}>
      <div className="adm-judul">
        <h3>
          {s.label} <span className="adm-catatan">· isi {s.isi}</span>
        </h3>
        <LencanaStatus status={s.tayang ? "TAYANG" : s.statusTayang} />
      </div>
      {!s.tayang && s.alasan.length > 0 && (
        <ul className="hrg-alasan-daftar adm-catatan">
          {s.alasan.map((a) => (
            <li key={a.kode + a.pesan}>{a.pesan}</li>
          ))}
        </ul>
      )}
      <div className="adm-grid">
        {sumber === "local" ? (
          <label className="adm-field">
            Modal per satuan (Rp)
            <input
              className="input"
              inputMode="numeric"
              value={f.modal}
              placeholder="Kosong"
              aria-invalid={g("modal") ? true : undefined}
              aria-describedby={g("modal") ? idG("modal") : undefined}
              onChange={(e) => {
                const v = e.currentTarget.value;
                onUbah((x) => ({ ...x, modal: v }));
              }}
            />
            <GalatField pesan={g("modal")} id={idG("modal")} />
          </label>
        ) : (
          <div className="adm-field">
            Modal dari Gudang
            <span>{rupiah(s.modal.sumberTersimpan === "GUDANG" ? s.modal.tersimpanRp : null)}</span>
            <GalatField pesan={g("modal")} id={idG("modal")} />
          </div>
        )}
        <label className="adm-field">
          Minimal beli Mitra Grosir (MOQ)
          <input
            className="input"
            inputMode="numeric"
            value={f.moq}
            placeholder="Kosong = hanya lewat grup"
            aria-invalid={g("moq") ? true : undefined}
            onChange={(e) => {
              const v = e.currentTarget.value;
              onUbah((x) => ({ ...x, moq: v }));
            }}
          />
          <GalatField pesan={g("moq")} id={idG("moq")} />
        </label>
        <label className="adm-centang">
          <input
            type="checkbox"
            checked={f.bolehGrup}
            onChange={(e) => {
              const v = e.currentTarget.checked;
              onUbah((x) => ({ ...x, bolehGrup: v }));
            }}
          />
          Harga grup (Belanja Bareng) aktif (P-21)
        </label>
      </div>
      {sumber === "gudang" && (
        <fieldset className="hrg-timpaan adm-grid">
          <legend>Timpaan modal (P-25, opsional)</legend>
          {s.timpaanDiBawahModalGudang && (
            <p className="adm-peringatan">
              Timpaan aktif lebih rendah dari modal Gudang terkini. Tinjau apakah timpaan masih
              perlu.
            </p>
          )}
          <label className="adm-field">
            Modal timpaan (Rp)
            <input
              className="input"
              inputMode="numeric"
              value={f.timpaanModal}
              placeholder="Kosong = pakai modal Gudang"
              onChange={(e) => {
                const v = e.currentTarget.value;
                onUbah((x) => ({ ...x, timpaanModal: v }));
              }}
            />
          </label>
          <label className="adm-field">
            Catatan
            <input
              className="input"
              value={f.timpaanCatatan}
              maxLength={500}
              onChange={(e) => {
                const v = e.currentTarget.value;
                onUbah((x) => ({ ...x, timpaanCatatan: v }));
              }}
            />
          </label>
          <label className="adm-field">
            Pengingat kedaluwarsa
            <input
              className="input"
              type="date"
              value={f.timpaanKedaluwarsa}
              onChange={(e) => {
                const v = e.currentTarget.value;
                onUbah((x) => ({ ...x, timpaanKedaluwarsa: v }));
              }}
            />
          </label>
          <GalatField pesan={g("timpaan")} id={idG("timpaan")} />
        </fieldset>
      )}

      <table className="adm-tabel hrg-tabel">
        <thead>
          <tr>
            <th scope="col">Level</th>
            <th scope="col">Isian</th>
            <th scope="col">Hasil</th>
          </tr>
        </thead>
        <tbody>
          {LEVEL_HARGA.map((l) => {
            const c = s.sel[l];
            const isi = f.sel[l];
            const pesan = g(l);
            return (
              <tr key={l}>
                <th scope="row" data-label="Level">
                  {LABEL_LEVEL[l]}
                  {!levelAktif.includes(l) && <span className="adm-catatan"> (belum aktif)</span>}
                </th>
                <td data-label="Isian">
                  <div className="hrg-isian">
                    <select
                      className="input hrg-mode"
                      aria-label={`Jenis isian ${LABEL_LEVEL[l]}`}
                      value={isi.mode}
                      onChange={(e) => {
                        const v = e.currentTarget.value === "PERSEN" ? "PERSEN" : "RUPIAH";
                        onUbah((x) => ({ ...x, sel: { ...x.sel, [l]: { ...x.sel[l], mode: v } } }));
                      }}
                    >
                      <option value="RUPIAH">Rp</option>
                      <option value="PERSEN">% margin</option>
                    </select>
                    <input
                      className="input"
                      inputMode="decimal"
                      aria-label={`Nilai ${LABEL_LEVEL[l]}`}
                      placeholder="Kosong"
                      value={isi.teks}
                      aria-invalid={pesan ? true : undefined}
                      aria-describedby={pesan ? idG(l) : undefined}
                      onChange={(e) => {
                        const v = e.currentTarget.value;
                        onUbah((x) => ({ ...x, sel: { ...x.sel, [l]: { ...x.sel[l], teks: v } } }));
                      }}
                    />
                  </div>
                  <GalatField pesan={pesan} id={idG(l)} />
                </td>
                <td data-label="Hasil">
                  {c.hargaTerhitung === null ? (
                    <span className="adm-catatan">—</span>
                  ) : (
                    <span className={c.valid ? "" : "hrg-tidak-valid"}>
                      {rupiah(c.hargaTerhitung)}
                      <span className="adm-catatan">
                        {" "}
                        · margin {rupiah(c.margin)} · markup {persenDariBp(c.markupBp)}
                      </span>
                    </span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="hrg-kartu-detail">
        <span className="adm-catatan">Kartu & detail produk: </span>
        {s.tampilan ? (
          <>
            {rupiah(s.tampilan.hargaSatuan)}
            {s.tampilan.hargaBelanjaBareng !== null && (
              <>
                {" "}
                · Harga Belanja Bareng {rupiah(s.tampilan.hargaBelanjaBareng)}
                {s.hematGrupRp !== null && s.hematGrupRp > 0 && (
                  <span className="adm-catatan"> (hemat {rupiah(s.hematGrupRp)}/satuan)</span>
                )}
              </>
            )}
          </>
        ) : (
          <span>tidak tampil</span>
        )}
      </p>
    </article>
  );
}

function RingkasPratinjau({ p }: { p: Pratinjau }) {
  const daftar = (judul: string, isi: string[]) =>
    isi.length > 0 && (
      <div>
        <h3 className="hrg-subjudul">{judul}</h3>
        <ul className="hrg-daftar">
          {isi.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      </div>
    );
  return (
    <div className="l-stack">
      <p>
        Hasil pratinjau: <LencanaStatus status={p.hasil.status} /> · {p.hasil.ringkas.tayang} dari{" "}
        {p.hasil.ringkas.satuan} satuan tayang.
      </p>
      {p.galat.length > 0 && (
        <p className="adm-galat" role="alert">
          {p.galat.length} isian ditolak (lihat tanda merah).
        </p>
      )}
      {p.perubahanTayang.length > 0 && (
        <div className="adm-peringatan">
          {daftar(
            "Status tayang berubah",
            p.perubahanTayang.map(
              (t) => `${t.label}: ${t.ke ? "mulai tayang" : "berhenti tayang"}`,
            ),
          )}
        </div>
      )}
      {p.peringatan.length > 0 && (
        <div className="adm-peringatan">
          {daftar(
            "Peringatan (wajib dikonfirmasi)",
            p.peringatan.map((x) => x.pesan),
          )}
        </div>
      )}
      {p.dampakPromo.length > 0 && (
        <div className="adm-peringatan">
          {daftar(
            "Dampak ke diskon aktif",
            p.dampakPromo.map(
              (x) =>
                `${x.namaAturan}: potongan ${x.status === "TERBLOKIR" ? "terblokir" : "dibatasi"} pagar modal (${x.level === "SATUAN" ? "Harga Satuan" : "Belanja Bareng"})`,
            ),
          )}
        </div>
      )}
      {p.info.length > 0 &&
        daftar(
          "Info",
          p.info.map((x) => x.pesan),
        )}
    </div>
  );
}
