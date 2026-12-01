import { useState, useSyncExternalStore } from "react";
import { bacaDitutupPada, deteksiIos, KUNCI_DITUTUP, modeAjakan } from "./pasang-logika";
import {
  ambilPromptPasang,
  langgananPasang,
  lepasPromptPasang,
  sudahTerpasangSesiIni,
} from "./pasang";

// H-06 "Tambah ke layar utama". Dipasang di H-05/H-11 setelah aksi bernilai (ikut grup / bayar),
// bukan saat pertama buka (T-007 §H-06). `beforeinstallprompt` ditangkap global (pasang.ts).

function sudahTerpasang(): boolean {
  try {
    return (
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as Navigator & { standalone?: boolean }).standalone === true ||
      sudahTerpasangSesiIni()
    );
  } catch {
    return false;
  }
}

function bacaDitutup(): number | null {
  try {
    return bacaDitutupPada(localStorage.getItem(KUNCI_DITUTUP));
  } catch {
    return null;
  }
}

function catatDitutup() {
  try {
    localStorage.setItem(KUNCI_DITUTUP, String(Date.now()));
  } catch {
    // Penyimpanan tidak tersedia (mode privat): ajakan bisa muncul lagi, tidak apa-apa.
  }
}

export function AjakanPasang({ menempel = true }: { menempel?: boolean }) {
  const prompt = useSyncExternalStore(langgananPasang, ambilPromptPasang, () => null);
  const [ditutup, setDitutup] = useState(false);
  const [ditutupPada] = useState(bacaDitutup);
  const [sekarang] = useState(() => Date.now());
  const [ios] = useState(() => deteksiIos(navigator.userAgent, navigator.maxTouchPoints));

  const mode = ditutup
    ? null
    : modeAjakan({
        terpasang: sudahTerpasang(),
        ditutupPada,
        sekarang,
        adaPrompt: prompt !== null,
        ios,
      });
  if (!mode) return null;

  const tutup = () => {
    catatDitutup();
    setDitutup(true);
  };

  const pasang = async () => {
    if (!prompt) return;
    lepasPromptPasang();
    try {
      await prompt.prompt();
      const pilihan = await prompt.userChoice;
      if (pilihan.outcome === "dismissed") catatDitutup();
    } catch {
      // Prompt kedaluwarsa/dipakai: sembunyikan saja.
    }
    setDitutup(true);
  };

  return (
    <div
      className={`${menempel ? "pasang " : ""}card l-stack l-stack--sm`}
      role="region"
      aria-label="Pasang aplikasi NEKAT"
    >
      <p>Pasang NEKAT di layar HP biar gampang cek grup.</p>
      {mode === "PETUNJUK_IOS" && (
        <ol className="pasang__langkah">
          <li>Ketuk ikon Bagikan (kotak dengan panah ke atas) di Safari.</li>
          <li>Pilih &ldquo;Tambah ke Layar Utama&rdquo;.</li>
        </ol>
      )}
      <div className="l-cluster">
        {mode === "PROMPT" && (
          <button type="button" className="btn btn--primary" onClick={() => void pasang()}>
            Pasang
          </button>
        )}
        <button type="button" className="btn btn--ghost" onClick={tutup}>
          Nanti saja
        </button>
      </div>
    </div>
  );
}
