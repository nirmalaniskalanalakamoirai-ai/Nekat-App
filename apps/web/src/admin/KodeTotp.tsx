// Isian kode authenticator untuk tindakan yang memengaruhi uang (T-057, CWE-308): β promo, diskon, gratis
// ongkir, armada & tarif ongkir. Kode baru (6 digit) per simpan; server memakai kode sekali saja.
// T-059: tempelan "123 456" (format aplikasi authenticator) diterima — maks 7 karakter, satu spasi di tengah
// boleh; spasi dibuang `kodeTotpDariForm`. Isian dikosongkan setelah simpan berhasil (`kosongkanKodeTotp`).
export function InputKodeTotp({ label }: { label?: string }) {
  return (
    <label className="adm-field">
      <span>{label ?? "Kode authenticator (6 digit, kode baru)"}</span>
      <input
        className="input adm-angka"
        name="kodeTotp"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{3} ?\d{3}"
        minLength={6}
        maxLength={7}
        required
      />
    </label>
  );
}
