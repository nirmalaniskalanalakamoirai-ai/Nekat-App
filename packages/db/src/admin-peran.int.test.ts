// Tes integrasi ganti peran admin lewat CLI (T-072 AG-01) terhadap PostgreSQL NYATA: peran diganti seluruhnya,
// owner terakhir tidak bisa dilepas, operator (--oleh / user OS) tercatat di log_audit. SEMUA DATA FIKTIF.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gantiPeranAdmin } from "./repo/admin-auth.js";
import { buatFixturPesanan, type FixturPesanan } from "./repo/fixture-pesanan.test-util.js";

const URL_ADMIN = process.env["DATABASE_URL_TEST"];

describe.skipIf(!URL_ADMIN)("ganti peran admin T-072 (PostgreSQL nyata)", () => {
  let f: FixturPesanan;
  let owner = "";
  let staf = "";
  const peran = async (id: string) =>
    (await f.q(`SELECT peran_kode FROM admin_peran WHERE admin_id = $1 ORDER BY 1`, [id])).map(
      (r) => r["peran_kode"],
    );

  beforeAll(async () => {
    f = await buatFixturPesanan(URL_ADMIN ?? "", "peran");
    owner = await f.satu(
      "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Owner Uji', '+6281300007201') RETURNING id",
    );
    staf = await f.satu(
      "INSERT INTO admin (nama, nomor_hp_e164) VALUES ('Staf Uji', '+6281300007202') RETURNING id",
    );
    await f.q(
      `INSERT INTO admin_peran (admin_id, peran_kode) VALUES ($1, 'owner'), ($2, 'admin')`,
      [owner, staf],
    );
  }, 60_000);

  afterAll(async () => {
    await f.tutup();
  });

  it("ganti peran + operator tercatat; owner terakhir tidak bisa dilepas; operator & peran wajib", async () => {
    const h = await gantiPeranAdmin(f.db, {
      adminId: staf,
      peran: ["cs", "operasional_senior", "cs"],
      oleh: "os:operator",
    });
    expect(h).toEqual({ sebelum: ["admin"], sesudah: ["cs", "operasional_senior"] });
    expect(await peran(staf)).toEqual(["cs", "operasional_senior"]);
    const [a] = await f.q(
      `SELECT data FROM log_audit WHERE jenis = 'ADMIN_PERAN_DIUBAH_CLI' AND ref_id = $1`,
      [staf],
    );
    expect(a?.["data"]).toEqual({
      sebelum: ["admin"],
      sesudah: ["cs", "operasional_senior"],
      oleh: "os:operator",
    });
    await expect(
      gantiPeranAdmin(f.db, { adminId: owner, peran: ["admin"], oleh: "Budi" }),
    ).rejects.toThrow(/Owner terakhir/);
    expect(await peran(owner)).toEqual(["owner"]);
    await expect(gantiPeranAdmin(f.db, { adminId: staf, peran: [], oleh: "x" })).rejects.toThrow(
      /Peran wajib/,
    );
    await expect(
      gantiPeranAdmin(f.db, { adminId: staf, peran: ["cs"], oleh: "  " }),
    ).rejects.toThrow(/operator/);
    await expect(
      gantiPeranAdmin(f.db, { adminId: staf, peran: ["tidak_ada"], oleh: "x" }),
    ).rejects.toThrow();
  });
});
