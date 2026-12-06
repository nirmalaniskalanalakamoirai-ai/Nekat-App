// Entry proses worker (dijalankan terpisah dari API, ADR-0001 §3.1). Tidak diimpor oleh tes.
import { randomBytes, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { buatInventorySource, buatPaymentGateway, type PeristiwaInventori } from "@nekat/adapters";
import {
  buatDb,
  buatPembacaSnapshotInventori,
  buatRepoJobPembayaran,
  buatRepoKonfirmasi,
  buatPemetaanSumberPg,
  buatPenyimpanIdempotensiPg,
  buatRepoCutoff,
  buatRepoInventoriLokal,
  buatRepoKatalog,
  buatRepoOutboxPicking,
  buatRepoSinkronInventori,
} from "@nekat/db";
import {
  KONFIGURASI_HARGA_BAWAAN,
  LayananKonfirmasi,
  type InventorySource,
  type PaymentGateway,
} from "@nekat/domain";
import { bacaKonfigurasi } from "./config.js";
import { buatPortHargaCutoff } from "./cutoff/harga.js";
import { buatPortStokCutoff, jalankanCutoff } from "./cutoff/job.js";
import { kirimOutboxPicking } from "./inventori/picking.js";
import { PengumpulPeristiwaSinkron, sinkronInventori } from "./inventori/sinkron.js";
import { daftarkanJobPembayaran, pengirimCek, sapuCek } from "./pembayaran/jobs.js";
import { rekonsiliasiPembayaran } from "./pembayaran/rekonsiliasi.js";
import { buatWorker, daftarkanJobCutoff, daftarkanJobInventori } from "./worker.js";

let konfigurasi;
try {
  konfigurasi = bacaKonfigurasi(process.env);
} catch (e) {
  // Pesan hanya menyebut nama variabel (tanpa nilai rahasia).
  console.error((e as Error).message);
  process.exit(1);
}

const db = buatDb(konfigurasi.databaseUrl);
const idempotensi = buatPenyimpanIdempotensiPg(db);

/** Log peristiwa inventori: hanya kode & ID (tanpa token/URL/PII). */
const logPeristiwa = (p: PeristiwaInventori): void => {
  if (p.kode === "PANGGILAN_DIULANG" || p.kode === "BARIS_TIDAK_VALID") {
    console.warn(`[worker] inventori ${p.kode}: ${p.keterangan}`);
  }
};
const pengumpul = new PengumpulPeristiwaSinkron(logPeristiwa);

// Toggle InventorySource (T-018/T-019): dibaca sekali saat start. Gagal → keluar dengan pesan jelas
// (pesan error adapter/konfigurasi hanya menyebut nama variabel/dependensi, tanpa nilai rahasia).
let inventory: InventorySource;
try {
  inventory = buatInventorySource(konfigurasi.inventory, {
    idempotensi,
    repo: buatRepoInventoriLokal(db),
    pemetaan: buatPemetaanSumberPg(db),
    profilBaca: "sinkron",
    catat: pengumpul.catat,
  });
} catch (e) {
  console.error(
    `[worker] InventorySource "${konfigurasi.inventory.sumber}" gagal dibuat: ${(e as Error).message}`,
  );
  await db.$client.end();
  process.exit(1);
}
// T-030: gateway pembayaran untuk job cek & rekonsiliasi (pagar mode sama dengan API, FP-02).
let gatewayBayar: PaymentGateway | null;
try {
  gatewayBayar = buatPaymentGateway(konfigurasi.pembayaran);
} catch (e) {
  console.error(`[worker] gateway pembayaran gagal dibuat: ${(e as Error).message}`);
  await db.$client.end();
  process.exit(1);
}
const repoSinkron = buatRepoSinkronInventori(db);
const repoOutbox = buatRepoOutboxPicking(db);

const boss = buatWorker(konfigurasi);
console.info(`[worker] sumber inventori: ${konfigurasi.inventory.sumber}`);

boss.on("error", (galat: Error) => {
  // Hanya nama & pesan; jangan cetak objek mentah (bisa memuat connection string).
  console.error(`[worker] ${galat.name}: ${galat.message}`);
});

await boss.start();
await daftarkanJobInventori(boss, {
  intervalSinkronMenit: konfigurasi.inventory.intervalSinkronMenit,
  sinkron:
    inventory.nama === "gudang"
      ? async () => {
          const h = await sinkronInventori({
            inventory,
            repo: repoSinkron,
            pengumpul,
            batasNonaktif: konfigurasi.inventory.batasNonaktif,
          });
          if (h.gagal.length > 0) {
            console.warn(`[worker] sinkron Gudang sebagian gagal: ${JSON.stringify(h.gagal)}`);
          }
        }
      : null,
  kirimPicking: () => kirimOutboxPicking({ inventory, repo: repoOutbox }),
});

// J-05 cut-off (T-023). Pemegang lease unik per proses (tanpa data rahasia).
const repoCutoff = buatRepoCutoff(db);
const pemegangCutoff = `${hostname()}:${String(process.pid)}:${randomBytes(4).toString("hex")}`;
const portStokCutoff = buatPortStokCutoff({
  inventory,
  repo: repoCutoff,
  maksUmurDataMenit: konfigurasi.inventory.maksUmurDataMenit,
});
const portHargaCutoff = buatPortHargaCutoff({
  repo: buatRepoKatalog(db),
  snapshot: buatPembacaSnapshotInventori(db),
  sumber: konfigurasi.inventory.sumber,
  konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
  maksUmurDataMenit: konfigurasi.inventory.maksUmurDataMenit,
});
await daftarkanJobCutoff(boss, async () => {
  const h = await jalankanCutoff({
    repo: repoCutoff,
    stok: portStokCutoff,
    harga: portHargaCutoff,
    pemegang: pemegangCutoff,
    // Hanya kode & ID (tanpa PII/nominal).
    catat: (p) => {
      if (p.kode === "CUTOFF_GRUP") return;
      console.warn(`[worker] ${p.kode} slot=${p.slotId}${p.grupId ? ` grup=${p.grupId}` : ""}`);
    },
  });
  if (h.slotDiproses > 0) console.info(`[worker] cut-off: ${JSON.stringify(h)}`);
});

if (gatewayBayar) {
  const gw = gatewayBayar;
  const repoJob = buatRepoJobPembayaran(db);
  const kirimCek = pengirimCek(boss);
  const pemegang = `worker-${randomUUID()}`;
  // Hanya kode & id (tanpa payload/nominal/PII). Level error = alert operasional (N-08).
  const alert = (kode: string, ref: string) => {
    console.error(JSON.stringify({ alert: true, kode, ref, sumber: "pembayaran" }));
  };
  const konfirmasi = new LayananKonfirmasi({
    repo: buatRepoKonfirmasi(db),
    gateway: gw,
    catat: (p) => {
      const isi = JSON.stringify({ pembayaranId: p.pembayaranId, jenis: p.jenis, kode: p.kode });
      if (p.alert) console.error(`[worker] pembayaran-cek ALERT ${isi}`);
      else console.info(`[worker] pembayaran-cek ${isi}`);
    },
  });
  await daftarkanJobPembayaran(boss, {
    cek: (id) => konfirmasi.cek(id),
    sapuCek: () => sapuCek({ repo: repoJob, kirim: kirimCek }),
    rekonsiliasi: (data) =>
      rekonsiliasiPembayaran(
        { repo: repoJob, gateway: gw, jadwalkanCek: kirimCek, alert, pemegang },
        data,
      ),
  });
  console.info(`[worker] job pembayaran aktif (gateway ${gw.nama}, mode ${gw.mode})`);
} else {
  console.warn("[worker] gateway pembayaran nonaktif: job cek & rekonsiliasi tidak didaftarkan");
}
console.info("[worker] pg-boss berjalan");

const berhenti = async (sinyal: string): Promise<void> => {
  console.info(`[worker] ${sinyal} diterima, berhenti dengan rapi`);
  await boss.stop({ graceful: true });
  await db.$client.end();
  process.exit(0);
};
process.once("SIGTERM", () => void berhenti("SIGTERM"));
process.once("SIGINT", () => void berhenti("SIGINT"));
