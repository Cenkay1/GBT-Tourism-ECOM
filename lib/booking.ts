import { randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { placePassengerInTx } from "@/lib/seat-board";
import { isValidIdDocumentName } from "@/lib/id-documents";
import type { ConsentRecord } from "@/lib/consent";
import { recordCollection, type CollectionMethod } from "@/lib/collections";
import {
  isValidId,
  isValidPhone,
  seatNeighbors,
  parseSeatMap,
  genderLabel,
  priceBooking,
  passengerBand,
  decodeRooms,
  roomsTotal,
  assignRooms,
  validateRooms,
  depositFor,
  depositAvailableFor,
  balanceOf,
  balanceDueDateFor,
  HOLD_MINUTES,
  PAYMENT_GRACE_MINUTES,
  type AgeBand,
  type RoomPlan,
  type PaymentPlan,
} from "@/lib/shared";

// Koltuk kilidi süresi lib/shared.ts'te tanımlı (istemci de yazıyor).
// Burada yeniden dışa aktarılıyor: mevcut çağıranlar bu modülden import ediyor.
//
// Süre kısa tutuluyor — kilit süresince koltuk başka müşteriye satılamaz, yani
// her dakika satış kaybı riski. Müşteri iyzico sayfasından vazgeçip dönerse
// koltuk süreyi beklemeden ANINDA bırakılır (bkz.
// app/api/odeme/iyzico/callback/route.ts); bu süre yalnız hiç geri dönmeyen
// (sekmeyi kapatan) müşteriler için geçerli üst sınırdır.
export { HOLD_MINUTES } from "@/lib/shared";

// Kalan ödeme bağlantısı anahtarı (bkz. Booking.balanceToken).
function newBalanceToken(): string {
  return randomBytes(24).toString("base64url");
}

// Açık bakiyesi olan bir rezervasyona son ödeme tarihi ve kalan ödeme
// bağlantısı tanımla (yoksa). Hem online ön ödemede hem elden kısmi
// tahsilatta çağrılır — iki akışın da aynı kurala tabi olması için.
export async function ensureBalanceSchedule(bookingId: string): Promise<void> {
  const b = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: {
      tour: { select: { balanceDueDays: true, departureDate: true } },
      departure: { select: { departureDate: true } },
    },
  });
  if (!b) return;
  if (balanceOf(b.totalAmount, b.paidAmount) <= 0) return;

  const departureDate = b.departure?.departureDate ?? b.tour.departureDate;
  await prisma.booking.update({
    where: { id: bookingId },
    data: {
      balanceDueAt:
        b.balanceDueAt ?? balanceDueDateFor(departureDate, b.tour.balanceDueDays),
      balanceToken: b.balanceToken ?? newBalanceToken(),
    },
  });
}

export interface PassengerInput {
  firstName: string;
  lastName: string;
  idNumber?: string;
  seatCode?: string;
  gender?: "E" | "K";
  birthDate?: string; // yyyy-mm-dd
  // ELDEN SATIŞ: görevli yolcunun yaşını belgeden bizzat doğruladı.
  // Online akışta indirim için kimlik görseli yüklenir (hasIdDocument);
  // gişede belge yükleme akışı yok ama görevli çocuğu ve kimliğini önünde
  // görüyor. Bu onay o yerine geçer ve yalnız allowPast/allowBlocked ile
  // gelen admin satışlarında dikkate alınır (bkz. ageDocVerified).
  ageDocumentVerified?: boolean;
  nationality?: "TC" | "FOREIGN";
  country?: string;
  roomIndex?: number; // konaklamalı turda yolcunun odası (0 tabanlı)
  idDocument?: string; // yaş doğrulama belgesi dosya adı (/api/kimlik'ten döner)
}

export interface CreateBookingInput {
  tourId: string;
  departureId?: string; // satın alınan sefer (yoksa en yakın AKTIF sefere düşer)
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  passengers: PassengerInput[];
  seatCodes?: string[]; // KOLTUK turları için
  quantity?: number; // KONTENJAN turları için
  boardingPlaceId?: string; // seçilen biniş durağı (fiyatı buradan belirlenir)
  allowBlocked?: boolean; // acente elden satışı: BLOKE koltuklar da satılabilir
  allowPast?: boolean; // acente elden satışı: tarihi geçmiş (arşiv) sefere de kayıt
  userId?: string; // giriş yapan müşteri (sadakat için; misafirde undefined)
  accommodationType?: "SINGLE" | "MULTI"; // eski akış: konaklamalı turda tek/çok kişi
  rooms?: string; // konaklamalı turda oda dağılımı, "2-1-0|1-0-1"
  // Satın alma öncesi alınan rızalar (KVKK + mesafeli satış). Doğrulaması
  // çağıran katmanda yapılır (lib/consent.ts checkConsent); burada yalnız
  // kayda geçer. Yoksa (eski akış / veri) null yazılır — uydurulmaz.
  consent?: ConsentRecord;
  // Fatura hangi yolcu adına kesilecek (0 tabanlı sıra). Yoksa ilk yolcu.
  invoicePassengerIndex?: number;
  // Ödeme planı: FULL = peşin, DEPOSIT = ön ödeme (kapora) ile rezerve.
  // DEPOSIT yalnız turun depositPercent'i 0'dan büyükse geçerlidir; değilse
  // sessizce peşine düşülür (istemciden gelen değer tek başına indirim/
  // erteleme hakkı doğurmaz).
  paymentPlan?: PaymentPlan;
  // Ödemede girilen indirim kuponu kodu. Doğrulama ve tutardan düşme
  // SUNUCUDA yapılır (bkz. applyCouponTo); istemciden gelen tutara güvenilmez.
  couponCode?: string;
  // Müşterinin sepet anahtarı (çerez). Verilirse koltuklar bu sepette
  // KİLİTLİ olabilir ve satılabilir sayılır; verilmezse yalnız BOŞ koltuk
  // satılır (elden satış bu yoldan geçiyor).
  cartToken?: string;
}

// Fatura hangi yolcu adına kesilecek: yalnız 0 ile yolcu sayısı arasında
// TAM SAYI bir sıra kabul edilir. Ondalık bir değer (örn. 0.5) SQLite'ta
// sessizce kırpılabilir ama Postgres'te Int sütununa yazılırken
// PrismaClientValidationError fırlatır — aralık kontrolü tek başına
// yetmez, tam sayı olduğu da burada doğrulanır.
function gecerliFaturaYolcuIndeksi(
  index: number | undefined,
  yolcuSayisi: number
): number | null {
  if (index === undefined) return null;
  if (!Number.isInteger(index)) return null;
  if (index < 0 || index >= yolcuSayisi) return null;
  return index;
}

// Eski "SINGLE / MULTI" alanı raporlarda kullanılıyor; oda dağılımı varsa
// tek kişilik oda olup olmadığına göre türetilir.
function accommodationTypeOf(
  legacy: "SINGLE" | "MULTI" | undefined,
  rooms: RoomPlan
): string | null {
  if (rooms.length === 0) return legacy ?? null;
  return rooms.some((n) => n === 1) ? "SINGLE" : "MULTI";
}

export type CreateResult =
  | {
      ok: true;
      bookingId: string;
      amount: number; // satışın TOPLAM tutarı
      dueNow: number; // şimdi tahsil edilecek tutar (ön ödemede kapora)
      balanceDueAt?: Date | null; // kalan ödemenin son tarihi (varsa)
    }
  | { ok: false; error: string };

