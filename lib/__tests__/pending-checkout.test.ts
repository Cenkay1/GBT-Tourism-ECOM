// Yarım kalmış ödeme: müşteri ödemeden geri çıktığında koltuklarını
// KAYBETMEMELİ.
//
// Hatanın mekanizması: sepetten rezervasyona geçerken Seat.holdToken
// siliniyordu. Koltuk KILITLI kalıyor ama artık kimseye ait görünmüyordu:
//   • getCart boş dönüyordu       → sepet boş görünüyordu
//   • addSeatToCart reddediyordu  → "az önce başka bir misafir aldı"
// Sonuç: müşteri KENDİ koltuğunu geri almak için tutma süresinin dolmasını
// (15 dk) beklemek zorunda kalıyordu. Artık holdToken korunuyor ve
// rezervasyon sepet anahtarını saklıyor.
import { describe, it, expect, beforeAll, vi } from "vitest";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { getTestPrisma, createTestBooking } from "./helpers/db";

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

let t = 0;
const token = () => `sepet-yk-${++t}-${Date.now()}`;

// Geçerli TC Kimlik No üret: createPendingBooking sunucu tarafında kontrol
// basamaklarını doğruluyor (lib/shared.ts isValidTC), rastgele 11 hane geçmez.
function tc(seed: number): string {
  const d = String(100000000 + (seed % 899999999)).split("").map(Number);
  const odd = d[0] + d[2] + d[4] + d[6] + d[8];
  const even = d[1] + d[3] + d[5] + d[7];
  const d10 = (odd * 7 - even + 100) % 10;
  const d11 = (odd + even + d10) % 10;
  return [...d, d10, d11].join("");
}

// Boş koltukları olan bir sefer (1A/1B satılmış, 2A/2B/3A/3B boş).
async function sefer() {
  const { tourId, departureId } = await createTestBooking(prisma, {
    status: "ODENDI",
    seatCodes: ["1A", "1B"],
  });
  return { tourId, departureId };
}

// Sepete koltuk ekle → yolcu formunu gönder (ödemeye geçilmiş ama
// tamamlanmamış durum).
async function sepettenOdemeyeGec(codes: string[] = ["2A", "2B"]) {
  const { addSeatToCart } = await import("@/lib/cart");
  const { createPendingBooking } = await import("@/lib/booking");
  const { tourId, departureId } = await sefer();
  const tok = token();

  for (const code of codes) {
    const r = await addSeatToCart(tok, {
      tourId,
      departureId,
      code,
      gender: "E",
    });
    if (!r.ok) throw new Error(`${code}: ${r.error}`);
  }

  const res = await createPendingBooking({
    tourId,
    departureId,
    contactName: "Sepet Müşteri",
    contactPhone: "5551112233",
    contactEmail: `yk${++t}@example.com`,
    seatCodes: codes,
    passengers: codes.map((code, i) => ({
      firstName: "Yolcu",
      lastName: String(i + 1),
      gender: "E" as const,
      idNumber: tc(++t * 37 + i),
      seatCode: code,
    })),
    cartToken: tok,
  });
  if (!res.ok) throw new Error(res.error);

  return { tourId, departureId, tok, bookingId: res.bookingId, codes };
}

