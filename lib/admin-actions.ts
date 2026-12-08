"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { prisma, rawPrismaClient } from "@/lib/db";
import type { Prisma } from "@/lib/generated/prisma/client";
import { getSessionEmail } from "@/lib/auth";
import {
  VEHICLES,
  VehicleType,
  SeatMapRows,
  seatCodes,
  seatMapCodes,
  seatMapLayoutLabel,
  parseSeatMap,
  isValidClockTime,
  isValidPhone,
  parseDepartureDate,
  DEFAULT_BALANCE_DUE_DAYS,
} from "@/lib/shared";
import {
  createManualPaidBooking,
  createManualCardBooking,
  cancelBooking,
  cancelBookingByAdmin,
  changeBookingSeat,
  ensureBalanceSchedule,
  releaseOrphanSeats,
} from "@/lib/booking";
import {
  recordCollection,
  deleteCollection,
  isCollectionMethod,
  ensureBalanceToken,
} from "@/lib/collections";
import {
  createMember,
  setMemberActive,
  deleteMember,
  countGuestBookingsFor,
} from "@/lib/members";
import {
  markWaitlistConverted,
  moveWaitlistEntry,
  cancelWaitlistEntry,
  updateWaitlistNote,
} from "@/lib/waitlist";
import {
  softDeleteRecord,
  restoreRecord,
  purgeRecord,
  purgeExpiredTrash,
  softDeleteMany,
  BULK_MAX,
  TRASH_MODEL_LABELS,
  TRASH_RETENTION_DAYS,
  type TrashModel,
} from "@/lib/trash";
import { createAdminCoupons, adjustUserPoints } from "@/lib/coupons";
import {
  transferPassenger,
  settleTransferDifference,
  type TransferTarget,
} from "@/lib/transfer";
import { checkConsent, clientIpFrom } from "@/lib/consent";
import { startPayment } from "@/lib/payment";
import { tourSaveErrorMessage, newErrorRef } from "@/lib/tour-save-errors";
import type { FormState } from "@/lib/form-state";

async function requireAdmin() {
  const email = await getSessionEmail();
  if (!email) redirect("/admin/login");
}

function slugify(s: string): string {
  const map: Record<string, string> = {
    ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u",
    Ç: "c", Ğ: "g", İ: "i", Ö: "o", Ş: "s", Ü: "u",
  };
  return s
    .replace(/[çğıöşüÇĞİÖŞÜ]/g, (c) => map[c] ?? c)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

// Turun adres satırındaki benzersiz kimliği. Çakışırsa sonuna -2, -3… eklenir.
//
// FİLTRESİZ istemci kullanılır — bu kritik: `prisma` (lib/db.ts) çöp
// kutusundaki turları TÜM okumalardan düşürüyor, findUnique dahil. Filtreli
// istemciyle bakıldığında silinmiş bir turun adresi "boş" görünüyor, oraya
// yazılmaya çalışılıyor ve veritabanının UNIQUE kuralı araya giriyordu:
// görevli yalnızca fiyatı değiştirmek istediğinde bile
// "Bu kayıt zaten var (benzersizlik çakışması)" hatası alıyordu.
//
// Örnek: "safranbolu-turu" çöp kutusuna atılmış, canlı tur "safranbolu-turu-3"
// adresinde. Düzenlemede filtreli sorgu "safranbolu-turu"yu boş sanıp oraya
// taşımak istiyor → çakışma. Silinen tur 25 gün geri yüklenebildiği için
// adresi de o süre boyunca rezerve sayılmalı.
async function uniqueSlug(base: string, excludeId?: string): Promise<string> {
  const db = rawPrismaClient();
  try {
    const root = slugify(base) || "tur";
    let slug = root;
    let i = 1;
    while (true) {
      const found = await db.tour.findUnique({
        where: { slug },
        select: { id: true },
      });
      if (!found || found.id === excludeId) return slug;
      slug = `${root}-${++i}`;
    }
  } finally {
    await db.$disconnect();
  }
}

function str(fd: FormData, k: string): string {
  return (fd.get(k) as string | null)?.trim() ?? "";
}
function num(fd: FormData, k: string): number {
  return Number(fd.get(k) ?? 0) || 0;
}
function optNum(fd: FormData, k: string): number | null {
  const v = fd.get(k);
  if (v == null || v === "") return null;
  return Number(v) || null;
}

// ---- TUR ----

// Tur belgeleri (PDF/Word) — formdan JSON dizi olarak gelir.
interface DocumentInput {
  name?: string;
  url?: string;
  size?: number;
}

function parseDocuments(raw: string): { name: string; url: string; size?: number }[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) return [];
    return (parsed as DocumentInput[])
      .filter((d) => d?.name?.trim() && d?.url?.trim())
      .map((d) => ({
        name: d.name!.trim(),
        url: d.url!.trim(),
        size: typeof d.size === "number" ? d.size : undefined,
      }));
  } catch {
    return [];
  }
}

function parseIdList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || "[]");
    return Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : [];
  } catch {
    return [];
  }
}

// Form → Tour tablosu alanları.
// Dönüş tipi Prisma'nın kendi girdi tipine bağlıdır: şemadan kaldırılmış bir
// kolon burada kalırsa DERLEME ZAMANINDA hata verir. (Aksi halde `{ ...data }`
// spread'i TypeScript'in fazla-alan kontrolünü atlatır ve hata ancak çalışma
// anında 500 olarak görünür.) Test edilebilmesi için dışa açıktır.
export async function tourDataFromForm(
  fd: FormData
): Promise<Omit<Prisma.TourUncheckedCreateInput, "slug">> {
  const bookingType = str(fd, "bookingType");
  const images = str(fd, "images")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const features = parseIdList(str(fd, "features"));
  const excludedFeatures = parseIdList(str(fd, "excludedFeatures"));
  const highlights = str(fd, "highlights")
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  const coverImage = str(fd, "coverImage") || images[0] || "";
  const documents = parseDocuments(str(fd, "documents"));

  // Araç: otobüs seçildiyse koltuk düzeni ONDAN gelir (elle girilen alanlar
  // yok sayılır). Otobüs seçilmediyse eski davranış — alanlar elle girilir.
  const busId = bookingType === "KOLTUK" ? str(fd, "busId") || null : null;
  const bus = busId ? await prisma.bus.findUnique({ where: { id: busId } }) : null;

  const vehicleType =
    bookingType !== "KOLTUK"
      ? null
      : bus
      ? bus.vehicleType
      : str(fd, "vehicleType") || "OTOBUS";
  const seatLayout =
    vehicleType && VEHICLES[vehicleType as VehicleType]
      ? VEHICLES[vehicleType as VehicleType].layout
      : null;
  const seatRows = bus ? bus.seatRows : bookingType === "KOLTUK" ? optNum(fd, "seatRows") : null;
  const doorAfterRow = bus
    ? bus.doorAfterRow
    : bookingType === "KOLTUK"
    ? optNum(fd, "doorAfterRow")
    : null;
  const backRowFull = bus
    ? bus.backRowFull
    : bookingType === "KOLTUK"
    ? str(fd, "backRowFull") === "on"
    : false;

  return {
    title: str(fd, "title"),
    destination: str(fd, "destination"),
    category: str(fd, "category"),
    bookingType,
    // Kalkış/dönüş seferlerden türetilir (satışa açık en yakın sefer).
    ...primaryDates(parseDepartures(str(fd, "departures"))),
    departureLocation: str(fd, "departureLocation"),
    durationDays: num(fd, "durationDays") || 1,
    price: num(fd, "price"),
    currency: str(fd, "currency") || "TRY",
    coverImage,
    images: JSON.stringify(images.length ? images : coverImage ? [coverImage] : []),
    description: str(fd, "description"),
    highlights: JSON.stringify(highlights),
    documents: JSON.stringify(documents),
    capacity: bookingType === "KONTENJAN" ? optNum(fd, "capacity") : null,
    busId,
    vehicleType,
    seatLayout,
    seatRows,
    doorAfterRow,
    backRowFull,
    hasAccommodation: str(fd, "hasAccommodation") === "on",
    singleSupplement: optNum(fd, "singleSupplement") ?? 2000,
    // Ön satış: oran 0 ise bu turda ön ödeme seçeneği müşteriye gösterilmez.
    // 1-100 aralığına kıstırılır (elle hazırlanmış istek %500 kapora yazamasın).
    depositPercent: Math.min(100, Math.max(0, optNum(fd, "depositPercent") ?? 0)),
    balanceDueDays: Math.min(
      90,
      Math.max(1, optNum(fd, "balanceDueDays") ?? DEFAULT_BALANCE_DUE_DAYS)
    ),
    features: JSON.stringify(features),
    excludedFeatures: JSON.stringify(excludedFeatures),
    status: str(fd, "status") || "YAYINDA",
  };
}

// ---- SEFERLER (TourDeparture) ----

