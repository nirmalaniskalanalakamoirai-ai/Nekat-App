// Pesan galat aksi lingkaran (role="alert") + aksi lanjutan + hitung mundur Retry-After (429 / 503, §9).
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { linkPersetujuan } from "../legal/tujuan";
import { linkMasuk } from "../masuk/tujuan";
import type { PesanGalatLingkaran } from "./logika";

/** Hitung mundur dari `detik`. Nilai awal hanya dibaca sekali: reset lewat `key` di pemanggil. */
export function useHitungMundur(detik: number | null): number {
  const [sisa, setSisa] = useState(detik ?? 0);
  useEffect(() => {
    if (sisa <= 0) return;
    const t = window.setTimeout(() => {
      setSisa((n) => n - 1);
    }, 1000);
    return () => {
      window.clearTimeout(t);
    };
  }, [sisa]);
  return sisa;
}

export function PesanGalatLingkaranKotak({
  p,
  asal,
  onCobaLagi,
}: {
  p: PesanGalatLingkaran;
  /** Path halaman ini (kembali setelah masuk / H-08). */
  asal: string;
  onCobaLagi?: () => void;
}) {
  const sisa = useHitungMundur(p.tunggu);
  return (
    <div className="grup__galat l-stack l-stack--sm" role="alert">
      <p>{p.pesan}</p>
      {p.aksi === "COBA_LAGI" && sisa > 0 && (
        <p aria-live="polite">Coba lagi dalam {String(sisa)} detik.</p>
      )}
      {p.aksi === "MASUK" && (
        <Link to={linkMasuk(asal)} className="btn btn--primary btn--block">
          Masuk
        </Link>
      )}
      {p.aksi === "SETUJU_SK" && (
        <Link to={linkPersetujuan(asal)} className="btn btn--primary btn--block">
          Baca &amp; setujui
        </Link>
      )}
      {p.aksi === "COBA_LAGI" && onCobaLagi && (
        <button
          type="button"
          className="btn btn--secondary btn--block"
          onClick={onCobaLagi}
          disabled={sisa > 0}
        >
          Coba lagi
        </button>
      )}
    </div>
  );
}
