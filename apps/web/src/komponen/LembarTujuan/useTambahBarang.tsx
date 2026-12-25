// Hook tombol tambah (T-064; U-03 / DP-04): memutuskan tujuan barang (keranjang biasa / grup / lembar
// "Masukkan ke mana?"), menjalankan PUT ke grup, dan mengumumkan hasilnya. Dipakai katalog (tombol "+"
// kartu) dan detail ("Belanja Bareng"). Logika keputusan murni ada di `grup/tambah.ts`.
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { GalatGrup, type GrupSaya } from "../../grup/api";
import { pathGrup } from "../../grup/kode";
import { segarkanGrupSaya } from "../../grup/sesi";
import {
  bacaPilihanSesi,
  grupSudahTutup,
  opsiAwal,
  simpanPilihanSesi,
  tambahSatuKeGrup,
  tujuanTambah,
  type PilihanTambah,
} from "../../grup/tambah";
import { TEKS } from "../../teks/id";
import type { useSnackbar } from "../Snackbar/Snackbar";
import { bukaLembarTujuan, LembarTujuan } from "./LembarTujuan";

export interface BarangTambah {
  readonly satuanJualId: string;
  readonly nama: string;
}

interface Tertunda {
  readonly barang: BarangTambah;
  /** Tambah ke keranjang biasa (keranjang sementara per zona) dengan pesan milik pemanggil. */
  readonly keKeranjang: () => void;
}

export interface TambahBarang {
  /** Tombol tambah ditekan. `keKeranjang` = jalur keranjang biasa milik halaman. */
  readonly tambah: (barang: BarangTambah, keKeranjang: () => void) => void;
  /** Satuan yang sedang dikirim ke grup (tombol dinonaktifkan sementara); null = tidak ada. */
  readonly sibuk: string | null;
  readonly lembar: ReactNode;
}

export function useTambahBarang(
  grup: readonly GrupSaya[],
  sekarangMs: number,
  snack: Pick<ReturnType<typeof useSnackbar>, "tampilkan" | "umumkan">,
): TambahBarang {
  const qc = useQueryClient();
  const refLembar = useRef<HTMLDialogElement>(null);
  const tertunda = useRef<Tertunda | null>(null);
  const [awal, setAwal] = useState<string | null>(null);
  const [sibuk, setSibuk] = useState<string | null>(null);

  const keGrup = async (kode: string, t: Tertunda) => {
    setSibuk(t.barang.satuanJualId);
    let katalogBerubah = true;
    try {
      const { qty: n, syaratBerubah } = await tambahSatuKeGrup(kode, t.barang.satuanJualId);
      katalogBerubah = syaratBerubah;
      snack.umumkan(TEKS.masukKeGrupmuLive(t.barang.nama, n));
      snack.tampilkan({
        pesan: TEKS.masukKeGrupmu,
        aksi: { label: TEKS.lihatGrup, ke: pathGrup(kode) },
      });
      void qc.invalidateQueries({ queryKey: ["grup", kode] });
    } catch (e) {
      if (grupSudahTutup(e)) {
        // U-03: grup bertagihan bukan tujuan → keranjang biasa + penjelasan.
        t.keKeranjang();
        snack.umumkan(TEKS.tagihanGrupTerbit);
        snack.tampilkan({
          pesan: TEKS.tagihanGrupTerbit,
          aksi: { label: TEKS.keranjangJudul, ke: "/keranjang" },
        });
      } else {
        // Pesan server grup sudah berbahasa Indonesia & aman ditampilkan (stok habis, akun beku, …).
        const pesan = e instanceof GalatGrup ? e.message : TEKS.gagalMasukGrup;
        snack.umumkan(pesan);
        snack.tampilkan({ pesan });
      }
    } finally {
      setSibuk(null);
      // Pita grup selalu dimuat ulang; harga per sesi (KP-01) hanya bila `syarat.terpenuhi` berubah
      // (atau tidak bisa dipastikan, mis. galat).
      void segarkanGrupSaya(qc, { katalog: katalogBerubah });
    }
  };

  const tambah = (barang: BarangTambah, keKeranjang: () => void) => {
    const t = tujuanTambah(grup);
    if (t.jenis === "KERANJANG") {
      keKeranjang();
      return;
    }
    if (t.jenis === "GRUP") {
      void keGrup(t.kode, { barang, keKeranjang });
      return;
    }
    tertunda.current = { barang, keKeranjang };
    const tersimpan = bacaPilihanSesi();
    const a = opsiAwal(t.grup, tersimpan);
    setAwal(tersimpan === null ? null : a);
    bukaLembarTujuan(refLembar.current, a);
  };

  const onPilih = (p: PilihanTambah) => {
    simpanPilihanSesi(p);
    setAwal(null);
    const t = tertunda.current;
    tertunda.current = null;
    if (!t) return;
    if (p.jenis === "GRUP") void keGrup(p.kode, t);
    else t.keKeranjang();
  };

  return {
    tambah,
    sibuk,
    lembar: (
      <LembarTujuan
        refDialog={refLembar}
        grup={grup}
        sekarangMs={sekarangMs}
        awal={awal}
        onPilih={onPilih}
      />
    ),
  };
}
