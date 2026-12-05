// Sepet — koltuk seçiminde başlayan 15 dakikalık tutma.
//
// Önceden tutma ÖDEME adımında başlıyordu: müşteri koltuk seçip forma geçerken
// koltuk hâlâ boştu ve başkası alabiliyordu. Artık "Sepete Ekle" denince
// koltuk anında kilitlenir ve geri sayım başlar.
//
// Kilit Seat satırının üzerinde durur (holdToken + holdExpiresAt). Ayrı bir
// SeatHold tablosu kurulmadı: Seat zaten @@unique([departureId, code])
// taşıyor, yani iki kişi aynı anda aynı koltuğa bastığında yarış koşulu
// mevcut kısıtla çözülüyor ve her koltuk okuması tek sorguda kalıyor.
//
// Sepet kimliği httpOnly çerezde (lib/cart-actions.ts); bu modül yalnız
// anahtarı alır, çerezi hiç bilmez — böylece testten doğrudan çağrılabiliyor.
import { prisma } from "@/lib/db";
import {
  HOLD_MINUTES,
  allowedGendersFor,
  genderBlockMessage,
  parseSeatMap,
  type Gender,
} from "@/lib/shared";

// Bir sepette en çok kaç koltuk olabilir (SeatMap'teki MAX_SEATS ile aynı).
export const MAX_CART_SEATS = 6;

export type CartResult = { ok: true } | { ok: false; error: string };

export interface CartSeat {
  code: string;
  gender: Gender | null;
}

export interface CartView {
  tourId: string;
  tourSlug: string;
  tourTitle: string;
  currency: string;
  departureId: string;
  departureDate: string; // ISO
  seats: CartSeat[];
  unitPrice: number;
  total: number;
  expiresAt: string; // ISO — sepetteki EN ERKEN biten kilit
  expiresInSeconds: number;
}

function holdUntil(): Date {
  return new Date(Date.now() + HOLD_MINUTES * 60 * 1000);
}

// Sepetin canlı (süresi dolmamış) koltuk satırları.
async function liveRows(cartToken: string) {
  if (!cartToken) return [];
  return prisma.seat.findMany({
    where: {
      holdToken: cartToken,
      status: "KILITLI",
      holdExpiresAt: { gt: new Date() },
    },
    orderBy: { code: "asc" },
  });
}

