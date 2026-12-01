// Çöp kutusunun genişletilmiş kapsamı: rezervasyon, tahsilat, üye, yedek
// liste, kupon, yorum ve talep kayıtları da Son Silinenler'e gidiyor.
//
// Kritik beklentiler:
//   • Silinen rezervasyon listelerden düşer ama KOLTUĞU HEMEN serbest kalır —
//     25 gün boyunca dolu tutulsaydı o yer satılamazdı.
//   • Geri yüklemede koltuk hâlâ boşsa geri alınır; satılmışsa görevli
//     UYARILIR (sessizce yutulmaz).
//   • Silinen tahsilat paidAmount toplamına girmez.
//   • Silinen üye giriş yapamaz (deletedAt kontrolü findUnique yollarında).
import { describe, it, expect, beforeAll } from "vitest";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { getTestPrisma, createTestBooking } from "./helpers/db";
import {
  softDeleteRecord,
  restoreRecord,
  purgeRecord,
  softDeleteMany,
  listTrash,
  purgeExpiredTrash,
  TRASH_MODELS,
  TRASH_MODEL_LABELS,
  TRASH_RETENTION_DAYS,
} from "@/lib/trash";

let prisma: PrismaClient;

beforeAll(async () => {
  prisma = await getTestPrisma();
});

let n = 0;

describe("çöp kutusu kapsamı", () => {
  it("her modelin etiketi ve yolu tanımlı", async () => {
    const { TRASH_MODEL_PATHS } = await import("@/lib/trash");
    for (const model of TRASH_MODELS) {
      expect(TRASH_MODEL_LABELS[model]).toBeTruthy();
      expect(TRASH_MODEL_PATHS[model]).toMatch(/^\/admin\//);
    }
  });

  it("lib/db.ts filtresi ile aynı kümeyi kapsar", async () => {
    // İki liste ayrışırsa kayıt "silindiği" hâlde listelerde görünmeye devam
    // eder. Dosyayı okuyup karşılaştırıyoruz: tip sistemi bunu yakalamıyor.
    const { readFileSync } = await import("node:fs");
    const src = readFileSync("lib/db.ts", "utf8");
    const block = src.slice(
      src.indexOf("const SOFT_DELETE_MODELS"),
      src.indexOf("] as const;", src.indexOf("const SOFT_DELETE_MODELS"))
    );
    for (const model of TRASH_MODELS) {
      expect(block).toContain(`"${model}"`);
    }
  });
});

describe("rezervasyon silme", () => {
  it("silinen rezervasyon listelerden düşer ama kaydı durur", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });

    expect((await softDeleteRecord("Booking", bookingId)).ok).toBe(true);

    // Filtreli istemci görmez…
    const { prisma: filtered } = await import("@/lib/db");
    expect(
      await filtered.booking.findFirst({ where: { id: bookingId } })
    ).toBeNull();
    // …ama satır duruyor.
    expect(
      await prisma.booking.findUnique({ where: { id: bookingId } })
    ).not.toBeNull();
  });

  it("koltuğu HEMEN serbest bırakır", async () => {
    const { bookingId, departureId } = await createTestBooking(prisma, {
      seatCodes: ["1A", "1B"],
    });
    const once = await prisma.seat.findFirst({ where: { departureId, code: "1A" } });
    expect(once!.status).toBe("SATILDI");

    await softDeleteRecord("Booking", bookingId);

    for (const code of ["1A", "1B"]) {
      const seat = await prisma.seat.findFirst({ where: { departureId, code } });
      expect(seat!.status).toBe("BOS");
      expect(seat!.gender).toBeNull();
    }
  });

  it("geri yüklemede boş koltukları geri alır", async () => {
    const { bookingId, departureId } = await createTestBooking(prisma, {
      seatCodes: ["2A"],
    });
    await softDeleteRecord("Booking", bookingId);

    const res = await restoreRecord("Booking", bookingId);
    expect(res.ok).toBe(true);
    // Sorun yoksa uyarı da yok.
    if (res.ok) expect(res.message).toBeUndefined();

    const seat = await prisma.seat.findFirst({ where: { departureId, code: "2A" } });
    expect(seat!.status).toBe("SATILDI");
    expect(seat!.gender).toBe("E");
  });

  it("araya giren satış varsa geri yüklemede UYARIR, koltuğu çalmaz", async () => {
    const { bookingId, departureId } = await createTestBooking(prisma, {
      seatCodes: ["3A"],
    });
    await softDeleteRecord("Booking", bookingId);

    // Koltuk bu arada başkasına satıldı.
    await prisma.seat.updateMany({
      where: { departureId, code: "3A" },
      data: { status: "SATILDI", gender: "K" },
    });

    const res = await restoreRecord("Booking", bookingId);
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.message).toMatch(/3A/);
      expect(res.message).toMatch(/satılmış/);
    }

    // Araya giren satışın koltuğuna DOKUNULMAZ.
    const seat = await prisma.seat.findFirst({ where: { departureId, code: "3A" } });
    expect(seat!.gender).toBe("K");
  });

  it("çöp kutusu listesinde tur ve kişi bilgisiyle görünür", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    await softDeleteRecord("Booking", bookingId);

    const items = await listTrash();
    const row = items.find((i) => i.id === bookingId);
    expect(row).toBeDefined();
    expect(row!.model).toBe("Booking");
    expect(row!.label).toMatch(/Test Müşteri/);
    expect(row!.detail).toMatch(/kişi/);
    expect(row!.daysLeft).toBeLessThanOrEqual(TRASH_RETENTION_DAYS);
  });

  it("aynı kaydı iki kez silmek süreyi SIFIRLAMAZ", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    await softDeleteRecord("Booking", bookingId);
    const ilk = await prisma.booking.findUnique({ where: { id: bookingId } });

    const ikinci = await softDeleteRecord("Booking", bookingId);
    expect(ikinci.ok).toBe(false);

    const sonra = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(sonra!.deletedAt?.getTime()).toBe(ilk!.deletedAt?.getTime());
  });

  it("kalıcı silme yalnız çöp kutusundaki kayda uygulanır", async () => {
    const { bookingId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const res = await purgeRecord("Booking", bookingId);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/çöp kutusuna taşımalısınız/);

    await softDeleteRecord("Booking", bookingId);
    expect((await purgeRecord("Booking", bookingId)).ok).toBe(true);
    expect(await prisma.booking.findUnique({ where: { id: bookingId } })).toBeNull();
  });
});