// Süresi dolan tutmaları serbest bırak — İKİ tür kilit var:
//   1. SEPET kilidi: koltuk KILITLI, Seat.holdExpiresAt dolu, rezervasyon yok.
//      Müşteri koltuğu sepete attı ama rezervasyona dönüştürmedi.
//   2. REZERVASYON kilidi: koltuk KILITLI, Seat.holdExpiresAt NULL; süre
//      Booking.holdExpiresAt'ta. Müşteri formu doldurdu ama ödemedi.
//
// Ayrımın tek işareti Seat.holdExpiresAt: dolu olan satır sepete, null olan
// rezervasyona ait. Sepet süpürmesi yalnız dolu satırlara dokunur — aksi
// halde ödeme bekleyen rezervasyonların koltukları da boşalırdı.
export async function releaseExpiredHolds(): Promise<void> {
  const now = new Date();

  // 1. Süresi dolmuş SEPET kilitleri.
  await prisma.seat.updateMany({
    where: { status: "KILITLI", holdExpiresAt: { lt: now } },
    data: { status: "BOS", gender: null, holdToken: null, holdExpiresAt: null },
  });
  const expired = await prisma.booking.findMany({
    where: { status: "BEKLIYOR", holdExpiresAt: { lt: now } },
    include: { passengers: true, tour: { select: { id: true } } },
  });
  for (const b of expired) {
    // Ödenmeden süresi dolan rezervasyonun kuponu geri açılır.
    if (b.couponId) {
      try {
        const { releaseCoupon } = await import("@/lib/coupons");
        await releaseCoupon(b.couponId);
      } catch (e) {
        console.error("[Süre dolumu: kupon geri açma hatası]", e);
      }
    }

    const seatCodes = b.passengers
      .map((p) => p.seatCode)
      .filter((c): c is string => !!c);
    await prisma.$transaction([
      prisma.booking.update({
        where: { id: b.id },
        data: { status: "SURE_DOLDU" },
      }),
      ...(seatCodes.length
        ? [
            prisma.seat.updateMany({
              // Koltuklar sefer bazlı: yalnız bu seferin koltukları serbest bırakılır.
              where: {
                tourId: b.tourId,
                ...(b.departureId ? { departureId: b.departureId } : {}),
                code: { in: seatCodes },
                status: "KILITLI",
              },
              // holdToken da silinir: koltuk artık satışta, eski müşterinin
              // sepet anahtarı üzerinde kalmamalı.
              data: { status: "BOS", gender: null, holdToken: null, holdExpiresAt: null },
            }),
          ]
        : []),
    ]);
  }
}

