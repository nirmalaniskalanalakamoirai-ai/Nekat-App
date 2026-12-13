// Job pengingat WA (T-010 §4.3 J-02 & J-03; T-035). Fungsi murni pemilih pesan + kunci idempotensi.
// Job tidak mengubah status apa pun; hanya menulis outbox (ON CONFLICT DO NOTHING) — kunci periode WIB
// menjamin batas "maks 1 per jenis per grup per hari" (F-17) walau job jalan berkali-kali/paralel.

const MENIT_MS = 60_000;
const WIB_MS = 7 * 3_600_000;
const POLA_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function uuid(v: string): string {
  const s = v.toLowerCase();
  if (!POLA_UUID.test(s)) throw new Error("ID harus UUID");
  return s;
}

/** Tanggal WIB `YYYYMMDD` (periode kunci WA harian, T-010 §2.1). */
export function periodeHarianWib(t: Date): string {
  return new Date(t.getTime() + WIB_MS).toISOString().slice(0, 10).replace(/-/g, "");
}

/** WA-05/05b berbagi satu kunci per hari WIB (TC-NJ-39): yang pertama ditulis menang. */
export const kunciWaGrupKurang = (grupId: string, akunId: string, periode: string) => {
  if (!/^\d{8}$/.test(periode)) throw new Error("periode harus YYYYMMDD");
  return `wa:grup_kurang:grup:${uuid(grupId)}:${uuid(akunId)}:${periode}`;
};
export const kunciWaPengingatSiap = (grupId: string, akunId: string) =>
  `wa:grup_pengingat_siap:grup:${uuid(grupId)}:${uuid(akunId)}`;
export const kunciWaPengingatTerbit = (grupId: string, akunId: string) =>
  `wa:grup_pengingat_terbit:grup:${uuid(grupId)}:${uuid(akunId)}`;
export const kunciWaPengingatBayar = (invoiceId: string, akunId: string) =>
  `wa:tagihan_pengingat_bayar:invoice:${uuid(invoiceId)}:${uuid(akunId)}`;

/** Offset menit pengingat (N-05 DEFAULT; dari konfigurasi worker, bukan angka bisnis). */
export interface KonfigPengingatWa {
  /** J-03 (a): sekali pada `batas − n` menit. DEFAULT 180. */
  readonly menitKurangAkun: number;
  /** J-03 (b): WA-06/06b pada `batas − n` menit. DEFAULT 30. */
  readonly menitSiap: number;
  /** WA-06 basi pada `batas − n` menit. DEFAULT 5 (= peringatan K-39). */
  readonly menitBasiSiap: number;
  /** J-02: WA-03a pada `kedaluwarsa − n` menit. DEFAULT 15. */
  readonly menitBayar: number;
  /** J-02: tagihan dengan TTL saat terbit < n menit tidak diberi pengingat. DEFAULT 20. */
  readonly minTtlPengingatBayarMenit: number;
}

export const KONFIG_PENGINGAT_WA_BAWAAN: KonfigPengingatWa = {
  menitKurangAkun: 180,
  menitSiap: 30,
  menitBasiSiap: 5,
  menitBayar: 15,
  minTtlPengingatBayarMenit: 20,
};

export interface AnggotaPengingat {
  readonly akunId: string;
  /** Punya ≥ 1 barang di keranjang grup (akun berbarang, F-17 "terhitung"). */
  readonly berbarang: boolean;
  readonly siap: boolean;
}

export interface GrupPengingat {
  readonly id: string;
  readonly hostAkunId: string;
  /** Batas terbit = cut_off − TTL (A-04). */
  readonly batasTerbit: Date;
  readonly anggota: readonly AnggotaPengingat[];
  /** min_akun − akun berbarang (≥ 0). */
  readonly kurangAkun: number;
  /** minimum − total (≥ 0); null = minimum belum dikonfigurasi (agen tidak mengisi K-23). */
  readonly kurangRp: number | null;
}

export interface PesanPengingat {
  readonly template:
    "grup_kurang_akun" | "grup_kurang_total" | "grup_pengingat_siap" | "grup_pengingat_terbit";
  readonly akunId: string;
  readonly kunci: string;
  readonly basiPada: Date;
  readonly kritis: boolean;
  readonly parameter: Readonly<Record<string, string | number>>;
}

/**
 * J-03. `mode = "harian"`: jadwal 10.07 WIB — pengingat "kurang" untuk semua grup yang belum lewat batas.
 * `mode = "sapu"`: tiap 5 menit — "kurang" hanya di jendela `batas − menitKurangAkun`, plus WA-06/06b di
 * jendela `batas − menitSiap`. Grup yang sudah lewat batas tidak diberi pesan (J-04 yang menangani).
 */
export function pilihPengingatGrup(
  g: GrupPengingat,
  sekarang: Date,
  mode: "harian" | "sapu",
  k: KonfigPengingatWa = KONFIG_PENGINGAT_WA_BAWAAN,
): PesanPengingat[] {
  const t = sekarang.getTime();
  const batas = g.batasTerbit.getTime();
  if (t >= batas) return [];
  const hasil: PesanPengingat[] = [];
  const berbarang = g.anggota.filter((a) => a.berbarang);
  const batasIso = g.batasTerbit.toISOString();

  const jendelaKurang = mode === "harian" || t >= batas - k.menitKurangAkun * MENIT_MS;
  if (jendelaKurang) {
    const periode = periodeHarianWib(sekarang);
    const template =
      g.kurangAkun > 0
        ? ("grup_kurang_akun" as const)
        : g.kurangRp !== null && g.kurangRp > 0
          ? ("grup_kurang_total" as const)
          : null;
    if (template !== null) {
      for (const a of berbarang) {
        hasil.push({
          template,
          akunId: a.akunId,
          kunci: kunciWaGrupKurang(g.id, a.akunId, periode),
          basiPada: g.batasTerbit,
          kritis: false,
          parameter:
            template === "grup_kurang_akun"
              ? { grupId: g.id, kurangAkun: g.kurangAkun, batasPada: batasIso }
              : { grupId: g.id, kurangRp: g.kurangRp ?? 0, batasPada: batasIso },
        });
      }
    }
  }

  if (mode === "sapu" && t >= batas - k.menitSiap * MENIT_MS) {
    const belumSiap = berbarang.filter((a) => !a.siap);
    const basiSiap = new Date(batas - k.menitBasiSiap * MENIT_MS);
    if (t < basiSiap.getTime()) {
      for (const a of belumSiap) {
        hasil.push({
          template: "grup_pengingat_siap",
          akunId: a.akunId,
          kunci: kunciWaPengingatSiap(g.id, a.akunId),
          basiPada: basiSiap,
          kritis: true,
          parameter: { grupId: g.id, batasPada: batasIso },
        });
      }
    }
    if (berbarang.length > 0 && belumSiap.length === 0) {
      hasil.push({
        template: "grup_pengingat_terbit",
        akunId: g.hostAkunId,
        kunci: kunciWaPengingatTerbit(g.id, g.hostAkunId),
        basiPada: g.batasTerbit,
        kritis: true,
        parameter: { grupId: g.id, batasPada: batasIso },
      });
    }
  }
  return hasil;
}
