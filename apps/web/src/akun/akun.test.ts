// T-071 H-13 Akun, H-12 Saldo, ringkasan H-08: parser respons, teks netral tanpa angka saat konfigurasi kosong
// (SK-08 d), render statis (W-05/N-10 saklar, tautan legal SK-08 c, riwayat saldo dari server). Data FIKTIF.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { GalatGrup } from "../grup/api";
import { kePengaturan, keRingkasanAturan, keRiwayatSaldo, type RiwayatSaldo } from "./api";
import { HalamanAkun, KUNCI_PENGATURAN } from "./HalamanAkun";
import { HalamanSaldo } from "./HalamanSaldo";
import { arahMutasi, butirRingkasanH08, JUDUL_H08, waktuWib } from "./teks";

const status = (f: () => unknown) => {
  try {
    f();
    return "OK";
  } catch (e) {
    return e instanceof GalatGrup ? e.status : "LAIN";
  }
};

describe("parser respons akun", () => {
  it("pengaturan: boolean wajib", () => {
    expect(kePengaturan({ waOptin: true, pengingatAjak: false })).toEqual({
      waOptin: true,
      pengingatAjak: false,
    });
    expect(status(() => kePengaturan({ waOptin: "ya", pengingatAjak: true }))).toBe(502);
    expect(status(() => kePengaturan(null))).toBe(502);
  });

  it("ringkasan aturan: bilangan bulat positif atau null; selain itu rusak", () => {
    expect(keRingkasanAturan({ minAkun: null, batasBayarMenit: 45 })).toEqual({
      minAkun: null,
      batasBayarMenit: 45,
    });
    for (const x of [{ minAkun: 0, batasBayarMenit: null }, { minAkun: 1.5 }, {}, null]) {
      expect(
        status(() => keRingkasanAturan(x)),
        JSON.stringify(x),
      ).toBe(502);
    }
  });

  it("riwayat saldo: nominal bilangan bulat, saldo ≥ 0", () => {
    const ok = {
      saldoRp: 1_500,
      entri: [
        {
          id: "1",
          waktu: "2026-12-27T07:05:00Z",
          jenisTampil: "Selisih harga",
          jumlahRp: 500,
          saldoSesudahRp: 1_500,
          referensiTampil: "NKT-1",
        },
      ],
      cursorBerikut: null,
    };
    expect(keRiwayatSaldo(ok).entri).toHaveLength(1);
    expect(status(() => keRiwayatSaldo({ ...ok, saldoRp: -1 }))).toBe(502);
    expect(
      status(() => keRiwayatSaldo({ ...ok, entri: [{ ...ok.entri[0], jumlahRp: 1.5 }] })),
    ).toBe(502);
  });
});

describe("teks H-08 / saldo", () => {
  it("SK-08 d: konfigurasi kosong → tanpa angka; terisi → angka dari server; judul netral", () => {
    const netral = butirRingkasanH08(null).join(" ");
    expect(netral).not.toMatch(/\d/);
    expect(butirRingkasanH08({ minAkun: null, batasBayarMenit: null }).join(" ")).not.toMatch(/\d/);
    const isi = butirRingkasanH08({ minAkun: 4, batasBayarMenit: 45 });
    expect(isi[0]).toBe("Grup jalan bila minimal 4 orang ikut.");
    expect(isi[1]).toBe("Tagihan harus dibayar dalam 45 menit sejak terbit.");
    expect(JUDUL_H08).not.toMatch(/grup/i);
  });

  it("waktu WIB & arah mutasi", () => {
    expect(waktuWib("2026-12-27T07:05:00Z")).toBe("27 Des 2026, 14.05 WIB");
    expect(waktuWib("rusak")).toBe("—");
    expect([arahMutasi(1), arahMutasi(-1), arahMutasi(0)]).toEqual(["masuk", "keluar", "nol"]);
  });
});

function render(el: ReactElement, isi: (qc: QueryClient) => void, url: string): string {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  isi(qc);
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: qc },
      createElement(MemoryRouter, { initialEntries: [url] }, el),
    ),
  );
}

describe("HalamanAkun (render statis)", () => {
  it("saklar WhatsApp & pengingat dari server; tautan saldo + legal (SK-08 c)", () => {
    const html = render(
      createElement(HalamanAkun),
      (qc) => qc.setQueryData(KUNCI_PENGATURAN, { waOptin: true, pengingatAjak: false }),
      "/akun",
    );
    expect(html).toContain("Kabar pesanan lewat WhatsApp");
    expect(html).toMatch(/type="checkbox" role="switch"[^>]*checked=""/);
    expect(html).toContain("Pengingat &quot;ajak teman&quot;");
    expect(html).toContain('href="/legal/syarat"');
    expect(html).toContain('href="/legal/privasi"');
    expect(html).toContain('href="/saldo"');
    expect(html).toContain("Keluar");
  });

  it("opt-in dicabut → keterangan WhatsApp dimatikan", () => {
    const html = render(
      createElement(HalamanAkun),
      (qc) => qc.setQueryData(KUNCI_PENGATURAN, { waOptin: false, pengingatAjak: true }),
      "/akun",
    );
    expect(html).toContain("WhatsApp dimatikan");
  });
});

describe("HalamanSaldo (render statis)", () => {
  it("saldo & riwayat dari server, tanpa hitungan klien", () => {
    const data: RiwayatSaldo = {
      saldoRp: 1_500,
      entri: [
        {
          id: "2",
          waktu: "2026-12-27T07:05:00Z",
          jenisTampil: "Dipakai untuk tagihan",
          jumlahRp: -700,
          saldoSesudahRp: 1_500,
          referensiTampil: "NKT-FIKTIF-2",
        },
      ],
      cursorBerikut: null,
    };
    const html = render(
      createElement(HalamanSaldo),
      (qc) => qc.setQueryData(["saldo", "riwayat"], { pages: [data], pageParams: [null] }),
      "/saldo",
    );
    expect(html).toContain("Saldo NEKAT");
    expect(html).toContain("Rp1.500");
    expect(html).toContain("−Rp700");
    expect(html).toContain("NKT-FIKTIF-2");
    expect(html).not.toContain("Muat lebih banyak");
  });
});