describe("tahsilat silme", () => {
  it("silinen tahsilat paidAmount toplamına girmez", async () => {
    const { bookingId } = await createTestBooking(prisma, {
      status: "BEKLIYOR",
      totalAmount: 2000,
      paidAmount: 0,
      seatCodes: ["1A"],
    });
    const { recordCollection } = await import("@/lib/collections");
    const first = await recordCollection({
      bookingId,
      amount: 500,
      method: "NAKIT",
      note: "kapora",
    });
    expect(first.ok).toBe(true);

    const row = await prisma.collection.findFirst({ where: { bookingId } });
    expect((await prisma.booking.findUnique({ where: { id: bookingId } }))!.paidAmount).toBe(500);

    expect((await softDeleteRecord("Collection", row!.id)).ok).toBe(true);
    // paidAmount önbelleği defterden yeniden hesaplanır.
    expect((await prisma.booking.findUnique({ where: { id: bookingId } }))!.paidAmount).toBe(0);

    // Geri yüklemede tekrar sayılır.
    expect((await restoreRecord("Collection", row!.id)).ok).toBe(true);
    expect((await prisma.booking.findUnique({ where: { id: bookingId } }))!.paidAmount).toBe(500);
  });
});

describe("üye silme", () => {
  it("silinen üye listelerden düşer ve oturumu kapanır", async () => {
    n++;
    const user = await prisma.user.create({
      data: { email: `silinen${n}.${Date.now()}@example.com`, name: "Silinecek Üye" },
    });

    const { deleteMember } = await import("@/lib/members");
    expect((await deleteMember(user.id)).ok).toBe(true);

    const { prisma: filtered } = await import("@/lib/db");
    expect(await filtered.user.findFirst({ where: { id: user.id } })).toBeNull();

    // Satır duruyor ve deletedAt dolu — giriş kontrolleri buna bakıyor.
    const row = await prisma.user.findUnique({ where: { id: user.id } });
    expect(row).not.toBeNull();
    expect(row!.deletedAt).not.toBeNull();
  });

  it("üyenin rezervasyonları silinmez", async () => {
    n++;
    const user = await prisma.user.create({
      data: { email: `rez${n}.${Date.now()}@example.com`, name: "Üye" },
    });
    const { bookingId } = await createTestBooking(prisma, {
      userId: user.id,
      seatCodes: ["1A"],
    });

    const { deleteMember } = await import("@/lib/members");
    await deleteMember(user.id);

    const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
    expect(booking).not.toBeNull();
    expect(booking!.deletedAt).toBeNull();
  });
});

