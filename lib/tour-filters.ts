// Müşteri tarafı tur listesi filtreleri ve sıralaması.
//
// Neden ayrı modül: /turlar sayfası yalnız kategori ve metin aramasıyla
// daraltılabiliyordu. "Tarihi yakın", "ucuzdan pahalıya", "günübirlik",
// "konaklamalı" gibi seçimler listenin kullanılabilirliği için gerekli ve
// kuralların testlenebilir tek bir yerde durması gerekiyor.
//
// Filtreler Tour nesnesi üzerinde çalışıyor (veritabanı sorgusunda değil):
// getPublishedTours zaten turları bellekte kuruyor (sefer çözümlemesi, özellik
// eşleme), ikinci bir sorgu katmanı eklemek aynı işi iki yerde tutmak olurdu.
import type { Tour } from "@/lib/shared";

export type TourSort = "TARIH" | "UCUZ" | "PAHALI" | "SURE";

// Konaklama durumu: günübirlik mi, konaklamalı mı.
export type StayFilter = "GUNUBIRLIK" | "KONAKLAMALI";

export interface TourFilterInput {
  sirala?: string;
  konaklama?: string;
  gun?: string; // kaç gün içinde kalkanlar ("7", "30"…)
  enaz?: string; // en az fiyat
  encok?: string; // en çok fiyat
}

export interface TourFilters {
  sort: TourSort;
  stay: StayFilter | null;
  withinDays: number | null;
  minPrice: number | null;
  maxPrice: number | null;
}

const SORTS: TourSort[] = ["TARIH", "UCUZ", "PAHALI", "SURE"];

export const SORT_LABELS: Record<TourSort, string> = {
  TARIH: "Tarihi yakın",
  UCUZ: "Ucuzdan pahalıya",
  PAHALI: "Pahalıdan ucuza",
  SURE: "Süresi uzun",
};

export const STAY_LABELS: Record<StayFilter, string> = {
  GUNUBIRLIK: "Günübirlik",
  KONAKLAMALI: "Konaklamalı",
};

// "Yakın tarih" hazır seçenekleri — serbest tarih aralığı yerine tek tuş.
export const WITHIN_OPTIONS = [7, 15, 30, 90];

export function resolveTourFilters(params: TourFilterInput): TourFilters {
  const sirala = (params.sirala ?? "").trim().toUpperCase();
  const konaklama = (params.konaklama ?? "").trim().toUpperCase();

  return {
    sort: (SORTS as string[]).includes(sirala) ? (sirala as TourSort) : "TARIH",
    stay:
      konaklama === "GUNUBIRLIK" || konaklama === "KONAKLAMALI"
        ? (konaklama as StayFilter)
        : null,
    withinDays: positive(params.gun),
    minPrice: positive(params.enaz),
    maxPrice: positive(params.encok),
  };
}

function positive(raw: string | undefined): number | null {
  const n = Number((raw ?? "").trim());
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : null;
}

export function hasActiveTourFilters(f: TourFilters): boolean {
  return Boolean(
    f.stay || f.withinDays || f.minPrice || f.maxPrice || f.sort !== "TARIH"
  );
}

// Bir tur konaklamalı mı?
//
// İki kaynak var ve ikisi de sayılır: turda konaklama bayrağı açık olabilir
// ya da süresi birden fazla gün olabilir (otel bilgisi girilmemiş eski
// turlar). "Günübirlik" bunun tersi — tek gün ve konaklama bayrağı kapalı.
export function isOvernight(t: Tour): boolean {
  return Boolean(t.hasAccommodation) || (t.durationDays ?? 1) > 1;
}

export function filterTours(tours: Tour[], f: TourFilters, now = new Date()): Tour[] {
  let out = tours;

  if (f.stay === "KONAKLAMALI") out = out.filter(isOvernight);
  if (f.stay === "GUNUBIRLIK") out = out.filter((t) => !isOvernight(t));

  if (f.withinDays) {
    const limit = now.getTime() + f.withinDays * 86400000;
    out = out.filter((t) => {
      const d = new Date(t.departureDate).getTime();
      // Geçmiş kalkışlar listeye zaten girmiyor; yine de üst sınır aranıyor.
      return Number.isFinite(d) && d <= limit;
    });
  }

  if (f.minPrice) out = out.filter((t) => t.price >= f.minPrice!);
  if (f.maxPrice) out = out.filter((t) => t.price <= f.maxPrice!);

  return sortTours(out, f.sort);
}

export function sortTours(tours: Tour[], sort: TourSort): Tour[] {
  // Kopya üzerinde sırala: gelen dizi başka yerde de kullanılıyor olabilir.
  const out = [...tours];
  switch (sort) {
    case "UCUZ":
      out.sort((a, b) => a.price - b.price || dateOf(a) - dateOf(b));
      break;
    case "PAHALI":
      out.sort((a, b) => b.price - a.price || dateOf(a) - dateOf(b));
      break;
    case "SURE":
      out.sort(
        (a, b) =>
          (b.durationDays ?? 1) - (a.durationDays ?? 1) || dateOf(a) - dateOf(b)
      );
      break;
    default:
      // Tarihi yakın olan önce. Eşitlikte ucuz olan önce gelsin.
      out.sort((a, b) => dateOf(a) - dateOf(b) || a.price - b.price);
  }
  return out;
}

function dateOf(t: Tour): number {
  const d = new Date(t.departureDate).getTime();
  // Bozuk tarih listeyi bozmasın: sona atılır.
  return Number.isFinite(d) ? d : Number.MAX_SAFE_INTEGER;
}

// Filtreleri URL sorgusuna çevir (bağlantı paylaşılabilir olsun).
export function tourQuery(
  f: TourFilters,
  extra?: { q?: string; kategori?: string },
  overrides?: Record<string, string | undefined>
): string {
  const p = new URLSearchParams();
  if (extra?.kategori) p.set("kategori", extra.kategori);
  if (extra?.q) p.set("q", extra.q);
  if (f.sort !== "TARIH") p.set("sirala", f.sort);
  if (f.stay) p.set("konaklama", f.stay);
  if (f.withinDays) p.set("gun", String(f.withinDays));
  if (f.minPrice) p.set("enaz", String(f.minPrice));
  if (f.maxPrice) p.set("encok", String(f.maxPrice));
  for (const [k, v] of Object.entries(overrides ?? {})) {
    if (v) p.set(k, v);
    else p.delete(k);
  }
  return p.toString();
}
