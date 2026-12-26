// H-09 checkout grup & layar Buat Grup (T-033c) lewat render statis (react-dom/server) dengan cache
// TanStack Query terisi, mengikuti pola Katalog.test.ts. Data FIKTIF. Lingkungan node: zona HP = null
// (snapshot server), online = true. Opsi drop point checkout diambil dari zona drop point peserta.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import { HalamanBuatGrup } from "../grup/HalamanBuatGrup";
import type { ZonaPublik } from "../zona/api";
import type { Pratinjau } from "./api";
import { pratinjauContoh, tagihanSayaContoh } from "./contoh.test-util";
import { HalamanCheckout } from "./HalamanCheckout";

const ZONA: ZonaPublik[] = [
  {
    kode: "zona-a",
    namaKelurahan: "Kelurahan A",
    dropPoint: [
      {
        kode: "dp-a-pusat",
        nama: "Toko Pusat A",
        alamatPublik: "Jl. Fiktif 1",
        jamAmbil: "08.00–20.00",
      },
      { kode: "dp-a-2", nama: "Warung A2", alamatPublik: null, jamAmbil: null },
    ],
  },
];

function render(p: Pratinjau | null, url = "/checkout/QW7RTY"): string {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  if (p) qc.setQueryData(["checkout", "QW7RTY"], p);
  qc.setQueryData(["zona"], { zona: ZONA });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(
        MemoryRouter,
        { initialEntries: [url] },
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: "/checkout/:kode",
            element: createElement(HalamanCheckout),
          }),
          createElement(Route, { path: "/grup/baru", element: createElement(HalamanBuatGrup) }),
        ),
      ),
    ),
  );
}

const sebagaiHost = (p: Pratinjau): Pratinjau => ({ ...p, grup: { ...p.grup, peranSaya: "HOST" } });

