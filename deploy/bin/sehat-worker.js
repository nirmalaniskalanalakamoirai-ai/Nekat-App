// HEALTHCHECK container worker (T-045b): worker tidak punya port HTTP, jadi yang dicek adalah hal yang
// paling sering membuatnya macet diam-diam — koneksi ke PostgreSQL dengan kredensial worker sendiri.
// Exit 0 = sehat. Tidak mencetak URL/password.
import { createRequire } from "node:module";

// `pg` bukan dependensi langsung worker; ambil dari pg-boss (dependensi langsung) agar versinya sama.
const require = createRequire(import.meta.url);
const pg = createRequire(require.resolve("pg-boss"))("pg");

const klien = new pg.Client({
  connectionString: process.env["DATABASE_URL"],
  connectionTimeoutMillis: 5_000,
  statement_timeout: 5_000,
});
try {
  await klien.connect();
  await klien.query("SELECT 1");
  await klien.end();
  process.exit(0);
} catch {
  process.exit(1);
}
