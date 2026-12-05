"use client";

// Son Silinenler'de ÇOKLU seçim: toplu geri yükleme ve toplu KALICI silme.
//
// Buradaki kalıcı silme geri alınamaz, bu yüzden ayrı bir onay adımı var ve
// metinde kaç kayıt olduğu yazılı. Satırlar karışık türde olduğu için her
// onay kutusu "model:id" taşır (bkz. lib/admin-actions.ts bulkPurgeAction).
//
// DİKKAT — children bir <form> İÇİNE SARILMAZ: satırların kendi "Geri yükle"
// ve "Kalıcı sil" formları var ve HTML'de <form> iç içe geçemez (ayrıntı:
// components/admin/BulkDeleteForm.tsx). İşlem şeridi kendi formudur.
import { useActionState, useRef, useState } from "react";
import { bulkPurgeAction, bulkRestoreAction } from "@/lib/admin-actions";
import {
  readSelectedIds,
  setAllCheckboxes,
} from "@/components/admin/BulkDeleteForm";
import type { FormState } from "@/lib/form-state";

export default function TrashBulkForm({
  total,
  children,
}: {
  total: number;
  children: React.ReactNode;
}) {
  const [purgeState, purgeDispatch, purging] = useActionState<FormState, FormData>(
    bulkPurgeAction,
    {}
  );
  const [restoreState, restoreDispatch, restoring] = useActionState<FormState, FormData>(
    bulkRestoreAction,
    {}
  );
  const scopeRef = useRef<HTMLDivElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const [ids, setIds] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);

  const state = purgeState.error || purgeState.message ? purgeState : restoreState;

  function recount() {
    const next = readSelectedIds(scopeRef.current);
    setIds(next);
    if (next.length === 0) setConfirming(false);
  }

  function setAll(checked: boolean) {
    setAllCheckboxes(scopeRef.current, checked);
    recount();
  }

  // Gönderimde seçimi temizle (bkz. BulkDeleteForm'daki aynı not): React
  // FormData'yı action çağrılmadan önce topluyor, temizlik payload'ı bozmaz.
  function clearSelection() {
    setAllCheckboxes(scopeRef.current, false);
    if (selectAllRef.current) selectAllRef.current.checked = false;
    setIds([]);
    setConfirming(false);
  }

  function restoreAction(fd: FormData) {
    clearSelection();
    return restoreDispatch(fd);
  }

  function purgeAction(fd: FormData) {
    clearSelection();
    return purgeDispatch(fd);
  }

  const selected = ids.length;

  return (
    <div ref={scopeRef} onChange={recount}>
      <form className="sticky top-0 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white/95 px-3 py-2 backdrop-blur">
        {ids.map((id) => (
          <input key={id} type="hidden" name="ids" value={id} />
        ))}

        <label className="flex items-center gap-2 text-xs font-medium text-slate-600">
          <input
            ref={selectAllRef}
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

            <span className="ml-auto flex flex-wrap items-center gap-2">
              {/* Geri yükleme zararsız: tek tuş. */}
              <button
                formAction={restoreAction}
                disabled={restoring || purging}
                className="rounded-lg bg-brand px-3 py-1.5 text-xs font-bold text-white transition enabled:hover:opacity-90 disabled:opacity-50"
              >
                {restoring ? "Yükleniyor…" : `${selected} kaydı geri yükle`}
              </button>

              {!confirming ? (
                <button
                  type="button"
                  onClick={() => setConfirming(true)}
                  className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-bold text-red-600 transition hover:bg-red-50"
                >
                  Kalıcı sil
                </button>
              ) : (
                <>
                  <span className="text-xs font-semibold text-red-700">
                    {selected} kayıt KALICI silinecek, geri alınamaz.
                  </span>
                  <button
                    formAction={purgeAction}
                    disabled={purging || restoring}
                    className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-bold text-white transition enabled:hover:bg-red-700 disabled:opacity-50"
                  >
                    {purging ? "Siliniyor…" : "Evet, kalıcı sil"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirming(false)}
                    className="text-xs text-slate-500"
                  >
                    Vazgeç
                  </button>
                </>
              )}
            </span>
          </>
        )}
      </form>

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
    </div>
  );
}

// Çöp kutusu satırının onay kutusu — değer "model:id" (satırlar karışık türde).
export function TrashCheckbox({ model, id }: { model: string; id: string }) {
  return (
    <input
      type="checkbox"
      name="ids"
      value={`${model}:${id}`}
      aria-label="Kaydı seç"
      className="h-4 w-4 cursor-pointer accent-accent"
    />
  );
}
