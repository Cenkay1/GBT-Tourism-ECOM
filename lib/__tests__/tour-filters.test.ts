// Müşteri tarafı tur listesi filtreleri.
//
// Saf fonksiyonlar: veritabanı gerekmiyor, bu yüzden testler doğrudan Tour
// nesneleri kuruyor. Kritik olan "ucuzdan pahalıya" gibi bir seçimin
// GERÇEKTEN sıralamayı değiştirmesi ve eşitlikte kararlı davranması.
import { describe, it, expect } from "vitest";
import type { Tour } from "@/lib/shared";
import {
  resolveTourFilters,
  filterTours,
  sortTours,
  isOvernight,
  hasActiveTourFilters,
  tourQuery,
  SORT_LABELS,
  STAY_LABELS,
} from "@/lib/tour-filters";

// Testler için en küçük geçerli Tour nesnesi.
function tur(over: Partial<Tour> & { slug: string }): Tour {
  return {
    // id/title varsayılanı slug'dan türetilir; over bunları ezebilir.
    id: over.slug,
    title: over.slug,
    destination: "Test",
    category: "YURT_ICI",
    bookingType: "KOLTUK",
    departureDate: new Date("2031-06-01T09:00:00.000Z").toISOString(),
    departureLocation: "Test",
    durationDays: 1,
    price: 1000,
    currency: "TRY",
    coverImage: "",
    images: [],
    description: "",
    highlights: [],
    status: "YAYINDA",
    features: [],
    excludedFeatures: [],
    ...over,
  } as Tour;
}

const NOW = new Date("2031-05-01T00:00:00.000Z");

describe("resolveTourFilters", () => {
  it("boş girdide tarihe göre sıralar", () => {
    expect(resolveTourFilters({})).toEqual({
      sort: "TARIH",
      stay: null,
      withinDays: null,
      minPrice: null,
      maxPrice: null,
    });
  });

  it("bilinmeyen değerleri yok sayar", () => {
    const f = resolveTourFilters({
      sirala: "RASTGELE",
      konaklama: "BELKI",
      gun: "-5",
      enaz: "abc",
    });
    expect(f.sort).toBe("TARIH");
    expect(f.stay).toBeNull();
    expect(f.withinDays).toBeNull();
    expect(f.minPrice).toBeNull();
  });

  it("küçük harfli değerleri kabul eder", () => {
    const f = resolveTourFilters({ sirala: "ucuz", konaklama: "konaklamali" });
    expect(f.sort).toBe("UCUZ");
    expect(f.stay).toBe("KONAKLAMALI");
  });

  it("aktif filtreyi bildirir", () => {
    expect(hasActiveTourFilters(resolveTourFilters({}))).toBe(false);
    expect(hasActiveTourFilters(resolveTourFilters({ sirala: "UCUZ" }))).toBe(true);
    expect(hasActiveTourFilters(resolveTourFilters({ gun: "7" }))).toBe(true);
  });

  it("her sıralama ve konaklama değerinin etiketi var", () => {
    expect(Object.keys(SORT_LABELS)).toHaveLength(4);
    expect(STAY_LABELS.GUNUBIRLIK).toBeTruthy();
    expect(STAY_LABELS.KONAKLAMALI).toBeTruthy();
  });
});

describe("isOvernight", () => {
  it("konaklama bayrağı açıksa konaklamalıdır", () => {
    expect(isOvernight(tur({ slug: "a", hasAccommodation: true }))).toBe(true);
  });

  it("süresi 1 günden fazlaysa konaklamalı sayılır (eski turlar)", () => {
    expect(isOvernight(tur({ slug: "b", durationDays: 3 }))).toBe(true);
  });

  it("tek gün + bayrak kapalı = günübirlik", () => {
    expect(isOvernight(tur({ slug: "c", durationDays: 1 }))).toBe(false);
  });
});

