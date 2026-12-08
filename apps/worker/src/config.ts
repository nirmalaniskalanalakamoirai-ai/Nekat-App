import {
  bacaKonfigInventory,
  bacaKonfigPembayaran,
  KonfigInventoryTidakValidError,
  KonfigPembayaranTidakValidError,
  type KonfigInventory,
  type KonfigPembayaran,
} from "@nekat/adapters";
import { z } from "zod";

/** Bilangan bulat menit 1–1440 dari env; kosong → bawaan. */
const menitEnv = (bawaan: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? String(bawaan) : v.trim()))
    .pipe(z.string().regex(/^\d{1,4}$/))
    .transform(Number)
    .pipe(z.number().int().min(1).max(1440));

const skemaKonfigurasi = z.object({
  DATABASE_URL: z
    .string()
    .min(1)
    .refine((nilai) => /^postgres(ql)?:\/\//.test(nilai), {
      message: "DATABASE_URL harus berawalan postgres:// atau postgresql://",
    }),
  // T-033a: batas alert CUTOFF_TERTAHAN sesudah `cut_off + tenggang` (DEFAULT 5, T-010 J-05) dan jendela
  // pengulangan alert per grup (DEFAULT 60). Nilai teknis, bukan angka bisnis.
  CUTOFF_TERTAHAN_MENIT: menitEnv(5),
  CUTOFF_TERTAHAN_JENDELA_MENIT: menitEnv(60),
  // T-033a R3: lock_timeout transaksi kedaluwarsa J-01 (ms, 100–60000). DEFAULT 5000. Nilai teknis.
  TTL_LOCK_TIMEOUT_MS: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? "5000" : v.trim()))
    .pipe(z.string().regex(/^\d{1,5}$/))
    .transform(Number)
    .pipe(z.number().int().min(100).max(60_000)),
});

export interface KonfigurasiWorker {
  readonly databaseUrl: string;
  /** Toggle InventorySource (T-018), dibaca sekali saat start. */
  readonly inventory: KonfigInventory;
  /**
   * Gateway pembayaran (T-030: job cek & rekonsiliasi). Pagar mode test/live sama dengan API (FP-02);
   * `nonaktif` → job pembayaran tidak didaftarkan.
   */
  readonly pembayaran: KonfigPembayaran;
  /** Alert CUTOFF_TERTAHAN (T-033a). */
  readonly cutoffTertahan: { readonly batasMenit: number; readonly jendelaMenit: number };
  /** `lock_timeout` transaksi kedaluwarsa J-01 (T-033a R3). */
  readonly ttlLockTimeoutMs: number;
}

/**
 * Membaca konfigurasi worker dari environment (ADR-0001 §6). Pesan error hanya menyebut
 * NAMA variabel yang salah, tidak pernah nilainya (bisa berisi password DB).
 */
export function bacaKonfigurasi(env: NodeJS.ProcessEnv): KonfigurasiWorker {
  const hasil = skemaKonfigurasi.safeParse(env);
  const nama = hasil.success ? [] : hasil.error.issues.map((isu) => isu.path.join("."));
  let inventory: KonfigInventory | null = null;
  try {
    inventory = bacaKonfigInventory(env);
  } catch (e) {
    if (!(e instanceof KonfigInventoryTidakValidError)) throw e;
    nama.push(...e.variabel);
  }
  let pembayaran: KonfigPembayaran | null = null;
  try {
    // Worker tidak melayani webhook → token callback tidak dibaca (least privilege).
    pembayaran = bacaKonfigPembayaran(env, { bacaTokenCallback: false });
  } catch (e) {
    if (!(e instanceof KonfigPembayaranTidakValidError)) throw e;
    nama.push(...e.variabel);
  }
  if (!hasil.success || inventory === null || pembayaran === null) {
    throw new Error(`Konfigurasi worker tidak valid: ${[...new Set(nama)].join(", ")}`);
  }
  return {
    databaseUrl: hasil.data.DATABASE_URL,
    inventory,
    pembayaran,
    cutoffTertahan: {
      batasMenit: hasil.data.CUTOFF_TERTAHAN_MENIT,
      jendelaMenit: hasil.data.CUTOFF_TERTAHAN_JENDELA_MENIT,
    },
    ttlLockTimeoutMs: hasil.data.TTL_LOCK_TIMEOUT_MS,
  };
}
