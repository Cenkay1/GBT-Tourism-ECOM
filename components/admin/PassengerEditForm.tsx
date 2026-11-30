"use client";

// Yolcu bilgilerini YERİNDE düzeltme (ad, soyad, TC/pasaport, uyruk,
// cinsiyet, doğum tarihi).
//
// Neden gerekli: yanlış girilen bir soyadı ya da TC yüzünden rezervasyonun
// silinip yeniden açılması gerekiyordu — koltuk, tahsilat, puan ve fatura
// geçmişi de onunla gidiyordu. Burada kayıt olduğu gibi kalır, yalnız kimlik
// alanları düzeltilir.
//
// Alan hataları sunucuya gitmeden gösterilir: hatalı alan kırmızıya döner ve
// sebebi altında yazar; sayfa yenilenmez.
import { useActionState, useState } from "react";
import { updatePassengerInfoAction } from "@/lib/booking-edit-actions";
import { EditField } from "@/components/admin/BookingContactForm";
import { COUNTRIES } from "@/lib/countries";
import {
  idFieldError,
  nameFieldError,
  genderLabel,
  type Gender,
} from "@/lib/shared";
import type { FormState } from "@/lib/form-state";

export interface PassengerEditData {
  id: string;
  firstName: string;
  lastName: string;
  idNumber: string;
  gender: Gender | "";
  birthDate: string; // "YYYY-MM-DD" ya da ""
  nationality: "TC" | "FOREIGN";
  country: string;
  seatCode: string | null;
}