describe("getPendingCheckout", () => {
  it("ödemeden geri çıkan müşterinin rezervasyonunu kendi sepet anahtarıyla bulur", async () => {
    const { getPendingCheckout } = await import("@/lib/cart");
    const { tok, bookingId, codes } = await sepettenOdemeyeGec();

    const pending = await getPendingCheckout(tok);
    expect(pending).not.toBeNull();
    expect(pending!.bookingId).toBe(bookingId);
    expect(pending!.seats.map((s) => s.code)).toEqual(codes);
    // Geri sayım gösterilebilsin diye kalan süre dolu gelmeli.
    expect(pending!.expiresInSeconds).toBeGreaterThan(0);
  });

  it("BAŞKA bir sepet anahtarına bu rezervasyonu göstermez", async () => {
    const { getPendingCheckout } = await import("@/lib/cart");
    await sepettenOdemeyeGec();
    expect(await getPendingCheckout(token())).toBeNull();
  });

  it("süresi dolmuş rezervasyonu göstermez", async () => {
    const { getPendingCheckout } = await import("@/lib/cart");
    const { tok, bookingId } = await sepettenOdemeyeGec();
    await prisma.booking.update({
      where: { id: bookingId },
      data: { holdExpiresAt: new Date(Date.now() - 1000) },
    });
    expect(await getPendingCheckout(tok)).toBeNull();
  });

  it("ödemesi tamamlanmış rezervasyonu göstermez", async () => {
    const { getPendingCheckout } = await import("@/lib/cart");
    const { markBookingPaid } = await import("@/lib/booking");
    const { tok, bookingId } = await sepettenOdemeyeGec();

    await markBookingPaid(bookingId, "test-ref", { notify: false });

    expect(await getPendingCheckout(tok)).toBeNull();
  });
});

describe("rezervasyona geçmiş koltuk sepet işlemlerinden korunur", () => {
  it("'Sepeti boşalt' ödeme bekleyen rezervasyonun koltuğunu ALMAZ", async () => {
    const { clearCart } = await import("@/lib/cart");
    const { tok, departureId, codes } = await sepettenOdemeyeGec();

    const res = await clearCart(tok);
    expect(res.released).toBe(0);

    const seats = await prisma.seat.findMany({
      where: { departureId, code: { in: codes } },
    });
    for (const s of seats) expect(s.status).toBe("KILITLI");
  });

  it("'Çıkar' ödeme bekleyen rezervasyonun koltuğunu ALMAZ", async () => {
    const { removeSeatFromCart } = await import("@/lib/cart");
    const { tok, departureId, codes } = await sepettenOdemeyeGec();

    const res = await removeSeatFromCart(tok, departureId, codes[0]);
    expect(res.ok).toBe(false);

    const seat = (await prisma.seat.findFirst({
      where: { departureId, code: codes[0] },
    }))!;
    expect(seat.status).toBe("KILITLI");
  });

  it("sepet süpürmesi rezervasyon koltuğunu erken boşaltmaz", async () => {
    const { releaseExpiredHolds } = await import("@/lib/booking");
    const { departureId, codes } = await sepettenOdemeyeGec();

    await releaseExpiredHolds();

    const seats = await prisma.seat.findMany({
      where: { departureId, code: { in: codes } },
    });
    for (const s of seats) expect(s.status).toBe("KILITLI");
  });
});

