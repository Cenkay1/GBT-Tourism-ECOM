// Araç takvimi — saf tipler, etiketler ve tarih yardımcıları.
//
// Neden ayrı dosya: lib/fleet-calendar.ts Prisma'ya bağlı (sunucu), takvim
// ızgarası ise istemci bileşeni. Durum etiketleri ve renkleri TEK kaynaktan
// gelmeli; aksi halde sunucunun yazdığı durum ile ekranda görünen renk
// birbirinden kayar. (lib/coupons-codes.ts ile aynı gerekçe.)

// Takvim hücresinin durumu.
//
// MUSAIT dışındakiler aracı MEŞGUL sayar. TUR durumu sistemdeki bir seferden
// OTOMATİK türetilir (elle seçilmez); diğerleri acentenin elle girdiği
// planlardır — sistemde bir seferi olmayan ama aracı tutan işler.
export type FleetStatus =
  | "MUSAIT"
  | "TUR"
  | "KIRALAMA"
  | "BAKIM"
  | "TUTULDU"
  | "DOLU";

export const FLEET_STATUSES: Record<
  FleetStatus,
  { label: string; short: string; cell: string; dot: string; manual: boolean }
> = {
  MUSAIT: {
    label: "Müsait",
    short: "",
    cell: "bg-white hover:bg-slate-50",
    dot: "bg-slate-200",
    manual: true,
  },
  TUR: {
    label: "Turda (sefer kayıtlı)",
    short: "Tur",
    cell: "bg-emerald-100 text-emerald-900 hover:bg-emerald-200",
    dot: "bg-emerald-500",
    // Sefer kaydından türetilir: elle seçilmez.
    manual: false,
  },
  KIRALAMA: {
    label: "Özel kiralama",
    short: "Kiralama",
    cell: "bg-sky-100 text-sky-900 hover:bg-sky-200",
    dot: "bg-sky-500",
    manual: true,
  },
  TUTULDU: {
    label: "Tutuldu / opsiyon",
    short: "Tutuldu",
    cell: "bg-amber-100 text-amber-900 hover:bg-amber-200",
    dot: "bg-amber-500",
    manual: true,
  },
  BAKIM: {
    label: "Bakımda",
    short: "Bakım",
    cell: "bg-slate-300 text-slate-700 hover:bg-slate-400",
    dot: "bg-slate-500",
    manual: true,
  },
  DOLU: {
    label: "Dolu / satışa kapalı",
    short: "Dolu",
    cell: "bg-red-100 text-red-900 hover:bg-red-200",
    dot: "bg-red-500",
    manual: true,
  },
};

// Elle seçilebilen durumlar (hücreye tıklanınca açılan liste).
export const MANUAL_STATUSES = (
  Object.keys(FLEET_STATUSES) as FleetStatus[]
).filter((s) => FLEET_STATUSES[s].manual);

export function fleetStatusLabel(status: string): string {
  return FLEET_STATUSES[status as FleetStatus]?.label ?? status;
}

export function isFleetStatus(value: string): value is FleetStatus {
  return value in FLEET_STATUSES;
}

// --- Tarih anahtarı -------------------------------------------------------
//
// Takvim hücresi bir GÜNÜ temsil eder, bir ANI değil. Bu yüzden anahtar
// "YYYY-MM-DD" metni; veritabanında o günün UTC gece yarısı olarak saklanır
// (Date.UTC(y, m, d)). Yerel saat diliminden bağımsız tek bir temsil:
// sunucu UTC'de çalışsa da, görevli Türkiye'de otursa da aynı hücre aynı
// satıra düşer. (Saat içeren alanlar — TourDeparture.departureDate — ayrı
// konu; onlar gerçek bir anı gösteriyor.)
export const TZ_OFFSET_MS = 3 * 60 * 60 * 1000; // Europe/Istanbul (UTC+3)

export type DayKey = string; // "YYYY-MM-DD"