interface DepartureInput {
  id?: string;
  departureDate: string; // yyyy-MM-ddTHH:mm
  returnDate?: string;
  capacity?: number;
  status?: string;
  busId?: string; // sefere özel otobüs (boşsa turun varsayılanı)
}

interface ParsedDeparture {
  id?: string;
  departureDate: Date;
  returnDate: Date | null;
  capacity: number | null;
  status: string;
  busId: string | null;
}

// Form'dan gelen sefer JSON'unu ayrıştır: geçersiz tarihli satırlar atılır,
// dönüş kalkıştan önce olamaz, sonuç kalkış tarihine göre sıralanır.
function parseDepartures(raw: string): ParsedDeparture[] {
  let rows: DepartureInput[] = [];
  try {
    const parsed = JSON.parse(raw || "[]");
    if (Array.isArray(parsed)) rows = parsed;
  } catch {
    rows = [];
  }
  const out: ParsedDeparture[] = [];
  for (const r of rows) {
    if (!r?.departureDate) continue;
    const dep = parseDepartureDate(r.departureDate);
    if (Number.isNaN(dep.getTime())) continue;
    let ret = r.returnDate ? parseDepartureDate(r.returnDate) : null;
    if (ret && (Number.isNaN(ret.getTime()) || ret < dep)) ret = null;
    out.push({
      id: r.id || undefined,
      departureDate: dep,
      returnDate: ret,
      capacity: r.capacity ? Math.max(1, Math.round(Number(r.capacity))) : null,
      status: r.status === "KAPALI" ? "KAPALI" : "AKTIF",
      busId: r.busId?.trim() || null,
    });
  }
  out.sort((a, b) => a.departureDate.getTime() - b.departureDate.getTime());
  return out;
}

// Turun listelerde/paylaşımda görünen kalkış-dönüşü: satışa açık en yakın sefer.
function primaryDates(deps: ParsedDeparture[]): {
  departureDate: Date;
  returnDate: Date | null;
} {
  const primary = deps.find((d) => d.status === "AKTIF") ?? deps[0];
  if (!primary) return { departureDate: new Date(), returnDate: null };
  return { departureDate: primary.departureDate, returnDate: primary.returnDate };
}

interface SeatConfig {
  bookingType: string;
  busId: string | null; // turun varsayılan otobüsü
  vehicleType: string | null; // otobüs yoksa elle girilen düzen
  seatRows: number | null;
  backRowFull: boolean;
}

interface SeatLayout {
  vehicleType: string;
  seatRows: number;
  backRowFull: boolean;
  seatMap: SeatMapRows | null; // serbest plan varsa koltuk kodları ondan gelir
}

// Düzenin koltuk kodları: serbest plan varsa numaralar, yoksa eski harfli düzen.
function layoutCodes(layout: SeatLayout): string[] {
  return layout.seatMap
    ? seatMapCodes(layout.seatMap)
    : seatCodes(layout.vehicleType as VehicleType, layout.seatRows, layout.backRowFull);
}

// Bir seferin etkin koltuk düzeni: seferin otobüsü > turun otobüsü > turdaki
// elle girilmiş alanlar. Koltuklar bu düzene göre üretilir.
async function resolveSeatLayout(
  seat: SeatConfig,
  departureBusId: string | null
): Promise<SeatLayout | null> {
  if (seat.bookingType !== "KOLTUK") return null;
  const busId = departureBusId ?? seat.busId;
  if (busId) {
    const bus = await prisma.bus.findUnique({ where: { id: busId } });
    if (bus) {
      return {
        vehicleType: bus.vehicleType,
        seatRows: bus.seatRows,
        backRowFull: bus.backRowFull,
        seatMap: parseSeatMap(bus.seatMap),
      };
    }
  }
  if (!seat.seatRows) return null;
  return {
    vehicleType: seat.vehicleType ?? "OTOBUS",
    seatRows: seat.seatRows,
    backRowFull: seat.backRowFull,
    seatMap: null,
  };
}

// Bir seferin koltuklarını (gerekiyorsa) yeniden üretir. Satılmış/kilitli/bloke
// koltuğu olan sefere DOKUNULMAZ — düzen değişikliği mevcut satışı bozmamalı.
async function syncDepartureSeats(
  tourId: string,
  departureId: string,
  layout: SeatLayout | null
): Promise<void> {
  if (!layout) return;
  const seats = await prisma.seat.findMany({
    where: { tourId, departureId },
    select: { code: true, status: true },
  });
  const hasActive = seats.some((s) => s.status !== "BOS");
  if (hasActive) return;

  const wanted = layoutCodes(layout);
  const current = seats.map((s) => s.code);
  const same =
    current.length === wanted.length && wanted.every((c) => current.includes(c));
  if (same) return;

  await prisma.seat.deleteMany({ where: { tourId, departureId } });
  await generateSeats(tourId, departureId, layout);
}

// Otobüsün düzeni değişince onu kullanan (henüz satış olmayan) seferlerin
// koltuklarını güncelle. Turun varsayılanı olarak kullanıldığı seferler dahil.
async function regenerateSeatsForBus(busId: string): Promise<void> {
  const departures = await prisma.tourDeparture.findMany({
    where: {
      OR: [{ busId }, { busId: null, tour: { busId } }],
    },
    select: { id: true, tourId: true, busId: true, tour: { select: { bookingType: true } } },
  });
  for (const d of departures) {
    if (d.tour.bookingType !== "KOLTUK") continue;
    const bus = await prisma.bus.findUnique({ where: { id: busId } });
    if (!bus) continue;
    await syncDepartureSeats(d.tourId, d.id, {
      vehicleType: bus.vehicleType,
      seatRows: bus.seatRows,
      backRowFull: bus.backRowFull,
      seatMap: parseSeatMap(bus.seatMap),
    });
  }
}

// Seferleri kaydet. Rezervasyonu olan sefer silinmez; formdan çıkarılmışsa
// satışa kapatılır. Yeni seferler için koltuklar otomatik üretilir.
async function saveDepartures(tourId: string, raw: string, seat: SeatConfig) {
  const submitted = parseDepartures(raw);
  const existing = await prisma.tourDeparture.findMany({
    where: { tourId },
    include: { _count: { select: { bookings: true } } },
  });
  const existingById = new Map(existing.map((d) => [d.id, d]));
  const keptIds = new Set<string>();

  for (let i = 0; i < submitted.length; i++) {
    const d = submitted[i];
    const current = d.id ? existingById.get(d.id) : undefined;
    // Koltuk düzeni seferin otobüsünden (yoksa turun otobüsünden) gelir.
    const layout = await resolveSeatLayout(seat, d.busId);
    if (current) {
      keptIds.add(current.id);
      await prisma.tourDeparture.update({
        where: { id: current.id },
        data: {
          departureDate: d.departureDate,
          returnDate: d.returnDate,
          capacity: seat.bookingType === "KONTENJAN" ? d.capacity : null,
          status: d.status,
          sortOrder: i,
          busId: d.busId,
        },
      });
      // Otobüs/düzen değiştiyse (ve satış yoksa) koltukları güncelle.
      await syncDepartureSeats(tourId, current.id, layout);
    } else {
      const created = await prisma.tourDeparture.create({
        data: {
          tourId,
          departureDate: d.departureDate,
          returnDate: d.returnDate,
          capacity: seat.bookingType === "KONTENJAN" ? d.capacity : null,
          status: d.status,
          sortOrder: i,
          busId: d.busId,
        },
      });
      keptIds.add(created.id);
      if (layout) {
        await generateSeats(tourId, created.id, layout);
      }
    }
  }

  // Formdan çıkarılan seferler: rezervasyonu varsa sil(me) — satışa kapat.
  for (const d of existing) {
    if (keptIds.has(d.id)) continue;
    if (d._count.bookings > 0) {
      await prisma.tourDeparture.update({
        where: { id: d.id },
        data: { status: "KAPALI" },
      });
    } else {
      await prisma.tourDeparture.delete({ where: { id: d.id } });
    }
  }

  // Hiç sefer kalmadıysa turun kendi tarihinden bir sefer aç (veri tutarlılığı).
  const remaining = await prisma.tourDeparture.count({ where: { tourId } });
  if (remaining === 0) {
    const tour = await prisma.tour.findUnique({ where: { id: tourId } });
    if (tour) {
      const created = await prisma.tourDeparture.create({
        data: {
          tourId,
          departureDate: tour.departureDate,
          returnDate: tour.returnDate,
          capacity: tour.bookingType === "KONTENJAN" ? tour.capacity : null,
        },
      });
      const layout = await resolveSeatLayout(seat, null);
      if (layout) {
        await generateSeats(tourId, created.id, layout);
      }
    }
  }

  await syncTourDates(tourId);
}

