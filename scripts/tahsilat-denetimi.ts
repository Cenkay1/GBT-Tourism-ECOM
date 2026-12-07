// Tahsilat denetimi — "ödendi görünüyor ama parası gerçekten geldi mi?"
//
// Neden gerekti: deploy-migrate'in (artık kaldırılmış) 8. adımı her dağıtımda
//   UPDATE Booking SET paidAmount = totalAmount WHERE status='ODENDI' AND paidAmount=0
// çalıştırıyordu. "ODENDI" durumu paranın tahsil edildiğini GÖSTERMEZ, bu
// yüzden hiç tahsil edilmemiş rezervasyonlar kendiliğinden "tamamı ödendi"
// görünür hâle geldi. Ardından tahsilat defteri açılış göçü bu yanlış tutarı
// deftere de yazdı.
//
// Bu script HİÇBİR ŞEY DEĞİŞTİRMEZ — yalnız raporlar. Her rezervasyonun
// parasının arkasında ne kadar KANIT olduğunu gösterir:
//
//   KANITLI   : başarılı iyzico ödemesi var (para gerçekten geçti)
//   ELDEN     : nakit/havale/kart satışı — görevli tahsil etmiş olabilir,
//               sistemde dış kanıt yok, KARAR SİZİN
//   KANITSIZ  : ONLINE satış ama başarılı ödeme kaydı YOK — bu tutar büyük
//               ihtimalle göçün uydurduğu paradır
//
// Kullanım:
//   DATABASE_URL="file:/var/www/gbt/data/prod.db" npx tsx scripts/tahsilat-denetimi.ts
//
// Yalnız şüphelileri görmek için:
//   ... npx tsx scripts/tahsilat-denetimi.ts --sadece-kanitsiz
import { rawPrismaClient } from "../lib/db";
import { LEGACY_COLLECTION_NOTE } from "../lib/legacy-backfill";

const prisma = rawPrismaClient();

type Kanit = "KANITLI" | "ELDEN" | "KANITSIZ";

function tl(n: number): string {
  return n.toLocaleString("tr-TR") + " ₺";
}

async function main() {
  const sadeceKanitsiz = process.argv.includes("--sadece-kanitsiz");

  const bookings = await prisma.booking.findMany({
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

  const satirlar = bookings.map((b) => {
    const basarili = b.payments.filter((p) => p.status === "BASARILI");
    const odenenOnline = basarili.reduce(
      (t, p) => t + (p.paidAmount ?? p.amount),
      0
    );
    // Açılış satırı dışındaki defter kayıtları: görevlinin ELLE girdiği,
    // yani bilinçli olarak kaydedilmiş tahsilatlar.
    const elleGirilen = b.collections
      .filter((c) => c.note !== LEGACY_COLLECTION_NOTE)
      .reduce((t, c) => t + c.amount, 0);
    const acilisSatiri = b.collections.find(
      (c) => c.note === LEGACY_COLLECTION_NOTE
    );

    const elden =
      b.paymentMethod === "NAKIT" ||
      b.paymentMethod === "HAVALE" ||
      b.paymentMethod === "KREDI_KARTI";

    let kanit: Kanit;
    if (basarili.length > 0 || elleGirilen > 0) kanit = "KANITLI";
    else if (elden) kanit = "ELDEN";
    else kanit = "KANITSIZ";

    return { b, kanit, odenenOnline, elleGirilen, acilisSatiri };
  });

  const say = (k: Kanit) => satirlar.filter((s) => s.kanit === k);
  const topla = (k: Kanit) =>
    say(k).reduce((t, s) => t + s.b.paidAmount, 0);

  console.log("=".repeat(78));
  console.log("TAHSİLAT DENETİMİ — parası 'gelmiş' görünen rezervasyonlar");
  console.log("=".repeat(78));
  console.log(`Toplam incelenen : ${satirlar.length} rezervasyon`);
  console.log(
    `  KANITLI        : ${say("KANITLI").length.toString().padStart(4)} kayıt — ${tl(topla("KANITLI"))}  (iyzico ödemesi ya da elle girilmiş tahsilat var)`
  );
  console.log(
    `  ELDEN          : ${say("ELDEN").length.toString().padStart(4)} kayıt — ${tl(topla("ELDEN"))}  (nakit/havale satış — kararı siz verin)`
  );
  console.log(
    `  KANITSIZ       : ${say("KANITSIZ").length.toString().padStart(4)} kayıt — ${tl(topla("KANITSIZ"))}  ⚠ büyük ihtimalle göçün uydurduğu para`
  );
  console.log("");

  const gosterilecek = sadeceKanitsiz
    ? satirlar.filter((s) => s.kanit === "KANITSIZ")
    : satirlar;

  if (gosterilecek.length === 0) {
    console.log("Listelenecek kayıt yok.");
    await prisma.$disconnect();
    return;
  }

  console.log("-".repeat(78));
  for (const s of gosterilecek) {
    const { b } = s;
    const isaret = s.kanit === "KANITSIZ" ? "⚠" : " ";
    console.log(
      `${isaret} [${s.kanit.padEnd(8)}] ${b.id}  ${b.createdAt.toISOString().slice(0, 10)}`
    );
    console.log(
      `             ${b.contactName} · ${b.tour.title.slice(0, 40)} · durum ${b.status} · yöntem ${b.paymentMethod}`
    );
    console.log(
      `             toplam ${tl(b.totalAmount)} · tahsil görünen ${tl(b.paidAmount)}` +
        (s.odenenOnline > 0 ? ` · iyzico ${tl(s.odenenOnline)}` : "") +
        (s.elleGirilen > 0 ? ` · elle girilen ${tl(s.elleGirilen)}` : "")
    );
    if (s.acilisSatiri)
      console.log(
        `             açılış satırı: ${tl(s.acilisSatiri.amount)}` +
          (s.acilisSatiri.paymentId
            ? " (iyzico ödemesine bağlı — silinemez)"
            : " (silinebilir)")
      );
    console.log("");
  }

  console.log("-".repeat(78));
  console.log("Düzeltme yolları:");
  console.log(
    "  • Tek tek  : /admin/rezervasyonlar → kayıt → Tahsilat → açılış satırını sil"
  );
  console.log(
    "  • Toplu    : npx tsx scripts/tahsilat-duzelt.ts --kanitsiz --uygula"
  );
  console.log(
    "               (önce --uygula OLMADAN çalıştırın: ne yapacağını yazar, dokunmaz)"
  );
  await prisma.$disconnect();
}

main().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(1);
});
