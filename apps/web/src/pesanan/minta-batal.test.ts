// T-067 (AG-09): kartu "Jadwal kirim dipindah" di H-11 (tujuan tombol WA-16) — teks & render statis dengan cache
// TanStack Query terisi (pola HalamanCheckout.test.ts). Data FIKTIF.
import type { DetailPesanan, SlotDipindahPesanan } from "@nekat/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it } from "vitest";
import { HalamanDetailPesanan } from "./HalamanDetailPesanan";
import { teksSlotDipindah, TS } from "./teks";

const ID = "0190a000-0000-7000-8000-000000000001";
const BATAS = "2031-05-04T03:00:00.000Z"; // 10.00 WIB

const SLOT: SlotDipindahPesanan = {
  dipindahPada: "2031-05-01T03:00:00.000Z",
  batasBatalPada: BATAS,
  bisaBatal: true,
  alasanTidakBisa: null,
  danaKembaliRp: 45_000 as SlotDipindahPesanan["danaKembaliRp"],
  keSaldoHost: false,
  dibatalkanPada: null,
};

function detail(
  s: SlotDipindahPesanan | null,
  status: DetailPesanan["ringkasan"]["status"] = "DIKUNCI",
): DetailPesanan {
  return {
    ringkasan: {
      id: ID,
      kelompok: status === "BATAL" ? "BATAL" : "BERJALAN",
      status,
      peran: "ANGGOTA",
      slot: { tanggal: "2031-05-05", mulai: "09:00", selesai: "12:00", cutOffPada: BATAS },
      totalRp: null,
      kedaluwarsaPada: null,
      bergabungPada: "2031-04-28T03:00:00.000Z",
    },
    caraBayar: "SENDIRI",
    caraKirim: "DROP_POINT",
    namaDropPoint: "Warung Bu Sari",
    kodeGrup: null,
    tagihan: null,
    barang: [],
    kreditSaldoRp: 0 as DetailPesanan["kreditSaldoRp"],
    slotDipindah: s,
    langkah: [],
    waktuServer: "2031-05-02T03:00:00.000Z",
  };
}

function render(d: DetailPesanan): string {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  qc.setQueryData(["pesanan", ID], d);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(
        MemoryRouter,
        { initialEntries: [`/pesanan/${ID}`] },
        createElement(
          Routes,
          null,
          createElement(Route, {
            path: "/pesanan/:id",
            element: createElement(HalamanDetailPesanan),
          }),
        ),
      ),
    ),
  );
}

describe("teksSlotDipindah", () => {
  it("bisa batal: batas WIB + nominal untuk pembayar", () => {
    const t = teksSlotDipindah(SLOT);
    expect(t.judul).toBe("Jadwal kirim dipindah");
    expect(t.isi).toContain("Harga tidak berubah");
    expect(t.isi).toContain("sebelum 4 Mei 10.00 WIB");
    expect(t.dana).toBe("Bila dibatalkan: Rp45.000 kembali ke Poin NEKAT kamu.");
  });

  it("mode HOST: tanpa nominal, dana ke saldo host", () => {
    const t = teksSlotDipindah({ ...SLOT, danaKembaliRp: null, keSaldoHost: true });
    expect(t.dana).toBe("Bila dibatalkan: Dana bagianmu kembali ke saldo host grup.");
    expect(t.dana).not.toMatch(/Rp/);
  });

  it("tidak bisa: alasan dari server; sudah dibatalkan: ringkasan dana", () => {
    const tidak = teksSlotDipindah({
      ...SLOT,
      bisaBatal: false,
      alasanTidakBisa: "Batas waktu membatalkan sudah lewat. Pesanan tetap dikirim di jadwal baru.",
    });
    expect(tidak.isi).toContain("Batas waktu membatalkan sudah lewat");
    expect(tidak.dana).toBeNull();
    const batal = teksSlotDipindah({
      ...SLOT,
      bisaBatal: false,
      dibatalkanPada: "2031-05-02T03:00:00.000Z",
    });
    expect(batal.judul).toBe("Pesanan kamu dibatalkan");
    expect(batal.dana).toBe("Rp45.000 sudah masuk Poin NEKAT kamu.");
    expect(
      teksSlotDipindah({
        ...SLOT,
        danaKembaliRp: null,
        keSaldoHost: true,
        dibatalkanPada: SLOT.dipindahPada,
      }).dana,
    ).toBe("Dana bagianmu sudah kembali ke saldo host grup.");
  });
});

describe("HalamanDetailPesanan — kartu jadwal dipindah", () => {
  it("bisa batal: tombol Tetap kirim & Batalkan pesanan (konfirmasi belum tampil)", () => {
    const html = render(detail(SLOT));
    expect(html).toContain("Jadwal kirim dipindah");
    expect(html).toContain(TS.tetapKirim);
    expect(html).toContain(TS.batalkan);
    expect(html).not.toContain(TS.yaBatalkan);
  });

  it("tidak bisa batal: tanpa tombol, alasan tampil", () => {
    const html = render(
      detail({
        ...SLOT,
        bisaBatal: false,
        alasanTidakBisa: "Pesanan sudah disiapkan gudang, jadi tidak bisa dibatalkan lagi.",
      }),
    );
    expect(html).toContain("sudah disiapkan gudang");
    expect(html).not.toContain(TS.batalkan);
  });

  it("sudah dibatalkan: status besar 'Pesanan dibatalkan' (bukan 'Grup batal')", () => {
    const html = render(
      detail({ ...SLOT, bisaBatal: false, dibatalkanPada: "2031-05-02T03:00:00.000Z" }, "BATAL"),
    );
    expect(html).toContain(TS.statusBatal);
    expect(html).not.toContain("Grup batal");
    expect(html).toContain("Rp45.000 sudah masuk Poin NEKAT kamu.");
  });

  it("tanpa pindah slot: kartu tidak tampil", () => {
    expect(render(detail(null))).not.toContain("Jadwal kirim dipindah");
  });
});