// Tour.departureDate/returnDate'i satışa açık en yakın seferden güncelle.
async function syncTourDates(tourId: string) {
  // Turun listelerde görünen tarihi: satışa açık EN YAKIN GELECEK sefer.
  // Böyle bir sefer yoksa (tur arşivdeyse) en son sefer.
  const upcoming = await prisma.tourDeparture.findFirst({
    where: { tourId, status: "AKTIF", departureDate: { gte: new Date() } },
    orderBy: { departureDate: "asc" },
  });
  const primary =
    upcoming ??
    (await prisma.tourDeparture.findFirst({
      where: { tourId },
      orderBy: { departureDate: "desc" },
    }));
  if (!primary) return;
  await prisma.tour.update({
    where: { id: tourId },
    data: { departureDate: primary.departureDate, returnDate: primary.returnDate },
  });
}

interface PlaceInput {
  type: string;
  name: string;
  address?: string;
  mapQuery?: string;
  nights?: number;
  price?: number;
  boardingTime?: string; // BINIS için "HH:MM"
  showOnMap?: boolean; // GEZI için
}

// Form'dan gelen JSON durak/otel listesini kaydet (önce mevcutları sil).
async function savePlaces(tourId: string, raw: string) {
  let places: PlaceInput[] = [];
  try {
    const parsed = JSON.parse(raw || "[]");
    if (Array.isArray(parsed)) places = parsed;
  } catch {
    places = [];
  }
  await prisma.tourPlace.deleteMany({ where: { tourId } });
  const valid = places.filter((p) => p.name?.trim());
  if (valid.length === 0) return;
  await prisma.tourPlace.createMany({
    data: valid.map((p, i) => {
      const type = p.type === "OTEL" ? "OTEL" : p.type === "BINIS" ? "BINIS" : "GEZI";
      const time = p.boardingTime?.trim();
      return {
        tourId,
        type,
        name: p.name.trim(),
        address: p.address?.trim() || null,
        mapQuery: (p.mapQuery?.trim() || p.address?.trim() || p.name.trim()) || null,
        nights: type === "OTEL" && p.nights ? Number(p.nights) : null,
        price: type === "BINIS" && p.price ? Math.round(Number(p.price)) : null,
        // Biniş saati yalnız biniş noktalarında ve "HH:MM" biçiminde tutulur.
        boardingTime: type === "BINIS" && time && isValidClockTime(time) ? time : null,
        // Gezilecek yer haritada gösterilsin mi (diğer tiplerde her zaman evet).
        showOnMap: type === "GEZI" ? p.showOnMap !== false : true,
        sortOrder: i,
      };
    }),
  });
}

// Bir seferin koltuklarını üret (koltuklar sefere bağlıdır).
async function generateSeats(tourId: string, departureId: string, layout: SeatLayout) {
  const data = layoutCodes(layout).map((code) => ({
    tourId,
    departureId,
    code,
    status: "BOS",
  }));
  if (data.length) await prisma.seat.createMany({ data });
}

function seatConfigOf(data: {
  bookingType: string;
  busId?: string | null;
  vehicleType?: string | null;
  seatRows?: number | null;
  backRowFull?: boolean;
}): SeatConfig {
  return {
    bookingType: data.bookingType,
    busId: data.busId ?? null,
    vehicleType: data.vehicleType ?? null,
    seatRows: data.seatRows ?? null,
    backRowFull: data.backRowFull ?? false,
  };
}

export async function createTour(fd: FormData) {
  await requireAdmin();

  // Veritabanı işi ayrı: redirect() kendi sinyalini throw ettiği için ASLA
  // try bloğunun içinde çağrılmamalı, yoksa başarılı kayıt hataya düşer.
  let tourId: string;
  try {
    const data = await tourDataFromForm(fd);
    const slug = await uniqueSlug(data.title);
    const tour = await prisma.tour.create({ data: { ...data, slug } });
    // Koltuklar sefer bazlı üretilir; saveDepartures her yeni sefer için üretir.
    await saveDepartures(tour.id, str(fd, "departures"), seatConfigOf(data));
    await savePlaces(tour.id, str(fd, "places"));
    tourId = tour.id;
  } catch (e) {
    const ref = newErrorRef();
    console.error("[tur oluşturma hatası]", ref, e);
    redirect(`/admin/turlar/yeni?hata=${encodeURIComponent(tourSaveErrorMessage(e, ref))}`);
  }

  revalidatePath("/");
  revalidatePath("/admin/turlar");
  revalidatePath(`/admin/turlar/${tourId}`);
  redirect("/admin/turlar");
}

export async function updateTour(id: string, fd: FormData) {
  await requireAdmin();

  try {
    const data = await tourDataFromForm(fd);
    const slug = await uniqueSlug(data.title, id);

    await prisma.tour.update({ where: { id }, data: { ...data, slug } });
    await saveDepartures(id, str(fd, "departures"), seatConfigOf(data));

    // Koltuklar saveDepartures içinde her seferin kendi aracına göre güncellenir
    // (satışı olan sefere dokunulmaz).
    await savePlaces(id, str(fd, "places"));
  } catch (e) {
    const ref = newErrorRef();
    console.error("[tur güncelleme hatası]", ref, e);
    redirect(`/admin/turlar/${id}?hata=${encodeURIComponent(tourSaveErrorMessage(e, ref))}`);
  }

  revalidatePath("/");
  revalidatePath("/admin/turlar");
  revalidatePath(`/admin/turlar/${id}`);
  redirect("/admin/turlar");
}

// Silme artık KALICI DEĞİL: kayıt çöp kutusuna taşınır ve 25 gün içinde geri
// alınabilir (bkz. lib/trash.ts). Turun seferleri, koltukları ve
// rezervasyonları olduğu gibi durur — kalıcı silinene kadar hiçbir satır
// kaybolmaz.
export async function deleteTour(id: string) {
  await requireAdmin();
  const res = await softDeleteRecord("Tour", id);
  if (!res.ok) throw new Error(res.error);
  revalidatePath("/");
  revalidatePath("/admin/turlar");
  revalidatePath("/admin/son-silinenler");
}

// ---- KOLTUK YÖNETİMİ (BLOKE) ----
// Acente görevlisi ön/istenen koltukları online satışa kapatır (BLOKE) veya açar (BOS).
// Satılı/kilitli koltuklara dokunulmaz.
export async function toggleSeatBlock(
  tourId: string,
  departureId: string,
  code: string,
  block: boolean
) {
  await requireAdmin();
  await prisma.seat.updateMany({
    where: { tourId, departureId, code, status: block ? "BOS" : "BLOKE" },
    data: { status: block ? "BLOKE" : "BOS" },
  });
  revalidatePath(`/admin/turlar/${tourId}/koltuklar`);
  revalidatePath("/");
}

// ---- OTOBÜSLER (FİLO) ----
// Araç tanımı koltuk düzenini ve plakayı taşır. Turlar/seferler buradan araç
// seçer; koltuk şeması araca göre birebir oluşur ve hatırlatma mesajlarında
// plaka yazılır.

// Koltuk planı formdan JSON olarak gelir (BusForm'daki çizim aracı). Gönderilmişse
// geçerli olmak zorunda: bozuk plan sessizce eski düzene düşürülmez.
function busDataFromForm(fd: FormData) {
  const vehicleType = str(fd, "vehicleType") || "OTOBUS";
  const rawMap = str(fd, "seatMap");
  const seatMap = parseSeatMap(rawMap);
  const seatMapError =
    rawMap.trim() && !seatMap
      ? "Koltuk planı geçersiz: numaralar 1–999 arası ve tekrarsız olmalı, en az bir koltuk bulunmalı."
      : null;
  const seatRows = seatMap ? seatMap.length : Math.max(1, num(fd, "seatRows") || 12);
  const door = optNum(fd, "doorAfterRow");
  return {
    data: {
      name: str(fd, "name"),
      plate: str(fd, "plate").toLocaleUpperCase("tr"),
      vehicleType,
      seatLayout: seatMap
        ? seatMapLayoutLabel(seatMap)
        : VEHICLES[vehicleType as VehicleType]?.layout ?? VEHICLES.OTOBUS.layout,
      seatRows,
      doorAfterRow: door != null && door >= 1 && door <= seatRows ? door : null,
      backRowFull: seatMap ? false : str(fd, "backRowFull") === "on",
      seatMap: seatMap ? JSON.stringify(seatMap) : null,
      notes: str(fd, "notes"),
      active: fd.get("active") === "on",
    },
    seatMapError,
  };
}

// Bir aracın koltuk kodları (serbest plan ya da eski harfli düzen).
function busCodes(b: {
  vehicleType: string;
  seatRows: number;
  backRowFull: boolean;
  seatMap: string | null;
}): string[] {
  const map = parseSeatMap(b.seatMap);
  return map
    ? seatMapCodes(map)
    : seatCodes((b.vehicleType as VehicleType) in VEHICLES ? (b.vehicleType as VehicleType) : "OTOBUS", b.seatRows, b.backRowFull);
}