describe("releaseCheckoutToCart", () => {
  it("koltukları sepete geri alır ve rezervasyonu iptal eder", async () => {
    const { releaseCheckoutToCart, getCart } = await import("@/lib/cart");
    const { tok, bookingId, codes } = await sepettenOdemeyeGec();

    const res = await releaseCheckoutToCart(tok);
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.released).toBe(codes.length);

    const cart = await getCart(tok);
    expect(cart).not.toBeNull();
    expect(cart!.seats.map((s) => s.code)).toEqual(codes);

    const booking = (await prisma.booking.findUnique({ where: { id: bookingId } }))!;
    expect(booking.status).toBe("IPTAL");
  });

  it("koltuk arada BOŞ'a düşmez (geri alırken başkası kapamaz)", async () => {
    const { releaseCheckoutToCart } = await import("@/lib/cart");
    const { tok, departureId, codes } = await sepettenOdemeyeGec(["2A"]);

    await releaseCheckoutToCart(tok);

    const seat = (await prisma.seat.findFirst({
      where: { departureId, code: codes[0] },
    }))!;
    // Kilit hiç bırakılmadı: yalnız sahibi rezervasyondan sepete geçti.
    expect(seat.status).toBe("KILITLI");
    expect(seat.holdToken).toBe(tok);
    expect(seat.holdExpiresAt).not.toBeNull();
  });

  it("süreyi YENİLEMEZ: kalan pencere rezervasyondan devralınır", async () => {
    const { releaseCheckoutToCart, getPendingCheckout, getCart } = await import(
      "@/lib/cart"
    );
    const { tok, bookingId } = await sepettenOdemeyeGec();

    // Tutmanın bitişine 3 dakika kalmış olsun.
    const until = new Date(Date.now() + 3 * 60 * 1000);
    await prisma.booking.update({
      where: { id: bookingId },
      data: { holdExpiresAt: until },
    });
    const pending = await getPendingCheckout(tok);
    expect(pending!.expiresInSeconds).toBeLessThanOrEqual(180);

    await releaseCheckoutToCart(tok);

    const cart = await getCart(tok);
    // Sepete dönen koltuk 15 dakika DEĞİL, kalan 3 dakikayı taşır — aksi
    // halde müşteri ödemeye girip çıkarak koltuğu sınırsız tutabilirdi.
    expect(cart!.expiresInSeconds).toBeLessThanOrEqual(180);
    expect(cart!.expiresInSeconds).toBeGreaterThan(120);
  });

  it("geri alınan koltuklar YENİDEN rezervasyona dönüştürülebilir (akış ilerleyebilir)", async () => {
    const { releaseCheckoutToCart } = await import("@/lib/cart");
    const { createPendingBooking } = await import("@/lib/booking");
    const { tok, tourId, departureId, codes } = await sepettenOdemeyeGec(["2A"]);

    await releaseCheckoutToCart(tok);

    const res = await createPendingBooking({
      tourId,
      departureId,
      contactName: "Dönen Müşteri",
      contactPhone: "5551112233",
      contactEmail: `tekrar${++t}@example.com`,
      seatCodes: codes,
      passengers: [
        {
          firstName: "Ali",
          lastName: "Veli",
          gender: "E",
          idNumber: tc(++t * 41),
          seatCode: codes[0],
        },
      ],
      cartToken: tok,
    });
    expect(res.ok).toBe(true);
  });

  it("yarım kalmış ödeme yoksa hata döner", async () => {
    const { releaseCheckoutToCart } = await import("@/lib/cart");
    const res = await releaseCheckoutToCart(token());
    expect(res.ok).toBe(false);
  });

  it("koltuk bu arada başkasına gittiyse sepet boş kalır (hırsızlık yapılmaz)", async () => {
    const { releaseCheckoutToCart, addSeatToCart, getCart } = await import(
      "@/lib/cart"
    );
    const { tok, tourId, departureId, bookingId } = await sepettenOdemeyeGec(["2A"]);

    // Rezervasyonu iptal et ve koltuğu BAŞKA müşteriye ver.
    const { cancelBooking } = await import("@/lib/booking");
    await cancelBooking(bookingId);
    const rakip = token();
    expect(
      (await addSeatToCart(rakip, { tourId, departureId, code: "2A", gender: "K" })).ok
    ).toBe(true);

    // Artık yarım kalmış ödeme yok (rezervasyon IPTAL) — geri alma reddedilir
    // ve rakibin koltuğuna dokunulmaz.
    const res = await releaseCheckoutToCart(tok);
    expect(res.ok).toBe(false);
    expect(await getCart(tok)).toBeNull();

    const seat = (await prisma.seat.findFirst({
      where: { departureId, code: "2A" },
    }))!;
    expect(seat.holdToken).toBe(rakip);
  });
});

describe("satış sonrası sepet izi", () => {
  it("koltuk satıldığında holdToken temizlenir", async () => {
    const { markBookingPaid } = await import("@/lib/booking");
    const { bookingId, departureId, codes } = await sepettenOdemeyeGec(["2A"]);

    await markBookingPaid(bookingId, "test-ref-2", { notify: false });

    const seat = (await prisma.seat.findFirst({
      where: { departureId, code: codes[0] },
    }))!;
    expect(seat.status).toBe("SATILDI");
    expect(seat.holdToken).toBeNull();
  });
});
