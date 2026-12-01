// Pengurai Markdown MINIMAL untuk dokumen legal (T-017). Hanya sintaks yang dipakai docs/legal/:
// judul (#–###), paragraf, daftar bernomor/berbutir, tabel pipa, garis (---), **tebal**, *miring*.
// Hasilnya struktur data; komponen merendernya sebagai elemen React (TANPA innerHTML), sehingga
// isi dokumen tidak pernah dieksekusi sebagai HTML.

export interface Sebaris {
  readonly teks: string;
  readonly tebal?: boolean;
  readonly miring?: boolean;
}

export type BlokMd =
  | { readonly jenis: "judul"; readonly level: 1 | 2 | 3; readonly isi: Sebaris[] }
  | { readonly jenis: "paragraf"; readonly baris: Sebaris[][] }
  | { readonly jenis: "daftar"; readonly bernomor: boolean; readonly butir: Sebaris[][] }
  | { readonly jenis: "tabel"; readonly kepala: Sebaris[][]; readonly isi: Sebaris[][][] }
  | { readonly jenis: "garis" };

/** `**tebal**` dan `*miring*` (tidak bersarang). Penanda tanpa pasangan dibiarkan sebagai teks. */
export function uraiSebaris(teks: string): Sebaris[] {
  const hasil: Sebaris[] = [];
  const pola = /\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*/g;
  let awal = 0;
  for (const m of teks.matchAll(pola)) {
    if (m.index > awal) hasil.push({ teks: teks.slice(awal, m.index) });
    if (m[1] !== undefined) hasil.push({ teks: m[1], tebal: true });
    else if (m[2] !== undefined) hasil.push({ teks: m[2], miring: true });
    awal = m.index + m[0].length;
  }
  if (awal < teks.length) hasil.push({ teks: teks.slice(awal) });
  return hasil;
}

const RE_JUDUL = /^(#{1,3})\s+(.*)$/;
const RE_BERNOMOR = /^\d+\.\s+(.*)$/;
const RE_BUTIR = /^[-*]\s+(.*)$/;
const RE_GARIS = /^(-{3,}|\*{3,})$/;
const RE_PEMISAH_TABEL = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;

function selTabel(baris: string): string[] {
  return baris
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((s) => s.trim());
}

export function uraiMarkdown(md: string): BlokMd[] {
  const baris = md.replace(/\r\n?/g, "\n").split("\n");
  const blok: BlokMd[] = [];
  let i = 0;
  while (i < baris.length) {
    const b = (baris[i] ?? "").trimEnd();
    if (b.trim() === "") {
      i++;
      continue;
    }
    const judul = RE_JUDUL.exec(b);
    if (judul) {
      const level = Math.min(3, judul[1]?.length ?? 1) as 1 | 2 | 3;
      blok.push({ jenis: "judul", level, isi: uraiSebaris(judul[2] ?? "") });
      i++;
      continue;
    }
    if (RE_GARIS.test(b.trim())) {
      blok.push({ jenis: "garis" });
      i++;
      continue;
    }
    if (b.trimStart().startsWith("|") && RE_PEMISAH_TABEL.test((baris[i + 1] ?? "").trim())) {
      const kepala = selTabel(b).map(uraiSebaris);
      i += 2;
      const isi: Sebaris[][][] = [];
      while (i < baris.length && (baris[i] ?? "").trimStart().startsWith("|")) {
        isi.push(selTabel(baris[i] ?? "").map(uraiSebaris));
        i++;
      }
      blok.push({ jenis: "tabel", kepala, isi });
      continue;
    }
    const bernomor = RE_BERNOMOR.test(b);
    if (bernomor || RE_BUTIR.test(b)) {
      const re = bernomor ? RE_BERNOMOR : RE_BUTIR;
      const butir: Sebaris[][] = [];
      while (i < baris.length) {
        const m = re.exec((baris[i] ?? "").trimEnd());
        if (!m) break;
        butir.push(uraiSebaris(m[1] ?? ""));
        i++;
      }
      blok.push({ jenis: "daftar", bernomor, butir });
      continue;
    }
    // Paragraf: baris berurutan sampai baris kosong / awal blok lain. Pindah baris dipertahankan.
    const isi: Sebaris[][] = [];
    while (i < baris.length) {
      const x = (baris[i] ?? "").trimEnd();
      // Baris pertama selalu masuk (mis. "| teks" tanpa pemisah tabel) agar tidak berputar tanpa akhir.
      if (
        isi.length > 0 &&
        (x.trim() === "" ||
          RE_JUDUL.test(x) ||
          RE_GARIS.test(x.trim()) ||
          RE_BERNOMOR.test(x) ||
          RE_BUTIR.test(x) ||
          x.trimStart().startsWith("|"))
      ) {
        break;
      }
      if (x.trim() === "") break;
      isi.push(uraiSebaris(x));
      i++;
    }
    blok.push({ jenis: "paragraf", baris: isi });
  }
  return blok;
}