// Sahipsiz dolu koltukları boşalt — koltuk tahtasındaki turuncu "tutarsız
// kayıt" uyarısının düzeltme düğmesi. Geçmişte koltuğu bırakmadan silinmiş
// rezervasyonların kalıntısını temizler (bkz. lib/booking.ts releaseOrphanSeats).
export async function releaseOrphanSeatsAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const departureId = str(fd, "departureId");
  if (!departureId) return { ok: false, error: "Sefer belirtilmedi." };

  const res = await releaseOrphanSeats(departureId);
  revalidatePath("/admin/turlar", "layout");
  revalidatePath("/turlar", "layout");
  revalidatePath("/");

  if (res.released === 0)
    return { ok: true, message: "Boşaltılacak sahipsiz koltuk bulunmadı." };
  return {
    ok: true,
    message: `${res.released} sahipsiz koltuk satışa açıldı: ${res.codes.join(", ")}`,
  };
}

export async function createBus(fd: FormData) {
  await requireAdmin();
  const { data, seatMapError } = busDataFromForm(fd);
  if (seatMapError) {
    redirect(`/admin/otobusler/yeni?hata=${encodeURIComponent(seatMapError)}`);
  }
  if (!data.name || !data.plate) {
    redirect(
      `/admin/otobusler?hata=${encodeURIComponent("Otobüs adı ve plaka zorunludur.")}`
    );
  }
  await prisma.bus.create({ data });
  revalidatePath("/admin/otobusler");
  revalidatePath("/admin/turlar");
  redirect("/admin/otobusler");
}

export async function updateBus(id: string, fd: FormData) {
  await requireAdmin();
  const { data, seatMapError } = busDataFromForm(fd);
  if (seatMapError) {
    redirect(`/admin/otobusler/${id}?hata=${encodeURIComponent(seatMapError)}`);
  }
  if (!data.name || !data.plate) {
    redirect(
      `/admin/otobusler/${id}?hata=${encodeURIComponent("Otobüs adı ve plaka zorunludur.")}`
    );
  }

  // Koltuk NUMARALARI değişiyorsa, bu aracı kullanan bir seferde satılmış/kilitli/
  // kapalı koltuk varken izin verilmez: seferdeki koltuklar eski numaralarla
  // kayıtlı, yeni plan onları göstermez ve dolu koltuk boş görünürdü.
  // (Yalnız yerleşim/kapı değişip numaralar aynı kalıyorsa serbest.)
  const before = await prisma.bus.findUnique({ where: { id } });
  if (before) {
    const oldCodes = new Set(busCodes(before));
    const newCodes = busCodes(data);
    const sameCodes =
      oldCodes.size === newCodes.length && newCodes.every((c) => oldCodes.has(c));
    if (!sameCodes) {
      const activeSeats = await prisma.seat.count({
        where: {
          status: { not: "BOS" },
          departure: { OR: [{ busId: id }, { busId: null, tour: { busId: id } }] },
        },
      });
      if (activeSeats > 0) {
        redirect(
          `/admin/otobusler/${id}?hata=${encodeURIComponent(
            `Bu otobüsü kullanan seferlerde ${activeSeats} satılmış/kilitli/kapalı koltuk var; koltuk numaralarını değiştirmek mevcut satışları bozar. Numaraları aynı bırakıp yalnız yerleşimi/kapıyı değiştirebilir ya da yeni bir otobüs ekleyip seferde onu seçebilirsiniz.`
          )}`
        );
      }
    }
  }
  await prisma.bus.update({ where: { id }, data });

  // Düzen değiştiyse bu otobüsü kullanan ve HENÜZ SATIŞ OLMAYAN seferlerin
  // koltuklarını yeniden üret; satış başlamış seferlere dokunulmaz.
  await regenerateSeatsForBus(id);

  revalidatePath("/admin/otobusler");
  revalidatePath("/admin/turlar");
  redirect("/admin/otobusler");
}

export async function deleteBus(id: string) {
  await requireAdmin();
  // Kullanımdaki otobüs silinmez (turların/seferlerin düzeni bozulmasın).
  const [tourCount, departureCount] = await Promise.all([
    prisma.tour.count({ where: { busId: id } }),
    prisma.tourDeparture.count({ where: { busId: id } }),
  ]);
  if (tourCount + departureCount > 0) {
    redirect(
      `/admin/otobusler?hata=${encodeURIComponent(
        `Bu otobüs ${tourCount + departureCount} tur/seferde kullanılıyor. Silmek yerine "Pasif" yapın.`
      )}`
    );
  }
  const res = await softDeleteRecord("Bus", id);
  if (!res.ok) throw new Error(res.error);
  revalidatePath("/admin/otobusler");
  revalidatePath("/admin/son-silinenler");
}

export async function toggleBus(id: string, active: boolean) {
  await requireAdmin();
  await prisma.bus.update({ where: { id }, data: { active } });
  revalidatePath("/admin/otobusler");
}

// ---- AFİŞ ----

export async function createBanner(fd: FormData) {
  await requireAdmin();
  await prisma.banner.create({
    data: {
      title: str(fd, "title"),
      subtitle: str(fd, "subtitle"),
      image: str(fd, "image"),
      linkUrl: str(fd, "linkUrl"),
      sortOrder: num(fd, "sortOrder"),
      active: fd.get("active") === "on",
    },
  });
  revalidatePath("/");
  revalidatePath("/admin/afisler");
  redirect("/admin/afisler");
}

export async function updateBanner(id: string, fd: FormData) {
  await requireAdmin();
  await prisma.banner.update({
    where: { id },
    data: {
      title: str(fd, "title"),
      subtitle: str(fd, "subtitle"),
      image: str(fd, "image"),
      linkUrl: str(fd, "linkUrl"),
      sortOrder: num(fd, "sortOrder"),
      active: fd.get("active") === "on",
    },
  });
  revalidatePath("/");
  revalidatePath("/admin/afisler");
  redirect("/admin/afisler");
}

export async function deleteBanner(id: string) {
  await requireAdmin();
  const res = await softDeleteRecord("Banner", id);
  if (!res.ok) throw new Error(res.error);
  revalidatePath("/");
  revalidatePath("/admin/afisler");
  revalidatePath("/admin/son-silinenler");
}

export async function toggleBanner(id: string, active: boolean) {
  await requireAdmin();
  await prisma.banner.update({ where: { id }, data: { active } });
  revalidatePath("/");
  revalidatePath("/admin/afisler");
}

// ---- ÖZELLİKLER (AMENITY) ----

export async function createAmenity(fd: FormData) {
  await requireAdmin();
  const name = str(fd, "name");
  if (!name) redirect("/admin/ozellikler");
  await prisma.amenity.create({
    data: {
      name,
      icon: str(fd, "icon"),
      sortOrder: num(fd, "sortOrder"),
      active: fd.get("active") === "on",
    },
  });
  revalidatePath("/admin/ozellikler");
  revalidatePath("/admin/turlar");
  redirect("/admin/ozellikler");
}

export async function updateAmenity(id: string, fd: FormData) {
  await requireAdmin();
  const name = str(fd, "name");
  if (!name) redirect(`/admin/ozellikler/${id}`);
  await prisma.amenity.update({
    where: { id },
    data: {
      name,
      icon: str(fd, "icon"),
      sortOrder: num(fd, "sortOrder"),
      active: fd.get("active") === "on",
    },
  });
  revalidatePath("/admin/ozellikler");
  revalidatePath("/admin/turlar");
  redirect("/admin/ozellikler");
}

export async function deleteAmenity(id: string) {
  await requireAdmin();
  const res = await softDeleteRecord("Amenity", id);
  if (!res.ok) throw new Error(res.error);
  revalidatePath("/admin/ozellikler");
  revalidatePath("/admin/turlar");
  revalidatePath("/admin/son-silinenler");
}

export async function toggleAmenity(id: string, active: boolean) {
  await requireAdmin();
  await prisma.amenity.update({ where: { id }, data: { active } });
  revalidatePath("/admin/ozellikler");
  revalidatePath("/admin/turlar");
}

// ---- REZERVASYON ----

