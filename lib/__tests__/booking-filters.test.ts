// Rezervasyon listesi filtreleri.
//
// Liste birkaç yüz kayıttan sonra içinden kişi bulunamaz hâle geliyordu.
// Buradaki testler arama ve filtrelerin GERÇEKTEN daraltıp daraltmadığını
// veritabanı üzerinde doğruluyor — koşulları gözle okumak yetmez.
import { describe, it, expect, beforeAll } from "vitest";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { getTestPrisma, createTestBooking } from "./helpers/db";
import {
  resolveBookingFilters,
  bookingWhere,
  bookingOrderBy,
  bookingQuery,
  hasActiveFilters,
} from "@/lib/booking-filters";

let prisma: PrismaClient;

beforeAll(async () => {
  prisma = await getTestPrisma();
});

// Filtreli istemci — sayfa da bunu kullanıyor (çöp kutusu filtresi dahil).
async function db() {
  const { prisma: filtered } = await import("@/lib/db");
  return filtered;
}

async function ara(params: Parameters<typeof resolveBookingFilters>[0]) {
  const f = resolveBookingFilters(params);
  const client = await db();
  return client.booking.findMany({
    where: bookingWhere(f),
    orderBy: bookingOrderBy(f.sort),
    select: { id: true, contactName: true, totalAmount: true },
  });
}

describe("resolveBookingFilters", () => {
  it("boş girdide varsayılana düşer", () => {
    expect(resolveBookingFilters({})).toEqual({
      tourId: null,
      departureId: null,
      status: null,
      paymentMethod: null,
      balance: null,
      q: "",
      sort: "YENI",
    });
  });

  it("bilinmeyen durum/ödeme/sıralama değerlerini yok sayar", () => {
    const f = resolveBookingFilters({
      durum: "UCTU",
      odeme: "BITCOIN",
      sirala: "RASTGELE",
      tahsilat: "BELKI",
    });
    expect(f.status).toBeNull();
    expect(f.paymentMethod).toBeNull();
    expect(f.balance).toBeNull();
    expect(f.sort).toBe("YENI");
  });

  it("küçük harfli değerleri kabul eder", () => {
    const f = resolveBookingFilters({ durum: "odendi", odeme: "nakit", tahsilat: "acik" });
    expect(f.status).toBe("ODENDI");
    expect(f.paymentMethod).toBe("NAKIT");
    expect(f.balance).toBe("ACIK");
  });

  it("aktif filtreyi bildirir", () => {
    expect(hasActiveFilters(resolveBookingFilters({}))).toBe(false);
    expect(hasActiveFilters(resolveBookingFilters({ q: "ali" }))).toBe(true);
    expect(hasActiveFilters(resolveBookingFilters({ durum: "IPTAL" }))).toBe(true);
  });

  it("sorguyu URL'e çevirir ve varsayılanı yazmaz", () => {
    const f = resolveBookingFilters({ durum: "ODENDI", q: "ali" });
    const q = bookingQuery(f);
    expect(q).toContain("durum=ODENDI");
    expect(q).toContain("q=ali");
    expect(q).not.toContain("sirala");
  });
});

describe("arama", () => {
  it("müşteri adıyla bulur, harf büyüklüğüne bakmaz", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    await prisma.booking.update({
      where: { id: bookingId },
      data: { contactName: "Zeynep Arslan" },
    });

    for (const q of ["Zeynep", "zeynep", "ZEYNEP", "Arslan"]) {
      const rows = await ara({ q });
      expect(rows.map((r) => r.id)).toContain(bookingId);
    }
  });

  it("yolcunun TC kimlik numarasıyla bulur", async () => {
    const { bookingId } = await createTestBooking(prisma, {
      seatCodes: ["1A"],
      idNumbers: ["10000000146"],
    });
    const rows = await ara({ q: "10000000146" });
    expect(rows.map((r) => r.id)).toContain(bookingId);
  });

  it("yolcunun soyadıyla bulur (müşteri adı farklı olsa bile)", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const p = (await prisma.passenger.findFirst({ where: { bookingId } }))!;
    await prisma.passenger.update({
      where: { id: p.id },
      data: { firstName: "Burak", lastName: "Özdemir" },
    });

    const rows = await ara({ q: "Özdemir" });
    expect(rows.map((r) => r.id)).toContain(bookingId);
  });

  it("koltuk koduyla bulur", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["3B"] });
    const rows = await ara({ q: "3B" });
    expect(rows.map((r) => r.id)).toContain(bookingId);
  });

  it("boşluklu girilen telefonu rakamlardan bulur", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    await prisma.booking.update({
      where: { id: bookingId },
      data: { contactPhone: "05324445566" },
    });
    const rows = await ara({ q: "0532 444 55 66" });
    expect(rows.map((r) => r.id)).toContain(bookingId);
  });

  it("eşleşmeyen aramada boş döner", async () => {
    await createTestBooking(prisma, { seatCodes: ["1A"] });
    const rows = await ara({ q: "boyle-bir-kayit-yok-zzzz" });
    expect(rows).toHaveLength(0);
  });
});

