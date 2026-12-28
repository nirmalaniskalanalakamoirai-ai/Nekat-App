// Entry proses worker (dijalankan terpisah dari API, ADR-0001 §3.1). Tidak diimpor oleh tes.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { hostname } from "node:os";
import {
  buatInventorySource,
  buatPaymentGateway,
  buatWhatsAppGateway,
  type PeristiwaInventori,
} from "@nekat/adapters";
import {
  buatDb,
  periksaSetelanPeran,
  buatPembacaSnapshotInventori,
  buatPembacaVersiHarga,
  buatRepoJobPembayaran,
  buatRepoKonfirmasi,
  buatPemetaanSumberPg,
  buatPenyimpanIdempotensiPg,
  buatRepoBatasTahan,
  buatRepoCutoff,
  buatRepoInventoriLokal,
  buatRepoLepasTahan,
  buatRepoKatalog,
  buatRepoOutboxPicking,
  buatRepoPengirimanWorker,
  buatRepoPesananIndividuSiap,
  buatRepoSinkronInventori,
  buatRepoTimpaanModal,
  buatPencatatAlert,
  buatRepoTtl,
  buatRepoOutboxWa,
  buatRepoPengingatWa,
  buatRepoLaporanHarian,
  buatRepoKpiCod,
  buatRepoPembersihan,
  buatRepoCheckout,
  buatRepoTerbitOtomatis,
  LayananCheckout,
  LayananKatalog,
  bacaMultiGudangAktif,
  bacaStatusLokasiDb,
  ENV_MULTI_GUDANG,
  rencanakanSinkronLokasi,
} from "@nekat/db";
import {
  alertCutoffTertahan,
  batasUsiaModalP10,
  sumberJarakGarisLurus,
  kirimBatchWa,
  KONFIGURASI_HARGA_BAWAAN,
  LayananKonfirmasi,
  LayananTtl,
  type InventorySource,
  type PaymentGateway,
} from "@nekat/domain";
import { bacaKonfigurasi } from "./config.js";
import { buatPortHargaCutoff } from "./cutoff/harga.js";
import { buatPortStokCutoff, jalankanCutoff } from "./cutoff/job.js";
import { jalankanBatasTahan, jalankanLepasTahan, type PeristiwaTahanan } from "./cutoff/tahanan.js";
import { kirimOutboxPicking } from "./inventori/picking.js";
import { PengumpulPeristiwaSinkron, sinkronInventori } from "./inventori/sinkron.js";
import { daftarkanJobCekTimpaan, jalankanCekTimpaan } from "./inventori/timpaan.js";
import { daftarkanJobPembayaran, pengirimCek, sapuCek } from "./pembayaran/jobs.js";
import {
  jalankanAlertPicking,
  jalankanDaftarAntar,
  jalankanPesananIndividuSiap,
} from "./pengiriman/jobs.js";
import { daftarkanJobLaporan, jalankanLaporanHarian } from "./laporan/jobs.js";
import { daftarkanJobKpiCod, jalankanEvaluasiKpiCod } from "./cod/jobs.js";
import { daftarkanJobPembersihan, jalankanPembersihan } from "./pembersihan/jobs.js";
import { rekonsiliasiPembayaran } from "./pembayaran/rekonsiliasi.js";
import { daftarkanJobAlertTertahan, daftarkanJobTtl, pengirimTtl } from "./ttl/jobs.js";
import { daftarkanJobWa } from "./wa/jobs.js";
import { jalankanTerbitOtomatis } from "./terbit-otomatis/job.js";
import { muatKonfigLokasiWorker } from "./terbit-otomatis/lokasi.js";
import { daftarkanJobDriftLokasi, jalankanCekDriftLokasi } from "./lokasi/drift.js";
import { catatPengirimWa } from "./wa/log.js";
import { jalankanPengingatBayar, jalankanPengingatGrup } from "./wa/pengingat.js";
import {
  buatWorker,
  perluBuatSkemaPgBoss,
  daftarkanJobCutoff,
  daftarkanJobInventori,
  daftarkanJobPengiriman,
  daftarkanJobTahanan,
  daftarkanJobTerbitOtomatis,
} from "./worker.js";

