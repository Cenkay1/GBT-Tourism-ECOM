// Kısmi iptal: çok kişilik rezervasyondan yolcu çıkarma.
//
// Eskiden 6 kişilik kayıttan 3 kişi vazgeçince tek yol kaydı tamamen silip
// yenisini açmaktı — rezervasyon numarası, ödeme geçmişi ve tahsilat defteri
// bu sırada kayboluyordu.
import { describe, it, expect, beforeAll, vi } from "vitest";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { getTestPrisma, createTestBooking } from "./helpers/db";
import {
  cancelPassengers,
  shareOf,
  refundDueOf,
} from "@/lib/booking-cancel";

vi.mock("@/lib/notify", () => ({
  sendSms: vi.fn(async () => true),
  sendEmail: vi.fn(async () => true),
  smsConfigured: () => false,
  emailConfigured: () => false,
}));

let prisma: PrismaClient;
beforeAll(async () => {
  prisma = await getTestPrisma();
});

// 3 kişilik, tamamı ödenmiş bir rezervasyon (6000 ₺ → kişi başı 2000 ₺).
async function ucKisilik(opts?: { paidAmount?: number; status?: string }) {
  const { bookingId, departureId, tourId } = await createTestBooking(prisma, {
    seatCodes: ["1A", "1B", "2A"],
    totalAmount: 6000,
    status: opts?.status ?? "ODENDI",
    paidAmount: opts?.paidAmount,
  });
  const passengers = await prisma.passenger.findMany({
    where: { bookingId },
    orderBy: { seatCode: "asc" },
  });
  return { bookingId, departureId, tourId, passengers };
}

describe("shareOf / refundDueOf", () => {
  it("kişi payı toplamı kişi sayısına böler", () => {
    expect(shareOf(6000, 3)).toBe(2000);
    expect(shareOf(1000, 3)).toBe(333); // yuvarlanır
    expect(shareOf(1000, 0)).toBe(0);
  });

  it("fazla tahsilat yalnız ödenen toplamı aştığında doğar", () => {
    expect(refundDueOf(4000, 6000)).toBe(2000);
    expect(refundDueOf(6000, 6000)).toBe(0);
    expect(refundDueOf(6000, 2000)).toBe(0); // eksik tahsilat, fazlalık değil
  });
});

