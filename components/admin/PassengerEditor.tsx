"use client";

// Rezervasyondaki yolcuların düzenleme listesi. Her yolcu için "Düzelt"
// düğmesi; açılan form yalnız o yolcuyu kaydeder (bkz. PassengerEditForm).
import { useState } from "react";
import PassengerEditForm, {
  type PassengerEditData,
} from "@/components/admin/PassengerEditForm";
import { genderLabel } from "@/lib/shared";

export default function PassengerEditor({
  passengers,
  editable,
}: {
  passengers: PassengerEditData[];
  editable: boolean;
}) {
  const [openId, setOpenId] = useState<string | null>(null);

  if (passengers.length === 0) return null;

  return (
    <section className="rounded-2xl bg-white p-6 shadow-sm">
      <h2 className="font-bold text-brand">Bilgi Düzeltme</h2>
      <p className="mt-1 mb-4 text-xs text-slate-400">
        Yanlış girilen ad, soyad, kimlik no, uyruk, cinsiyet ya da doğum tarihini
        buradan düzeltin — rezervasyon silinmez, koltuk ve tahsilat geçmişi
        olduğu gibi kalır.
      </p>

      {!editable ? (
        <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-500">
          İptal edilmiş ya da süresi dolmuş rezervasyonun yolcu bilgileri
          düzenlenemez.
        </p>
      ) : (
        <div className="space-y-3">
          {passengers.map((p) =>
            openId === p.id ? (
              <PassengerEditForm
                key={p.id}
                passenger={p}
                onClose={() => setOpenId(null)}
              />
            ) : (
              <div
                key={p.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-100 px-4 py-3"
              >
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-slate-800">
                    {p.firstName} {p.lastName}
                    {p.seatCode && (
                      <span className="ml-2 rounded-md bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-500">
                        Koltuk {p.seatCode}
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-400">
                    {p.idNumber || "kimlik no yok"}
                    {p.gender && ` · ${genderLabel(p.gender)}`}
                    {p.birthDate && ` · ${p.birthDate}`}
                    {p.nationality === "FOREIGN" && ` · ${p.country || "yabancı"}`}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setOpenId(p.id)}
                  className="shrink-0 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-brand transition hover:bg-slate-50"
                >
                  Düzelt
                </button>
              </div>
            )
          )}
        </div>
      )}
    </section>
  );
}
