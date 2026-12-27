// Use case pesanan individu "Beli sendiri" (F-27, T-051): pratinjau & penerbitan tagihan (Xendit atau COD).
// Spesifikasi: docs/flow/pembayaran.md §3.5, §4.1 I1/I2, §9, §10.2; keputusan K-31, K-57, K-59, P-18.
//
// Alur terbit: baca tujuan (tanpa kunci) → snapshot katalog SEGAR gudang zona tujuan (engine T-020, sama
// dengan kartu) → ongkir satu kiriman (T-031, antar rumah) → `susunTagihanIndividu` (domain murni) →
// `repo.terbitkan` (SATU transaksi berkunci; tujuan/gudang/modal dicek ulang; COD dicek
// `cekKelayakanCodDalamTx`). Diulang dari awal bila data berubah (`RencanaBasi`), reservasi promo gagal
// (`UlangiTanpaPromo`: disusun ulang tanpa aturan itu, CD-07/T-032 §5a.2), atau deadlock. Klien tidak
// pernah mengirim harga, berat, ongkir, atau nominal; `totalDilihatRp` hanya batas persetujuan (probe R4).
import { createHmac } from "node:crypto";
import {
  GalatCheckout,
  normalkanBarisIndividu,
  PESAN_TOLAK_COD,
  sidikPermintaanIndividu,
  susunTagihanIndividu,
  type HasilSusunIndividu,
  type KodeTolakCod,
  type KonfigurasiHarga,
  type PermintaanPesananIndividu,
  type PromoIndividu,
  type SatuanPerId,
  type SumberJarak,
} from "@nekat/domain";
import {
  RencanaBasi,
  UlangiTanpaPromo,
  type HasilTerbitIndividu,
  type PesananIndividuRingkas,
  type RepoPesananIndividu,
  type SlotIndividu,
  type TujuanTerbaca,
} from "@nekat/db";
import type { LayananKatalog } from "../katalog/layanan.js";
import { GalatKatalogCheckout, muatanSatuTujuan, ongkirDariMuatan } from "../checkout/layanan.js";
import type { KonfigLokasi } from "../lokasi.js";

export interface OpsiLayananPesananIndividu {
  readonly repo: RepoPesananIndividu;
  readonly katalog: Pick<LayananKatalog, "snapshot" | "snapshotSegar">;
  readonly konfigurasiHarga: KonfigurasiHarga;
  readonly lokasi: KonfigLokasi;
  readonly batasUsiaModalMenit: number | null;
  readonly jarak: SumberJarak;
  /** Kunci HMAC versi harga (env `VERSI_HARGA_KUNCI`, sama dengan checkout grup). */
  readonly kunciVersiHarga: string;
  readonly sekarang?: () => Date;
  readonly jedaUlangMs?: number;
}

export interface StatusCodPratinjau {
  readonly tersedia: boolean;
  /** Alasan penolakan (hanya kode & pesan aman, §10.2.6). */
  readonly kode: KodeTolakCod | null;
  readonly pesan: string | null;
  /** Batas hanya untuk COD_MELEBIHI_BATAS / tersedia (tidak dibocorkan ke akun belum layak). */
  readonly batasRp: number | null;
}

export interface HasilPratinjauIndividu {
  readonly tujuan: Pick<TujuanTerbaca, "caraKirim" | "label" | "antarRumahTersedia">;
  readonly susun: HasilSusunIndividu;
  readonly saldoRp: number;
  readonly slot: readonly SlotIndividu[];
  readonly cod: StatusCodPratinjau;
  /** Xendit tidak tersedia bila TTL kosong (TT-02, gagal tertutup). */
  readonly xenditTersedia: boolean;
}

const PERCOBAAN_MAKS = 4;
const tidur = (ms: number) => new Promise((r) => setTimeout(r, ms));

function kodePg(err: unknown): string | null {
  let e: unknown = err;
  for (let i = 0; i < 4 && typeof e === "object" && e !== null; i++) {
    const kode = (e as { code?: unknown }).code;
    if (typeof kode === "string" && /^[0-9A-Z]{5}$/.test(kode)) return kode;
    e = (e as { cause?: unknown }).cause;
  }
  return null;
}

export class LayananPesananIndividu {
  readonly #o: OpsiLayananPesananIndividu;
  readonly #sekarang: () => Date;

