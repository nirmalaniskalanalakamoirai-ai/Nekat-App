// Layar Buat Grup — /grup/baru (T-033c, T-007 H-04 "Layar Buat Grup"). Slot dari
// GET /api/grup/slot-kirim?zona= (hanya slot yang masih boleh dipakai), tempat ambil = drop point zona
// (bawaan pusat zona, CK-01) lewat `dropPointKode` (LG-01). Setelah dibuat → H-05 untuk mengajak tetangga.
// T-064 (CU-07 / U-03): satuan terpilih di detail produk ikut masuk ke grup baru (PUT qty 1) setelah dibuat;
// gagal menambah tidak membatalkan grup; H-05 menampilkan catatan "barang tadi gagal dimasukkan" (state
// `barangGagal`) dengan tautan kembali ke produk.
// Ditunda: nama grup (LG-04, Fase 1 tanpa nama), antar ke rumah (API alamat).
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { useOnline } from "../jaringan/online";
import { PilihanKartu } from "../komponen/PilihanKartu/PilihanKartu";
import { linkPersetujuan } from "../legal/tujuan";
import { linkMasuk } from "../masuk/tujuan";
import { ambilDaftarZona } from "../zona/api";
import { useZonaTerpilih } from "../zona/simpanan";
import { apiGrup, GalatGrup, mintaGrup, type BacaGrup } from "./api";
import { PATH_BUAT_GRUP, pathApiGrup, pathGrup } from "./kode";
import { hariRelatif, jamSlot, jamWibDariIso, tanggalWib } from "./link";
import { PilihDropPoint } from "./PilihDropPoint";
import { KUNCI_GRUP_SAYA, segarkanGrupSaya } from "./sesi";
import {
  akunTidakAktif,
  PESAN_AKUN_TIDAK_AKTIF,
  pesanGalatAksi,
  type PesanGalatAksi,
} from "./tampilan";
import {
  kodeTerpilih,
  opsiDropPoint,
  produkAsal,
  satuanAsal,
  slotTerpilih,
  tandaiSlot,
  tujuanDropPoint,
  type SlotPilihan,
} from "./tujuan";
import "./grup.css";

function teksSlot(s: SlotPilihan["slot"], sekarang: number): string {
  return `${hariRelatif(s.tanggal, sekarang)} ${jamSlot(s.mulai)}–${jamSlot(s.selesai)} WIB`;
}

function teksTutup(iso: string, sekarang: number): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  return `Grup tutup ${hariRelatif(tanggalWib(t), sekarang)} ${jamWibDariIso(iso)} WIB`;
}