// Rezervasyon oluştur: koltukları kilitle / kontenjanı kontrol et, BEKLIYOR kaydı aç.
export async function createPendingBooking(
  input: CreateBookingInput
): Promise<CreateResult> {
  await releaseExpiredHolds();

  const tour = await prisma.tour.findUnique({ where: { id: input.tourId } });
  if (!tour) return { ok: false, error: "Tur bulunamadı." };
  if (tour.status !== "YAYINDA")
    return { ok: false, error: "Bu tur şu anda satışta değil." };

  // Sefer: istemciden gelen id doğrulanır; yoksa satışa açık en yakın sefere düşülür.
  const departure = input.departureId
    ? await prisma.tourDeparture.findFirst({
        where: { id: input.departureId, tourId: tour.id },
      })
    : await prisma.tourDeparture.findFirst({
        where: { tourId: tour.id, status: "AKTIF" },
        orderBy: { departureDate: "asc" },
      });
  if (!departure)
    return { ok: false, error: "Seçilen sefer bulunamadı. Lütfen tekrar seçin." };
  if (departure.status !== "AKTIF")
    return { ok: false, error: "Bu sefer şu anda satışta değil." };
  // Tarihi geçen sefer arşivdedir: online satış kapalıdır. Acente elden satışta
  // (allowPast) geçmiş sefere kayıt girebilir — sonradan işlenen nakit satışlar için.
  if (!input.allowPast && departure.departureDate < new Date())
    return {
      ok: false,
      error: "Bu seferin tarihi geçmiş; satışa kapalıdır. Lütfen başka bir kalkış tarihi seçin.",
    };
  const departureIso = departure.departureDate.toISOString();

  // Sunucu tarafı doğrulama (istemci atlanırsa güvenlik için)
  if (!isValidPhone(input.contactPhone))
    return { ok: false, error: "Geçerli bir telefon numarası girin." };
  for (const p of input.passengers) {
    if (!p.firstName || !p.lastName)
      return { ok: false, error: "Tüm yolcuların ad ve soyadı zorunludur." };
    const foreign = p.nationality === "FOREIGN";
    if (!p.idNumber || !isValidId(p.idNumber, foreign))
      return {
        ok: false,
        error: foreign
          ? "Yabancı yolcular için geçerli bir pasaport no girin."
          : "Geçerli bir TC Kimlik No girin (11 hane).",
      };
    if (foreign && !p.country)
      return { ok: false, error: "Yabancı uyruklu yolcu için ülke seçin." };
  }

  // --- Konaklama: oda dağılımı ve yaş bandı doğrulaması ---
  // Fiyat istemciden DEĞİL, burada yeniden hesaplanır.
  const accommodation =
    tour.hasAccommodation ||
    (await prisma.tourPlace.count({ where: { tourId: tour.id, type: "OTEL" } })) > 0;

  // Yaş grupları YALNIZCA doğum tarihinden hesaplanır (istemciden bildirilen
  // band kabul edilmez) — fiyat ve oda kuralları bu bandlara dayanır.
  const bands: AgeBand[] = input.passengers.map((p) =>
    passengerBand({ birthDate: p.birthDate }, departureIso)
  );

  let rooms: RoomPlan = [];
  if (accommodation) {
    rooms = decodeRooms(input.rooms);
    // Oda bilgisi gönderildiyse ayrıştırılabilmesi zorunlu: bozuk veriyle
    // sessizce eski (oda farkı hesaplamayan) akışa düşülmemeli.
    if (input.rooms?.trim() && rooms.length === 0)
      return { ok: false, error: "Oda bilgisi okunamadı. Lütfen oda seçimini tekrar yapın." };
    if (rooms.length > 0) {
      const roomsErr = validateRooms(rooms, bands);
      if (roomsErr) return { ok: false, error: roomsErr };
      if (roomsTotal(rooms) !== input.passengers.length)
        return {
          ok: false,
          error: `Odalara ${input.passengers.length} kişi yerleştirilmeli (şu an ${roomsTotal(rooms)}).`,
        };
    }
  }

  // Yolcunun odası sunucuda hesaplanır (istemciden gelen değere güvenilmez):
  // her odaya bir yetişkin düşecek şekilde dağıtılır.
  const roomOf = rooms.length > 0 ? assignRooms(rooms, bands) : [];

  // Belge dosya adları istemciden gelir; biçimi doğrulanmayanlar YOK sayılır
  // (dolayısıyla o yolcu tam ücret öder — uydurma ad indirim sağlamaz).
  const docNames = input.passengers.map((p) =>
    p.idDocument && isValidIdDocumentName(p.idDocument) ? p.idDocument : null
  );

  // İndirim için yaşın BELGEYLE doğrulanmış olması gerekiyor. İki yol var:
  //   • Online: müşteri kimlik görseli yükler (docNames).
  //   • Elden satış: görevli belgeyi gişede görür ve onaylar.
  // İkinci yol yalnız admin satışlarında (allowBlocked) geçerli: istemciden
  // gelen bir bayrakla indirim alınmasın.
  const agentMayVerify = Boolean(input.allowBlocked);
  const ageDocVerified = input.passengers.map(
    (p, i) => Boolean(docNames[i]) || (agentMayVerify && p.ageDocumentVerified === true)
  );

  // priceBooking'e verilecek yolcu listesi: doğum tarihi + belge durumu.
  const pricePassengers = input.passengers.map((p, i) => ({
    birthDate: p.birthDate,
    hasIdDocument: ageDocVerified[i],
  }));

  const holdExpiresAt = new Date(Date.now() + HOLD_MINUTES * 60 * 1000);

  // Ön ödeme (kapora) planı: turda oran tanımlı OLMALI ve kalkışa
  // DEPOSIT_CUTOFF_DAYS günden fazla kalmalı. İkinci koşul sunucuda da
  // aranıyor: istemci kandırılıp paymentPlan:"DEPOSIT" gönderilse bile
  // rezervasyon peşine düşer, kalan ödemenin son tarihi geçmişte kalan bir
  // bakiye oluşmaz. Geçerliyse kalan ödemenin son tarihi ve müşterinin kalanı
  // ödeyeceği gizli bağlantı anahtarı şimdi oluşturulur (onay e-postasına girecek).
  const depositEnabled =
    tour.depositPercent > 0 && depositAvailableFor(departure.departureDate);
  const useDeposit = input.paymentPlan === "DEPOSIT" && depositEnabled;
  const balanceDueAt = useDeposit
    ? balanceDueDateFor(departure.departureDate, tour.balanceDueDays)
    : null;
  const balanceToken = useDeposit ? newBalanceToken() : null;
  // Toplam tutardan şimdi tahsil edilecek kısım.
  const dueNowOf = (total: number): number =>
    useDeposit ? depositFor(total, tour.depositPercent) : total;

  // Biniş durağı bazlı fiyat: seçilen DURAK'ın fiyatı varsa onu kullan, yoksa tur fiyatı.
  let unitPrice = tour.price;
  let boardingName: string | null = null;
  let boardingPlaceId: string | null = null;
  if (input.boardingPlaceId) {
    const place = await prisma.tourPlace.findFirst({
      where: { id: input.boardingPlaceId, tourId: tour.id, type: "BINIS" },
    });
    if (place) {
      boardingName = place.name;
      // Biniş saati gibi bilgiler zamanla güncellenebildiği için noktanın
      // id'si de saklanır; bildirimler güncel saati buradan okur.
      boardingPlaceId = place.id;
      if (place.price != null) unitPrice = place.price;
    }
  }
  // Kupon doğrulaması: kod geçerli mi, sahibi bu müşteri mi, kullanılmış mı.
  // Tutardan düşme aşağıda applyCouponTo ile yapılır; geçersiz kodda
  // rezervasyon AÇILMAZ (müşteri indirim bekleyip tam ücret ödemesin).
  let coupon: { id: string; amount: number; code: string } | null = null;
  if (input.couponCode?.trim()) {
    const { validateCoupon } = await import("@/lib/coupons");
    const check = await validateCoupon(input.couponCode, input.userId ?? null);
    if (!check.ok) return { ok: false, error: check.error };
    coupon = { id: check.couponId, amount: check.amount, code: check.code };
  }

  // Kupon indirimi uygulanmış tutar. Kupon toplamdan büyükse tutar 0'a
  // çekilir — artan kısım YANAR (para üstü verilmez), müşteri kupon
  // girerken uyarılıyor.
  const applyCouponTo = (total: number): number =>
    coupon ? Math.max(0, total - coupon.amount) : total;
  // Gerçekten düşen indirim (rapor/fatura için saklanır).
  const couponAppliedOn = (total: number): number =>
    coupon ? Math.min(coupon.amount, total) : 0;

  // İzin verilen koltuk durumları (elden satışta BLOKE koltuklar da satılabilir).
  const sellableStatuses = input.allowBlocked ? ["BOS", "BLOKE"] : ["BOS"];

  // Sepetten gelen satışta koltuk zaten KİLİTLİ: müşteri onu "Sepete Ekle" ile
  // tuttu. O kilit bu müşteriye aitse (holdToken eşleşiyor ve süresi
  // dolmamışsa) koltuk satılabilir sayılır.
  //
  // Başkasının sepetindeki koltuk ASLA satılamaz: aşağıdaki kontroller
  // holdToken'ı karşılaştırıyor, yani elle hazırlanmış bir istek başka
  // müşterinin koltuğunu alamaz.
  const cartToken = input.cartToken?.trim() || null;
  const isMyCartSeat = (seat: {
    status: string;
    holdToken: string | null;
    holdExpiresAt: Date | null;
  }): boolean =>
    Boolean(
      cartToken &&
        seat.status === "KILITLI" &&
        seat.holdToken === cartToken &&
        seat.holdExpiresAt &&
        seat.holdExpiresAt > new Date()
    );

  if (tour.bookingType === "KOLTUK") {
    const codes = input.seatCodes ?? [];
    if (codes.length === 0)
      return { ok: false, error: "Koltuk seçilmedi." };

    // Koltuk → cinsiyet eşlemesi (yolculardan)
    const genderByCode: Record<string, "E" | "K"> = {};
    for (const p of input.passengers) {
      if (p.seatCode && (p.gender === "E" || p.gender === "K"))
        genderByCode[p.seatCode] = p.gender;
    }
    // Yan yana kuralı için seferin etkin aracı: sefer > tur otobüsü. Serbest
    // planı olan araçta komşuluk plandan, eski araçta harfli düzenden gelir.
    const busId = departure.busId ?? tour.busId;
    const bus = busId ? await prisma.bus.findUnique({ where: { id: busId } }) : null;
    const neighborSrc = {
      seatMap: parseSeatMap(bus?.seatMap),
      layout: bus?.seatLayout ?? tour.seatLayout ?? "2+2",
    };

    // Seçilen koltukların hepsi BOŞ mu? + yan yana cinsiyet kuralı. Atomik kilitleme.
    const result = await prisma.$transaction(async (tx) => {
      const seats = await tx.seat.findMany({
        where: { tourId: tour.id, departureId: departure.id, code: { in: codes } },
      });
      if (seats.length !== codes.length)
        return { ok: false as const, error: "Geçersiz koltuk seçimi." };
      const notFree = seats.filter(
        (s) => !sellableStatuses.includes(s.status) && !isMyCartSeat(s)
      );
      if (notFree.length > 0)
        return {
          ok: false as const,
          error: `Seçtiğiniz koltuk(lar) az önce dolmuş: ${notFree
            .map((s) => s.code)
            .join(", ")}. Lütfen tekrar seçin.`,
        };

      // Bitişik dolu koltuklarla cinsiyet çakışması var mı?
      const takenSeats = await tx.seat.findMany({
        where: { tourId: tour.id, departureId: departure.id, status: { not: "BOS" } },
        select: { code: true, gender: true },
      });
      const takenGender: Record<string, string | null> = {};
      for (const t of takenSeats) takenGender[t.code] = t.gender;
      const selectedSet = new Set(codes);

      for (const code of codes) {
        const g = genderByCode[code];
        if (!g)
          return { ok: false as const, error: `${code} için cinsiyet belirtilmedi.` };
        for (const neighbor of seatNeighbors(code, neighborSrc)) {
          if (selectedSet.has(neighbor)) continue;
          const ng = takenGender[neighbor];
          if (ng && ng !== g)
            return {
              ok: false as const,
              error: `${neighbor} koltuğunda ${genderLabel(ng)} yolcu olduğundan ${code} koltuğunu ${genderLabel(g)} olarak alamazsınız (yan yana farklı cinsiyet oturamaz).`,
            };
        }
      }

      const gross = priceBooking({
        unitPrice,
        departureDate: departureIso,
        hasAccommodation: accommodation,
        passengers: pricePassengers,
        rooms: rooms.length ? rooms : undefined,
        accommodationType: input.accommodationType,
        singleSupplement: tour.singleSupplement,
      }).total;
      const amount = applyCouponTo(gross);
      const couponAmount = couponAppliedOn(gross);
      const booking = await tx.booking.create({
        data: {
          tourId: tour.id,
          departureId: departure.id,
          status: "BEKLIYOR",
          totalAmount: amount,
          couponAmount,
          contactName: input.contactName,
          contactPhone: input.contactPhone,
          contactEmail: input.contactEmail,
          quantity: codes.length,
          boardingName,
          boardingPlaceId,
          accommodationType: accommodationTypeOf(input.accommodationType, rooms),
          rooms: rooms.length ? input.rooms ?? null : null,
          userId: input.userId ?? null,
          invoicePassengerIndex: gecerliFaturaYolcuIndeksi(
            input.invoicePassengerIndex,
            input.passengers.length
          ),
          balanceDueAt,
          balanceToken,
          consentAcceptedAt: input.consent?.consentAcceptedAt ?? null,
          consentVersion: input.consent?.consentVersion ?? null,
          consentIp: input.consent?.consentIp ?? null,
          holdExpiresAt,
          // Sepet anahtarı rezervasyonda SAKLANIR: müşteri ödemeden geri
          // çıkarsa kendi yarım kalmış işlemini bununla buluyor
          // (lib/cart.ts getPendingCheckout). Olmadan sepet boş görünüyor,
          // koltuk da "başkası tutuyor" diye reddediliyordu.
          cartToken,
          passengers: {
            create: input.passengers.map((p, i) => ({
              firstName: p.firstName,
              lastName: p.lastName,
              idNumber: p.idNumber || null,
              seatCode: codes[i] ?? null,
              gender: p.gender || null,
              birthDate: p.birthDate ? new Date(p.birthDate) : null,
              nationality: p.nationality === "FOREIGN" ? "FOREIGN" : "TC",
              country: p.nationality === "FOREIGN" ? p.country || null : "Türkiye",
              // Yaş grubu ve oda, doğum tarihi + oda planından türetilir.
              ageBand: bands[i],
              roomIndex: roomOf[i] ?? null,
              idDocument: docNames[i],
              // Görevli gişede doğruladıysa yaş onayı da yazılır: admin
              // panelinde tekrar "yaşı doğrula" beklenmesin.
              ageVerified: agentMayVerify && p.ageDocumentVerified === true,
            })),
          },
        },
      });

      // Koltukları kilitle + cinsiyet yaz (her koltuk kendi cinsiyetiyle).
      //
      // holdToken/holdExpiresAt TEMİZLENİR: kilit artık sepete değil
      // rezervasyona ait, süresi Booking.holdExpiresAt'tan okunuyor. Bu
      // temizlik olmadan sepet süpürmesi (releaseExpiredHolds) 15 dakika
      // sonra ödeme bekleyen rezervasyonun koltuğunu boşaltırdı.
      for (const code of codes) {
        await tx.seat.updateMany({
          where: {
            tourId: tour.id,
            departureId: departure.id,
            code,
            // Boş/bloke koltuk ya da BU müşterinin sepet kilidi.
            OR: [
              { status: { in: sellableStatuses } },
              ...(cartToken
                ? [
                    {
                      status: "KILITLI",
                      holdToken: cartToken,
                      holdExpiresAt: { gt: new Date() },
                    },
                  ]
                : []),
            ],
          },
          data: {
            status: "KILITLI",
            gender: genderByCode[code],
            // holdToken KORUNUR, holdExpiresAt BOŞALTILIR.
            //
            // holdExpiresAt'in boşalması kilidin artık sepete değil
            // rezervasyona ait olduğunu söyler: süre Booking.holdExpiresAt'tan
            // okunur ve sepet süpürmesi (releaseExpiredHolds) bu satıra
            // dokunmaz. holdToken ise müşterinin KİMLİĞİ — silinirse koltuk
            // sahipsiz kalıyor ve müşteri ödemeden geri çıktığında kendi
            // koltuğunu geri alamıyordu.
            holdToken: cartToken,
            holdExpiresAt: null,
          },
        });
      }

      // Kuponu AYNI işlemde kullanıldı işaretle: yalnız hâlâ AKTIF ise
      // (koşullu updateMany) — iki eşzamanlı ödeme aynı kuponu kullanamaz.
      // İşaretleme tutmazsa işlem geri alınır, yani rezervasyon da açılmaz;
      // müşteri indirim alıp kuponu elinde tutmaz.
      if (coupon) {
        const used = await tx.coupon.updateMany({
          where: { id: coupon.id, status: "AKTIF" },
          data: { status: "KULLANILDI", usedAt: new Date() },
        });
        if (used.count === 0)
          return { ok: false as const, error: "Kupon az önce kullanılmış. Lütfen tekrar deneyin." };
        await tx.booking.update({
          where: { id: booking.id },
          data: { couponId: coupon.id },
        });
      }

      return {
        ok: true as const,
        bookingId: booking.id,
        amount,
        dueNow: dueNowOf(amount),
        balanceDueAt,
      };
    });
    return result;
  }

  // KONTENJAN
  const qty = input.quantity ?? input.passengers.length;
  if (qty < 1) return { ok: false, error: "Kişi sayısı geçersiz." };

  const result = await prisma.$transaction(async (tx) => {
    const active = await tx.booking.findMany({
      where: {
        tourId: tour.id,
        departureId: departure.id,
        OR: [{ status: "ODENDI" }, { status: "BEKLIYOR" }],
      },
      select: { quantity: true },
    });
    const used = active.reduce((s, b) => s + b.quantity, 0);
    // Kontenjan sefer bazlıdır; sefere özel değer yoksa turun kontenjanı geçerli.
    const left = (departure.capacity ?? tour.capacity ?? 0) - used;
    if (qty > left)
      return {
        ok: false as const,
        error: `Yeterli kontenjan yok. Kalan: ${Math.max(0, left)} kişi.`,
      };

    const gross = priceBooking({
      unitPrice,
      departureDate: departureIso,
      hasAccommodation: accommodation,
      passengers: pricePassengers,
      rooms: rooms.length ? rooms : undefined,
      accommodationType: input.accommodationType,
      singleSupplement: tour.singleSupplement,
    }).total;
    const amount = applyCouponTo(gross);
    const couponAmount = couponAppliedOn(gross);
    const booking = await tx.booking.create({
      data: {
        tourId: tour.id,
        departureId: departure.id,
        status: "BEKLIYOR",
        totalAmount: amount,
        couponAmount,
        contactName: input.contactName,
        contactPhone: input.contactPhone,
        contactEmail: input.contactEmail,
        quantity: qty,
        boardingName,
        boardingPlaceId,
        accommodationType: accommodationTypeOf(input.accommodationType, rooms),
        rooms: rooms.length ? input.rooms ?? null : null,
        userId: input.userId ?? null,
        invoicePassengerIndex: gecerliFaturaYolcuIndeksi(
          input.invoicePassengerIndex,
          input.passengers.length
        ),
        balanceDueAt,
        balanceToken,
        consentAcceptedAt: input.consent?.consentAcceptedAt ?? null,
        consentVersion: input.consent?.consentVersion ?? null,
        consentIp: input.consent?.consentIp ?? null,
        holdExpiresAt,
        passengers: {
          create: input.passengers.map((p, i) => ({
            firstName: p.firstName,
            lastName: p.lastName,
            idNumber: p.idNumber || null,
            gender: p.gender || null,
            birthDate: p.birthDate ? new Date(p.birthDate) : null,
            nationality: p.nationality === "FOREIGN" ? "FOREIGN" : "TC",
            country: p.nationality === "FOREIGN" ? p.country || null : "Türkiye",
            ageBand: bands[i],
            roomIndex: roomOf[i] ?? null,
            idDocument: docNames[i],
            ageVerified: agentMayVerify && p.ageDocumentVerified === true,
          })),
        },
      },
    });

    // Kuponu AYNI işlemde kullanıldı işaretle (koltuklu yolla aynı kural).
    if (coupon) {
      const used = await tx.coupon.updateMany({
        where: { id: coupon.id, status: "AKTIF" },
        data: { status: "KULLANILDI", usedAt: new Date() },
      });
      if (used.count === 0)
        return { ok: false as const, error: "Kupon az önce kullanılmış. Lütfen tekrar deneyin." };
      await tx.booking.update({
        where: { id: booking.id },
        data: { couponId: coupon.id },
      });
    }

    return {
      ok: true as const,
      bookingId: booking.id,
      amount,
      dueNow: dueNowOf(amount),
      balanceDueAt,
    };
  });
  return result;
}

