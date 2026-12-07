// Tahsilat denetimi — "ödendi görünüyor ama parası gerçekten geldi mi?"
//
// Neden gerekti: deploy-migrate'in (artık kaldırılmış) 8. adımı her dağıtımda
//   UPDATE Booking SET paidAmount = totalAmount WHERE status='ODENDI' AND paidAmount=0
// çalıştırıyordu. "ODENDI" durumu paranın tahsil edildiğini GÖSTERMEZ: elden
// satışta görevli "şimdi alınan tutar" alanına 0 yazdığında rezervasyon açık
// bakiyeyle açılır ama durumu yine ODENDI olur. Göç bu kayıtları "tamamı
// ödendi" yapıyordu; açılış göçü de yanlış tutarı deftere yazdı.
//
// Sınıflandırma ve düzeltme AYNI kuralı kullansın diye burada duruyor:
// scripts/tahsilat-denetimi.ts raporlar, scripts/tahsilat-duzelt.ts düzeltir.
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { LEGACY_COLLECTION_NOTE } from "@/lib/legacy-backfill";

export type Kanit = "KANITLI" | "SUPHELI" | "ELDEN" | "KANITSIZ";

export interface DenetimSatiri {
  id: string;
  contactName: string;
  tourTitle: string;
  status: string;
  paymentMethod: string;
  createdAt: Date;
  totalAmount: number;
  paidAmount: number;
  kanit: Kanit;
  odenenOnline: number;
  elleGirilen: number;
  // Açılış satırı — silinirse paidAmount 0'a döner. iyzico ödemesine bağlıysa
  // silinemez (gerçek para hareketi).
  acilisSatiriId: string | null;
  acilisSatiriTutar: number;
  acilisSatiriKilitli: boolean;
}

export interface DenetimSonucu {
  // Defterin GERÇEKTEN yazılmaya başladığı an (açılış göçü satırları hariç).
  defterBasi: Date | null;
  satirlar: DenetimSatiri[];
}

// Tahsilatı olduğu görünen rezervasyonları kanıtına göre sınıflandır.
//
// Ayrım kuralı — "nakit satış, defterde satır yok" İKİ ayrı şey olabilir:
//   (a) defter henüz yoktu, para gerçekten alınmış olabilir  → ELDEN
//   (b) defter çalışıyordu ama tahsilat girilmedi, tutarı göç şişirdi → SUPHELI
// Rezervasyonun tarihi defterin ilk gerçek satırından SONRAYSA (b) geçerlidir:
// o tarihte gerçekten tahsilat girilse deftere düşerdi.
export async function denetle(db: PrismaClient): Promise<DenetimSonucu> {
  const ilkGercek = await db.collection.findFirst({
    where: { note: { not: LEGACY_COLLECTION_NOTE } },
    orderBy: { createdAt: "asc" },
    select: { createdAt: true },
  });
  const defterBasi = ilkGercek?.createdAt ?? null;

  const bookings = await db.booking.findMany({
    where: { paidAmount: { gt: 0 }, deletedAt: null },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      status: true,
      paymentMethod: true,
      totalAmount: true,
      paidAmount: true,
      contactName: true,
      createdAt: true,
      tour: { select: { title: true } },
      payments: { select: { status: true, paidAmount: true, amount: true } },
      collections: {
        where: { deletedAt: null },
        select: { id: true, amount: true, note: true, paymentId: true },
      },
    },
  });

  const satirlar: DenetimSatiri[] = bookings.map((b) => {
    const basarili = b.payments.filter((p) => p.status === "BASARILI");
    const odenenOnline = basarili.reduce(
      (t, p) => t + (p.paidAmount ?? p.amount),
      0
    );
    // Açılış satırı dışındaki kayıtlar: görevlinin BİLİNÇLİ olarak girdiği
    // tahsilatlar — paranın gerçekten alındığının kanıtı.
    const elleGirilen = b.collections
      .filter((c) => c.note !== LEGACY_COLLECTION_NOTE)
      .reduce((t, c) => t + c.amount, 0);
    const acilis = b.collections.find((c) => c.note === LEGACY_COLLECTION_NOTE);

    const elden =
      b.paymentMethod === "NAKIT" ||
      b.paymentMethod === "HAVALE" ||
      b.paymentMethod === "KREDI_KARTI";

    let kanit: Kanit;
    if (basarili.length > 0 || elleGirilen > 0) kanit = "KANITLI";
    else if (defterBasi && b.createdAt >= defterBasi) kanit = "SUPHELI";
    else if (elden) kanit = "ELDEN";
    else kanit = "KANITSIZ";

    return {
      id: b.id,
      contactName: b.contactName,
      tourTitle: b.tour.title,
      status: b.status,
      paymentMethod: b.paymentMethod,
      createdAt: b.createdAt,
      totalAmount: b.totalAmount,
      paidAmount: b.paidAmount,
      kanit,
      odenenOnline,
      elleGirilen,
      acilisSatiriId: acilis?.id ?? null,
      acilisSatiriTutar: acilis?.amount ?? 0,
      acilisSatiriKilitli: Boolean(acilis?.paymentId),
    };
  });

  return { defterBasi, satirlar };
}
