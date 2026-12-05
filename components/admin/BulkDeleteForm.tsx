"use client";

// Listelerde ÇOKLU seçim ve toplu silme.
//
// Neden böyle bir sarmalayıcı: satırları tek tek silmek yüzlerce kayıtta
// kullanılamaz hâle geliyordu. Satırların onay kutuları (name="ids") sunucu
// bileşeni tarafından children içinde basılıyor; böylece satır verisinin
// tamamını istemciye taşımak gerekmiyor — seçim DOM'dan okunuyor.
//
// Silme KALICI DEĞİL: kayıtlar Son Silinenler'e gider (25 gün). Yanlış
// seçimle 200 kaydı kaybetmek mümkün olmasın.
//
// DİKKAT — children bir <form> İÇİNE SARILMAZ. Satırlar kendi işlem
// formlarını taşıyor ("Pasifleştir", "Sil", "Devret", "Not ekle"…). HTML'de
// <form> iç içe geçemez: tarayıcının ayrıştırıcısı içteki <form> etiketini
// sessizce düşürür, o satır düğmeleri DIŞ formun submit düğmesine dönüşür ve
// kendi sunucu eylemleri yerine toplu silmeyi (boş seçimle) çalıştırır. Bu
// yüzden burada children yalnız bir <div> içinde durur; <form> olan tek şey
// işlem şeridi ve seçili id'ler ona gizli input olarak yazılır.
import { useActionState, useRef, useState } from "react";
import { bulkTrashAction } from "@/lib/admin-actions";
import type { FormState } from "@/lib/form-state";
import type { TrashModel } from "@/lib/trash";

// Satır onay kutularını oku. Şeritteki gizli id input'ları da name="ids"
// taşıdığı için seçici checkbox'la sınırlanıyor.
export function readSelectedIds(scope: HTMLElement | null): string[] {
  if (!scope) return [];
  const boxes = scope.querySelectorAll<HTMLInputElement>(
    'input[type="checkbox"][name="ids"]'
  );
  const out: string[] = [];
  for (const b of boxes) if (b.checked) out.push(b.value);
  return out;
}

export function setAllCheckboxes(scope: HTMLElement | null, checked: boolean) {
  if (!scope) return;
  const boxes = scope.querySelectorAll<HTMLInputElement>(
    'input[type="checkbox"][name="ids"]'
  );
  for (const b of boxes) b.checked = checked;
}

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
  const [state, dispatch, pending] = useActionState<FormState, FormData>(
    bulkTrashAction,
    {}
  );
  const scopeRef = useRef<HTMLDivElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const [ids, setIds] = useState<string[]>([]);
  const [confirming, setConfirming] = useState(false);

  // Seçim DOM'dan okunur: satırlar sunucuda basıldığı için istemci tarafında
  // bir listeye sahip değiliz. onChange sarmalayıcı div'de dinleniyor —
  // React'in change olayı kabarcıklanır, satırdaki kutu buraya ulaşır.
  function recount() {
    const next = readSelectedIds(scopeRef.current);
    setIds(next);
    if (next.length === 0) setConfirming(false);
  }

  function setAll(checked: boolean) {
    setAllCheckboxes(scopeRef.current, checked);
    recount();
  }

  // Gönderimde seçimi temizle. React, action'ı çağırmadan ÖNCE FormData'yı
  // topladığı için gizli id input'ları zaten yüklenmiştir — temizlik payload'ı
  // etkilemez. (Effect ile temizlemek kaskad render tetikliyordu.)
  function action(fd: FormData) {
    setAllCheckboxes(scopeRef.current, false);
    if (selectAllRef.current) selectAllRef.current.checked = false;
    setIds([]);
    setConfirming(false);
    return dispatch(fd);
  }

  const selected = ids.length;

  return (
    <div ref={scopeRef} onChange={recount}>
      {/* İşlem şeridi — seçim varken belirir ve yapışkan durur: 200 satırlık
          listede aşağı kaydırırken buton kaybolmasın. Şerit KENDİ formudur,
          satırları sarmaz (bkz. dosya başındaki iç içe form notu). */}
      <form
        action={action}
        className="sticky top-0 z-20 mb-3 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white/95 px-3 py-2 backdrop-blur"
      >
        <input type="hidden" name="model" value={model} />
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