let konfigurasi;
try {
  konfigurasi = bacaKonfigurasi(process.env);
} catch (e) {
  // Pesan hanya menyebut nama variabel (tanpa nilai rahasia).
  console.error((e as Error).message);
  process.exit(1);
}

const db = buatDb(konfigurasi.databaseUrl);
// T-056 (audit B1): role DB dengan setelan per-role (mis. search_path) → tolak start.
try {
  await periksaSetelanPeran(db);
} catch (e) {
  console.error(`[worker] menolak start: ${(e as Error).message}`);
  await db.$client.end();
  process.exit(1);
}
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
const repoOutbox = buatRepoOutboxPicking(db, { sumberStok: konfigurasi.inventory.sumber });

const boss = buatWorker(konfigurasi, { buatSkema: await perluBuatSkemaPgBoss(db) });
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
  sumberStok: konfigurasi.inventory.sumber,
  maksUmurDataMenit: konfigurasi.inventory.maksUmurDataMenit,
});
// Batas usia modal P-10 diturunkan di dalam port dari `sumber` + `maksUmurDataMenit` (`batasUsiaModalP10`,
// sumber yang SAMA dengan checkout API); `KONFIGURASI_HARGA_BAWAAN.batasUsiaModalMenit` (null) tidak
// melemahkannya (T-023b, TEMUAN T-044 #1).
const portHargaCutoff = buatPortHargaCutoff({
  repo: buatRepoKatalog(db),
  snapshot: buatPembacaSnapshotInventori(db),
  // T-054: cache snapshot hanya dipakai ulang bila versi harga/modal SKU yang diminta tidak berubah.
  versi: buatPembacaVersiHarga(db),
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
      // T-055: grup DITAHAN karena harga SEMENTARA berulang → alert operasional (sekali per grup: grup
      // sudah DITAHAN, tidak diproses J-05 lagi). Kejadian SEMENTARA biasa → warn dengan kode galat.
      if (p.kode === "CUTOFF_HARGA_SEMENTARA_DITAHAN") {
        console.error(
          JSON.stringify({
            alert: true,
            kode: p.kode,
            ref: p.grupId,
            sumber: "cutoff",
            galat: p.keterangan,
          }),
        );
        return;
      }
      console.warn(
        `[worker] ${p.kode} slot=${p.slotId}${p.grupId ? ` grup=${p.grupId}` : ""}${
          p.kode === "CUTOFF_HARGA_SEMENTARA" && p.keterangan ? ` galat=${p.keterangan}` : ""
        }`,
      );
    },
  });
  if (h.slotDiproses > 0) console.info(`[worker] cut-off: ${JSON.stringify(h)}`);
});

