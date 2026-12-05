import Link from "next/link";
import { notFound } from "next/navigation";
import { currentCartToken, readCart } from "@/lib/cart-actions";
import { getTourBySlug, formatPrice, formatDateTime, resolveDeparture } from "@/lib/tours";
import { Gender } from "@/lib/shared";
import { submitCheckout } from "@/lib/checkout-actions";
import CheckoutForm from "@/components/CheckoutForm";
import { getCurrentUser } from "@/lib/session";
import { listSavedPassengers } from "@/lib/saved-passengers";
import { earnedFor } from "@/lib/loyalty";

export const dynamic = "force-dynamic";

export default async function CheckoutPage({
  searchParams,
}: {
  searchParams: Promise<{
    tur?: string;
    koltuklar?: string;
    adet?: string;
    durak?: string;
    sefer?: string;
    odalar?: string;
  }>;
}) {
  const { tur, koltuklar, adet, durak, sefer, odalar } = await searchParams;
  if (!tur) notFound();
  // Sepet anahtarı olmadan müşterinin KENDİ tuttuğu koltuklar "satılmış"
  // görünür ve aşağıdaki çakışma kontrolü devam etmeyi engeller.
  const cartToken = await currentCartToken();
  const tour = await getTourBySlug(tur, cartToken);
  if (!tour) notFound();

  // Sepetteki kilidin bitiş anı — formda CANLI geri sayım için. Müşteri
  // yolcu bilgilerini doldururken kaç dakikası kaldığını görmeli.
  const cart = await readCart();

  // Satın alınan sefer: koltuk durumu, kalkış tarihi ve kontenjan buradan gelir.
  const departure = resolveDeparture(tour, sefer);
  if (!departure) {
    return <InvalidState slug={tour.slug} message="Bu tur için satışa açık sefer bulunmuyor." />;
  }
  if (departure.status !== "AKTIF") {
    return <InvalidState slug={tour.slug} message="Seçtiğiniz sefer satışa kapatılmış." />;
  }

  // Biniş durağı (varsa) → kişi başı fiyat buradan belirlenir.
  const boardingStop = durak
    ? (tour.places ?? []).find((p) => p.id === durak && p.type === "BINIS")
    : undefined;
  const unitPrice = boardingStop?.price ?? tour.price;

  // "5A:E,5B:K" → [{code:"5A",gender:"E"}, ...]
  const seats =
    tour.bookingType === "KOLTUK" && koltuklar
      ? koltuklar
          .split(",")
          .map((part) => {
            const [code, g] = part.split(":");
            return { code: code?.trim(), gender: (g === "K" ? "K" : "E") as Gender };
          })
          .filter((s) => s.code)
      : [];
  const quantity =
    tour.bookingType === "KONTENJAN" ? Math.max(1, Number(adet) || 1) : seats.length;

  if (tour.bookingType === "KOLTUK" && seats.length === 0) {
    return <InvalidState slug={tour.slug} message="Koltuk seçimi bulunamadı." />;
  }

  // Seçilen koltuklardan biri bu arada dolduysa uyar.
  //
  // Müşterinin KENDİ sepetinde tuttuğu koltuklar çakışma DEĞİLDİR: onları
  // "Sepete Ekle" ile kendisi kilitledi (getTourBySlug sepet anahtarıyla
  // çağrıldığı için bunlar soldSeats'e girmiyor, myCartSeats'te duruyor).
  const taken = new Set(departure.soldSeats ?? []);
  const conflict = seats.filter((s) => taken.has(s.code));
  if (conflict.length > 0) {
    return (
      <InvalidState
        slug={tour.slug}
        message={`Şu koltuk(lar) az önce satıldı: ${conflict
          .map((s) => s.code)
          .join(", ")}. Lütfen tekrar seçin.`}
      />
    );
  }

  const count = tour.bookingType === "KOLTUK" ? seats.length : quantity;
  const total = unitPrice * count;

  // Giriş yapan müşteri: iletişim alanlarını ön-doldur + kazanılacak puanı göster.
  const user = await getCurrentUser();
  // Hesabına kaydettiği kişiler — yolcu satırlarında listeden seçip
  // bilgileri otomatik doldurabilsin. Misafir alışverişinde boş dizi.
  const savedPassengers = user ? await listSavedPassengers(user.id) : [];
  const earnPoints = earnedFor(total);
  const selfParams = new URLSearchParams({ tur: tur! });
  if (koltuklar) selfParams.set("koltuklar", koltuklar);
  if (adet) selfParams.set("adet", adet);
  if (durak) selfParams.set("durak", durak);
  if (odalar) selfParams.set("odalar", odalar);
  selfParams.set("sefer", departure.id);
  const loginHref = `/giris?next=${encodeURIComponent(`/rezervasyon?${selfParams.toString()}`)}`;

  return (
    <div className="mx-auto max-w-5xl px-4 py-8">
      <nav className="mb-4 text-sm text-slate-500">
        <Link href={`/turlar/${tour.slug}`} className="hover:text-brand">
          ← {tour.title}
        </Link>
      </nav>
      <h1 className="text-2xl font-extrabold text-brand">Rezervasyon Bilgileri</h1>
      <p className="mt-1 text-sm text-slate-500">
        Lütfen yolcu ve iletişim bilgilerini eksiksiz doldurun.
      </p>

      <div className="mt-6">
        <CheckoutForm
          tour={{ id: tour.id, bookingType: tour.bookingType, category: tour.category }}
          seats={seats}
          quantity={quantity}
          action={submitCheckout}
          boardingPlaceId={boardingStop?.id}
          boardingLabel={
            boardingStop
              ? boardingStop.boardingTime
                ? `${boardingStop.name} · ${boardingStop.boardingTime}`
                : boardingStop.name
              : undefined
          }
          busLabel={departure.bus ? `${departure.bus.plate} plakalı otobüs` : undefined}
          departureId={departure.id}
          unitPrice={unitPrice}
          departureDate={departure.departureDate}
          singleSupplement={tour.singleSupplement ?? 2000}
          hasAccommodation={
            // Admin "Konaklamalı tur" işaretlediyse; eski turlarda otel kaydı da sayılır.
            Boolean(tour.hasAccommodation) || (tour.places ?? []).some((p) => p.type === "OTEL")
          }
          initialRooms={odalar}
          currency={tour.currency}
          depositPercent={tour.depositPercent ?? 0}
          balanceDueDays={tour.balanceDueDays ?? 5}
          savedPassengers={savedPassengers}
          holdExpiresAt={cart?.expiresAt ?? null}
          defaults={
            user
              ? {
                  contactName: user.name ?? undefined,
                  contactPhone: user.phone ?? undefined,
                  contactEmail: user.email,
                }
              : undefined
          }
          earnPoints={earnPoints}
          loggedIn={Boolean(user)}
          loginHref={loginHref}
          summary={{
            title: tour.title,
            destination: tour.destination,
            departureLabel: departure.returnDate
              ? `${formatDateTime(departure.departureDate)} → ${formatDateTime(departure.returnDate)}`
              : formatDateTime(departure.departureDate),
            priceLabel: formatPrice(unitPrice, tour.currency),
            totalLabel: formatPrice(total, tour.currency),
          }}
        />
      </div>
    </div>
  );
}

function InvalidState({ slug, message }: { slug: string; message: string }) {
  return (
    <div className="mx-auto max-w-lg px-4 py-16 text-center">
      <p className="text-lg font-semibold text-brand">{message}</p>
      <Link
        href={`/turlar/${slug}`}
        className="mt-4 inline-block rounded-lg bg-accent px-5 py-2.5 text-sm font-semibold text-white hover:bg-accent-dark"
      >
        Tura Geri Dön
      </Link>
    </div>
  );
}
