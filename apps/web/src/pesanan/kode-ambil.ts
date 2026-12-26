// T-062 (PK-11): logika tampilan kode ambil drop point untuk pemilik paket. Web tidak mengimpor @nekat/domain
// (ADR-0001 §3.1); format disalin dari domain `formatKodeAmbil` dan dites sama.
import { kodeAmbilPesananSchema, type KodeAmbilPesanan } from "@nekat/shared";
import { jamWib } from "../tagihan/format";
import { GalatPesanan } from "./api";

/** `ABC-DEF` (dua kelompok tiga simbol, mudah dibacakan ke petugas). */
export function tampilKodeAmbil(kode: string): string {
  const k = kode.replace(/[\s-]/g, "").toUpperCase();
  return k.length === 6 ? `${k.slice(0, 3)}-${k.slice(3)}` : k;
}

/** Kode dibacakan per karakter untuk pembaca layar ("A B 3, K 9 Z"). */
export function ejaKodeAmbil(kode: string): string {
  const k = kode.replace(/[\s-]/g, "").toUpperCase();
  return `${k.slice(0, 3).split("").join(" ")}, ${k.slice(3).split("").join(" ")}`;
}

export const T_KODE = {
  judul: "Kode ambil",
  tunjukkan: (dp: string | null) =>
    dp
      ? `Tunjukkan kode ini ke petugas ${dp} saat mengambil paket.`
      : "Tunjukkan kode ini ke petugas drop point saat mengambil paket.",
  rahasia: "Jangan bagikan kode ke orang lain. Kode tidak dikirim lewat WhatsApp.",
  terkunci: (iso: string) =>
    `Kode salah dimasukkan berulang kali. Serah dengan kode dikunci sampai ${jamWib(iso)} WIB; petugas akan mencocokkan identitasmu.`,
  memuat: "Memuat kode ambil…",
  gagal: "Kode ambil belum bisa dimuat.",
  cobaLagi: "Coba lagi",
} as const;

/** Pesan untuk galat; pesan server dipakai untuk 503 (nonaktif/gangguan) & 429. */
export function pesanGalatKodeAmbil(e: unknown): string {
  if (e instanceof GalatPesanan && (e.status === 503 || e.status === 429)) return e.message;
  return T_KODE.gagal;
}

export async function ambilKodeAmbil(url: string): Promise<KodeAmbilPesanan> {
  let r: Response;
  try {
    r = await fetch(url, {
      headers: { accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    throw new GalatPesanan(0, "JARINGAN", "Gagal terhubung. Periksa sinyal lalu coba lagi.");
  }
  const isi = (await r.json().catch(() => null)) as unknown;
  if (!r.ok) {
    const g = isi as { kode?: unknown; pesan?: unknown } | null;
    throw new GalatPesanan(
      r.status,
      typeof g?.kode === "string" ? g.kode : `HTTP_${String(r.status)}`,
      typeof g?.pesan === "string" ? g.pesan : T_KODE.gagal,
    );
  }
  const h = kodeAmbilPesananSchema.safeParse(isi);
  if (!h.success) throw new GalatPesanan(502, "RESPONS_TIDAK_VALID", T_KODE.gagal);
  return h.data;
}
