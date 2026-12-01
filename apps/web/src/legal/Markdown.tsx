// Render dokumen legal dari hasil `uraiMarkdown` sebagai elemen React (teks saja, tanpa innerHTML).
import { Fragment } from "react";
import { uraiMarkdown, type Sebaris } from "./markdown";

function Baris({ isi }: { isi: readonly Sebaris[] }) {
  return (
    <>
      {isi.map((s, i) =>
        s.tebal ? (
          <strong key={i}>{s.teks}</strong>
        ) : s.miring ? (
          <em key={i}>{s.teks}</em>
        ) : (
          <Fragment key={i}>{s.teks}</Fragment>
        ),
      )}
    </>
  );
}

/**
 * @param turunJudul tambahkan ke level judul (mis. 1 di dalam lembar yang sudah punya h2) agar
 *   urutan judul halaman tetap benar untuk pembaca layar.
 */
export function DokumenMarkdown({ isi, turunJudul = 0 }: { isi: string; turunJudul?: number }) {
  const blok = uraiMarkdown(isi);
  return (
    <div className="legal-dok">
      {blok.map((b, i) => {
        switch (b.jenis) {
          case "judul": {
            const level = Math.min(6, b.level + turunJudul);
            const Tag = `h${String(level)}` as "h1" | "h2" | "h3" | "h4" | "h5" | "h6";
            return (
              <Tag key={i} className={`legal-dok__h${String(b.level)}`}>
                <Baris isi={b.isi} />
              </Tag>
            );
          }
          case "paragraf":
            return (
              <p key={i}>
                {b.baris.map((x, j) => (
                  <Fragment key={j}>
                    {j > 0 ? <br /> : null}
                    <Baris isi={x} />
                  </Fragment>
                ))}
              </p>
            );
          case "daftar": {
            const Tag = b.bernomor ? "ol" : "ul";
            return (
              <Tag key={i}>
                {b.butir.map((x, j) => (
                  <li key={j}>
                    <Baris isi={x} />
                  </li>
                ))}
              </Tag>
            );
          }
          case "tabel":
            return (
              <div
                key={i}
                className="legal-dok__tabel"
                role="region"
                aria-label="Tabel"
                tabIndex={0}
              >
                <table>
                  <thead>
                    <tr>
                      {b.kepala.map((x, j) => (
                        <th key={j} scope="col">
                          <Baris isi={x} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.isi.map((r, j) => (
                      <tr key={j}>
                        {r.map((x, k) => (
                          <td key={k}>
                            <Baris isi={x} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "garis":
            return <hr key={i} />;
        }
      })}
    </div>
  );
}
