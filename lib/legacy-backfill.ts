// Tahsilat sistemi ÖNCESİNDEN kalan kayıtları sisteme dahil etme göçleri.
//
// İki ayrı boşluk kapatılıyor:
//
// 1. DEFTERSİZ TAHSİLAT. Booking.paidAmount, tahsilat defteri (Collection)
//    gelmeden önce tek başına tutuluyordu; deploy-migrate'in 8. adımı da
//    geçmiş ODENDİ rezervasyonlarda paidAmount'ı totalAmount'a eşitliyor.
//    Sonuç: "2000 ödenmiş" görünen ama defterinde HİÇ satır olmayan
//    rezervasyonlar. paidAmount artık defterden TÜRETİLDİĞİ için
//    (lib/collections.ts syncPaidAmount) böyle bir kayda 500 TL tahsilat
//    girilince paidAmount 2000'den 500'e DÜŞÜYOR — ödenmiş rezervasyon
//    birden 1500 borçlu görünüyordu. Çözüm: mevcut tutar kadar tek bir
//    "açılış" satırı yazmak; defter ile önbellek tutarlı hâle gelir ve
//    sonraki kısmi tahsilatlar borcu doğru düşürür.
//
// 2. ÖN ÖDEMESİ KAPALI TURLAR. Tour.depositPercent şemaya 0 varsayılanıyla
//    eklendi; yalnız YENİ tur formu %25 öneriyor. Daha önce açılmış turlarda
//    0 kaldığı için müşteri "ön ödeme ile rezerve et" seçeneğini hiç
//    görmüyor ve o turda açık bakiye (borç) hiç oluşmuyordu.
//
// Her iki göç de İDEMPOTENT: tekrar çalıştırmak ikinci satır yazmaz, elle
// girilmiş tahsilatları ve turda elle ayarlanmış oranı bozmaz.
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { rawPrismaClient } from "@/lib/db";
import { DEFAULT_DEPOSIT_PERCENT } from "@/lib/shared";
import type { CollectionMethod } from "@/lib/collections";

// Açılış satırının notu. Panelde "bu para sistem öncesinde alınmış" diye
// ayırt edilebilsin diye sabit metin.
export const LEGACY_COLLECTION_NOTE = "Geçmiş kayıt (açılış) — tahsilat defteri öncesi";

export interface LedgerBackfillResult {
  // Açılış satırı yazılan rezervasyon sayısı.
  created: number;
  // Açılış satırı iyzico ödemesiyle eşlenenler (silinemez olur).
  linked: number;
  // Defteri zaten dolu olduğu için atlananlar.
  skipped: number;
  total: number;
}

// Booking.paymentMethod → Collection.method. Bilinmeyen değer ONLINE sayılır:
// geçmiş kayıtların çoğu karttan geçmiş satışlar.
function methodOf(paymentMethod: string | null | undefined): CollectionMethod {
  switch (paymentMethod) {
    case "NAKIT":
    case "HAVALE":
    case "KREDI_KARTI":
      return paymentMethod;
    default:
      return "ONLINE";
  }
}

// Defteri boş olan her rezervasyona mevcut paidAmount kadar açılış satırı yaz.
//
// FİLTRESİZ istemci kullanılır: çöp kutusundaki (deletedAt dolu) rezervasyonun
// da defteri tutarlı olmalı — 25 gün içinde geri yüklenebiliyor. Aynı sebeple
// SİLİNMİŞ tahsilat satırları da "defter dolu" sayılır, yoksa silinen satırın
// yerine ikinci bir açılış satırı yazılır ve para iki kez sayılırdı.
export async function backfillCollectionLedger(
  client?: PrismaClient
): Promise<LedgerBackfillResult> {
  const db = client ?? rawPrismaClient();
  const own = !client;

  try {
    const bookings = await db.booking.findMany({
      where: { paidAmount: { gt: 0 } },
      select: {
        id: true,
        paidAmount: true,
        paymentMethod: true,
        createdAt: true,
        collections: { select: { id: true } },
        payments: {
          where: { status: "BASARILI" },
          select: { id: true, paidAmount: true, amount: true },
        },
      },
    });

    const result: LedgerBackfillResult = {
      created: 0,
      linked: 0,
      skipped: 0,
      total: bookings.length,
    };

    for (const b of bookings) {
      if (b.collections.length > 0) {
        result.skipped++;
        continue;
      }

      // Tek ve tutarı eşleşen başarılı iyzico ödemesi varsa açılış satırı ona
      // bağlanır: hem "bu para nereden geldi" izi kalır hem de satır
      // silinemez olur (lib/collections.ts deleteCollection) — ödenmiş bir
      // rezervasyonun tahsilatı yanlışlıkla sıfırlanmasın.
      const candidates = b.payments.filter(
        (p) => (p.paidAmount ?? p.amount) === b.paidAmount
      );
      const link = candidates.length === 1 ? candidates[0] : null;

      // paymentId UNIQUE: aynı ödemeye başka bir rezervasyonun satırı
      // bağlıysa yazma çakışır. Böyle bir durumda bağlantısız yazmak
      // doğrusu — para yine deftere girer.
      try {
        await db.collection.create({
          data: {
            bookingId: b.id,
            amount: b.paidAmount,
            method: methodOf(b.paymentMethod),
            note: LEGACY_COLLECTION_NOTE,
            paymentId: link?.id ?? null,
            // Satırın tarihi rezervasyonun tarihi: tahsilat geçmişi
            // kronolojik okunabilsin, göç gününe yığılmasın.
            createdAt: b.createdAt,
          },
        });
        result.created++;
        if (link) result.linked++;
      } catch {
        await db.collection.create({
          data: {
            bookingId: b.id,
            amount: b.paidAmount,
            method: methodOf(b.paymentMethod),
            note: LEGACY_COLLECTION_NOTE,
            paymentId: null,
            createdAt: b.createdAt,
          },
        });
        result.created++;
      }
    }

    return result;
  } finally {
    if (own) await db.$disconnect();
  }
}

export interface DepositBackfillResult {
  updated: number;
  percent: number;
}

// Ön ödemesi kapalı (depositPercent = 0) turlara varsayılan oranı yaz.
//
// Yalnız 0 olanlara dokunur: bir turda oran elle 10'a çekilmişse göç onu
// 25'e çıkarmaz.
export async function backfillTourDeposit(
  percent: number = DEFAULT_DEPOSIT_PERCENT,
  client?: PrismaClient
): Promise<DepositBackfillResult> {
  const safe = Math.min(100, Math.max(1, Math.round(percent)));
  const db = client ?? rawPrismaClient();
  const own = !client;

  try {
    const res = await db.tour.updateMany({
      where: { depositPercent: 0 },
      data: { depositPercent: safe },
    });
    return { updated: res.count, percent: safe };
  } finally {
    if (own) await db.$disconnect();
  }
}
