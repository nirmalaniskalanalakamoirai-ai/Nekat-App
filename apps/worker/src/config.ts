import {
  bacaKonfigInventory,
  bacaKonfigPembayaran,
  bacaKonfigWhatsApp,
  KonfigWhatsAppTidakValidError,
  type KonfigWhatsApp,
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
  // T-035: laju kirim WA per proses (pesan/detik, 1–80). DEFAULT 20 (T-010 §3.2, di bawah batas Meta).
  WA_KIRIM_PER_DETIK: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? "20" : v.trim()))
    .pipe(z.string().regex(/^\d{1,2}$/))
    .transform(Number)
    .pipe(z.number().int().min(1).max(80)),
  // T-069 J-04: jendela retry terbit otomatis dalam satu run (detik, 10–600). DEFAULT 60 (N-07, nilai teknis).
  TERBIT_OTOMATIS_MAKS_DETIK: z
    .string()
    .optional()
    .transform((v) => (v === undefined || v.trim() === "" ? "60" : v.trim()))
    .pipe(z.string().regex(/^\d{1,3}$/))
    .transform(Number)
    .pipe(z.number().int().min(10).max(600)),
  // T-069: config/lokasi.json (koordinat gudang untuk ongkir antar saat terbit otomatis; sama dengan API).
  LOKASI_CONFIG: z.string().min(1).default("config/lokasi.json"),
  // T-069: kunci HMAC versi harga baris tagihan — WAJIB sama dengan API (min 32, maks 512, tanpa trim). Kosong atau
  // tidak sah → J-04 tidak didaftarkan (gagal tertutup HANYA untuk J-04; job lain tetap jalan), lihat bawah.
  VERSI_HARGA_KUNCI: z.string().optional(),
});

type Env = Readonly<Record<string, string | undefined>>;

function dariBase64(v: string): Buffer | null {
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return null;
  return Buffer.from(v.replace(/-/g, "+").replace(/_/g, "/"), "base64");
}

/**
 * Kunci HMAC nomor HP (HP_HMAC_KUNCI[_VERSI|_LAMA], format sama dengan API T-016). Worker hanya memakainya
 * untuk daftar izin sandbox WA (T-010 §3.2). Kosong = peta kosong (mode log/meta tidak membutuhkannya).
 */
export function bacaKunciHp(env: Env, salah: string[]): Map<number, Buffer> {
  const peta = new Map<number, Buffer>();
  const v = env["HP_HMAC_KUNCI"]?.trim();
  if (v === undefined || v === "") return peta;
  const b = dariBase64(v);
  const vv = env["HP_HMAC_KUNCI_VERSI"]?.trim() ?? "";
  const versiTeks = vv === "" ? "1" : vv;
  const versi = /^\d{1,5}$/.test(versiTeks) ? Number(versiTeks) : Number.NaN;
  if (!b || b.length < 32) salah.push("HP_HMAC_KUNCI");
  if (!(versi >= 1 && versi <= 32767)) salah.push("HP_HMAC_KUNCI_VERSI");
  if (b && b.length >= 32 && versi >= 1 && versi <= 32767) peta.set(versi, b);
  for (const e of (env["HP_HMAC_KUNCI_LAMA"] ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter((x) => x !== "")) {
    const m = /^v([1-9][0-9]{0,4}):(.+)$/.exec(e);
    const vl = Number(m?.[1]);
    const kl = m?.[2] ? dariBase64(m[2]) : null;
    if (!kl || kl.length < 32 || peta.has(vl) || vl > 32767) {
      salah.push("HP_HMAC_KUNCI_LAMA");
      break;
    }
    peta.set(vl, kl);
  }
  return peta;
}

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
  /**
   * Gateway WA untuk pengirim outbox (T-035). Pagar mode sama dengan API (T-016). null = `WA_MODE` tidak
   * diisi → job WA tidak didaftarkan (peringatan saat start; API production sudah wajib `meta`).
   */
  readonly whatsapp: KonfigWhatsApp | null;
  /** Kunci HMAC nomor HP per versi (daftar izin sandbox). */
  readonly kunciHp: ReadonlyMap<number, Buffer>;
  readonly waKirimPerDetik: number;
  /** T-069 J-04 terbit otomatis (K-39). `versiHargaKunci` null → job tidak didaftarkan (peringatan saat start). */
  readonly terbitOtomatis: {
    readonly maksDetik: number;
    readonly lokasiConfig: string;
    readonly versiHargaKunci: string | null;
    /** Terisi tetapi tidak sah (panjang di luar 32–512, sama dengan API) → J-04 tidak aktif + peringatan. */
    readonly versiHargaKunciTidakSah: boolean;
  };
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
  const kunciHp = bacaKunciHp(env, nama);
  let whatsapp: KonfigWhatsApp | null = null;
  const modeWa = env["WA_MODE"]?.trim();
  if (modeWa !== undefined && modeWa !== "") {
    try {
      whatsapp = bacaKonfigWhatsApp(env, { versiKunciHp: [...kunciHp.keys()] });
    } catch (e) {
      if (!(e instanceof KonfigWhatsAppTidakValidError)) throw e;
      nama.push(...e.variabel);
    }
  }
  if (!hasil.success || inventory === null || pembayaran === null || nama.length > 0) {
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
    whatsapp,
    kunciHp,
    waKirimPerDetik: hasil.data.WA_KIRIM_PER_DETIK,
    terbitOtomatis: {
      maksDetik: hasil.data.TERBIT_OTOMATIS_MAKS_DETIK,
      lokasiConfig: hasil.data.LOKASI_CONFIG,
      ...kunciVersiHarga(hasil.data.VERSI_HARGA_KUNCI),
    },
  };
}

/** Validasi identik dengan API (`z.string().min(32).max(512)`, "" = kosong). Nilai tidak pernah dicatat. */
function kunciVersiHarga(v: string | undefined): {
  versiHargaKunci: string | null;
  versiHargaKunciTidakSah: boolean;
} {
  if (v === undefined || v === "") return { versiHargaKunci: null, versiHargaKunciTidakSah: false };
  const sah = v.length >= 32 && v.length <= 512;
  return { versiHargaKunci: sah ? v : null, versiHargaKunciTidakSah: !sah };
}