// Koltuğu sepete ekle (ya da süresini yenile).
//
// Atomiklik: tek updateMany, where koşulu "BOŞ ya da zaten benim" diyor.
// count === 0 ise koltuk başkasına gitmiş demektir — kontrol edip sonra
// yazmak yerine koşullu yazmak yarışı baştan engelliyor.
export async function addSeatToCart(
  cartToken: string,
  input: { tourId: string; departureId: string; code: string; gender: Gender }
): Promise<CartResult> {
  if (!cartToken) return { ok: false, error: "Sepet açılamadı. Sayfayı yenileyin." };
  if (input.gender !== "E" && input.gender !== "K")
    return { ok: false, error: "Yolcunun cinsiyetini seçin." };

  const departure = await prisma.tourDeparture.findFirst({
    where: { id: input.departureId, tourId: input.tourId },
    include: { tour: { select: { busId: true, seatLayout: true } } },
  });
  if (!departure) return { ok: false, error: "Sefer bulunamadı." };
  if (departure.status !== "AKTIF")
    return { ok: false, error: "Bu sefer satışa kapalı." };

  const mine = await liveRows(cartToken);
  const already = mine.find((s) => s.code === input.code && s.departureId === input.departureId);

  // Sepet tek seferin koltuklarını tutar: fiyat, tarih ve kontenjan sefere
  // bağlı, karışık sepet tek rezervasyona dönüşemez.
  const otherDeparture = mine.find((s) => s.departureId !== input.departureId);
  if (otherDeparture)
    return {
      ok: false,
      error:
        "Sepetinizde başka bir sefere ait koltuk var. Önce sepeti boşaltın ya da o seferle devam edin.",
    };

  if (!already && mine.length >= MAX_CART_SEATS)
    return { ok: false, error: `Sepete en fazla ${MAX_CART_SEATS} koltuk ekleyebilirsiniz.` };

  // Yan yana cinsiyet kuralı — koltuk şemasındakiyle AYNI fonksiyon, böylece
  // müşteri iki yerde birebir aynı mesajı görür. Kendi sepetimdeki koltuklar
  // kuralı bağlamaz (aynı rezervasyonda seyahat edenler serbest).
  const allSeats = await prisma.seat.findMany({
    where: { departureId: input.departureId },
    select: { code: true, gender: true, status: true, holdToken: true },
  });
  const takenGenders: Record<string, Gender> = {};
  for (const s of allSeats) {
    if ((s.status === "SATILDI" || s.status === "KILITLI") && (s.gender === "E" || s.gender === "K"))
      takenGenders[s.code] = s.gender;
  }
  const myCodes = new Set(mine.map((s) => s.code));
  const busId = departure.busId ?? departure.tour.busId;
  const bus = busId ? await prisma.bus.findUnique({ where: { id: busId } }) : null;
  const rule = allowedGendersFor(
    input.code,
    {
      seatMap: parseSeatMap(bus?.seatMap),
      layout: bus?.seatLayout ?? departure.tour.seatLayout ?? "2+2",
    },
    takenGenders,
    myCodes
  );
  const blocked = genderBlockMessage(input.code, input.gender, rule);
  if (blocked) return { ok: false, error: blocked };

  const res = await prisma.seat.updateMany({
    where: {
      departureId: input.departureId,
      code: input.code,
      // Boş koltuk ya da süresi geçmemiş BENİM kilidim. Başkasının kilidi ve
      // satılmış/bloke koltuk bu koşula girmez.
      OR: [
        { status: "BOS" },
        { status: "KILITLI", holdToken: cartToken, holdExpiresAt: { gt: new Date() } },
      ],
    },
    data: {
      status: "KILITLI",
      gender: input.gender,
      holdToken: cartToken,
      holdExpiresAt: holdUntil(),
    },
  });

  if (res.count === 0)
    return {
      ok: false,
      error: `${input.code} koltuğu az önce başka bir misafir tarafından alındı. Lütfen başka koltuk seçin.`,
    };

  return { ok: true };
}

export async function removeSeatFromCart(
  cartToken: string,
  departureId: string,
  code: string
): Promise<CartResult> {
  if (!cartToken) return { ok: false, error: "Sepet bulunamadı." };

  // Yalnız BENİM kilidim bırakılır: holdToken koşulu başka müşterinin
  // koltuğunu boşaltmayı engelliyor.
  //
  // holdExpiresAt dolu olmalı: koltuk bir rezervasyona geçtiğinde holdToken
  // KORUNUYOR (sahiplik kaybolmasın diye) ama holdExpiresAt boşalıyor. O
  // satıra buradan dokunulursa ödeme bekleyen rezervasyon koltuksuz kalırdı.
  // Rezervasyona geçmiş koltuğu bırakmanın yolu releaseCheckoutToCart /
  // cancelBooking.
  const res = await prisma.seat.updateMany({
    where: {
      departureId,
      code,
      status: "KILITLI",
      holdToken: cartToken,
      holdExpiresAt: { not: null },
    },
    data: { status: "BOS", gender: null, holdToken: null, holdExpiresAt: null },
  });
  if (res.count === 0)
    return { ok: false, error: "Bu koltuk sepetinizde değil." };
  return { ok: true };
}

// Sepeti boşalt. Rezervasyona geçmiş koltuklara DOKUNMAZ (bkz.
// removeSeatFromCart'taki holdExpiresAt notu) — "Sepeti boşalt" düğmesi ödeme
// bekleyen rezervasyonun koltuğunu elinden almasın.
export async function clearCart(cartToken: string): Promise<{ released: number }> {
  if (!cartToken) return { released: 0 };
  const res = await prisma.seat.updateMany({
    where: {
      holdToken: cartToken,
      status: "KILITLI",
      holdExpiresAt: { not: null },
    },
    data: { status: "BOS", gender: null, holdToken: null, holdExpiresAt: null },
  });
  return { released: res.count };
}