describe("HalamanCheckout (render statis)", () => {
  it("anggota: ringkasan dari server, ongkir drop point, diskon label, PPN, CTA Siap memuat total server", () => {
    const html = render(pratinjauContoh());
    expect(html).toContain("Checkout Belanja Bareng");
    expect(html).toContain("Harga Belanja Bareng berlaku");
    expect(html).toContain("Gula Fiktif 1 kg");
    expect(html).toContain("2 × Rp11.111");
    expect(html).toContain("Diskon");
    expect(html).toContain("−Rp1.111");
    expect(html).toContain("Ongkir (ambil di drop point)");
    expect(html).toContain("Harga sudah termasuk PPN");
    expect(html).toContain("Rp21.111");
    expect(html).toContain("Siap · Rp21.111");
    // Tujuan: drop point zona peserta, pusat zona ditandai; antar rumah nonaktif (API alamat belum ada).
    expect(html).toContain("Toko Pusat A");
    expect(html).toContain("Drop point pusat zona");
    expect(html).toMatch(/checked="" value="dp-a-pusat"/);
    expect(html).toMatch(/disabled="" name="[^"]+" value="__antar_rumah__"/);
    // Anggota tidak melihat pilihan host.
    expect(html).not.toContain("Siapa yang bayar?");
    expect(html).not.toContain("Terbitkan tagihan");
  });

  it("antar rumah: ongkir berlabel perkiraan + catatan tagihan final; gratis ongkir tidak memenuhi syarat", () => {
    const html = render(
      pratinjauContoh({
        tagihanSaya: tagihanSayaContoh({
          caraKirim: "ANTAR_RUMAH",
          ongkirRp: 7_777,
          totalRp: 28_888,
          gratisOngkir: {
            status: "TIDAK_MEMENUHI_SYARAT",
            alasan: [
              { kode: "MIN_BELANJA", pesan: "Belanja belum mencapai syarat gratis ongkir." },
            ],
            jalanKeluar: ["AMBIL_DI_DROP_POINT"],
          },
        }),
      }),
    );
    expect(html).toContain("Ongkir (perkiraan)");
    expect(html).toContain("Ongkir ditagih di tagihan final");
    expect(html).toContain("Belanja belum mencapai syarat gratis ongkir.");
    expect(html).toContain("Siap · Rp28.888");
  });

  it("anggota sudah Siap: total yang disetujui + Batal Siap, tanpa CTA Siap", () => {
    const html = render(
      pratinjauContoh({
        siap: { saya: true, pakaiSaldo: false, belumSiap: 0, totalDisetujuiRp: 21_111 },
      }),
    );
    expect(html).toContain("Kamu sudah Siap");
    expect(html).toContain("Total yang kamu setujui: Rp21.111");
    expect(html).toContain("Batal Siap");
    expect(html).not.toContain("Siap · Rp");
  });

  it("T-069: anggota sudah Siap melihat batas terbit otomatis (WA-06b)", () => {
    const html = render(
      pratinjauContoh({
        siap: { saya: true, pakaiSaldo: false, belumSiap: 0, totalDisetujuiRp: 21_111 },
      }),
    );
    expect(html).toMatch(
      /Bila belum terbit sampai .*19\.00 WIB, tagihan terbit otomatis pada jam itu\./,
    );
  });

  it("T-069 (N-06): host belum Siap → kartu pesanan sendiri + tombol Tandai Siap dengan batas", () => {
    const html = render(sebagaiHost(pratinjauContoh()));
    expect(html).toContain("Pesananmu sendiri");
    expect(html).toContain("Tandai Siap · Rp21.111");
    expect(html).toMatch(
      /tetap ikut bila tagihan terbit otomatis pukul .*19\.00 WIB\. Bila sampai jam itu kamu belum Siap/,
    );
    // Tombol terbitkan tetap ada (host masih bisa menerbitkan sendiri).
    expect(html).toContain("Terbitkan tagihan");
  });

  it("T-069: host sudah Siap → status Siap + teks batas WA-06b + Batal Siap", () => {
    const html = render(
      sebagaiHost(
        pratinjauContoh({
          siap: { saya: true, pakaiSaldo: false, belumSiap: 0, totalDisetujuiRp: 21_111 },
        }),
      ),
    );
    expect(html).toContain("Kamu sudah Siap");
    expect(html).toMatch(
      /Terbitkan tagihan sebelum .*19\.00 WIB\. Bila belum, tagihan terbit otomatis/,
    );
    expect(html).toContain("Batal Siap");
    expect(html).not.toContain("Tandai Siap");
  });

  it("masalah server tampil + ke grup; tanpa tagihan → tanpa CTA Siap", () => {
    const html = render(
      pratinjauContoh({
        tagihanSaya: null,
        masalah: { kode: "KURANG_AKUN", pesan: "Belum cukup anggota yang menambah barang." },
      }),
    );
    expect(html).toContain("Belum cukup anggota yang menambah barang.");
    expect(html).toContain('href="/g/QW7RTY"');
    expect(html).not.toContain("Siap · Rp");
  });

  it("host: menunggu anggota Siap → tombol terbitkan aria-disabled dengan alasan; pilihan bayar K-25", () => {
    const html = render(sebagaiHost(pratinjauContoh()));
    expect(html).toContain("Siapa yang bayar?");
    expect(html).toContain("Tiap orang bayar sendiri");
    expect(html).toContain("Saya bayar untuk semua (3 orang)");
    expect(html).toContain("Menunggu 1 anggota menekan Siap.");
    expect(html).toMatch(/aria-disabled="true"[^>]*>Terbitkan tagihan</);
  });

  it("host: semua Siap, SENDIRI tanpa saldo → tombol terbitkan aktif TANPA nominal (CK-14)", () => {
    const html = render(
      sebagaiHost(
        pratinjauContoh({
          siap: { saya: false, pakaiSaldo: false, belumSiap: 0, totalDisetujuiRp: null },
        }),
      ),
    );
    expect(html).toContain("Semua anggota yang berbelanja sudah Siap.");
    expect(html).toContain(">Terbitkan tagihan</button>");
    expect(html).not.toContain("Terbitkan tagihan · Rp");
    expect(html).not.toMatch(/aria-disabled="true"[^>]*>Terbitkan/);
  });

  it("host: semua Siap + pakai saldo tersimpan → tombol terbitkan memuat total yang disetujui", () => {
    const html = render(
      sebagaiHost(
        pratinjauContoh({
          siap: { saya: false, pakaiSaldo: true, belumSiap: 0, totalDisetujuiRp: null },
          tagihanSaya: tagihanSayaContoh({
            saldo: { tersediaRp: 5_000, dipakaiPerkiraanRp: 5_000, sisaBayarPerkiraanRp: 16_111 },
          }),
        }),
      ),
    );
    expect(html).toContain("Terbitkan tagihan · Rp21.111");
  });

  it("tempat ambil: tanpa perubahan tidak ada tombol simpan; radio tidak dinonaktifkan", () => {
    const html = render(pratinjauContoh());
    expect(html).not.toContain("Simpan tempat ambil");
    expect(html).toMatch(
      /<input type="radio" class="pilihan__radio" name="[^"]+" checked="" value="dp-a-pusat"\/>/,
    );
  });

  it("saldo tersedia: toggle Pakai Saldo NEKAT tanpa angka hitungan klien", () => {
    const html = render(
      pratinjauContoh({
        tagihanSaya: tagihanSayaContoh({
          saldo: { tersediaRp: 5_000, dipakaiPerkiraanRp: 0, sisaBayarPerkiraanRp: 21_111 },
        }),
      }),
    );
    expect(html).toContain("Pakai Saldo NEKAT");
    expect(html).toContain("Rp5.000 tersedia");
    expect(html).not.toContain("Saldo dipakai");
  });

  it("tagihan terbit: tautan ke H-10 /tagihan/:id dengan sisa bayar; anggota tanpa tagihan → dibayar host", () => {
    const terbit = (t: Pratinjau["tagihan"], peran: "HOST" | "ANGGOTA" = "ANGGOTA") =>
      pratinjauContoh({
        grup: { ...pratinjauContoh().grup, tagihanTerbit: true, peranSaya: peran },
        tagihanSaya: null,
        tagihan: t,
      });
    const html = render(
      terbit([
        {
          id: "inv-1",
          nomor: "INV-FIKTIF-1",
          status: "DITERBITKAN",
          gabungan: false,
          totalRp: 21_111,
          saldoDipakaiRp: 1_111,
          sisaBayarRp: 20_000,
          kedaluwarsaPada: "2030-01-09T12:00:00Z",
        },
      ]),
    );
    expect(html).toContain("Tagihan sudah terbit");
    expect(html).toContain('href="/tagihan/inv-1"');
    expect(html).toContain("Bayar Rp20.000");
    const kosong = render(terbit([]));
    expect(kosong).toContain("Tagihanmu dibayar oleh host.");
  });

  it("kode format salah → tidak ditemukan (API tidak dipanggil)", () => {
    expect(render(null, "/checkout/SALAH0")).toContain("Checkout tidak ditemukan");
  });
});

describe("HalamanBuatGrup (render statis)", () => {
  it("zona belum dipilih → ajakan pilih zona yang kembali ke /grup/baru", () => {
    const html = render(null, "/grup/baru");
    expect(html).toContain("Buat grup Belanja Bareng");
    expect(html).toContain('href="/zona?kembali=%2Fgrup%2Fbaru"');
  });
});
