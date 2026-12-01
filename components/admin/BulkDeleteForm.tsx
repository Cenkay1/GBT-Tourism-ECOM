"use client";

// Listelerde ÇOKLU seçim ve toplu silme.
//
// Neden böyle bir sarmalayıcı: satırları tek tek silmek yüzlerce kayıtta
// kullanılamaz hâle geliyordu. Burada bir <form> açılıyor; satırların
// onay kutuları (name="ids") sunucu bileşeni tarafından children içinde
// basılıyor. Böylece satır verisinin tamamını istemciye taşımak gerekmiyor —
// "tümünü seç" kendi formundaki kutuları DOM'dan okuyarak çalışıyor.
//
// Silme KALICI DEĞİL: kayıtlar Son Silinenler'e gider (25 gün). Yanlış
// seçimle 200 kaydı kaybetmek mümkün olmasın.
import { useActionState, useRef, useState } from "react";
import { bulkTrashAction } from "@/lib/admin-actions";
import type { FormState } from "@/lib/form-state";
import type { TrashModel } from "@/lib/trash";

export default function BulkDeleteForm({
  model,
  itemLabel,
  children,
  total,
}: {
  model: TrashModel;
  // "rezervasyon", "tur"… buton metninde kullanılır.
  itemLabel: string;
  children: React.ReactNode;
  // Listede kaç satır var (bilgi amaçlı; seçim sayısı DOM'dan okunur).
  total: number;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    bulkTrashAction,
    {}
  );
  const formRef = useRef<HTMLFormElement>(null);
  const [selected, setSelected] = useState(0);
  const [confirming, setConfirming] = useState(false);

  // Seçim sayısını formun KENDİ kutularından oku: satırlar sunucuda
  // basıldığı için istemci tarafında bir listeye sahip değiliz.
  function recount() {
    const boxes = formRef.current?.querySelectorAll<HTMLInputElement>(
      'input[name="ids"]'
    );
    if (!boxes) return;
    let n = 0;
    for (const b of boxes) if (b.checked) n++;
    setSelected(n);
    if (n === 0) setConfirming(false);
  }

  function setAll(checked: boolean) {
    const boxes = formRef.current?.querySelectorAll<HTMLInputElement>(
      'input[name="ids"]'
    );
    if (!boxes) return;
    for (const b of boxes) b.checked = checked;
    recount();
  }

  return (
    <form
      ref={formRef}
      action={action}
      onChange={recount}
      onSubmit={() => {
        setConfirming(false);
        setSelected(0);
      }}
    >
      <input type="hidden" name="model" value={model} />

      {/* İşlem şeridi — seçim varken belirir ve yapışkan durur: 200 satırlık
          listede aşağı kaydırırken buton kaybolmasın. */}
      <div className="sticky top-0 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white/95 px-3 py-2 backdrop-blur">
        <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
          <input
            type="checkbox"
            onChange={(e) => setAll(e.target.checked)}
            className="h-4 w-4 cursor-pointer accent-accent"
          />
          Tümünü seç
        </label>

        <span className="text-xs text-slate-400">
          {selected > 0 ? `${selected} / ${total} seçili` : `${total} kayıt`}
        </span>

        {selected > 0 && (
          <>
            <button
              type="button"
              onClick={() => setAll(false)}
              className="text-xs font-medium text-slate-500 hover:text-brand"
            >
              Seçimi temizle
            </button>

            {!confirming ? (
              <button
                type="button"
                onClick={() => setConfirming(true)}
                className="ml-auto rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-red-700"
              >
                Seçili {selected} {itemLabel} sil
              </button>
            ) : (
              <span className="ml-auto flex items-center gap-2">
                <span className="text-xs text-red-700">
                  {selected} kayıt Son Silinenler&apos;e taşınacak. Onaylıyor
                  musunuz?
                </span>
                <button
                  disabled={pending}
                  className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white transition enabled:hover:bg-red-700 disabled:opacity-50"
                >
                  {pending ? "Siliniyor…" : "Evet, sil"}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(false)}
                  className="text-xs text-slate-500"
                >
                  Vazgeç
                </button>
              </span>
            )}
          </>
        )}
      </div>

      {state.error && (
        <p className="mb-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-700">
          ⚠ {state.error}
        </p>
      )}
      {state.message && (
        <p className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">
          ✓ {state.message}
        </p>
      )}

      {children}
    </form>
  );
}

// Satırlardaki onay kutusu. Sunucu bileşenlerinden kullanılabilsin diye
// ayrı export: kendi durumunu tutmaz, formu saran BulkDeleteForm sayar.
export function BulkCheckbox({ id }: { id: string }) {
  return (
    <input
      type="checkbox"
      name="ids"
      value={id}
      aria-label="Kaydı seç"
      className="h-4 w-4 cursor-pointer accent-accent"
    />
  );
}