// "YYYY-MM-DD" biçiminde, geçmişte ve makul aralıkta bir tarih mi?
// Geçersizse yolcu tam ücrete yazılır (uydurma tarihle indirim alınamaz).
function isValidBirthDate(value?: string): boolean {
  const v = value?.trim();
  if (!v || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00`);
  if (Number.isNaN(d.getTime())) return false;
  const now = new Date();
  if (d > now) return false; // gelecekte doğmuş yolcu yok
  return d.getFullYear() >= 1900;
}


interface ManualPassengerInput {
  firstName?: string;
  lastName?: string;
  idNumber?: string;
  seatCode?: string;
  gender?: "E" | "K";
  // Doğum tarihi elden satışta da alınır: yaş bandı (0-3 ücretsiz, 4-6 %50)
  // ve yaş doğrulama bundan hesaplanıyor. Alınmadığı sürece elden satılan
  // çocuk yolcu tam ücrete yazılıyordu.
  birthDate?: string;
  // Görevli yaşı belgeden doğruladı mı (indirim bunu gerektiriyor).
  ageDocumentVerified?: boolean;
}

export async function createManualBooking(fd: FormData) {
  await requireAdmin();

  const tourId = str(fd, "tourId");
  const tour = await prisma.tour.findUnique({ where: { id: tourId } });
  if (!tour) {
    redirect(
      `/admin/rezervasyonlar/yeni?hata=${encodeURIComponent("Tur bulunamadı.")}`
    );
  }

  let rawPassengers: ManualPassengerInput[] = [];
  try {
    const parsed = JSON.parse(str(fd, "passengers") || "[]");
    if (Array.isArray(parsed)) rawPassengers = parsed;
  } catch {
    rawPassengers = [];
  }

  const passengers = rawPassengers
    .filter((p) => p.firstName?.trim() && p.lastName?.trim())
    .map((p) => ({
      firstName: p.firstName!.trim(),
      lastName: p.lastName!.trim(),
      idNumber: p.idNumber?.trim() || undefined,
      seatCode: p.seatCode?.trim() || undefined,
      gender: p.gender === "E" || p.gender === "K" ? p.gender : undefined,
      // Biçimi geçersizse YOK sayılır — uydurma tarih indirim sağlamaz
      // (createPendingBooking belge adlarında da aynı kuralı uyguluyor).
      birthDate: isValidBirthDate(p.birthDate) ? p.birthDate!.trim() : undefined,
      ageDocumentVerified: p.ageDocumentVerified === true,
    }));

  let seatCodes: string[] = [];
  try {
    const parsed = JSON.parse(str(fd, "seatCodes") || "[]");
    if (Array.isArray(parsed)) seatCodes = parsed.map((c) => String(c));
  } catch {
    seatCodes = [];
  }

  const totalRaw = fd.get("totalAmount");
  const totalOverride =
    totalRaw != null && totalRaw !== "" ? Number(totalRaw) : null;

  // Şimdi ELDEN ALINAN tutar. Boş bırakılırsa tamamı tahsil edilmiş sayılır
  // (peşin satış). Toplamdan küçükse rezervasyon açık bakiyeli kaydedilir.
  const collectedRaw = fd.get("collectedAmount");
  const collectedAmount =
    collectedRaw != null && collectedRaw !== "" ? Number(collectedRaw) : null;

  const methodRaw = str(fd, "paymentMethod");
  const method: "NAKIT" | "HAVALE" | "KREDI_KARTI" =
    methodRaw === "HAVALE" || methodRaw === "KREDI_KARTI" ? methodRaw : "NAKIT";

  const base = {
    tourId,
    departureId: str(fd, "departureId") || undefined,
    contactName: str(fd, "contactName"),
    contactPhone: str(fd, "contactPhone"),
    contactEmail: str(fd, "contactEmail"),
    passengers,
    seatCodes: tour!.bookingType === "KOLTUK" ? seatCodes : undefined,
    quantity: tour!.bookingType === "KONTENJAN" ? num(fd, "quantity") : undefined,
    totalOverride,
    collectedAmount,
  };

  const back = (error: string) =>
    `/admin/rezervasyonlar/yeni?tur=${tourId}&hata=${encodeURIComponent(error)}`;

  // Rıza teyidi SUNUCUDA zorunlu — formdaki kutu atlanabilir. Elden satışta
  // teyidi görevli verir; kayda görevlinin isteğinin IP'si işlenir.
  const consentCheck = checkConsent(fd, clientIpFrom(await headers()));
  if (!consentCheck.ok) redirect(back(consentCheck.error));
  const base2 = { ...base, consent: consentCheck.consent };

  // Kredi kartı: iyzico güvenli ödeme sayfasına yönlendir (kart orada girilir).
  if (method === "KREDI_KARTI") {
    const contactEmail = str(fd, "contactEmail");
    if (!/^\S+@\S+\.\S+$/.test(contactEmail) || !isValidPhone(str(fd, "contactPhone"))) {
      redirect(back("Kredi kartı ödemesi için geçerli bir e-posta ve cep telefonu girilmeli (iyzico zorunlu tutar)."));
    }
    const card = await createManualCardBooking(base2);
    if (!card.ok) redirect(back(card.error));

    const h = await headers();
    const proto = h.get("x-forwarded-proto") ?? "http";
    const host = h.get("host") ?? "localhost:3000";
    let redirectUrl: string | null = null;
    try {
      ({ redirectUrl } = await startPayment({
        bookingId: card.bookingId,
        // Kısmi tahsilatta karttan yalnız alınan kısım çekilir.
        amount: card.dueNow,
        currency: tour!.currency,
        contactName: base.contactName,
        contactEmail: base.contactEmail,
        contactPhone: base.contactPhone,
        ip: clientIpFrom(h) ?? undefined,
        tourTitle: tour!.title,
        baseUrl: `${proto}://${host}`,
      }));
    } catch (e) {
      // iyzico başlatılamadı: kilitli koltukları geri bırak, görevliye nedeni göster.
      await cancelBooking(card.bookingId);
      redirect(back(`iyzico ödeme sayfası açılamadı: ${e instanceof Error ? e.message : "bilinmeyen hata"}`));
    }
    revalidatePath("/admin/rezervasyonlar");
    redirect(redirectUrl!);
  }

  const result = await createManualPaidBooking({ ...base2, paymentMethod: method });
  if (!result.ok) {
    redirect(back(result.error));
  }

  revalidatePath("/admin/rezervasyonlar");
  revalidatePath("/");
  redirect("/admin/rezervasyonlar");
}

// ---- YAŞ DOĞRULAMA (çocuk / bebek) ----
// Görevli, müşterinin yüklediği kimlik belgesini panelde görüp yaşı onaylar.
// Onay yalnız bir kayıt/işaret: fiyat rezervasyon anında belgeye göre
// hesaplandığı için burada tutar değişmez.
export async function setPassengerAgeVerified(
  passengerId: string,
  verified: boolean
) {
  await requireAdmin();
  const passenger = await prisma.passenger.update({
    where: { id: passengerId },
    data: { ageVerified: verified },
    select: { bookingId: true },
  });
  revalidatePath(`/admin/rezervasyonlar/${passenger.bookingId}`);
  revalidatePath("/admin/rezervasyonlar");
}

// Kimlik belgesini kalıcı olarak sil (KVKK: iş bittiğinde belgeyi tutmayın).
// Onay kaydı (ageVerified) korunur; yalnız dosya ve referansı kaldırılır.
export async function deletePassengerDocument(passengerId: string) {
  await requireAdmin();
  const passenger = await prisma.passenger.findUnique({
    where: { id: passengerId },
    select: { bookingId: true, idDocument: true },
  });
  if (!passenger) return;

  if (passenger.idDocument) {
    const { idDocumentPath } = await import("@/lib/id-documents");
    const filePath = idDocumentPath(passenger.idDocument);
    if (filePath) {
      const { unlink } = await import("node:fs/promises");
      await unlink(filePath).catch(() => {
        // Dosya zaten yoksa sorun değil; referansı temizlemeye devam et.
      });
    }
  }
  await prisma.passenger.update({
    where: { id: passengerId },
    data: { idDocument: null },
  });
  revalidatePath(`/admin/rezervasyonlar/${passenger.bookingId}`);
}

// Durum değişikliği. İPTAL burada ELE ALINMAZ: iptal koltuk boşaltma, puan
// geri alımı ve müşteri bildirimi gerektirdiği için cancelBookingAction'a
// aittir. Buraya "IPTAL" gelirse sessizce yanlış iş yapmak yerine reddediyoruz.
export async function setBookingStatus(id: string, status: string) {
  await requireAdmin();
  if (status === "IPTAL") {
    throw new Error(
      "İptal için cancelBookingAction kullanılmalı (koltuk boşaltma ve bildirim gerekiyor)."
    );
  }
  // Hedef durum ne olursa olsun: mevcut durumu IPTAL olan bir rezervasyon
  // buradan değiştirilemez. İptalde koltuk zaten BOS'a alınmıştır — kaydı
  // "ödendi" gibi bir duruma geri çekmek koltuğun ikinci kez satılmış
  // olabileceği gerçeğini gizler (otobüste iki yolcu tek koltuk). İptal
  // edilmiş bir rezervasyon yeniden aktifleştirilemez; gerekirse yeni bir
  // rezervasyon açılmalı.
  const current = await prisma.booking.findUnique({
    where: { id },
    select: { status: true },
  });
  if (current?.status === "IPTAL") {
    throw new Error(
      "Bu rezervasyon iptal edilmiş; durumu buradan değiştirilemez. İptal edilmiş rezervasyon yeniden aktifleştirilemez — gerekirse müşteri için yeni bir rezervasyon açın."
    );
  }
  await prisma.booking.update({ where: { id }, data: { status } });
  revalidatePath("/admin/rezervasyonlar");
  revalidatePath(`/admin/rezervasyonlar/${id}`);
}