export function dayKeyOf(date: Date): DayKey {
  // Türkiye takvimine göre gün: UTC 00:00-03:00 arası hâlâ önceki gündür.
  const t = new Date(date.getTime() + TZ_OFFSET_MS);
  return [
    t.getUTCFullYear(),
    String(t.getUTCMonth() + 1).padStart(2, "0"),
    String(t.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

// Anahtarın veritabanı karşılığı: o günün UTC gece yarısı.
export function dayKeyToDate(key: DayKey): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

// Saklanan tarihten anahtara dön. (Kayıtlar UTC gece yarısı yazıldığı için
// saat dilimi kaydırması uygulanmaz — dayKeyOf burada YANLIŞ sonuç verirdi.)
export function storedDateToKey(date: Date): DayKey {
  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, "0"),
    String(date.getUTCDate()).padStart(2, "0"),
  ].join("-");
}

export function isValidDayKey(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

// --- Dönem (ay / yıl) ------------------------------------------------------
export type FleetView = "AY" | "YIL";

export interface FleetPeriod {
  view: FleetView;
  year: number;
  month: number; // 1-12 (YIL görünümünde yok sayılır)
}

const MIN_YEAR = 2020;
const MAX_YEAR = 2100;

// URL parametrelerinden dönem. Geçersiz değerler bugüne düşer — bozuk bir
// bağlantı boş takvim göstermemeli.
export function resolvePeriod(
  params: { yil?: string; ay?: string; gorunum?: string },
  now: Date
): FleetPeriod {
  const todayKey = dayKeyOf(now);
  const [ty, tm] = todayKey.split("-").map(Number);

  const view: FleetView = params.gorunum === "yil" ? "YIL" : "AY";
  const year = clamp(Number(params.yil) || ty, MIN_YEAR, MAX_YEAR);
  const month = clamp(Number(params.ay) || tm, 1, 12);
  return { view, year, month };
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return min;
  return Math.min(max, Math.max(min, Math.trunc(v)));
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

// Dönemin kapsadığı günler (sıralı anahtarlar). AY: o ayın günleri.
// YIL: yılın tüm günleri — ızgara 365 satır olur, görevli yılı tek sayfada
// görmek istediğinde kullanılır.
export function periodDayKeys(period: FleetPeriod): DayKey[] {
  const keys: DayKey[] = [];
  const months = period.view === "YIL" ? range(1, 12) : [period.month];
  for (const m of months) {
    const n = daysInMonth(period.year, m);
    for (let d = 1; d <= n; d++) {
      keys.push(
        `${period.year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
      );
    }
  }
  return keys;
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

export const MONTH_NAMES = [
  "Ocak",
  "Şubat",
  "Mart",
  "Nisan",
  "Mayıs",
  "Haziran",
  "Temmuz",
  "Ağustos",
  "Eylül",
  "Ekim",
  "Kasım",
  "Aralık",
];

const WEEKDAYS = ["Pzr", "Pzt", "Sal", "Çar", "Per", "Cum", "Cmt"];

// "12 Mayıs Cum" gibi satır başlığı.
export function dayLabel(key: DayKey): string {
  const d = dayKeyToDate(key);
  return `${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]} ${WEEKDAYS[d.getUTCDay()]}`;
}

export function isWeekend(key: DayKey): boolean {
  const g = dayKeyToDate(key).getUTCDay();
  return g === 0 || g === 6;
}

export function periodLabel(period: FleetPeriod): string {
  return period.view === "YIL"
    ? `${period.year}`
    : `${MONTH_NAMES[period.month - 1]} ${period.year}`;
}

// Önceki / sonraki dönem (ay görünümünde ay, yıl görünümünde yıl atlar).
export function shiftPeriod(period: FleetPeriod, delta: number): FleetPeriod {
  if (period.view === "YIL") {
    return { ...period, year: clamp(period.year + delta, MIN_YEAR, MAX_YEAR) };
  }
  const total = period.year * 12 + (period.month - 1) + delta;
  return {
    ...period,
    year: clamp(Math.floor(total / 12), MIN_YEAR, MAX_YEAR),
    month: (total % 12) + 1,
  };
}

export function periodQuery(period: FleetPeriod): string {
  const p = new URLSearchParams({
    yil: String(period.year),
    ay: String(period.month),
  });
  if (period.view === "YIL") p.set("gorunum", "yil");
  return p.toString();
}
