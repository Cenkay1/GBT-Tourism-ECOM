"use client";

// Tarih aralığını tek seferde doldurma ("12-18 Mayıs özel kiralama").
// Izgarada 7 hücreyi tek tek tıklamak yerine aralık verilir.
import { useActionState } from "react";
import { setBusRangeAction } from "@/lib/fleet-calendar-actions";
import { FLEET_STATUSES, MANUAL_STATUSES } from "@/lib/fleet-calendar-shared";
import type { FormState } from "@/lib/form-state";

export default function FleetRangeForm({
  buses,
  defaultFrom,
  defaultTo,
}: {
  buses: { id: string; plate: string; active: boolean }[];
  defaultFrom: string;
  defaultTo: string;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    setBusRangeAction,
    {}
  );
  const field =
    "mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand";
  const label = "block text-xs font-medium text-slate-500";

  if (buses.length === 0) return null;

  return (
    <form action={action} className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5">
      <h2 className="font-bold text-brand">Aralığı Toplu Doldur</h2>
      <p className="mt-0.5 text-xs text-slate-400">
        Örnek: bir aracı 12-18 Mayıs arası “özel kiralama” olarak işaretleyip
        şoförünü yazın. Temizlemek için durumu <strong>Müsait</strong> seçip
        şoför ve not alanlarını boş bırakın.
      </p>

      {state.error && (
        <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-700">
          ⚠ {state.error}
        </p>
      )}
      {state.message && (
        <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">
          ✓ {state.message}
        </p>
      )}

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-6">
        <label className={label}>
          Araç
          <select name="busId" required className={field}>
            {buses.map((b) => (
              <option key={b.id} value={b.id}>
                {b.plate}
                {!b.active ? " (pasif)" : ""}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Başlangıç
          <input type="date" name="from" required defaultValue={defaultFrom} className={field} />
        </label>
        <label className={label}>
          Bitiş
          <input type="date" name="to" required defaultValue={defaultTo} className={field} />
        </label>
        <label className={label}>
          Durum
          <select name="status" defaultValue="DOLU" className={field}>
            {MANUAL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {FLEET_STATUSES[s].label}
              </option>
            ))}
          </select>
        </label>
        <label className={label}>
          Şoför
          <input name="driver" maxLength={200} placeholder="Şoför adı" className={field} />
        </label>
        <label className={label}>
          Not
          <input name="note" maxLength={200} placeholder="Kim için" className={field} />
        </label>
      </div>

      <button
        disabled={pending}
        className="mt-4 rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white transition enabled:hover:bg-accent-dark disabled:opacity-50"
      >
        {pending ? "Kaydediliyor…" : "Aralığı Doldur"}
      </button>
    </form>
  );
}
