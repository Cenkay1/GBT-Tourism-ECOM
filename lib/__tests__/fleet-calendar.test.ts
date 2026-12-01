// Araç takvimi — elle girilen plan hücreleri ve dönem hesapları.
//
// Kritik beklentiler:
//   • Takvim YALNIZ elle doldurulur: sistemdeki turlar/seferler hücreleri
//     DOLDURMAZ (acente takvimi kendi iş defteri gibi kullanıyor).
//   • Şoför kendi alanında tutulur ve "müsait" bir günde bile korunur.
//   • MUSAIT + boş şoför + boş not = hücre silinir.
import { describe, it, expect, beforeAll } from "vitest";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { getTestPrisma } from "./helpers/db";
import { getFleetCalendar, setBusDayPlan, setBusDayRange } from "@/lib/fleet-calendar";
import {
  dayKeyOf,
  dayKeyToDate,
  storedDateToKey,
  periodDayKeys,
  resolvePeriod,
  shiftPeriod,
  daysInMonth,
  isValidDayKey,
  periodLabel,
  isWeekend,
  MANUAL_STATUSES,
} from "@/lib/fleet-calendar-shared";

let prisma: PrismaClient;

beforeAll(async () => {
  prisma = await getTestPrisma();
});

let n = 0;
async function arac() {
  n++;
  return prisma.bus.create({
    data: {
      name: `Takvim Aracı ${n}`,
      plate: `34 TK ${1000 + n}`,
      vehicleType: "OTOBUS",
      seatLayout: "2+2",
      seatRows: 11,
    },
  });
}

// Takvim testleri sabit bir ay kullanıyor: "bu ay" değişince test kırılmasın.
const AY = { view: "AY" as const, year: 2031, month: 5 }; // Mayıs 2031

async function tur(opts: {
  busId: string;
  departure: string; // "YYYY-MM-DD"
  ret?: string;
  title?: string;
}) {
  n++;
  const t = await prisma.tour.create({
    data: {
      slug: `takvim-tur-${n}-${Date.now()}`,
      title: opts.title ?? `Takvim Turu ${n}`,
      destination: "Test",
      category: "YURT_ICI",
      bookingType: "KOLTUK",
      // Kalkış saati 09:00 (TRT): gün sınırına yakın saatlerin anahtarı
      // kaydırmadığı ayrıca test ediliyor.
      departureDate: new Date(`${opts.departure}T06:00:00.000Z`),
      returnDate: opts.ret ? new Date(`${opts.ret}T15:00:00.000Z`) : null,
      departureLocation: "Test",
      price: 1000,
      coverImage: "",
      busId: opts.busId,
    },
  });
  await prisma.tourDeparture.create({
    data: {
      tourId: t.id,
      departureDate: t.departureDate,
      returnDate: t.returnDate,
      busId: opts.busId,
      status: "AKTIF",
    },
  });
  return t;
}

describe("gün anahtarı", () => {
  it("Türkiye takvimine göre günü verir (UTC gece yarısı kaydırmaz)", () => {
    // 11 Mayıs 23:30 UTC = 12 Mayıs 02:30 TRT → gün 12 Mayıs olmalı.
    expect(dayKeyOf(new Date("2031-05-11T23:30:00.000Z"))).toBe("2031-05-12");
    // 12 Mayıs 00:30 UTC = 12 Mayıs 03:30 TRT → gün yine 12 Mayıs.
    expect(dayKeyOf(new Date("2031-05-12T00:30:00.000Z"))).toBe("2031-05-12");
  });

  it("anahtar ↔ tarih dönüşümü kayıpsızdır", () => {
    const key = "2031-05-12";
    expect(storedDateToKey(dayKeyToDate(key))).toBe(key);
  });

  it("geçersiz tarihleri reddeder", () => {
    expect(isValidDayKey("2031-05-12")).toBe(true);
    expect(isValidDayKey("2031-02-30")).toBe(false);
    expect(isValidDayKey("31-05-12")).toBe(false);
    expect(isValidDayKey("")).toBe(false);
  });

  it("hafta sonunu bilir", () => {
    expect(isWeekend("2031-05-10")).toBe(true); // Cumartesi
    expect(isWeekend("2031-05-11")).toBe(true); // Pazar
    expect(isWeekend("2031-05-12")).toBe(false); // Pazartesi
  });
});