// Ödeme alındı: koltukları SATILDI yap, rezervasyonu ODENDI yap ve TAHSİLATI
// deftere yaz.
//
// "ODENDI" rezervasyonun GEÇERLİ olduğunu anlatır — tamamının tahsil edildiğini
// değil. Ön ödemeli satışta kapora alınır, koltuk ayrılır ve rezervasyon
// ODENDI'ya geçer; açık bakiye Booking.paidAmount < totalAmount olarak görünür.
// Böylece kontenjan sayımı, koltuk tahtası, hatırlatma ve fatura akışları
// ("ödenmiş rezervasyon" diye sorgulayan her yer) olduğu gibi çalışmaya devam
// eder, ama paranın ne kadarının alındığı kaybolmaz.
//
// Zaten ODENDI olan bir rezervasyona gelen ödeme KALAN ÖDEME sayılır: yalnız
// deftere yazılır. Mükerrer kayıt (iyzico callback'inin iki kez gelmesi)
// collectionPaymentId'nin UNIQUE olmasıyla engellenir.
export async function markBookingPaid(
  bookingId: string,
  paymentRef: string,
  opts?: {
    notify?: boolean;
    paymentMethod?: string;
    // Bu işlemde TAHSİL EDİLEN tutar. Verilmezse satışın tamamı tahsil
    // edilmiş sayılır (peşin satış — eski davranış).
    collected?: number;
    collectionMethod?: CollectionMethod;
    // İlgili iyzico ödeme kimliği — mükerrer tahsilat koruması için.
    collectionPaymentId?: string;
  }
): Promise<{ ok: boolean; error?: string }> {
  const notify = opts?.notify ?? true;
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { passengers: true },
  });
  if (!booking) return { ok: false, error: "Rezervasyon bulunamadı." };

  const collectionMethod: CollectionMethod =
    opts?.collectionMethod ??
    (opts?.paymentMethod === "NAKIT" ||
    opts?.paymentMethod === "HAVALE" ||
    opts?.paymentMethod === "KREDI_KARTI"
      ? opts.paymentMethod
      : "ONLINE");

  const collected = Math.max(
    0,
    Math.round(opts?.collected ?? booking.totalAmount)
  );

  // Zaten geçerli bir rezervasyon: gelen para kalan ödemedir.
  if (booking.status === "ODENDI") {
    if (collected > 0) {
      const res = await recordCollection({
        bookingId,
        amount: collected,
        method: collectionMethod,
        note: "Kalan ödeme",
        paymentId: opts?.collectionPaymentId,
        notify,
      });
      if (!res.ok) return { ok: false, error: res.error };
    }
    return { ok: true };
  }

  if (booking.status !== "BEKLIYOR")
    return { ok: false, error: "Rezervasyon süresi dolmuş. Lütfen tekrar deneyin." };
  if (booking.holdExpiresAt && booking.holdExpiresAt < new Date())
    return { ok: false, error: "Ödeme süresi doldu. Lütfen tekrar deneyin." };

  const seatCodes = booking.passengers
    .map((p) => p.seatCode)
    .filter((c): c is string => !!c);

  await prisma.$transaction([
    prisma.booking.update({
      where: { id: bookingId },
      data: {
        status: "ODENDI",
        paymentRef,
        ...(opts?.paymentMethod ? { paymentMethod: opts.paymentMethod } : {}),
      },
    }),
    ...(seatCodes.length
      ? [
          prisma.seat.updateMany({
            where: {
              tourId: booking.tourId,
              ...(booking.departureId ? { departureId: booking.departureId } : {}),
              code: { in: seatCodes },
            },
            // Koltuk satıldı: sepet izi (holdToken) burada biter.
            data: { status: "SATILDI", holdToken: null, holdExpiresAt: null },
          }),
        ]
      : []),
  ]);

  // Tahsilatı deftere yaz. notify: false — bakiye kapandı bildirimi yerine
  // aşağıdaki rezervasyon onayı gidiyor (ikisi birlikte gitmesin).
  if (collected > 0) {
    const res = await recordCollection({
      bookingId,
      amount: collected,
      method: collectionMethod,
      note: collected < booking.totalAmount ? "Ön ödeme" : "Peşin ödeme",
      paymentId: opts?.collectionPaymentId,
      notify: false,
    });
    if (!res.ok) {
      // Para alındı ama defter yazılamadı: rezervasyonu geri almıyoruz (koltuk
      // müşterinin), görevli panelden elle girsin diye hatayı loglayıp
      // devam ediyoruz.
      console.error("[Tahsilat deftere yazılamadı]", { bookingId, error: res.error });
    }
  }

  // Eksik tahsilat varsa son ödeme tarihi ve kalan ödeme bağlantısı tanımla.
  await ensureBalanceSchedule(bookingId);

  // Onay bildirimi (SMS + e-posta) — best-effort, ödemeyi bloklamaz.
  if (notify) {
    try {
      const { sendBookingConfirmation } = await import("@/lib/notifications");
      await sendBookingConfirmation(bookingId);
    } catch (e) {
      console.error("[Onay bildirimi hatası]", e);
    }
  }

  // Çocuk/bebek varsa acenteye yaş onayı bildirimi — elden satışta da gider
  // (görevli yaşı panelden onaylar). Best-effort.
  try {
    const { sendAgeVerificationRequest } = await import("@/lib/notifications");
    await sendAgeVerificationRequest(bookingId);
  } catch (e) {
    console.error("[Yaş onayı bildirimi hatası]", e);
  }

  // Sadakat puanı (giriş yapmış müşteriye) — idempotent, best-effort, ödemeyi
  // bloklamaz. Açık bakiye varsa puan YAZILMAZ; bakiye kapanınca
  // recordCollection tekrar dener.
  try {
    const { awardLoyaltyForBooking } = await import("@/lib/loyalty");
    await awardLoyaltyForBooking(bookingId);
  } catch (e) {
    console.error("[Sadakat puanı hatası]", e);
  }
  return { ok: true };
}

