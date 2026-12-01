// Halaman publik dokumen legal (T-017): `/legal/syarat` dan `/legal/privasi`. Tanpa login.
import type { SlugLegal } from "@nekat/shared";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { GalatMasuk } from "../masuk/api";
import { apiLegal, type DokumenLegal } from "./api";
import { DokumenMarkdown } from "./Markdown";
import "./legal.css";

const FORMAT_TANGGAL = new Intl.DateTimeFormat("id-ID", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "Asia/Jakarta",
});

export function formatBerlaku(iso: string): string {
  return FORMAT_TANGGAL.format(new Date(iso));
}

/** `versi` diisi → kunci & URL per versi (H-08: teks yang dibaca = versi yang disetujui). */
export function useDokumenLegal(slug: SlugLegal, aktif = true, versi?: string) {
  return useQuery<DokumenLegal>({
    queryKey: ["legal", slug, versi ?? "berlaku"],
    queryFn: () => apiLegal.dokumen(slug, versi),
    enabled: aktif,
    staleTime: 60_000,
    retry: 1,
  });
}

export function MetaDokumen({ d }: { d: DokumenLegal }) {
  return (
    <p className="legal-meta">
      Versi {d.versi} · berlaku sejak {formatBerlaku(d.berlakuMulai)}
    </p>
  );
}

export function GalatDokumen({ err, ulang }: { err: unknown; ulang: () => void }) {
  const pesan =
    err instanceof GalatMasuk && err.status !== 0
      ? "Dokumen belum bisa ditampilkan. Coba lagi nanti."
      : "Gagal memuat. Periksa sinyal lalu coba lagi.";
  return (
    <div className="card l-stack l-stack--sm" role="alert">
      <p className="legal-galat">{pesan}</p>
      <button type="button" className="btn btn--secondary" onClick={ulang}>
        Coba lagi
      </button>
    </div>
  );
}

export function HalamanLegal({ slug }: { slug: SlugLegal }) {
  const q = useDokumenLegal(slug);
  const lain: { ke: string; label: string } =
    slug === "syarat"
      ? { ke: "/legal/privasi", label: "Baca Kebijakan Privasi" }
      : { ke: "/legal/syarat", label: "Baca Syarat & Ketentuan" };
  return (
    <article className="legal l-stack" aria-busy={q.isPending || undefined}>
      {q.isPending ? (
        <p className="legal-meta" role="status">
          Memuat dokumen…
        </p>
      ) : q.isError ? (
        <>
          <h1>{slug === "syarat" ? "Syarat & Ketentuan" : "Kebijakan Privasi"}</h1>
          <GalatDokumen err={q.error} ulang={() => void q.refetch()} />
        </>
      ) : (
        <>
          <MetaDokumen d={q.data} />
          <DokumenMarkdown isi={q.data.isi} />
        </>
      )}
      <p>
        <Link to={lain.ke}>{lain.label}</Link>
      </p>
    </article>
  );
}
