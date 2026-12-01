// Çöp kutusu ("Son Silinenler") — silinen yönetim kayıtlarının 25 günlük
// geri alma penceresi.
//
// Neden işaretleyerek silme (soft delete) ve JSON kopya DEĞİL: bir tur
// silindiğinde seferleri, koltukları ve rezervasyonları cascade ile gidiyor.
// Kaydın JSON kopyası alınıp gerçekten silinseydi geri yüklemede yeni id'ler
// üretilir, rezervasyonların koltuk ve fatura bağları kopardı. İşaret
// yöntemiyle hiçbir satır silinmez — kayıt yalnız listelerden düşer ve süre
// dolunca kalıcı silinir.
//
// Listelerden düşürme işi burada DEĞİL, lib/db.ts'teki istemci uzantısında:
// bu modeller 36'dan fazla yerde sorgulanıyor ve tek tek filtre eklemek
// birini unutmak demekti.
import { rawPrismaClient } from "@/lib/db";

export const TRASH_RETENTION_DAYS = 25;

// Çöp kutusu olan modeller. lib/db.ts'teki SOFT_DELETE_MODELS ile aynı küme
// olmalı: orada filtrelenmeyen bir model buraya eklenirse kayıt silindiği
// hâlde listelerde görünmeye devam eder.
export const TRASH_MODELS = [
  "Tour",
  "Banner",
  "Bus",
  "Amenity",
  "Booking",
  "Collection",
  "Waitlist",
  "Coupon",
  "Review",
  "HotelInquiry",
  "User",
  "Task",
] as const;
export type TrashModel = (typeof TRASH_MODELS)[number];

export const TRASH_MODEL_LABELS: Record<TrashModel, string> = {
  Tour: "Tur",
  Banner: "Afiş",
  Bus: "Otobüs",
  Amenity: "Özellik",
  Booking: "Rezervasyon",
  Collection: "Tahsilat",
  Waitlist: "Yedek liste",
  Coupon: "Kupon",
  Review: "Yorum",
  HotelInquiry: "Talep",
  User: "Üye",
  Task: "Görev",
};

// Kaydın bulunduğu admin listesi — çöp kutusunda "nereden silindi" bilgisi.
export const TRASH_MODEL_PATHS: Record<TrashModel, string> = {
  Tour: "/admin/turlar",
  Banner: "/admin/afisler",
  Bus: "/admin/otobusler",
  Amenity: "/admin/ozellikler",
  Booking: "/admin/rezervasyonlar",
  Collection: "/admin/rezervasyonlar",
  Waitlist: "/admin/yedek-liste",
  Coupon: "/admin/kuponlar",
  Review: "/admin/yorumlar",
  HotelInquiry: "/admin/talepler",
  User: "/admin/uyeler",
  Task: "/admin/gorevler",
};

// message: işlem başarılı ama görevlinin BİLMESİ gereken bir sonuç var
// (örn. geri yüklenen rezervasyonun bir koltuğu araya girmiş bir satışa
// gitmiş). Sessizce yutulmamalı.
export type TrashResult =
  | { ok: true; message?: string }
  | { ok: false; error: string };

export interface TrashItem {
  model: TrashModel;
  modelLabel: string;
  id: string;
  label: string; // kaydın okunur adı
  detail: string; // ikinci satır (tarih, plaka…)
  deletedAt: Date;
  daysLeft: number; // kalıcı silinmesine kaç gün kaldı
}

// Filtresiz istemci: çöp kutusu SİLİNMİŞ kayıtları görmek zorunda.
function raw() {
  return rawPrismaClient();
}

// Model adı → Prisma delegesi. Dört modelin ortak alanı yalnız id ve
// deletedAt olduğu için işlemler bu küçük arayüz üzerinden yürüyor.
interface SoftDeleteDelegate {
  findUnique(args: {
    where: { id: string };
    select?: Record<string, boolean>;
  }): Promise<Record<string, unknown> | null>;
  update(args: {
    where: { id: string };
    data: { deletedAt: Date | null };
  }): Promise<unknown>;
  delete(args: { where: { id: string } }): Promise<unknown>;
  findMany(args: {
    where: Record<string, unknown>;
    orderBy?: Record<string, string>;
  }): Promise<Record<string, unknown>[]>;
  deleteMany(args: { where: Record<string, unknown> }): Promise<{ count: number }>;
}