// Admin elden/nakit satış: rezervasyonu oluştur, anında ODENDI + koltukları SATILDI yap.
// Koltuk kilitleme / kontenjan / cinsiyet doğrulaması createPendingBooking'ten gelir.
//
// collectedAmount: görevlinin ELDEN ALDIĞI tutar. Toplamdan küçükse rezervasyon
// açık bakiyeli kaydedilir (kırmızı görünür) ve kalan tahsilatlar panelden
// eksilte eksilte girilir.
export async function createManualPaidBooking(
  input: CreateBookingInput & {
    totalOverride?: number | null;
    collectedAmount?: number | null;
    paymentMethod?: "NAKIT" | "HAVALE";
  }
): Promise<CreateResult> {
  const method = input.paymentMethod ?? "NAKIT";
  // Acente elden satışı: online satışa kapatılmış (BLOKE) koltuklar satılabilir ve
  // tarihi geçmiş sefere de kayıt girilebilir (sonradan işlenen satışlar).
  const created = await createPendingBooking({
    ...input,
    allowBlocked: true,
    allowPast: true,
  });
  if (!created.ok) return created;

  // İsteğe bağlı elle tutar (indirim/pazarlık). Tahsilat defterine doğru
  // bakiye yazılabilmesi için ödeme İŞARETLENMEDEN ÖNCE uygulanır.
  const override =
    input.totalOverride != null &&
    Number.isFinite(input.totalOverride) &&
    input.totalOverride >= 0
      ? Math.round(input.totalOverride)
      : null;
  const total = override ?? created.amount;
  if (override != null && override !== created.amount) {
    await prisma.booking.update({
      where: { id: created.bookingId },
      data: { totalAmount: override },
    });
  }

  const collected =
    input.collectedAmount != null && Number.isFinite(input.collectedAmount)
      ? Math.min(Math.max(0, Math.round(input.collectedAmount)), total)
      : total;

  const paid = await markBookingPaid(created.bookingId, method, {
    notify: false,
    paymentMethod: method,
    collected,
    collectionMethod: method,
  });
  if (!paid.ok) {
    // Ödeme işaretlenemezse kilitli koltukları serbest bırak.
    await cancelBooking(created.bookingId);
    return { ok: false, error: paid.error ?? "Satış kaydedilemedi." };
  }

  const fresh = await prisma.booking.findUnique({
    where: { id: created.bookingId },
    select: { balanceDueAt: true, paidAmount: true, totalAmount: true },
  });

  // Elden satışta onay bildirimi kapalı (markBookingPaid notify:false) —
  // görevli satışı ofiste zaten anlatıyor. Ama TAHSİLAT EKSİKSE müşterinin
  // ne kadar borcu kaldığını ve son ödeme tarihini yazılı olarak alması
  // gerekir; aksi halde kuralı yalnız sözlü duyar. Best-effort: bildirim
  // gönderilemezse satış yine kaydedilmiş kalır.
  if (fresh && balanceOf(fresh.totalAmount, fresh.paidAmount) > 0) {
    try {
      const { sendBalanceStatement } = await import("@/lib/notifications");
      await sendBalanceStatement(created.bookingId);
    } catch (e) {
      console.error("[Elden satış: bakiye bildirimi hatası]", {
        bookingId: created.bookingId,
        error: e,
      });
    }
  }

  return {
    ok: true,
    bookingId: created.bookingId,
    amount: total,
    dueNow: collected,
    balanceDueAt: fresh?.balanceDueAt ?? null,
  };
}

