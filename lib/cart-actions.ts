"use server";

// Sepet server action'ları ve sepet kimliği (çerez) yönetimi.
//
// İş mantığı lib/cart.ts'te; burada yalnız çerez okuma/yazma, önbellek
// tazeleme ve form dönüşleri var.
import { cookies, headers } from "next/headers";
import { randomBytes } from "node:crypto";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import { clientIpFrom } from "@/lib/consent";
import {
  addSeatToCart,
  removeSeatFromCart,
  clearCart,
  getCart,
  getPendingCheckout,
  releaseCheckoutToCart,
  type CartView,
  type PendingCheckoutView,
} from "@/lib/cart";
import type { Gender } from "@/lib/shared";

const COOKIE = "gbt_sepet";
const COOKIE_MAX_AGE = 60 * 60 * 24; // 1 gün

// Mevcut sepet anahtarı — YOKSA oluşturmaz (okuma yollarında kullanılır).
async function readCartToken(): Promise<string | null> {
  const jar = await cookies();
  return jar.get(COOKIE)?.value ?? null;
}

// Sepet anahtarı; yoksa üretip çereze yazar. Yalnız YAZMA işlemlerinde
// çağrılır — her sayfa görüntülemede çerez basmak gereksiz.
async function ensureCartToken(): Promise<string> {
  const jar = await cookies();
  const existing = jar.get(COOKIE)?.value;
  if (existing) return existing;

  const token = randomBytes(24).toString("base64url");
  jar.set(COOKIE, token, {
    httpOnly: true, // JS okumasın: sepet anahtarı başkasının koltuğunu almaya yarar
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: COOKIE_MAX_AGE,
  });
  return token;
}

export type CartActionResult =
  | { ok: true; cart: CartView | null }
  | { ok: false; error: string; cart: CartView | null };

function revalidateCartTargets() {
  // Koltuk durumu değişti: tur sayfaları ve ana sayfa tazelenmeli.
  revalidatePath("/turlar", "layout");
  revalidatePath("/");
}

export async function addToCartAction(input: {
  tourId: string;
  departureId: string;
  seats: { code: string; gender: Gender }[];
}): Promise<CartActionResult> {
  const token = await ensureCartToken();

  // Koltuklar tek tek eklenir; biri reddedilirse sebebi döner ama ÖNCEKİLER
  // sepette kalır — müşteri 4 koltuktan 3'ünü almışsa hepsini kaybetmesin.
  for (const s of input.seats) {
    const res = await addSeatToCart(token, {
      tourId: input.tourId,
      departureId: input.departureId,
      code: s.code,
      gender: s.gender,
    });
    if (!res.ok) {
      revalidateCartTargets();
      return { ok: false, error: res.error, cart: await getCart(token) };
    }
  }

  revalidateCartTargets();
  return { ok: true, cart: await getCart(token) };
}

export async function removeFromCartAction(
  departureId: string,
  code: string
): Promise<CartActionResult> {
  const token = await readCartToken();
  if (!token) return { ok: false, error: "Sepet bulunamadı.", cart: null };

  const res = await removeSeatFromCart(token, departureId, code);
  revalidateCartTargets();
  const cart = await getCart(token);
  if (!res.ok) return { ok: false, error: res.error, cart };
  return { ok: true, cart };
}

export async function clearCartAction(): Promise<CartActionResult> {
  const token = await readCartToken();
  if (!token) return { ok: true, cart: null };
  await clearCart(token);
  revalidateCartTargets();
  return { ok: true, cart: null };
}

// Başlıktaki sepet paneli ve koltuk şeması bunu okuyor.
export async function getCartAction(): Promise<CartView | null> {
  const token = await readCartToken();
  if (!token) return null;
  return getCart(token);
}

// Sunucu bileşenleri için (layout/sayfa) — action değil, düz okuma.
export async function readCart(): Promise<CartView | null> {
  return getCartAction();
}

// Checkout akışı sepet anahtarını createPendingBooking'e geçirmek zorunda.
export async function currentCartToken(): Promise<string | null> {
  return readCartToken();
}

// --- Yarım kalmış ödeme -----------------------------------------------------

// Sunucu bileşenleri için düz okuma: bu tarayıcının ödemesi yarım kalmış
// rezervasyonu var mı?
export async function readPendingCheckout(): Promise<PendingCheckoutView | null> {
  const token = await readCartToken();
  if (!token) return null;
  return getPendingCheckout(token);
}

// Koltukları sepete geri al: yarım kalmış rezervasyon iptal edilir, koltuklar
// KALAN süreyle sepete döner (süre yenilenmez — bkz. releaseCheckoutToCart).
export async function returnPendingToCartAction(): Promise<CartActionResult> {
  const token = await readCartToken();
  if (!token) return { ok: false, error: "Sepet bulunamadı.", cart: null };

  const res = await releaseCheckoutToCart(token);
  revalidateCartTargets();
  const cart = await getCart(token);
  if (!res.ok) return { ok: false, error: res.error, cart };
  if (res.released === 0)
    return {
      ok: false,
      error:
        "Koltuklarınız bu arada satışa açılmış ve alınmış. Lütfen koltuk şemasından yeniden seçin.",
      cart,
    };
  return { ok: true, cart };
}

// Ödemeye kaldığı yerden devam et: aynı rezervasyon için yeni bir iyzico
// oturumu açılır (checkout token'ları kısa ömürlü, eskisi tekrar kullanılamaz)
// ve müşteri ödeme sayfasına yönlendirilir.
export async function resumeCheckoutAction(): Promise<{ error: string } | never> {
  const token = await readCartToken();
  if (!token) return { error: "Sepet bulunamadı." };

  const pending = await getPendingCheckout(token);
  if (!pending) return { error: "Yarım kalmış bir ödemeniz yok." };

  const booking = await prisma.booking.findUnique({
    where: { id: pending.bookingId },
    select: {
      contactName: true,
      contactEmail: true,
      contactPhone: true,
      tour: { select: { title: true, currency: true } },
    },
  });
  if (!booking) return { error: "Rezervasyon bulunamadı." };

  const h = await headers();
  const proto = h.get("x-forwarded-proto") ?? "http";
  const host = h.get("host") ?? "localhost:3000";

  // 3D Secure ekranında süre dolmasın: checkout akışıyla aynı uzatma.
  const { extendHoldForPayment } = await import("@/lib/booking");
  await extendHoldForPayment(pending.bookingId).catch(() => {});

  let redirectUrl: string;
  try {
    const { startPayment } = await import("@/lib/payment");
    ({ redirectUrl } = await startPayment({
      bookingId: pending.bookingId,
      amount: pending.dueNow,
      currency: booking.tour.currency,
      contactName: booking.contactName,
      contactEmail: booking.contactEmail,
      contactPhone: booking.contactPhone,
      ip: clientIpFrom(h) ?? undefined,
      tourTitle: booking.tour.title,
      baseUrl: `${proto}://${host}`,
    }));
  } catch (error) {
    console.error("[sepet: ödemeye devam başlatılamadı]", {
      bookingId: pending.bookingId,
      error,
    });
    return {
      error:
        "Ödeme başlatılamadı. Koltuklarınız hâlâ sizde; lütfen tekrar deneyin.",
    };
  }

  redirect(redirectUrl);
}
