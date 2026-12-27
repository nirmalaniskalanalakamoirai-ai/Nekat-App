// Tes rute panel admin ongkir (T-031) dengan repo palsu: sesi ber-TOTP wajib (H9), CSRF, RBAC
// `ongkir.ubah`, alasan wajib, validasi integer ≥ 0 + batas teknis, field kosong = null (bukan 0),
// galat repo → 409/422, belum dikonfigurasi → 503. T-057: mutasi wajib TOTP ulang (`kodeTotp`), prasyarat
// dicek sebelum kode dipakai. Angka FIKTIF.
import {
  GalatRepoAdmin,
  type ArmadaAdmin,
  type ZonaOngkirAdmin,
  type DataTarifAdmin,
  type KonteksLog,
  type RepoAdminOngkir,
  type UbahArmada,
} from "@nekat/db";
import { BATAS_TEKNIS_ONGKIR } from "@nekat/domain";
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import { buatAdminBaru } from "./buat-admin.js";
import { COOKIE_PRA, COOKIE_SESI } from "./http-util.js";
import { buatRahasiaTotp, kodeTotp, langkahTotp } from "./kripto.js";
import { LayananAuthAdmin } from "./layanan-auth.js";
import { KONFIG_UJI, RepoAuthPalsu, repoKatalogPalsu } from "./palsu.test-util.js";

const SCRYPT_UJI = { logN: 10, r: 8, p: 1 };
const HP = "+6281200000031";
const SANDI = "kata-sandi-uji-ongkir-01";
const ORIGIN = "https://nekat.contoh";
const TARIF_ID = "0190f1a2-0000-7000-8000-000000000031";

type Panggilan =
  | { jenis: "ubahArmada"; kode: string; ubah: UbahArmada; sebelum: unknown; log: KonteksLog }
  | {
      jenis: "simpanTarif";
      kode: string;
      tarif: DataTarifAdmin;
      sebelum: string | null;
      log: KonteksLog;
    }
  | {
      jenis: "ubahZona";
      kode: string;
      nilai: number | null;
      sebelum: string;
      log: KonteksLog;
    };

function repoOngkirPalsu(galat?: GalatRepoAdmin): RepoAdminOngkir & { panggilan: Panggilan[] } {
  const panggilan: Panggilan[] = [];
  let motor: ArmadaAdmin = {
    kode: "MOTOR",
    nama: "Motor",
    kapasitasGram: null,
    aktif: false,
    diubahPada: new Date("2026-12-01T00:00:00Z"),
    versi: "1796083200000000",
    tarif: null,
  };
  let zona: ZonaOngkirAdmin = {
    kode: "zona-uji",
    namaKelurahan: "Kelurahan Uji",
    aktif: true,
    ongkirMinimumRp: null,
    versi: "1796083200000000",
  };
  return {
    panggilan,
    daftarArmada: () => Promise.resolve([motor]),
    daftarZonaOngkir: () => Promise.resolve([zona]),
    ubahOngkirMinimumZona(kode, nilai, sebelum, log) {
      panggilan.push({ jenis: "ubahZona", kode, nilai, sebelum, log });
      if (galat) return Promise.reject(galat);
      zona = { ...zona, ongkirMinimumRp: nilai, versi: String(BigInt(zona.versi) + 1n) };
      return Promise.resolve();
    },
    ubahArmada(kode, ubah, sebelum, log) {
      panggilan.push({ jenis: "ubahArmada", kode, ubah, sebelum, log });
      if (galat) return Promise.reject(galat);
      // Seperti repo nyata: versi baris berubah di setiap simpan.
      motor = { ...motor, ...ubah, versi: String(BigInt(motor.versi) + 1n) };
      return Promise.resolve();
    },
    simpanTarif(kode, tarif, sebelum, log) {
      panggilan.push({ jenis: "simpanTarif", kode, tarif, sebelum, log });
      if (galat) return Promise.reject(galat);
      motor = {
        ...motor,
        tarif: { id: TARIF_ID, ...tarif, berlakuMulai: new Date(), sumber: "ADMIN" },
      };
      return Promise.resolve(TARIF_ID);
    },
  };
}

function cookieDari(setCookie: string | string[] | undefined, nama: string): string {
  const daftar = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  for (const c of daftar) {
    const m = new RegExp(`^${nama}=([^;]*)`).exec(c);
    if (m?.[1]) return m[1];
  }
  return "";
}

