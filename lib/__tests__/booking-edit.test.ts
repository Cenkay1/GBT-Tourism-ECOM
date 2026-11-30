// Rezervasyon bilgilerini sonradan düzeltme.
//
// Kritik beklenti: düzeltme KAYDI SİLMEZ ve koltuk/tahsilat/puan verisine
// dokunmaz — yanlış yazılmış soyadı için rezervasyonun iptal edilip yeniden
// açılması gerekmesin.
import { describe, it, expect, beforeAll } from "vitest";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { getTestPrisma, createTestBooking } from "./helpers/db";
import { updateBookingContact, updatePassengerInfo } from "@/lib/booking-edit";

let prisma: PrismaClient;

beforeAll(async () => {
  prisma = await getTestPrisma();
});

const GECERLI_TC = "10000000146";
const GECERLI_TC2 = "10000000214";

describe("updateBookingContact", () => {
  it("ad soyad, telefon ve e-postayı düzeltir", async () => {
    const { bookingId } = await createTestBooking(prisma);
    const res = await updateBookingContact(bookingId, {
      contactName: "Ayşe Yılmaz",
      contactPhone: "0555 111 22 33",
      contactEmail: "Ayse@Example.COM",
    });
    expect(res.ok).toBe(true);

    const b = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(b!.contactName).toBe("Ayşe Yılmaz");
    expect(b!.contactPhone).toBe("0555 111 22 33");
    // E-posta küçük harfe indirilir: bildirim ve fatura eşlemesi için.
    expect(b!.contactEmail).toBe("ayse@example.com");
  });

  it("geçersiz telefonu reddeder ve kaydı değiştirmez", async () => {
    const { bookingId } = await createTestBooking(prisma);
    const before = await prisma.booking.findUnique({ where: { id: bookingId } });

    const res = await updateBookingContact(bookingId, {
      contactName: "Ali Veli",
      contactPhone: "123",
      contactEmail: "ali@example.com",
    });
    expect(res.ok).toBe(false);

    const after = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(after!.contactName).toBe(before!.contactName);
    expect(after!.contactPhone).toBe(before!.contactPhone);
  });

  it("iptal edilmiş rezervasyonu düzenlemeye kapatır", async () => {
    const { bookingId } = await createTestBooking(prisma, { status: "IPTAL" });
    const res = await updateBookingContact(bookingId, {
      contactName: "Ali Veli",
      contactPhone: "05551112233",
      contactEmail: "ali@example.com",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/İptal edilmiş/);
  });
});

describe("updatePassengerInfo", () => {
  it("soyadı ve TC düzeltmesini kaydeder, rezervasyonu ve koltuğu bozmaz", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const p = (await prisma.passenger.findFirst({ where: { bookingId } }))!;

    const res = await updatePassengerInfo(p.id, {
      firstName: "Mehmet",
      lastName: "Kaya",
      idNumber: GECERLI_TC,
      gender: "E",
    });
    expect(res.ok).toBe(true);

    const after = (await prisma.passenger.findUnique({ where: { id: p.id } }))!;
    expect(after.lastName).toBe("Kaya");
    expect(after.idNumber).toBe(GECERLI_TC);
    // Koltuk ve rezervasyon bağı olduğu gibi kalır.
    expect(after.seatCode).toBe("1A");
    expect(after.bookingId).toBe(bookingId);
    const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(booking!.status).toBe("ODENDI");
    expect(booking!.totalAmount).toBe(2000);
  });

  it("geçersiz TC'yi reddeder ve yolcuyu değiştirmez", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const p = (await prisma.passenger.findFirst({ where: { bookingId } }))!;

    const res = await updatePassengerInfo(p.id, {
      firstName: "Mehmet",
      lastName: "Kaya",
      idNumber: "12345678901", // doğrulama hanesi tutmuyor
      gender: "E",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/TC Kimlik No/);

    const after = (await prisma.passenger.findUnique({ where: { id: p.id } }))!;
    expect(after.lastName).toBe(p.lastName);
  });

  it("cinsiyet değişince koltuk kaydındaki cinsiyeti de günceller", async () => {
    // 1+1 düzende (test yardımcısı MINIBUS kuruyor) 1A'nın komşusu yok.
    const { bookingId, departureId } = await createTestBooking(prisma, {
      seatCodes: ["1A"],
    });
    const p = (await prisma.passenger.findFirst({ where: { bookingId } }))!;

    const res = await updatePassengerInfo(p.id, {
      firstName: "Ayşe",
      lastName: "Demir",
      idNumber: GECERLI_TC2,
      gender: "K",
    });
    expect(res.ok).toBe(true);

    const seat = await prisma.seat.findFirst({
      where: { departureId, code: "1A" },
    });
    expect(seat!.gender).toBe("K");
    const after = await prisma.passenger.findUnique({ where: { id: p.id } });
    expect(after!.gender).toBe("K");
  });

  it("doğum tarihinden yaş bandını yeniden hesaplar", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const p = (await prisma.passenger.findFirst({ where: { bookingId } }))!;

    // 2 yaşında bir yolcu → BEBEK (INFANT).
    const yil = new Date().getFullYear() - 2;
    const res = await updatePassengerInfo(p.id, {
      firstName: "Bebek",
      lastName: "Yolcu",
      idNumber: GECERLI_TC,
      gender: "E",
      birthDate: `${yil}-01-01`,
    });
    expect(res.ok).toBe(true);

    const after = (await prisma.passenger.findUnique({ where: { id: p.id } }))!;
    expect(after.ageBand).toBe("INFANT");
    expect(after.birthDate).not.toBeNull();
  });

  it("geleceğe ait doğum tarihini reddeder", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const p = (await prisma.passenger.findFirst({ where: { bookingId } }))!;
    const gelecek = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);

    const res = await updatePassengerInfo(p.id, {
      firstName: "Ali",
      lastName: "Veli",
      idNumber: GECERLI_TC,
      gender: "E",
      birthDate: gelecek,
    });
    expect(res.ok).toBe(false);
  });

  it("yabancı uyrukluda pasaport kabul eder, ülke ister", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const p = (await prisma.passenger.findFirst({ where: { bookingId } }))!;

    const eksik = await updatePassengerInfo(p.id, {
      firstName: "John",
      lastName: "Smith",
      idNumber: "AB123456",
      gender: "E",
      nationality: "FOREIGN",
      country: "",
    });
    expect(eksik.ok).toBe(false);

    const res = await updatePassengerInfo(p.id, {
      firstName: "John",
      lastName: "Smith",
      idNumber: "AB123456",
      gender: "E",
      nationality: "FOREIGN",
      country: "Almanya",
    });
    expect(res.ok).toBe(true);
    const after = (await prisma.passenger.findUnique({ where: { id: p.id } }))!;
    expect(after.nationality).toBe("FOREIGN");
    expect(after.country).toBe("Almanya");
  });

  it("komşu koltukta farklı cinsiyette yolcu varsa cinsiyeti değiştirmez", async () => {
    // 2+2 düzende yan yana iki koltuk: 1A ve 1B komşu.
    const n = Date.now();
    const tour = await prisma.tour.create({
      data: {
        slug: `komsu-test-${n}`,
        title: "Komşu Testi",
        destination: "Test",
        category: "YURT_ICI",
        bookingType: "KOLTUK",
        departureDate: new Date(Date.now() + 7 * 86400000),
        departureLocation: "Test",
        price: 1000,
        coverImage: "",
        vehicleType: "OTOBUS",
        seatLayout: "2+2",
        seatRows: 2,
      },
    });
    const dep = await prisma.tourDeparture.create({
      data: { tourId: tour.id, departureDate: tour.departureDate, status: "AKTIF" },
    });
    await prisma.seat.createMany({
      data: [
        { tourId: tour.id, departureId: dep.id, code: "1A", status: "SATILDI", gender: "E" },
        { tourId: tour.id, departureId: dep.id, code: "1B", status: "SATILDI", gender: "E" },
      ],
    });
    const booking = await prisma.booking.create({
      data: {
        tourId: tour.id,
        departureId: dep.id,
        status: "ODENDI",
        totalAmount: 2000,
        paidAmount: 2000,
        contactName: "Test",
        contactPhone: "5551112233",
        contactEmail: `komsu${n}@example.com`,
        quantity: 2,
        passengers: {
          create: [
            { firstName: "A", lastName: "Bir", seatCode: "1A", gender: "E" },
            { firstName: "B", lastName: "Iki", seatCode: "1B", gender: "E" },
          ],
        },
      },
      include: { passengers: true },
    });

    const first = booking.passengers.find((p) => p.seatCode === "1A")!;
    const res = await updatePassengerInfo(first.id, {
      firstName: "Ayşe",
      lastName: "Bir",
      idNumber: GECERLI_TC,
      gender: "K",
    });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/1B/);

    // Reddedilen işlem hiçbir alanı değiştirmemeli (ad dahil).
    const after = (await prisma.passenger.findUnique({ where: { id: first.id } }))!;
    expect(after.firstName).toBe("A");
    expect(after.gender).toBe("E");
  });
});
