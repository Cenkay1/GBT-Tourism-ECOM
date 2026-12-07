"use server";

// Rezervasyon bilgisi düzeltme action'ları (admin paneli).
//
// İş mantığı lib/booking-edit.ts'te; burada yalnız yetki kontrolü, form
// okuma, önbellek tazeleme ve FormState dönüşümü var (lib/seat-board-actions.ts
// deseni — yeni konu lib/admin-actions.ts'e değil kendi dosyasına yazılıyor).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getSessionEmail } from "@/lib/auth";
import { prisma } from "@/lib/db";
import {
  updateBookingContact,
  updatePassengerInfo,
  type PassengerEditInput,
} from "@/lib/booking-edit";
import type { FormState } from "@/lib/form-state";
import type { Gender } from "@/lib/shared";

async function requireAdmin() {
  const email = await getSessionEmail();
  if (!email) redirect("/admin/login");
}

function s(fd: FormData, k: string): string {
  return (fd.get(k) as string | null)?.trim() ?? "";
}

// Düzeltme görünen her yerde yansımalı: rezervasyon detayı ve listesi, koltuk
// tahtası (yolcu adı ve cinsiyeti orada da yazıyor), müşterinin kendi paneli.
function revalidateBookingViews(bookingId: string, tourId?: string) {
  revalidatePath(`/admin/rezervasyonlar/${bookingId}`);
  revalidatePath("/admin/rezervasyonlar");
  if (tourId) revalidatePath(`/admin/turlar/${tourId}/koltuklar`);
  revalidatePath("/hesabim", "layout");
  revalidatePath("/turlar", "layout");
}

export async function updateBookingContactAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const bookingId = s(fd, "bookingId");
  if (!bookingId) return { ok: false, error: "Rezervasyon bulunamadı." };

  const res = await updateBookingContact(bookingId, {
    contactName: s(fd, "contactName"),
    contactPhone: s(fd, "contactPhone"),
    contactEmail: s(fd, "contactEmail"),
  });
  if (!res.ok) return { ok: false, error: res.error };

  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: { tourId: true },
  });
  revalidateBookingViews(bookingId, booking?.tourId);
  return { ok: true, message: res.message };
}

export async function updatePassengerInfoAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const passengerId = s(fd, "passengerId");
  if (!passengerId) return { ok: false, error: "Yolcu bulunamadı." };

  const genderRaw = s(fd, "gender");
  const input: PassengerEditInput = {
    firstName: s(fd, "firstName"),
    lastName: s(fd, "lastName"),
    idNumber: s(fd, "idNumber"),
    gender: (genderRaw === "E" || genderRaw === "K" ? genderRaw : "") as Gender | "",
    birthDate: s(fd, "birthDate") || null,
    nationality: s(fd, "nationality") === "FOREIGN" ? "FOREIGN" : "TC",
    country: s(fd, "country") || null,
  };

  const res = await updatePassengerInfo(passengerId, input);
  if (!res.ok) return { ok: false, error: res.error };

  const passenger = await prisma.passenger.findUnique({
    where: { id: passengerId },
    select: { bookingId: true, booking: { select: { tourId: true } } },
  });
  if (passenger)
    revalidateBookingViews(passenger.bookingId, passenger.booking.tourId);
  return { ok: true, message: res.message };
}

// --- Kısmi iptal (rezervasyondan yolcu çıkarma) -----------------------------

// Seçilen yolcuları rezervasyondan çıkarır: koltukları satışa açılır, toplam
// tutar kişi payı kadar düşer, rezervasyonun kendisi DURUR.
//
// Para iade edilmez ve tahsilat defterine dokunulmaz — fazla tahsilat
// panelde "iade edilecek" olarak görünür (bkz. lib/booking-cancel.ts).
export async function cancelPassengersAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();

  const bookingId = s(fd, "bookingId");
  const reason = s(fd, "reason");
  const passengerIds = fd
    .getAll("passengerIds")
    .map((v) => String(v))
    .filter(Boolean);

  const { cancelPassengers } = await import("@/lib/booking-cancel");
  const res = await cancelPassengers({ bookingId, passengerIds, reason });
  if (!res.ok) return { ok: false, error: res.error };

  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: { tourId: true, tour: { select: { currency: true } } },
  });
  revalidateBookingViews(bookingId, booking?.tourId);

  const para = (n: number) =>
    `${n.toLocaleString("tr-TR")} ${booking?.tour.currency === "EUR" ? "€" : booking?.tour.currency === "USD" ? "$" : "₺"}`;

  let message = `${res.removed} yolcu rezervasyondan çıkarıldı. Koltukları satışa açıldı; yeni toplam ${para(res.newTotal)}.`;
  if (res.refundDue > 0)
    message += ` Fazla tahsilat: ${para(res.refundDue)} — iade edilmesi gerekiyor.`;
  if (res.roomsNeedReview)
    message += " Konaklamalı tur: oda dağılımını gözden geçirin.";

  return { ok: true, message };
}