describe("cancelPassengers", () => {
  it("yolcuyu çıkarır, koltuğunu satışa açar ve tutarı kişi payı kadar düşürür", async () => {
    const { bookingId, departureId, passengers } = await ucKisilik();

    const res = await cancelPassengers({
      bookingId,
      passengerIds: [passengers[0].id],
      reason: "Müşteri vazgeçti",
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.removed).toBe(1);
    expect(res.newTotal).toBe(4000);

    const booking = (await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { passengers: true },
    }))!;
    expect(booking.totalAmount).toBe(4000);
    expect(booking.quantity).toBe(2);
    expect(booking.passengers).toHaveLength(2);

    // Koltuk satışa açıldı.
    const seat = (await prisma.seat.findFirst({
      where: { departureId, code: passengers[0].seatCode! },
    }))!;
    expect(seat.status).toBe("BOS");
    expect(seat.gender).toBeNull();
  });

  it("REZERVASYON SİLİNMEZ: numara, tahsilat defteri ve ödeme geçmişi durur", async () => {
    const { bookingId, passengers } = await ucKisilik();
    const payment = await prisma.payment.create({
      data: { bookingId, status: "BASARILI", amount: 6000, currency: "TRY" },
    });
    await prisma.collection.create({
      data: { bookingId, amount: 6000, method: "ONLINE", note: "Peşin" },
    });

    await cancelPassengers({
      bookingId,
      passengerIds: [passengers[0].id],
      reason: "Vazgeçti",
    });

    // Eski akışta bunların hepsi kaybolurdu.
    expect(await prisma.booking.findUnique({ where: { id: bookingId } })).not.toBeNull();
    expect(await prisma.payment.findUnique({ where: { id: payment.id } })).not.toBeNull();
    expect(await prisma.collection.count({ where: { bookingId } })).toBe(1);
  });

  it("tahsil edilen paraya DOKUNMAZ; fazlalık iade edilecek olarak görünür", async () => {
    const { bookingId, passengers } = await ucKisilik();

    const res = await cancelPassengers({
      bookingId,
      passengerIds: [passengers[0].id],
      reason: "Vazgeçti",
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    // 6000 tahsil edilmişti, toplam 4000'e düştü → 2000 iade edilecek.
    expect(res.refundDue).toBe(2000);

    const booking = (await prisma.booking.findUnique({ where: { id: bookingId } }))!;
    expect(booking.paidAmount).toBe(6000);
  });

  it("birden çok yolcu tek işlemde çıkarılabilir", async () => {
    const { bookingId, passengers } = await ucKisilik();

    const res = await cancelPassengers({
      bookingId,
      passengerIds: [passengers[0].id, passengers[1].id],
      reason: "İki kişi vazgeçti",
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.removed).toBe(2);
    expect(res.newTotal).toBe(2000);

    const booking = (await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { passengers: true },
    }))!;
    expect(booking.passengers).toHaveLength(1);
    expect(booking.quantity).toBe(1);
  });

  it("çıkarılan yolcunun kaydı denetim için saklanır", async () => {
    const { bookingId, passengers } = await ucKisilik();
    const cikan = passengers[0];

    await cancelPassengers({
      bookingId,
      passengerIds: [cikan.id],
      reason: "Sağlık sorunu",
    });

    const kayitlar = await prisma.bookingCancellation.findMany({
      where: { bookingId },
    });
    expect(kayitlar).toHaveLength(1);
    expect(kayitlar[0].firstName).toBe(cikan.firstName);
    expect(kayitlar[0].seatCode).toBe(cikan.seatCode);
    expect(kayitlar[0].amount).toBe(2000);
    expect(kayitlar[0].reason).toBe("Sağlık sorunu");
  });

  it("TÜM yolcuları çıkarmayı reddeder (tam iptalin kendi akışı var)", async () => {
    const { bookingId, passengers } = await ucKisilik();

    const res = await cancelPassengers({
      bookingId,
      passengerIds: passengers.map((p) => p.id),
      reason: "Hepsi vazgeçti",
    });

    expect(res.ok).toBe(false);
    // Rezervasyona dokunulmadı.
    const booking = (await prisma.booking.findUnique({
      where: { id: bookingId },
      include: { passengers: true },
    }))!;
    expect(booking.passengers).toHaveLength(3);
    expect(booking.totalAmount).toBe(6000);
  });

  it("BAŞKA rezervasyonun yolcusunu silemez", async () => {
    const a = await ucKisilik();
    const b = await ucKisilik();

    const res = await cancelPassengers({
      bookingId: a.bookingId,
      passengerIds: [b.passengers[0].id],
      reason: "Deneme",
    });

    expect(res.ok).toBe(false);
    expect(
      await prisma.passenger.count({ where: { bookingId: b.bookingId } })
    ).toBe(3);
  });

  it("iptal nedeni zorunlu", async () => {
    const { bookingId, passengers } = await ucKisilik();
    const res = await cancelPassengers({
      bookingId,
      passengerIds: [passengers[0].id],
      reason: "   ",
    });
    expect(res.ok).toBe(false);
  });

  it("iptal edilmiş rezervasyonda çalışmaz", async () => {
    const { bookingId, passengers } = await ucKisilik({ status: "IPTAL" });
    const res = await cancelPassengers({
      bookingId,
      passengerIds: [passengers[0].id],
      reason: "Vazgeçti",
    });
    expect(res.ok).toBe(false);
  });

  it("boşalan koltuk BAŞKA müşteriye satılabilir", async () => {
    const { bookingId, departureId, tourId, passengers } = await ucKisilik();
    const kod = passengers[0].seatCode!;

    await cancelPassengers({
      bookingId,
      passengerIds: [passengers[0].id],
      reason: "Vazgeçti",
    });

    const { addSeatToCart } = await import("@/lib/cart");
    const res = await addSeatToCart(`yeni-musteri-${Date.now()}`, {
      tourId,
      departureId,
      code: kod,
      gender: "K",
    });
    expect(res.ok).toBe(true);
  });

  it("fatura yolcusu çıkarılırsa sıra kalanlara göre düzeltilir", async () => {
    const { bookingId, passengers } = await ucKisilik();
    // Fatura 2. yolcuya (sıra 1) kesilecek olsun.
    await prisma.booking.update({
      where: { id: bookingId },
      data: { invoicePassengerIndex: 1 },
    });

    // 1. yolcuyu (sıra 0) çıkar → fatura yolcusu artık sıra 0 olmalı.
    await cancelPassengers({
      bookingId,
      passengerIds: [passengers[0].id],
      reason: "Vazgeçti",
    });

    const booking = (await prisma.booking.findUnique({ where: { id: bookingId } }))!;
    expect(booking.invoicePassengerIndex).toBe(0);
  });
});