// Görevli iptali: koltuğu serbest bırakır, puanı geri alır, müşteriye
// gerekçeli iptal e-postası gönderir. useActionState imzası.
export async function cancelBookingAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();

  const bookingId = String(fd.get("bookingId") ?? "").trim();
  const reason = String(fd.get("reason") ?? "").trim();
  if (!bookingId) return { ok: false, error: "Rezervasyon belirtilmedi." };
  if (!reason) return { ok: false, error: "İptal nedeni yazılmalı — bu metin müşteriye gidiyor." };

  const res = await cancelBookingByAdmin(bookingId, reason);
  if (!res.ok) return { ok: false, error: res.error ?? "İptal edilemedi." };

  revalidatePath("/admin/rezervasyonlar");
  revalidatePath(`/admin/rezervasyonlar/${bookingId}`);
  // İptal koltukları boşalttığı için koltuk tahtası da tazelenmeli — iptal
  // oradaki panelden de tetiklenebiliyor.
  revalidatePath("/admin/turlar", "layout");
  revalidatePath("/");

  return {
    ok: true,
    message: "Rezervasyon iptal edildi, koltuklar serbest bırakıldı ve müşteriye bilgi e-postası gönderildi.",
  };
}

export async function changeBookingSeatAction(_prev: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  const bookingId = str(fd, "bookingId");
  const passengerId = str(fd, "passengerId");
  const seatCode = str(fd, "seatCode");
  if (!bookingId || !passengerId || !seatCode) return { error: "Yolcu ve yeni koltuk seçin." };
  const result = await changeBookingSeat(bookingId, passengerId, seatCode);
  if (!result.ok) return { error: result.error };
  revalidatePath("/admin/rezervasyonlar");
  revalidatePath(`/admin/rezervasyonlar/${bookingId}`);
  revalidatePath("/turlar", "layout");
  revalidatePath("/hesabim", "layout");
  revalidatePath("/rezervasyon/basarili");
  return { ok: true, message: "Koltuk değiştirildi." };
}

export async function deleteBooking(id: string) {
  await requireAdmin();
  // Rezervasyon artık ÇÖP KUTUSUNA taşınıyor (kalıcı silinmiyor): 25 gün
  // içinde Son Silinenler'den geri alınabilir. Koltuklar silme ANINDA serbest
  // bırakılır (lib/trash.ts → releaseBookingResources) — 25 gün boyunca dolu
  // tutulsaydı o yerler satılamazdı. Kalıcı silme Son Silinenler'den yapılır.
  const res = await softDeleteRecord("Booking", id);
  if (!res.ok) throw new Error(res.error ?? "Rezervasyon silinemedi.");
  revalidatePath("/admin/rezervasyonlar");
  // Koltuklar boşaldı: tur sayfası ve koltuk tahtası tazelenmeli.
  revalidatePath("/admin/turlar", "layout");
  revalidatePath("/admin/son-silinenler");
  revalidatePath("/turlar", "layout");
  revalidatePath("/hesabim", "layout");
  revalidatePath("/");
  redirect("/admin/rezervasyonlar");
}

// ---- DEVİR ----
//
// Admin devri müşteri devriyle AYNI kurallara tabi (lib/transfer.ts): ödenmiş
// + bakiyesiz + kalkışa 24 saatten fazla + aynı yaş bandı. Admin'in ek
// yetkisi BAŞKA TURA devir yapabilmesi ve fiyat farkını kapatabilmesi.

export interface AdminTransferState extends FormState {
  suggestedSeats?: string[];
  priceDifference?: number;
}

export async function adminTransferAction(
  _prev: AdminTransferState,
  fd: FormData
): Promise<AdminTransferState> {
  await requireAdmin();
  const email = (await getSessionEmail()) ?? "admin";

  const bookingId = str(fd, "bookingId");
  const passengerId = str(fd, "passengerId");
  if (!bookingId || !passengerId)
    return { ok: false, error: "Rezervasyon ve yolcu seçilmeli." };

  const nat = str(fd, "nationality") === "FOREIGN" ? "FOREIGN" : "TC";
  const to: TransferTarget = {
    firstName: str(fd, "firstName"),
    lastName: str(fd, "lastName"),
    email: str(fd, "email"),
    phone: str(fd, "phone"),
    gender: str(fd, "gender") === "K" ? "K" : "E",
    idNumber: str(fd, "idNumber"),
    nationality: nat,
    country: nat === "FOREIGN" ? str(fd, "country") : "Türkiye",
    birthDate: str(fd, "birthDate") || undefined,
  };

  // Hedef tur seçilmişse BAŞKA tura devir; boşsa aynı turda.
  const targetTourId = str(fd, "targetTourId") || undefined;
  const targetDepartureId = str(fd, "targetDepartureId") || undefined;
  if (targetTourId && !targetDepartureId)
    return { ok: false, error: "Hedef turun seferini seçin." };

  const res = await transferPassenger({
    bookingId,
    passengerId,
    to,
    newSeatCode: str(fd, "newSeatCode") || undefined,
    targetTourId,
    targetDepartureId,
    actor: "ADMIN",
    actorEmail: email,
    note: str(fd, "note"),
  });
  if (!res.ok)
    return { ok: false, error: res.error, suggestedSeats: res.suggestedSeats };

  try {
    const { sendTransferReceived, sendTransferSent, sendTransferAdminNotice } = await import(
      "@/lib/notifications"
    );
    await sendTransferReceived(res.transferId);
    await sendTransferSent(res.transferId);
    await sendTransferAdminNotice(res.transferId);
  } catch (e) {
    console.error("[Devir bildirimi gönderilemedi]", e);
  }

  revalidatePath("/admin/rezervasyonlar");
  revalidatePath(`/admin/rezervasyonlar/${bookingId}`);
  if (res.targetBookingId) revalidatePath(`/admin/rezervasyonlar/${res.targetBookingId}`);
  revalidatePath("/admin/turlar", "layout");
  revalidatePath("/turlar", "layout");
  revalidatePath("/hesabim", "layout");

  const farkMesaji =
    res.priceDifference > 0
      ? ` Müşteri ${res.priceDifference.toLocaleString("tr-TR")} ₺ borçlu — fark tahsil edilmeli.`
      : res.priceDifference < 0
      ? ` Müşteriye ${Math.abs(res.priceDifference).toLocaleString("tr-TR")} ₺ iade edilecek (7 iş günü).`
      : "";

  return {
    ok: true,
    message: `Devir tamamlandı ve taraflara e-posta gönderildi.${farkMesaji}`,
    priceDifference: res.priceDifference,
  };
}

// Fiyat farkını kapat: borcu tahsil et ya da iadeyi işaretle.
export async function settleTransferAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const transferId = str(fd, "transferId");
  if (!transferId) return { ok: false, error: "Devir kaydı belirtilmedi." };

  const methodRaw = str(fd, "method");
  const method = isCollectionMethod(methodRaw) ? methodRaw : "NAKIT";

  const res = await settleTransferDifference(transferId, {
    method,
    note: str(fd, "note") || undefined,
  });
  if (!res.ok) return { ok: false, error: res.error ?? "Fark kapatılamadı." };

  revalidatePath("/admin/rezervasyonlar");
  return { ok: true, message: "Fiyat farkı kapatıldı ve tahsilat defterine işlendi." };
}

// ---- KUPON VE PUAN ----

// Admin kuponu: kampanya, özür ya da telefonla verilen indirim. Puan
// karşılığı DEĞİL (bkz. lib/coupons.ts createAdminCoupon).
export async function createCouponAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const amount = num(fd, "amount");
  const userId = str(fd, "userId") || null;
  const gun = num(fd, "expiresInDays");
  // Kampanya adı (kod) ve adet. Kod boş bırakılırsa rastgele kod üretilir;
  // adet 1'den büyükse kod numaralandırılır (GBT110-001…). Bkz. lib/coupons.ts
  const code = str(fd, "code") || null;
  const count = Math.max(1, num(fd, "count") || 1);

  const res = await createAdminCoupons({
    amount,
    note: str(fd, "note"),
    userId,
    code,
    count,
    // Gün verilmezse süresiz.
    expiresAt: gun > 0 ? new Date(Date.now() + gun * 86400000) : null,
  });
  if (!res.ok) return { ok: false, error: res.error };

  revalidatePath("/admin/kuponlar");
  if (userId) revalidatePath(`/admin/uyeler/${userId}`);

  // Tek kuponda kodu yaz; toplu üretimde ilk-son aralığını göster (100 kodu
  // mesaja sığdırmanın anlamı yok, liste aşağıda duruyor).
  const message =
    res.codes.length === 1
      ? `Kupon oluşturuldu: ${res.codes[0]} (${amount} ₺)`
      : `${res.codes.length} adet ${amount} ₺ kupon oluşturuldu: ` +
        `${res.codes[0]} … ${res.codes[res.codes.length - 1]}`;

  return { ok: true, message };
}

