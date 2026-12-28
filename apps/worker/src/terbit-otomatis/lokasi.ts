// T-069: config/lokasi.json untuk worker J-04 (koordinat gudang asal ongkir antar). Format & validasi SAMA dengan
// API (`bacaKonfigLokasi` @nekat/shared). null = berkas tidak ada → J-04 tidak didaftarkan.
import { readFile } from "node:fs/promises";
import { bacaKonfigLokasi, type KonfigLokasi } from "@nekat/shared";

export async function muatKonfigLokasiWorker(path: string): Promise<KonfigLokasi | null> {
  let isi: string;
  try {
    isi = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
  return bacaKonfigLokasi(JSON.parse(isi) as unknown);
}
