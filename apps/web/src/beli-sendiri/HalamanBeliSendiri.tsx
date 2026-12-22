// Layar "Beli sendiri" (F-27, T-051): pesanan individu dari keranjang lokal, ambil di drop point zona terpilih.
// Semua nominal dari server (pratinjau). Opsi "Bayar di tempat" hanya tampil bila server menyatakan COD
// tersedia untuk pesanan ini; server mengulang semua cek saat pesanan dibuat. Alamat rumah belum bisa diisi dari
// web, sehingga COD (hanya antar rumah, K-59) belum bisa dipilih dari layar ini — catatan alasannya tampil untuk
// akun yang layak.
import { useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { GalatGrup } from "../grup/api";
import { ID_PITA_OFFLINE, useOnline } from "../jaringan/online";
import { useKeranjang } from "../keranjang/simpanan";
import { tujuanBilaBelumMasuk } from "../masuk/tujuan";
import { tanggalSlot, jamSlot } from "../pesanan/teks";
import { rupiah } from "../tagihan/format";
import { useZonaTerpilih } from "../zona/simpanan";
import { apiBeliSendiri, type MetodeBayar, type PesananIndividu } from "./api";
import {
  barisDariKeranjang,
  catatanCod,
  kunciBaru,
  kunciPerluDiganti,
  metodeSah,
  namaBarangBermasalah,
  sisaKeranjang,
  opsiMetode,
  T_BELI_SENDIRI as T,
  tujuanSetelahTerbit,
} from "./logika";
import "../checkout/checkout.css";

export function HalamanBeliSendiri() {
  const zona = useZonaTerpilih();
  const online = useOnline();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [keranjang, ubahKeranjang] = useKeranjang(zona?.zonaKode ?? null);
  const baris = barisDariKeranjang(keranjang.item);
  const tujuan = zona
    ? ({ jenis: "DROP_POINT", dropPointKode: zona.dropPointKode } as const)
    : null;
  const idJadwal = useId();
  const idMetode = useId();

  const q = useQuery({
    queryKey: ["beli-sendiri", tujuan?.dropPointKode ?? null, JSON.stringify(baris)],
    queryFn: () =>
      apiBeliSendiri.pratinjau(baris, tujuan ?? { jenis: "DROP_POINT", dropPointKode: "" }),
    enabled: tujuan !== null && baris.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const p = q.data;
  const opsi = p ? opsiMetode(p, rupiah) : [];
  const [metodePilih, setMetode] = useState<MetodeBayar | null>(null);
  const metode = metodeSah(metodePilih, opsi);
  const [slotPilih, setSlot] = useState<string | null>(null);
  const slotId = p?.slot.some((s) => s.id === slotPilih) ? slotPilih : (p?.slot[0]?.id ?? null);
  const [pakaiSaldo, setPakaiSaldo] = useState(false);
  // Satu kunci per percobaan; dibuat ulang hanya setelah server menolak (isi berubah).
  const [kunci, setKunci] = useState(() => kunciBaru());
  const [selesai, setSelesai] = useState<PesananIndividu | null>(null);
  const [pesanGalat, setPesanGalat] = useState<string | null>(null);

  const buat = useMutation({
    mutationFn: async (dipesan: typeof baris) => {
      if (!p?.rincian || !tujuan || !slotId || !metode) throw new Error("belum siap");
      return apiBeliSendiri.terbit({
        baris: dipesan,
        tujuan,
        slotId,
        metode,
        pakaiSaldo: pakaiSaldo && p.saldo.tersediaRp > 0,
        totalDilihatRp: p.rincian.totalRp,
        kunciIdempotensi: kunci,
      });
    },
    onSuccess: (h, dipesan) => {
      // Barang yang sudah dipesan keluar dari keranjang lokal (mencegah pesanan ganda tanpa sengaja).
      ubahKeranjang((k) => sisaKeranjang(k, dipesan));
      const ke = tujuanSetelahTerbit(h.pesanan);
      if (ke) {
        void navigate(ke);
        return;
      }
      setSelesai(h.pesanan);
    },
    onError: (e) => {
      const status = e instanceof GalatGrup ? e.status : 0;
      // Kunci tetap pada jaringan putus / 5xx / 429: ulang mengembalikan pesanan yang mungkin sudah dibuat.
      if (kunciPerluDiganti(status)) {
        setKunci(kunciBaru());
        // Slot tutup / harga berubah / stok → pratinjau dimuat ulang (slot yang tutup hilang dari daftar).
        void q.refetch();
      }
      if (e instanceof GalatGrup && e.kode === "CHECKOUT_BERUBAH") {
        setPesanGalat(T.berubah);
        return;
      }
      const nama =
        e instanceof GalatGrup
          ? namaBarangBermasalah(
              e.rincian?.["satuanJualIds"] as string[] | undefined,
              keranjang.item,
            )
          : null;
      const dasar = e instanceof GalatGrup ? e.message : "Terjadi gangguan. Coba lagi.";
      setPesanGalat(nama ? `${dasar} ${T.barangBermasalah(nama)}` : dasar);
    },
  });

  if (selesai) {
    return (
      <section className="checkout l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judul}</h1>
        <p role="status" className="card">
          {selesai.status === "LUNAS"
            ? T.lunasDibuat(selesai.nomor)
            : T.codDibuat(selesai.nomor, rupiah(selesai.sisaBayarRp))}
        </p>
        <Link to="/pesanan" className="btn btn--primary btn--block">
          {T.lihatPesanan}
        </Link>
        <Link to="/keranjang" className="btn btn--secondary btn--block">
          {T.kembaliKeranjang}
        </Link>
      </section>
    );
  }
  const statusGalat =
    (q.error instanceof GalatGrup ? q.error.status : null) ??
    (buat.error instanceof GalatGrup ? buat.error.status : null);
  const keMasuk = tujuanBilaBelumMasuk(statusGalat, pathname);
  if (keMasuk) return <Navigate to={keMasuk} replace />;

  if (!zona) {
    return (
      <section className="checkout l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judul}</h1>
        <p>{T.zonaBelum}</p>
        <Link to="/zona" className="btn btn--primary btn--block">
          Pilih zona
        </Link>
      </section>
    );
  }
  if (baris.length === 0) {
    return (
      <section className="checkout l-stack" aria-labelledby="judul-halaman">
        <h1 id="judul-halaman">{T.judul}</h1>
        <p>{T.kosong}</p>
        <Link to="/" className="btn btn--primary btn--block">
          Mulai belanja
        </Link>
      </section>
    );
  }
  const bolehBuat =
    online && p?.rincian != null && slotId !== null && metode !== null && !buat.isPending;
  const codCatatan = p ? catatanCod(p) : null;

  return (
    <section className="checkout l-stack" aria-labelledby="judul-halaman" aria-busy={q.isFetching}>
      <h1 id="judul-halaman">{T.judul}</h1>
      <p>{T.pengantar}</p>
      {q.isError && (
        <p role="alert">{q.error instanceof GalatGrup ? q.error.message : "Terjadi gangguan."}</p>
      )}
      {p?.masalah && (
        <div role="alert" className="l-stack l-stack--sm">
          <p>
            {p.masalah.pesan}{" "}
            {(() => {
              const nama = namaBarangBermasalah(p.masalah.rincian?.satuanJualIds, keranjang.item);
              return nama ? T.barangBermasalah(nama) : null;
            })()}
          </p>
          <Link to="/keranjang">{T.keKeranjang}</Link>
        </div>
      )}

      {p?.rincian && (
        <section className="card l-stack" aria-labelledby="judul-barang">
          <h2 id="judul-barang">{T.barang}</h2>
          <ul className="l-stack l-stack--sm">
            {p.rincian.baris.map((b) => (
              <li key={b.satuanJualId}>
                {b.nama} — {b.qty} × {rupiah(b.hargaRp)} = {rupiah(b.subtotalRp)}
              </li>
            ))}
          </ul>
          <dl>
            <dt>{T.subtotal}</dt>
            <dd>{rupiah(p.rincian.subtotalBarangRp)}</dd>
            <dt>{T.ongkir}</dt>
            <dd>{rupiah(p.rincian.ongkirRp)}</dd>
            <dt>{T.total}</dt>
            <dd>
              <strong>{rupiah(p.rincian.totalRp)}</strong>
            </dd>
          </dl>
        </section>
      )}

      {p && (
        <fieldset
          className="card l-stack"
          aria-describedby={p.slot.length === 0 ? idJadwal : undefined}
        >
          <legend>{T.jadwal}</legend>
          {p.slot.length === 0 ? (
            <p id={idJadwal}>{T.tanpaJadwal}</p>
          ) : (
            p.slot.map((s) => (
              <label key={s.id}>
                <input
                  type="radio"
                  name="slot"
                  checked={slotId === s.id}
                  onChange={() => {
                    setSlot(s.id);
                  }}
                />{" "}
                {tanggalSlot(s.tanggal)} · {jamSlot(s.mulai, s.selesai)} WIB
              </label>
            ))
          )}
        </fieldset>
      )}

      {p && (
        <fieldset className="card l-stack" aria-describedby={idMetode}>
          <legend>{T.metode}</legend>
          {opsi.length === 0 && <p>{T.xenditTidakTersedia}</p>}
          {opsi.map((o) => (
            <label key={o.metode}>
              <input
                type="radio"
                name="metode"
                checked={metode === o.metode}
                onChange={() => {
                  setMetode(o.metode);
                }}
              />{" "}
              <strong>{o.label}</strong>
              <br />
              <span>{o.keterangan}</span>
            </label>
          ))}
          <p id={idMetode}>{codCatatan ?? ""}</p>
          {p.saldo.tersediaRp > 0 && (
            <label>
              <input
                type="checkbox"
                checked={pakaiSaldo}
                onChange={(e) => {
                  setPakaiSaldo(e.target.checked);
                }}
              />{" "}
              {T.pakaiSaldo} ({rupiah(p.saldo.tersediaRp)})
            </label>
          )}
        </fieldset>
      )}

      {pesanGalat && <p role="alert">{pesanGalat}</p>}
      <button
        type="button"
        className="btn btn--primary btn--block"
        disabled={!bolehBuat}
        aria-describedby={online ? undefined : ID_PITA_OFFLINE}
        onClick={() => {
          setPesanGalat(null);
          buat.mutate(baris);
        }}
      >
        {buat.isPending ? T.membuat : T.buat}
      </button>
    </section>
  );
}
