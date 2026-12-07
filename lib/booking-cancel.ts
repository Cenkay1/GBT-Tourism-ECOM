// Kısmi iptal — çok kişilik bir rezervasyondan YOLCU ÇIKARMA.
//
// İhtiyaç: 6 kişilik bir kayıtta 3 kişi vazgeçtiğinde tek yol, kaydı tamamen
// silip 3 kişilik yenisini açmaktı. Bu sırada rezervasyon numarası, ödeme
// geçmişi, tahsilat defteri ve devir kayıtları kayboluyordu; müşteriye giden
// e-postalardaki bağlantılar da ölüyordu.
//
// Ne yapılır:
//   • Çıkarılan yolcuların koltukları SATIŞA AÇILIR (BOS).
//   • Toplam tutar, çıkarılan kişi payı kadar DÜŞER.
//   • Yolcu satırları silinir; kim/neden/ne zaman bilgisi
//     BookingCancellation'a kopyalanır (bkz. prisma/schema.prisma).
//
// Ne YAPILMAZ — bilinçli karar:
//   • Para İADE EDİLMEZ ve tahsilat defterine dokunulmaz. Tahsil edilen tutar
//     olduğu gibi kalır; toplam düştüğü için fazla tahsilat panelde "iade
//     edilecek" olarak görünür (bkz. refundDueOf). Parayı nasıl geri
//     vereceğine görevli karar verir — iyzico iadesi, elden ödeme ya da
//     bir sonraki turda mahsup.
//   • İptal kesintisi uygulanmaz.
import { prisma } from "@/lib/db";

// Rezervasyonun kişi başı payı. lib/transfer.ts ile AYNI kural: devirde ve
// kısmi iptalde aynı yolcunun payı farklı çıkmamalı.
export function shareOf(totalAmount: number, passengerCount: number): number {
  if (passengerCount <= 0) return 0;
  return Math.round(totalAmount / passengerCount);
}

// Fazla tahsilat: toplam düştüğü için müşteride kalan alacak.
//
// balanceOf bunun tersini (eksik tahsilat) veriyor ve negatifi 0'a kırpıyor;
// kırpma doğru çünkü "eksi borç" diye bir şey yok — fazlalık AYRI bir kavram,
// bu yüzden ayrı fonksiyon.
export function refundDueOf(totalAmount: number, paidAmount: number): number {
  return Math.max(0, (paidAmount || 0) - (totalAmount || 0));
}

export interface CancelPassengersInput {
  bookingId: string;
  passengerIds: string[];
  reason: string;
  actor?: "ADMIN" | "MUSTERI";
}

export type CancelPassengersResult =
  | {
      ok: true;
      removed: number;
      newTotal: number;
      // Çıkarma sonrası fazla tahsil edilmiş tutar (iade edilecek).
      refundDue: number;
      // Konaklamalı turda oda dağılımı elle gözden geçirilmeli.
      roomsNeedReview: boolean;
    }
  | { ok: false; error: string };

