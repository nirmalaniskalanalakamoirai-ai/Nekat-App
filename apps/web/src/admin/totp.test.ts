// T-057: tindakan uang panel admin (β promo, diskon, gratis ongkir, armada & tarif ongkir) mengirim
// `kodeTotp` (TOTP ulang). Fetch palsu: isi body yang dikirim klien diperiksa.
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiAdmin } from "./api";
import { GalatKodeTotp, kodeTotpDariForm, kosongkanKodeTotp } from "./totp";

describe("kodeTotpDariForm", () => {
  const form = (v?: string) => {
    const f = new FormData();
    if (v !== undefined) f.set("kodeTotp", v);
    return f;
  };
  it("6 digit (spasi dibuang)", () => {
    expect(kodeTotpDariForm(form("123456"))).toBe("123456");
    expect(kodeTotpDariForm(form(" 123 456 "))).toBe("123456");
  });
  it("kosong / bukan 6 digit → GalatKodeTotp", () => {
    for (const v of [undefined, "", "12345", "1234567", "12a456"])
      expect(() => kodeTotpDariForm(form(v))).toThrow(GalatKodeTotp);
  });
});

describe("kosongkanKodeTotp (T-059)", () => {
  it("mengosongkan isian kodeTotp; form tanpa isian / null aman", () => {
    const isian = { value: "123 456" };
    const form = { elements: { namedItem: (n: string) => (n === "kodeTotp" ? isian : null) } };
    kosongkanKodeTotp(form);
    expect(isian.value).toBe("");
    expect(() => {
      kosongkanKodeTotp({ elements: { namedItem: () => null } });
      kosongkanKodeTotp(null);
    }).not.toThrow();
  });
  it("tempelan '123 456' (≤ 7 karakter, pola isian) diterima kodeTotpDariForm", () => {
    const f = new FormData();
    f.set("kodeTotp", "123 456");
    expect(kodeTotpDariForm(f)).toBe("123456");
    // Pola isian HTML sama dengan yang dipasang di InputKodeTotp.
    const pola = /^(?:\d{3} ?\d{3})$/;
    expect(["123456", "123 456"].every((v) => pola.test(v))).toBe(true);
    expect(["12 3456", "1234567", "123  456"].some((v) => pola.test(v))).toBe(false);
  });
});

describe("klien API tindakan uang mengirim kodeTotp", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function tangkap() {
    const panggilan: { url: string; method: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn((url: string, init: RequestInit) => {
        panggilan.push({
          url,
          method: init.method ?? "GET",
          body: JSON.parse(typeof init.body === "string" ? init.body : "{}") as Record<
            string,
            unknown
          >,
        });
        return Promise.resolve(new Response(null, { status: 204 }));
      }),
    );
    return panggilan;
  }

  it("β, status diskon/gratis ongkir, buat diskon/gratis ongkir, armada, tarif", async () => {
    const p = tangkap();
    const kodeTotp = "654321";
    await apiAdmin.aturBatasPromo({
      batasBawahBp: 500,
      versiSebelum: null,
      alasan: "uji",
      kodeTotp,
    });
    await apiAdmin.statusDiskon("d1", { aktif: true, versiSebelum: "1", alasan: "uji", kodeTotp });
    await apiAdmin.statusGratisOngkir("g1", {
      aktif: false,
      versiSebelum: "1",
      alasan: "uji",
      kodeTotp,
    });
    await apiAdmin.buatDiskon({ nama: "x", alasan: "uji", kodeTotp });
    await apiAdmin.buatGratisOngkir({ nama: "x", alasan: "uji", kodeTotp });
    await apiAdmin.ubahArmada("MOTOR", { aktif: true, versiSebelum: "1", alasan: "uji", kodeTotp });
    await apiAdmin.simpanTarif("MOTOR", {
      tarifDasarRp: 1,
      tarifPerKgRp: 1,
      tarifPerKmRp: 1,
      tarifIdSebelum: null,
      alasan: "uji",
      kodeTotp,
    });
    expect(p.map((x) => `${x.method} ${x.url}`)).toEqual([
      "PUT /api/admin/promo/konfigurasi",
      "PATCH /api/admin/promo/diskon/d1/status",
      "PATCH /api/admin/promo/gratis-ongkir/g1/status",
      "POST /api/admin/promo/diskon",
      "POST /api/admin/promo/gratis-ongkir",
      "PATCH /api/admin/ongkir/armada/MOTOR",
      "POST /api/admin/ongkir/armada/MOTOR/tarif",
    ]);
    for (const x of p) expect(x.body["kodeTotp"], x.url).toBe(kodeTotp);
  });
});
