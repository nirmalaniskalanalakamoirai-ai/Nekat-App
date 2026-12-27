// T-071 AL-02: opsi antar rumah "Beli sendiri" nonaktif dengan pesan jelas bila ongkir minimum zona belum diisi.
// Render statis; data FIKTIF.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ZonaTerpilih } from "../zona/simpanan";
import { PilihCaraTerima } from "./PilihCaraTerima";

const ZONA = {
  zonaKode: "zona-a",
  namaKelurahan: "Kelurahan A",
  dropPointKode: "dp-a",
  dropPointNama: "Toko A",
} satisfies ZonaTerpilih;

const render = (antarTersedia: boolean | null, cara: "DROP_POINT" | "ANTAR_RUMAH" = "DROP_POINT") =>
  renderToStaticMarkup(
    createElement(PilihCaraTerima, {
      zona: ZONA,
      cara,
      onCara: () => undefined,
      daftar: [],
      memuat: false,
      galat: null,
      alamatId: null,
      onAlamat: () => undefined,
      antarTersedia,
    }),
  );

describe("PilihCaraTerima (AL-02)", () => {
  it("tidak tersedia → radio antar nonaktif + pesan; tanpa daftar alamat walau antar terpilih", () => {
    const html = render(false);
    expect(html).toContain("disabled");
    expect(html).toMatch(
      /<input type="radio" name="cara-terima" disabled=""|disabled=""[^>]*name="cara-terima"/,
    );
    expect(html).toContain("Antar ke rumah belum tersedia di zona ini");
    const antar = render(false, "ANTAR_RUMAH");
    expect(antar).toContain("Antar ke rumah belum tersedia di zona ini");
    expect(antar).not.toContain("Alamat antar");
  });

  it("tersedia / belum diketahui → radio aktif dengan keterangan ongkir", () => {
    for (const v of [true, null]) {
      const html = render(v);
      expect(html).not.toContain("disabled");
      expect(html).toContain("Ongkir dihitung dari jarak gudang");
    }
  });
});