// Sepetin görünümü — başlıktaki sepet paneli ve koltuk şeması bunu okuyor.
export async function getCart(cartToken: string): Promise<CartView | null> {
  const rows = await liveRows(cartToken);
  if (rows.length === 0) return null;

  const departureId = rows[0].departureId;
  if (!departureId) return null;

  const departure = await prisma.tourDeparture.findUnique({
    where: { id: departureId },
    include: {
      tour: { select: { id: true, slug: true, title: true, price: true, currency: true } },
    },
  });
  if (!departure) return null;

  // Kalan süre: sepetteki EN ERKEN biten kilit. Müşteriye en kötü durumu
  // göstermek doğru olan — o an geldiğinde bir koltuk gerçekten gider.
  const earliest = rows.reduce<Date>(
    (min, r) => (r.holdExpiresAt && r.holdExpiresAt < min ? r.holdExpiresAt : min),
    rows[0].holdExpiresAt ?? new Date()
  );

  const unitPrice = departure.tour.price;
  return {
    tourId: departure.tour.id,
    tourSlug: departure.tour.slug,
    tourTitle: departure.tour.title,
    currency: departure.tour.currency,
    departureId,
    departureDate: departure.departureDate.toISOString(),
    seats: rows.map((r) => ({
      code: r.code,
      gender: r.gender === "E" || r.gender === "K" ? r.gender : null,
    })),
    unitPrice,
    total: rows.length * unitPrice,
    expiresAt: earliest.toISOString(),
    expiresInSeconds: Math.max(0, Math.floor((earliest.getTime() - Date.now()) / 1000)),
  };
}

// --- Yarım kalmış ödeme -----------------------------------------------------
//
// Müşteri formu doldurup ödemeye geçtiğinde koltuklar sepetten rezervasyona
// devrolur: Seat.holdExpiresAt boşalır, süre Booking.holdExpiresAt'tan okunur.
// Müşteri iyzico ekranından geri çıkarsa rezervasyon BEKLIYOR'da kalır ve
// koltuklar KILITLI durur.
//
// Önceden bu noktada koltuğun holdToken'ı da siliniyordu ve müşteri KENDİ
// koltuğunu tanıyamıyordu: sepet boş görünüyor, aynı koltuğu seçmeye
// çalıştığında "az önce başka bir misafir aldı" uyarısı alıyor ve 15 dakika
// beklemek zorunda kalıyordu. Artık holdToken korunduğu için dönen müşteri
// kendi yarım kalmış işlemini buluyor.

export interface PendingCheckoutView {
  bookingId: string;
  tourSlug: string;
  tourTitle: string;
  currency: string;
  departureId: string;
  departureDate: string; // ISO
  seats: CartSeat[];
  // Rezervasyonun toplamı ve bu adımda çekilecek tutar (kaporalı satışta
  // kapora, peşin satışta toplam).
  total: number;
  dueNow: number;
  expiresAt: string; // ISO — Booking.holdExpiresAt
  expiresInSeconds: number;
}

