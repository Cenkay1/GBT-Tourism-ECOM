"use client";

// Kısmi iptal — rezervasyondan yolcu çıkarma.
//
// Neden ayrı bir bölüm: 6 kişilik bir kayıtta 3 kişi vazgeçtiğinde tek yol
// kaydı tamamen silip 3 kişilik yenisini açmaktı. Bu sırada rezervasyon
// numarası, ödeme geçmişi ve tahsilat defteri kayboluyordu.
//
// Yıkıcı bir işlem (yolcu satırı silinir, koltuk satışa açılır), bu yüzden:
//   • seçim yapılmadan hiçbir şey görünmez,
//   • neden yazmak zorunludur,
//   • ne olacağı ONAYDAN ÖNCE rakamla yazılır.
import { useActionState, useState } from "react";
import { cancelPassengersAction } from "@/lib/booking-edit-actions";
import type { FormState } from "@/lib/form-state";
import { formatPrice } from "@/lib/shared";

export interface CancelablePassenger {
  id: string;
  firstName: string;
  lastName: string;
  seatCode: string | null;
}

export default function CancelPassengersForm({
  bookingId,
  passengers,
  totalAmount,
  paidAmount,
  currency,
}: {
  bookingId: string;
  passengers: CancelablePassenger[];
  totalAmount: number;
  paidAmount: number;
  currency: string;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    cancelPassengersAction,
    {}
  );
  const [secili, setSecili] = useState<string[]>([]);
  const [onay, setOnay] = useState(false);

  // Kişi payı sunucudaki hesapla AYNI olmalı (lib/booking-cancel.ts shareOf):
  // görevli onaydan önce gerçek rakamı görsün.
  const pay =
    passengers.length > 0 ? Math.round(totalAmount / passengers.length) : 0;
  const yeniToplam = Math.max(0, totalAmount - pay * secili.length);
  const iadeEdilecek = Math.max(0, paidAmount - yeniToplam);
  const hepsi = secili.length >= passengers.length && passengers.length > 0;

  function toggle(id: string) {
    setOnay(false);
    setSecili((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  }

  if (passengers.length <= 1) return null;

  return (
    <section className="rounded-2xl bg-white p-6 shadow-sm">
      <h2 className="font-bold text-brand">Yolcu Çıkar (kısmi iptal)</h2>
      <p className="mt-0.5 text-sm text-slate-500">
        Vazgeçen yolcuları seçin. Koltukları satışa açılır ve toplam tutar kişi
        payı kadar düşer. <strong>Rezervasyon silinmez</strong> — numarası,
        ödeme geçmişi ve tahsilat defteri olduğu gibi kalır.
      </p>

      <form action={action} className="mt-4">
        <input type="hidden" name="bookingId" value={bookingId} />

        <div className="space-y-1.5">
          {passengers.map((p) => (
            <label
              key={p.id}
              className="flex cursor-pointer items-center gap-3 rounded-lg bg-slate-50 px-3 py-2 text-sm hover:bg-slate-100"
            >
              <input
                type="checkbox"
                name="passengerIds"
                value={p.id}
                checked={secili.includes(p.id)}
                onChange={() => toggle(p.id)}
                className="h-4 w-4 cursor-pointer accent-red-600"
              />
              <span className="font-medium text-slate-800">
                {p.firstName} {p.lastName}
              </span>
              <span className="text-xs text-slate-500">
                {p.seatCode ? `${p.seatCode} koltuğu` : "koltuksuz"}
              </span>
              <span className="ml-auto text-xs text-slate-400">
                {formatPrice(pay, currency)}
              </span>
            </label>
          ))}
        </div>

        {secili.length > 0 && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
            {hepsi ? (
              <p className="text-sm font-semibold text-amber-900">
                Tüm yolcular seçildi. Rezervasyonun tamamını iptal etmek için
                aşağıdaki &quot;İptal et&quot; düğmesini kullanın — orada iptal
                nedeni, müşteri bildirimi ve puan iadesi de işlenir.
              </p>
            ) : (
              <>
                <p className="text-sm font-semibold text-amber-900">
                  {secili.length} yolcu çıkarılacak:
                </p>
                <ul className="mt-2 space-y-1 text-sm text-amber-900">
                  <li>
                    Toplam tutar{" "}
                    <strong>{formatPrice(totalAmount, currency)}</strong> →{" "}
                    <strong>{formatPrice(yeniToplam, currency)}</strong>
                  </li>
                  <li>
                    Koltuklar satışa açılacak:{" "}
                    <strong>
                      {passengers
                        .filter((p) => secili.includes(p.id) && p.seatCode)
                        .map((p) => p.seatCode)
                        .join(", ") || "—"}
                    </strong>
                  </li>
                  {iadeEdilecek > 0 && (
                    <li className="font-bold">
                      Fazla tahsilat {formatPrice(iadeEdilecek, currency)} — bu
                      parayı müşteriye iade etmeniz gerekecek (otomatik iade
                      YAPILMAZ).
                    </li>
                  )}
                </ul>

                <label className="mt-3 block text-xs font-medium text-amber-900">
                  İptal nedeni (zorunlu)
                  <input
                    name="reason"
                    required
                    placeholder="Örn. 3 yolcu sağlık nedeniyle vazgeçti"
                    disabled={pending}
                    className="mt-1 w-full rounded-lg border border-amber-200 px-3 py-2 text-sm text-slate-800 outline-none focus:border-amber-400"
                  />
                </label>

                {!onay ? (
                  <button
                    type="button"
                    onClick={() => setOnay(true)}
                    className="mt-3 rounded-lg bg-red-600 px-4 py-2 text-sm font-bold text-white transition hover:bg-red-700"
                  >
                    {secili.length} yolcuyu çıkar
                  </button>
                ) : (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-red-700">
                      Emin misiniz? Yolcu kaydı silinir, koltuk satışa açılır.
                    </span>
                    <button
                      disabled={pending}
                      className="rounded-lg bg-red-600 px-4 py-2 text-sm font-bold text-white transition enabled:hover:bg-red-700 disabled:opacity-50"
                    >
                      {pending ? "Çıkarılıyor…" : "Evet, çıkar"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setOnay(false)}
                      className="text-sm text-slate-500"
                    >
                      Vazgeç
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {state.error && (
          <p role="alert" className="mt-3 text-sm font-medium text-red-600">
            ⚠ {state.error}
          </p>
        )}
        {state.message && (
          <p role="status" className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">
            ✓ {state.message}
          </p>
        )}
      </form>
    </section>
  );
}
