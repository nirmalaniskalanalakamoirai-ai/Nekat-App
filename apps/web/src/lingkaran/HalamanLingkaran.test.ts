// T-076: render statis halaman Lingkaran (react-dom/server) dengan cache TanStack Query terisi (pola
// HalamanCheckout.test.ts). Data FIKTIF. Memeriksa: samaran saja, calon tanpa daftar anggota, teks persetujuan,
// akun beku, undangan per keadaan, dan flag mati (404) menyembunyikan pintu masuk.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import { GalatGrup } from "../grup/api";
import type { DaftarLingkaran, DetailLingkaran, Undangan } from "./api";
import { HalamanDetailLingkaran } from "./HalamanDetailLingkaran";
import { HalamanUndangan } from "./HalamanUndangan";
import { KartuSimpanLingkaran } from "./KartuSimpanLingkaran";
import { KUNCI_DAFTAR_LINGKARAN, KUNCI_UNDANGAN, kunciDetail } from "./kueri";

const ID = "11111111-1111-4111-8111-111111111111";
const DAFTAR: DaftarLingkaran = { dimiliki: [], anggota: [], ditolak: [] };

function render(el: ReactElement, path: string, isi: (qc: QueryClient) => void): string {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  isi(qc);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(
        MemoryRouter,
        { initialEntries: [path] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: "/lingkaran/:id", element: el }),
          createElement(Route, { path: "/undangan", element: el }),
          createElement(Route, { path: "/g/:kode", element: el }),
        ),
      ),
    ),
  );
}

const detail = (d: DetailLingkaran) =>
  render(createElement(HalamanDetailLingkaran), `/lingkaran/${ID}`, (qc) => {
    qc.setQueryData(kunciDetail(ID), d);
  });

const penuh = {
  jenis: "PENUH" as const,
  id: ID,
  nama: "Lingkaran A***",
  samaranPemilik: "A***",
  anggota: ["B***", "C***"],
  jumlahAnggota: 2,
};

describe("HalamanDetailLingkaran", () => {
  it("pemilik: ubah nama, daftar samaran, Belanja Bareng lagi, Keluar", () => {
    const h = detail({
      ...penuh,
      peranSaya: "PEMILIK",
      bisaBelanjaLagi: true,
      alasanTidakBisa: null,
    });
    expect(h).toContain("Lingkaran A***");
    expect(h).toContain("Ubah nama");
    expect(h).toContain("B***");
    expect(h).toContain("Belanja Bareng lagi");
    expect(h).toContain(">Keluar<");
    expect(h).not.toMatch(/aria-disabled="true"[^>]*>Belanja Bareng lagi/);
  });
  it("pemilik beku: tombol aksi nonaktif dengan pesan CS, keluar tetap ada", () => {
    const h = detail({
      ...penuh,
      peranSaya: "PEMILIK",
      bisaBelanjaLagi: false,
      alasanTidakBisa: "AKUN_DIBEKUKAN",
    });
    expect(h).toContain("Akunmu sedang dibekukan, hubungi CS.");
    expect(h).toMatch(/aria-disabled="true"[^>]*>Belanja Bareng lagi/);
    expect(h).toMatch(/aria-disabled="true"[^>]*>Ubah nama/);
    expect(h).toContain(">Keluar<");
  });
  it("anggota: daftar samaran + keluar, tanpa Belanja Bareng lagi / ubah nama", () => {
    const h = detail({
      ...penuh,
      peranSaya: "ANGGOTA",
      bisaBelanjaLagi: false,
      alasanTidakBisa: "BUKAN_PEMILIK",
    });
    expect(h).toContain("C***");
    expect(h).toContain("Keluar dari lingkaran");
    expect(h).not.toContain("Belanja Bareng lagi");
    expect(h).not.toContain("Ubah nama");
  });
  it("calon: nama, samaran pemilik, jumlah, teks persetujuan + Gabung, TANPA daftar anggota", () => {
    const h = detail({
      jenis: "CALON",
      id: ID,
      nama: "Blok C",
      samaranPemilik: "A***",
      jumlahAnggota: 4,
    });
    expect(h).toContain("Lingkaran Blok C");
    expect(h).toContain("A***");
    expect(h).toContain("4 anggota");
    expect(h).toContain("hitung dari zona belanja terakhirmu");
    expect(h).toContain(">Gabung<");
    expect(h).not.toContain("Anggota lingkaran");
  });
});