// Bu sepet anahtarına ait, ÖDEMESİ TAMAMLANMAMIŞ ve süresi dolmamış
// rezervasyon. Yoksa null.
export async function getPendingCheckout(
  cartToken: string
): Promise<PendingCheckoutView | null> {
  if (!cartToken) return null;

  const booking = await prisma.booking.findFirst({
    where: {
      cartToken,
      status: "BEKLIYOR",
      holdExpiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: "desc" },
    include: {
      passengers: { select: { seatCode: true, gender: true } },
      tour: { select: { slug: true, title: true, currency: true } },
      // Son ödeme denemesinin tutarı = bu adımda çekilecek para. Kaporalı
      // satışta rezervasyonun toplamından küçüktür, bu yüzden totalAmount
      // kullanılamaz.
      payments: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { amount: true },
      },
    },
  });
  if (!booking || !booking.departureId || !booking.holdExpiresAt) return null;

  const departure = await prisma.tourDeparture.findUnique({
    where: { id: booking.departureId },
    select: { departureDate: true },
  });
  if (!departure) return null;

  const seats: CartSeat[] = booking.passengers
    .filter((p) => !!p.seatCode)
    .map((p) => ({
      code: p.seatCode as string,
      gender: p.gender === "E" || p.gender === "K" ? (p.gender as Gender) : null,
    }))
    .sort((a, b) => a.code.localeCompare(b.code, "tr"));

  const expiresAt = booking.holdExpiresAt;
  return {
    bookingId: booking.id,
    tourSlug: booking.tour.slug,
    tourTitle: booking.tour.title,
    currency: booking.tour.currency,
    departureId: booking.departureId,
    departureDate: departure.departureDate.toISOString(),
    seats,
    total: booking.totalAmount,
    dueNow: booking.payments[0]?.amount ?? booking.totalAmount,
    expiresAt: expiresAt.toISOString(),
    expiresInSeconds: Math.max(
      0,
      Math.floor((expiresAt.getTime() - Date.now()) / 1000)
    ),
  };
}

export type ReleaseResult =
  | { ok: true; released: number }
  | { ok: false; error: string };

// Yarım kalmış ödemeyi iptal edip koltukları SEPETE geri koy.
//
// Süre YENİLENMEZ: kalan pencere rezervasyonun holdExpiresAt'ından devralınır.
// Yenilenseydi müşteri ödemeye girip çıkarak koltuğu sınırsız süre tutabilirdi.
//
// Koltuk arada BOŞ'a DÜŞMEZ. İptal edip sonra yeniden kilitlemek, aradaki
// milisaniyelerde koltuğun başka bir misafire gitmesine açık kapı bırakıyordu
// — müşteri kendi koltuğunu geri almaya çalışırken kaybedebilirdi. Bunun
// yerine koltuk tek koşullu yazımla sepete devrediliyor (holdToken zaten
// müşterinin, yalnız holdExpiresAt geri yazılıyor) ve rezervasyon koltuklara
// DOKUNULMADAN iptal ediliyor.
export async function releaseCheckoutToCart(
  cartToken: string
): Promise<ReleaseResult> {
  const pending = await getPendingCheckout(cartToken);
  if (!pending) return { ok: false, error: "Yarım kalmış bir ödemeniz yok." };

  const until = new Date(pending.expiresAt);
  const codes = pending.seats.map((s) => s.code);

  // 1. Koltukları sepete devret. Koşul "KİLİTLİ + benim + rezervasyon kilidi"
  //    diyor: başkasının koltuğu ya da zaten sepette olan bir satır bu
  //    yazımdan etkilenmez.
  const moved = codes.length
    ? await prisma.seat.updateMany({
        where: {
          departureId: pending.departureId,
          code: { in: codes },
          status: "KILITLI",
          holdToken: cartToken,
          holdExpiresAt: null,
        },
        data: { holdExpiresAt: until },
      })
    : { count: 0 };

  // 2. Rezervasyonu iptal et. cancelBooking KULLANILMAZ: o, koltukları BOŞ'a
  //    çeker ve sepete yeni devredilmiş kilidi hemen siler.
  await prisma.booking.update({
    where: { id: pending.bookingId },
    data: { status: "IPTAL" },
  });

  // Kupon geri açılır — müşteri ödemeden vazgeçmedi, adıma geri döndü.
  const booking = await prisma.booking.findUnique({
    where: { id: pending.bookingId },
    select: { couponId: true },
  });
  if (booking?.couponId) {
    try {
      const { releaseCoupon } = await import("@/lib/coupons");
      await releaseCoupon(booking.couponId);
    } catch (e) {
      console.error("[sepete geri alma: kupon geri açma hatası]", e);
    }
  }

  return { ok: true, released: moved.count };
}