async function siapkan(opsi: { ongkir?: RepoAdminOngkir | null; tanpaIzin?: boolean } = {}) {
  let jam = new Date("2026-12-07T03:00:00Z");
  const repo = new RepoAuthPalsu();
  const rahasia = buatRahasiaTotp();
  const { id } = await buatAdminBaru(
    repo,
    KONFIG_UJI,
    {
      nama: "Owner Ongkir",
      nomorHpE164: HP,
      peran: "owner",
      kataSandi: SANDI,
      rahasiaTotp: rahasia,
      kodeKonfirmasi: kodeTotp(rahasia, langkahTotp(jam)),
    },
    { sekarang: jam, scrypt: SCRYPT_UJI },
  );
  const ongkir = opsi.ongkir === undefined ? repoOngkirPalsu() : opsi.ongkir;
  const app = buatApp({
    logger: false,
    admin: {
      auth: new LayananAuthAdmin({
        repo,
        konfig: KONFIG_UJI,
        sekarang: () => jam,
        scrypt: SCRYPT_UJI,
      }),
      katalog: repoKatalogPalsu(),
      ongkir,
      sumberInventori: "local",
      originDiizinkan: KONFIG_UJI.originDiizinkan,
      batasMasukPerMenit: 100,
    },
  });
  jam = new Date(jam.getTime() + 30_000);
  const r1 = await app.inject({
    method: "POST",
    url: "/api/admin/masuk",
    headers: { origin: ORIGIN },
    payload: { nomorHp: HP, kataSandi: SANDI },
  });
  const pra = cookieDari(r1.headers["set-cookie"], COOKIE_PRA);
  const csrfPra = r1.json<{ csrfToken: string }>().csrfToken;
  const r2 = await app.inject({
    method: "POST",
    url: "/api/admin/masuk/totp",
    headers: { cookie: `${COOKIE_PRA}=${pra}`, "x-csrf-token": csrfPra, origin: ORIGIN },
    payload: { kode: kodeTotp(rahasia, langkahTotp(jam)) },
  });
  expect(r2.statusCode).toBe(200);
  const sesi = cookieDari(r2.headers["set-cookie"], COOKIE_SESI);
  const csrf = r2.json<{ csrfToken: string }>().csrfToken;
  // Peran tanpa izin apa pun (RBAC), diubah setelah sesi penuh dibuat.
  if (opsi.tanpaIzin) repo.aturPeran(id, []);
  return {
    app,
    ongkir,
    /** Kode TOTP langkah berikutnya (satu langkah hanya diterima sekali). */
    totp: () => {
      jam = new Date(jam.getTime() + 31_000);
      return kodeTotp(rahasia, langkahTotp(jam));
    },
    adminId: id,
    pra,
    csrfPra,
    h: { cookie: `${COOKIE_SESI}=${sesi}`, "x-csrf-token": csrf, origin: ORIGIN },
  };
}

const TARIF_SAH = {
  tarifDasarRp: 1_000,
  tarifPerKgRp: 0,
  tarifPerKmRp: null,
  tarifIdSebelum: null,
  alasan: "Isi tarif awal uji",
  kodeTotp: "000000",
};
const UBAH_SAH = {
  kapasitasGram: 20_000,
  versiSebelum: "1796083200000000",
  alasan: "Isi kapasitas uji",
  kodeTotp: "000000",
};

describe("panel admin ongkir: sesi, TOTP, CSRF, izin", () => {
  it("tanpa sesi → 401; sesi pra (baru kata sandi, belum TOTP) → 401; repo tidak disentuh", async () => {
    const l = await siapkan();
    const repo = l.ongkir as ReturnType<typeof repoOngkirPalsu>;
    for (const [method, url, payload] of [
      ["GET", "/api/admin/ongkir", {}],
      ["PATCH", "/api/admin/ongkir/armada/MOTOR", UBAH_SAH],
      ["POST", "/api/admin/ongkir/armada/MOTOR/tarif", TARIF_SAH],
    ] as const) {
      const tanpa = await l.app.inject({ method, url, headers: { origin: ORIGIN }, payload });
      expect(tanpa.statusCode).toBe(401);
      const pra = await l.app.inject({
        method,
        url,
        headers: { cookie: `${COOKIE_SESI}=${l.pra}`, "x-csrf-token": l.csrfPra, origin: ORIGIN },
        payload,
      });
      expect(pra.statusCode).toBe(401);
    }
    expect(repo.panggilan).toHaveLength(0);
  });

  it("mutasi tanpa CSRF → 403; origin asing → 403", async () => {
    const l = await siapkan();
    const tanpaCsrf = await l.app.inject({
      method: "POST",
      url: "/api/admin/ongkir/armada/MOTOR/tarif",
      headers: { cookie: l.h.cookie, origin: ORIGIN },
      payload: TARIF_SAH,
    });
    expect(tanpaCsrf.statusCode).toBe(403);
    const asing = await l.app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/armada/MOTOR",
      headers: { ...l.h, origin: "https://jahat.contoh" },
      payload: UBAH_SAH,
    });
    expect(asing.statusCode).toBe(403);
    expect((l.ongkir as ReturnType<typeof repoOngkirPalsu>).panggilan).toHaveLength(0);
  });

  it("tanpa izin ongkir.ubah → 403 TANPA_IZIN untuk baca & ubah", async () => {
    const l = await siapkan({ tanpaIzin: true });
    const r = await l.app.inject({ method: "GET", url: "/api/admin/ongkir", headers: l.h });
    expect(r.statusCode).toBe(403);
    expect(r.json<{ kode: string }>().kode).toBe("TANPA_IZIN");
    const t = await l.app.inject({
      method: "POST",
      url: "/api/admin/ongkir/armada/MOTOR/tarif",
      headers: l.h,
      payload: TARIF_SAH,
    });
    expect(t.statusCode).toBe(403);
  });

  it("repo ongkir belum dikonfigurasi → 503", async () => {
    const l = await siapkan({ ongkir: null });
    const r = await l.app.inject({ method: "GET", url: "/api/admin/ongkir", headers: l.h });
    expect(r.statusCode).toBe(503);
  });
});