describe("sortTours", () => {
  const ucuzUzak = tur({
    slug: "ucuz-uzak",
    price: 500,
    departureDate: "2031-09-01T09:00:00.000Z",
  });
  const pahaliYakin = tur({
    slug: "pahali-yakin",
    price: 5000,
    departureDate: "2031-05-10T09:00:00.000Z",
  });
  const ortaUzun = tur({
    slug: "orta-uzun",
    price: 2000,
    durationDays: 7,
    departureDate: "2031-07-01T09:00:00.000Z",
  });
  const hepsi = [ucuzUzak, pahaliYakin, ortaUzun];

  it("varsayılan: tarihi yakın olan önce", () => {
    expect(sortTours(hepsi, "TARIH").map((t) => t.slug)).toEqual([
      "pahali-yakin",
      "orta-uzun",
      "ucuz-uzak",
    ]);
  });

  it("ucuzdan pahalıya", () => {
    expect(sortTours(hepsi, "UCUZ").map((t) => t.slug)).toEqual([
      "ucuz-uzak",
      "orta-uzun",
      "pahali-yakin",
    ]);
  });

  it("pahalıdan ucuza", () => {
    expect(sortTours(hepsi, "PAHALI").map((t) => t.slug)).toEqual([
      "pahali-yakin",
      "orta-uzun",
      "ucuz-uzak",
    ]);
  });

  it("süresi uzun olan önce", () => {
    expect(sortTours(hepsi, "SURE")[0].slug).toBe("orta-uzun");
  });

  it("aynı fiyatta tarihi yakın olan önce gelir", () => {
    const a = tur({ slug: "a", price: 1000, departureDate: "2031-08-01T09:00:00.000Z" });
    const b = tur({ slug: "b", price: 1000, departureDate: "2031-06-01T09:00:00.000Z" });
    expect(sortTours([a, b], "UCUZ").map((t) => t.slug)).toEqual(["b", "a"]);
  });

  it("gelen diziyi DEĞİŞTİRMEZ", () => {
    const liste = [ucuzUzak, pahaliYakin];
    const once = liste.map((t) => t.slug);
    sortTours(liste, "PAHALI");
    expect(liste.map((t) => t.slug)).toEqual(once);
  });

  it("bozuk tarihli tur listeyi bozmaz, sona gider", () => {
    const bozuk = tur({ slug: "bozuk", departureDate: "tarih-degil" });
    const saglam = tur({ slug: "saglam" });
    const sirali = sortTours([bozuk, saglam], "TARIH");
    expect(sirali[sirali.length - 1].slug).toBe("bozuk");
  });
});

describe("filterTours", () => {
  const gunubirlik = tur({ slug: "gunubirlik", durationDays: 1, price: 800 });
  const konaklamali = tur({
    slug: "konaklamali",
    durationDays: 4,
    hasAccommodation: true,
    price: 9000,
  });
  const yakin = tur({
    slug: "yakin",
    departureDate: "2031-05-05T09:00:00.000Z",
    price: 1500,
  });
  const uzak = tur({
    slug: "uzak",
    departureDate: "2031-12-01T09:00:00.000Z",
    price: 1500,
  });
  const hepsi = [gunubirlik, konaklamali, yakin, uzak];

  it("günübirlik filtresi konaklamalıları düşer", () => {
    const out = filterTours(hepsi, resolveTourFilters({ konaklama: "GUNUBIRLIK" }), NOW);
    expect(out.map((t) => t.slug)).not.toContain("konaklamali");
    expect(out.map((t) => t.slug)).toContain("gunubirlik");
  });

  it("konaklamalı filtresi günübirlikleri düşer", () => {
    const out = filterTours(hepsi, resolveTourFilters({ konaklama: "KONAKLAMALI" }), NOW);
    expect(out.map((t) => t.slug)).toEqual(["konaklamali"]);
  });

  it("gün aralığı uzak kalkışları düşer", () => {
    const out = filterTours(hepsi, resolveTourFilters({ gun: "7" }), NOW);
    expect(out.map((t) => t.slug)).toContain("yakin");
    expect(out.map((t) => t.slug)).not.toContain("uzak");
  });

  it("fiyat aralığı uygular", () => {
    const out = filterTours(hepsi, resolveTourFilters({ enaz: "1000", encok: "2000" }), NOW);
    const slugs = out.map((t) => t.slug);
    expect(slugs).toContain("yakin");
    expect(slugs).not.toContain("gunubirlik"); // 800 < 1000
    expect(slugs).not.toContain("konaklamali"); // 9000 > 2000
  });

  it("filtre + sıralama birlikte çalışır", () => {
    const out = filterTours(
      hepsi,
      resolveTourFilters({ konaklama: "GUNUBIRLIK", sirala: "PAHALI" }),
      NOW
    );
    expect(out.map((t) => t.slug)).toEqual(["yakin", "uzak", "gunubirlik"]);
  });

  it("eşleşme yoksa boş döner", () => {
    const out = filterTours(hepsi, resolveTourFilters({ encok: "10" }), NOW);
    expect(out).toHaveLength(0);
  });
});

describe("tourQuery", () => {
  it("varsayılanı yazmaz, diğerlerini yazar", () => {
    const f = resolveTourFilters({ sirala: "UCUZ", gun: "7" });
    const q = tourQuery(f, { kategori: "YURT_ICI", q: "kapadokya" });
    expect(q).toContain("sirala=UCUZ");
    expect(q).toContain("gun=7");
    expect(q).toContain("kategori=YURT_ICI");
    expect(q).toContain("q=kapadokya");
    expect(q).not.toContain("konaklama");
  });

  it("override ile tek alanı değiştirir", () => {
    const f = resolveTourFilters({ sirala: "UCUZ" });
    expect(tourQuery(f, {}, { sirala: "PAHALI" })).toContain("sirala=PAHALI");
    // Boş override alanı siler.
    expect(tourQuery(f, {}, { sirala: undefined })).not.toContain("sirala");
  });
});
