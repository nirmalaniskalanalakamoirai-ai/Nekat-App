// T-044 / API-G12 (M10): meta-tes inventaris rute. Setiap rute yang terdaftar di `buatApp` WAJIB ada di
// INVENTARIS_RUTE dengan kelas akses yang benar (dan sebaliknya). Rute baru tanpa kelas → tes ini gagal,
// sehingga penulisnya terpaksa menambah kelas + tes lintas akun di `akses-lintas-akun.int.test.ts`.
// Tanpa DB: hanya struktur rute & konfigurasi izin.
// T-057: dirakit DUA kali — `buatApp` bawaan (tanpa rute opsional) dan `buatApp` dengan SEMUA opsi yang
// mendaftarkan rute tambahan (RUTE_OPSIONAL, mis. endpoint kode OTP dev) — agar rute ber-feature-flag
// juga wajib berkelas dan tercakup tes TC-G12.
import { describe, expect, it } from "vitest";
import { buatApp, type OpsiApp } from "../app.js";
import {
  INVENTARIS_RUTE,
  normalPath,
  RUTE_OPSIONAL,
  RUTE_ROOT,
  selisihCakupan,
  uraiPohonRute,
  type RuteTerdaftar,
} from "./inventaris-rute.test-util.js";

/** Semua opsi yang mendaftarkan rute tambahan (layanan null: struktur rute saja, tanpa DB). */
const OPSI_SEMUA: OpsiApp = {
  masuk: {
    layanan: null,
    originDiizinkan: [],
    kodeDev: () => null,
    tokenDev: "token-dev-inventaris-rute-uji-0123456789",
  },
};

const RAKITAN = [
  { nama: "bawaan", opsi: {} as OpsiApp, opsional: false },
  { nama: "semua opsi", opsi: OPSI_SEMUA, opsional: true },
] as const;

/** Inventaris yang diharapkan terdaftar untuk satu rakitan. */
function inventarisUntuk(opsional: boolean): Set<string> {
  return new Set(Object.keys(INVENTARIS_RUTE).filter((k) => opsional || !(k in RUTE_OPSIONAL)));
}

async function rakitDanDaftar(opsi: OpsiApp = {}) {
  const app = buatApp({ logger: false, ...opsi });
  const daftar: RuteTerdaftar[] = [];
  // Rute plugin didaftarkan saat `ready()` → tertangkap hook ini. Rute root dicek lewat printRoutes.
  app.addHook("onRoute", (o) => {
    const cfg = (o.config ?? {}) as {
      izinAdmin?: string;
      publikAdmin?: boolean;
      cakupanGudang?: string;
    };
    for (const method of ([] as string[]).concat(o.method)) {
      daftar.push({
        kunci: `${method} ${o.url}`,
        method,
        url: o.url,
        izinAdmin: cfg.izinAdmin,
        publikAdmin: cfg.publikAdmin === true,
        cakupanGudang: cfg.cakupanGudang,
      });
    }
  });
  await app.ready();
  const pohon = app.printRoutes({ commonPrefix: false });
  await app.close();
  return { daftar, pohon };
}

