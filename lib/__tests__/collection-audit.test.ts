// Tahsilat denetimi sınıflandırması.
//
// Bu kural PARA KARARI veriyor: "ŞÜPHELİ" işaretlenen kayıtların tahsilatı
// sıfırlanacak. Yanlış sınıflandırma ya gerçekten tahsil edilmiş parayı
// siler ya da uydurma parayı kasada bırakır — ikisi de pahalı.
import { describe, it, expect, beforeAll, vi } from "vitest";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { getTestPrisma, createTestBooking } from "./helpers/db";
import { denetle } from "@/lib/collection-audit";
import { LEGACY_COLLECTION_NOTE } from "@/lib/legacy-backfill";

vi.mock("@/lib/notify", () => ({
  sendSms: vi.fn(async () => true),
  sendEmail: vi.fn(async () => true),
  smsConfigured: () => false,
  emailConfigured: () => false,
}));

let prisma: PrismaClient;
beforeAll(async () => {
  prisma = await getTestPrisma();
  // Temiz başlangıç: bu dosya defter başlangıcını kendisi kuruyor.
  await prisma.collection.deleteMany({});
  await prisma.booking.updateMany({ data: { paidAmount: 0 } });
});

const GUN = 86400000;
const gecmis = (gunOnce: number) => new Date(Date.now() - gunOnce * GUN);

// Defteri "şu tarihte başlamış" yapan gerçek bir tahsilat satırı.
async function defteriBaslat(gunOnce: number) {
  const { bookingId } = await createTestBooking(prisma, { totalAmount: 1000 });
  await prisma.collection.create({
    data: {
      bookingId,
      amount: 1000,
      method: "NAKIT",
      note: "Gerçek tahsilat",
      createdAt: gecmis(gunOnce),
    },
  });
  await prisma.booking.update({
    where: { id: bookingId },
    data: { paidAmount: 1000 },
  });
  return bookingId;
}

async function kayit(opts: {
  gunOnce: number;
  paymentMethod?: string;
  acilisSatiri?: boolean;
  paymentIdBagla?: boolean;
}) {
  const { bookingId } = await createTestBooking(prisma, {
    totalAmount: 5000,
    paidAmount: 5000,
    paymentMethod: opts.paymentMethod ?? "NAKIT",
  });
  await prisma.booking.update({
    where: { id: bookingId },
    data: { createdAt: gecmis(opts.gunOnce) },
  });
  if (opts.acilisSatiri !== false) {
    let paymentId: string | null = null;
    if (opts.paymentIdBagla) {
      const p = await prisma.payment.create({
        data: { bookingId, status: "BASLATILDI", amount: 5000, currency: "TRY" },
      });
      paymentId = p.id;
    }
    await prisma.collection.create({
      data: {
        bookingId,
        amount: 5000,
        method: "ONLINE",
        note: LEGACY_COLLECTION_NOTE,
        paymentId,
      },
    });
  }
  return bookingId;
}

async function sinifi(bookingId: string) {
  const { satirlar } = await denetle(prisma);
  return satirlar.find((s) => s.id === bookingId)?.kanit;
}

describe("denetle — kanıt sınıflandırması", () => {
  it("defter ÇALIŞIRKEN açılmış ama tahsilatı girilmemiş kayıt ŞÜPHELİ", async () => {
    await defteriBaslat(30);
    const id = await kayit({ gunOnce: 10 }); // defterden sonra
    expect(await sinifi(id)).toBe("SUPHELI");
  });

  it("defterden ÖNCE açılmış nakit satış ELDEN (para gerçekten alınmış olabilir)", async () => {
    await defteriBaslat(30);
    const id = await kayit({ gunOnce: 60 }); // defterden önce
    expect(await sinifi(id)).toBe("ELDEN");
  });

  it("elle girilmiş gerçek tahsilatı olan kayıt KANITLI", async () => {
    await defteriBaslat(30);
    const id = await kayit({ gunOnce: 10, acilisSatiri: false });
    await prisma.collection.create({
      data: { bookingId: id, amount: 5000, method: "NAKIT", note: "Ofiste alındı" },
    });
    expect(await sinifi(id)).toBe("KANITLI");
  });

  it("başarılı iyzico ödemesi olan kayıt KANITLI", async () => {
    await defteriBaslat(30);
    const id = await kayit({ gunOnce: 10 });
    await prisma.payment.create({
      data: { bookingId: id, status: "BASARILI", amount: 5000, currency: "TRY" },
    });
    expect(await sinifi(id)).toBe("KANITLI");
  });

  it("KISMİ tahsilat da KANITLI sayılır (para girilmiş, eksik olması ayrı konu)", async () => {
    await defteriBaslat(30);
    const id = await kayit({ gunOnce: 10, acilisSatiri: false });
    await prisma.collection.create({
      data: { bookingId: id, amount: 1500, method: "HAVALE", note: "Kapora" },
    });
    await prisma.booking.update({ where: { id }, data: { paidAmount: 1500 } });
    expect(await sinifi(id)).toBe("KANITLI");
  });

  it("açılış satırı iyzico ödemesine bağlıysa KİLİTLİ işaretlenir (silinemez)", async () => {
    await defteriBaslat(30);
    const id = await kayit({ gunOnce: 10, paymentIdBagla: true });
    const { satirlar } = await denetle(prisma);
    const s = satirlar.find((x) => x.id === id)!;
    expect(s.acilisSatiriKilitli).toBe(true);
  });

  it("silinmiş açılış satırı 'tahsilat var' saymaz", async () => {
    await defteriBaslat(30);
    const id = await kayit({ gunOnce: 10 });
    await prisma.collection.updateMany({
      where: { bookingId: id },
      data: { deletedAt: new Date() },
    });
    const { satirlar } = await denetle(prisma);
    const s = satirlar.find((x) => x.id === id)!;
    expect(s.acilisSatiriId).toBeNull();
  });

  it("tahsilatı 0 olan rezervasyon hiç raporlanmaz", async () => {
    const { bookingId } = await createTestBooking(prisma, {
      totalAmount: 5000,
      paidAmount: 0,
      status: "BEKLIYOR",
    });
    const { satirlar } = await denetle(prisma);
    expect(satirlar.find((s) => s.id === bookingId)).toBeUndefined();
  });

  it("defterde hiç gerçek satır yoksa hiçbir kayıt ŞÜPHELİ işaretlenmez", async () => {
    // Defter başlangıcı bilinmiyorsa "o tarihte girilseydi deftere düşerdi"
    // çıkarımı yapılamaz; suçlamak yerine ELDEN/KANITSIZ'da bırakılır.
    await prisma.collection.deleteMany({});
    const id = await kayit({ gunOnce: 10, acilisSatiri: false });
    expect(await sinifi(id)).toBe("ELDEN");
  });
});