function delegateFor(
  client: ReturnType<typeof rawPrismaClient>,
  model: TrashModel
): SoftDeleteDelegate {
  switch (model) {
    case "Tour":
      return client.tour as unknown as SoftDeleteDelegate;
    case "Banner":
      return client.banner as unknown as SoftDeleteDelegate;
    case "Bus":
      return client.bus as unknown as SoftDeleteDelegate;
    case "Amenity":
      return client.amenity as unknown as SoftDeleteDelegate;
    case "Booking":
      return client.booking as unknown as SoftDeleteDelegate;
    case "Collection":
      return client.collection as unknown as SoftDeleteDelegate;
    case "Waitlist":
      return client.waitlist as unknown as SoftDeleteDelegate;
    case "Coupon":
      return client.coupon as unknown as SoftDeleteDelegate;
    case "Review":
      return client.review as unknown as SoftDeleteDelegate;
    case "HotelInquiry":
      return client.hotelInquiry as unknown as SoftDeleteDelegate;
    case "User":
      return client.user as unknown as SoftDeleteDelegate;
    case "Task":
      return client.task as unknown as SoftDeleteDelegate;
  }
}

function isTrashModel(value: string): value is TrashModel {
  return (TRASH_MODELS as readonly string[]).includes(value);
}

// --- Model bazlı yan etkiler ----------------------------------------------
//
// Bazı kayıtlar silinirken yalnız "listeden düşmek" yetmez; tuttukları kaynak
// da bırakılmalı. En kritiği rezervasyon: koltuğu 25 gün boyunca dolu
// tutarsa o yer satılamaz. Bu kancalar TEK ve BULK silme yollarının ikisinden
// de geçtiği için davranış her yerde aynı olur.
//
// Dinamik import: lib/booking.ts ve lib/collections.ts normal (filtreli)
// istemciyi kullanıyor; tepeden import etmek döngü riski taşıyor (kod tabanı
// bu deseni lib/booking.ts içinde de kullanıyor).

// Kancaların SIRASI modele göre değişiyor, çünkü lib/db.ts'teki çöp kutusu
// filtresi findUnique dahil tüm okumalara uygulanıyor:
//
//   • Booking → İŞARETTEN ÖNCE. releaseBookingResources rezervasyonu okuyarak
//     çalışıyor; deletedAt yazıldıktan sonra onu BULAMAZ ve koltuk serbest
//     kalmaz (bu hata testle yakalandı).
//   • Collection → İŞARETTEN SONRA. paidAmount defterden aggregate ile
//     hesaplanıyor; satır henüz silinmemişse eski toplam yazılır.
async function beforeSoftDelete(model: TrashModel, id: string): Promise<void> {
  if (model === "Booking") {
    const { releaseBookingResources } = await import("@/lib/booking");
    const res = await releaseBookingResources(id);
    if (!res.ok) console.error("[Çöp kutusu: rezervasyon kaynakları]", res.error);
  }
}

async function afterSoftDelete(model: TrashModel, id: string): Promise<void> {
  if (model === "Collection") {
    // paidAmount bir ÖNBELLEK: defterdeki satır düştüyse yeniden hesaplanmalı,
    // yoksa rezervasyon "ödendi" görünmeye devam eder.
    await resyncCollectionBooking(id);
  }
}

async function afterRestore(model: TrashModel, id: string): Promise<string | undefined> {
  if (model === "Booking") {
    const { reclaimBookingSeats } = await import("@/lib/booking");
    const { reclaimed, lost } = await reclaimBookingSeats(id);
    if (lost.length > 0) {
      return (
        `Rezervasyon geri yüklendi ama şu koltuk(lar) bu arada satılmış: ` +
        `${lost.join(", ")}. Yolcuyu koltuk tahtasından başka bir yere ` +
        `yerleştirmeniz gerekiyor.` +
        (reclaimed.length ? ` Geri alınan koltuklar: ${reclaimed.join(", ")}.` : "")
      );
    }
    return undefined;
  }
  if (model === "Collection") {
    await resyncCollectionBooking(id);
  }
  return undefined;
}

// Tahsilat satırının bağlı olduğu rezervasyonun paidAmount önbelleğini
// defterden yeniden hesapla. Satır çöp kutusunda olsa da bookingId okunabilsin
// diye filtresiz istemci kullanılıyor.
async function resyncCollectionBooking(collectionId: string): Promise<void> {
  const client = raw();
  try {
    const row = await client.collection.findUnique({
      where: { id: collectionId },
      select: { bookingId: true },
    });
    if (!row) return;
    const { syncPaidAmount } = await import("@/lib/collections");
    await syncPaidAmount(row.bookingId);
  } catch (e) {
    console.error("[Çöp kutusu: tahsilat eşitleme hatası]", e);
  } finally {
    await client.$disconnect().catch(() => {});
  }
}

