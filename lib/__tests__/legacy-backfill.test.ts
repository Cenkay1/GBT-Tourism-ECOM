// Tahsilat sistemi öncesinden kalan kayıtların sisteme dahil edilmesi.
//
// Hatanın mekanizması: paidAmount artık tahsilat defterinden TÜRETİLİYOR
// (syncPaidAmount = SUM(Collection.amount)). Defteri boş olan geçmiş bir
// rezervasyona ilk tahsilat girildiğinde toplam SIFIRDAN yeniden hesaplanıyor
// ve eski paidAmount değeri yok oluyor: 500 ödenmiş rezervasyona 1500 girilince
// bakiye 0 olmak yerine 500 kalıyordu. Açılış satırı bu boşluğu kapatıyor.
import { describe, it, expect, beforeAll, vi } from "vitest";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { getTestPrisma, createTestBooking } from "./helpers/db";
import {
  backfillCollectionLedger,
  backfillTourDeposit,
  LEGACY_COLLECTION_NOTE,
} from "@/lib/legacy-backfill";
import { recordCollection } from "@/lib/collections";
import { DEFAULT_DEPOSIT_PERCENT } from "@/lib/shared";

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

// legacy-backfill filtresiz istemci açar; testlerde aynı dosyaya bağlı olan
// test istemcisi geçilmeli, yoksa iki ayrı bağlantı birbirini görmez.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const asClient = (p: PrismaClient) => p as any;

describe("backfillCollectionLedger", () => {
  it("defteri boş, parası görünen rezervasyona ilk tahsilat eski tutarı YOK EDİYOR (hatanın kendisi)", async () => {
    // 2000 TL'lik satış, 500 TL'si sistem öncesinde tahsil edilmiş, defter boş.
    const { bookingId } = await createTestBooking(prisma, {
      totalAmount: 2000,
      paidAmount: 500,
    });

    const res = await recordCollection({
      bookingId,
      amount: 1500,
      method: "NAKIT",
      notify: false,
    });

    expect(res.ok).toBe(true);
    const after = await prisma.booking.findUnique({ where: { id: bookingId } });
    // Beklenen 2000 (500 + 1500) ama defter boş olduğu için yalnız 1500 sayıldı.
    expect(after?.paidAmount).toBe(1500);
  });

  it("açılış satırından SONRA kısmi tahsilat borcu doğru düşürür", async () => {
    const { bookingId } = await createTestBooking(prisma, {
      totalAmount: 2000,
      paidAmount: 500,
    });

    await backfillCollectionLedger(asClient(prisma));

    const res = await recordCollection({
      bookingId,
      amount: 1500,
      method: "NAKIT",
      notify: false,
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.paidAmount).toBe(2000);
      expect(res.balance).toBe(0);
    }

    const rows = await prisma.collection.findMany({
      where: { bookingId },
      orderBy: { amount: "asc" },
    });
    expect(rows.map((r) => r.amount)).toEqual([500, 1500]);
    expect(rows[0].note).toBe(LEGACY_COLLECTION_NOTE);
  });

  it("açılış satırı mevcut paidAmount'u birebir yazar ve yöntemi rezervasyondan alır", async () => {
    const { bookingId } = await createTestBooking(prisma, {
      totalAmount: 3000,
      paidAmount: 3000,
      paymentMethod: "HAVALE",
    });

    await backfillCollectionLedger(asClient(prisma));

    const rows = await prisma.collection.findMany({ where: { bookingId } });
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(3000);
    expect(rows[0].method).toBe("HAVALE");
  });

  it("idempotent: ikinci çalıştırma ikinci satır yazmaz (para iki kez sayılmaz)", async () => {
    const { bookingId } = await createTestBooking(prisma, {
      totalAmount: 2000,
      paidAmount: 2000,
    });

    await backfillCollectionLedger(asClient(prisma));
    const second = await backfillCollectionLedger(asClient(prisma));

    const rows = await prisma.collection.findMany({ where: { bookingId } });
    expect(rows).toHaveLength(1);
    // Bu rezervasyon ikinci turda "defteri dolu" diye atlanmış olmalı.
    expect(second.skipped).toBeGreaterThan(0);
  });

  it("defteri zaten dolu olan rezervasyona dokunmaz", async () => {
    const { bookingId } = await createTestBooking(prisma, {
      totalAmount: 2000,
      paidAmount: 0,
    });
    await recordCollection({
      bookingId,
      amount: 800,
      method: "NAKIT",
      notify: false,
    });

    await backfillCollectionLedger(asClient(prisma));

    const rows = await prisma.collection.findMany({ where: { bookingId } });
    expect(rows).toHaveLength(1);
    expect(rows[0].amount).toBe(800);
  });

  it("parası hiç görünmeyen (paidAmount = 0) rezervasyona satır yazmaz", async () => {
    const { bookingId } = await createTestBooking(prisma, {
      status: "BEKLIYOR",
      totalAmount: 2000,
      paidAmount: 0,
    });

    await backfillCollectionLedger(asClient(prisma));

    expect(await prisma.collection.count({ where: { bookingId } })).toBe(0);
  });

  it("tutarı eşleşen tek başarılı iyzico ödemesi varsa açılış satırı ona bağlanır (silinemez olur)", async () => {
    const { bookingId } = await createTestBooking(prisma, {
      totalAmount: 2000,
      paidAmount: 2000,
    });
    const payment = await prisma.payment.create({
      data: {
        bookingId,
        status: "BASARILI",
        amount: 2000,
        paidAmount: 2000,
        currency: "TRY",
      },
    });

    await backfillCollectionLedger(asClient(prisma));

    const row = await prisma.collection.findFirst({ where: { bookingId } });
    expect(row?.paymentId).toBe(payment.id);
  });
});

describe("backfillTourDeposit", () => {
  it("ön ödemesi kapalı (0) turlara varsayılan oranı yazar", async () => {
    const { tourId } = await createTestBooking(prisma, {});
    expect(
      (await prisma.tour.findUnique({ where: { id: tourId } }))?.depositPercent
    ).toBe(0);

    const res = await backfillTourDeposit(DEFAULT_DEPOSIT_PERCENT, asClient(prisma));

    expect(res.percent).toBe(25);
    expect(res.updated).toBeGreaterThan(0);
    expect(
      (await prisma.tour.findUnique({ where: { id: tourId } }))?.depositPercent
    ).toBe(25);
  });

  it("elle ayarlanmış oranı EZMEZ", async () => {
    const { tourId } = await createTestBooking(prisma, {});
    await prisma.tour.update({
      where: { id: tourId },
      data: { depositPercent: 10 },
    });

    await backfillTourDeposit(DEFAULT_DEPOSIT_PERCENT, asClient(prisma));

    expect(
      (await prisma.tour.findUnique({ where: { id: tourId } }))?.depositPercent
    ).toBe(10);
  });

  it("oranı 1-100 aralığına kıstırır", async () => {
    expect((await backfillTourDeposit(500, asClient(prisma))).percent).toBe(100);
    expect((await backfillTourDeposit(0, asClient(prisma))).percent).toBe(1);
  });
});
