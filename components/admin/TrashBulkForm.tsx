"use client";

// Son Silinenler'de ÇOKLU seçim: toplu geri yükleme ve toplu KALICI silme.
//
// Buradaki kalıcı silme geri alınamaz, bu yüzden ayrı bir onay adımı var ve
// metinde kaç kayıt olduğu yazılı. Satırlar karışık türde olduğu için her
// onay kutusu "model:id" taşır (bkz. lib/admin-actions.ts bulkPurgeAction).
import { useActionState, useRef, useState } from "react";
import { bulkPurgeAction, bulkRestoreAction } from "@/lib/admin-actions";
import type { FormState } from "@/lib/form-state";

export default function TrashBulkForm({
  total,
  children,
}: {
  total: number;
  children: React.ReactNode;
}) {
  const [purgeState, purgeAction, purging] = useActionState<FormState, FormData>(
    bulkPurgeAction,
    {}
  );
  const [restoreState, restoreAction, restoring] = useActionState<FormState, FormData>(
    bulkRestoreAction,
    {}
  );
  const formRef = useRef<HTMLFormElement>(null);
  const [selected, setSelected] = useState(0);
  const [confirming, setConfirming] = useState(false);

  const state = purgeState.error || purgeState.message ? purgeState : restoreState;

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
      onChange={recount}
      onSubmit={() => {
        setConfirming(false);
        setSelected(0);
      }}
    >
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