// Admin elden satış, KREDI_KARTI: rezervasyon BEKLIYOR olarak açılır (koltuklar
// kilitli), tutar/ödeme yöntemi yazılır; ödemeyi çağıran taraf müşteriyi (ya da
// görevliyi) iyzico'nun güvenli sayfasına yönlendirir. ODENDI'ya geçiş,
// iyzico callback'inde doğrulandıktan sonra olur — kart verisi sistemimize girmez.
//
// dueNow: karttan ÇEKİLECEK tutar. Toplamdan küçük olabilir (kapora kartla
// alınır, kalanı sonra); bu durumda kalan bakiye ödeme doğrulandıktan sonra
// (markBookingPaid içinde) açık bakiye olarak işlenir.
export async function createManualCardBooking(
  input: CreateBookingInput & {
    totalOverride?: number | null;
    collectedAmount?: number | null;
  }
): Promise<CreateResult> {
  const created = await createPendingBooking({
    ...input,
    allowBlocked: true,
    allowPast: true,
  });
  if (!created.ok) return created;

  const override =
    input.totalOverride != null && Number.isFinite(input.totalOverride) && input.totalOverride >= 0
      ? Math.round(input.totalOverride)
      : null;
  const amount = override ?? created.amount;
  if (amount <= 0) {
    await cancelBooking(created.bookingId);
    return { ok: false, error: "Kredi kartı ödemesi için tutar 0'dan büyük olmalı." };
  }

  const dueNow =
    input.collectedAmount != null && Number.isFinite(input.collectedAmount)
      ? Math.min(Math.max(0, Math.round(input.collectedAmount)), amount)
      : amount;
  if (dueNow <= 0) {
    await cancelBooking(created.bookingId);
    return { ok: false, error: "Kartla çekilecek tutar 0'dan büyük olmalı." };
  }

  await prisma.booking.update({
    where: { id: created.bookingId },
    data: { paymentMethod: "KREDI_KARTI", totalAmount: amount },
  });
  return { ok: true, bookingId: created.bookingId, amount, dueNow };
}

// Ödeme iptal/başarısız: koltukları serbest bırak, rezervasyonu iptal et.
// DİKKAT: bu fonksiyon YALNIZ ödeme akışı iptali içindir — sadece KILITLI
// koltukları açar ve ödenmiş (SATILDI) rezervasyona dokunmaz. Görevli
// iptali için cancelBookingByAdmin kullanılmalı; aksi halde ödenmiş koltuk
// sonsuza dek dolu kalır (düzeltilen hata geri gelir).
export async function cancelBooking(bookingId: string): Promise<void> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { passengers: true },
  });
  if (!booking || booking.status === "ODENDI") return;

  const seatCodes = booking.passengers
    .map((p) => p.seatCode)
    .filter((c): c is string => !!c);

  await prisma.$transaction([
    prisma.booking.update({
      where: { id: bookingId },
      data: { status: "IPTAL" },
    }),
    ...(seatCodes.length
      ? [
          prisma.seat.updateMany({
            where: {
              tourId: booking.tourId,
              ...(booking.departureId ? { departureId: booking.departureId } : {}),
              code: { in: seatCodes },
              status: "KILITLI",
            },
            data: { status: "BOS", gender: null, holdToken: null, holdExpiresAt: null },
          }),
        ]
      : []),
  ]);

  // Kullanılan kupon yeniden kullanılabilir olsun — müşteri onu PUANIYLA
  // almıştı, ödemeden vazgeçmek kuponu yakmamalı.
  if (booking.couponId) {
    try {
      const { releaseCoupon } = await import("@/lib/coupons");
      await releaseCoupon(booking.couponId);
    } catch (e) {
      console.error("[İptal: kupon geri açma hatası]", e);
    }
  }
}

// Rezervasyon detayındaki "Koltuk Değişimi" formu. Yerleştirme mantığı
// lib/seat-board.ts'teki çekirdekle ORTAK — admin koltuk tahtasıyla aynı
// kuralların geçerli olması için (yan yana cinsiyet kuralı, atomik kapma).
// Buradaki fark yalnız iki ek ön koşul: yolcu verilen rezervasyona ait
// olmalı ve hâlihazırda bir koltuğu bulunmalı.
export async function changeBookingSeat(
  bookingId: string,
  passengerId: string,
  targetCode: string
): Promise<{ ok: boolean; error?: string }> {
  try {
    return await prisma.$transaction((tx) =>
      placePassengerInTx(tx, passengerId, targetCode, {
        requireBookingId: bookingId,
        requireSeated: true,
      })
    );
  } catch (error) {
    console.error("[Koltuk değişimi hatası]", { bookingId, error });
    return { ok: false, error: "Koltuk değiştirilemedi. Sayfayı yenileyip tekrar deneyin." };
  }
}

