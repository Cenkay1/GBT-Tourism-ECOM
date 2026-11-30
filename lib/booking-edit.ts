// Rezervasyon bilgilerinin SONRADAN düzeltilmesi (kayıt silmeden).
//
// Neden ayrı modül: elden ya da online satışta yanlış girilen bir soyadı,
// telefon ya da TC kimlik no yüzünden rezervasyonun iptal edilip yeniden
// açılması gerekiyordu — koltuk, tahsilat, puan ve fatura geçmişi de onunla
// birlikte gidiyordu. Buradaki iki işlem kaydı OLDUĞU GİBİ bırakıp yalnız
// kimlik/iletişim alanlarını düzeltir.
//
// Dokunmadığı şeyler (kasıtlı):
//   • Tutar ve tahsilat — doğum tarihi değişse bile fiyat yeniden
//     hesaplanmaz. İndirim bandı değişiyorsa düzeltme Tahsilat bölümünden
//     elle yapılır; aksi halde kapanmış bir muhasebe kaydı kendiliğinden
//     değişirdi.
//   • Koltuk kodu — koltuk değişimi ayrı bir işlem (lib/seat-board.ts).
//   • Devir geçmişi — yolcunun DEĞİŞMESİ devirdir (lib/transfer.ts); burada
//     yalnız aynı kişinin yanlış yazılmış bilgisi düzeltilir.
import { prisma } from "@/lib/db";
import {
  idFieldError,
  nameFieldError,
  phoneFieldError,
  emailFieldError,
  parseSeatMap,
  seatNeighbors,
  passengerBand,
  type Gender,
} from "@/lib/shared";

export type EditResult = { ok: true; message: string } | { ok: false; error: string };

// Düzeltmeye açık rezervasyon durumları. İptal/süresi dolmuş kayıtta
// düzeltmenin bir karşılığı yok (koltuk da bırakılmış).
const EDITABLE_STATUSES = ["ODENDI", "BEKLIYOR"] as const;

function statusError(status: string): string | null {
  if (EDITABLE_STATUSES.includes(status as "ODENDI")) return null;
  return "İptal edilmiş ya da süresi dolmuş rezervasyonun bilgileri düzenlenemez.";
}

export interface ContactEditInput {
  contactName: string;
  contactPhone: string;
  contactEmail: string;
}

// Rezervasyonun iletişim bilgilerini düzeltir (ad soyad, telefon, e-posta).
export async function updateBookingContact(
  bookingId: string,
  input: ContactEditInput
): Promise<EditResult> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: { id: true, status: true },
  });
  if (!booking) return { ok: false, error: "Rezervasyon bulunamadı." };
  const st = statusError(booking.status);
  if (st) return { ok: false, error: st };

  const nameErr = nameFieldError(input.contactName, "Ad soyad");
  if (nameErr) return { ok: false, error: nameErr };
  const phoneErr = phoneFieldError(input.contactPhone);
  if (phoneErr) return { ok: false, error: phoneErr };
  // İletişim e-postası zorunlu: bilet, kalan ödeme bağlantısı ve hatırlatma
  // buraya gidiyor.
  const emailErr = emailFieldError(input.contactEmail);
  if (emailErr) return { ok: false, error: emailErr };

  await prisma.booking.update({
    where: { id: bookingId },
    data: {
      contactName: input.contactName.trim(),
      contactPhone: input.contactPhone.trim(),
      contactEmail: input.contactEmail.trim().toLowerCase(),
    },
  });
  return { ok: true, message: "İletişim bilgileri güncellendi." };
}

export interface PassengerEditInput {
  firstName: string;
  lastName: string;
  idNumber: string;
  gender: Gender | "";
  birthDate?: string | null; // "YYYY-MM-DD" ya da boş
  nationality?: "TC" | "FOREIGN";
  country?: string | null;
}

