// T-044 / API-G12 (M10): meta-tes inventaris rute. Setiap rute yang terdaftar di `buatApp` WAJIB ada di
// INVENTARIS_RUTE dengan kelas akses yang benar (dan sebaliknya). Rute baru tanpa kelas → tes ini gagal,
// sehingga penulisnya terpaksa menambah kelas + tes lintas akun di `akses-lintas-akun.int.test.ts`.
// Tanpa DB: hanya struktur rute & konfigurasi izin.
import { describe, expect, it } from "vitest";
import { buatApp } from "../app.js";
import {
  INVENTARIS_RUTE,
  normalPath,
  RUTE_ROOT,
  uraiPohonRute,
  type RuteTerdaftar,
} from "./inventaris-rute.test-util.js";

async function rakitDanDaftar() {
  const app = buatApp({ logger: false });
  const daftar: RuteTerdaftar[] = [];
  // Rute plugin didaftarkan saat `ready()` → tertangkap hook ini. Rute root dicek lewat printRoutes.
  app.addHook("onRoute", (o) => {
    const cfg = (o.config ?? {}) as { izinAdmin?: string; publikAdmin?: boolean };
    for (const method of ([] as string[]).concat(o.method)) {
      daftar.push({
        kunci: `${method} ${o.url}`,
        method,
        url: o.url,
        izinAdmin: cfg.izinAdmin,
        publikAdmin: cfg.publikAdmin === true,
      });
    }
  });
  await app.ready();
  const pohon = app.printRoutes({ commonPrefix: false });
  await app.close();
  return { daftar, pohon };
}

describe("T-044 API-G12 inventaris rute (M10)", () => {
  it("TC-G12-01: setiap rute terdaftar punya kelas di inventaris, dan inventaris tidak memuat rute hantu", async () => {
    const { daftar, pohon } = await rakitDanDaftar();
    const tanpaHead = daftar.filter((r) => r.method !== "HEAD").map((r) => r.kunci);
    const terdaftar = new Set([...tanpaHead, ...RUTE_ROOT]);
    const inventaris = new Set(Object.keys(INVENTARIS_RUTE));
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
    const { daftar } = await rakitDanDaftar();
    const get = new Set(daftar.filter((r) => r.method === "GET").map((r) => r.url));
    const head = new Set(daftar.filter((r) => r.method === "HEAD").map((r) => r.url));
    expect([...head].filter((u) => !get.has(u))).toEqual([]);
  });

  it("TC-G12-03: kelas admin cocok dengan config rute (izinAdmin / publikAdmin)", async () => {
    const { daftar } = await rakitDanDaftar();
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