// Görevli tarafından iptal: koltukları DURUMU NE OLURSA OLSUN serbest bırakır,
// rezervasyonu IPTAL'e çeker, sadakat puanını geri alır ve müşteriye bildirir.
//
// cancelBooking()'den farkı: o yalnız KILITLI koltukları açıyor ve ödenmiş
// rezervasyona hiç dokunmuyor (ödeme akışının iptali için doğru davranış).
// Burada ödenmiş rezervasyonun SATILDI koltukları da boşa alınmalı — yoksa
// koltuk sonsuza kadar dolu kalır.
export async function cancelBookingByAdmin(
  bookingId: string,
  reason: string,
  opts?: { refundAmount?: number; notify?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const trimmed = reason.trim();
  if (!trimmed) return { ok: false, error: "İptal nedeni yazılmalı." };

  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { passengers: true },
  });
  if (!booking) return { ok: false, error: "Rezervasyon bulunamadı." };

  // Erken çıkış (idempotent kontrolü) kasıtlı olarak yan etkilerden SONRAYA
  // alındı. Eskiden "zaten IPTAL" durumunda fonksiyon burada dönüyordu; ama
  // transaction (koltuk boşaltma) tamamlanıp süreç/istek yan etkilerden ÖNCE
  // kesilirse (çökme, e-posta sunucusu patlaması vb.) ikinci deneme bu erken
  // çıkışa takılıp puan geri alma + e-postayı SONSUZA DEK atlıyordu — ve bunu
  // düzeltmenin hiçbir yolu kalmıyordu. Şimdi: rezervasyon zaten IPTAL ise
  // transaction'ı (koltuklar zaten boş, tekrar yazmaya gerek yok) atlıyoruz
  // ama yan etkileri her zaman çalıştırıyoruz — her ikisi de kendi içinde
  // idempotent (puan: loyaltyAwardedAt koruması; e-posta: tekrar gitmesi
  // "hiç gitmemiş" olmaktan daha güvenli).
  if (booking.status !== "IPTAL") {
    const seatCodes = booking.passengers
      .map((p) => p.seatCode)
      .filter((c): c is string => !!c);

    await prisma.$transaction([
      prisma.booking.update({ where: { id: bookingId }, data: { status: "IPTAL" } }),
      ...(seatCodes.length
        ? [
            prisma.seat.updateMany({
              // Yalnız bu rezervasyonun seferindeki koltuklar; aynı kod başka
              // seferde başka müşteride olabilir. departureId null ise
              // koşullu yayılım YERİNE doğrudan null eşitliği kullanılır:
              // aksi halde turun TÜM seferlerindeki aynı kodlu koltuklar
              // yakalanır — başka müşterinin koltuğuna asla dokunulmamalı.
              where: {
                tourId: booking.tourId,
                departureId: booking.departureId,
                code: { in: seatCodes },
              },
              data: { status: "BOS", gender: null, holdToken: null, holdExpiresAt: null },
            }),
          ]
        : []),
    ]);
  }

  // Puan geri alımı — best-effort, iptali bloklamaz.
  try {
    const { revokeLoyaltyForBooking } = await import("@/lib/loyalty");
    await revokeLoyaltyForBooking(bookingId);
  } catch (e) {
    console.error("[Sadakat puanı geri alma hatası]", e);
  }

  // Kullanılan kupon yeniden kullanılabilir olsun: müşteri onu PUANIYLA
  // almıştı, iptal yüzünden kaybetmemeli.
  if (booking.couponId) {
    try {
      const { releaseCoupon } = await import("@/lib/coupons");
      await releaseCoupon(booking.couponId);
    } catch (e) {
      console.error("[Kupon geri açma hatası]", e);
    }
  }

  if (opts?.notify !== false) {
    try {
      const { sendBookingCancellation } = await import("@/lib/notifications");
      await sendBookingCancellation(bookingId, trimmed, opts?.refundAmount != null ? { refundAmount: opts.refundAmount } : undefined);
    } catch (e) {
      console.error("[İptal bildirimi hatası]", e);
    }
  }

  return { ok: true };
}

// Son ödeme tarihi geçmiş ve bakiyesi kapanmamış ön ödemeli rezervasyonları
// iptal eder; koltukları satışa açar, müşteriye gerekçeli e-posta gider.
//
// İş kuralı: "Belirtilen son ödeme tarihine kadar ödemesi tamamlanmayan
// rezervasyonlar iptal edilerek ilgili koltuk hakkı diğer misafirlerin
// rezervasyonuna açılabilir." Para iadesi OTOMATİK YAPILMAZ — kesinti
// kuralları görevlinin değerlendirmesine bırakılır (iade gerekirse panelden).
//
// Kalkış tarihi GEÇMİŞ seferlere dokunulmaz: tur yapıldıktan sonra kaydı
// iptale çekmek koltuğu boşaltıp geçmişi yanlış gösterir.
// Rezervasyonu KALICI siler — koltuklarını serbest bırakıp puanını geri alarak.
//
// Neden ayrı fonksiyon: admin paneli bunu doğrudan `prisma.booking.delete` ile
// yapıyordu ve iki şeyi atlıyordu —
//   1. Koltuklar SATILDI/KILITLI kalıyordu. Yolcu satırları cascade ile
//      silindiği için koltuk "dolu ama yolcusu yok" hâline geliyor, koltuk
//      tahtasında turuncu "tutarsız kayıt / sahipsiz dolu koltuk" olarak
//      görünüyor ve o koltuk bir daha SATILAMIYORDU.
//   2. Üyeye yazılmış sadakat puanı geri alınmıyordu; silinen rezervasyonun
//      puanı üyede kalıyordu.
//
// İptalden (cancelBooking) farkı: iptal kaydı IPTAL durumunda saklar, bu
// fonksiyon kaydı tamamen siler. Müşteriye bildirim GÖNDERİLMEZ — silme bir
// kayıt düzeltmesidir, müşteriye haber verilecek durum iptaldir.
export async function deleteBookingRecord(
  bookingId: string
): Promise<{ ok: boolean; error?: string }> {
  const released = await releaseBookingResources(bookingId);
  if (!released.ok) return released;

  await prisma.booking.delete({ where: { id: bookingId } });
  return { ok: true };
}

// Rezervasyonun TUTTUĞU kaynakları serbest bırakır: koltuklar, sadakat puanı,
// kupon. Kaydı SİLMEZ.
//
// Neden ayrı: rezervasyon iki yoldan "gidiyor" —
//   • çöp kutusuna taşınma (lib/trash.ts, 25 gün geri alınabilir)
//   • kalıcı silme (deleteBookingRecord)
// İkisi de koltuğu HEMEN bırakmak zorunda: koltuk 25 gün boyunca "dolu ama
// yolcusu yok" kalırsa o yer satılamaz. Yan etkiler tek yerde dursun diye
// ikisi de burayı çağırıyor.
export async function releaseBookingResources(
  bookingId: string
): Promise<{ ok: boolean; error?: string }> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { passengers: { select: { seatCode: true } } },
  });
  if (!booking) return { ok: false, error: "Rezervasyon bulunamadı." };

  // Puan geri alımı silmeden ÖNCE: revokeLoyaltyForBooking rezervasyonu
  // okuyarak çalışıyor, kayıt silindikten sonra geri alınacak puanı bulamaz.
  try {
    const { revokeLoyaltyForBooking } = await import("@/lib/loyalty");
    await revokeLoyaltyForBooking(bookingId);
  } catch (e) {
    console.error("[Silme: sadakat puanı geri alma hatası]", e);
  }

  // Kupon geri açılır — rezervasyon silinince kuponun kullanılmış kalması
  // müşterinin puanını yok etmek olurdu.
  if (booking.couponId) {
    try {
      const { releaseCoupon } = await import("@/lib/coupons");
      await releaseCoupon(booking.couponId);
    } catch (e) {
      console.error("[Silme: kupon geri açma hatası]", e);
    }
  }

  const seatCodes = booking.passengers
    .map((p) => p.seatCode)
    .filter((c): c is string => !!c);

  if (seatCodes.length) {
    await prisma.seat.updateMany({
      // Yalnız bu rezervasyonun seferindeki koltuklar. departureId null
      // ise doğrudan null eşitliği kullanılır: koşullu yayılım turun TÜM
      // seferlerindeki aynı kodlu koltukları yakalar ve başka
      // müşterinin koltuğunu boşaltırdı (cancelBooking ile aynı kural).
      where: {
        tourId: booking.tourId,
        departureId: booking.departureId,
        code: { in: seatCodes },
      },
      data: { status: "BOS", gender: null, holdToken: null, holdExpiresAt: null },
    });
  }

  return { ok: true };
}

