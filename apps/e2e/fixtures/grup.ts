// Setup grup lewat API (T-058): untuk tes yang menguji langkah SETELAH checkout (panel admin pengiriman, WA,
// cabang harga berubah). Alur buat → gabung → barang → Siap → terbit sendiri sudah diuji lewat UI di E2E-06–09
// (alur-grup.spec.ts); di sini memakai rute API yang SAMA dengan web, ber-sesi akun masing-masing.
import { expect } from "@playwright/test";
import type { AkunUji } from "./akun.js";
import { majukanCutoff, statusGrup, type SlotUji, type ZonaUji } from "./data.js";
import { ANTREAN, picuJob } from "./pekerja.js";

interface Pratinjau {
  tagihanSaya: { totalRp: number } | null;
  bayarSemua: { totalRp: number } | null;
  tagihan: { id: string; status: string }[];
}

const tujuanDropPoint = (zona: ZonaUji) => ({
  jenis: "DROP_POINT" as const,
  dropPointKode: zona.dropPointKode,
});

/**
 * Alamat antar milik akun, titik ±330 m dari drop point zona tes (di dalam radius). Lewat API yang sama dengan
 * form alamat (alur form diuji lewat UI di E2E-34). Mengembalikan id alamat.
 */
export async function buatAlamat(a: AkunUji, zona: ZonaUji, alamatTeks: string): Promise<string> {
  const r = (await a.api.kirim("POST", "/api/alamat", {
    alamatTeks,
    lat: zona.titik.latitude + 0.003,
    lng: zona.titik.longitude,
    zonaKode: zona.kode,
  })) as { id: string };
  return r.id;
}

/** Host membuat grup di slot tes (drop point zona tes), anggota lain gabung, semua mengisi barang. */
export async function grupDenganBarang(o: {
  zona: ZonaUji;
  slot: SlotUji;
  host: AkunUji;
  anggota: readonly AkunUji[];
  satuanJualId: string;
  qty: number;
  /** Anggota yang minta diantar ke rumah (alamatId miliknya); lainnya ambil di drop point zona tes. */
  antarRumah?: { readonly akunId: string; readonly alamatId: string };
}): Promise<string> {
  const tujuan = (a: AkunUji) =>
    o.antarRumah?.akunId === a.id
      ? { jenis: "ALAMAT" as const, alamatId: o.antarRumah.alamatId }
      : tujuanDropPoint(o.zona);
  const k = (await o.host.api.kirim("POST", "/api/grup", {
    slotKirimId: o.slot.id,
    tujuan: tujuan(o.host),
  })) as { grup: { kode: string } };
  const kode = k.grup.kode;
  for (const a of o.anggota) {
    await a.api.kirim("POST", `/api/grup/${kode}/gabung`, { tujuan: tujuan(a) });
  }
  for (const a of [o.host, ...o.anggota]) {
    await a.api.kirim("PUT", `/api/grup/${kode}/keranjang/${o.satuanJualId}`, { qty: o.qty });
  }
  return kode;
}

export async function pratinjau(a: AkunUji, kode: string): Promise<Pratinjau> {
  return (await a.api.get(`/api/grup/${kode}/checkout`)) as Pratinjau;
}

/** Anggota menekan Siap memakai Saldo NEKAT (total yang disetujui = total pratinjau). */
export async function siapSaldo(a: AkunUji, kode: string): Promise<void> {
  const p = await pratinjau(a, kode);
  const total = p.tagihanSaya?.totalRp;
  if (total === undefined) throw new Error("pratinjau tanpa tagihanSaya");
  await a.api.kirim("PUT", `/api/grup/${kode}/siap`, {
    siap: true,
    pakaiSaldo: true,
    totalDilihatRp: total,
  });
}

/** Host menerbitkan tagihan "tiap orang bayar sendiri" memakai saldo. */
export async function terbitSendiriSaldo(host: AkunUji, kode: string): Promise<void> {
  const p = await pratinjau(host, kode);
  const total = p.tagihanSaya?.totalRp;
  if (total === undefined) throw new Error("pratinjau host tanpa tagihanSaya");
  await host.api.kirim("POST", `/api/grup/${kode}/tagihan`, {
    caraBayar: "SENDIRI",
    pakaiSaldo: true,
    totalDisetujuiRp: total,
  });
}

/**
 * Grup lengkap sampai HARGA_TERKUNCI: barang → semua Siap & lunas dengan saldo → cut-off slot tes dimajukan
 * (RT-02 a) → job cut-off dipicu sekali. Saldo akun WAJIB sudah diisi (isiSaldo).
 */
export async function grupTerkunci(o: {
  zona: ZonaUji;
  slot: SlotUji;
  host: AkunUji;
  anggota: readonly AkunUji[];
  satuanJualId: string;
  qty: number;
  antarRumah?: { readonly akunId: string; readonly alamatId: string };
}): Promise<string> {
  const kode = await grupDenganBarang(o);
  for (const a of o.anggota) await siapSaldo(a, kode);
  await terbitSendiriSaldo(o.host, kode);
  await majukanCutoff(o.slot);
  await picuJob(ANTREAN.cutoff);
  await expect.poll(() => statusGrup(kode), { timeout: 30_000 }).toBe("HARGA_TERKUNCI");
  return kode;
}
