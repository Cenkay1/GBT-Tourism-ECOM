// Canlı veritabanını güncel şemaya taşır (SQLite).
//
// Neden bu script: prisma/migrations klasörü bir noktadan sonra veritabanıyla
// senkron değil (şema değişiklikleri `db push` ile yapıldı), bu yüzden
// `prisma migrate deploy` kullanılamıyor. Bu script eksik yapıları TESPİT EDİP
// ekler ve veriyi taşır; tekrar tekrar çalıştırılabilir (idempotent).
//
// Kullanım (proje kökünde) — hedef veritabanı AÇIKÇA verilmelidir:
//   DATABASE_URL="file:/var/www/gbt/data/prod.db" npx tsx scripts/deploy-migrate.ts
//
// Yaptıkları:
//   1. Bus, TourDeparture ve Payment tablolarını oluşturur (yoksa)
//   2. Tour/TourPlace/Booking/Passenger/Seat tablolarına eksik kolonları ekler
//   3. Her tur için bir sefer (TourDeparture) açıp koltukları ve rezervasyonları
//      ona bağlar — tek seferli turlar davranışını korur
//   4. TourPlace.type: DURAK → GEZI
//   5. Tour.placesToVisit serbest metnini GEZI kayıtlarına taşır
//
// Not: placesToVisit kolonu SİLİNMEZ (veri güvenliği). Prisma okumadığı için
// zararsızdır; istenirse sonradan elle düşürülebilir.
import { existsSync, statSync } from "node:fs";
// FİLTRESİZ istemci: lib/db.ts'ten export edilen `prisma` çöp kutusu filtresi
// (deletedAt: null) uyguluyor. Göç burada iki yüzden onu KULLANAMAZ:
//   1. Filtre her okumaya `deletedAt` koşulu ekliyor, ama kolonu bu script
//      oluşturuyor — henüz yokken sorgu "column does not exist" ile patlar
//      (canlıda göçün ilk satırında çökerdi).
//   2. Göç, silinmiş kayıtları da görmek zorunda: onların da seferleri
//      onarılmalı, kolonları eklenmeli.
import { rawPrismaClient } from "../lib/db";
import { repairSeatIndexes, repairSeatlessDepartures } from "../lib/seat-index-repair";
import {
  backfillCollectionLedger,
  backfillTourDeposit,
} from "../lib/legacy-backfill";
import { DEFAULT_DEPOSIT_PERCENT } from "../lib/shared";

const prisma = rawPrismaClient();

type ColumnInfo = { name: string };

// Yanlış veritabanına yazmaya karşı koruma.
// lib/db.ts, DATABASE_URL tanımsızsa sessizce "file:./dev.db"e düşer; bu script
// canlıda çalıştığı için böyle bir düşüş YENİ BOŞ bir dosya oluşturup "başarıyla
// tamamlandı" demesine yol açardı. O yüzden hedef açıkça verilmeli ve var olmalı.
async function assertTargetDatabase(): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error(
      'HATA: DATABASE_URL verilmedi.\n' +
        'Hedef veritabanını açıkça belirtin, örn.:\n' +
        '  DATABASE_URL="file:/var/www/gbt/data/prod.db" npx tsx scripts/deploy-migrate.ts'
    );
    process.exit(1);
  }

  if (url.startsWith("file:")) {
    const path = url.slice("file:".length);
    if (!existsSync(path)) {
      console.error(
        `HATA: Veritabanı dosyası bulunamadı: ${path}\n` +
          "Yolu kontrol edin (.env içindeki DATABASE_URL ile aynı olmalı).\n" +
          "Script yeni bir veritabanı OLUŞTURMAZ — yanlış dosyaya yazmamak için durdu."
      );
      process.exit(1);
    }
    const size = statSync(path).size;
    console.log(`Hedef veritabanı: ${path} (${(size / 1024).toFixed(0)} KB)`);
  } else {
    console.log(`Hedef veritabanı: ${url}`);
  }

  // Doğru veritabanı mı? Tur tablosu ve kayıt sayısı teyit için yazdırılır.
  if (!(await tableExists("Tour"))) {
    console.error(
      "HATA: Bu veritabanında Tour tablosu yok — muhtemelen yanlış dosya. Durdu."
    );
    process.exit(1);
  }
  const [tours, bookings] = await Promise.all([
    prisma.tour.count(),
    prisma.booking.count(),
  ]);
  console.log(`Mevcut veri: ${tours} tur, ${bookings} rezervasyon\n`);
  if (tours === 0) {
    console.error(
      "HATA: Veritabanında hiç tur yok — boş/yanlış veritabanı olabilir. Durdu.\n" +
        "Gerçekten boş bir kuruluma uyguluyorsanız bu kontrolü geçmek için " +
        "önce bir tur ekleyin veya script'i elle düzenleyin."
    );
    process.exit(1);
  }
}

async function columns(table: string): Promise<Set<string>> {
  const rows = await prisma.$queryRawUnsafe<ColumnInfo[]>(
    `PRAGMA table_info("${table}")`
  );
  return new Set(rows.map((r) => r.name));
}