describe("dönem", () => {
  it("ay görünümünde o ayın günlerini üretir", () => {
    const keys = periodDayKeys(AY);
    expect(keys).toHaveLength(31);
    expect(keys[0]).toBe("2031-05-01");
    expect(keys[30]).toBe("2031-05-31");
  });

  it("yıl görünümünde tüm yılı üretir", () => {
    const keys = periodDayKeys({ ...AY, view: "YIL" });
    expect(keys).toHaveLength(365);
  });

  it("artık yılı doğru sayar", () => {
    expect(daysInMonth(2032, 2)).toBe(29);
    expect(daysInMonth(2031, 2)).toBe(28);
  });

  it("ay atlamada yıl sınırını geçer", () => {
    expect(shiftPeriod({ view: "AY", year: 2031, month: 12 }, 1)).toEqual({
      view: "AY",
      year: 2032,
      month: 1,
    });
    expect(shiftPeriod({ view: "AY", year: 2031, month: 1 }, -1)).toEqual({
      view: "AY",
      year: 2030,
      month: 12,
    });
  });

  it("yıl görünümünde yıl atlar", () => {
    expect(shiftPeriod({ view: "YIL", year: 2031, month: 5 }, 1).year).toBe(2032);
  });

  it("bozuk URL parametresinde bugüne düşer", () => {
    const now = new Date("2031-05-12T09:00:00.000Z");
    expect(resolvePeriod({ yil: "abc", ay: "99" }, now)).toEqual({
      view: "AY",
      year: 2031,
      month: 12, // 99 → üst sınıra kırpılır
    });
    expect(resolvePeriod({}, now)).toEqual({ view: "AY", year: 2031, month: 5 });
  });

  it("etiketi okunur yazar", () => {
    expect(periodLabel(AY)).toBe("Mayıs 2031");
    expect(periodLabel({ ...AY, view: "YIL" })).toBe("2031");
  });
});

describe("getFleetCalendar", () => {
  it("araçları listeler, sistemdeki turlar hücreleri DOLDURMAZ", async () => {
    const bus = await arac();
    // O gün o araçla kalkan bir sefer var ama takvim bunu işlemez.
    await tur({ busId: bus.id, departure: "2031-05-12" });
    await tur({ busId: bus.id, departure: "2031-05-05", ret: "2031-05-08" });

    const cal = await getFleetCalendar(AY);
    expect(cal.buses.map((b) => b.id)).toContain(bus.id);
    expect(cal.cells[bus.id]).toBeUndefined();
  });

  it("araç koltuk sayısını ve pasif durumunu bildirir", async () => {
    const bus = await arac(); // OTOBUS, 2+2, 11 sıra → 44 koltuk
    const cal = await getFleetCalendar(AY);
    const row = cal.buses.find((b) => b.id === bus.id)!;
    expect(row.seatCount).toBe(44);
    expect(row.active).toBe(true);
    expect(row.plate).toBe(bus.plate);
  });

  it("dönem dışındaki plan hücrelerini getirmez", async () => {
    const bus = await arac();
    await setBusDayPlan({
      busId: bus.id,
      day: "2031-06-10",
      status: "BAKIM",
      note: "",
    });
    const cal = await getFleetCalendar(AY); // Mayıs
    expect(cal.cells[bus.id]?.["2031-06-10"]).toBeUndefined();
  });
});

