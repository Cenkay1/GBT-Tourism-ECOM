import { describe, it, expect, beforeAll } from "vitest";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { getTestPrisma, createTestBooking } from "./helpers/db";

let prisma: PrismaClient;

beforeAll(async () => {
  prisma = await getTestPrisma();
});

// HATA SENARYOSU (kullanıcı bildirdi): koltuğu sepete ekleyince koltuk
// kendisine de "dolu" görünüyor ve rezervasyon sayfası "az önce satıldı"
// diyerek devam ettirmiyor. Sebep: KILITLI koltuklar kimin kilidi olduğuna
// bakılmadan soldSeats'e giriyordu.
describe("sepetteki koltuğun müşteriye görünümü", () => {
  it("kendi sepetindeki koltuk soldSeats'e GİRMEZ, myCartSeats'e girer", async () => {
    const { addSeatToCart } = await import("@/lib/cart");
    const { getTourBySlug } = await import("@/lib/tours");
    const { tourId, departureId } = await createTestBooking(prisma, {
      status: "ODENDI",
      seatCodes: ["1A"],
    });
    const tour = (await prisma.tour.findUnique({ where: { id: tourId } }))!;
    const tok = `gorunurluk-${Date.now()}`;

    const add = await addSeatToCart(tok, {
      tourId,
      departureId,
      code: "2A",
      gender: "E",
    });
    expect(add.ok).toBe(true);

    // Sepet anahtarı VERİLMEDEN: koltuk dolu görünür (başka müşteri için doğru).
    const anon = (await getTourBySlug(tour.slug))!;
    const anonDep = anon.departures!.find((d) => d.id === departureId)!;
    expect(anonDep.soldSeats).toContain("2A");

    // Sepet anahtarı VERİLİNCE: koltuk dolu DEĞİL, "benim sepetimde".
    const mine = (await getTourBySlug(tour.slug, tok))!;
    const myDep = mine.departures!.find((d) => d.id === departureId)!;
    expect(myDep.soldSeats).not.toContain("2A");
    expect(myDep.myCartSeats).toContain("2A");
    // Gerçekten satılmış koltuk hâlâ dolu.
    expect(myDep.soldSeats).toContain("1A");
  });

  it("BAŞKA sepetin koltuğu bana dolu görünür", async () => {
    const { addSeatToCart } = await import("@/lib/cart");
    const { getTourBySlug } = await import("@/lib/tours");
    const { tourId, departureId } = await createTestBooking(prisma, {
      status: "ODENDI",
      seatCodes: ["1A"],
    });
    const tour = (await prisma.tour.findUnique({ where: { id: tourId } }))!;

    await addSeatToCart(`baskasi-${Date.now()}`, {
      tourId,
      departureId,
      code: "2A",
      gender: "E",
    });

    const mine = (await getTourBySlug(tour.slug, `ben-${Date.now()}`))!;
    const dep = mine.departures!.find((d) => d.id === departureId)!;
    expect(dep.soldSeats).toContain("2A");
    expect(dep.myCartSeats ?? []).not.toContain("2A");
  });

  it("süresi dolmuş kendi kilidim dolu görünmez (koltuk serbest)", async () => {
    const { addSeatToCart } = await import("@/lib/cart");
    const { getTourBySlug } = await import("@/lib/tours");
    const { tourId, departureId } = await createTestBooking(prisma, {
      status: "ODENDI",
      seatCodes: ["1A"],
    });
    const tour = (await prisma.tour.findUnique({ where: { id: tourId } }))!;
    const tok = `suresi-dolan-${Date.now()}`;
    await addSeatToCart(tok, { tourId, departureId, code: "2A", gender: "E" });
    await prisma.seat.updateMany({
      where: { holdToken: tok },
      data: { holdExpiresAt: new Date(Date.now() - 1000) },
    });

    // getTourBySlug süpürmeyi çağırıyor: koltuk BOŞ'a dönmüş olmalı.
    const t = (await getTourBySlug(tour.slug, tok))!;
    const dep = t.departures!.find((d) => d.id === departureId)!;
    expect(dep.soldSeats).not.toContain("2A");
    expect(dep.myCartSeats ?? []).not.toContain("2A");
  });

  it("rezervasyon kilidi (holdExpiresAt null) sepet sayılmaz", async () => {
    const { getTourBySlug } = await import("@/lib/tours");
    const { tourId, departureId } = await createTestBooking(prisma, {
      status: "BEKLIYOR",
      seatCodes: ["1A"],
    });
    const tour = (await prisma.tour.findUnique({ where: { id: tourId } }))!;

    const t = (await getTourBySlug(tour.slug, `herhangi-${Date.now()}`))!;
    const dep = t.departures!.find((d) => d.id === departureId)!;
    // Ödeme bekleyen rezervasyonun koltuğu DOLU kalmalı.
    expect(dep.soldSeats).toContain("1A");
    expect(dep.myCartSeats ?? []).not.toContain("1A");
  });
});

