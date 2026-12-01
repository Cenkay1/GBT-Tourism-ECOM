// Tur listesi filtre şeridi — tarih yakınlığı, konaklama, fiyat ve sıralama.
//
// Sunucu bileşeni: her seçim bir BAĞLANTI (GET). Böylece filtreli liste
// paylaşılabilir, geri tuşu çalışır ve JS kapalıyken de kullanılabilir.
// Kurallar lib/tour-filters.ts'te ve testlenmiş.
import Link from "next/link";
import {
  SORT_LABELS,
  STAY_LABELS,
  WITHIN_OPTIONS,
  tourQuery,
  hasActiveTourFilters,
  type TourFilters,
  type TourSort,
  type StayFilter,
} from "@/lib/tour-filters";

export default function TourFilterBar({
  filters,
  base,
  extra,
  count,
}: {
  filters: TourFilters;
  // Bağlantıların gittiği yol ("/turlar").
  base: string;
  // Korunacak diğer parametreler (arama metni, kategori).
  extra?: { q?: string; kategori?: string };
  count: number;
}) {
  const href = (over: Record<string, string | undefined>) => {
    const q = tourQuery(filters, extra, over);
    return q ? `${base}?${q}` : base;
  };

  const chip = (active: boolean) =>
    `rounded-full px-3 py-1.5 text-xs font-semibold transition ${
      active
        ? "bg-brand text-white"
        : "bg-white text-brand ring-1 ring-slate-200 hover:bg-slate-50"
    }`;

  return (
    <div className="mt-5 space-y-3 rounded-2xl bg-slate-50 p-4">
      {/* Sıralama */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase text-slate-400">Sırala</span>
        {(Object.keys(SORT_LABELS) as TourSort[]).map((s) => (
          <Link
            key={s}
            href={href({ sirala: s === "TARIH" ? undefined : s })}
            className={chip(filters.sort === s)}
          >
            {SORT_LABELS[s]}
          </Link>
        ))}
      </div>

      {/* Konaklama */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase text-slate-400">Tür</span>
        <Link href={href({ konaklama: undefined })} className={chip(!filters.stay)}>
          Tümü
        </Link>
        {(Object.keys(STAY_LABELS) as StayFilter[]).map((k) => (
          <Link
            key={k}
            href={href({ konaklama: filters.stay === k ? undefined : k })}
            className={chip(filters.stay === k)}
          >
            {STAY_LABELS[k]}
          </Link>
        ))}
      </div>

      {/* Yakın tarih */}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-semibold uppercase text-slate-400">Kalkış</span>
        <Link href={href({ gun: undefined })} className={chip(!filters.withinDays)}>
          Tüm tarihler
        </Link>
        {WITHIN_OPTIONS.map((g) => (
          <Link
            key={g}
            href={href({ gun: filters.withinDays === g ? undefined : String(g) })}
            className={chip(filters.withinDays === g)}
          >
            {g} gün içinde
          </Link>
        ))}
      </div>

      {/* Fiyat aralığı — serbest giriş, diğer filtreleri korur */}
      <form action={base} className="flex flex-wrap items-end gap-2">
        {extra?.kategori && <input type="hidden" name="kategori" value={extra.kategori} />}
        {extra?.q && <input type="hidden" name="q" value={extra.q} />}
        {filters.sort !== "TARIH" && (
          <input type="hidden" name="sirala" value={filters.sort} />
        )}
        {filters.stay && <input type="hidden" name="konaklama" value={filters.stay} />}
        {filters.withinDays && (
          <input type="hidden" name="gun" value={String(filters.withinDays)} />
        )}

        <label className="text-xs font-semibold uppercase text-slate-400">
          Fiyat (₺)
          <span className="mt-1 flex items-center gap-1">
            <input
              name="enaz"
              type="number"
              min={0}
              inputMode="numeric"
              defaultValue={filters.minPrice ?? ""}
              placeholder="en az"
              className="w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-700 outline-none focus:border-brand"
            />
            <span className="text-slate-400">—</span>
            <input
              name="encok"
              type="number"
              min={0}
              inputMode="numeric"
              defaultValue={filters.maxPrice ?? ""}
              placeholder="en çok"
              className="w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-sm font-normal text-slate-700 outline-none focus:border-brand"
            />
          </span>
        </label>
        <button className="rounded-lg bg-accent px-4 py-2 text-xs font-bold text-white transition hover:bg-accent-dark">
          Uygula
        </button>

        <span className="ml-auto flex items-center gap-3 text-xs text-slate-500">
          <span>
            <strong className="text-brand">{count}</strong> tur
          </span>
          {hasActiveTourFilters(filters) && (
            <Link
              href={
                tourQuery(
                  { sort: "TARIH", stay: null, withinDays: null, minPrice: null, maxPrice: null },
                  extra
                )
                  ? `${base}?${tourQuery(
                      { sort: "TARIH", stay: null, withinDays: null, minPrice: null, maxPrice: null },
                      extra
                    )}`
                  : base
              }
              className="font-semibold text-brand hover:text-accent"
            >
              Filtreleri temizle
            </Link>
          )}
        </span>
      </form>
    </div>
  );
}