export default function PassengerEditForm({
  passenger,
  onClose,
}: {
  passenger: PassengerEditData;
  onClose: () => void;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    updatePassengerInfoAction,
    {}
  );
  const [form, setForm] = useState(passenger);
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitted, setSubmitted] = useState(false);

  const foreign = form.nationality === "FOREIGN";
  const errors: Record<string, string> = {};
  const f = nameFieldError(form.firstName, "Ad");
  if (f) errors.firstName = f;
  const l = nameFieldError(form.lastName, "Soyad");
  if (l) errors.lastName = l;
  const i = idFieldError(form.idNumber, foreign);
  if (i) errors.idNumber = i;
  if (!form.gender) errors.gender = "Cinsiyet seçin.";
  if (foreign && !form.country) errors.country = "Ülke seçin.";

  const shown = (k: string) => (submitted || touched[k] ? errors[k] : undefined);
  const invalid = Object.keys(errors).length > 0;
  const bugun = new Date().toISOString().slice(0, 10);

  return (
    <form
      action={action}
      onSubmit={(ev) => {
        if (invalid) {
          ev.preventDefault();
          setSubmitted(true);
        }
      }}
      className={`space-y-3 rounded-xl border p-4 ${
        submitted && invalid
          ? "border-red-300 bg-red-50/60 ring-1 ring-red-200"
          : "border-slate-200 bg-slate-50"
      }`}
    >
      <input type="hidden" name="passengerId" value={passenger.id} />
      <input type="hidden" name="nationality" value={form.nationality} />
      <input type="hidden" name="gender" value={form.gender} />
      <input
        type="hidden"
        name="country"
        value={foreign ? form.country : "Türkiye"}
      />

      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-bold text-brand">
          {passenger.seatCode ? `Koltuk ${passenger.seatCode}` : "Yolcu"} —
          bilgileri düzelt
        </p>
        <button
          type="button"
          onClick={onClose}
          className="text-xs text-slate-400 hover:text-slate-600"
        >
          Kapat
        </button>
      </div>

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
          name="firstName"
          labelText="Ad"
          value={form.firstName}
          onChange={(v) => setForm((p) => ({ ...p, firstName: v }))}
          onTouch={() => setTouched((t) => ({ ...t, firstName: true }))}
          error={shown("firstName")}
        />
        <EditField
          name="lastName"
          labelText="Soyad"
          value={form.lastName}
          onChange={(v) => setForm((p) => ({ ...p, lastName: v }))}
          onTouch={() => setTouched((t) => ({ ...t, lastName: true }))}
          error={shown("lastName")}
        />
        <EditField
          name="idNumber"
          labelText={foreign ? "TC / Pasaport No" : "TC Kimlik No"}
          value={form.idNumber}
          inputMode={foreign ? "text" : "numeric"}
          maxLength={foreign ? 15 : 11}
          onChange={(v) => {
            setForm((p) => ({ ...p, idNumber: v }));
            // 11 hane dolunca sonucu anında söyle.
            if (v.trim().length >= 11)
              setTouched((t) => ({ ...t, idNumber: true }));
          }}
          onTouch={() => setTouched((t) => ({ ...t, idNumber: true }))}
          error={shown("idNumber")}
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium text-slate-500">Uyruk:</span>
        {(
          [
            ["TC", "T.C."],
            ["FOREIGN", "Yabancı"],
          ] as const
        ).map(([val, lbl]) => (
          <button
            key={val}
            type="button"
            onClick={() => setForm((p) => ({ ...p, nationality: val }))}
            className={`rounded-md px-3 py-1 text-xs font-semibold transition ${
              form.nationality === val
                ? "bg-brand text-white"
                : "bg-slate-200 text-slate-600 hover:bg-slate-300"
            }`}
          >
            {lbl}
          </button>
        ))}
        {foreign && (
          <select
            value={form.country}
            onChange={(ev) => {
              setForm((p) => ({ ...p, country: ev.target.value }));
              setTouched((t) => ({ ...t, country: true }));
            }}
            className={`rounded-md border bg-white px-2 py-1 text-xs outline-none focus:border-brand ${
              shown("country") ? "border-red-400" : "border-slate-200"
            }`}
          >
            <option value="">Ülke seçin</option>
            {COUNTRIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        )}
      </div>
      {shown("country") && (
        <p className="text-xs font-medium text-red-600">⚠ {shown("country")}</p>
      )}

      <div className="flex flex-wrap items-end gap-4">
        <div>
          <span className="block text-xs font-medium text-slate-500">Cinsiyet</span>
          <div className="mt-1 flex gap-1.5">
            {(["E", "K"] as Gender[]).map((g) => (
              <button
                key={g}
                type="button"
                onClick={() => {
                  setForm((p) => ({ ...p, gender: g }));
                  setTouched((t) => ({ ...t, gender: true }));
                }}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  form.gender === g
                    ? g === "K"
                      ? "bg-pink-600 text-white"
                      : "bg-blue-600 text-white"
                    : "bg-slate-200 text-slate-600 hover:bg-slate-300"
                }`}
              >
                {genderLabel(g)}
              </button>
            ))}
          </div>
          {shown("gender") && (
            <p className="mt-1 text-xs font-medium text-red-600">
              ⚠ {shown("gender")}
            </p>
          )}
        </div>

        <label className="block text-xs font-medium text-slate-500">
          Doğum Tarihi
          <input
            type="date"
            name="birthDate"
            max={bugun}
            value={form.birthDate}
            onChange={(ev) => setForm((p) => ({ ...p, birthDate: ev.target.value }))}
            className="mt-1 rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand"
          />
        </label>
      </div>

      <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
        Doğum tarihi değişirse yaş grubu yeniden hesaplanır ama{" "}
        <strong>tutar değişmez</strong>. Fiyat farkı gerekiyorsa Tahsilat
        bölümünden düzeltin. Koltuk değişimi ayrı işlemdir.
      </p>

      <div className="flex gap-2">
        <button
          disabled={pending}
          className="rounded-lg bg-accent px-4 py-2 text-xs font-bold text-white transition enabled:hover:bg-accent-dark disabled:opacity-50"
        >
          {pending ? "Kaydediliyor…" : "Yolcuyu Kaydet"}
        </button>
        <button
          type="button"
          onClick={() => {
            setForm(passenger);
            setSubmitted(false);
            setTouched({});
          }}
          className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50"
        >
          Geri al
        </button>
      </div>
    </form>
  );
}
