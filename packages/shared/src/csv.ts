// Sel & baris CSV aman untuk berkas yang DIUNDUH admin (T-039, dipindah ke shared di T-038 agar web memakai
// implementasi yang sama untuk laporan impor). Mencegah injeksi formula spreadsheet (CWE-1236).

/** Sel CSV aman: kutip ganda, dan cegah injeksi formula spreadsheet (=, +, -, @, tab, CR). */
export function selCsv(nilai: string | number | null): string {
  if (nilai === null) return "";
  let s = typeof nilai === "number" ? String(nilai) : nilai;
  // Spreadsheet mengabaikan spasi awal & mengenali tanda lebar penuh (＝＋－＠) sebagai formula.
  if (typeof nilai === "string" && /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/.test(s.trimStart())) {
    s = `'${s}`;
  }
  // `;` & tab ikut dikutip: Excel berlokal id-ID memakai `;` sebagai pemisah daftar, sehingga
  // sel tanpa kutip bisa terpecah dan potongan setelah `;` (mis. `=1+1`) dievaluasi sebagai formula.
  return /[",;\t\r\n']/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Baris CSV (pemisah koma, akhir CRLF sesuai RFC 4180). */
export function barisCsv(sel: readonly (string | number | null)[]): string {
  return `${sel.map(selCsv).join(",")}\r\n`;
}
