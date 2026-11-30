"use client";

// Rezervasyonun iletişim bilgilerini YERİNDE düzeltme.
//
// Neden burada: yanlış yazılan bir telefon ya da soyadı için rezervasyonun
// iptal edilip yeniden açılması gerekiyordu. Alan hataları sunucuya gitmeden
// (sayfa yenilenmeden) gösteriliyor; kaydetme ise server action ile.
import { useActionState, useState } from "react";
import { updateBookingContactAction } from "@/lib/booking-edit-actions";
import {
  nameFieldError,
  phoneFieldError,
  emailFieldError,
} from "@/lib/shared";
import type { FormState } from "@/lib/form-state";

export default function BookingContactForm({
  bookingId,
  contactName,
  contactPhone,
  contactEmail,
  editable,
}: {
  bookingId: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  // İptal/süresi dolmuş rezervasyonda düzenleme kapalı (sunucu da reddeder).
  editable: boolean;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    updateBookingContactAction,
    {}
  );
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState({
    name: contactName,
    phone: contactPhone,
    email: contactEmail,
  });
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitted, setSubmitted] = useState(false);

  const errors: Record<string, string> = {};
  const n = nameFieldError(form.name, "Ad soyad");
  if (n) errors.name = n;
  const p = phoneFieldError(form.phone);
  if (p) errors.phone = p;
  const e = emailFieldError(form.email);
  if (e) errors.email = e;

  const shown = (k: string) =>
    submitted || touched[k] ? errors[k] : undefined;
  const invalid = Object.keys(errors).length > 0;

  if (!open) {
    return (
      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4">
        {editable ? (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-brand transition hover:bg-slate-50"
          >
            İletişim bilgilerini düzenle
          </button>
        ) : (
          <p className="text-xs text-slate-400">
            İptal / süresi dolmuş rezervasyonun bilgileri düzenlenemez.
          </p>
        )}
        {state.message && (
          <span className="text-xs font-semibold text-emerald-700">
            ✓ {state.message}
          </span>
        )}
      </div>
    );
  }

  return (
    <form
      action={action}
      onSubmit={(ev) => {
        if (invalid) {
          ev.preventDefault();
          setSubmitted(true);
        }
      }}
      className="mt-4 space-y-3 border-t border-slate-100 pt-4"
    >
      <input type="hidden" name="bookingId" value={bookingId} />

      {state.error && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
          ⚠ {state.error}
        </p>
      )}
      {state.message && (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
          ✓ {state.message}
        </p>
      )}

      <div className="grid gap-3 sm:grid-cols-3">
        <EditField
          name="contactName"
          labelText="Ad Soyad"
          value={form.name}
          onChange={(v) => setForm((f) => ({ ...f, name: v }))}
          onTouch={() => setTouched((t) => ({ ...t, name: true }))}
          error={shown("name")}
        />
        <EditField
          name="contactPhone"
          labelText="Telefon"
          value={form.phone}
          onChange={(v) => setForm((f) => ({ ...f, phone: v }))}
          onTouch={() => setTouched((t) => ({ ...t, phone: true }))}
          error={shown("phone")}
          placeholder="0(5xx) xxx xx xx"
          inputMode="tel"
        />
        <EditField
          name="contactEmail"
          labelText="E-posta"
          value={form.email}
          onChange={(v) => setForm((f) => ({ ...f, email: v }))}
          onTouch={() => setTouched((t) => ({ ...t, email: true }))}
          error={shown("email")}
          type="email"
        />
      </div>

      <p className="text-xs text-slate-400">
        Bilet, kalan ödeme bağlantısı ve hatırlatmalar bu e-postaya gider.
      </p>

      <div className="flex gap-2">
        <button
          disabled={pending}
          className="rounded-lg bg-accent px-4 py-2 text-xs font-bold text-white transition enabled:hover:bg-accent-dark disabled:opacity-50"
        >
          {pending ? "Kaydediliyor…" : "Kaydet"}
        </button>
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            setForm({ name: contactName, phone: contactPhone, email: contactEmail });
            setSubmitted(false);
          }}
          className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
        >
          Vazgeç
        </button>
      </div>
    </form>
  );
}

// Admin düzenleme alanı — hata varsa kutu kırmızı, gerekçe altında.
export function EditField({
  name,
  labelText,
  value,
  onChange,
  onTouch,
  error,
  placeholder,
  type = "text",
  inputMode,
  maxLength,
}: {
  name: string;
  labelText: string;
  value: string;
  onChange: (v: string) => void;
  onTouch: () => void;
  error?: string;
  placeholder?: string;
  type?: string;
  inputMode?: "text" | "tel" | "email" | "numeric";
  maxLength?: number;
}) {
  return (
    <label className="block text-xs font-medium text-slate-500">
      {labelText}
      <input
        name={name}
        type={type}
        inputMode={inputMode}
        maxLength={maxLength}
        placeholder={placeholder}
        value={value}
        onChange={(ev) => onChange(ev.target.value)}
        onBlur={onTouch}
        aria-invalid={error ? true : undefined}
        className={`mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-brand ${
          error ? "border-red-400 bg-red-50 text-red-900" : "border-slate-200"
        }`}
      />
      {error && (
        <span className="mt-1 block text-xs font-medium text-red-600">⚠ {error}</span>
      )}
    </label>
  );
}
