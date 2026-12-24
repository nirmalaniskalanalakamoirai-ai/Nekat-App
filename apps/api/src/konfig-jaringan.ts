// Penjaga start konfigurasi jaringan API (T-057, audit keamanan pra-rilis T-046).
//
// 1. TRUST_PROXY (CWE-770/348): di staging/production, API yang mendengarkan alamat NON-loopback tanpa
//    TRUST_PROXY hampir pasti berada di belakang reverse proxy yang tidak dipercaya → semua klien terlihat
//    dari IP proxy (satu bucket batas laju: penyerang bisa mengunci login admin / webhook untuk semua orang).
//    Start DITOLAK kecuali opt-out eksplisit `TRUST_PROXY_TIDAK_ADA=1` ("API langsung di internet tanpa
//    proxy").
// 2. Endpoint kode OTP dev (CWE-200): bila endpoint dev akan didaftarkan (WA_MODE=log + NODE_ENV
//    development/test) dan HOST bukan loopback, DEV_OTP_TOKEN WAJIB diisi.
// 3. HOST bawaan: development/test → 127.0.0.1 (tidak terbuka ke jaringan tanpa sengaja); staging/
//    production → 0.0.0.0 (perilaku lama, container).
//
// Pesan galat hanya menyebut nama variabel, tidak pernah nilainya (ADR-0001 §6).

/** Host loopback: hanya bisa dihubungi dari mesin yang sama. */
export function hostLoopback(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (h === "localhost" || h === "::1" || h === "[::1]") return true;
  // 127.0.0.0/8 (IPv4 loopback), termasuk bentuk IPv4-mapped IPv6.
  return /^(::ffff:)?127(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(h);
}

/** HOST bila env kosong: dev/test hanya loopback; staging/production semua antarmuka (container). */
export function hostBawaan(nodeEnv: string): string {
  return nodeEnv === "development" || nodeEnv === "test" ? "127.0.0.1" : "0.0.0.0";
}

export interface MasukanCekJaringan {
  readonly nodeEnv: string;
  readonly host: string;
  readonly trustProxy: readonly string[];
  /** `TRUST_PROXY_TIDAK_ADA=1`: API sengaja langsung di internet tanpa reverse proxy. */
  readonly tanpaProxy: boolean;
  /** Endpoint kode OTP dev akan didaftarkan (WA_MODE=log + NODE_ENV development/test). */
  readonly endpointDev: boolean;
  /** DEV_OTP_TOKEN terisi (sah). */
  readonly adaTokenDev: boolean;
}

export interface HasilCekJaringan {
  /** Nama variabel yang membuat start ditolak. */
  readonly galat: readonly string[];
  /** Penjelasan per galat (tanpa nilai). */
  readonly pesan: readonly string[];
  /** Peringatan (tidak menahan start). */
  readonly peringatan: readonly string[];
}

export function cekKonfigJaringan(m: MasukanCekJaringan): HasilCekJaringan {
  const galat: string[] = [];
  const pesan: string[] = [];
  const peringatan: string[] = [];
  const loopback = hostLoopback(m.host);
  const rilis = m.nodeEnv === "production" || m.nodeEnv === "staging";
  const adaProxy = m.trustProxy.length > 0;

  if (adaProxy && m.tanpaProxy) {
    galat.push("TRUST_PROXY_TIDAK_ADA");
    pesan.push(
      "TRUST_PROXY_TIDAK_ADA=1 bertentangan dengan TRUST_PROXY yang terisi: pilih salah satu",
    );
  }
  if (rilis && !adaProxy && !m.tanpaProxy) {
    if (!loopback) {
      galat.push("TRUST_PROXY");
      pesan.push(
        "TRUST_PROXY kosong di staging/production dengan HOST bukan loopback: isi alamat/CIDR reverse proxy, " +
          "atau set TRUST_PROXY_TIDAK_ADA=1 bila API memang langsung di internet tanpa proxy",
      );
    } else {
      peringatan.push(
        "TRUST_PROXY kosong padahal HOST loopback (API di belakang proxy lokal): semua klien terlihat dari IP proxy",
      );
    }
  }
  if (m.endpointDev && !loopback && !m.adaTokenDev) {
    galat.push("DEV_OTP_TOKEN");
    pesan.push(
      "DEV_OTP_TOKEN wajib diisi bila endpoint kode OTP dev aktif dan HOST bukan loopback (127.0.0.1/::1/localhost)",
    );
  }
  return { galat, pesan, peringatan };
}
