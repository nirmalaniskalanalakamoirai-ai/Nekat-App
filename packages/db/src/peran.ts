// T-056 (AH-12b): role database terpisah untuk production/staging — OPSIONAL, tidak dijalankan migrasi
// (role adalah objek tingkat cluster). Dev lokal & tes tetap memakai satu DATABASE_URL (superuser/pemilik).
//
//   nekat_migrator  pemilik objek & DDL. Dipakai HANYA oleh `cli.js migrasi` lewat DATABASE_URL_MIGRASI.
//   nekat_app       DML saja (SELECT/INSERT/UPDATE/DELETE + USAGE sequence + EXECUTE) di public dan di skema
//                   antrean pg-boss (`pgboss`). TIDAK memiliki skema/objek apa pun (putaran 1 audit B1: skema
//                   milik app + ALTER ROLE … SET search_path bisa membayangi tabel public). Tanpa CREATE, TEMP,
//                   TRUNCATE/REFERENCES/TRIGGER. Dipakai api & worker lewat DATABASE_URL.
//                   Skema `pgboss` milik nekat_migrator; tabel pg-boss dipasang/dimigrasi sebagai migrator
//                   (`apps/worker` cli-antrean.js migrasi).
//
// Semua pernyataan idempoten (aman dijalankan ulang). Jalankan sebagai superuser, atau sebagai pemilik
// database ber-CREATEROLE (PG16+: `createrole_self_grant = 'set, inherit'` dipasang otomatis untuk sesi itu
// agar role yang dibuatnya bisa di-SET/diwarisi): SEBELUM migrasi pertama dan SEKALI LAGI SETELAH migrasi
// (mencabut hak nekat_app atas `__drizzle_migrations`). Panduan: docs/panduan/peran-database.md.
import pg from "pg";

export interface OpsiPeran {
  /** Nama database target (hak CONNECT/CREATE/TEMP diatur per database). */
  readonly database: string;
  /** Bawaan `nekat_app`. */
  readonly peranApp?: string;
  /** Bawaan `nekat_migrator`. */
  readonly peranMigrator?: string;
  /** Diisi → role diberi LOGIN + password ini. Kosong → role baru NOLOGIN; role lama tidak diubah. */
  readonly sandiApp?: string | undefined;
  readonly sandiMigrator?: string | undefined;
  /** Skema antrean pg-boss (milik migrator, DML untuk app). Bawaan `pgboss`; null = tidak dibuat. */
  readonly skemaAntrean?: string | null;
  /**
   * true → pemilik SEMUA objek di public dan di skema antrean dialihkan ke nekat_migrator. Untuk database
   * lama yang dimigrasi dengan role lain (mis. postgres). Bawaan false.
   */
  readonly alihkanPemilik?: boolean;
}

export const PERAN_APP_BAWAAN = "nekat_app";
export const PERAN_MIGRATOR_BAWAAN = "nekat_migrator";
export const SKEMA_ANTREAN_BAWAAN = "pgboss";

/** Fungsi SECURITY DEFINER yang hanya boleh dijalankan pemilik (bukan nekat_app). */
export const FUNGSI_KHUSUS_PEMILIK = [
  "public.anonimkan_akun(uuid)",
  "public.pangkas_webhook_payload(timestamptz)",
  // T-075a (O4): pewaris lingkaran jalur SISTEM (trigger hapus akun di dalam `anonimkan_akun`); aplikasi tidak
  // memanggilnya. Tanpa EXECUTE, UPDATE akun → DIHAPUS oleh role app (di luar `anonimkan_akun`) gagal tertutup.
  "public.lingkaran_pindah_pemilik(uuid)",
  "public.lingkaran_akun_dihapus()",
] as const;

