import Link from "next/link";
import TourCard from "@/components/TourCard";
import TourFilterBar from "@/components/TourFilterBar";
import { getPublishedTours, Category } from "@/lib/tours";
import { resolveTourFilters, filterTours, tourQuery } from "@/lib/tour-filters";
import { SearchIcon } from "@/components/Icons";

export const dynamic = "force-dynamic";

export default async function ToursPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    kategori?: string;
    sirala?: string;
    konaklama?: string;
    gun?: string;
    enaz?: string;
    encok?: string;
  }>;
}) {
  const params = await searchParams;
  const { q, kategori } = params;

  const all = await getPublishedTours({
    category: kategori as Category | undefined,
    q,
  });

  // Tarih/fiyat/konaklama filtreleri ve sıralama bellekte uygulanıyor —
  // kurallar lib/tour-filters.ts'te (testli). Kategori ve metin aramasını
  // getPublishedTours hâlâ kendisi yapıyor.
  const tourFilters = resolveTourFilters(params);
  const filtered = filterTours(all, tourFilters);
  const extra = { q, kategori };

  const tabs: { label: string; value?: string }[] = [
    { label: "Tümü", value: undefined },
    { label: "Yurt İçi", value: "YURT_ICI" },
    { label: "Yurt Dışı", value: "YURT_DISI" },
  ];

  return (
    <div className="mx-auto max-w-6xl px-4 py-8">
      <h1 className="text-3xl font-extrabold text-brand">Turlar</h1>
      <p className="mt-1 text-slate-500">
        {q ? `"${q}" için ` : ""}
        {filtered.length} tur bulundu
        {filtered.length !== all.length && ` (${all.length} tur içinden)`}
      </p>

      {/* Arama kutusu */}
      <form action="/turlar" className="mt-5 flex max-w-xl gap-2">
        {kategori && <input type="hidden" name="kategori" value={kategori} />}
        {/* Arama yapmak seçili filtreleri sıfırlamasın. */}
        {tourFilters.sort !== "TARIH" && (
          <input type="hidden" name="sirala" value={tourFilters.sort} />
        )}
        {tourFilters.stay && (
          <input type="hidden" name="konaklama" value={tourFilters.stay} />
        )}
        {tourFilters.withinDays && (
          <input type="hidden" name="gun" value={String(tourFilters.withinDays)} />
        )}
        <div className="relative flex-1">
          <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400">
            <SearchIcon width={18} height={18} />
          </span>
          <input
            name="q"
            defaultValue={q ?? ""}
            placeholder="Tur adı veya destinasyon ara"
            className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-11 pr-4 text-sm text-slate-800 outline-none focus:border-brand"
          />
        </div>
        <button className="rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-dark">
          Ara
        </button>
        {q && (
          <Link
            href={`/turlar${
              tourQuery(tourFilters, { kategori })
                ? `?${tourQuery(tourFilters, { kategori })}`
                : ""
            }`}
            className="flex items-center rounded-xl px-3 text-sm font-medium text-slate-500 hover:text-brand"
          >
            Temizle
          </Link>
        )}
      </form>

      <div className="mt-5 flex flex-wrap gap-2">
        {tabs.map((tab) => {
          const active = (kategori ?? undefined) === tab.value;
          // Kategori değiştirmek seçili filtreleri (sıralama, konaklama,
          // fiyat) sıfırlamasın: tourQuery hepsini taşıyor.
          const query = tourQuery(tourFilters, { q, kategori: tab.value });
          const href = `/turlar${query ? `?${query}` : ""}`;
          return (
            <Link
              key={tab.label}
              href={href}
              className={`rounded-full px-4 py-2 text-sm font-semibold transition ${
                active ? "bg-brand text-white" : "bg-white text-brand ring-1 ring-slate-200 hover:bg-slate-50"
              }`}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>

      <TourFilterBar
        filters={tourFilters}
        base="/turlar"
        extra={extra}
        count={filtered.length}
      />

      {filtered.length === 0 ? (
        <p className="mt-12 text-center text-slate-500">
          Aradığınız kriterlere uygun tur bulunamadı. Filtreleri gevşetip
          tekrar deneyin.
        </p>
      ) : (
        <div className="mt-8 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((t) => (
            <TourCard key={t.slug} tour={t} />
          ))}
        </div>
      )}
    </div>
  );
}