// T-069: J-04 terbit otomatis tagihan grup (K-39) dengan use case penerbitan yang SAMA dengan tombol host. Butuh
// VERSI_HARGA_KUNCI (sama dengan API), config/lokasi.json, dan batas usia modal P-10 yang sah; salah satu kosong →
// job tidak didaftarkan (grup tanpa tagihan dibatalkan cut-off J-05, CO-01 default). Log: kode & ID saja.
{
  const kt = konfigurasi.terbitOtomatis;
  let lokasiTerbit = null;
  try {
    lokasiTerbit = await muatKonfigLokasiWorker(kt.lokasiConfig);
  } catch (e) {
    console.error(`[worker] config lokasi tidak valid: ${(e as Error).name}`);
  }
  const batasModal = batasUsiaModalP10(
    konfigurasi.inventory.sumber,
    konfigurasi.inventory.maksUmurDataMenit,
  );
  if (kt.versiHargaKunci !== null && lokasiTerbit !== null && batasModal !== undefined) {
    const layananCheckout = new LayananCheckout({
      repo: buatRepoCheckout(db, {
        sumberStok: konfigurasi.inventory.sumber,
        maksUmurDataMenit: konfigurasi.inventory.maksUmurDataMenit,
      }),
      // Penerbitan memakai snapshotSegar (tanpa cache), sama dengan tombol host.
      katalog: new LayananKatalog({
        repo: buatRepoKatalog(db),
        snapshot: buatPembacaSnapshotInventori(db),
        sumber: konfigurasi.inventory.sumber,
        konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
        maksUmurDataMenit: konfigurasi.inventory.maksUmurDataMenit,
        cacheMs: 0,
      }),
      konfigurasiHarga: KONFIGURASI_HARGA_BAWAAN,
      lokasi: lokasiTerbit,
      jarak: sumberJarakGarisLurus,
      kunciVersiHarga: kt.versiHargaKunci,
      batasUsiaModalMenit: batasModal,
    });
    const repoTerbit = buatRepoTerbitOtomatis(db);
    const pemegangTerbit = `terbit:${hostname()}:${String(process.pid)}:${randomBytes(4).toString("hex")}`;
    await daftarkanJobTerbitOtomatis(boss, async () => {
      const h = await jalankanTerbitOtomatis({
        repo: repoTerbit,
        terbitkan: (grupId, p) => layananCheckout.terbitkanOtomatis(grupId, p),
        pemegang: pemegangTerbit,
        maksDetik: kt.maksDetik,
        catat: (p) => {
          if (p.kode === "J04_GAGAL_BATAL") {
            console.error(
              JSON.stringify({
                alert: true,
                kode: "TERBIT_OTOMATIS_GAGAL",
                ref: p.grupId,
                sumber: "j04",
                galat: p.kodeGalat,
              }),
            );
          } else if (p.kode === "J04_GALAT" || p.kode === "J04_PERLINDUNGAN_RUSAK") {
            console.error(JSON.stringify({ job: "grup-batas-terbit", ...p }));
          } else if (p.kode !== "J04_TTL_KOSONG") {
            console.info(JSON.stringify({ job: "grup-batas-terbit", ...p }));
          }
        },
      });
      if (h.kandidat > 0) console.info(JSON.stringify({ job: "grup-batas-terbit", ...h }));
    });
    console.info("[worker] J-04 terbit otomatis aktif");
  } else {
    if (kt.versiHargaKunciTidakSah) {
      console.warn("[worker] VERSI_HARGA_KUNCI tidak sah (wajib 32–512 karakter, sama dengan API)");
    }
    console.warn(
      "[worker] J-04 terbit otomatis TIDAK aktif (VERSI_HARGA_KUNCI / config lokasi / batas P-10 kosong): " +
        "grup tanpa tagihan dibatalkan saat cut-off",
    );
  }
}

// T-039: jalan keluar grup DITAHAN — G7 lepas tahanan (permintaan admin, port stok & harga SAMA dengan
// J-05) dan J-10 batas tahan F-13 (BATAL + refund ke saldo pembayar). Hanya kode & ID di log.
const catatTahanan = (p: PeristiwaTahanan) => {
  const isi = JSON.stringify(p);
  if (p.kode.endsWith("_GALAT")) console.error(`[worker] tahanan ${isi}`);
  else console.info(`[worker] tahanan ${isi}`);
};
const repoLepasTahan = buatRepoLepasTahan(db);
const repoBatasTahan = buatRepoBatasTahan(db);
await daftarkanJobTahanan(boss, {
  lepasTahan: () =>
    jalankanLepasTahan({
      repo: repoLepasTahan,
      stok: portStokCutoff,
      harga: portHargaCutoff,
      catat: catatTahanan,
    }),
  batasTahan: () => jalankanBatasTahan({ repo: repoBatasTahan, catat: catatTahanan }),
});

