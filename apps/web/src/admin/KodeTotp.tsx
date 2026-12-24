// Isian kode authenticator untuk tindakan yang memengaruhi uang (T-057, CWE-308): β promo, diskon, gratis
// ongkir, armada & tarif ongkir. Kode baru (6 digit) per simpan; server memakai kode sekali saja.
export function InputKodeTotp({ label }: { label?: string }) {
  return (
    <label className="adm-field">
      <span>{label ?? "Kode authenticator (6 digit, kode baru)"}</span>
      <input
        className="input adm-angka"
        name="kodeTotp"
        inputMode="numeric"
        autoComplete="one-time-code"
        pattern="\d{6}"
        minLength={6}
        maxLength={6}
        required
      />
    </label>
  );
}
