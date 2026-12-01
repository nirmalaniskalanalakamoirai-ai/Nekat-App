// Penangkap `beforeinstallprompt` global (T-024). Event ini bisa datang sebelum halaman grup dirender,
// jadi ditangkap sejak aplikasi dimuat (main.tsx) dan disimpan sampai ajakan H-06 ditampilkan.

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let tertunda: BeforeInstallPromptEvent | null = null;
let terpasangSesiIni = false;
const pendengar = new Set<() => void>();

function beri() {
  for (const cb of pendengar) cb();
}

let sudahMulai = false;
export function mulaiTangkapPasang(): void {
  if (sudahMulai || typeof window === "undefined") return;
  sudahMulai = true;
  window.addEventListener("beforeinstallprompt", (e) => {
    // Cegah mini-infobar bawaan Chrome: ajakan ditampilkan setelah aksi bernilai (H-06).
    e.preventDefault();
    tertunda = e as BeforeInstallPromptEvent;
    beri();
  });
  window.addEventListener("appinstalled", () => {
    tertunda = null;
    terpasangSesiIni = true;
    beri();
  });
}

export function ambilPromptPasang(): BeforeInstallPromptEvent | null {
  return tertunda;
}

export function sudahTerpasangSesiIni(): boolean {
  return terpasangSesiIni;
}

/** Prompt hanya bisa dipakai sekali. */
export function lepasPromptPasang(): void {
  tertunda = null;
  beri();
}

export function langgananPasang(cb: () => void): () => void {
  pendengar.add(cb);
  return () => {
    pendengar.delete(cb);
  };
}