// Kaydı çöp kutusuna taşı.
export async function softDeleteRecord(
  model: TrashModel,
  id: string
): Promise<TrashResult> {
  if (!isTrashModel(model)) return { ok: false, error: "Geçersiz kayıt türü." };
  const client = raw();
  try {
    const d = delegateFor(client, model);
    const row = await d.findUnique({ where: { id }, select: { id: true, deletedAt: true } });
    if (!row) return { ok: false, error: "Kayıt bulunamadı." };
    // İkinci silme ilk silme tarihini EZMEMELİ: aksi halde 24. günündeki bir
    // kayıt yeniden silinerek süresi baştan başlatılabilirdi.
    if (row.deletedAt)
      return { ok: false, error: "Bu kayıt zaten çöp kutusunda." };

    // Sıra kasıtlı — bkz. beforeSoftDelete/afterSoftDelete yorumları.
    //
    // İşaretten ÖNCEKİ adım başarısız olursa kayıt listede kalır ama
    // kaynakları bırakılmıştır: görevli görür ve tekrar siler. Tersi olsaydı
    // koltuk 25 gün "dolu ama yolcusu yok" kalıp satılamazdı.
    await beforeSoftDelete(model, id);
    await d.update({ where: { id }, data: { deletedAt: new Date() } });
    await afterSoftDelete(model, id);
    return { ok: true };
  } finally {
    await client.$disconnect().catch(() => {});
  }
}

// Kaydı çöp kutusundan geri al.
export async function restoreRecord(
  model: TrashModel,
  id: string
): Promise<TrashResult> {
  if (!isTrashModel(model)) return { ok: false, error: "Geçersiz kayıt türü." };
  const client = raw();
  try {
    const d = delegateFor(client, model);
    const row = await d.findUnique({ where: { id }, select: { id: true, deletedAt: true } });
    if (!row) return { ok: false, error: "Kayıt bulunamadı." };
    if (!row.deletedAt) return { ok: false, error: "Bu kayıt çöp kutusunda değil." };

    await d.update({ where: { id }, data: { deletedAt: null } });
    const message = await afterRestore(model, id);
    return { ok: true, message };
  } finally {
    await client.$disconnect().catch(() => {});
  }
}

// Kaydı beklemeden kalıcı sil.
export async function purgeRecord(
  model: TrashModel,
  id: string
): Promise<TrashResult> {
  if (!isTrashModel(model)) return { ok: false, error: "Geçersiz kayıt türü." };
  const client = raw();
  try {
    const d = delegateFor(client, model);
    const row = await d.findUnique({ where: { id }, select: { id: true, deletedAt: true } });
    if (!row) return { ok: false, error: "Kayıt bulunamadı." };
    // Yalnız çöp kutusundaki kayıt kalıcı silinebilir: aktif bir turu bu
    // kapıdan silmek geri alma penceresini atlamak olurdu.
    //
    // Bu kural aynı zamanda kaynak bırakmanın ZATEN yapıldığının güvencesi:
    // kayıt çöp kutusuna girerken beforeSoftDelete çalıştı (rezervasyonun
    // koltuğu boşaltıldı, puanı geri alındı), bu yüzden burada tekrar
    // bırakmaya gerek yok.
    if (!row.deletedAt)
      return { ok: false, error: "Önce kaydı silip çöp kutusuna taşımalısınız." };

    await d.delete({ where: { id } });
    return { ok: true };
  } finally {
    await client.$disconnect().catch(() => {});
  }
}

// --- Toplu işlemler -------------------------------------------------------
//
// Panelde satırları tek tek silmek (ve çöp kutusunda tek tek kalıcı silmek)
// yüzlerce kayıtta kullanılamaz hâle geliyordu. Bu iki fonksiyon seçilen
// kayıtları sırayla işler ve HER BİRİNİN sonucunu sayar: biri hata verince
// tamamı durmaz, sonunda kaç tanesinin olduğu ve ilk hata bildirilir.
export interface BulkResult {
  done: number;
  failed: number;
  // İlk hata metni — görevliye "3 kayıt silinemedi (sebep)" demek için.
  firstError?: string;
  // Geri yüklemede biriken uyarılar (ör. koltuğu gitmiş rezervasyonlar).
  messages: string[];
}

export const BULK_MAX = 500; // tek seferde işlenecek en çok kayıt

export async function softDeleteMany(
  model: TrashModel,
  ids: string[]
): Promise<BulkResult> {
  return runBulk(ids, (id) => softDeleteRecord(model, id));
}