describe.each(RAKITAN)(
  "T-044 API-G12 inventaris rute (M10), buatApp $nama",
  ({ opsi, opsional }) => {
    it("TC-G12-01: setiap rute terdaftar punya kelas di inventaris, dan inventaris tidak memuat rute hantu", async () => {
      const { daftar, pohon } = await rakitDanDaftar(opsi);
      const tanpaHead = daftar.filter((r) => r.method !== "HEAD").map((r) => r.kunci);
      const terdaftar = new Set([...tanpaHead, ...RUTE_ROOT]);
      const inventaris = inventarisUntuk(opsional);
      const belumDiinventaris = [...terdaftar].filter((k) => !inventaris.has(k)).sort();
      const hantu = [...inventaris].filter((k) => !terdaftar.has(k)).sort();
      expect(belumDiinventaris, "rute baru WAJIB diberi kelas di INVENTARIS_RUTE").toEqual([]);
      expect(hantu, "inventaris memuat rute yang tidak ada").toEqual([]);

      // Pohon printRoutes menangkap SEMUA rute (termasuk root). Bandingkan setelah normalisasi parameter.
      const dariPohon = uraiPohonRute(pohon);
      const harapan = new Set<string>();
      for (const k of inventaris) {
        const [method = "", path = ""] = k.split(" ");
        harapan.add(`${method} ${normalPath(path)}`);
        if (method === "GET") harapan.add(`HEAD ${normalPath(path)}`);
      }
      expect([...dariPohon].filter((k) => !harapan.has(k)).sort()).toEqual([]);
      expect([...harapan].filter((k) => !dariPohon.has(k)).sort()).toEqual([]);
    });

    it("TC-G12-02: HEAD hanya ada sebagai pasangan GET (mewarisi hook autentikasi rute GET)", async () => {
      const { daftar } = await rakitDanDaftar(opsi);
      const get = new Set(daftar.filter((r) => r.method === "GET").map((r) => r.url));
      const head = new Set(daftar.filter((r) => r.method === "HEAD").map((r) => r.url));
      expect([...head].filter((u) => !get.has(u))).toEqual([]);
    });

    it("TC-G12-03: kelas admin cocok dengan config rute (izinAdmin / publikAdmin)", async () => {
      const { daftar } = await rakitDanDaftar(opsi);
      const salah: string[] = [];
      for (const r of daftar) {
        if (r.method === "HEAD") continue;
        const kelas = INVENTARIS_RUTE[r.kunci];
        if (!kelas) continue; // sudah gagal di TC-G12-01
        const admin = r.url.startsWith("/api/admin/");
        if (admin) {
          if (kelas.jenis === "ADMIN_IZIN" && r.izinAdmin !== kelas.izin) {
            salah.push(`${r.kunci}: izin config=${String(r.izinAdmin)} inventaris=${kelas.izin}`);
          }
          if (kelas.jenis === "ADMIN_SESI" && r.izinAdmin !== undefined) {
            salah.push(`${r.kunci}: ADMIN_SESI tetapi config.izinAdmin=${r.izinAdmin}`);
          }
          if ((kelas.jenis === "ADMIN_PUBLIK") !== r.publikAdmin) {
            salah.push(`${r.kunci}: publikAdmin=${String(r.publikAdmin)} kelas=${kelas.jenis}`);
          }
          if (!kelas.jenis.startsWith("ADMIN_"))
            salah.push(`${r.kunci}: rute admin berkelas ${kelas.jenis}`);
        } else if (kelas.jenis.startsWith("ADMIN_")) {
          salah.push(`${r.kunci}: rute non-admin berkelas ${kelas.jenis}`);
        }
      }
      expect(salah).toEqual([]);
    });

    it("TC-MG-020 (T-078b): kelas cakupan inventaris = config.cakupanGudang runtime setiap rute terdaftar", async () => {
      const { daftar } = await rakitDanDaftar(opsi);
      expect(selisihCakupan(daftar, INVENTARIS_RUTE)).toEqual([]);
      // Setiap rute admin bersesi diklasifikasi eksplisit.
      for (const r of daftar.filter(
        (x) => x.url.startsWith("/api/admin/") && x.method !== "HEAD",
      )) {
        const k = INVENTARIS_RUTE[r.kunci];
        if (k?.jenis === "ADMIN_SESI" || k?.jenis === "ADMIN_IZIN") {
          expect(["GLOBAL", "GUDANG", "DIRI"], r.kunci).toContain(k.cakupan);
        }
      }
    });
  },
);