// T-033a: alert CUTOFF_TERTAHAN (log terstruktur level error = alert operasional, N-08) sekali per grup
// per jendela. Hanya kode & ID (tanpa nominal/PII).
const repoTtl = buatRepoTtl(db, { lockTimeoutMs: konfigurasi.ttlLockTimeoutMs });
const pencatatAlert = buatPencatatAlert(db);
const alertOperasional = (kode: string, ref: string, sumber: string) => {
  console.error(JSON.stringify({ alert: true, kode, ref, sumber }));
};
const alertTtl = async (a: Parameters<typeof pencatatAlert>[0]) => {
  const baru = await pencatatAlert(a);
  // R3: mode agregat → satu baris error per kode per jam (ref global); rincian per ref cukup warn.
  if (baru) alertOperasional(a.kode, a.jendelaAgregat === undefined ? a.ref : "global", "ttl");
  else if (a.jendelaAgregat !== undefined) {
    console.warn(JSON.stringify({ alertRinci: true, kode: a.kode, ref: a.ref, sumber: "ttl" }));
  }
  return baru;
};
await daftarkanJobAlertTertahan(boss, () =>
  alertCutoffTertahan({ repo: repoTtl, alert: alertTtl, opsi: konfigurasi.cutoffTertahan }),
);

// T-040: J-08 daftar antar per slot (tanpa PII) + alert PICKING_BELUM_TERKIRIM. Transisi G12 (grup →
// DIPROSES + paket) terjadi di job picking T-019 di atas. Log hanya kode & ID.
const repoPengiriman = buatRepoPengirimanWorker(db);
const repoIndividuSiap = buatRepoPesananIndividuSiap(db);
const alertPengiriman = async (a: Parameters<typeof pencatatAlert>[0]) => {
  const baru = await pencatatAlert(a);
  if (baru) alertOperasional(a.kode, a.ref, "pengiriman");
  return baru;
};
await daftarkanJobPengiriman(boss, {
  daftarAntar: async () => {
    const h = await jalankanDaftarAntar({ repo: repoPengiriman, alert: alertPengiriman });
    if (h.dibuat > 0 || h.galat > 0) console.info(JSON.stringify({ job: "daftar-antar", ...h }));
  },
  alertPicking: () => jalankanAlertPicking({ repo: repoPengiriman, alert: alertPengiriman }),
  // T-052c: COD terbit / Xendit lunas → outbox picking individu (dikirim job picking T-019 yang sama).
  individuSiap: async () => {
    const h = await jalankanPesananIndividuSiap({ repo: repoIndividuSiap, alert: alertPengiriman });
    const ada = h.cod.diantrekan + h.cod.gagal + h.xendit.diantrekan + h.xendit.gagal;
    if (ada + h.pickingDihentikan + h.tinjauanBaru > 0) {
      console.info(JSON.stringify({ job: "individu-siap", ...h }));
    }
  },
});

// T-059 (audit T-046 #7): cek harian timpaan modal aktif di bawah modal Gudang → satu alert admin per hari WIB
// (jumlah + satuan_jual_id; tanpa nominal). Tidak mengubah data apa pun: admin meninjau di panel harga.
const repoTimpaan = buatRepoTimpaanModal(db);
await daftarkanJobCekTimpaan(boss, async () => {
  const h = await jalankanCekTimpaan({
    repo: repoTimpaan,
    alert: async (a) => {
      const baru = await pencatatAlert(a);
      if (baru) alertOperasional(a.kode, a.ref, "timpaan");
      return baru;
    },
  });
  if (h.jumlah > 0) console.info(JSON.stringify({ job: "cek-timpaan", ...h }));
});