export async function restoreMany(
  model: TrashModel,
  ids: string[]
): Promise<BulkResult> {
  return runBulk(ids, (id) => restoreRecord(model, id));
}

export async function purgeMany(
  model: TrashModel,
  ids: string[]
): Promise<BulkResult> {
  return runBulk(ids, (id) => purgeRecord(model, id));
}

async function runBulk(
  ids: string[],
  op: (id: string) => Promise<TrashResult>
): Promise<BulkResult> {
  const out: BulkResult = { done: 0, failed: 0, messages: [] };
  for (const id of ids.slice(0, BULK_MAX)) {
    const res = await op(id);
    if (res.ok) {
      out.done++;
      if (res.message) out.messages.push(res.message);
    } else {
      out.failed++;
      out.firstError ??= res.error;
    }
  }
  return out;
}

function daysLeftFrom(deletedAt: Date, now: Date): number {
  const elapsed = (now.getTime() - deletedAt.getTime()) / 86400000;
  return Math.max(0, Math.ceil(TRASH_RETENTION_DAYS - elapsed));
}

// Çöp kutusu içeriği — en son silinen önce.
export async function listTrash(now: Date = new Date()): Promise<TrashItem[]> {
  const client = raw();
  try {
    const items: TrashItem[] = [];

    const tours = await client.tour.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: { id: true, title: true, destination: true, departureDate: true, deletedAt: true },
    });
    for (const t of tours) {
      items.push({
        model: "Tour",
        modelLabel: TRASH_MODEL_LABELS.Tour,
        id: t.id,
        label: t.title,
        detail: `${t.destination} · ${t.departureDate.toLocaleDateString("tr-TR")}`,
        deletedAt: t.deletedAt!,
        daysLeft: daysLeftFrom(t.deletedAt!, now),
      });
    }

    const banners = await client.banner.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: { id: true, title: true, subtitle: true, deletedAt: true },
    });
    for (const b of banners) {
      items.push({
        model: "Banner",
        modelLabel: TRASH_MODEL_LABELS.Banner,
        id: b.id,
        label: b.title,
        detail: b.subtitle,
        deletedAt: b.deletedAt!,
        daysLeft: daysLeftFrom(b.deletedAt!, now),
      });
    }

    const buses = await client.bus.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: { id: true, name: true, plate: true, seatRows: true, deletedAt: true },
    });
    for (const b of buses) {
      items.push({
        model: "Bus",
        modelLabel: TRASH_MODEL_LABELS.Bus,
        id: b.id,
        label: b.name,
        detail: b.plate,
        deletedAt: b.deletedAt!,
        daysLeft: daysLeftFrom(b.deletedAt!, now),
      });
    }

    const amenities = await client.amenity.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: { id: true, name: true, icon: true, deletedAt: true },
    });
    for (const a of amenities) {
      items.push({
        model: "Amenity",
        modelLabel: TRASH_MODEL_LABELS.Amenity,
        id: a.id,
        label: a.name,
        detail: a.icon,
        deletedAt: a.deletedAt!,
        daysLeft: daysLeftFrom(a.deletedAt!, now),
      });
    }

    // Rezervasyon — hangi tur ve kaç kişi olduğu yazılır: listede "Ahmet
    // Yılmaz" tek başına hangi satış olduğunu söylemiyor.
    const bookings = await client.booking.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: {
        id: true,
        contactName: true,
        contactPhone: true,
        quantity: true,
        totalAmount: true,
        deletedAt: true,
        tour: { select: { title: true } },
      },
    });
    for (const b of bookings) {
      items.push({
        model: "Booking",
        modelLabel: TRASH_MODEL_LABELS.Booking,
        id: b.id,
        label: `${b.contactName} — ${b.tour.title}`,
        detail: `${b.quantity} kişi · ${b.totalAmount.toLocaleString("tr-TR")} ₺ · ${b.contactPhone}`,
        deletedAt: b.deletedAt!,
        daysLeft: daysLeftFrom(b.deletedAt!, now),
      });
    }

    const collections = await client.collection.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: {
        id: true,
        amount: true,
        method: true,
        note: true,
        deletedAt: true,
        booking: { select: { contactName: true } },
      },
    });
    for (const c of collections) {
      items.push({
        model: "Collection",
        modelLabel: TRASH_MODEL_LABELS.Collection,
        id: c.id,
        label: `${c.amount.toLocaleString("tr-TR")} ₺ · ${c.method}`,
        detail: `${c.booking.contactName}${c.note ? ` · ${c.note}` : ""}`,
        deletedAt: c.deletedAt!,
        daysLeft: daysLeftFrom(c.deletedAt!, now),
      });
    }

    const waitlist = await client.waitlist.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: {
        id: true,
        contactName: true,
        contactPhone: true,
        quantity: true,
        deletedAt: true,
        tour: { select: { title: true } },
      },
    });
    for (const w of waitlist) {
      items.push({
        model: "Waitlist",
        modelLabel: TRASH_MODEL_LABELS.Waitlist,
        id: w.id,
        label: `${w.contactName} — ${w.tour.title}`,
        detail: `${w.quantity} kişi · ${w.contactPhone}`,
        deletedAt: w.deletedAt!,
        daysLeft: daysLeftFrom(w.deletedAt!, now),
      });
    }

    const coupons = await client.coupon.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: { id: true, code: true, amount: true, note: true, status: true, deletedAt: true },
    });
    for (const c of coupons) {
      items.push({
        model: "Coupon",
        modelLabel: TRASH_MODEL_LABELS.Coupon,
        id: c.id,
        label: c.code,
        detail: `${c.amount.toLocaleString("tr-TR")} ₺${c.note ? ` · ${c.note}` : ""}`,
        deletedAt: c.deletedAt!,
        daysLeft: daysLeftFrom(c.deletedAt!, now),
      });
    }

    const reviews = await client.review.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: { id: true, author: true, text: true, rating: true, deletedAt: true },
    });
    for (const r of reviews) {
      items.push({
        model: "Review",
        modelLabel: TRASH_MODEL_LABELS.Review,
        id: r.id,
        label: `${r.author} (${r.rating}★)`,
        detail: r.text.slice(0, 80),
        deletedAt: r.deletedAt!,
        daysLeft: daysLeftFrom(r.deletedAt!, now),
      });
    }

    const inquiries = await client.hotelInquiry.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: { id: true, firstName: true, lastName: true, phone: true, deletedAt: true },
    });
    for (const i of inquiries) {
      items.push({
        model: "HotelInquiry",
        modelLabel: TRASH_MODEL_LABELS.HotelInquiry,
        id: i.id,
        label: `${i.firstName} ${i.lastName}`,
        detail: i.phone,
        deletedAt: i.deletedAt!,
        daysLeft: daysLeftFrom(i.deletedAt!, now),
      });
    }

    const tasks = await client.task.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: {
        id: true,
        title: true,
        status: true,
        priority: true,
        assignee: true,
        deletedAt: true,
      },
    });
    for (const t of tasks) {
      items.push({
        model: "Task",
        modelLabel: TRASH_MODEL_LABELS.Task,
        id: t.id,
        label: t.title,
        detail: [t.status, t.priority, t.assignee].filter(Boolean).join(" · "),
        deletedAt: t.deletedAt!,
        daysLeft: daysLeftFrom(t.deletedAt!, now),
      });
    }

    const users = await client.user.findMany({
      where: { deletedAt: { not: null } },
      orderBy: { deletedAt: "desc" },
      select: { id: true, name: true, email: true, points: true, deletedAt: true },
    });
    for (const u of users) {
      items.push({
        model: "User",
        modelLabel: TRASH_MODEL_LABELS.User,
        id: u.id,
        label: u.name ?? u.email,
        detail: `${u.email} · ${u.points.toLocaleString("tr-TR")} puan`,
        deletedAt: u.deletedAt!,
        daysLeft: daysLeftFrom(u.deletedAt!, now),
      });
    }

    return items.sort((x, y) => y.deletedAt.getTime() - x.deletedAt.getTime());
  } finally {
    await client.$disconnect().catch(() => {});
  }
}

// Saklama süresi dolan kayıtları kalıcı sil. Günlük cron'dan çağrılır
// (app/api/cron/reminders) ve çöp kutusu açıldığında da tetiklenir.
// İdempotent: silinecek kayıt yoksa hiçbir şey yapmaz.
export async function purgeExpiredTrash(
  now: Date = new Date()
): Promise<{ purged: number }> {
  const cutoff = new Date(now.getTime() - TRASH_RETENTION_DAYS * 86400000);
  const client = raw();
  try {
    let purged = 0;
    for (const model of TRASH_MODELS) {
      const d = delegateFor(client, model);
      const res = await d.deleteMany({ where: { deletedAt: { lt: cutoff } } });
      purged += res.count;
    }
    return { purged };
  } finally {
    await client.$disconnect().catch(() => {});
  }
}