export async function cancelCouponAction(id: string) {
  await requireAdmin();
  // Kullanılmış kupon iptal EDİLEMEZ: rezervasyonun tutarı o indirimle
  // hesaplandı, kuponu geçersiz kılmak muhasebeyi kayda uymaz hâle getirir.
  const coupon = await prisma.coupon.findUnique({
    where: { id },
    select: { status: true },
  });
  if (!coupon) throw new Error("Kupon bulunamadı.");
  if (coupon.status === "KULLANILDI")
    throw new Error(
      "Kullanılmış kupon iptal edilemez — rezervasyon tutarı bu indirimle hesaplandı."
    );

  await prisma.coupon.update({ where: { id }, data: { status: "IPTAL" } });
  revalidatePath("/admin/kuponlar");
}

// Üyenin puanını elle ekle/çıkar.
export async function adjustPointsAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const userId = str(fd, "userId");
  const delta = num(fd, "delta");
  if (!userId) return { ok: false, error: "Üye belirtilmedi." };

  const res = await adjustUserPoints(userId, delta, str(fd, "note"));
  if (!res.ok) return { ok: false, error: res.error ?? "Puan güncellenemedi." };

  revalidatePath(`/admin/uyeler/${userId}`);
  revalidatePath("/admin/uyeler");
  const applied = res.applied ?? 0;
  return {
    ok: true,
    message: `${applied > 0 ? "+" : ""}${applied.toLocaleString("tr-TR")} puan işlendi.`,
  };
}

// ---- ÇÖP KUTUSU (SON SİLİNENLER) ----

export async function restoreTrashAction(_prev: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  const model = str(fd, "model") as TrashModel;
  const id = str(fd, "id");
  if (!model || !id) return { ok: false, error: "Kayıt belirtilmedi." };

  const res = await restoreRecord(model, id);
  if (!res.ok) return { ok: false, error: res.error };

  revalidateTrashTargets();
  // Geri yükleme bir uyarı döndürdüyse (ör. koltuğu araya giren bir satışa
  // gitmiş rezervasyon) görevliye AYNEN gösterilir — sessizce yutulmaz.
  return { ok: true, message: res.message ?? "Kayıt geri yüklendi." };
}

export async function purgeTrashAction(_prev: FormState, fd: FormData): Promise<FormState> {
  await requireAdmin();
  const model = str(fd, "model") as TrashModel;
  const id = str(fd, "id");
  if (!model || !id) return { ok: false, error: "Kayıt belirtilmedi." };

  const res = await purgeRecord(model, id);
  if (!res.ok) return { ok: false, error: res.error };

  revalidateTrashTargets();
  return { ok: true, message: "Kayıt kalıcı olarak silindi." };
}

// Geri yükleme/kalıcı silme kaydı her yerde etkiliyor: tur listeleri, afişler,
// otobüsler, özellikler ve müşteri tarafı.
function revalidateTrashTargets() {
  revalidatePath("/admin/son-silinenler");
  revalidatePath("/admin/turlar", "layout");
  revalidatePath("/admin/afisler");
  revalidatePath("/admin/otobusler");
  revalidatePath("/admin/ozellikler");
  // Çöp kutusu artık rezervasyon, tahsilat, yedek liste, kupon, yorum, talep
  // ve üye kayıtlarını da kapsıyor: hepsinin listesi tazelenmeli.
  revalidatePath("/admin/rezervasyonlar", "layout");
  revalidatePath("/admin/yedek-liste");
  revalidatePath("/admin/kuponlar");
  revalidatePath("/admin/yorumlar");
  revalidatePath("/admin/talepler");
  revalidatePath("/admin/uyeler", "layout");
  revalidatePath("/admin");
  revalidatePath("/turlar", "layout");
  revalidatePath("/hesabim", "layout");
  revalidatePath("/");
}

// ---- TOPLU SİLME ----
//
// Panelde satırları tek tek silmek yüzlerce kayıtta kullanılamaz hâle
// geliyordu. Seçilen kayıtlar çöp kutusuna taşınır (kalıcı silinmez):
// yanlış seçimle 200 kaydı kaybetmek mümkün olmasın, 25 gün geri alınabilsin.
export async function bulkTrashAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const model = str(fd, "model") as TrashModel;
  const ids = fd.getAll("ids").map((v) => String(v)).filter(Boolean);
  if (!model) return { ok: false, error: "Kayıt türü belirtilmedi." };
  if (ids.length === 0) return { ok: false, error: "Hiç kayıt seçilmedi." };

  const res = await softDeleteMany(model, ids);
  revalidateTrashTargets();

  if (res.done === 0)
    return {
      ok: false,
      error: res.firstError ?? "Seçilen kayıtlar silinemedi.",
    };

  const label = TRASH_MODEL_LABELS[model] ?? "kayıt";
  let message = `${res.done} ${label.toLocaleLowerCase("tr")} çöp kutusuna taşındı (${TRASH_RETENTION_DAYS} gün içinde geri alınabilir).`;
  if (res.failed > 0)
    message += ` ${res.failed} kayıt atlandı: ${res.firstError ?? "sebep bilinmiyor"}`;
  return { ok: true, message };
}

// Çöp kutusunda seçilen kayıtları KALICI sil. Geri alınamaz.
export async function bulkPurgeAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  // Çöp kutusu karışık türler içeriyor; her satır "model:id" olarak gelir.
  const pairs = fd.getAll("ids").map((v) => String(v)).filter(Boolean);
  if (pairs.length === 0) return { ok: false, error: "Hiç kayıt seçilmedi." };

  let done = 0;
  let failed = 0;
  let firstError: string | undefined;
  for (const pair of pairs.slice(0, BULK_MAX)) {
    const sep = pair.indexOf(":");
    if (sep < 0) {
      failed++;
      continue;
    }
    const model = pair.slice(0, sep) as TrashModel;
    const id = pair.slice(sep + 1);
    const res = await purgeRecord(model, id);
    if (res.ok) done++;
    else {
      failed++;
      firstError ??= res.error;
    }
  }

  revalidateTrashTargets();
  if (done === 0)
    return { ok: false, error: firstError ?? "Seçilen kayıtlar silinemedi." };

  let message = `${done} kayıt kalıcı olarak silindi.`;
  if (failed > 0) message += ` ${failed} kayıt atlandı: ${firstError ?? "sebep bilinmiyor"}`;
  return { ok: true, message };
}

// Çöp kutusunda seçilen kayıtları geri yükle.
export async function bulkRestoreAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const pairs = fd.getAll("ids").map((v) => String(v)).filter(Boolean);
  if (pairs.length === 0) return { ok: false, error: "Hiç kayıt seçilmedi." };

  let done = 0;
  let failed = 0;
  let firstError: string | undefined;
  const warnings: string[] = [];
  for (const pair of pairs.slice(0, BULK_MAX)) {
    const sep = pair.indexOf(":");
    if (sep < 0) {
      failed++;
      continue;
    }
    const res = await restoreRecord(pair.slice(0, sep) as TrashModel, pair.slice(sep + 1));
    if (res.ok) {
      done++;
      if (res.message) warnings.push(res.message);
    } else {
      failed++;
      firstError ??= res.error;
    }
  }

  revalidateTrashTargets();
  if (done === 0)
    return { ok: false, error: firstError ?? "Seçilen kayıtlar geri yüklenemedi." };

  let message = `${done} kayıt geri yüklendi.`;
  if (failed > 0) message += ` ${failed} kayıt atlandı: ${firstError ?? "sebep bilinmiyor"}`;
  // Koltuğu gitmiş rezervasyon gibi durumlar sessizce yutulmaz.
  if (warnings.length > 0) message += ` ${warnings.join(" ")}`;
  return { ok: true, message };
}

// Süresi dolanları temizle — çöp kutusu sayfası açıldığında da çağrılır,
// böylece günlük cron bir gün kaçırsa bile liste doğru kalır.
export async function purgeExpiredTrashAction(): Promise<{ purged: number }> {
  await requireAdmin();
  return purgeExpiredTrash();
}

// ---- YORUMLAR ----

export async function createReview(fd: FormData) {
  await requireAdmin();
  const rating = Math.min(5, Math.max(1, num(fd, "rating") || 5));
  await prisma.review.create({
    data: {
      author: str(fd, "author"),
      rating,
      text: str(fd, "text"),
      location: str(fd, "location") || null,
      sortOrder: num(fd, "sortOrder"),
      active: fd.get("active") === "on",
    },
  });
  revalidatePath("/");
  revalidatePath("/admin/yorumlar");
  redirect("/admin/yorumlar");
}

