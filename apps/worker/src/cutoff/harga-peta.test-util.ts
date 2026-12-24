// Tes: ambil peta harga dari hasil port harga cut-off (T-055: `harga` bisa "SEMENTARA").
import type { HargaCutoffSatuan, PortHargaCutoff } from "@nekat/domain";

export function petaHarga(
  h: Awaited<ReturnType<PortHargaCutoff>>,
): ReadonlyMap<string, HargaCutoffSatuan> | null {
  if (h.harga === "SEMENTARA") throw new Error("port harga tak terduga mengembalikan SEMENTARA");
  return h.harga;
}
