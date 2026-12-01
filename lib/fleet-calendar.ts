// Araç takvimi — hangi araç hangi gün dolu, o gün kim sürüyor.
//
// Izgara yatayda ARAÇLAR, dikeyde TARİHLER. Takvim YALNIZCA elle doldurulur:
// sistemdeki turlar ve seferler buraya işlenmez. (İlk sürümde o gün o araçla
// kalkan seferler otomatik işaretleniyordu; acente takvimi kendi iş defteri
// gibi kullanmak istediği için kaldırıldı — tur bilgisi istenirse hücrenin
// notuna yazılır.) Bu yüzden takvimin tek veri kaynağı BusDayPlan tablosudur.
import { prisma } from "@/lib/db";
import {
  type DayKey,
  type FleetPeriod,
  type FleetStatus,
  dayKeyToDate,
  storedDateToKey,
  periodDayKeys,
  isFleetStatus,
  isValidDayKey,
} from "@/lib/fleet-calendar-shared";
import { busSeatCount, parseSeatMap, type VehicleType } from "@/lib/shared";

export interface FleetBus {
  id: string;
  name: string;
  plate: string;
  seatCount: number;
  active: boolean;
}

export interface FleetCell {
  busId: string;
  day: DayKey;
  status: FleetStatus;
  driver: string;
  note: string;
}

export interface FleetCalendar {
  buses: FleetBus[];
  days: DayKey[];
  // busId → dayKey → hücre. Izgara bunu okuyor; eksik hücre MUSAIT sayılır.
  cells: Record<string, Record<string, FleetCell>>;
}

// Takvimi kur. Pasif araçlar da gösterilir (geçmiş planları görünsün) ama
// listede sonda ve "pasif" etiketiyle.
export async function getFleetCalendar(
  period: FleetPeriod
): Promise<FleetCalendar> {
  const days = periodDayKeys(period);
  const from = dayKeyToDate(days[0]);
  // Son günün SONU: o güne ait kayıtlar da kapsama girsin.
  const toExclusive = new Date(
    dayKeyToDate(days[days.length - 1]).getTime() + 86400000
  );

  const busRows = await prisma.bus.findMany({
    orderBy: [{ active: "desc" }, { plate: "asc" }],
  });

  const buses: FleetBus[] = busRows.map((b) => ({
    id: b.id,
    name: b.name,
    plate: b.plate,
    // Koltuk sayısı tek kaynaktan: serbest plan varsa ondan, yoksa araç
    // tipi + sıra sayısından (lib/shared.ts busSeatCount).
    seatCount: busSeatCount({
      id: b.id,
      name: b.name,
      plate: b.plate,
      vehicleType: (b.vehicleType as VehicleType) ?? "OTOBUS",
      seatLayout: b.seatLayout,
      seatRows: b.seatRows,
      doorAfterRow: b.doorAfterRow ?? undefined,
      backRowFull: b.backRowFull,
      seatMap: parseSeatMap(b.seatMap) ?? undefined,
      notes: b.notes,
      active: b.active,
    }),
    active: b.active,
  }));

  const dayIndex = new Set(days);
  const cells: FleetCalendar["cells"] = {};

  const plans = await prisma.busDayPlan.findMany({
    where: { date: { gte: from, lt: toExclusive } },
  });

  for (const plan of plans) {
    const key = storedDateToKey(plan.date);
    if (!dayIndex.has(key)) continue;
    const perBus = (cells[plan.busId] ??= {});
    perBus[key] = {
      busId: plan.busId,
      day: key,
      // Bilinmeyen durum (eski kayıt, elle düzenleme) MUSAIT'e düşmez: hücre
      // dolu işaretlenmiş, görevli onu görmeli.
      status: isFleetStatus(plan.status) ? plan.status : "DOLU",
      driver: plan.driver,
      note: plan.note,
    };
  }

  return { buses, days, cells };
}

export type PlanResult = { ok: true } | { ok: false; error: string };

const MAX_TEXT = 200;

// Bir araç-gün hücresini doldur ya da temizle.
//
// MUSAIT + boş not + boş şoför = hücreyi temizle (kaydı sil). Böylece tablo
// yalnız GERÇEK planları tutar; "müsait" varsayılan durum, satır açmaya
// değmez. Şoför girilmişse kayıt KORUNUR: müsait bir aracın o günkü sürücüsü
// de bir bilgidir.
export async function setBusDayPlan(input: {
  busId: string;
  day: DayKey;
  status: string;
  driver?: string;
  note: string;
}): Promise<PlanResult> {
  if (!isValidDayKey(input.day)) return { ok: false, error: "Tarih geçersiz." };
  if (!isFleetStatus(input.status))
    return { ok: false, error: "Durum geçersiz." };

  const bus = await prisma.bus.findUnique({
    where: { id: input.busId },
    select: { id: true },
  });
  if (!bus) return { ok: false, error: "Araç bulunamadı." };

  const date = dayKeyToDate(input.day);
  const note = input.note.trim().slice(0, MAX_TEXT);
  const driver = (input.driver ?? "").trim().slice(0, MAX_TEXT);

  if (input.status === "MUSAIT" && !note && !driver) {
    await prisma.busDayPlan.deleteMany({ where: { busId: input.busId, date } });
    return { ok: true };
  }

  await prisma.busDayPlan.upsert({
    where: { busId_date: { busId: input.busId, date } },
    create: { busId: input.busId, date, status: input.status, driver, note },
    update: { status: input.status, driver, note },
  });
  return { ok: true };
}

// İki gün anahtarı arasındaki tüm günler (ikisi dahil). Uzun aralıklarda
// sonsuz döngüye düşmemek için üst sınır var.
function keysBetween(startKey: DayKey, endKey: DayKey): DayKey[] {
  const out: DayKey[] = [];
  let cur = dayKeyToDate(startKey).getTime();
  const end = dayKeyToDate(endKey).getTime();
  if (end < cur) return [startKey];
  for (let i = 0; cur <= end && i < 400; i++) {
    out.push(storedDateToKey(new Date(cur)));
    cur += 86400000;
  }
  return out;
}

// Bir aralığı tek seferde doldur ("12-18 Mayıs özel kiralama, şoför Ahmet").
// Günleri tek tek tıklamak 7 ayrı işlem demek olurdu.
export async function setBusDayRange(input: {
  busId: string;
  from: DayKey;
  to: DayKey;
  status: string;
  driver?: string;
  note: string;
}): Promise<PlanResult & { days?: number }> {
  if (!isValidDayKey(input.from) || !isValidDayKey(input.to))
    return { ok: false, error: "Tarih aralığı geçersiz." };

  // Ters girilen aralık düzeltilir: görevli "18→12" yazdıysa niyeti açıktır.
  const [from, to] =
    dayKeyToDate(input.from) <= dayKeyToDate(input.to)
      ? [input.from, input.to]
      : [input.to, input.from];

  const keys = keysBetween(from, to);
  if (keys.length > 366)
    return { ok: false, error: "Aralık en çok 1 yıl olabilir." };

  for (const day of keys) {
    const res = await setBusDayPlan({ ...input, day });
    if (!res.ok) return res;
  }
  return { ok: true, days: keys.length };
}
