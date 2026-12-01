// Rezervasyon listesi filtreleri.
//
// Neden ayrı modül: liste "gelen her şeyi tarihe göre" basıyordu ve birkaç yüz
// kayıttan sonra içinden kişi bulmak imkânsız hâle geliyordu. Filtre
// çözümlemesi ve Prisma koşulunun kurulumu burada duruyor — sayfa yalnız
// gösterimle uğraşsın ve kurallar testlenebilsin.
import type { Prisma } from "@/lib/generated/prisma/client";

export type BookingSort = "YENI" | "ESKI" | "KALKIS" | "TUTAR";

export interface BookingFilterInput {
  tur?: string;
  sefer?: string;
  durum?: string;
  odeme?: string;
  tahsilat?: string;
  q?: string;
  sirala?: string;
}

export interface BookingFilters {
  tourId: string | null;
  departureId: string | null;
  status: string | null;
  paymentMethod: string | null;
  // "ACIK" = açık bakiyesi olanlar, "TAMAM" = ödemesi tamamlananlar.
  balance: "ACIK" | "TAMAM" | null;
  q: string;
  sort: BookingSort;
}

const STATUSES = ["ODENDI", "BEKLIYOR", "IPTAL", "SURE_DOLDU"];
const METHODS = ["ONLINE", "NAKIT", "HAVALE", "KREDI_KARTI"];
const SORTS: BookingSort[] = ["YENI", "ESKI", "KALKIS", "TUTAR"];

export function resolveBookingFilters(
  params: BookingFilterInput
): BookingFilters {
  const durum = (params.durum ?? "").trim().toUpperCase();
  const odeme = (params.odeme ?? "").trim().toUpperCase();
  const tahsilat = (params.tahsilat ?? "").trim().toUpperCase();
  const sirala = (params.sirala ?? "").trim().toUpperCase();

  return {
    tourId: (params.tur ?? "").trim() || null,
    departureId: (params.sefer ?? "").trim() || null,
    status: STATUSES.includes(durum) ? durum : null,
    paymentMethod: METHODS.includes(odeme) ? odeme : null,
    balance: tahsilat === "ACIK" || tahsilat === "TAMAM" ? tahsilat : null,
    q: (params.q ?? "").trim(),
    sort: (SORTS as string[]).includes(sirala) ? (sirala as BookingSort) : "YENI",
  };
}

// Herhangi bir filtre uygulanmış mı (ekranda "temizle" göstermek için).
export function hasActiveFilters(f: BookingFilters): boolean {
  return Boolean(
    f.tourId || f.departureId || f.status || f.paymentMethod || f.balance || f.q
  );
}

// Prisma where koşulu.
//
// Arama müşteri bilgisinin YANI SIRA yolcu bilgisinde de geçer: görevli
// elinde yalnız TC kimlik no ya da koltuk kodu olan bir kişiyi arıyor
// olabilir. SQLite'ta `contains` büyük/küçük harfe duyarlı olduğu için metin
// alanları hem girildiği gibi hem büyük/küçük hâlleriyle denenir.
export function bookingWhere(f: BookingFilters): Prisma.BookingWhereInput {
  const and: Prisma.BookingWhereInput[] = [];

  if (f.tourId) and.push({ tourId: f.tourId });
  if (f.departureId) and.push({ departureId: f.departureId });
  if (f.status) and.push({ status: f.status });
  if (f.paymentMethod) and.push({ paymentMethod: f.paymentMethod });

  // Açık bakiye = tahsil edilen tutar toplamın altında. İptal ve süresi dolan
  // kayıtlar "borçlu" sayılmaz: koltuk bırakılmış, para beklenmiyor.
  if (f.balance === "ACIK") {
    and.push({
      status: { in: ["ODENDI", "BEKLIYOR"] },
      paidAmount: { lt: prismaField("totalAmount") },
    } as Prisma.BookingWhereInput);
  }
  if (f.balance === "TAMAM") {
    and.push({
      paidAmount: { gte: prismaField("totalAmount") },
    } as Prisma.BookingWhereInput);
  }

  if (f.q) {
    and.push({ OR: searchClauses(f.q) });
  }

  return and.length > 0 ? { AND: and } : {};
}

// Prisma'da "kolonu kolonla karşılaştır" için alan referansı. Tip tanımı
// where içinde doğrudan kabul etmediği için küçük bir yardımcıya alındı.
function prismaField(name: "totalAmount") {
  return { _ref: name, _container: "Booking" } as unknown as number;
}

// Aramanın harf büyüklüğünden bağımsız çalışması için denenecek biçimler.
// (SQLite'ta contains duyarlı; veri hem "Ahmet" hem "AHMET" olabiliyor.)
function variants(q: string): string[] {
  return [...new Set([q, q.toLocaleLowerCase("tr"), q.toLocaleUpperCase("tr")])];
}

function searchClauses(q: string): Prisma.BookingWhereInput[] {
  const out: Prisma.BookingWhereInput[] = [];
  for (const v of variants(q)) {
    out.push(
      { contactName: { contains: v } },
      { contactEmail: { contains: v } },
      // Yolcu bilgisinde ara: ad, soyad, kimlik no, koltuk.
      { passengers: { some: { firstName: { contains: v } } } },
      { passengers: { some: { lastName: { contains: v } } } },
      { passengers: { some: { idNumber: { contains: v } } } },
      { passengers: { some: { seatCode: { contains: v } } } }
    );
  }
  // Telefon: yalnız rakamlar üzerinden. Kayıtlar "0555 111 22 33" gibi
  // boşluklu olabildiği için tam eşleşme aranmaz, parça aranır.
  const digits = q.replace(/\D/g, "");
  if (digits.length >= 3) out.push({ contactPhone: { contains: digits } });
  // Rezervasyon numarasıyla (id) arama — e-postadaki bağlantıdan kopyalanır.
  if (q.length >= 8) out.push({ id: { contains: q } });
  return out;
}

export function bookingOrderBy(
  sort: BookingSort
): Prisma.BookingOrderByWithRelationInput[] {
  switch (sort) {
    case "ESKI":
      return [{ createdAt: "asc" }];
    case "KALKIS":
      // Kalkış tarihi sefere bağlı; sefersiz eski kayıtlar için tur tarihi.
      return [{ departure: { departureDate: "asc" } }, { tour: { departureDate: "asc" } }];
    case "TUTAR":
      return [{ totalAmount: "desc" }];
    default:
      return [{ createdAt: "desc" }];
  }
}

// Filtre durumunu URL sorgusuna çevir (sayfalama/sıralama bağlantıları için).
export function bookingQuery(
  f: BookingFilters,
  overrides?: Partial<Record<string, string>>
): string {
  const p = new URLSearchParams();
  if (f.tourId) p.set("tur", f.tourId);
  if (f.departureId) p.set("sefer", f.departureId);
  if (f.status) p.set("durum", f.status);
  if (f.paymentMethod) p.set("odeme", f.paymentMethod);
  if (f.balance) p.set("tahsilat", f.balance);
  if (f.q) p.set("q", f.q);
  if (f.sort !== "YENI") p.set("sirala", f.sort);
  for (const [k, v] of Object.entries(overrides ?? {})) {
    if (v) p.set(k, v);
    else p.delete(k);
  }
  return p.toString();
}
