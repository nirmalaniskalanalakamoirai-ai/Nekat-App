// @nekat/adapters — InventorySource, PaymentGateway (Xendit), WhatsAppGateway, Clock (ADR-0001 §3.1, §4).
// T-018: InventorySource (LocalInventory + toggle). T-019: GudangApiInventory.
// T-016: WhatsAppGateway (mode log / sandbox / meta) + penjaga start.
// T-029: PaymentGateway (XenditGateway QRIS/VA + GatewayPalsu). T-030: webhook Xendit (token, parse, redaksi).

export const NAMA_PAKET = "@nekat/adapters";

export {
  bacaKonfigInventory,
  KonfigInventoryTidakValidError,
  MODE_SAAT_GANGGUAN,
  type KonfigInventory,
  type ModeSaatGangguan,
} from "./inventori/konfigurasi.js";
export {
  LocalInventory,
  type OpsiLocalInventory,
  type PeristiwaInventori,
} from "./inventori/local-inventory.js";
export {
  GudangApiInventory,
  kaliSeribuEksak,
  keSatuanDasar,
  type OpsiGudangApiInventory,
} from "./inventori/gudang-api-inventory.js";
export {
  BATAS_RESPONS_BAWAAN_BYTE,
  bacaRetryAfter,
  denganRetry,
  jedaBackoff,
  KlienGudang,
  PROFIL_GUDANG,
  type JenisProfilBaca,
  type OpsiKlienGudang,
  type OpsiRetry,
  type ProfilPanggilan,
} from "./inventori/http-gudang.js";
export {
  buatInventorySource,
  DependensiInventoryKurangError,
  type DependensiInventory,
} from "./inventori/pabrik.js";
export { hashKanonik, jsonKanonik } from "./inventori/kanonik.js";
export {
  bacaKonfigWhatsApp,
  KonfigWhatsAppTidakValidError,
  MODE_WHATSAPP,
  type IzinSandbox,
  type KonfigMetaCloud,
  type KonfigWhatsApp,
  type OpsiBacaKonfigWhatsApp,
} from "./whatsapp/konfigurasi.js";
export { LogGateway, type CatatanLogWa, type OpsiLogGateway } from "./whatsapp/log-gateway.js";
export {
  KELAS_GALAT_META,
  kelasDariKodeMeta,
  MetaCloudGateway,
  type OpsiMetaCloudGateway,
} from "./whatsapp/meta-gateway.js";
export { buatWhatsAppGateway, type DependensiWhatsApp } from "./whatsapp/pabrik.js";
export {
  bacaKonfigPembayaran,
  KANAL_VA_BAWAAN,
  KonfigPembayaranTidakValidError,
  NAMA_GATEWAY_PEMBAYARAN,
  PREFIKS_KUNCI,
  type KonfigPembayaran,
  type NamaGatewayPembayaran,
  type OpsiBacaKonfigPembayaran,
} from "./pembayaran/konfigurasi.js";
export {
  channelCode,
  normalkanStatus,
  TIMEOUT_XENDIT_MS,
  XENDIT_API_URL,
  XENDIT_API_VERSION,
  XenditGateway,
  type OpsiXenditGateway,
} from "./pembayaran/xendit.js";
export {
  GatewayPalsu,
  type OperasiPalsu,
  type OpsiGatewayPalsu,
  type PerilakuPalsu,
} from "./pembayaran/palsu.js";
export { buatPaymentGateway } from "./pembayaran/pabrik.js";
export {
  BATAS_BODY_WEBHOOK_BYTE,
  buatPemeriksaTokenCallback,
  HEADER_ID_WEBHOOK,
  HEADER_TOKEN_CALLBACK,
  parseWebhookXendit,
  redaksiPayloadXendit,
  type HasilParseWebhook,
} from "./pembayaran/webhook-xendit.js";