describe("TC-MG-020 (T-078b) pembanding cakupan inventaris vs config runtime", () => {
  const rute = (kunci: string, cakupanGudang?: string) => {
    const [method = "", url = ""] = kunci.split(" ");
    return { kunci, method, url, izinAdmin: undefined, publikAdmin: false, cakupanGudang };
  };
  const inv = {
    "GET /api/admin/a": { jenis: "ADMIN_IZIN", izin: "x.y", cakupan: "GUDANG" },
    "GET /api/admin/b": { jenis: "ADMIN_IZIN", izin: "x.y", cakupan: "GLOBAL" },
    "GET /api/admin/saya": { jenis: "ADMIN_SESI", alasan: "profil", cakupan: "DIRI" },
    "GET /api/zona": { jenis: "PUBLIK", alasan: "publik uji" },
  } as const;

  it("cocok → kosong; undefined = GLOBAL", () => {
    expect(
      selisihCakupan(
        [
          rute("GET /api/admin/a", "GUDANG"),
          rute("GET /api/admin/b"),
          rute("GET /api/admin/saya", "DIRI"),
          rute("GET /api/zona"),
        ],
        inv,
      ),
    ).toEqual([]);
  });

  it("inventaris ≠ config runtime → gagal (dua arah)", () => {
    expect(selisihCakupan([rute("GET /api/admin/a")], inv)).toEqual([
      "GET /api/admin/a: cakupan config=GLOBAL inventaris=GUDANG",
    ]);
    expect(selisihCakupan([rute("GET /api/admin/b", "GUDANG")], inv)).toEqual([
      "GET /api/admin/b: cakupan config=GUDANG inventaris=GLOBAL",
    ]);
    expect(selisihCakupan([rute("GET /api/admin/saya")], inv)).toHaveLength(1);
  });

  it("rute admin tanpa entri inventaris → gagal; nilai config tidak sah → gagal; rute publik bercakupan → gagal", () => {
    expect(selisihCakupan([rute("GET /api/admin/baru")], inv)).toEqual([
      "GET /api/admin/baru: rute admin tanpa entri inventaris (kelas cakupan wajib)",
    ]);
    expect(selisihCakupan([rute("GET /api/admin/a", "SEMUA")], inv)[0]).toMatch(/tidak sah/);
    expect(selisihCakupan([rute("GET /api/zona", "GUDANG")], inv)[0]).toMatch(/PUBLIK/);
  });
});

describe("T-044 API-G12 inventaris rute (M10)", () => {
  it("T-057: RUTE_OPSIONAL hanya memuat rute yang ada di inventaris; rute DEV_TOKEN selalu opsional", () => {
    for (const k of Object.keys(RUTE_OPSIONAL)) expect(INVENTARIS_RUTE[k], k).toBeDefined();
    const dev = Object.entries(INVENTARIS_RUTE)
      .filter(([, kelas]) => kelas.jenis === "DEV_TOKEN")
      .map(([k]) => k);
    expect(dev.length).toBeGreaterThan(0);
    for (const k of dev) expect(RUTE_OPSIONAL[k], k).toBeDefined();
  });

  it("TC-G12-04: rute pembeli dengan parameter path tidak boleh berkelas PEMBELI/PUBLIK tanpa alasan", () => {
    const salah = Object.entries(INVENTARIS_RUTE)
      .filter(([k]) => !k.includes(" /api/admin/") && k.includes(":"))
      .filter(([, kelas]) => kelas.jenis === "PEMBELI")
      .map(([k]) => k);
    expect(salah, "rute ber-:id wajib PEMBELI_ID / PEMBELI_KAPABILITAS / PUBLIK beralasan").toEqual(
      [],
    );
    for (const kelas of Object.values(INVENTARIS_RUTE)) {
      if ("alasan" in kelas) expect(kelas.alasan.length).toBeGreaterThan(5);
    }
  });

  it("uraiPohonRute: parameter bersaudara digabung find-my-way tetap terurai", () => {
    const pohon = [
      "└── /a/slot (GET, HEAD)",
      "    └── /:id|:slotId (GET)",
      "        ├── /x (POST)",
      "        └── /paket/:paketId/status (POST)",
    ].join("\n");
    expect([...uraiPohonRute(pohon)].sort()).toEqual(
      [
        "GET /a/slot",
        "HEAD /a/slot",
        "GET /a/slot/:_",
        "POST /a/slot/:_/x",
        "POST /a/slot/:_/paket/:_/status",
      ].sort(),
    );
  });
});
