// Manifes versi dokumen legal (T-017): `docs/legal/versi.json` → daftar versi + isi + hash.
// Dipakai CLI `muat-legal` (memuat ke `dokumen_legal`) dan API (menyajikan teks versi berlaku).
//
// Hash = SHA-256 isi berkas UTF-8 setelah BOM dibuang dan akhir baris CRLF → LF (checkout Windows /
// autocrlf tidak mengubah hash). Isi berkas yang berubah TANPA versi baru terdeteksi: hash tidak
// cocok dengan `dokumen_legal.hash_isi` → CLI menolak, API tidak menyajikan teks (503).
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { JENIS_LEGAL, type JenisLegal } from "@nekat/shared";

export interface EntriManifesLegal {
  readonly jenis: JenisLegal;
  readonly versi: string;
  /** Path relatif terhadap folder manifes. */
  readonly berkas: string;
  readonly berlakuMulai: Date;
  readonly wajibSetujuUlang: boolean;
  /** Dokumen masih DRAF (belum ditinjau konsultan hukum): CLI menolak tanpa `--izinkan-draf`. */
  readonly draf: boolean;
}

export interface DokumenLegalBerkas extends EntriManifesLegal {
  readonly isi: string;
  readonly hashIsi: Buffer;
}

export class GalatManifesLegal extends Error {
  constructor(pesan: string) {
    super(pesan);
    this.name = "GalatManifesLegal";
  }
}

export const NAMA_MANIFES_LEGAL = "versi.json";
const POLA_VERSI = /^[0-9A-Za-z][0-9A-Za-z.-]{0,31}$/;
const POLA_BERKAS = /^[a-z0-9][a-z0-9/-]*\.md$/;
// ISO 8601 dengan zona waktu eksplisit (Z atau ±hh:mm) agar tidak bergantung zona waktu mesin.
const POLA_WAKTU = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

export function normalisasiIsiLegal(isi: string): string {
  return isi.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
}

export function hashIsiLegal(isi: string): Buffer {
  return createHash("sha256").update(normalisasiIsiLegal(isi), "utf8").digest();
}

function objek(x: unknown, di: string): Record<string, unknown> {
  if (typeof x !== "object" || x === null || Array.isArray(x)) {
    throw new GalatManifesLegal(`${di}: harus objek`);
  }
  return x as Record<string, unknown>;
}

/** Validasi isi manifes (sudah di-parse JSON). Murni; tidak membaca berkas. */
export function periksaManifesLegal(data: unknown): EntriManifesLegal[] {
  const akar = objek(data, "manifes");
  const daftar = akar["dokumen"];
  if (!Array.isArray(daftar) || daftar.length === 0) {
    throw new GalatManifesLegal("manifes: `dokumen` harus larik tidak kosong");
  }
  const hasil: EntriManifesLegal[] = [];
  const kunci = new Set<string>();
  const terakhir = new Map<JenisLegal, number>();
  daftar.forEach((x, i) => {
    const di = `dokumen[${String(i)}]`;
    const o = objek(x, di);
    const { jenis, versi, berkas, berlakuMulai, wajibSetujuUlang, draf } = o;
    if (typeof jenis !== "string" || !(JENIS_LEGAL as readonly string[]).includes(jenis)) {
      throw new GalatManifesLegal(`${di}.jenis tidak dikenal`);
    }
    if (typeof versi !== "string" || !POLA_VERSI.test(versi)) {
      throw new GalatManifesLegal(`${di}.versi tidak valid (huruf/angka/titik/strip, maks 32)`);
    }
    if (
      typeof berkas !== "string" ||
      !POLA_BERKAS.test(berkas) ||
      berkas.split("/").some((s) => s === "" || s === "..")
    ) {
      throw new GalatManifesLegal(`${di}.berkas harus path .md relatif di dalam folder legal`);
    }
    if (typeof berlakuMulai !== "string" || !POLA_WAKTU.test(berlakuMulai)) {
      throw new GalatManifesLegal(`${di}.berlakuMulai harus ISO 8601 dengan zona waktu`);
    }
    const mulai = new Date(berlakuMulai);
    if (Number.isNaN(mulai.getTime())) {
      throw new GalatManifesLegal(`${di}.berlakuMulai tidak valid`);
    }
    if (typeof wajibSetujuUlang !== "boolean") {
      throw new GalatManifesLegal(`${di}.wajibSetujuUlang harus boolean`);
    }
    if (draf !== undefined && typeof draf !== "boolean") {
      throw new GalatManifesLegal(`${di}.draf harus boolean`);
    }
    const j = jenis as JenisLegal;
    const k = `${j}\u0000${versi}`;
    if (kunci.has(k)) throw new GalatManifesLegal(`${di}: ${j} versi ${versi} ganda`);
    kunci.add(k);
    // Urutan versi per jenis = urutan berlaku; seri ditolak (versi berlaku harus tunggal).
    const sebelum = terakhir.get(j);
    if (sebelum !== undefined && mulai.getTime() <= sebelum) {
      throw new GalatManifesLegal(
        `${di}: berlakuMulai ${j} harus lebih baru dari versi sebelumnya di manifes`,
      );
    }
    terakhir.set(j, mulai.getTime());
    hasil.push({
      jenis: j,
      versi,
      berkas,
      berlakuMulai: mulai,
      wajibSetujuUlang,
      draf: draf ?? false,
    });
  });
  return hasil;
}

/** Baca manifes + semua berkas yang dirujuknya. Berkas hilang → galat. */
export async function bacaDokumenLegal(folder: string): Promise<DokumenLegalBerkas[]> {
  const akar = path.resolve(folder);
  let mentah: string;
  try {
    mentah = await readFile(path.join(akar, NAMA_MANIFES_LEGAL), "utf8");
  } catch {
    throw new GalatManifesLegal(`manifes ${NAMA_MANIFES_LEGAL} tidak ditemukan di ${akar}`);
  }
  let data: unknown;
  try {
    data = JSON.parse(mentah);
  } catch {
    throw new GalatManifesLegal(`manifes ${NAMA_MANIFES_LEGAL} bukan JSON yang valid`);
  }
  const entri = periksaManifesLegal(data);
  return Promise.all(
    entri.map(async (e) => {
      const lokasi = path.resolve(akar, e.berkas);
      if (!lokasi.startsWith(akar + path.sep)) {
        throw new GalatManifesLegal(`berkas ${e.berkas} di luar folder legal`);
      }
      let isi: string;
      try {
        isi = normalisasiIsiLegal(await readFile(lokasi, "utf8"));
      } catch {
        throw new GalatManifesLegal(`berkas ${e.berkas} tidak bisa dibaca`);
      }
      return { ...e, isi, hashIsi: hashIsiLegal(isi) };
    }),
  );
}