describe("diğer kayıtlar", () => {
  it("yorum, talep, kupon ve yedek liste çöp kutusuna gider", async () => {
    const review = await prisma.review.create({
      data: { author: "Test Yorum", text: "Güzeldi", rating: 5 },
    });
    const inquiry = await prisma.hotelInquiry.create({
      data: { firstName: "Ali", lastName: "Veli", phone: "5551112233" },
    });
    const { createAdminCoupons } = await import("@/lib/coupons");
    const kupon = await createAdminCoupons({
      amount: 50,
      note: "Silinecek",
      code: `SIL${Date.now().toString().slice(-6)}`,
    });
    expect(kupon.ok).toBe(true);
    if (!kupon.ok) return;
    const couponRow = await prisma.coupon.findUnique({ where: { code: kupon.codes[0] } });

    const { tourId, departureId } = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const waitlist = await prisma.waitlist.create({
      data: {
        tourId,
        departureId,
        contactName: "Bekleyen",
        contactPhone: "5551112233",
        contactEmail: "bekleyen@example.com",
        quantity: 2,
      },
    });

    expect((await softDeleteRecord("Review", review.id)).ok).toBe(true);
    expect((await softDeleteRecord("HotelInquiry", inquiry.id)).ok).toBe(true);
    expect((await softDeleteRecord("Coupon", couponRow!.id)).ok).toBe(true);
    expect((await softDeleteRecord("Waitlist", waitlist.id)).ok).toBe(true);

    const items = await listTrash();
    const ids = items.map((i) => i.id);
    expect(ids).toContain(review.id);
    expect(ids).toContain(inquiry.id);
    expect(ids).toContain(couponRow!.id);
    expect(ids).toContain(waitlist.id);
  });

  it("silinen kupon ödemede kullanılamaz", async () => {
    const { createAdminCoupons, validateCoupon } = await import("@/lib/coupons");
    const kod = `GECERSIZ${Date.now().toString().slice(-6)}`;
    const res = await createAdminCoupons({ amount: 100, note: "", code: kod });
    expect(res.ok).toBe(true);

    const row = await prisma.coupon.findUnique({ where: { code: kod } });
    await softDeleteRecord("Coupon", row!.id);

    // validateCoupon findUnique kullanıyor; silinmiş kupon kabul EDİLMEMELİ.
    const check = await validateCoupon(kod, null);
    expect(check.ok).toBe(false);
  });
});

describe("toplu silme", () => {
  it("seçilen kayıtları çöp kutusuna taşır ve sayar", async () => {
    const a = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const b = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const c = await createTestBooking(prisma, { seatCodes: ["1A"] });

    const res = await softDeleteMany("Booking", [a.bookingId, b.bookingId, c.bookingId]);
    expect(res.done).toBe(3);
    expect(res.failed).toBe(0);

    const { prisma: filtered } = await import("@/lib/db");
    expect(
      await filtered.booking.count({
        where: { id: { in: [a.bookingId, b.bookingId, c.bookingId] } },
      })
    ).toBe(0);
  });

  it("bir kayıt hata verse bile diğerlerini işler", async () => {
    const ok = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const res = await softDeleteMany("Booking", ["yok-boyle-bir-id", ok.bookingId]);
    expect(res.done).toBe(1);
    expect(res.failed).toBe(1);
    expect(res.firstError).toBeTruthy();
  });
});

describe("saklama süresi", () => {
  it("süresi dolan kayıt kalıcı silinir, dolmayan kalır", async () => {
    const eski = await createTestBooking(prisma, { seatCodes: ["1A"] });
    const yeni = await createTestBooking(prisma, { seatCodes: ["1A"] });
    await softDeleteRecord("Booking", eski.bookingId);
    await softDeleteRecord("Booking", yeni.bookingId);

    // Eski kaydın silinme tarihini geriye al.
    await prisma.booking.update({
      where: { id: eski.bookingId },
      data: {
        deletedAt: new Date(Date.now() - (TRASH_RETENTION_DAYS + 1) * 86400000),
      },
    });

    const res = await purgeExpiredTrash();
    expect(res.purged).toBeGreaterThanOrEqual(1);
    expect(await prisma.booking.findUnique({ where: { id: eski.bookingId } })).toBeNull();
    expect(await prisma.booking.findUnique({ where: { id: yeni.bookingId } })).not.toBeNull();
  });
});