  constructor(o: OpsiLayananPesananIndividu) {
    if (o.kunciVersiHarga.length < 32) throw new Error("VERSI_HARGA_KUNCI minimal 32 karakter");
    this.#o = o;
    this.#sekarang = o.sekarang ?? (() => new Date());
  }

  #versi = (kanonik: string): string =>
    `hv1:${createHmac("sha256", this.#o.kunciVersiHarga).update(kanonik).digest("hex").slice(0, 16)}`;

  async #satuan(gudangId: string, segar: boolean): Promise<SatuanPerId> {
    try {
      const k = this.#o.katalog;
      return (await (segar ? k.snapshotSegar(gudangId) : k.snapshot(gudangId))).satuanPerId;
    } catch (err) {
      throw new GalatKatalogCheckout({ cause: err });
    }
  }

  async #tujuan(akunId: string, p: Pick<PermintaanPesananIndividu, "tujuan">) {
    const t = await this.#o.repo.tujuan(akunId, p.tujuan);
    // Tujuan bukan milik akun / tidak aktif → tidak dibedakan (CWE-639).
    if (t?.zonaId == null || t.gudangId === null) throw new GalatCheckout("SLOT_TIDAK_TERSEDIA");
    return { ...t, zonaId: t.zonaId, gudangId: t.gudangId };
  }

  async #ongkir(
    t: TujuanTerbaca,
    baris: readonly { readonly satuanJualId: string; readonly qty: number }[],
  ): Promise<{ ongkirRp: number; audit: Record<string, unknown> }> {
    if (t.caraKirim === "DROP_POINT") return { ongkirRp: 0, audit: { dropPoint: true } };
    const berat = await this.#o.repo.berat(baris.map((b) => b.satuanJualId));
    const muatan = await muatanSatuTujuan(
      this.#o.lokasi,
      this.#o.jarak,
      t.gudangKode,
      t.titik,
      baris.map((b) => ({ ...b, beratGram: berat.get(b.satuanJualId) ?? null })),
    );
    return ongkirDariMuatan(
      [{ pesertaId: "individu", ...muatan }],
      await this.#o.repo.armada(),
      this.#o.jarak.nama,
      t.ongkirMinimumRp,
    );
  }

  /** CD-07: aturan promo akun pembeli (level & pemakaian dari DB, bukan klien). */
  async #promo(
    akunId: string,
    zonaId: string | null,
    dikecualikan: ReadonlySet<string>,
  ): Promise<PromoIndividu> {
    const d = await this.#o.repo.promo(akunId);
    return {
      konfig: { batasBawahBp: d.konfig.batasBawahBp },
      levelAkun: d.levelAkun,
      zonaId,
      diskon: d.diskon,
      gratisOngkir: d.gratisOngkir,
      pemakaianAkun: d.pemakaianAkun,
      dikecualikan,
    };
  }

  async #susun(
    akunId: string,
    t: TujuanTerbaca,
    baris: PermintaanPesananIndividu["baris"],
    segar: boolean,
    dikecualikan: ReadonlySet<string> = new Set(),
  ): Promise<{ susun: HasilSusunIndividu; audit: Record<string, unknown> }> {
    if (t.gudangId === null) throw new GalatCheckout("SLOT_TIDAK_TERSEDIA");
    const normal = normalkanBarisIndividu(baris);
    const satuan = await this.#satuan(t.gudangId, segar);
    const ongkir = await this.#ongkir(t, normal);
    const promo = await this.#promo(akunId, t.zonaId, dikecualikan);
    return {
      susun: susunTagihanIndividu({
        baris: normal,
        satuan,
        konfig: {
          harga: this.#o.konfigurasiHarga,
          batasUsiaModalMenit: this.#o.batasUsiaModalMenit,
        },
        caraKirim: t.caraKirim,
        ongkirRp: ongkir.ongkirRp,
        promo,
        sekarang: this.#sekarang(),
      }),
      audit: ongkir.audit,
    };
  }

  /** Pratinjau (tanpa kunci): rincian, saldo, slot zona tujuan, dan ketersediaan COD/Xendit. */
  async pratinjau(
    akunId: string,
    p: Pick<PermintaanPesananIndividu, "baris" | "tujuan">,
  ): Promise<HasilPratinjauIndividu> {
    const t = await this.#tujuan(akunId, p);
    let susun: HasilSusunIndividu;
    try {
      susun = (await this.#susun(akunId, t, p.baris, false)).susun;
    } catch (e) {
      if (!(e instanceof GalatCheckout)) throw e;
      susun = { ok: false, galat: e };
    }
    let cod: StatusCodPratinjau = {
      tersedia: false,
      kode: "NOMINAL_TIDAK_VALID",
      pesan: PESAN_TOLAK_COD.NOMINAL_TIDAK_VALID,
      batasRp: null,
    };
    if (susun.ok) {
      const h = await this.#o.repo.cekCod({
        akunId,
        totalSebelumSaldoRp: susun.rencana.totalRp,
        caraKirim: t.caraKirim,
      });
      cod = h.boleh
        ? { tersedia: true, kode: null, pesan: null, batasRp: h.batasRp }
        : {
            tersedia: false,
            kode: h.kode,
            pesan: PESAN_TOLAK_COD[h.kode],
            // Batas hanya disebut untuk akun layak yang melewati batas (§10.2.6 "+ batas").
            batasRp: h.kode === "COD_MELEBIHI_BATAS" ? h.batasRp : null,
          };
    }
    const [saldoRp, slot, ttl] = await Promise.all([
      this.#o.repo.saldo(akunId),
      this.#o.repo.slotTersedia(t.zonaId, this.#sekarang()),
      this.#o.repo.ttlMenit(),
    ]);
    return {
      tujuan: { caraKirim: t.caraKirim, label: t.label, antarRumahTersedia: t.antarRumahTersedia },
      susun,
      saldoRp,
      slot,
      cod,
      xenditTersedia: ttl !== null,
    };
  }

  /** Terbitkan tagihan pesanan individu. Idempoten per (akun, kunci). */
  async terbitkan(
    akunId: string,
    p: PermintaanPesananIndividu,
    kunci: string,
    totalDilihatRp: number,
  ): Promise<HasilTerbitIndividu> {
    // Permintaan ulang (klien timeout / koneksi putus) dijawab dari pesanan yang sudah ada SEBELUM harga,
    // ongkir, dan tujuan disusun ulang: perubahan katalog sesudah pesanan dibuat tidak membuat ulang gagal.
    const sidik = sidikPermintaanIndividu(p);
    const ada = await this.#o.repo.ulang(akunId, kunci, sidik);
    if (ada) return ada;
    let terakhir: unknown = null;
    // Id aturan promo yang reservasinya gagal (kuota habis / batas per akun) → disusun ulang tanpanya.
    const dikecualikan = new Set<string>();
    for (let i = 0; i < PERCOBAAN_MAKS; i++) {
      if (i > 0 && (this.#o.jedaUlangMs ?? 25) > 0) await tidur((this.#o.jedaUlangMs ?? 25) * i);
      const t = await this.#tujuan(akunId, p);
      const { susun, audit } = await this.#susun(akunId, t, p.baris, true, dikecualikan);
      if (!susun.ok) throw susun.galat;
      try {
        return await this.#o.repo.terbitkan({
          akunId,
          kunci,
          sidik,
          permintaan: p,
          rencana: susun.rencana,
          gudangId: t.gudangId,
          ttlMenit: await this.#o.repo.ttlMenit(),
          versiHarga: this.#versi,
          auditOngkir: audit,
          totalDilihatRp,
          sekarang: this.#sekarang(),
        });
      } catch (e) {
        terakhir = e;
        if (e instanceof RencanaBasi) continue;
        if (e instanceof UlangiTanpaPromo) {
          // Pasangan `${akun}:${aturan}`; pesanan individu hanya satu akun.
          for (const x of e.pasangan) dikecualikan.add(x.slice(x.indexOf(":") + 1));
          continue;
        }
        const pg = kodePg(e);
        if (pg === "40P01" || pg === "40001") continue;
        throw e;
      }
    }
    if (terakhir instanceof RencanaBasi || terakhir instanceof UlangiTanpaPromo) {
      throw new GalatCheckout("CHECKOUT_BERUBAH");
    }
    throw terakhir;
  }

  detail(invoiceId: string, akunId: string): Promise<PesananIndividuRingkas | null> {
    return this.#o.repo.detail(invoiceId, akunId);
  }

  daftar(akunId: string): Promise<PesananIndividuRingkas[]> {
    return this.#o.repo.daftar(akunId, 20);
  }
}
