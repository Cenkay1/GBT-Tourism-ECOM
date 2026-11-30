// Araç takvimi — hangi araç hangi gün dolu.
//
// Izgara yatayda ARAÇLAR, dikeyde TARİHLER. Bir hücrenin doluluğu İKİ
// kaynaktan gelir ve ikisi ayrı tutulur:
//
//   • OTOMATİK (tours): o gün o araçla yola çıkan seferler. Veritabanında
//     zaten var — kopyalanmaz, her görüntülemede türetilir. Çok günlü turda
//     kalkış ile dönüş ARASINDAKİ her gün araç meşguldür.
//   • ELLE (plan): BusDayPlan satırı — "özel kiralama", "bakımda", "tutuldu".
//     Sistemde bir seferi olmayan ama aracı tutan işler. Takvimin
//     doldurulabilir kısmı burası.
//
// Hücre durumu: elle girilmiş plan varsa O gösterilir (acentenin kendi
// bilgisi sistemden türetilenin üstündedir), yoksa seferlerden TUR, hiçbiri
// yoksa MUSAIT. Sefer bilgisi elle plan olsa da hücrede görünmeye devam eder:
// "bu araç o gün hem turda hem bakımda" çelişkisini görevli görmeli.
import { prisma } from "@/lib/db";
import {
  type DayKey,
  type FleetPeriod,
  type FleetStatus,
  dayKeyOf,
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

// Hücredeki bir sefer (otomatik doluluk kaynağı).
export interface FleetTrip {
  tourId: string;
  departureId: string;
  title: string;
  // Çok günlü turda hücre günü kalkış günü mü, dönüş günü mü, arada mı?
  position: "KALKIS" | "ARADA" | "DONUS" | "TEK_GUN";
}

export interface FleetCell {
  busId: string;
  day: DayKey;
  status: FleetStatus;
  note: string;
  // Elle girilmiş plan var mı (ızgarada noktayla işaretlenir).
  manual: boolean;
  trips: FleetTrip[];
}

export interface FleetCalendar {
  buses: FleetBus[];
  days: DayKey[];
  // busId → dayKey → hücre. Izgara bunu okuyor; eksik hücre MUSAIT sayılır.
  cells: Record<string, Record<string, FleetCell>>;
}

// Takvimi kur. Yalnız AKTİF olmayan araçlar da gösterilir (geçmiş planları
// görünsün) ama listede sonda ve "pasif" etiketiyle.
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

  const cells: FleetCalendar["cells"] = {};
  const cellOf = (busId: string, day: DayKey): FleetCell => {
    const perBus = (cells[busId] ??= {});
    return (perBus[day] ??= {
      busId,
      day,
      status: "MUSAIT",
      note: "",
      manual: false,
      trips: [],
    });
  };

  // --- Otomatik: seferler ---
  //
  // Dönemle KESİŞEN seferler aranıyor: kalkışı dönemden önce olup dönüşü
  // dönemin içine düşen çok günlü turlar da yakalanmalı. (returnDate boşsa
  // tur tek günlüktür.)
  const departures = await prisma.tourDeparture.findMany({
    where: {
      departureDate: { lt: toExclusive },
      OR: [
        { returnDate: { gte: from } },
        { returnDate: null, departureDate: { gte: from } },
      ],
    },
    include: { tour: { select: { id: true, title: true, busId: true } } },
  });

  const dayIndex = new Set(days);

  for (const dep of departures) {
    // Seferin aracı: sefere özel otobüs > turun varsayılan otobüsü. Aynı
    // öncelik lib/booking.ts ve lib/seat-board.ts'te de uygulanıyor.
    const busId = dep.busId ?? dep.tour.busId;
    if (!busId) continue; // aracı tanımsız sefer takvimi doldurmaz

    const startKey = dayKeyOf(dep.departureDate);
    const endKey = dep.returnDate ? dayKeyOf(dep.returnDate) : startKey;
    const singleDay = startKey === endKey;

    for (const key of keysBetween(startKey, endKey)) {
      if (!dayIndex.has(key)) continue;
      const cell = cellOf(busId, key);
      cell.trips.push({
        tourId: dep.tour.id,
        departureId: dep.id,
        title: dep.tour.title,
        position: singleDay
          ? "TEK_GUN"
          : key === startKey
            ? "KALKIS"
            : key === endKey
              ? "DONUS"
              : "ARADA",
      });
      if (cell.status === "MUSAIT") cell.status = "TUR";
    }
  }

  // --- Elle girilen planlar (otomatiğin ÜSTÜNE yazar) ---
  const plans = await prisma.busDayPlan.findMany({
    where: { date: { gte: from, lt: toExclusive } },
  });

  for (const plan of plans) {
    const key = storedDateToKey(plan.date);
    if (!dayIndex.has(key)) continue;
    const cell = cellOf(plan.busId, key);
    cell.manual = true;
    cell.note = plan.note;
    if (isFleetStatus(plan.status)) cell.status = plan.status;
  }

  return { buses, days, cells };
}

// İki gün anahtarı arasındaki tüm günler (ikisi dahil). Uzun aralıklarda
// sonsuz döngüye düşmemek için üst sınır var: bir tur 400 günden uzun olamaz.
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

export type PlanResult = { ok: true } | { ok: false; error: string };

// Bir araç-gün hücresini doldur ya da temizle.
//
// MUSAIT + boş not = hücreyi temizle (kaydı sil). Böylece tablo yalnız
// GERÇEK planları tutar; "müsait" varsayılan durum, satır açmaya değmez.
export async function setBusDayPlan(input: {
  busId: string;
  day: DayKey;
  status: string;
  note: string;
}): Promise<PlanResult> {
  if (!isValidDayKey(input.day)) return { ok: false, error: "Tarih geçersiz." };
  if (!isFleetStatus(input.status))
    return { ok: false, error: "Durum geçersiz." };
  // TUR durumu sefer kaydından türetilir; elle yazılamaz — aksi halde takvim
  // "turda" der ama ortada sefer olmaz.
  if (input.status === "TUR")
    return {
      ok: false,
      error:
        "“Turda” durumu sefer kaydından gelir, elle seçilemez. Tur için sefer oluşturun.",
    };

  const bus = await prisma.bus.findUnique({
    where: { id: input.busId },
    select: { id: true },
  });
  if (!bus) return { ok: false, error: "Araç bulunamadı." };

  const date = dayKeyToDate(input.day);
  const note = input.note.trim().slice(0, 200);

  if (input.status === "MUSAIT" && !note) {
    await prisma.busDayPlan.deleteMany({ where: { busId: input.busId, date } });
    return { ok: true };
  }

  await prisma.busDayPlan.upsert({
    where: { busId_date: { busId: input.busId, date } },
    create: { busId: input.busId, date, status: input.status, note },
    update: { status: input.status, note },
  });
  return { ok: true };
}

// Bir aralığı tek seferde doldur ("12-18 Mayıs özel kiralama"). Günleri tek
// tek tıklamak 7 ayrı işlem demek olurdu.
export async function setBusDayRange(input: {
  busId: string;
  from: DayKey;
  to: DayKey;
  status: string;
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