// T-078a (CB-7): drift harian config/lokasi.json ↔ DB → satu alert LOKASI_BELUM_DISINKRON per hari WIB (hitungan
// langkah saja, tanpa koordinat/PII). Tidak menyinkron sendiri. Config tidak ada → tidak ada yang dibandingkan.
await daftarkanJobDriftLokasi(boss, async () => {
  const h = await jalankanCekDriftLokasi({
    rencana: async () => {
      const k = await muatKonfigLokasiWorker(konfigurasi.terbitOtomatis.lokasiConfig);
      if (k === null) return null;
      return rencanakanSinkronLokasi(k, await bacaStatusLokasiDb(db), {
        multiGudangAktif: bacaMultiGudangAktif(process.env[ENV_MULTI_GUDANG]),
      });
    },
    alert: async (a) => {
      const baru = await pencatatAlert(a);
      if (baru) alertOperasional(a.kode, a.ref, "lokasi");
      return baru;
    },
  });
  if (h.langkah + h.konflik > 0) console.info(JSON.stringify({ job: "drift-lokasi", ...h }));
});

// T-041: J-16 laporan harian owner 06.07 WIB (N-09) → laporan_harian + outbox WA-30 (hitungan saja, N-11).
// Didaftarkan walau WA_MODE kosong: laporan tetap ada di panel; outbox dikirim saat pengirim WA aktif.
const repoLaporan = buatRepoLaporanHarian(db);
await daftarkanJobLaporan(boss, async (data) => {
  await jalankanLaporanHarian({
    repo: repoLaporan,
    data,
    catat: (p) => {
      if (p.kode === "LAPORAN_TANPA_PENERIMA") alertOperasional(p.kode, p.tanggal, "laporan");
      else console.info(JSON.stringify({ job: "laporan-harian", ...p }));
    },
  });
});

// T-042: J-11 evaluasi KPI COD mingguan Senin 02.17 WIB (N-09) → kpi_cod_mingguan + status_cod (+ log) +
// outbox WA-20/21. Didaftarkan walau WA_MODE kosong (outbox dikirim saat pengirim WA aktif). Log: kode, minggu,
// id akun, hitungan (tanpa PII/nominal).
const repoKpiCod = buatRepoKpiCod(db);
const alertKpiCod = async (a: Parameters<typeof pencatatAlert>[0]) => {
  const baru = await pencatatAlert(a);
  if (baru) alertOperasional(a.kode, a.ref, "kpi-cod");
  return baru;
};
await daftarkanJobKpiCod(boss, async (data) => {
  const hasil = await jalankanEvaluasiKpiCod({
    repo: repoKpiCod,
    alert: alertKpiCod,
    // Pemegang lease unik per eksekusi job (retry/eksekusi paralel di proses yang sama tidak berbagi lease).
    pemegang: `kpi-cod:${hostname()}:${String(process.pid)}:${randomUUID()}`,
    data,
    catat: (p) => {
      if (p.kode === "KPI_COD_AKUN_GALAT") console.error(JSON.stringify({ job: "kpi-cod", ...p }));
      else console.info(JSON.stringify({ job: "kpi-cod", ...p }));
    },
  });
  // GAGAL / dipegang eksekusi lain / lease hilang → galat agar pg-boss mengulang (akun yang sudah = no-op).
  const tidakSelesai = hasil.find((h) => h.status !== "SELESAI" && h.status !== "TANPA_AMBANG");
  if (tidakSelesai) {
    throw new Error(`evaluasi KPI COD minggu ${tidakSelesai.mingguMulai}: ${tidakSelesai.status}`);
  }
});