describe("setBusDayPlan", () => {
  it("durum, şoför ve notu yazar; takvimde görünür", async () => {
    const bus = await arac();
    const res = await setBusDayPlan({
      busId: bus.id,
      day: "2031-05-15",
      status: "KIRALAMA",
      driver: "Ahmet Yılmaz",
      note: "Düğün konvoyu",
    });
    expect(res.ok).toBe(true);

    const cal = await getFleetCalendar(AY);
    const cell = cal.cells[bus.id]?.["2031-05-15"];
    expect(cell?.status).toBe("KIRALAMA");
    expect(cell?.driver).toBe("Ahmet Yılmaz");
    expect(cell?.note).toBe("Düğün konvoyu");
  });

  it("şoför yazılmışsa MUSAIT hücre KORUNUR (şoför de bir bilgidir)", async () => {
    const bus = await arac();
    await setBusDayPlan({
      busId: bus.id,
      day: "2031-05-21",
      status: "MUSAIT",
      driver: "Mehmet Demir",
      note: "",
    });
    const cal = await getFleetCalendar(AY);
    const cell = cal.cells[bus.id]?.["2031-05-21"];
    expect(cell?.status).toBe("MUSAIT");
    expect(cell?.driver).toBe("Mehmet Demir");
  });

  it("şoför ve not kırpılır, uzun değer kesilir", async () => {
    const bus = await arac();
    await setBusDayPlan({
      busId: bus.id,
      day: "2031-05-23",
      status: "DOLU",
      driver: "  Ali  ",
      note: "x".repeat(300),
    });
    const cal = await getFleetCalendar(AY);
    const cell = cal.cells[bus.id]?.["2031-05-23"];
    expect(cell?.driver).toBe("Ali");
    expect(cell?.note).toHaveLength(200);
  });

  it("aynı hücreyi yeniden yazar (mükerrer kayıt açmaz)", async () => {
    const bus = await arac();
    await setBusDayPlan({ busId: bus.id, day: "2031-05-16", status: "BAKIM", note: "" });
    await setBusDayPlan({
      busId: bus.id,
      day: "2031-05-16",
      status: "TUTULDU",
      note: "Opsiyon",
    });

    const kayitlar = await prisma.busDayPlan.findMany({ where: { busId: bus.id } });
    expect(kayitlar).toHaveLength(1);
    expect(kayitlar[0].status).toBe("TUTULDU");
  });

  it("MUSAIT + boş şoför + boş not hücreyi TEMİZLER", async () => {
    const bus = await arac();
    await setBusDayPlan({ busId: bus.id, day: "2031-05-17", status: "BAKIM", note: "x" });
    expect(await prisma.busDayPlan.count({ where: { busId: bus.id } })).toBe(1);

    await setBusDayPlan({
      busId: bus.id,
      day: "2031-05-17",
      status: "MUSAIT",
      driver: "",
      note: "",
    });
    expect(await prisma.busDayPlan.count({ where: { busId: bus.id } })).toBe(0);
  });

  it("MUSAIT ama notlu hücre kaydı KORUR (not bir bilgidir)", async () => {
    const bus = await arac();
    await setBusDayPlan({
      busId: bus.id,
      day: "2031-05-18",
      status: "MUSAIT",
      note: "Şoför izinli, araç boş",
    });
    const cal = await getFleetCalendar(AY);
    expect(cal.cells[bus.id]?.["2031-05-18"]?.note).toMatch(/Şoför izinli/);
  });

  it("geçersiz tarih ve durumu reddeder", async () => {
    const bus = await arac();
    expect((await setBusDayPlan({ busId: bus.id, day: "2031-02-30", status: "BAKIM", note: "" })).ok).toBe(false);
    expect((await setBusDayPlan({ busId: bus.id, day: "2031-05-19", status: "UCTU", note: "" })).ok).toBe(false);
  });

  it("olmayan aracı reddeder", async () => {
    const res = await setBusDayPlan({
      busId: "yok-boyle-bir-arac",
      day: "2031-05-19",
      status: "BAKIM",
      note: "",
    });
    expect(res.ok).toBe(false);
  });

  it("durum listesinde sefer kaynaklı bir değer yoktur", () => {
    // Takvim turlardan beslenmediği için "TUR" diye bir durum da yok.
    expect(MANUAL_STATUSES).not.toContain("TUR");
    expect(MANUAL_STATUSES).toContain("KIRALAMA");
    expect(MANUAL_STATUSES).toContain("MUSAIT");
  });
});

describe("setBusDayRange", () => {
  it("aralığın tüm günlerini doldurur (şoför dahil)", async () => {
    const bus = await arac();
    const res = await setBusDayRange({
      busId: bus.id,
      from: "2031-05-10",
      to: "2031-05-14",
      status: "KIRALAMA",
      driver: "Hasan Kaya",
      note: "Okul gezisi",
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.days).toBe(5);

    const cal = await getFleetCalendar(AY);
    for (const gun of ["2031-05-10", "2031-05-11", "2031-05-12", "2031-05-13", "2031-05-14"]) {
      expect(cal.cells[bus.id]?.[gun]?.status).toBe("KIRALAMA");
      expect(cal.cells[bus.id]?.[gun]?.driver).toBe("Hasan Kaya");
    }
    expect(cal.cells[bus.id]?.["2031-05-15"]).toBeUndefined();
  });

  it("ters girilen aralığı düzeltir", async () => {
    const bus = await arac();
    const res = await setBusDayRange({
      busId: bus.id,
      from: "2031-05-14",
      to: "2031-05-12",
      status: "BAKIM",
      note: "",
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.days).toBe(3);
  });

  it("aralığı MUSAIT ile temizler", async () => {
    const bus = await arac();
    await setBusDayRange({
      busId: bus.id,
      from: "2031-05-20",
      to: "2031-05-22",
      status: "TUTULDU",
      note: "",
    });
    expect(await prisma.busDayPlan.count({ where: { busId: bus.id } })).toBe(3);

    await setBusDayRange({
      busId: bus.id,
      from: "2031-05-20",
      to: "2031-05-22",
      status: "MUSAIT",
      note: "",
    });
    expect(await prisma.busDayPlan.count({ where: { busId: bus.id } })).toBe(0);
  });

  it("1 yıldan uzun aralığı reddeder", async () => {
    const bus = await arac();
    const res = await setBusDayRange({
      busId: bus.id,
      from: "2031-01-01",
      to: "2033-01-01",
      status: "BAKIM",
      note: "",
    });
    expect(res.ok).toBe(false);
  });
});
