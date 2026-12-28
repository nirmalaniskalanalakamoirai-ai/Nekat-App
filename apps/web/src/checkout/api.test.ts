// Klien API checkout (T-033c) dengan fetch palsu: path & body kontrak T-033b, CSRF (ambil, segarkan +
// ulang SEKALI), 204, rincian 409 CHECKOUT_BERUBAH, Retry-After, validasi respons. Data FIKTIF.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiGrup, GalatGrup } from "../grup/api";
import { aturCsrfPembeli } from "../masuk/api";
import { apiCheckout, kePratinjau } from "./api";
import { pratinjauContoh, tagihanSayaContoh } from "./contoh.test-util";

interface Panggilan {
  url: string;
  method: string;
  csrf: string | null;
  body: unknown;
}

let panggilan: Panggilan[] = [];

function pasangFetch(jawab: (p: Panggilan) => Response) {
  panggilan = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      const h = new Headers(init?.headers);
      const p: Panggilan = {
        url,
        method: init?.method ?? "GET",
        csrf: h.get("x-csrf-token"),
        body: typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : null,
      };
      panggilan.push(p);
      return Promise.resolve(jawab(p));
    }),
  );
}

const json = (status: number, isi: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(isi), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const kosong204 = () => new Response(null, { status: 204 });
const saya = (token: string) =>
  json(200, {
    akun: { id: "a", nomorHpSamar: "08**", jenisPelanggan: "INDIVIDU", status: "AKTIF" },
    csrfToken: token,
    sesiBerakhir: "2030-12-31T00:00:00Z",
  });

const HASIL_TERBIT = {
  caraBayar: "SENDIRI",
  ulang: false,
  jumlahTagihan: 3,
  tagihanSaya: [
    {
      id: "inv-1",
      nomor: "INV-FIKTIF-1",
      status: "DITERBITKAN",
      gabungan: false,
      totalRp: 21_111,
      saldoDipakaiRp: 0,
      sisaBayarRp: 21_111,
      kedaluwarsaPada: "2030-01-09T12:00:00Z",
    },
  ],
};

beforeEach(() => {
  aturCsrfPembeli(null);
});
afterEach(() => {
  vi.unstubAllGlobals();
  aturCsrfPembeli(null);
});

describe("apiCheckout", () => {
  it("pratinjau: GET tanpa CSRF; mode HOST hanya bila diminta (R-1)", async () => {
    pasangFetch(() => json(200, pratinjauContoh()));
    const p = await apiCheckout.pratinjau("QW7RTY");
    expect(p.tagihanSaya?.totalRp).toBe(21_111);
    await apiCheckout.pratinjau("QW7RTY", true);
    await apiCheckout.pratinjau("QW7RTY", false, true);
    await apiCheckout.pratinjau("QW7RTY", true, true);
    expect(panggilan.map((x) => x.url)).toEqual([
      "/api/grup/QW7RTY/checkout",
      "/api/grup/QW7RTY/checkout?mode=HOST",
      "/api/grup/QW7RTY/checkout?pakaiSaldo=1",
      "/api/grup/QW7RTY/checkout?mode=HOST&pakaiSaldo=1",
    ]);
    expect(panggilan.every((x) => x.csrf === null && x.method === "GET")).toBe(true);
  });

  it("pratinjau rusak (nominal negatif / bukan bilangan bulat / field hilang) → 502", async () => {
    const rusak = [
      { ...pratinjauContoh(), tagihan: null },
      pratinjauContoh({ tagihanSaya: tagihanSayaContoh({ totalRp: -1 }) }),
      pratinjauContoh({ tagihanSaya: tagihanSayaContoh({ totalRp: 1.5 }) }),
      { ...pratinjauContoh(), grup: { kode: "QW7RTY" } },
    ];
    for (const r of rusak) {
      expect(() => kePratinjau(r)).toThrow(GalatGrup);
    }
    pasangFetch(() => json(200, { grup: null }));
    await expect(apiCheckout.pratinjau("QW7RTY")).rejects.toMatchObject({
      status: 502,
      kode: "RESPONS_TIDAK_VALID",
    });
  });

  it("ubahTujuan: PUT dropPointKode (LG-01) + CSRF dari /api/saya; 204 → null", async () => {
    pasangFetch((p) => (p.url === "/api/saya" ? saya("tok-1") : kosong204()));
    const h = await apiCheckout.ubahTujuan("QW7RTY", {
      jenis: "DROP_POINT",
      dropPointKode: "dp-a-2",
    });
    expect(h).toBeNull();
    expect(panggilan.map((x) => [x.method, x.url])).toEqual([
      ["GET", "/api/saya"],
      ["PUT", "/api/grup/QW7RTY/tujuan"],
    ]);
    expect(panggilan[1]?.csrf).toBe("tok-1");
    expect(panggilan[1]?.body).toEqual({
      tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-a-2" },
    });
  });

  it("siap: body hanya siap/pakaiSaldo/totalDilihatRp (tanpa harga/akun)", async () => {
    aturCsrfPembeli("tok-mem");
    pasangFetch(() => kosong204());
    await apiCheckout.siap("QW7RTY", { siap: true, pakaiSaldo: true, totalDilihatRp: 21_111 });
    expect(panggilan[0]?.body).toEqual({ siap: true, pakaiSaldo: true, totalDilihatRp: 21_111 });
    expect(panggilan[0]?.method).toBe("PUT");
  });

  it("T-069 pilihan K-11: PUT body hanya pilihan; pratinjau rusak/tidak dikenal → null", async () => {
    aturCsrfPembeli("tok-mem");
    pasangFetch(() => kosong204());
    expect(await apiCheckout.pilihanGagal("QW7RTY", "LANJUT_SATUAN")).toBeNull();
    expect(panggilan[0]).toMatchObject({
      method: "PUT",
      url: "/api/grup/QW7RTY/pilihan-gagal",
      body: { pilihan: "LANJUT_SATUAN" },
    });
    const ok = kePratinjau({
      ...pratinjauContoh(),
      pilihanGagal: {
        batasPada: "2030-01-09T12:00:00Z",
        pilihanSaya: "BELUM_MEMILIH",
        perkiraanSatuanRp: -5,
      },
    });
    // Nominal rusak → tidak ditampilkan (null), pilihan tetap ada.
    expect(ok.pilihanGagal).toEqual({
      batasPada: "2030-01-09T12:00:00Z",
      pilihanSaya: "BELUM_MEMILIH",
      perkiraanSatuanRp: null,
    });
    expect(
      kePratinjau({ ...pratinjauContoh(), pilihanGagal: { batasPada: 1, pilihanSaya: "X" } })
        .pilihanGagal,
    ).toBeNull();
    const lama: Record<string, unknown> = { ...pratinjauContoh() };
    delete lama["pilihanGagal"];
    expect(kePratinjau(lama).pilihanGagal).toBeNull();
  });

  it("409 CHECKOUT_BERUBAH: rincian totalTerbaruRp diteruskan di GalatGrup", async () => {
    aturCsrfPembeli("tok-mem");
    pasangFetch(() =>
      json(409, {
        kode: "CHECKOUT_BERUBAH",
        pesan: "Isi grup baru saja berubah. Muat ulang lalu coba lagi.",
        rincian: { totalTerbaruRp: 23_333 },
      }),
    );
    const e = await apiCheckout
      .siap("QW7RTY", { siap: true, pakaiSaldo: false, totalDilihatRp: 21_111 })
      .catch((x: unknown) => x);
    expect(e).toBeInstanceOf(GalatGrup);
    expect((e as GalatGrup).status).toBe(409);
    expect((e as GalatGrup).rincian).toEqual({ totalTerbaruRp: 23_333 });
    expect(panggilan).toHaveLength(1);
  });

  it("terbitkan: 403 CSRF_TIDAK_VALID → token disegarkan lalu diulang SEKALI dengan kunci sama", async () => {
    aturCsrfPembeli("tok-lama");
    let ditolak = 0;
    pasangFetch((p) => {
      if (p.url === "/api/saya") return saya("tok-baru");
      if (p.csrf === "tok-lama") {
        ditolak++;
        return json(403, { kode: "CSRF_TIDAK_VALID", pesan: "x" });
      }
      return json(201, HASIL_TERBIT);
    });
    const body = {
      caraBayar: "HOST" as const,
      pakaiSaldo: false,
      kunciIdempotensi: "web:abcdef123456",
      totalDisetujuiRp: 63_333,
    };
    const h = await apiCheckout.terbitkan("QW7RTY", body);
    expect(h.tagihanSaya[0]?.id).toBe("inv-1");
    expect(ditolak).toBe(1);
    expect(panggilan.map((x) => x.url)).toEqual([
      "/api/grup/QW7RTY/tagihan",
      "/api/saya",
      "/api/grup/QW7RTY/tagihan",
    ]);
    expect(panggilan[0]?.body).toEqual(body);
    expect(panggilan[2]?.body).toEqual(body);
    expect(panggilan[2]?.csrf).toBe("tok-baru");
  });

  it("terbitkan: CSRF ditolak lagi setelah diulang → galat diteruskan (tidak berputar)", async () => {
    aturCsrfPembeli("tok-lama");
    pasangFetch((p) =>
      p.url === "/api/saya"
        ? saya("tok-baru")
        : json(403, { kode: "CSRF_TIDAK_VALID", pesan: "x" }),
    );
    await expect(
      apiCheckout.terbitkan("QW7RTY", {
        caraBayar: "SENDIRI",
        pakaiSaldo: false,
        kunciIdempotensi: "web:abcdef12",
      }),
    ).rejects.toMatchObject({ status: 403, kode: "CSRF_TIDAK_VALID" });
    expect(panggilan.filter((x) => x.url.endsWith("/tagihan"))).toHaveLength(2);
  });

  it("429 / 503 membawa Retry-After; jaringan putus → status 0", async () => {
    aturCsrfPembeli("tok-mem");
    pasangFetch(() =>
      json(503, { kode: "GRUP_SIBUK", pesan: "Grup sedang ramai." }, { "retry-after": "2" }),
    );
    await expect(apiCheckout.pratinjau("QW7RTY")).rejects.toMatchObject({
      status: 503,
      kode: "GRUP_SIBUK",
      cobaLagiDetik: 2,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("gagal"))),
    );
    await expect(apiCheckout.pratinjau("QW7RTY")).rejects.toMatchObject({
      status: 0,
      kode: "JARINGAN",
    });
  });

  it("hasil terbit rusak → 502", async () => {
    aturCsrfPembeli("tok-mem");
    pasangFetch(() => json(201, { ...HASIL_TERBIT, tagihanSaya: [{ id: "x" }] }));
    await expect(
      apiCheckout.terbitkan("QW7RTY", {
        caraBayar: "SENDIRI",
        pakaiSaldo: false,
        kunciIdempotensi: "web:abcdef12",
      }),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe("apiGrup T-033c (buat & slot)", () => {
  it("buat: POST /api/grup dengan slot + dropPointKode", async () => {
    aturCsrfPembeli("tok-mem");
    pasangFetch(() => json(201, { grup: { kode: "QW7RTY" } }));
    await apiGrup.buat("slot-1", { jenis: "DROP_POINT", dropPointKode: "dp-a-pusat" });
    expect(panggilan[0]).toMatchObject({
      method: "POST",
      url: "/api/grup",
      csrf: "tok-mem",
      body: { slotKirimId: "slot-1", tujuan: { jenis: "DROP_POINT", dropPointKode: "dp-a-pusat" } },
    });
  });

  it("slotKirim: zona di-encode; entri rusak dibuang; bukan daftar → 502", async () => {
    pasangFetch(() =>
      json(200, {
        slot: [
          {
            id: "s1",
            tanggal: "2030-01-10",
            mulai: "09:00:00",
            selesai: "12:00:00",
            cutOffPada: "2030-01-09T13:00:00Z",
          },
          { id: "s2" },
        ],
      }),
    );
    const s = await apiGrup.slotKirim("zona a&b");
    expect(panggilan[0]?.url).toBe("/api/grup/slot-kirim?zona=zona%20a%26b");
    expect(s.map((x) => x.id)).toEqual(["s1"]);
    pasangFetch(() => json(200, { slot: null }));
    await expect(apiGrup.slotKirim("zona-a")).rejects.toMatchObject({ status: 502 });
  });
});