describe("filtreler", () => {
  it("tura göre daraltır", async () => {
    const a = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const b = await createTestBooking(prisma, { seatCodes: ["1A"] });

    const rows = await ara({ tur: a.tourId });
    const ids = rows.map((r) => r.id);
    expect(ids).toContain(a.bookingId);
    expect(ids).not.toContain(b.bookingId);
  });

  it("sefere göre daraltır", async () => {
    const a = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const b = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const rows = await ara({ sefer: a.departureId });
    expect(rows.map((r) => r.id)).toEqual([a.bookingId]);
    expect(rows.map((r) => r.id)).not.toContain(b.bookingId);
  });

  it("duruma göre daraltır", async () => {
    const odendi = await createTestBooking(prisma, { status: "ODENDI", seatCodes: ["1A"] });
    const iptal = await createTestBooking(prisma, { status: "IPTAL", seatCodes: ["1A"] });

    const rows = await ara({ durum: "IPTAL" });
    const ids = rows.map((r) => r.id);
    expect(ids).toContain(iptal.bookingId);
    expect(ids).not.toContain(odendi.bookingId);
  });

  it("ödeme yöntemine göre daraltır", async () => {
    const nakit = await createTestBooking(prisma, {
      paymentMethod: "NAKIT",
      seatCodes: ["1A"],
    });
    const online = await createTestBooking(prisma, {
      paymentMethod: "ONLINE",
      seatCodes: ["1A"],
    });

    const rows = await ara({ odeme: "NAKIT" });
    const ids = rows.map((r) => r.id);
    expect(ids).toContain(nakit.bookingId);
    expect(ids).not.toContain(online.bookingId);
  });

  it("açık bakiyelileri ayırır", async () => {
    const acik = await createTestBooking(prisma, {
      status: "ODENDI",
      totalAmount: 2000,
      paidAmount: 500,
      seatCodes: ["1A"],
    });
    const tamam = await createTestBooking(prisma, {
      status: "ODENDI",
      totalAmount: 2000,
      paidAmount: 2000,
      seatCodes: ["1A"],
    });

    const acikRows = (await ara({ tahsilat: "ACIK" })).map((r) => r.id);
    expect(acikRows).toContain(acik.bookingId);
    expect(acikRows).not.toContain(tamam.bookingId);

    const tamamRows = (await ara({ tahsilat: "TAMAM" })).map((r) => r.id);
    expect(tamamRows).toContain(tamam.bookingId);
    expect(tamamRows).not.toContain(acik.bookingId);
  });

  it("iptal edilmiş kayıt açık bakiyeli sayılmaz", async () => {
    const iptal = await createTestBooking(prisma, {
      status: "IPTAL",
      totalAmount: 2000,
      paidAmount: 0,
      seatCodes: ["1A"],
    });
    const rows = (await ara({ tahsilat: "ACIK" })).map((r) => r.id);
    expect(rows).not.toContain(iptal.bookingId);
  });

  it("filtreler BİRLİKTE uygulanır", async () => {
    const hedef = await createTestBooking(prisma, {
      status: "ODENDI",
      paymentMethod: "NAKIT",
      seatCodes: ["1A"],
    });
    await prisma.booking.update({
      where: { id: hedef.bookingId },
      data: { contactName: "Filtre Hedefi" },
    });
    // Aynı turda, aynı durumda ama farklı ödeme yöntemiyle bir kayıt daha.
    const digeri = await createTestBooking(prisma, {
      status: "ODENDI",
      paymentMethod: "ONLINE",
      seatCodes: ["2A"],
    });

    const rows = await ara({ durum: "ODENDI", odeme: "NAKIT", q: "Filtre Hedefi" });
    expect(rows.map((r) => r.id)).toEqual([hedef.bookingId]);
    expect(rows.map((r) => r.id)).not.toContain(digeri.bookingId);
  });

  it("çöp kutusundaki rezervasyon listede görünmez", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const { softDeleteRecord } = await import("@/lib/trash");
    await softDeleteRecord("Booking", bookingId);

    const rows = await ara({});
    expect(rows.map((r) => r.id)).not.toContain(bookingId);
  });
});

describe("sıralama", () => {
  it("tutara göre azalan sıralar", async () => {
    const kucuk = await createTestBooking(prisma, {
      totalAmount: 1000,
      seatCodes: ["1A"],
    });
    const buyuk = await createTestBooking(prisma, {
      totalAmount: 99000,
      seatCodes: ["1A"],
    });

    const rows = await ara({ sirala: "TUTAR" });
    const idx = (id: string) => rows.findIndex((r) => r.id === id);
    expect(idx(buyuk.bookingId)).toBeLessThan(idx(kucuk.bookingId));
  });

  it("eskiden yeniye sıralar", async () => {
    const ilk = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const son = await createTestBooking(prisma, { seatCodes: ["1A"] });
    await prisma.booking.update({
      where: { id: ilk.bookingId },
      data: { createdAt: new Date("2020-01-01") },
    });

    const rows = await ara({ sirala: "ESKI" });
    expect(rows[0].id).toBe(ilk.bookingId);
    expect(rows.findIndex((r) => r.id === ilk.bookingId)).toBeLessThan(
      rows.findIndex((r) => r.id === son.bookingId)
    );
  });

  it("kalkış tarihine göre sıralama sorgusu çalışır", async () => {
    await createTestBooking(prisma, { seatCodes: ["1A"] });
    const rows = await ara({ sirala: "KALKIS" });
    expect(rows.length).toBeGreaterThan(0);
  });
});