/**
 * T-087 (T-086 §2.3.4, B3): tabel yang bagi nekat_app HANYA boleh dibaca. Penulisan satu-satunya lewat fungsi
 * SECURITY DEFINER `posting_jurnal_piutang` (milik migrator). DML dicabut lagi setelah GRANT massal (juga pada
 * setiap jalan ulang). Trigger `jaga_tulis_piutang` tetap menolak walau hak ini terlanjur diberikan.
 */
export const TABEL_KHUSUS_BACA_APP = [
  "public.piutang_tempo",
  "public.jurnal_piutang",
  "public.entri_piutang",
] as const;

const POLA_NAMA = /^[a-z_][a-z0-9_]{0,62}$/;

function nama(n: string, label: string): string {
  if (!POLA_NAMA.test(n)) throw new Error(`${label} tidak sah (huruf kecil, angka, _; maks 63)`);
  return pg.escapeIdentifier(n);
}

/** Literal teks untuk badan DO $$ … $$ (nama sudah lolos POLA_NAMA, jadi tanpa kutip/dolar). */
const lit = (n: string) => `'${n}'`;

function sqlRole(peran: string, sandi: string | undefined): string[] {
  const id = nama(peran, "nama role");
  const s = [
    `DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${lit(peran)}) THEN
    CREATE ROLE ${id} NOLOGIN;
  END IF;
END $$`,
    // Atribut berbahaya dicabut HANYA bila memang terpasang: non-superuser ber-CREATEROLE (PG16+) tidak boleh
    // menyebut SUPERUSER/CREATEDB/REPLICATION/BYPASSRLS sama sekali, walau nilainya sudah NO.
    `DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${lit(peran)}
              AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    ALTER ROLE ${id} NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END $$`,
  ];
  if (sandi !== undefined && sandi !== "") {
    s.push(`ALTER ROLE ${id} LOGIN PASSWORD ${pg.escapeLiteral(sandi)}`);
  }
  return s;
}

/** Alihkan pemilik relasi, sequence lepas, routine, dan tipe di `skema` ke `peran` (lewati anggota extension). */
function sqlAlihkanPemilik(skema: string, peran: string): string {
  const s = lit(skema);
  const p = lit(peran);
  return `DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.oid, c.relname, c.relkind FROM pg_class c
     WHERE c.relnamespace = ${s}::regnamespace AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
       AND pg_get_userbyid(c.relowner) <> ${p}
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
                         AND d.objid = c.oid AND d.deptype = 'e')
       -- sequence milik kolom (serial/identity) ikut pemilik tabelnya
       AND NOT (c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass
                         AND d.objid = c.oid AND d.deptype IN ('a', 'i')))
     ORDER BY c.relkind = 'S'
  LOOP
    EXECUTE format('ALTER %s %I.%I OWNER TO %I',
      CASE r.relkind WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW'
                     WHEN 'f' THEN 'FOREIGN TABLE' WHEN 'S' THEN 'SEQUENCE' ELSE 'TABLE' END,
      ${s}, r.relname, ${p});
  END LOOP;
  FOR r IN
    SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args FROM pg_proc p
     WHERE p.pronamespace = ${s}::regnamespace AND p.prokind IN ('f', 'p')
       AND pg_get_userbyid(p.proowner) <> ${p}
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass
                         AND d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER ROUTINE %I.%I(%s) OWNER TO %I', ${s}, r.proname, r.args, ${p});
  END LOOP;
  FOR r IN
    SELECT t.typname, t.typtype FROM pg_type t
     WHERE t.typnamespace = ${s}::regnamespace AND t.typtype IN ('e', 'd', 'r')
       AND pg_get_userbyid(t.typowner) <> ${p}
       AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_type'::regclass
                         AND d.objid = t.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER %s %I.%I OWNER TO %I',
      CASE r.typtype WHEN 'd' THEN 'DOMAIN' ELSE 'TYPE' END, ${s}, r.typname, ${p});
  END LOOP;
END $$`;
}