// T-072: pembersihan harian 03.41 WIB — AL-04 alamat terhapus (hapus / anonimkan) + W-06 penghitung gagal OTP per
// (nomor, IP) lama. Log hanya hitungan (tanpa PII).
const repoPembersihan = buatRepoPembersihan(db);
await daftarkanJobPembersihan(boss, async () => {
  const h = await jalankanPembersihan({ repo: repoPembersihan });
  console.info(JSON.stringify({ job: "pembersihan-harian", ...h }));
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
  // J-01 TTL tagihan (T-033a): GET gateway → jalur konfirmasi T-030 → transaksi kedaluwarsa.
  const ttl = new LayananTtl({
    repo: repoTtl,
    gateway: gw,
    konfirmasi,
    alert: alertTtl,
    pemegang,
    catat: (p) => {
      const isi = JSON.stringify({
        kode: p.kode,
        invoiceId: p.invoiceId,
        pembayaranId: p.pembayaranId,
        keterangan: p.keterangan,
      });
      // `alert` = pencatat menyatakan BARU (dedup per jendela, R1); pengulangan cukup level warn.
      if (p.alert) console.error(`[worker] tagihan-ttl ALERT ${isi}`);
      else if (p.kode === "TTL_HASIL" || p.kode === "TTL_GET_FINAL") {
        console.info(`[worker] tagihan-ttl ${isi}`);
      } else console.warn(`[worker] tagihan-ttl ${isi}`);
    },
  });
  const kirimTtl = pengirimTtl(boss);
  await daftarkanJobTtl(boss, {
    proses: (id, idJob) => ttl.proses(id, idJob),
    sapu: () => ttl.sapu(kirimTtl),
  });
  console.info(`[worker] job pembayaran aktif (gateway ${gw.nama}, mode ${gw.mode})`);
} else {
  console.warn(
    "[worker] gateway pembayaran nonaktif: job cek, rekonsiliasi & TTL tagihan tidak didaftarkan",
  );
}
// T-035: pengirim outbox WA (J-19) + pengingat (J-02, J-03). Nomor HP tidak pernah dicatat.
if (konfigurasi.whatsapp) {
  const kWa = konfigurasi.whatsapp;
  const kunciHp = konfigurasi.kunciHp;
  const gatewayWa = buatWhatsAppGateway(kWa, {
    hmacHp: (versi, nomor) => {
      const k = kunciHp.get(versi);
      return k ? createHmac("sha256", k).update(nomor, "utf8").digest() : null;
    },
    ttlKodeMs: 5 * 60_000,
    // Mode log: hanya jenis, template, kunci (tanpa nomor/parameter).
    catatLog: (c) => {
      console.info(JSON.stringify({ wa: "log", template: c.namaTemplate, duplikat: c.duplikat }));
    },
  });
  const repoWa = buatRepoOutboxWa(db);
  const repoPengingat = buatRepoPengingatWa(db);
  const pemegangWa = `wa:${hostname()}:${String(process.pid)}:${randomBytes(4).toString("hex")}`;
  await daftarkanJobWa(boss, {
    kirim: async () => {
      const h = await kirimBatchWa({
        repo: repoWa,
        gateway: gatewayWa,
        pemegang: pemegangWa,
        jam: () => new Date(),
        konfig: { kirimPerDetik: konfigurasi.waKirimPerDetik },
        tidur: (ms) => new Promise((r) => setTimeout(r, ms)),
        catat: catatPengirimWa,
      });
      if (h.diklaim > 0) console.info(JSON.stringify({ job: "wa-kirim", ...h }));
    },
    pengingatGrup: async (mode) => {
      const h = await jalankanPengingatGrup(repoPengingat, new Date(), mode);
      if (h.pesanBaru > 0) console.info(JSON.stringify({ job: "grup-pengingat", mode, ...h }));
    },
    pengingatBayar: async () => {
      const n = await jalankanPengingatBayar(repoPengingat, new Date());
      if (n > 0) console.info(JSON.stringify({ job: "tagihan-pengingat", pesanBaru: n }));
    },
  });
  console.info(`[worker] job WhatsApp aktif (mode ${gatewayWa.mode})`);
} else {
  console.warn("[worker] WA_MODE kosong: pengirim outbox WA & pengingat tidak didaftarkan");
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