// Bir yolcunun kimlik bilgilerini düzeltir.
//
// Cinsiyet değişirse koltuk kaydındaki cinsiyet de güncellenir — koltuk
// şeması ve yan yana kuralı Seat.gender'dan okunuyor; yalnız Passenger
// güncellenseydi şema yanlış renk gösterir ve kural yanlış hesaplanırdı.
// Değişiklik komşu koltuktaki yolcuyla çelişiyorsa işlem reddedilir.
export async function updatePassengerInfo(
  passengerId: string,
  input: PassengerEditInput
): Promise<EditResult> {
  const passenger = await prisma.passenger.findUnique({
    where: { id: passengerId },
    include: { booking: { include: { tour: true, departure: true } } },
  });
  if (!passenger) return { ok: false, error: "Yolcu bulunamadı." };

  const booking = passenger.booking;
  const st = statusError(booking.status);
  if (st) return { ok: false, error: st };

  const firstErr = nameFieldError(input.firstName, "Ad");
  if (firstErr) return { ok: false, error: firstErr };
  const lastErr = nameFieldError(input.lastName, "Soyad");
  if (lastErr) return { ok: false, error: lastErr };

  const nationality = input.nationality === "FOREIGN" ? "FOREIGN" : "TC";
  const foreign = nationality === "FOREIGN";
  const idErr = idFieldError(input.idNumber, foreign);
  if (idErr) return { ok: false, error: idErr };
  const country = foreign ? (input.country ?? "").trim() : "Türkiye";
  if (foreign && !country)
    return { ok: false, error: "Yabancı uyruklu yolcu için ülke girin." };

  if (input.gender !== "E" && input.gender !== "K")
    return { ok: false, error: "Cinsiyet seçin." };
  const gender: Gender = input.gender;

  // Doğum tarihi: boş bırakılabilir (yetişkin sayılır). Geçersiz biçim
  // sessizce yok sayılmaz — görevli yanlış yazdığını görmeli.
  let birthDate: Date | null = null;
  const rawBirth = (input.birthDate ?? "").trim();
  if (rawBirth) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rawBirth))
      return { ok: false, error: "Doğum tarihini GG.AA.YYYY olarak seçin." };
    const parsed = new Date(`${rawBirth}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()))
      return { ok: false, error: "Doğum tarihi okunamadı." };
    if (parsed > new Date())
      return { ok: false, error: "Doğum tarihi bugünden sonra olamaz." };
    birthDate = parsed;
  }

  // Yaş bandı TEK kaynaktan: doğum tarihi + seferin kalkış tarihi.
  const departureIso = (
    booking.departure?.departureDate ?? booking.tour.departureDate
  ).toISOString();
  const ageBand = passengerBand({ birthDate: rawBirth || undefined }, departureIso);

  const genderChanged = passenger.gender !== gender;

  // Koltuklu rezervasyonda cinsiyet değişimi yan yana kuralına takılabilir.
  if (genderChanged && passenger.seatCode) {
    const seats = await prisma.seat.findMany({
      where: { tourId: booking.tourId, departureId: booking.departureId },
      select: { code: true, status: true, gender: true },
    });
    const busId = booking.departure?.busId ?? booking.tour.busId;
    const bus = busId ? await prisma.bus.findUnique({ where: { id: busId } }) : null;
    const layout = {
      seatMap: parseSeatMap(bus?.seatMap),
      layout: bus?.seatLayout ?? booking.tour.seatLayout ?? "2+2",
    };

    const byCode = new Map(seats.map((s) => [s.code, s]));
    for (const neighborCode of seatNeighbors(passenger.seatCode, layout)) {
      const neighbor = byCode.get(neighborCode);
      if (!neighbor) continue;
      if (neighbor.status !== "SATILDI" && neighbor.status !== "KILITLI") continue;
      if (neighbor.gender && neighbor.gender !== gender)
        return {
          ok: false,
          error:
            `Cinsiyet değiştirilemedi: ${neighborCode} koltuğunda farklı cinsiyette ` +
            `bir yolcu var ve ${passenger.seatCode} koltuğu onun yanında. ` +
            `Önce koltuk düzenini değiştirin.`,
        };
    }
  }

  await prisma.$transaction(async (tx) => {
    await tx.passenger.update({
      where: { id: passengerId },
      data: {
        firstName: input.firstName.trim(),
        lastName: input.lastName.trim(),
        idNumber: input.idNumber.trim(),
        gender,
        birthDate,
        ageBand,
        nationality,
        country,
      },
    });

    if (genderChanged && passenger.seatCode) {
      await tx.seat.updateMany({
        where: {
          tourId: booking.tourId,
          departureId: booking.departureId,
          code: passenger.seatCode,
          status: { in: ["SATILDI", "KILITLI"] },
        },
        data: { gender },
      });
    }
  });

  return {
    ok: true,
    message: `${input.firstName.trim()} ${input.lastName.trim()} bilgileri güncellendi.`,
  };
}