/** Pernyataan SQL (berurutan) untuk menyiapkan role. Password, bila ada, ikut di dalamnya. */
export function sqlSiapkanPeran(o: OpsiPeran): string[] {
  const peranApp = o.peranApp ?? PERAN_APP_BAWAAN;
  const peranMigrator = o.peranMigrator ?? PERAN_MIGRATOR_BAWAAN;
  if (peranApp === peranMigrator) throw new Error("role app dan migrator harus berbeda");
  const db = nama(o.database, "nama database");
  const app = nama(peranApp, "nama role app");
  const mig = nama(peranMigrator, "nama role migrator");
  const skemaAntrean = o.skemaAntrean === undefined ? SKEMA_ANTREAN_BAWAAN : o.skemaAntrean;

  const s: string[] = [
    // PG16+: role buatan admin non-superuser ber-CREATEROLE hanya diberi ADMIN OPTION. Tanpa SET/INHERIT admin
    // tidak bisa CREATE SCHEMA … AUTHORIZATION migrator / ALTER DEFAULT PRIVILEGES FOR ROLE migrator.
    `DO $$ BEGIN
  IF current_setting('server_version_num')::int >= 160000
     AND NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN
    PERFORM set_config('createrole_self_grant', 'set, inherit', false);
  END IF;
END $$`,
    ...sqlRole(peranMigrator, o.sandiMigrator),
    ...sqlRole(peranApp, o.sandiApp),
  ];

  // Database: TEMP dicabut dari PUBLIC (hak bawaan PostgreSQL) — tanpa ini REVOKE dari nekat_app saja tidak
  // berpengaruh. CREATE database untuk migrator: migrator drizzle menjalankan CREATE SCHEMA IF NOT EXISTS.
  s.push(
    `REVOKE TEMPORARY ON DATABASE ${db} FROM PUBLIC`,
    `REVOKE TEMPORARY, CREATE ON DATABASE ${db} FROM ${app}`,
    `GRANT CONNECT ON DATABASE ${db} TO ${app}, ${mig}`,
    `GRANT CREATE ON DATABASE ${db} TO ${mig}`,
  );

  // Skema public: hanya migrator yang boleh membuat objek.
  s.push(
    `REVOKE CREATE ON SCHEMA public FROM PUBLIC`,
    `REVOKE CREATE ON SCHEMA public FROM ${app}`,
    `GRANT USAGE, CREATE ON SCHEMA public TO ${mig}`,
    `GRANT USAGE ON SCHEMA public TO ${app}`,
  );

  if (o.alihkanPemilik) s.push(sqlAlihkanPemilik("public", peranMigrator));

  // Objek yang sudah ada + bawaan untuk objek yang nanti dibuat migrator.
  s.push(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${app}`,
    `REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM ${app}`,
    `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${app}`,
    `GRANT EXECUTE ON ALL ROUTINES IN SCHEMA public TO ${app}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${mig} IN SCHEMA public
       GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${app}`,
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${mig} IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO ${app}`,
    // Fungsi SECURITY DEFINER (0025) mencabut EXECUTE dari PUBLIC; app tetap boleh memanggilnya.
    `ALTER DEFAULT PRIVILEGES FOR ROLE ${mig} IN SCHEMA public GRANT EXECUTE ON ROUTINES TO ${app}`,
    // Re-audit N2: fungsi pemilik (retensi & anonimisasi) TIDAK untuk aplikasi — dicabut lagi setelah GRANT
    // massal di atas (juga pada setiap jalan ulang). Dijalankan operator/job sebagai migrator.
    `DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[${FUNGSI_KHUSUS_PEMILIK.map(lit).join(", ")}] LOOP
    IF to_regprocedure(f) IS NOT NULL THEN
      EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM %I', f, ${lit(peranApp)});
    END IF;
  END LOOP;
END $$`,
    `DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[${TABEL_KHUSUS_BACA_APP.map(lit).join(", ")}] LOOP
    IF to_regclass(t) IS NOT NULL THEN
      EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE %s FROM %I', t, ${lit(peranApp)});
    END IF;
  END LOOP;
END $$`,
    // Catatan migrasi hanya untuk migrator (tabel dibuat migrasi pertama; jalankan ulang setelahnya).
    `DO $$ BEGIN
  IF to_regclass('public.__drizzle_migrations') IS NOT NULL THEN
    REVOKE ALL ON TABLE public.__drizzle_migrations FROM ${app};
  END IF;
  IF to_regclass('public.__drizzle_migrations_id_seq') IS NOT NULL THEN
    REVOKE ALL ON SEQUENCE public.__drizzle_migrations_id_seq FROM ${app};
  END IF;
END $$`,
  );

  if (skemaAntrean !== null) {
    const q = nama(skemaAntrean, "nama skema antrean");
    if (skemaAntrean === "public") throw new Error("skema antrean tidak boleh public");
    s.push(
      `DO $$ BEGIN
  IF to_regnamespace(${lit(skemaAntrean)}) IS NULL THEN
    CREATE SCHEMA ${q} AUTHORIZATION ${mig};
  ELSE
    ALTER SCHEMA ${q} OWNER TO ${mig};
  END IF;
END $$`,
      `REVOKE CREATE ON SCHEMA ${q} FROM PUBLIC`,
      `REVOKE CREATE ON SCHEMA ${q} FROM ${app}`,
      `GRANT USAGE ON SCHEMA ${q} TO ${app}`,
    );
    if (o.alihkanPemilik) s.push(sqlAlihkanPemilik(skemaAntrean, peranMigrator));
    s.push(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${q} TO ${app}`,
      `REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA ${q} FROM ${app}`,
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${q} TO ${app}`,
      `GRANT EXECUTE ON ALL ROUTINES IN SCHEMA ${q} TO ${app}`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${mig} IN SCHEMA ${q}
       GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${app}`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${mig} IN SCHEMA ${q} GRANT USAGE, SELECT ON SEQUENCES TO ${app}`,
      `ALTER DEFAULT PRIVILEGES FOR ROLE ${mig} IN SCHEMA ${q} GRANT EXECUTE ON ROUTINES TO ${app}`,
    );
  }
  return s;
}

