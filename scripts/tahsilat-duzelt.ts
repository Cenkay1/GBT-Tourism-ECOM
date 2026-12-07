// Yanlış "tahsil edildi" görünen rezervasyonları düzeltir.
//
// Ne yapar: seçilen kayıtların AÇILIŞ SATIRINI çöp kutusuna taşır ve
// paidAmount'ı defterden yeniden hesaplar — yani tahsilat 0'a döner ve
// rezervasyon açık bakiyeli görünür. Rezervasyonun kendisine, koltuğuna,
// durumuna DOKUNULMAZ.
//
// Geri alınabilir: açılış satırı silinmez, deletedAt işaretlenir (Son
// Silinenler'den 25 gün içinde geri yüklenebilir).
//
// Kullanım — ÖNCE önizleme (hiçbir şey değişmez):
//   DATABASE_URL="file:/var/www/gbt/data/prod.db" npx tsx scripts/tahsilat-duzelt.ts --supheli
//
// Sonra uygulamak için:
//   ... npx tsx scripts/tahsilat-duzelt.ts --supheli --uygula
//
// Tek bir kaydı düzeltmek için:
//   ... npx tsx scripts/tahsilat-duzelt.ts --id <rezervasyonId> --uygula
import { rawPrismaClient } from "../lib/db";
import { denetle, type Kanit } from "../lib/collection-audit";

const prisma = rawPrismaClient();

function tl(n: number): string {
  return n.toLocaleString("tr-TR") + " ₺";
}

async function main() {
  const argv = process.argv.slice(2);
  const uygula = argv.includes("--uygula");
  const idIndex = argv.indexOf("--id");
  const tekId = idIndex >= 0 ? argv[idIndex + 1] : null;

  const siniflar: Kanit[] = [];
  if (argv.includes("--supheli")) siniflar.push("SUPHELI");
  if (argv.includes("--kanitsiz")) siniflar.push("KANITSIZ");
  if (argv.includes("--elden")) siniflar.push("ELDEN");

  if (!tekId && siniflar.length === 0) {
    console.error(
      "Hangi kayıtlar düzeltilecek belirtilmedi.\n" +
        "  --supheli   defter çalışırken açılmış ama hiç tahsilat girilmemiş kayıtlar (en sık durum)\n" +
        "  --kanitsiz  online satış ama başarılı ödeme kaydı yok\n" +
        "  --elden     defterden ESKİ nakit/havale satışlar (dikkat: para gerçekten alınmış olabilir)\n" +
        "  --id <id>   tek bir rezervasyon\n\n" +
        "Önce scripts/tahsilat-denetimi.ts ile raporu okuyun."
    );
    process.exit(1);
  }

  const { satirlar } = await denetle(prisma);
  const hedef = satirlar.filter((s) =>
    tekId ? s.id === tekId : siniflar.includes(s.kanit)
  );

  if (hedef.length === 0) {
    console.log("Düzeltilecek kayıt bulunamadı.");
    await prisma.$disconnect();
    return;
  }

  // Açılış satırı yoksa düzeltecek bir şey yok; iyzico'ya bağlıysa
  // dokunulmaz (gerçek para hareketi — iade akışı kullanılmalı).
  const yapilabilir = hedef.filter(
    (s) => s.acilisSatiriId && !s.acilisSatiriKilitli
  );
  const atlanan = hedef.filter(
    (s) => !s.acilisSatiriId || s.acilisSatiriKilitli
  );

  console.log(uygula ? "=== UYGULANIYOR ===" : "=== ÖNİZLEME (hiçbir şey değişmiyor) ===");
  console.log("");
  for (const s of yapilabilir) {
    console.log(
      `${s.id}  ${s.contactName} · ${s.tourTitle.slice(0, 35)}`
    );
    console.log(
      `  tahsil görünen ${tl(s.paidAmount)} → 0 ₺   (toplam ${tl(s.totalAmount)} borçlu kalacak)`
    );
  }
  if (atlanan.length > 0) {
    console.log("");
    console.log(`Atlanan ${atlanan.length} kayıt:`);
    for (const s of atlanan) {
      console.log(
        `  ${s.id} — ${
          s.acilisSatiriKilitli
            ? "açılış satırı iyzico ödemesine bağlı (gerçek para)"
            : "açılış satırı yok"
        }`
      );
    }
  }

  console.log("");
  console.log(
    `Toplam: ${yapilabilir.length} kayıt, ${tl(
      yapilabilir.reduce((t, s) => t + s.paidAmount, 0)
    )} tahsilat sıfırlanacak.`
  );

  if (!uygula) {
    console.log("");
    console.log("Uygulamak için aynı komutu --uygula ekleyerek çalıştırın.");
    console.log("Önce yedek alın:");
    console.log("  cp /var/www/gbt/data/prod.db /var/www/gbt/data/prod.db.$(date +%F-%H%M)");
    await prisma.$disconnect();
    return;
  }

  let ok = 0;
  for (const s of yapilabilir) {
    // Çöp kutusuna taşı (kalıcı silme değil) ve paidAmount'ı defterden
    // yeniden hesapla — lib/collections.ts deleteCollection ile aynı akış.
    await prisma.collection.update({
      where: { id: s.acilisSatiriId! },
      data: { deletedAt: new Date() },
    });
    const kalan = await prisma.collection.aggregate({
      where: { bookingId: s.id, deletedAt: null },
      _sum: { amount: true },
    });
    await prisma.booking.update({
      where: { id: s.id },
      data: { paidAmount: Math.max(0, kalan._sum.amount ?? 0) },
    });
    ok++;
  }

  console.log("");
  console.log(`✅ ${ok} kaydın tahsilatı sıfırlandı.`);
  console.log(
    "Açılış satırları Son Silinenler'de duruyor — yanlışlıkla sıfırladığınız " +
      "bir kayıt olursa 25 gün içinde geri yükleyebilirsiniz."
  );
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
