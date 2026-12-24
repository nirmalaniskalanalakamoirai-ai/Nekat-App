import { describe, expect, it } from "vitest";
import { sqlSiapkanPeran } from "./peran.js";

describe("sqlSiapkanPeran (T-056)", () => {
  it("nama tidak sah ditolak (tidak pernah disisipkan mentah ke SQL)", () => {
    expect(() => sqlSiapkanPeran({ database: "nekat; DROP" })).toThrow(/database tidak sah/);
    expect(() => sqlSiapkanPeran({ database: "nekat", peranApp: "App" })).toThrow(/role/);
    expect(() => sqlSiapkanPeran({ database: "nekat", peranApp: "x", peranMigrator: "x" })).toThrow(
      /berbeda/,
    );
    expect(() => sqlSiapkanPeran({ database: "nekat", skemaAntrean: "public" })).toThrow(/antrean/);
  });

  it("tanpa password → tidak ada LOGIN/PASSWORD; password di-escape sebagai literal", () => {
    const tanpa = sqlSiapkanPeran({ database: "nekat" }).join("\n");
    expect(tanpa).not.toMatch(/PASSWORD/);
    expect(tanpa).toMatch(/REVOKE TEMPORARY ON DATABASE "nekat" FROM PUBLIC/);
    expect(tanpa).toMatch(/REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public/);
    expect(tanpa).toMatch(/CREATE SCHEMA "pgboss" AUTHORIZATION "nekat_migrator"/);
    // Re-audit N2: fungsi khusus pemilik dicabut lagi SETELAH GRANT EXECUTE massal.
    const iGrant = tanpa.indexOf("GRANT EXECUTE ON ALL ROUTINES IN SCHEMA public");
    const iRevoke = tanpa.indexOf("'public.anonimkan_akun(uuid)'");
    expect(iGrant).toBeGreaterThan(-1);
    expect(iRevoke).toBeGreaterThan(iGrant);
    expect(tanpa).toMatch(/'public\.pangkas_webhook_payload\(timestamptz\)'/);
    // Audit B1: app tidak pernah jadi pemilik skema apa pun.
    expect(tanpa).not.toMatch(/AUTHORIZATION "nekat_app"|OWNER TO "nekat_app"/);
    expect(tanpa).toMatch(/GRANT USAGE ON SCHEMA "pgboss" TO "nekat_app"/);
    // Reviewer: atribut role hanya diubah bila memang terpasang (non-superuser PG16+).
    expect(tanpa).toMatch(
      /IF EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'nekat_app'\s+AND \(rolsuper/,
    );
    const dengan = sqlSiapkanPeran({ database: "nekat", sandiApp: "a'b" }).join("\n");
    expect(dengan).toMatch(/ALTER ROLE "nekat_app" LOGIN PASSWORD 'a''b'/);
    expect(dengan).not.toMatch(/ALTER ROLE "nekat_migrator" LOGIN/);
  });

  it("skema antrean bisa dimatikan; alihkan pemilik hanya bila diminta", () => {
    const s = sqlSiapkanPeran({ database: "nekat", skemaAntrean: null }).join("\n");
    expect(s).not.toMatch(/pgboss/);
    expect(s).not.toMatch(/OWNER TO/);
    expect(sqlSiapkanPeran({ database: "nekat", alihkanPemilik: true }).join("\n")).toMatch(
      /OWNER TO/,
    );
  });
});