/** Jalankan `sqlSiapkanPeran` dalam SATU transaksi (gagal di tengah → tidak ada yang berubah). */
export async function siapkanPeran(klien: pg.Pool | pg.ClientBase, o: OpsiPeran): Promise<void> {
  const daftar = sqlSiapkanPeran(o);
  const k = klien instanceof pg.Pool ? await klien.connect() : klien;
  try {
    await k.query("BEGIN");
    for (const s of daftar) await k.query(s);
    await k.query("COMMIT");
  } catch (e) {
    await k.query("ROLLBACK").catch(() => undefined);
    throw e;
  } finally {
    if (klien instanceof pg.Pool) (k as pg.PoolClient).release();
  }
}

/**
 * true bila role app masih punya hak apa pun atas `__drizzle_migrations` (siapkan-peran belum dijalankan ulang
 * setelah migrasi pertama). false bila role atau tabel tidak ada (dev lokal satu role).
 */
export async function appMasihBisaTulisJurnal(
  klien: pg.Pool | pg.ClientBase,
  peranApp: string = PERAN_APP_BAWAAN,
): Promise<boolean> {
  // Dua langkah: has_table_privilege galat bila role/tabel tidak ada (CASE tidak menjamin urutan evaluasi).
  const ada = await klien.query<{ ada: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = $1)
            AND to_regclass('public.__drizzle_migrations') IS NOT NULL AS ada`,
    [peranApp],
  );
  if (ada.rows[0]?.ada !== true) return false;
  const r = await klien.query<{ ada: boolean }>(
    `SELECT has_table_privilege($1, 'public.__drizzle_migrations',
                                'SELECT, INSERT, UPDATE, DELETE, TRUNCATE') AS ada`,
    [peranApp],
  );
  return r.rows[0]?.ada === true;
}