export function HalamanBuatGrup() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const lokasi = useLocation();
  const dariProduk = produkAsal(lokasi.state);
  const satuanIkut = satuanAsal(lokasi.state);
  const online = useOnline();
  const zona = useZonaTerpilih();
  const [pilihSlot, setPilihSlot] = useState<string | null>(null);
  const [pilihDp, setPilihDp] = useState<string | null>(null);
  const [pesan, setPesan] = useState<PesanGalatAksi | null>(null);
  const [dibukaMs] = useState(() => Date.now());

  const slotQ = useQuery({
    queryKey: ["grup", "slot", zona?.zonaKode ?? ""],
    queryFn: () => apiGrup.slotKirim(zona?.zonaKode ?? ""),
    enabled: zona !== null,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const grupQ = useQuery({ queryKey: KUNCI_GRUP_SAYA, queryFn: apiGrup.saya, staleTime: 30_000 });
  const zonaQ = useQuery({
    queryKey: ["zona"],
    queryFn: ambilDaftarZona,
    enabled: zona !== null,
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const buat = useMutation({
    mutationFn: async (v: { slotId: string; kodeDp: string }) => {
      const t = tujuanDropPoint(v.kodeDp);
      if (!t) throw new GalatGrup(422, "TUJUAN_TIDAK_VALID", "Pilih tempat ambil dulu.");
      const k = await apiGrup.buat(v.slotId, t);
      if (satuanIkut !== null) {
        try {
          await mintaGrup<unknown>(
            "PUT",
            pathApiGrup(k.grup.kode, `/keranjang/${encodeURIComponent(satuanIkut)}`),
            { qty: 1 },
          );
          // Keranjang grup di cache berubah: H-05 memuat ulang dari server.
          return { k, barangIkut: true };
        } catch {
          return { k, barangIkut: false };
        }
      }
      return { k, barangIkut: false };
    },
    onMutate: () => {
      setPesan(null);
    },
    onSuccess: ({ k, barangIkut }) => {
      if (barangIkut) void qc.invalidateQueries({ queryKey: ["grup", k.grup.kode] });
      else qc.setQueryData<BacaGrup>(["grup", k.grup.kode], { ...k, jenis: "ANGGOTA" });
      void segarkanGrupSaya(qc);
      // Barang dari detail gagal masuk → H-05 menampilkan catatan khusus (bukan diam).
      const barangGagal = satuanIkut !== null && !barangIkut;
      void navigate(
        pathGrup(k.grup.kode),
        dariProduk ? { state: { dariProduk, barangGagal } } : undefined,
      );
    },
    onError: (e) => {
      const g =
        e instanceof GalatGrup
          ? { status: e.status, kode: e.kode, pesan: e.message, cobaLagiDetik: e.cobaLagiDetik }
          : {
              status: 500,
              kode: "INTERNAL",
              pesan: "Terjadi gangguan. Coba lagi.",
              cobaLagiDetik: null,
            };
      setPesan(
        g.kode === "SUDAH_PUNYA_GRUP_DI_SLOT"
          ? { pesan: "Kamu sudah punya grup di jadwal ini. Pilih jadwal lain.", aksi: null }
          : pesanGalatAksi(g),
      );
      if (g.kode === "SLOT_DITUTUP" || g.kode === "SLOT_TERLALU_DEKAT_CUTOFF") void slotQ.refetch();
    },
  });

  const asal = PATH_BUAT_GRUP;
  const sekarang = slotQ.dataUpdatedAt || dibukaMs;

  if (!zona) {
    return (
      <Kerangka>
        <div className="card l-stack l-stack--sm">
          <p>Pilih zonamu dulu supaya kami tahu jadwal kirim dan tempat ambil terdekat.</p>
          <Link
            to={`/zona?kembali=${encodeURIComponent(asal)}`}
            className="btn btn--primary btn--block"
          >
            Pilih zona
          </Link>
        </div>
      </Kerangka>
    );
  }

  const g = slotQ.error instanceof GalatGrup ? slotQ.error : null;
  if (slotQ.isPending && slotQ.fetchStatus !== "idle") {
    return (
      <Kerangka sibuk>
        <div className="skeleton grup__skeleton" />
      </Kerangka>
    );
  }
  if (!online && !slotQ.data) {
    return (
      <Kerangka>
        <p role="alert">Gagal terhubung. Periksa sinyal lalu coba lagi.</p>
      </Kerangka>
    );
  }
  if (slotQ.isError) {
    if (g?.status === 401) {
      return (
        <Kerangka>
          <div className="card l-stack l-stack--sm">
            <p>Masuk dengan nomor WhatsApp untuk membuat grup.</p>
            <Link to={linkMasuk(asal)} className="btn btn--primary btn--block">
              Masuk untuk buat grup
            </Link>
          </div>
        </Kerangka>
      );
    }
    const isi =
      g && akunTidakAktif(g.kode)
        ? (PESAN_AKUN_TIDAK_AKTIF[g.kode] ?? g.message)
        : g?.status === 404
          ? "Zona ini belum melayani Belanja Bareng. Pilih zona lain."
          : (g?.message ?? "Terjadi gangguan. Coba lagi.");
    return (
      <Kerangka>
        <div className="card l-stack l-stack--sm" role="alert">
          <p>{isi}</p>
          {g?.status === 404 ? (
            <Link
              to={`/zona?kembali=${encodeURIComponent(asal)}`}
              className="btn btn--secondary btn--block"
            >
              Pilih zona
            </Link>
          ) : g && akunTidakAktif(g.kode) ? null : (
            <button
              type="button"
              className="btn btn--secondary btn--block"
              onClick={() => void slotQ.refetch()}
              disabled={slotQ.isFetching}
            >
              Coba lagi
            </button>
          )}
        </div>
      </Kerangka>
    );
  }

  const daftar = tandaiSlot(slotQ.data ?? [], grupQ.data);
  const idSlot = slotTerpilih(daftar, pilihSlot);
  const slot = daftar.find((s) => s.slot.id === idSlot) ?? null;
  const opsiDp = opsiDropPoint(zonaQ.data?.zona, zona);
  const kodeDp = kodeTerpilih(opsiDp, pilihDp);
  const bolehBuat = slot !== null && slot.kodeGrupSaya === null && kodeDp !== null && online;
  const alasanTidakBoleh = !online
    ? "Sedang offline. Membuat grup butuh sinyal."
    : slot === null
      ? "Belum ada jadwal kirim yang bisa dipilih."
      : slot.kodeGrupSaya !== null
        ? "Kamu sudah punya grup di jadwal ini. Pilih jadwal lain."
        : kodeDp === null
          ? "Pilih tempat ambil dulu."
          : null;
  const mati = !bolehBuat || buat.isPending;

  return (
    <Kerangka>
      <p className="grup__catatan">Grup per keranjang, boleh beda barang.</p>

      {daftar.length === 0 ? (
        <div className="card l-stack l-stack--sm" role="status">
          <p>Belum ada jadwal kirim yang bisa dipilih di zonamu. Coba lagi nanti.</p>
        </div>
      ) : (
        <div className="card">
          <PilihanKartu
            legend="Jadwal kirim"
            opsi={daftar.map((s) => ({
              nilai: s.slot.id,
              judul: teksSlot(s.slot, sekarang),
              keterangan:
                s.kodeGrupSaya !== null
                  ? "Kamu sudah punya grup di jadwal ini"
                  : teksTutup(s.slot.cutOffPada, sekarang),
            }))}
            terpilih={idSlot}
            onPilih={setPilihSlot}
            nonaktif={buat.isPending}
          />
          {slot?.kodeGrupSaya && (
            <Link to={pathGrup(slot.kodeGrupSaya)} className="btn btn--secondary btn--block">
              Buka grupmu di jadwal ini
            </Link>
          )}
        </div>
      )}

      {opsiDp.opsi.length > 0 && (
        <div className="card">
          <PilihDropPoint
            o={opsiDp}
            terpilih={kodeDp}
            onPilih={setPilihDp}
            nonaktif={buat.isPending}
            catatan="Tiap orang bisa pilih sendiri di checkout."
          />
        </div>
      )}

      <div className="grup__netral">
        Belum bayar sekarang. Tagihan terbit setelah host menerbitkannya dan harus dibayar sebelum
        batas waktunya. Yang belum bayar dikeluarkan dari grup.
      </div>

      {pesan && (
        <div className="grup__galat l-stack l-stack--sm" role="alert">
          <p>{pesan.pesan}</p>
          {pesan.aksi === "MASUK" && (
            <Link to={linkMasuk(asal)} className="btn btn--primary btn--block">
              Masuk
            </Link>
          )}
          {pesan.aksi === "SETUJU_SK" && (
            <Link to={linkPersetujuan(asal)} className="btn btn--primary btn--block">
              Baca &amp; setujui
            </Link>
          )}
          {pesan.aksi === "PILIH_ZONA" && (
            <Link
              to={`/zona?kembali=${encodeURIComponent(asal)}`}
              className="btn btn--secondary btn--block"
            >
              Pilih zona
            </Link>
          )}
        </div>
      )}

      {alasanTidakBoleh && (
        <p id="alasan-buat-grup" className="grup__catatan" aria-live="polite">
          {alasanTidakBoleh}
        </p>
      )}
      <button
        type="button"
        className="btn btn--primary btn--block"
        aria-disabled={mati || undefined}
        aria-describedby={alasanTidakBoleh ? "alasan-buat-grup" : undefined}
        aria-busy={buat.isPending || undefined}
        onClick={() => {
          if (!mati) buat.mutate({ slotId: slot.slot.id, kodeDp });
        }}
      >
        {buat.isPending ? "Memproses…" : "Buat grup & ajak tetangga"}
      </button>
    </Kerangka>
  );
}

function Kerangka({ children, sibuk = false }: { children: ReactNode; sibuk?: boolean }) {
  return (
    <section
      className="grup l-stack"
      aria-labelledby="judul-halaman"
      aria-busy={sibuk || undefined}
    >
      <h1 id="judul-halaman">Buat grup Belanja Bareng</h1>
      {children}
    </section>
  );
}