// Çöp kutusundan geri yüklenen rezervasyonun koltuklarını yeniden ister.
//
// Koltuk silme anında serbest bırakıldığı için garanti YOK: aradan geçen
// sürede o yer başkasına satılmış olabilir. Hâlâ BOŞ olanlar geri alınır,
// alınamayanların kodu döner — görevli yolcuyu elle başka koltuğa
// yerleştirebilsin (koltuk tahtası / "Koltuk Değiştir").
export async function reclaimBookingSeats(
  bookingId: string
): Promise<{ reclaimed: string[]; lost: string[] }> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    include: { passengers: { select: { seatCode: true, gender: true } } },
  });
  if (!booking) return { reclaimed: [], lost: [] };

  // Bekleyen rezervasyonun koltuğu KILITLI, ödenmişin SATILDI olur.
  const target = booking.status === "ODENDI" ? "SATILDI" : "KILITLI";
  const reclaimed: string[] = [];
  const lost: string[] = [];

  for (const p of booking.passengers) {
    if (!p.seatCode) continue;
    // Koşullu güncelleme: yalnız hâlâ BOŞSA al. Araya giren bir satışın
    // koltuğunu geri almak başkasının yerini elinden almak olurdu.
    const res = await prisma.seat.updateMany({
      where: {
        tourId: booking.tourId,
        departureId: booking.departureId,
        code: p.seatCode,
        status: "BOS",
      },
      data: { status: target, gender: p.gender },
    });
    if (res.count === 1) reclaimed.push(p.seatCode);
    else lost.push(p.seatCode);
  }

  return { reclaimed, lost };
}

// iyzico'ya yönlendirilirken rezervasyonun tutma süresini uzat.
//
// Neden gerekli: tutma artık koltuk SEÇİMİNDE başlıyor, yani form doldurma +
// 3D Secure aynı 15 dakikaya sığmak zorunda. Müşteri iyzico ekranındayken
// süre dolarsa markBookingPaid ödemeyi reddediyordu — para çekilir, koltuk
// giderdi. Yönlendirme anında pencere PAYMENT_GRACE_MINUTES kadar uzatılıyor.
//
// Süre yalnız İLERİ alınır: zaten daha uzun bir süresi olan rezervasyonun
// penceresi kısaltılmaz.
export async function extendHoldForPayment(bookingId: string): Promise<void> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: { status: true, holdExpiresAt: true },
  });
  if (!booking || booking.status !== "BEKLIYOR") return;

  const target = new Date(Date.now() + PAYMENT_GRACE_MINUTES * 60 * 1000);
  if (booking.holdExpiresAt && booking.holdExpiresAt > target) return;

  await prisma.booking.update({
    where: { id: bookingId },
    data: { holdExpiresAt: target },
  });
}

// Sahipsiz dolu koltukları boşaltır — GEÇMİŞTE bozulmuş verinin onarımı.
//
// "Sahipsiz koltuk": SATILDI/KILITLI görünen ama onu tutan CANLI bir yolcu
// (ODENDI veya BEKLIYOR rezervasyonda) bulunmayan koltuk. Koltuk tahtası
// bunları turuncu "tutarsız kayıt" olarak zaten raporluyordu
// (lib/seat-board.ts SAHIPSIZ_KOLTUK) ama düzeltmenin bir yolu yoktu; koltuk
// dolu görünüp bir daha satılamıyordu.
//
// Kaynağı: eski deleteBooking koltukları bırakmadan rezervasyonu siliyordu
// (artık deleteBookingRecord düzeltiyor). Bu fonksiyon o dönemde kalan
// kayıtları temizler.
//
// BLOKE koltuklara DOKUNULMAZ: onları admin satışa kapatmak için kasten
// işaretlemiştir, sahipsiz olmaları normaldir.
export async function releaseOrphanSeats(
  departureId: string
): Promise<{ released: number; codes: string[] }> {
  const seats = await prisma.seat.findMany({
    where: { departureId, status: { in: ["SATILDI", "KILITLI"] } },
    select: { code: true },
  });
  if (seats.length === 0) return { released: 0, codes: [] };

  // Koltuğu tutan canlı yolcular. İPTAL/SURE_DOLDU rezervasyonlar sahip
  // SAYILMAZ: o durumlarda koltuk zaten bırakılmış olmalıydı.
  const live = await prisma.passenger.findMany({
    where: {
      booking: { departureId, status: { in: ["ODENDI", "BEKLIYOR"] } },
      seatCode: { not: null },
    },
    select: { seatCode: true },
  });
  const owned = new Set(live.map((p) => p.seatCode as string));

  const orphans = seats.map((s) => s.code).filter((code) => !owned.has(code));
  if (orphans.length === 0) return { released: 0, codes: [] };

  await prisma.seat.updateMany({
    where: { departureId, code: { in: orphans }, status: { in: ["SATILDI", "KILITLI"] } },
    data: { status: "BOS", gender: null, holdToken: null, holdExpiresAt: null },
  });
  return { released: orphans.length, codes: orphans };
}

export async function releaseUnpaidBalances(
  now: Date = new Date()
): Promise<{ cancelled: number; ids: string[]; failed: string[] }> {
  const candidates = await prisma.booking.findMany({
    where: { status: "ODENDI", balanceDueAt: { lt: now } },
    include: {
      tour: { select: { departureDate: true, currency: true } },
      departure: { select: { departureDate: true } },
    },
  });

  const ids: string[] = [];
  const failed: string[] = [];
  for (const b of candidates) {
    if (balanceOf(b.totalAmount, b.paidAmount) <= 0) continue;
    const departureDate = b.departure?.departureDate ?? b.tour.departureDate;
    if (departureDate <= now) continue;

    const due = b.balanceDueAt!.toLocaleDateString("tr-TR", {
      timeZone: "Europe/Istanbul",
      day: "numeric",
      month: "long",
      year: "numeric",
    });
    const reason =
      `Rezervasyonunuzun kalan ödemesi son ödeme tarihi olan ${due} tarihine kadar ` +
      `tamamlanmadığı için rezervasyon iptal edilmiş ve koltuk hakkı diğer ` +
      `misafirlerimizin rezervasyonuna açılmıştır. Tura katılmak isterseniz ` +
      `müsaitlik durumunu öğrenmek için bizimle iletişime geçebilirsiniz.`;

    const res = await cancelBookingByAdmin(b.id, reason);
    if (res.ok) ids.push(b.id);
    else {
      failed.push(b.id);
      console.error("[Ön ödeme iptali başarısız]", { bookingId: b.id, error: res.error });
    }
  }

  // Acenteye özet bildirim — best-effort.
  if (ids.length > 0) {
    try {
      const { sendUnpaidReleaseSummary } = await import("@/lib/notifications");
      await sendUnpaidReleaseSummary(ids);
    } catch (e) {
      console.error("[Ön ödeme iptali özeti gönderilemedi]", e);
    }
  }

  return { cancelled: ids.length, ids, failed };
}