export async function cancelPassengers(
  input: CancelPassengersInput
): Promise<CancelPassengersResult> {
  const reason = input.reason.trim();
  if (!reason) return { ok: false, error: "İptal nedeni yazılmalı." };

  const ids = [...new Set(input.passengerIds.filter(Boolean))];
  if (ids.length === 0)
    return { ok: false, error: "Çıkarılacak yolcu seçilmedi." };

  const booking = await prisma.booking.findUnique({
    where: { id: input.bookingId },
    include: {
      passengers: true,
      tour: { select: { hasAccommodation: true } },
    },
  });
  if (!booking) return { ok: false, error: "Rezervasyon bulunamadı." };

  if (booking.status !== "ODENDI" && booking.status !== "BEKLIYOR")
    return {
      ok: false,
      error:
        "Bu rezervasyon iptal edilmiş ya da süresi dolmuş; yolcu çıkarılamaz.",
    };

  // Seçilen yolcular GERÇEKTEN bu rezervasyonda mı? Başka rezervasyonun
  // yolcusunu buradan silmek mümkün olmamalı.
  const secilen = booking.passengers.filter((p) => ids.includes(p.id));
  if (secilen.length !== ids.length)
    return {
      ok: false,
      error: "Seçilen yolculardan bazıları bu rezervasyona ait değil.",
    };

  // Son yolcuyu da çıkarmak rezervasyonu "0 kişilik" bırakırdı: koltuksuz,
  // tutarsız ama hâlâ geçerli görünen bir kayıt. Tamamını iptal etmenin
  // kendi akışı var (iptal nedeni, bildirim, puan geri alma).
  if (secilen.length >= booking.passengers.length)
    return {
      ok: false,
      error:
        "Tüm yolcular çıkarılamaz. Rezervasyonun tamamını iptal etmek için \"İptal et\" düğmesini kullanın.",
    };

  // Kişi payı ÇIKARMADAN ÖNCEKİ yolcu sayısına göre hesaplanır.
  const pay = shareOf(booking.totalAmount, booking.passengers.length);
  const dusulecek = pay * secilen.length;
  const newTotal = Math.max(0, booking.totalAmount - dusulecek);
  const kalanSayi = booking.passengers.length - secilen.length;

  // Fatura hangi yolcuya kesilecek bilgisi 0 tabanlı SIRA tutuyor; yolcu
  // silinince sıra kayar. Çıkarılan yolcuyu ya da kaymış bir sırayı
  // göstermemesi için yeniden hesaplanıyor.
  const kalanlar = booking.passengers.filter((p) => !ids.includes(p.id));
  const eskiFaturaYolcu = booking.invoicePassengerIndex ?? 0;
  const faturaYolcuId = booking.passengers[eskiFaturaYolcu]?.id;
  const yeniFaturaIndex = Math.max(
    0,
    kalanlar.findIndex((p) => p.id === faturaYolcuId)
  );

  const seatCodes = secilen
    .map((p) => p.seatCode)
    .filter((c): c is string => !!c);

  await prisma.$transaction(async (tx) => {
    // 1. Denetim kaydı — yolcu satırı silinmeden ÖNCE kopyalanır.
    for (const p of secilen) {
      await tx.bookingCancellation.create({
        data: {
          bookingId: booking.id,
          firstName: p.firstName,
          lastName: p.lastName,
          idNumber: p.idNumber,
          seatCode: p.seatCode,
          amount: pay,
          reason,
          actor: input.actor ?? "ADMIN",
        },
      });
    }

    // 2. Yolcu satırlarını sil.
    await tx.passenger.deleteMany({ where: { id: { in: ids } } });

    // 3. Koltukları satışa aç. Yalnız BU seferin koltukları: aynı kod başka
    //    seferde başka müşteride olabilir.
    if (seatCodes.length > 0) {
      await tx.seat.updateMany({
        where: {
          tourId: booking.tourId,
          departureId: booking.departureId,
          code: { in: seatCodes },
        },
        data: {
          status: "BOS",
          gender: null,
          holdToken: null,
          holdExpiresAt: null,
        },
      });
    }

    // 4. Tutar ve kişi sayısı. paidAmount'a DOKUNULMAZ — tahsil edilen para
    //    gerçekten kasaya girdi; fazlalık "iade edilecek" olarak görünür.
    await tx.booking.update({
      where: { id: booking.id },
      data: {
        totalAmount: newTotal,
        quantity: kalanSayi,
        invoicePassengerIndex: yeniFaturaIndex,
      },
    });
  });

  return {
    ok: true,
    removed: secilen.length,
    newTotal,
    refundDue: refundDueOf(newTotal, booking.paidAmount),
    // Oda dağılımı (rooms) kişi sayısına göre kurulmuştu; kişi çıkınca
    // yeniden düzenlenmesi gerekebilir. Otomatik yeniden dağıtmıyoruz:
    // hangi odanın boşalacağı acentenin kararı.
    roomsNeedReview: Boolean(booking.tour.hasAccommodation && booking.rooms),
  };
}

// Rezervasyondan çıkarılmış yolcuların listesi (detay sayfasında gösterilir).
export async function listCancellations(bookingId: string) {
  return prisma.bookingCancellation.findMany({
    where: { bookingId },
    orderBy: { createdAt: "desc" },
  });
}