describe("HalamanUndangan", () => {
  const slot = {
    id: "s",
    tanggal: "2027-01-03",
    mulai: "09:00:00",
    selesai: "12:00:00",
    cutOffPada: "2027-01-02T03:00:00.000Z",
  };
  const u = (id: string, keadaan: Undangan["keadaan"], lingkaran: Undangan["lingkaran"]) => ({
    id,
    lingkaran,
    grup: { kode: "ABCDEF", pathLink: "/g/ABCDEF", slot, jamTutup: slot.cutOffPada },
    keadaan,
  });
  const halaman = (daftar: Undangan[]) =>
    render(createElement(HalamanUndangan), "/undangan", (qc) => {
      qc.setQueryData(KUNCI_UNDANGAN, daftar);
    });

  it("kosong", () => {
    expect(halaman([])).toContain("Belum ada undangan");
  });
  it("tiap keadaan", () => {
    const h = halaman([
      u("1", "BARU", { nama: "Lingkaran A***", samaranPemilik: "A***" }),
      u("2", "DITERIMA", { nama: "Blok C", samaranPemilik: "B***" }),
      u("3", "KEDALUWARSA", null),
      u("4", "BENTROK_SLOT", { nama: "Blok D", samaranPemilik: "D***" }),
    ]);
    expect(h).toContain("Lihat grup");
    expect(h).toContain("Tolak");
    expect(h).toContain("Kamu sudah ikut");
    expect(h).toContain("Buka grup");
    expect(h).toContain("Undangan ini sudah tidak berlaku");
    expect(h).toContain("Lingkaran ini sudah tidak aktif.");
    expect(h).toContain("Kamu sudah ikut grup lain di jadwal ini");
    expect(h).toContain('href="/g/ABCDEF"');
  });
});

describe("KartuSimpanLingkaran", () => {
  const kartu = (o: { host: boolean; status: string; fitur: "AKTIF" | "MATI" }) =>
    render(
      createElement(KartuSimpanLingkaran, {
        kode: "ABCDEF",
        statusGrup: o.status,
        host: o.host,
        samaranSaya: "A***",
      }),
      "/g/ABCDEF",
      (qc) => {
        if (o.fitur === "AKTIF") qc.setQueryData(KUNCI_DAFTAR_LINGKARAN, DAFTAR);
        else {
          qc.getQueryCache()
            .build(qc, { queryKey: KUNCI_DAFTAR_LINGKARAN })
            .setState({
              status: "error",
              error: new GalatGrup(404, "FITUR_NONAKTIF", "Fitur ini belum tersedia."),
              fetchStatus: "idle",
            });
        }
      },
    );

  it("host grup berhasil + flag aktif → tombol & isian nama opsional", () => {
    const h = kartu({ host: true, status: "HARGA_TERKUNCI", fitur: "AKTIF" });
    expect(h).toContain("Simpan sebagai Lingkaran");
    expect(h).toContain('placeholder="Lingkaran A***"');
  });
  it("flag mati / bukan host / grup belum berhasil → tidak dirender", () => {
    expect(kartu({ host: true, status: "HARGA_TERKUNCI", fitur: "MATI" })).toBe("");
    expect(kartu({ host: false, status: "HARGA_TERKUNCI", fitur: "AKTIF" })).toBe("");
    expect(kartu({ host: true, status: "AKTIF", fitur: "AKTIF" })).toBe("");
  });
});