describe("panel admin ongkir: isi & validasi", () => {
  it("GET menampilkan field kosong apa adanya (null) + batas teknis, tanpa angka bawaan", async () => {
    const l = await siapkan();
    const r = await l.app.inject({ method: "GET", url: "/api/admin/ongkir", headers: l.h });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({
      armada: [
        {
          kode: "MOTOR",
          nama: "Motor",
          kapasitasGram: null,
          aktif: false,
          diubahPada: "2026-12-01T00:00:00.000Z",
          versi: "1796083200000000",
          tarif: null,
          siapDipakai: false,
        },
      ],
      // AL-02: ongkir minimum zona kosong tampil null (bukan 0).
      zona: [
        {
          kode: "zona-uji",
          namaKelurahan: "Kelurahan Uji",
          aktif: true,
          ongkirMinimumRp: null,
          versi: "1796083200000000",
        },
      ],
      batas: { ...BATAS_TEKNIS_ONGKIR },
    });
  });

  it("AL-02 ongkir minimum zona: TOTP + alasan wajib, null = kosongkan, versi basi 409, tanpa perubahan 422, zona tak dikenal 404, body ketat", async () => {
    const l = await siapkan();
    const repo = l.ongkir as ReturnType<typeof repoOngkirPalsu>;
    const url = "/api/admin/ongkir/zona/zona-uji";
    const kirim = (payload: Record<string, unknown>, u = url) =>
      l.app.inject({ method: "PATCH", url: u, headers: l.h, payload });
    const sah = {
      ongkirMinimumRp: 5_000,
      versiSebelum: "1796083200000000",
      alasan: "Isi minimum uji",
    };
    for (const p of [
      { ...sah, kodeTotp: l.totp(), alasan: "" },
      { ...sah, kodeTotp: l.totp(), ongkirMinimumRp: -1 },
      { ...sah, kodeTotp: l.totp(), ongkirMinimumRp: 1.5 },
      { versiSebelum: sah.versiSebelum, alasan: sah.alasan, kodeTotp: l.totp() },
      { ...sah, kodeTotp: l.totp(), zonaId: "x" },
    ]) {
      expect((await kirim(p)).statusCode, JSON.stringify(p)).toBe(400);
    }
    expect(
      (await kirim({ ...sah, kodeTotp: l.totp() }, "/api/admin/ongkir/zona/ZONA")).statusCode,
    ).toBe(400);
    expect(
      (await kirim({ ...sah, kodeTotp: l.totp() }, "/api/admin/ongkir/zona/tidak-ada")).statusCode,
    ).toBe(404);
    expect((await kirim({ ...sah, versiSebelum: "1", kodeTotp: l.totp() })).statusCode).toBe(409);
    expect((await kirim({ ...sah, ongkirMinimumRp: null, kodeTotp: l.totp() })).statusCode).toBe(
      422,
    );
    expect(repo.panggilan).toEqual([]);
    expect((await kirim({ ...sah, kodeTotp: l.totp() })).statusCode).toBe(204);
    expect(
      (
        await kirim({
          ...sah,
          ongkirMinimumRp: null,
          versiSebelum: "1796083200000001",
          kodeTotp: l.totp(),
        })
      ).statusCode,
    ).toBe(204);
    expect(
      repo.panggilan.map((p) => p.jenis === "ubahZona" && [p.kode, p.nilai, p.log.izinKode]),
    ).toEqual([
      ["zona-uji", 5_000, "ongkir.ubah"],
      ["zona-uji", null, "ongkir.ubah"],
    ]);
  });

  it("simpan tarif: null diteruskan sebagai kosong (bukan 0), konteks log berisi admin, izin, alasan, ip", async () => {
    const l = await siapkan();
    const r = await l.app.inject({
      method: "POST",
      url: "/api/admin/ongkir/armada/MOTOR/tarif",
      headers: l.h,
      payload: { ...TARIF_SAH, kodeTotp: l.totp() },
    });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ id: TARIF_ID });
    const p = (l.ongkir as ReturnType<typeof repoOngkirPalsu>).panggilan[0];
    expect(p).toMatchObject({
      jenis: "simpanTarif",
      kode: "MOTOR",
      tarif: { dasarRp: 1_000, perKgRp: 0, perKmRp: null },
      sebelum: null,
      log: { adminId: l.adminId, izinKode: "ongkir.ubah", alasan: "Isi tarif awal uji" },
    });
    expect(Buffer.isBuffer(p?.log.ipHmac)).toBe(true);
  });

  it("ubah armada: hanya field yang dikirim diteruskan; kapasitas boleh dikosongkan (null)", async () => {
    const l = await siapkan();
    const repo = l.ongkir as ReturnType<typeof repoOngkirPalsu>;
    const a = await l.app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/armada/MOTOR",
      headers: l.h,
      payload: { ...UBAH_SAH, kodeTotp: l.totp() },
    });
    expect(a.statusCode).toBe(204);
    const b = await l.app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/armada/MOTOR",
      headers: l.h,
      payload: {
        kapasitasGram: null,
        versiSebelum: "1796083200000001",
        alasan: "Kosongkan",
        kodeTotp: l.totp(),
      },
    });
    expect(b.statusCode).toBe(204);
    expect(repo.panggilan.map((p) => p.jenis === "ubahArmada" && p.ubah)).toEqual([
      { kapasitasGram: 20_000 },
      { kapasitasGram: null },
    ]);
    // Versi baris (kunci optimistik tahan ABA) diteruskan apa adanya ke repo.
    expect(repo.panggilan.map((p) => p.sebelum)).toEqual(["1796083200000000", "1796083200000001"]);
  });

  it("validasi: alasan wajib, integer ≥ 0, batas teknis, key tarif wajib, field asing ditolak (400)", async () => {
    const l = await siapkan();
    const repo = l.ongkir as ReturnType<typeof repoOngkirPalsu>;
    const tarifSalah: Record<string, unknown>[] = [
      { ...TARIF_SAH, alasan: undefined },
      { ...TARIF_SAH, alasan: "  " },
      { ...TARIF_SAH, tarifDasarRp: -1 },
      { ...TARIF_SAH, tarifPerKgRp: 1.5 },
      { ...TARIF_SAH, tarifPerKmRp: "100" },
      { ...TARIF_SAH, tarifDasarRp: BATAS_TEKNIS_ONGKIR.tarifRpMaks + 1 },
      { ...TARIF_SAH, tarifPerKmRp: undefined },
      { ...TARIF_SAH, sumberAdapter: "EKSTERNAL" },
      { ...TARIF_SAH, tarifIdSebelum: "bukan-uuid" },
      { ...TARIF_SAH, kodeTotp: undefined },
      { ...TARIF_SAH, kodeTotp: "12345" },
    ];
    for (const payload of tarifSalah) {
      const r = await l.app.inject({
        method: "POST",
        url: "/api/admin/ongkir/armada/MOTOR/tarif",
        headers: l.h,
        payload,
      });
      expect(r.statusCode, JSON.stringify(payload)).toBe(400);
    }
    const ubahSalah: Record<string, unknown>[] = [
      { ...UBAH_SAH, kapasitasGram: 0 },
      { ...UBAH_SAH, kapasitasGram: BATAS_TEKNIS_ONGKIR.kapasitasGramMaks + 1 },
      { ...UBAH_SAH, kapasitasGram: 10.5 },
      { versiSebelum: UBAH_SAH.versiSebelum, alasan: "tanpa isian" },
      { ...UBAH_SAH, versiSebelum: undefined },
      { ...UBAH_SAH, versiSebelum: "2026-12-01T00:00:00Z" },
      { ...UBAH_SAH, sebelum: { kapasitasGram: null, aktif: false } },
      { ...UBAH_SAH, aktif: "ya" },
      { ...UBAH_SAH, kodeTotp: undefined },
    ];
    for (const payload of ubahSalah) {
      const r = await l.app.inject({
        method: "PATCH",
        url: "/api/admin/ongkir/armada/MOTOR",
        headers: l.h,
        payload,
      });
      expect(r.statusCode, JSON.stringify(payload)).toBe(400);
    }
    const kodeSalah = await l.app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/armada/motor;drop",
      headers: l.h,
      payload: UBAH_SAH,
    });
    expect(kodeSalah.statusCode).toBe(400);
    expect(repo.panggilan).toHaveLength(0);
  });

  it("galat repo: KONFLIK → 409, DITOLAK → 422, TIDAK_ADA → 404 (pesan aman)", async () => {
    for (const [kode, status] of [
      ["KONFLIK", 409],
      ["DITOLAK", 422],
      ["TIDAK_ADA", 404],
    ] as const) {
      const l = await siapkan({ ongkir: repoOngkirPalsu(new GalatRepoAdmin(kode, "uji")) });
      const r = await l.app.inject({
        method: "POST",
        url: "/api/admin/ongkir/armada/MOTOR/tarif",
        headers: l.h,
        payload: { ...TARIF_SAH, kodeTotp: l.totp() },
      });
      expect(r.statusCode).toBe(status);
      expect(r.json()).toEqual({ kode, pesan: "uji" });
    }
  });
});