export async function deleteReview(id: string) {
  await requireAdmin();
  // Çöp kutusuna taşı (kalıcı silme Son Silinenler'den).
  const res = await softDeleteRecord("Review", id);
  if (!res.ok) throw new Error(res.error ?? "Yorum silinemedi.");
  revalidatePath("/admin/son-silinenler");
  revalidatePath("/");
  revalidatePath("/admin/yorumlar");
}

export async function toggleReview(id: string, active: boolean) {
  await requireAdmin();
  await prisma.review.update({ where: { id }, data: { active } });
  revalidatePath("/");
  revalidatePath("/admin/yorumlar");
}

// ---- TAHSİLAT (elden kısmi ödeme) ----
//
// Görevli parayı parça parça alır: "bugün 5.000 aldım" diye girer, kalan
// bakiye kendiliğinden düşer. Yanlış giren satır silinebilir; bakiye her
// değişiklikte defterden yeniden hesaplanır (bkz. lib/collections.ts).
export async function addCollectionAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();

  const bookingId = str(fd, "bookingId");
  if (!bookingId) return { ok: false, error: "Rezervasyon belirtilmedi." };

  const amount = Number(str(fd, "amount").replace(",", "."));
  if (!Number.isFinite(amount) || amount === 0)
    return { ok: false, error: "Geçerli bir tutar girin." };

  const methodRaw = str(fd, "method") || "NAKIT";
  if (!isCollectionMethod(methodRaw))
    return { ok: false, error: "Geçersiz tahsilat yöntemi." };

  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: { status: true, totalAmount: true, paidAmount: true },
  });
  if (!booking) return { ok: false, error: "Rezervasyon bulunamadı." };
  if (booking.status === "IPTAL")
    return {
      ok: false,
      error: "İptal edilmiş rezervasyona tahsilat girilemez.",
    };

  // Fazla tahsilat kazara girilmiş bir fazladan hane olabilir; görevliyi
  // uyarıp reddediyoruz. Gerçekten fazla ödeme alındıysa tutar düzeltilmeli.
  if (amount > 0 && booking.paidAmount + amount > booking.totalAmount) {
    const kalan = booking.totalAmount - booking.paidAmount;
    return {
      ok: false,
      error: `Girilen tutar kalan bakiyeden (${kalan.toLocaleString("tr-TR")} ₺) büyük. Fazla tahsilat kaydedilemez — toplam tutarı güncellemeniz gerekiyor olabilir.`,
    };
  }

  const res = await recordCollection({
    bookingId,
    amount,
    method: methodRaw,
    note: str(fd, "note"),
  });
  if (!res.ok) return { ok: false, error: res.error };

  // Bakiye açık kaldıysa son ödeme tarihi / kalan ödeme bağlantısı tanımlanır.
  await ensureBalanceSchedule(bookingId);

  revalidatePath("/admin/rezervasyonlar");
  revalidatePath(`/admin/rezervasyonlar/${bookingId}`);
  revalidatePath("/admin");
  revalidatePath("/hesabim", "layout");

  return {
    ok: true,
    message:
      res.balance > 0
        ? `Tahsilat kaydedildi. Kalan bakiye: ${res.balance.toLocaleString("tr-TR")} ₺.`
        : "Tahsilat kaydedildi. Ödeme tamamlandı — müşteriye bilgi e-postası gönderildi.",
  };
}

export async function deleteCollectionAction(id: string) {
  await requireAdmin();
  const res = await deleteCollection(id);
  if (res.bookingId) {
    revalidatePath("/admin/rezervasyonlar");
    revalidatePath(`/admin/rezervasyonlar/${res.bookingId}`);
    revalidatePath("/admin");
  }
  if (!res.ok) throw new Error(res.error ?? "Tahsilat silinemedi.");
}

// Kalan ödeme bağlantısını üret/döndür — görevli müşteriye WhatsApp ile
// gönderebilsin diye.
export async function createBalanceLinkAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const bookingId = str(fd, "bookingId");
  if (!bookingId) return { ok: false, error: "Rezervasyon belirtilmedi." };

  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: { totalAmount: true, paidAmount: true, status: true },
  });
  if (!booking) return { ok: false, error: "Rezervasyon bulunamadı." };
  if (booking.status !== "ODENDI")
    return { ok: false, error: "Yalnızca geçerli rezervasyonlar için bağlantı üretilir." };
  if (booking.paidAmount >= booking.totalAmount)
    return { ok: false, error: "Bu rezervasyonun açık bakiyesi yok." };

  await ensureBalanceToken(bookingId);
  revalidatePath(`/admin/rezervasyonlar/${bookingId}`);
  return { ok: true, message: "Kalan ödeme bağlantısı hazır." };
}

// ---- TATİL & OTEL TALEPLERİ ----

// --- Üye yönetimi ---------------------------------------------------------
//
// İş mantığı lib/members.ts'te; burada yalnız yetki kontrolü, form okuma ve
// önbellek tazeleme var.

export async function createMemberAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const email = String(fd.get("email") ?? "");
  const res = await createMember({
    name: String(fd.get("name") ?? ""),
    email,
    phone: String(fd.get("phone") ?? ""),
  });
  if (!res.ok) return { ok: false, error: res.error };
  revalidatePath("/admin/uyeler");
  return {
    ok: true,
    message:
      "Üye oluşturuldu. Şifre belirlenmedi — üye giriş ekranındaki \"Şifremi unuttum\" ile kendi şifresini kurabilir.",
  };
}

// Üye eklemeden önce uyarı için: bu e-postayla kaç misafir rezervasyonu var.
// Kaydedilince bunlar hesaba bağlanacak (bkz. lib/members.ts).
export async function guestBookingCountAction(email: string): Promise<number> {
  await requireAdmin();
  return countGuestBookingsFor(email);
}

export async function setMemberActiveAction(id: string, active: boolean) {
  await requireAdmin();
  const res = await setMemberActive(id, active);
  if (!res.ok) throw new Error(res.error);
  revalidatePath("/admin/uyeler");
  revalidatePath(`/admin/uyeler/${id}`);
}

export async function deleteMemberAction(id: string) {
  await requireAdmin();
  const res = await deleteMember(id);
  if (!res.ok) throw new Error(res.error);
  revalidatePath("/admin/uyeler");
  redirect("/admin/uyeler");
}

// --- Yedek liste ----------------------------------------------------------
//
// İş mantığı lib/waitlist.ts'te. Dönüşüm iki adımlı: görevli önce rezervasyonu
// mevcut elden satış akışıyla açar, SONRA yedek kaydı o rezervasyona bağlar.
// Tek adımda yapılmıyor çünkü rezervasyon açarken koltuk, yaş, oda ve tahsilat
// kararları veriliyor — yedek kayıt bunların hiçbirini taşımıyor.

function revalidateWaitlist() {
  revalidatePath("/admin/yedek-liste");
  revalidatePath("/turlar", "layout");
}

export async function convertWaitlistAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const id = str(fd, "id");
  const bookingId = str(fd, "bookingId");
  if (!id || !bookingId)
    return { ok: false, error: "Yedek kayıt ve rezervasyon belirtilmeli." };
  const res = await markWaitlistConverted(id, bookingId);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateWaitlist();
  return { ok: true, message: "Yedek kayıt rezervasyona bağlandı." };
}

export async function moveWaitlistAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const id = str(fd, "id");
  const departureId = str(fd, "departureId");
  if (!id || !departureId) return { ok: false, error: "Hedef sefer seçilmeli." };
  const res = await moveWaitlistEntry(id, departureId);
  if (!res.ok) return { ok: false, error: res.error };
  revalidateWaitlist();
  return { ok: true, message: "Kayıt yeni sefere taşındı." };
}

export async function cancelWaitlistAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const id = str(fd, "id");
  if (!id) return { ok: false, error: "Yedek kayıt belirtilmedi." };
  const res = await cancelWaitlistEntry(id, str(fd, "note"));
  if (!res.ok) return { ok: false, error: res.error };
  revalidateWaitlist();
  return { ok: true, message: "Kayıt iptal edildi." };
}

export async function updateWaitlistNoteAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const id = str(fd, "id");
  if (!id) return { ok: false, error: "Yedek kayıt belirtilmedi." };
  const res = await updateWaitlistNote(id, str(fd, "note"));
  if (!res.ok) return { ok: false, error: res.error };
  revalidateWaitlist();
  return { ok: true, message: "Not kaydedildi." };
}

export async function setInquiryStatus(id: string, status: string) {
  await requireAdmin();
  await prisma.hotelInquiry.update({
    where: { id },
    data: { status: status === "ARANDI" ? "ARANDI" : "YENI" },
  });
  revalidatePath("/admin/talepler");
}

export async function deleteInquiry(id: string) {
  await requireAdmin();
  const res = await softDeleteRecord("HotelInquiry", id);
  if (!res.ok) throw new Error(res.error ?? "Talep silinemedi.");
  revalidatePath("/admin/son-silinenler");
  revalidatePath("/admin/talepler");
}
