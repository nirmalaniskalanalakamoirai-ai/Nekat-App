import { fileURLToPath } from "node:url";
import { TEKS_PERSETUJUAN_WAJIB } from "@nekat/shared";
import { describe, expect, it } from "vitest";
import {
  bacaDokumenLegal,
  GalatManifesLegal,
  hashIsiLegal,
  periksaManifesLegal,
} from "./manifes.js";

const FOLDER = fileURLToPath(new URL("../../../../docs/legal", import.meta.url));

const entri = (o: Record<string, unknown> = {}) => ({
  jenis: "SYARAT_KETENTUAN",
  versi: "1",
  berkas: "syarat-ketentuan.md",
  berlakuMulai: "2030-01-01T00:00:00+07:00",
  wajibSetujuUlang: true,
  ...o,
});

describe("manifes docs/legal/versi.json", () => {
  it("valid, memuat S&K dan Kebijakan Privasi dengan hash 32 byte", async () => {
    const d = await bacaDokumenLegal(FOLDER);
    expect(new Set(d.map((x) => x.jenis))).toEqual(
      new Set(["SYARAT_KETENTUAN", "KEBIJAKAN_PRIVASI"]),
    );
    for (const x of d) {
      expect(x.hashIsi).toHaveLength(32);
      expect(x.isi.length).toBeGreaterThan(100);
    }
  });

  it("teks kotak wajib H-08 (shared) sama persis dengan bagian akhir kebijakan-privasi.md", async () => {
    const d = await bacaDokumenLegal(FOLDER);
    const kp = d.find((x) => x.jenis === "KEBIJAKAN_PRIVASI");
    const kotak = kp?.isi.split("\n").filter((b) => b.startsWith("☐ ")) ?? [];
    expect(kotak[0]).toBe(`☐ ${TEKS_PERSETUJUAN_WAJIB}`);
  });
});

describe("periksaManifesLegal", () => {
  it("menerima entri sah; draf bawaan false", () => {
    expect(periksaManifesLegal({ dokumen: [entri()] })[0]).toMatchObject({
      jenis: "SYARAT_KETENTUAN",
      draf: false,
    });
  });

  it.each([
    ["jenis tidak dikenal", { jenis: "KUKI" }],
    ["versi kosong", { versi: "" }],
    ["versi aneh", { versi: "1 2" }],
    ["berkas keluar folder", { berkas: "../rahasia.md" }],
    ["berkas absolut", { berkas: "/etc/passwd.md" }],
    ["berkas bukan .md", { berkas: "a.txt" }],
    ["tanggal tanpa zona waktu", { berlakuMulai: "2030-01-01T00:00:00" }],
    ["wajib bukan boolean", { wajibSetujuUlang: "ya" }],
    ["draf bukan boolean", { draf: 1 }],
  ])("menolak %s", (_n, o) => {
    expect(() => periksaManifesLegal({ dokumen: [entri(o)] })).toThrow(GalatManifesLegal);
  });

  it("menolak versi ganda dan tanggal tidak naik per jenis", () => {
    expect(() => periksaManifesLegal({ dokumen: [entri(), entri()] })).toThrow(/ganda/);
    expect(() =>
      periksaManifesLegal({
        dokumen: [entri(), entri({ versi: "2", berlakuMulai: "2030-01-01T00:00:00+07:00" })],
      }),
    ).toThrow(/lebih baru/);
    // Jenis lain boleh tanggal sama.
    expect(
      periksaManifesLegal({
        dokumen: [entri(), entri({ jenis: "KEBIJAKAN_PRIVASI", berkas: "kebijakan-privasi.md" })],
      }),
    ).toHaveLength(2);
  });

  it("menolak manifes kosong / bukan objek", () => {
    expect(() => periksaManifesLegal({ dokumen: [] })).toThrow(GalatManifesLegal);
    expect(() => periksaManifesLegal([])).toThrow(GalatManifesLegal);
  });
});

describe("hashIsiLegal", () => {
  it("CRLF dan BOM tidak mengubah hash; isi beda → hash beda", () => {
    expect(hashIsiLegal("a\r\nb")).toEqual(hashIsiLegal("a\nb"));
    expect(hashIsiLegal("\uFEFFa\nb")).toEqual(hashIsiLegal("a\nb"));
    expect(hashIsiLegal("a\nb")).not.toEqual(hashIsiLegal("a\nc"));
  });
});