// Kullanıcının bildirdiği tam akış: koltuk seç → sepete ekle → rezervasyona
// devam et. Düzeltmeden önce son adım "az önce satıldı" ile duvara çarpıyordu.
describe("uçtan uca: sepete ekle → rezervasyona devam", () => {
  it("sepete eklenen koltukla rezervasyon açılabilir", async () => {
    const { addSeatToCart } = await import("@/lib/cart");
    const { getTourBySlug } = await import("@/lib/tours");
    const { createPendingBooking } = await import("@/lib/booking");

    const { tourId, departureId } = await createTestBooking(prisma, {
      status: "ODENDI",
      seatCodes: ["1A"],
    });
    const tour = (await prisma.tour.findUnique({ where: { id: tourId } }))!;
    const tok = `uctan-uca-${Date.now()}`;

    // 1. Sepete ekle
    expect((await addSeatToCart(tok, { tourId, departureId, code: "2A", gender: "E" })).ok).toBe(
      true
    );

    // 2. Tur sayfası: koltuk BANA dolu görünmemeli (şemada "SEPETIMDE")
    const t = (await getTourBySlug(tour.slug, tok))!;
    const dep = t.departures!.find((d) => d.id === departureId)!;
    expect(dep.soldSeats).not.toContain("2A");
    expect(dep.myCartSeats).toContain("2A");

    // 3. Rezervasyon sayfasındaki çakışma kontrolü: "2A satıldı" DEMEMELİ
    const taken = new Set(dep.soldSeats ?? []);
    expect(taken.has("2A")).toBe(false);

    // 4. Rezervasyon açılabilmeli
    const res = await createPendingBooking({
      tourId,
      departureId,
      contactName: "Sepet Müşteri",
      contactPhone: "5551112233",
      contactEmail: `uctan${Date.now()}@example.com`,
      seatCodes: ["2A"],
      passengers: [
        {
          firstName: "Ali",
          lastName: "Veli",
          gender: "E",
          idNumber: "11111111110",
          seatCode: "2A",
        },
      ],
      cartToken: tok,
    });
    if (!res.ok) throw new Error("rezervasyon acilamadi: " + res.error);
    expect(res.ok).toBe(true);
  });

  it("buildSeatGrid sepet koltuğunu SEPETIMDE olarak gösterir", async () => {
    const { addSeatToCart } = await import("@/lib/cart");
    const { getTourBySlug } = await import("@/lib/tours");
    const { buildSeatGrid, seatStateOf } = await import("@/lib/shared").then(async (m) => ({
      buildSeatGrid: m.buildSeatGrid,
      seatStateOf: (await import("@/lib/tours")).seatStateOf,
    }));

    const { tourId, departureId } = await createTestBooking(prisma, {
      status: "ODENDI",
      seatCodes: ["1A"],
    });
    const tour = (await prisma.tour.findUnique({ where: { id: tourId } }))!;
    const tok = `grid-${Date.now()}`;
    await addSeatToCart(tok, { tourId, departureId, code: "2A", gender: "K" });

    const t = (await getTourBySlug(tour.slug, tok))!;
    const dep = t.departures!.find((d) => d.id === departureId)!;
    const grid = buildSeatGrid(t, seatStateOf(dep));
    const cell = grid.flat().find((c) => c.code === "2A")!;

    expect(cell.status).toBe("SEPETIMDE");
    expect(cell.gender).toBe("K"); // şemada doğru renk
    // Gerçekten satılmış koltuk hâlâ dolu.
    expect(grid.flat().find((c) => c.code === "1A")!.status).toBe("SATILDI");
  });
});
