// Tes unit orkestrator jalan keluar DITAHAN (T-039) dengan repo/port palsu. Tanpa angka bisnis.
import type { HasilLepasTahan, RepoBatasTahan, RepoLepasTahan } from "@nekat/db";
import type { KeputusanCutoff, PortHargaCutoff, PortStokCutoff } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { jalankanBatasTahan, jalankanLepasTahan } from "./tahanan.js";

const P = {
  id: "00000000-0000-4000-8000-000000000001",
  grupId: "00000000-0000-4000-8000-000000000002",
  gudangId: "00000000-0000-4000-8000-000000000003",
  cutOffPada: new Date("2030-01-01T00:00:00Z"),
  percobaan: 0,
};
const BUTUH: KeputusanCutoff = {
  jenis: "BUTUH_EKSTERNAL",
  kebutuhanStok: [{ skuId: "s", qtySatuanDasar: 1 }],
  satuanJualIds: ["sj"],
};

function repoPalsu(o: {
  evaluasi?: KeputusanCutoff;
  terapkan?: HasilLepasTahan[];
  lempar?: boolean;
}) {
  const panggil: string[] = [];
  const hasil = [...(o.terapkan ?? [{ jenis: "HARGA_TERKUNCI", selisihRp: 0, refundRp: 0 }])];
  let percobaan = 0;
  const repo: RepoLepasTahan = {
    permintaanSiap: () => Promise.resolve([P]),
    evaluasi: () => Promise.resolve(o.evaluasi ?? BUTUH),
    terapkan: (m) => {
      panggil.push(m.eksternal ? "terapkan+eksternal" : "terapkan");
      if (o.lempar) return Promise.reject(new Error("rusak"));
      return Promise.resolve(hasil.shift() ?? { jenis: "DILEWATI" });
    },
    tunda: (m) => {
      percobaan++;
      panggil.push(`tunda:${m.hasil}`);
      return Promise.resolve({ gagal: percobaan >= m.batas });
    },
  };
  return { repo, panggil };
}

const harga: PortHargaCutoff = () => Promise.resolve({ harga: new Map(), ppnFaktor: null });
const stokOk: PortStokCutoff = () => Promise.resolve(new Map([["s", 10]]));

describe("T-039 jalankanLepasTahan", () => {
  it("data luar diambil DI LUAR transaksi lalu diterapkan sekali", async () => {
    const { repo, panggil } = repoPalsu({});
    let stokDipanggil = 0;
    const h = await jalankanLepasTahan({
      repo,
      harga,
      stok: (m) => {
        stokDipanggil++;
        expect(m.cutOffPada).toEqual(P.cutOffPada);
        return stokOk(m);
      },
    });
    expect(h).toEqual({ HARGA_TERKUNCI: 1 });
    expect(stokDipanggil).toBe(1);
    expect(panggil).toEqual(["terapkan+eksternal"]);
  });

  it("tanpa kebutuhan data luar (mis. grup sudah tidak DITAHAN) → langsung diterapkan", async () => {
    const { repo, panggil } = repoPalsu({
      evaluasi: { jenis: "DILEWATI", status: "BATAL" },
      terapkan: [{ jenis: "TIDAK_LOLOS", hasil: "GRUP_BUKAN_DITAHAN" }],
    });
    expect(await jalankanLepasTahan({ repo, harga, stok: stokOk })).toEqual({ TIDAK_LOLOS: 1 });
    expect(panggil).toEqual(["terapkan"]);
  });

  it("stok sementara → ditunda; percobaan ke-batas → GAGAL", async () => {
    const { repo, panggil } = repoPalsu({});
    const stok: PortStokCutoff = () => Promise.resolve("SEMENTARA");
    expect(await jalankanLepasTahan({ repo, harga, stok, batasPercobaan: 2 })).toEqual({
      DITUNDA: 1,
    });
    expect(await jalankanLepasTahan({ repo, harga, stok, batasPercobaan: 2 })).toEqual({
      GAGAL: 1,
    });
    expect(panggil).toEqual(["tunda:STOK_SEMENTARA", "tunda:STOK_SEMENTARA"]);
  });

  it("T-055: harga SEMENTARA → ditunda (HARGA_SEMENTARA), tanpa transaksi; percobaan ke-batas → GAGAL", async () => {
    const { repo, panggil } = repoPalsu({});
    const hargaSementara: PortHargaCutoff = () =>
      Promise.resolve({ harga: "SEMENTARA", ppnFaktor: null });
    const o = { repo, harga: hargaSementara, stok: stokOk, batasPercobaan: 2 };
    expect(await jalankanLepasTahan(o)).toEqual({ DITUNDA: 1 });
    expect(await jalankanLepasTahan(o)).toEqual({ GAGAL: 1 });
    expect(panggil).toEqual(["tunda:HARGA_SEMENTARA", "tunda:HARGA_SEMENTARA"]);
  });

  it("data luar tidak lagi mencakup kebutuhan → ditunda (BUTUH_EKSTERNAL)", async () => {
    const { repo, panggil } = repoPalsu({ terapkan: [{ jenis: "BUTUH_EKSTERNAL" }] });
    expect(await jalankanLepasTahan({ repo, harga, stok: stokOk })).toEqual({ DITUNDA: 1 });
    expect(panggil).toEqual(["terapkan+eksternal", "tunda:BUTUH_EKSTERNAL"]);
  });

  it("galat transaksi → dicatat (hanya kelas galat) dan dihitung sebagai percobaan", async () => {
    const { repo, panggil } = repoPalsu({ lempar: true });
    const catatan: string[] = [];
    expect(
      await jalankanLepasTahan({
        repo,
        harga,
        stok: stokOk,
        catat: (p) => catatan.push(`${p.kode}:${p.keterangan ?? ""}`),
      }),
    ).toEqual({ GALAT: 1 });
    expect(panggil).toEqual(["terapkan+eksternal", "tunda:GALAT"]);
    expect(catatan).toEqual(["LEPAS_TAHAN_GALAT:Error"]);
  });
});

describe("T-039 jalankanBatasTahan (J-10)", () => {
  it("setiap grup lewat batas diproses; galat satu grup tidak menghentikan yang lain", async () => {
    const repo: RepoBatasTahan = {
      grupLewatBatas: () => Promise.resolve(["a", "b", "c"]),
      batalkan: (g) =>
        g === "b"
          ? Promise.reject(new Error("x"))
          : Promise.resolve(
              g === "a"
                ? { jenis: "BATAL", refundRp: 1, danaDitahan: 0 }
                : { jenis: "BUKAN_DITAHAN", status: "BATAL" },
            ),
    };
    expect(await jalankanBatasTahan({ repo })).toEqual({ BATAL: 1, GALAT: 1, BUKAN_DITAHAN: 1 });
  });
});
