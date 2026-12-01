// Penghitung jendela tetap untuk batas anti enumerasi kode grup (B-02.2). Berbeda dengan `BatasLaju`
// (admin) yang menghitung SETIAP permintaan: di sini pengecekan (`penuh`) dan pencatatan (`catat`)
// dipisah agar hanya hasil "kode tidak ditemukan" (404) yang dihitung. Memori per proses (H3: 1 VPS).

export interface OpsiPenghitung {
  readonly maks: number;
  readonly jendelaMs: number;
  readonly sekarang?: () => number;
}

export class PenghitungJendela {
  readonly #peta = new Map<string, { mulai: number; jumlah: number }>();
  readonly #o: OpsiPenghitung;
  readonly #sekarang: () => number;
  #bersihTerakhir = 0;

  constructor(o: OpsiPenghitung) {
    this.#o = o;
    this.#sekarang = o.sekarang ?? (() => Date.now());
  }

  #entri(kunci: string): { mulai: number; jumlah: number } | undefined {
    const kini = this.#sekarang();
    if (kini - this.#bersihTerakhir > this.#o.jendelaMs) {
      for (const [k, v] of this.#peta)
        if (kini - v.mulai >= this.#o.jendelaMs) this.#peta.delete(k);
      this.#bersihTerakhir = kini;
    }
    const e = this.#peta.get(kunci);
    if (e && kini - e.mulai >= this.#o.jendelaMs) {
      this.#peta.delete(kunci);
      return undefined;
    }
    return e;
  }

  /** true = batas sudah tercapai di jendela ini (permintaan berikutnya ditolak). */
  penuh(kunci: string): boolean {
    return (this.#entri(kunci)?.jumlah ?? 0) >= this.#o.maks;
  }

  catat(kunci: string): void {
    const e = this.#entri(kunci);
    if (e) e.jumlah++;
    else this.#peta.set(kunci, { mulai: this.#sekarang(), jumlah: 1 });
  }

  sisaDetik(kunci: string): number {
    const e = this.#entri(kunci);
    if (!e) return 0;
    return Math.max(1, Math.ceil((e.mulai + this.#o.jendelaMs - this.#sekarang()) / 1000));
  }

  /**
   * Reservasi atomik (cek + catat dalam satu langkah sinkron, tanpa celah TOCTOU antar permintaan
   * paralel). Mengembalikan tanda jendela untuk `kembalikan`, atau null bila sudah penuh.
   */
  ambilJatah(kunci: string): number | null {
    if (this.penuh(kunci)) return null;
    this.catat(kunci);
    return this.#peta.get(kunci)?.mulai ?? null;
  }

  /** Kembalikan jatah yang direservasi (hasil bukan 404). Diabaikan bila jendela sudah berganti. */
  kembalikan(kunci: string, tanda: number): void {
    const e = this.#peta.get(kunci);
    if (e?.mulai === tanda && e.jumlah > 0) e.jumlah--;
  }
}