async function tableExists(table: string): Promise<boolean> {
  const rows = await prisma.$queryRawUnsafe<{ name: string }[]>(
    `SELECT name FROM sqlite_master WHERE type='table' AND name=?`,
    table
  );
  return rows.length > 0;
}

// Kolonu yalnızca yoksa ekler.
async function addColumn(table: string, column: string, ddl: string) {
  const existing = await columns(table);
  if (existing.has(column)) return false;
  await prisma.$executeRawUnsafe(`ALTER TABLE "${table}" ADD COLUMN ${ddl}`);
  console.log(`  + ${table}.${column}`);
  return true;
}

async function main() {
  await assertTargetDatabase();

  console.log("== 1. Tablolar ==");

  if (!(await tableExists("Bus"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "Bus" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "name" TEXT NOT NULL,
        "plate" TEXT NOT NULL,
        "vehicleType" TEXT NOT NULL,
        "seatLayout" TEXT NOT NULL,
        "seatRows" INTEGER NOT NULL,
        "doorAfterRow" INTEGER,
        "backRowFull" BOOLEAN NOT NULL DEFAULT false,
        "notes" TEXT NOT NULL DEFAULT '',
        "active" BOOLEAN NOT NULL DEFAULT true,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
    console.log("  + Bus tablosu");
  } else {
    console.log("  = Bus tablosu zaten var");
  }

  if (!(await tableExists("TourDeparture"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "TourDeparture" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tourId" TEXT NOT NULL,
        "departureDate" DATETIME NOT NULL,
        "returnDate" DATETIME,
        "capacity" INTEGER,
        "busId" TEXT,
        "status" TEXT NOT NULL DEFAULT 'AKTIF',
        "sortOrder" INTEGER NOT NULL DEFAULT 0,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "TourDeparture_tourId_fkey" FOREIGN KEY ("tourId")
          REFERENCES "Tour" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "TourDeparture_busId_fkey" FOREIGN KEY ("busId")
          REFERENCES "Bus" ("id") ON DELETE SET NULL ON UPDATE CASCADE
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "TourDeparture_tourId_departureDate_idx" ON "TourDeparture"("tourId", "departureDate")`
    );
    console.log("  + TourDeparture tablosu");
  } else {
    console.log("  = TourDeparture tablosu zaten var");
  }

  // iyzico ödeme kayıt tablosu.
  if (!(await tableExists("Payment"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "Payment" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "bookingId" TEXT NOT NULL,
        "provider" TEXT NOT NULL DEFAULT 'IYZICO',
        "token" TEXT,
        "paymentId" TEXT,
        "status" TEXT NOT NULL DEFAULT 'BASLATILDI',
        "amount" INTEGER NOT NULL,
        "paidAmount" INTEGER,
        "currency" TEXT NOT NULL DEFAULT 'TRY',
        "installment" INTEGER,
        "cardFamily" TEXT,
        "cardLastFour" TEXT,
        "fraudStatus" INTEGER,
        "errorCode" TEXT,
        "errorMessage" TEXT,
        "refundedAt" DATETIME,
        "refundRef" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Payment_bookingId_fkey" FOREIGN KEY ("bookingId")
          REFERENCES "Booking" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX "Payment_token_key" ON "Payment"("token")`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "Payment_bookingId_idx" ON "Payment"("bookingId")`
    );
    console.log("  + Payment tablosu");
  } else {
    console.log("  = Payment tablosu zaten var");
  }

  // Kayıtlı Excel sütun şablonları.
  if (!(await tableExists("ExcelTemplate"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "ExcelTemplate" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "name" TEXT NOT NULL,
        "columns" TEXT NOT NULL,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX "ExcelTemplate_name_key" ON "ExcelTemplate"("name")`
    );
    console.log("  + ExcelTemplate tablosu");
  } else {
    console.log("  = ExcelTemplate tablosu zaten var");
  }

  // Fatura kayıtları (Paraşüt e-Arşiv entegrasyonu).
  if (!(await tableExists("Invoice"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "Invoice" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "bookingId" TEXT NOT NULL,
        "provider" TEXT NOT NULL DEFAULT 'PARASUT',
        "contactId" TEXT,
        "invoiceId" TEXT,
        "eArchiveId" TEXT,
        "status" TEXT NOT NULL DEFAULT 'BEKLIYOR',
        "attempts" INTEGER NOT NULL DEFAULT 0,
        "errorMessage" TEXT,
        "emailSentAt" DATETIME,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Invoice_bookingId_fkey" FOREIGN KEY ("bookingId")
          REFERENCES "Booking" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX "Invoice_bookingId_key" ON "Invoice"("bookingId")`
    );
    console.log("  + Invoice tablosu");
  } else {
    console.log("  = Invoice tablosu zaten var");
  }

  // Tahsilat defteri (ön satış / elden kısmi ödeme). Booking.paidAmount bu
  // satırların toplamından türetilir.
  if (!(await tableExists("Collection"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "Collection" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "bookingId" TEXT NOT NULL,
        "amount" INTEGER NOT NULL,
        "method" TEXT NOT NULL,
        "note" TEXT NOT NULL DEFAULT '',
        "paymentId" TEXT,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Collection_bookingId_fkey" FOREIGN KEY ("bookingId")
          REFERENCES "Booking" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      )`);
    // paymentId UNIQUE: iyzico callback'i iki kez gelirse aynı para ikinci kez
    // tahsilat olarak yazılmaz (mükerrer tahsilat koruması).
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX "Collection_paymentId_key" ON "Collection"("paymentId")`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "Collection_bookingId_idx" ON "Collection"("bookingId")`
    );
    console.log("  + Collection tablosu");
  } else {
    console.log("  = Collection tablosu zaten var");
  }

  // "Tatil & Otel" bize ulaşın formundan gelen talepler.
  if (!(await tableExists("HotelInquiry"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "HotelInquiry" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "firstName" TEXT NOT NULL,
        "lastName" TEXT NOT NULL,
        "phone" TEXT NOT NULL,
        "note" TEXT NOT NULL DEFAULT '',
        "status" TEXT NOT NULL DEFAULT 'YENI',
        "emailSent" BOOLEAN NOT NULL DEFAULT false,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
    console.log("  + HotelInquiry tablosu");
  } else {
    console.log("  = HotelInquiry tablosu zaten var");
  }

  // Kayıtlı yolcular (müşterinin hesabına kaydettiği kişiler).
  if (!(await tableExists("SavedPassenger"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "SavedPassenger" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "userId" TEXT NOT NULL,
        "firstName" TEXT NOT NULL,
        "lastName" TEXT NOT NULL,
        "idNumber" TEXT,
        "birthDate" DATETIME,
        "gender" TEXT,
        "nationality" TEXT NOT NULL DEFAULT 'TC',
        "country" TEXT,
        "label" TEXT NOT NULL DEFAULT '',
        "isSelf" BOOLEAN NOT NULL DEFAULT false,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "SavedPassenger_userId_fkey" FOREIGN KEY ("userId")
          REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "SavedPassenger_userId_idx" ON "SavedPassenger"("userId")`
    );
    console.log("  + SavedPassenger tablosu");
  } else {
    console.log("  = SavedPassenger tablosu zaten var");
  }

  // Waitlist — dolu seferler için koltuksuz yedek talepler.
  if (!(await tableExists("Waitlist"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "Waitlist" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "tourId" TEXT NOT NULL,
        "departureId" TEXT,
        "contactName" TEXT NOT NULL,
        "contactPhone" TEXT NOT NULL,
        "contactEmail" TEXT NOT NULL,
        "quantity" INTEGER NOT NULL DEFAULT 1,
        "note" TEXT NOT NULL DEFAULT '',
        "userId" TEXT,
        "status" TEXT NOT NULL DEFAULT 'BEKLIYOR',
        "bookingId" TEXT,
        "handledAt" DATETIME,
        "handledNote" TEXT NOT NULL DEFAULT '',
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Waitlist_tourId_fkey" FOREIGN KEY ("tourId")
          REFERENCES "Tour" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "Waitlist_departureId_fkey" FOREIGN KEY ("departureId")
          REFERENCES "TourDeparture" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "Waitlist_userId_fkey" FOREIGN KEY ("userId")
          REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "Waitlist_departureId_status_idx" ON "Waitlist"("departureId", "status")`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "Waitlist_tourId_idx" ON "Waitlist"("tourId")`
    );
    console.log("  + Waitlist tablosu");
  } else {
    console.log("  = Waitlist tablosu zaten var");
  }

  // Coupon — indirim kuponları (puan karşılığı ya da kampanya).
  if (!(await tableExists("Coupon"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "Coupon" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "code" TEXT NOT NULL,
        "amount" INTEGER NOT NULL,
        "userId" TEXT,
        "pointsSpent" INTEGER NOT NULL DEFAULT 0,
        "status" TEXT NOT NULL DEFAULT 'AKTIF',
        "note" TEXT NOT NULL DEFAULT '',
        "usedAt" DATETIME,
        "expiresAt" DATETIME,
        "createdBy" TEXT NOT NULL DEFAULT 'MUSTERI',
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "Coupon_userId_fkey" FOREIGN KEY ("userId")
          REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX "Coupon_code_key" ON "Coupon"("code")`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "Coupon_userId_status_idx" ON "Coupon"("userId", "status")`
    );
    console.log("  + Coupon tablosu");
  } else {
    console.log("  = Coupon tablosu zaten var");
  }

  // BookingTransfer — rezervasyon devirleri (yolcu değişimi, başka tura devir).
  if (!(await tableExists("BookingTransfer"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "BookingTransfer" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "bookingId" TEXT NOT NULL,
        "targetBookingId" TEXT,
        "passengerId" TEXT,
        "seatCode" TEXT,
        "fromFirstName" TEXT NOT NULL,
        "fromLastName" TEXT NOT NULL,
        "fromIdNumber" TEXT,
        "fromEmail" TEXT NOT NULL,
        "fromUserId" TEXT,
        "toFirstName" TEXT NOT NULL,
        "toLastName" TEXT NOT NULL,
        "toEmail" TEXT NOT NULL,
        "toPhone" TEXT NOT NULL,
        "toUserId" TEXT,
        "priceDifference" INTEGER NOT NULL DEFAULT 0,
        "differenceStatus" TEXT NOT NULL DEFAULT 'YOK',
        "differenceToken" TEXT,
        "actor" TEXT NOT NULL,
        "actorEmail" TEXT NOT NULL,
        "ownershipMoved" BOOLEAN NOT NULL DEFAULT false,
        "note" TEXT NOT NULL DEFAULT '',
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "BookingTransfer_bookingId_fkey" FOREIGN KEY ("bookingId")
          REFERENCES "Booking" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "BookingTransfer_targetBookingId_fkey" FOREIGN KEY ("targetBookingId")
          REFERENCES "Booking" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
        CONSTRAINT "BookingTransfer_fromUserId_fkey" FOREIGN KEY ("fromUserId")
          REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
        CONSTRAINT "BookingTransfer_toUserId_fkey" FOREIGN KEY ("toUserId")
          REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX "BookingTransfer_differenceToken_key" ON "BookingTransfer"("differenceToken")`
    );
    for (const col of ["bookingId", "fromUserId", "targetBookingId"]) {
      await prisma.$executeRawUnsafe(
        `CREATE INDEX "BookingTransfer_${col}_idx" ON "BookingTransfer"("${col}")`
      );
    }
    console.log("  + BookingTransfer tablosu");
  } else {
    console.log("  = BookingTransfer tablosu zaten var");
  }

  // BusDayPlan — araç takvimi hücreleri (özel kiralama, bakım, tutuldu).
  if (!(await tableExists("BusDayPlan"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "BusDayPlan" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "busId" TEXT NOT NULL,
        "date" DATETIME NOT NULL,
        "status" TEXT NOT NULL DEFAULT 'MUSAIT',
        "driver" TEXT NOT NULL DEFAULT '',
        "note" TEXT NOT NULL DEFAULT '',
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "BusDayPlan_busId_fkey" FOREIGN KEY ("busId")
          REFERENCES "Bus" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE UNIQUE INDEX "BusDayPlan_busId_date_key" ON "BusDayPlan"("busId", "date")`
    );
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "BusDayPlan_date_idx" ON "BusDayPlan"("date")`
    );
    console.log("  + BusDayPlan tablosu");
  } else {
    console.log("  = BusDayPlan tablosu zaten var");
  }

  // Task / TaskNote — görev panosu (yapılacaklar, öncelik, ilerleme notları).
  if (!(await tableExists("Task"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "Task" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "title" TEXT NOT NULL,
        "description" TEXT NOT NULL DEFAULT '',
        "status" TEXT NOT NULL DEFAULT 'YAPILACAK',
        "priority" TEXT NOT NULL DEFAULT 'ORTA',
        "assignee" TEXT NOT NULL DEFAULT '',
        "dueDate" DATETIME,
        "sortOrder" INTEGER NOT NULL DEFAULT 0,
        "attachments" TEXT NOT NULL DEFAULT '[]',
        "closedAt" DATETIME,
        "deletedAt" DATETIME,
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "Task_status_sortOrder_idx" ON "Task"("status", "sortOrder")`
    );
    console.log("  + Task tablosu");
  } else {
    console.log("  = Task tablosu zaten var");
  }

  if (!(await tableExists("TaskNote"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "TaskNote" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "taskId" TEXT NOT NULL,
        "body" TEXT NOT NULL DEFAULT '',
        "attachments" TEXT NOT NULL DEFAULT '[]',
        "author" TEXT NOT NULL DEFAULT '',
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "TaskNote_taskId_fkey" FOREIGN KEY ("taskId")
          REFERENCES "Task" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "TaskNote_taskId_createdAt_idx" ON "TaskNote"("taskId", "createdAt")`
    );
    console.log("  + TaskNote tablosu");
  } else {
    console.log("  = TaskNote tablosu zaten var");
  }

  // Kısmi iptal kaydı (bir rezervasyondan çıkarılan yolcular).
  if (!(await tableExists("BookingCancellation"))) {
    await prisma.$executeRawUnsafe(`
      CREATE TABLE "BookingCancellation" (
        "id" TEXT NOT NULL PRIMARY KEY,
        "bookingId" TEXT NOT NULL,
        "firstName" TEXT NOT NULL,
        "lastName" TEXT NOT NULL,
        "idNumber" TEXT,
        "seatCode" TEXT,
        "amount" INTEGER NOT NULL,
        "reason" TEXT NOT NULL,
        "actor" TEXT NOT NULL DEFAULT 'ADMIN',
        "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "BookingCancellation_bookingId_fkey" FOREIGN KEY ("bookingId")
          REFERENCES "Booking" ("id") ON DELETE CASCADE ON UPDATE CASCADE
      )`);
    await prisma.$executeRawUnsafe(
      `CREATE INDEX "BookingCancellation_bookingId_idx" ON "BookingCancellation"("bookingId")`
    );
    console.log("  + BookingCancellation tablosu");
  } else {
    console.log("  = BookingCancellation tablosu zaten var");
  }

  console.log("== 2. Kolonlar ==");
  let added = 0;
  // Dönüş değeri: kolon YENİ eklendiyse true. Kolona bağlı bir indeks
  // kurmak gerektiğinde çağıran bunu kontrol ediyor.
  const add = async (t: string, c: string, ddl: string): Promise<boolean> => {
    const created = await addColumn(t, c, ddl);
    if (created) added++;
    return created;
  };

  // Tour
  await add("Tour", "documents", `"documents" TEXT NOT NULL DEFAULT '[]'`);
  await add("Tour", "busId", `"busId" TEXT`);
  await add("Tour", "hasAccommodation", `"hasAccommodation" BOOLEAN NOT NULL DEFAULT false`);
  await add("Tour", "singleSupplement", `"singleSupplement" INTEGER NOT NULL DEFAULT 2000`);
  await add("Tour", "doorAfterRow", `"doorAfterRow" INTEGER`);
  // Ön satış (kapora): 0 = bu turda ön ödeme kapalı (mevcut turların davranışı
  // değişmesin diye varsayılan 0; acente turu düzenleyip oranı girer).
  await add("Tour", "depositPercent", `"depositPercent" INTEGER NOT NULL DEFAULT 0`);
  await add("Tour", "balanceDueDays", `"balanceDueDays" INTEGER NOT NULL DEFAULT 5`);
  await add("Tour", "backRowFull", `"backRowFull" BOOLEAN NOT NULL DEFAULT false`);

  // --- Çöp kutusu (Son Silinenler) kolonları ---
  // Panelden silinen HER ŞEY artık çöp kutusuna gidiyor; bu modellerin
  // deletedAt kolonu olmak zorunda (bkz. lib/trash.ts TRASH_MODELS ve
  // lib/db.ts SOFT_DELETE_MODELS — iki liste aynı küme).
  for (const t of [
    "Booking",
    "Collection",
    "Waitlist",
    "Coupon",
    "Review",
    "HotelInquiry",
    "User",
  ]) {
    if (await tableExists(t)) {
      await add(t, "deletedAt", `"deletedAt" DATETIME`);
    }
  }

  // Bus
  await add("Bus", "seatMap", `"seatMap" TEXT`);

  // BusDayPlan — araç takvimi. Tablo zaten varsa (önceki dağıtım) şoför
  // kolonu sonradan eklenir.
  if (await tableExists("BusDayPlan")) {
    await add("BusDayPlan", "driver", `"driver" TEXT NOT NULL DEFAULT ''`);
  }

  // TourPlace
  await add("TourPlace", "boardingTime", `"boardingTime" TEXT`);
  await add("TourPlace", "showOnMap", `"showOnMap" BOOLEAN NOT NULL DEFAULT true`);
  await add("TourPlace", "price", `"price" INTEGER`);

  // Seat
  await add("Seat", "departureId", `"departureId" TEXT`);

  // Booking
  await add("Booking", "departureId", `"departureId" TEXT`);
  await add("Booking", "boardingName", `"boardingName" TEXT`);
  await add("Booking", "boardingPlaceId", `"boardingPlaceId" TEXT`);
  await add("Booking", "rooms", `"rooms" TEXT`);
  await add("Booking", "accommodationType", `"accommodationType" TEXT`);
  await add("Booking", "paymentMethod", `"paymentMethod" TEXT NOT NULL DEFAULT 'ONLINE'`);
  // Satın alma rızaları (KVKK + mesafeli satış). Geçmiş kayıtlarda NULL kalır.
  await add("Booking", "consentAcceptedAt", `"consentAcceptedAt" DATETIME`);
  await add("Booking", "consentVersion", `"consentVersion" TEXT`);
  await add("Booking", "consentIp", `"consentIp" TEXT`);
  await add("Booking", "invoicePassengerIndex", `"invoicePassengerIndex" INTEGER`);
  // Tahsilat: paidAmount tahsil edilen tutar, balanceDueAt kalan ödemenin son
  // tarihi, balanceToken müşterinin kalan ödeme bağlantısının gizli anahtarı.
  // paidAmount DEFAULT 0 ile eklenir; aşağıdaki 4. adım geçmiş ödenmiş
  // rezervasyonları toplam tutarına eşitler (yoksa hepsi "ödenmemiş" görünür).
  await add("Booking", "paidAmount", `"paidAmount" INTEGER NOT NULL DEFAULT 0`);
  await add("Booking", "balanceDueAt", `"balanceDueAt" DATETIME`);
  await add("Booking", "balanceReminderSentAt", `"balanceReminderSentAt" DATETIME`);
  await add("Booking", "balanceToken", `"balanceToken" TEXT`);
  // balanceToken UNIQUE: /kalan-odeme/<token> adresi tek bir rezervasyona
  // çözümlenmeli. Kolon sonradan eklendiği için indeks ayrıca kurulur.
  if ((await columns("Booking")).has("balanceToken")) {
    const idx = await prisma.$queryRawUnsafe<{ name: string }[]>(
      `SELECT name FROM sqlite_master WHERE type='index' AND name='Booking_balanceToken_key'`
    );
    if (idx.length === 0) {
      await prisma.$executeRawUnsafe(
        `CREATE UNIQUE INDEX "Booking_balanceToken_key" ON "Booking"("balanceToken")`
      );
      console.log("  + Booking.balanceToken UNIQUE indeksi");
    }
  }

  // Passenger
  await add("Passenger", "birthDate", `"birthDate" DATETIME`);
  await add("Passenger", "nationality", `"nationality" TEXT`);
  await add("Passenger", "country", `"country" TEXT`);
  await add("Passenger", "ageBand", `"ageBand" TEXT`);
  await add("Passenger", "roomIndex", `"roomIndex" INTEGER`);
  await add("Passenger", "idDocument", `"idDocument" TEXT`);
  await add("Passenger", "ageVerified", `"ageVerified" BOOLEAN NOT NULL DEFAULT false`);

  // User — üyelik aktif mi (admin "pasife al"). Mevcut üyeler aktif sayılır.
  await add("User", "active", `"active" BOOLEAN NOT NULL DEFAULT true`);

  // Devir: sahipliğin bu kişiye geçtiği an (zincirleme devir hesabı için).
  await add("Booking", "ownerSince", `"ownerSince" DATETIME`);

  // Sepet kilidi: koltuk seçimde tutuluyor (15 dk). holdToken çerezdeki sepet
  // anahtarı, holdExpiresAt kilidin bitişi. NULL = rezervasyon kilidi ya da boş.
  await add("Seat", "holdToken", `"holdToken" TEXT`);
  await add("Seat", "holdExpiresAt", `"holdExpiresAt" DATETIME`);

  // Kupon: rezervasyona bağlı indirim kuponu ve düşen tutar.
  await add("Booking", "couponId", `"couponId" TEXT`);
  await add("Booking", "couponAmount", `"couponAmount" INTEGER NOT NULL DEFAULT 0`);

  // Sepet anahtarı: müşteri ödemeden geri çıktığında kendi yarım kalmış
  // işlemini bulabilsin diye saklanır (lib/cart.ts getPendingCheckout).
  // Bu kolon olmadan sepet akışı 500 verir.
  if (await add("Booking", "cartToken", `"cartToken" TEXT`)) {
    // Dönen müşterinin rezervasyonu bu anahtarla aranıyor.
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS "Booking_cartToken_idx" ON "Booking"("cartToken")`
    );
    console.log(`  + Booking_cartToken_idx`);
  }

  // Çöp kutusu ("Son Silinenler"): silme işareti. NULL = silinmemiş, yani
  // mevcut kayıtların hepsi aktif kalır.
  await add("Tour", "deletedAt", `"deletedAt" DATETIME`);
  await add("Banner", "deletedAt", `"deletedAt" DATETIME`);
  await add("Bus", "deletedAt", `"deletedAt" DATETIME`);
  await add("Amenity", "deletedAt", `"deletedAt" DATETIME`);

  if (added === 0) console.log("  = eksik kolon yok");

  console.log("== 3. Seferler (TourDeparture) ==");
  const tours = await prisma.tour.findMany({
    include: { departures: true },
    orderBy: { createdAt: "asc" },
  });
  let created = 0;
  let seatsLinked = 0;
  let bookingsLinked = 0;
  const duplicates: string[] = [];
  for (const t of tours) {
    let departure = t.departures[0];
    if (!departure) {
      departure = await prisma.tourDeparture.create({
        data: {
          tourId: t.id,
          departureDate: t.departureDate,
          returnDate: t.returnDate,
          capacity: t.bookingType === "KONTENJAN" ? t.capacity : null,
          status: "AKTIF",
          sortOrder: 0,
        },
      });
      created++;
    }
    // Koltukları sefere bağla. Aynı kod birden çok kez varsa (bozuk veri)
    // yalnızca ilki bağlanır; kalanlar raporlanır ki elle incelenebilsin.
    const loose = await prisma.seat.findMany({
      where: { tourId: t.id, departureId: null },
      select: { id: true, code: true },
      orderBy: { id: "asc" },
    });
    const seen = new Set<string>();
    for (const seat of loose) {
      if (seen.has(seat.code)) {
        duplicates.push(`${t.title}/${seat.code}`);
        continue;
      }
      seen.add(seat.code);
      await prisma.seat.update({
        where: { id: seat.id },
        data: { departureId: departure.id },
      });
      seatsLinked++;
    }
    bookingsLinked += (
      await prisma.booking.updateMany({
        where: { tourId: t.id, departureId: null },
        data: { departureId: departure.id },
      })
    ).count;
  }
  console.log(
    `  tur: ${tours.length} · yeni sefer: ${created} · bağlanan koltuk: ${seatsLinked} · bağlanan rezervasyon: ${bookingsLinked}`
  );
  if (duplicates.length > 0) {
    console.log(
      `  ! ${duplicates.length} koltuk aynı koda sahip olduğu için bağlanmadı: ${duplicates
        .slice(0, 10)
        .join(", ")}${duplicates.length > 10 ? " …" : ""}`
    );
  }

  console.log("== 4. Yer tipleri (DURAK → GEZI) ==");
  const renamed = await prisma.tourPlace.updateMany({
    where: { type: "DURAK" },
    data: { type: "GEZI" },
  });
  console.log(`  çevrilen: ${renamed.count}`);

  console.log("== 5. Gezilecek Yerler (serbest metin → kayıt) ==");
  let movedRows = 0;
  const tourCols = await columns("Tour");
  if (!tourCols.has("placesToVisit")) {
    console.log("  = placesToVisit kolonu yok, taşınacak metin bulunmuyor");
  } else {
    const withText = await prisma.$queryRawUnsafe<
      { id: string; title: string; placesToVisit: string }[]
    >(`SELECT id, title, placesToVisit FROM Tour WHERE placesToVisit <> ''`);
    for (const t of withText) {
      const lines = t.placesToVisit
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) continue;
      const existing = await prisma.tourPlace.findMany({
        where: { tourId: t.id },
        select: { name: true, sortOrder: true, type: true },
      });
      const have = new Set(
        existing
          .filter((p) => p.type === "GEZI")
          .map((p) => p.name.toLocaleLowerCase("tr"))
      );
      let order = existing.reduce((m, p) => Math.max(m, p.sortOrder), -1) + 1;
      for (const line of lines) {
        if (have.has(line.toLocaleLowerCase("tr"))) continue;
        await prisma.tourPlace.create({
          data: { tourId: t.id, type: "GEZI", name: line, sortOrder: order++ },
        });
        movedRows++;
      }
      // Tekrar çalıştırmada kopya oluşmasın diye metni temizle.
      await prisma.$executeRawUnsafe(
        `UPDATE Tour SET placesToVisit = '' WHERE id = ?`,
        t.id
      );
      console.log(`  ${t.title}: ${lines.length} satır taşındı`);
    }
    if (movedRows === 0) console.log("  = taşınacak metin yok");
  }

  // Koltuk benzersizliği artık (departureId, code) üzerinde. Veriler sefere
  // BAĞLANDIKTAN SONRA onarılır — önce yapılırsa bağlama sırasında çakışır.
  //
  // ÖNEMLİ: eski (tourId, code) indeksi düşürülmezse bir tur aynı koltuk kodunu
  // yalnız bir kez tutabilir ve ikinci sefer eklenince tur kaydı 500 döner.
  console.log("== 6. İndeksler ==");
  const indexResult = await repairSeatIndexes(prisma);
  for (const name of indexResult.dropped) {
    console.log(`  - eski benzersiz indeks düşürüldü: ${name}`);
  }
  if (indexResult.created) {
    console.log("  + Seat(departureId, code) benzersiz indeks");
  } else {
    console.log("  = Seat(departureId, code) indeksi zaten var");
  }
  if (indexResult.dropped.length === 0 && !indexResult.created) {
    console.log("  = indeksler zaten doğru");
  }

  console.log("== 7. Koltuksuz seferler ==");
  const seatless = await repairSeatlessDepartures(prisma);
  const failedCount = seatless.failed.length;
  const skippedCount = seatless.skipped.length;
  if (
    seatless.repaired.length === 0 &&
    seatless.failed.length === 0 &&
    seatless.skipped.length === 0
  ) {
    // Bu satır YALNIZCA üç kova da boşken yazılır — aksi halde atlanan veya
    // başarısız bir sefer varken görevliye yanlışlıkla "sorun yok" denir.
    console.log("  = koltuksuz sefer yok");
  } else {
    for (const r of seatless.repaired) {
      console.log(`  + ${r.departureId}: ${r.seats} koltuk üretildi`);
    }
  }
  if (seatless.skipped.length > 0) {
    for (const r of seatless.skipped) {
      console.log(`  ! ${r.departureId}: atlandı — ${r.reason}`);
    }
    console.log(`  ! ${seatless.skipped.length} sefer düzeni çözülemediği için atlandı — elle incelenmeli`);
  }
  if (seatless.failed.length > 0) {
    for (const r of seatless.failed) {
      console.log(`  ! ${r.departureId}: koltuk üretilemedi — ${r.error}`);
    }
    console.log(`  ! ${seatless.failed.length} sefer onarılamadı — elle incelenmeli`);
  }

  console.log("== 8. Geçmiş rezervasyonların tahsilatı ==");
  // KALDIRILDI — bu adım PARA UYDURUYORDU.
  //
  // Eskiden şunu yapıyordu:
  //   UPDATE Booking SET paidAmount = totalAmount
  //   WHERE status = 'ODENDI' AND paidAmount = 0
  //
  // Amacı tahsilat kolonu ilk eklendiğinde geçmiş kayıtların panelde
  // "ödeme alınmadı" (kırmızı) görünmesini engellemekti ve TEK SEFERLİK bir
  // göç olarak yazılmıştı. Ama her dağıtımda çalışıyordu ve "ODENDI" durumu
  // paranın GERÇEKTEN tahsil edildiğini göstermiyor: ön ödemeli ya da hiç
  // tahsil edilmemiş rezervasyonlar da bu duruma gelebiliyor. Sonuç: tahsil
  // edilmemiş rezervasyonlar kendiliğinden "tamamı ödendi" görünüyordu.
  //
  // Daha kötüsü: görevli bir tutarı elle düzeltip 0'a çekse bile BİR SONRAKİ
  // DAĞITIM onu sessizce yeniden toplam tutara şişiriyordu — düzeltmenin
  // kalıcı olmasının imkânı yoktu.
  //
  // Artık paranın tek doğru kaynağı tahsilat defteri (Collection). Eksik
  // görünen kayıtlar için panelden tahsilat girilir; hangi kayıtların
  // şüpheli olduğunu scripts/tahsilat-denetimi.ts raporlar.
  console.log("  = atlandı (bu adım kaldırıldı — gerekçe kaynakta)");

  // Geçmişte paidAmount deftersiz doldurulmuştu (yukarıdaki kaldırılan adım
  // ve tahsilat sisteminden önceki kayıtlar). paidAmount artık defterden
  // türetildiği için (syncPaidAmount) böyle bir kayda ilk tahsilat
  // girildiğinde eski tutar yok oluyordu: 500 ödenmiş rezervasyona 1500
  // girilince bakiye kapanmıyor, 500 borç kalıyordu. Açılış satırı bunu
  // kapatıyor.
  //
  // DİKKAT: açılış satırı paidAmount'ı DOĞRU VARSAYAR. Kaldırılan 8. adım
  // yüzünden şişmiş bir tutar varsa, açılış satırı o yanlış tutarı deftere
  // yazar. Denetim için: scripts/tahsilat-denetimi.ts
  console.log("== 9. Tahsilat defteri açılış kayıtları ==");
  const ledger = await backfillCollectionLedger(prisma);
  console.log(
    ledger.created > 0
      ? `  + ${ledger.created} rezervasyona açılış satırı yazıldı ` +
          `(${ledger.linked} tanesi iyzico ödemesiyle eşlendi), ${ledger.skipped} kayıt zaten defterliydi`
      : `  = açılış satırı gereken rezervasyon yok (${ledger.skipped} kayıt zaten defterli)`
  );

  console.log("== 10. Eski turlarda ön ödeme (kapora) ==");
  // depositPercent şemaya 0 varsayılanıyla eklendi ve yalnız YENİ tur formu
  // %25 öneriyor. Daha önce açılmış turlarda 0 kaldığı için müşteri "ön ödeme
  // ile rezerve et" seçeneğini hiç görmüyor, o turda açık bakiye hiç
  // oluşmuyordu. Elle ayarlanmış oranlara dokunulmaz.
  const deposit = await backfillTourDeposit(DEFAULT_DEPOSIT_PERCENT, prisma);
  console.log(
    deposit.updated > 0
      ? `  + ${deposit.updated} turda ön ödeme %${deposit.percent} olarak açıldı`
      : "  = ön ödemesi kapalı tur yok"
  );

  console.log("== Özet ==");
  const counts = await prisma.tourPlace.groupBy({ by: ["type"], _count: true });
  console.log("  yer tipleri:", JSON.stringify(counts));
  console.log("  sefer sayısı:", await prisma.tourDeparture.count());
  console.log("  otobüs sayısı:", await prisma.bus.count());
  console.log(
    "  seferi olmayan koltuk:",
    await prisma.seat.count({ where: { departureId: null } })
  );
  console.log(
    "  seferi olmayan rezervasyon:",
    await prisma.booking.count({ where: { departureId: null } })
  );
  if (failedCount === 0 && skippedCount === 0) {
    console.log("\nTamamlandı ✅");
  } else {
    const parts: string[] = [];
    if (failedCount > 0) parts.push(`${failedCount} sefer onarılamadı`);
    if (skippedCount > 0) parts.push(`${skippedCount} sefer düzeni çözülemediği için atlandı`);
    console.log(
      `\nTamamlandı — UYARI: ${parts.join(", ")} ⚠️\n` +
        "  Sorunlu seferler yukarıdaki '!' ile işaretlenen satırlarda listelenmiştir.\n" +
        "  koltuklar henüz o seferlere yazılmadığı için script tekrar çalıştırılabilir."
    );
  }
}

main()
  .catch((e) => {
    console.error("HATA:", e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
