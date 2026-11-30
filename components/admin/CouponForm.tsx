"use client";

// Kampanya kuponu oluşturma. Puan karşılığı DEĞİL — müşterinin kendi puan
// çevirisi Hesabım → Puanlarım'dan yapılıyor.
import { useActionState, useState } from "react";
import { createCouponAction } from "@/lib/admin-actions";
import { couponCodeError, normalizeCouponCode, COUPON_BATCH_MAX } from "@/lib/coupons-codes";
import type { FormState } from "@/lib/form-state";

export default function CouponForm({
  userId,
  userLabel,
}: {
  // Belirli bir üyeye kupon veriliyorsa (üye detay sayfasından).
  userId?: string;
  userLabel?: string;
}) {
  const [state, action, pending] = useActionState<FormState, FormData>(
    createCouponAction,
    {}
  );
  const [open, setOpen] = useState(Boolean(userId));
  // Kampanya adı (kupon kodu) ve adet. Belirli bir üyeye kupon verilirken
  // adet seçimi gösterilmez: sahibi olan kupon yalnız o kişiye açık.
  const [code, setCode] = useState("");
  const [count, setCount] = useState(1);
  const input =
    "mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand";

  const normalized = normalizeCouponCode(code);
  const codeErr = code.trim() ? couponCodeError(code) : null;
  // Önizleme: adet 1 ise kod aynen, çoksa numaralandırılmış hali.
  const preview = !normalized
    ? "GBT-XXXX-XXXX (rastgele)"
    : count > 1
      ? `${normalized}-001 … ${normalized}-${String(count).padStart(
          Math.max(3, String(count).length),
          "0"
        )}`
      : normalized;

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white transition hover:bg-accent-dark"
      >
        Kupon Oluştur
      </button>
    );
  }

  return (
    <form action={action} className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5">
      <div className="flex items-center justify-between">
        <h2 className="font-bold text-brand">
          {userId ? `Kupon ver — ${userLabel ?? "üye"}` : "Yeni Kampanya Kuponu"}
        </h2>
        {!userId && (
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="text-xs text-slate-400 hover:text-slate-600"
          >
            Kapat
          </button>
        )}
      </div>

      {state.message && (
        <p className="mt-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">
          {state.message}
        </p>
      )}
      {state.error && (
        <p className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">
          {state.error}
        </p>
      )}

      {userId && <input type="hidden" name="userId" value={userId} />}

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block text-sm font-medium text-slate-600">
          Kupon Kodu / Kampanya Adı
          <input
            name="code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="GBT100"
            maxLength={24}
            className={`${input} font-mono uppercase ${
              codeErr ? "border-red-400 bg-red-50 text-red-900" : ""
            }`}
          />
          {codeErr ? (
            <span className="mt-1 block text-xs font-medium text-red-600">
              ⚠ {codeErr}
            </span>
          ) : (
            <span className="mt-1 block text-xs text-slate-400">
              Boş bırakırsanız rastgele kod üretilir.
            </span>
          )}
        </label>

        {!userId && (
          <label className="block text-sm font-medium text-slate-600">
            Adet
            <input
              name="count"
              type="number"
              min={1}
              max={COUPON_BATCH_MAX}
              value={count}
              onChange={(e) =>
                setCount(
                  Math.max(1, Math.min(COUPON_BATCH_MAX, Number(e.target.value) || 1))
                )
              }
              className={input}
            />
            <span className="mt-1 block text-xs text-slate-400">
              1 kupon = 1 kullanım. 100 adet için 100 numaralı kod üretilir.
            </span>
          </label>
        )}
      </div>

      <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
        Üretilecek kod{count > 1 ? "lar" : ""}:{" "}
        <strong className="font-mono">{preview}</strong>
        {count > 1 && (
          <span className="mt-0.5 block text-slate-400">
            Kupon kodu benzersiz olmak zorunda (her kupon tek kullanımlık), bu
            yüzden aynı kampanyanın kuponları numaralandırılır. Aynı adla
            sonradan kupon eklerseniz numaralar kaldığı yerden devam eder.
          </span>
        )}
      </p>

      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <label className="block text-sm font-medium text-slate-600">
          Tutar (₺)
          <input
            name="amount"
            type="number"
            min={1}
            required
            defaultValue={100}
            className={input}
          />
        </label>
        <label className="block text-sm font-medium text-slate-600">
          Geçerlilik (gün)
          <input
            name="expiresInDays"
            type="number"
            min={0}
            defaultValue={0}
            className={input}
          />
          <span className="mt-1 block text-xs text-slate-400">0 = süresiz</span>
        </label>
        <label className="block text-sm font-medium text-slate-600">
          Not
          <input name="note" className={input} placeholder="Kampanya adı / gerekçe" />
        </label>
      </div>

      {!userId && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Üye seçilmediği için kuponu <strong>kodu bilen herkes</strong>
          kullanabilir. Belirli bir müşteriye vermek için üye detay sayfasındaki
          kupon formunu kullanın.
        </p>
      )}

      <button
        disabled={pending || Boolean(codeErr)}
        className="mt-4 rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white transition enabled:hover:bg-accent-dark disabled:opacity-50"
      >
        {pending
          ? "Oluşturuluyor…"
          : count > 1
            ? `${count} Kupon Oluştur`
            : "Kuponu Oluştur"}
      </button>
    </form>
  );
}