describe("panel admin ongkir: TOTP ulang (T-057)", () => {
  it("TOTP salah → 403 TOTP_TIDAK_VALID; kode yang sama dipakai ulang → 403; repo tidak disentuh", async () => {
    const l = await siapkan();
    const repo = l.ongkir as ReturnType<typeof repoOngkirPalsu>;
    const salah = await l.app.inject({
      method: "POST",
      url: "/api/admin/ongkir/armada/MOTOR/tarif",
      headers: l.h,
      payload: TARIF_SAH,
    });
    expect([salah.statusCode, salah.json<{ kode: string }>().kode]).toEqual([
      403,
      "TOTP_TIDAK_VALID",
    ]);
    const kode = l.totp();
    const r1 = await l.app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/armada/MOTOR",
      headers: l.h,
      payload: { ...UBAH_SAH, kodeTotp: kode },
    });
    expect(r1.statusCode).toBe(204);
    const r2 = await l.app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/armada/MOTOR",
      headers: l.h,
      payload: {
        ...UBAH_SAH,
        kapasitasGram: 30_000,
        versiSebelum: "1796083200000001",
        kodeTotp: kode,
      },
    });
    expect([r2.statusCode, r2.json<{ kode: string }>().kode]).toEqual([403, "TOTP_TIDAK_VALID"]);
    expect(repo.panggilan).toHaveLength(1);
  });

  it("prasyarat dicek SEBELUM TOTP dipakai: versi basi 409, tanpa perubahan 422, armada tak dikenal 404", async () => {
    const l = await siapkan();
    const repo = l.ongkir as ReturnType<typeof repoOngkirPalsu>;
    const kode = l.totp();
    for (const [method, url, payload, status] of [
      ["PATCH", "/api/admin/ongkir/armada/MOTOR", { ...UBAH_SAH, versiSebelum: "1" }, 409],
      ["PATCH", "/api/admin/ongkir/armada/MOTOR", { ...UBAH_SAH, kapasitasGram: null }, 422],
      ["PATCH", "/api/admin/ongkir/armada/MOBIL", UBAH_SAH, 404],
      [
        "POST",
        "/api/admin/ongkir/armada/MOTOR/tarif",
        { ...TARIF_SAH, tarifIdSebelum: TARIF_ID },
        409,
      ],
      [
        "POST",
        "/api/admin/ongkir/armada/MOTOR/tarif",
        { ...TARIF_SAH, tarifDasarRp: null, tarifPerKgRp: null, tarifPerKmRp: null },
        422,
      ],
    ] as const) {
      const r = await l.app.inject({
        method,
        url,
        headers: l.h,
        payload: { ...payload, kodeTotp: kode },
      });
      expect(r.statusCode, `${url} ${JSON.stringify(payload)}`).toBe(status);
    }
    expect(repo.panggilan).toHaveLength(0);
    // Kode yang sama masih bisa dipakai: tidak terbuang oleh permintaan yang pasti ditolak.
    const ok = await l.app.inject({
      method: "PATCH",
      url: "/api/admin/ongkir/armada/MOTOR",
      headers: l.h,
      payload: { ...UBAH_SAH, kodeTotp: kode },
    });
    expect(ok.statusCode).toBe(204);
  });
});
