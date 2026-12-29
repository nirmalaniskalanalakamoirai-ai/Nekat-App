// Penentuan zona layanan (keputusan #5: radius 2–3 km skala kelurahan, dari drop point).
// Fungsi murni: koordinat & radius datang dari config/lokasi.json (M7), bukan dari DB.
import { RADIUS_MAKS_METER, RADIUS_MIN_METER } from "@nekat/shared";

export { RADIUS_MAKS_METER, RADIUS_MIN_METER };

export interface Koordinat {
  readonly lat: number;
  readonly lng: number;
}

export interface DropPointZona extends Koordinat {
  readonly kode: string;
  readonly nama: string;
  /** 2.000–3.000 m (keputusan #5). */
  readonly radiusMeter: number;
}

export interface ZonaLayanan {
  readonly kode: string;
  readonly namaKelurahan: string;
  readonly dropPoint: readonly DropPointZona[];
}

export type HasilZona =
  | {
      readonly status: "DALAM_ZONA";
      readonly zonaKode: string;
      readonly namaKelurahan: string;
      readonly dropPointKode: string;
      readonly dropPointNama: string;
      /** Dibulatkan ke 10 m terdekat agar tidak membocorkan posisi persis. */
      readonly jarakMeter: number;
    }
  | { readonly status: "DI_LUAR_ZONA" };

const JARI_JARI_BUMI_METER = 6_371_008.8;

export function koordinatValid(k: Koordinat): boolean {
  return (
    Number.isFinite(k.lat) &&
    Number.isFinite(k.lng) &&
    Math.abs(k.lat) <= 90 &&
    Math.abs(k.lng) <= 180
  );
}

/** Jarak lingkaran besar (haversine) dalam meter. */
export function jarakMeter(a: Koordinat, b: Koordinat): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * JARI_JARI_BUMI_METER * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * F2-08 (T-078a): selisih jarak ≤ nilai ini dianggap SERI (toleransi floating point haversine). Nilai teknis,
 * bukan angka bisnis.
 */
export const TOLERANSI_SERI_METER = 1;

const bandingKode = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Drop point TERDEKAT yang radiusnya mencakup lokasi pembeli. Bila beberapa zona tumpang tindih,
 * yang terdekat menang. Jarak seri (selisih ≤ `TOLERANSI_SERI_METER`) → `zona.kode` alfabet, lalu
 * `dropPoint.kode` alfabet (F2-08), sehingga hasil tidak bergantung urutan berkas config.
 */
export function tentukanZona(lokasi: Koordinat, daftarZona: readonly ZonaLayanan[]): HasilZona {
  if (!koordinatValid(lokasi)) return { status: "DI_LUAR_ZONA" };
  let terbaik: { zona: ZonaLayanan; dp: DropPointZona; jarak: number } | null = null;
  for (const zona of daftarZona) {
    for (const dp of zona.dropPoint) {
      const jarak = jarakMeter(lokasi, dp);
      if (jarak > dp.radiusMeter) continue;
      if (terbaik === null || jarak < terbaik.jarak - TOLERANSI_SERI_METER) {
        terbaik = { zona, dp, jarak };
        continue;
      }
      if (jarak > terbaik.jarak + TOLERANSI_SERI_METER) continue;
      // Seri: kode zona alfabet, lalu kode drop point alfabet.
      const z = bandingKode(zona.kode, terbaik.zona.kode);
      if (z < 0 || (z === 0 && bandingKode(dp.kode, terbaik.dp.kode) < 0)) {
        terbaik = { zona, dp, jarak };
      }
    }
  }
  if (!terbaik) return { status: "DI_LUAR_ZONA" };
  return {
    status: "DALAM_ZONA",
    zonaKode: terbaik.zona.kode,
    namaKelurahan: terbaik.zona.namaKelurahan,
    dropPointKode: terbaik.dp.kode,
    dropPointNama: terbaik.dp.nama,
    jarakMeter: Math.round(terbaik.jarak / 10) * 10,
  };
}

/** Zona config untuk cek tumpang tindih (gudang ikut disebut di peringatan). */
export interface ZonaBergudang extends ZonaLayanan {
  readonly gudang: string;
}

/**
 * F2-08 (T-078a): peringatan untuk setiap pasangan drop point dari ZONA BERBEDA yang lingkarannya
 * beririsan (`jarak < radius₁ + radius₂`). Teks hanya memuat kode drop point, zona, dan gudang — TANPA
 * koordinat/jarak. Urutan deterministik (kode alfabet).
 */
export function periksaTumpangTindihZona(daftarZona: readonly ZonaBergudang[]): string[] {
  const titik = daftarZona
    .flatMap((z) => z.dropPoint.map((dp) => ({ z, dp })))
    .sort((a, b) => bandingKode(a.dp.kode, b.dp.kode));
  const hasil: string[] = [];
  for (let i = 0; i < titik.length; i++) {
    for (let j = i + 1; j < titik.length; j++) {
      const a = titik[i];
      const b = titik[j];
      if (!a || !b || a.z.kode === b.z.kode) continue;
      if (jarakMeter(a.dp, b.dp) < a.dp.radiusMeter + b.dp.radiusMeter) {
        hasil.push(
          `drop point ${a.dp.kode} (zona ${a.z.kode}, gudang ${a.z.gudang}) tumpang tindih dengan ` +
            `${b.dp.kode} (zona ${b.z.kode}, gudang ${b.z.gudang})`,
        );
      }
    }
  }
  return hasil;
}
