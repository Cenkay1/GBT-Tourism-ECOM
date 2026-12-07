import { rawPrismaClient } from "../lib/db";
import { denetle, type Kanit } from "../lib/collection-audit";

const prisma = rawPrismaClient();

function tl(n: number): string {
  return n.toLocaleString("tr-TR") + " ₺";
}

async function main() {
  const sadeceKanitsiz = process.argv.includes("--sadece-kanitsiz");

  // Sınıflandırma lib/collection-audit.ts'te: düzeltme script'i (tahsilat-
  // duzelt.ts) AYNI kuralı kullanmalı, yoksa rapor ile düzeltme ayrışır.
  const { defterBasi, satirlar } = await denetle(prisma);

  const say = (k: Kanit) => satirlar.filter((s) => s.kanit === k);
  const topla = (k: Kanit) =>
    say(k).reduce((t, s) => t + s.paidAmount, 0);

  console.log("=".repeat(78));
  console.log("TAHSİLAT DENETİMİ — parası 'gelmiş' görünen rezervasyonlar");
  console.log("=".repeat(78));
  console.log(`Toplam incelenen : ${satirlar.length} rezervasyon`);
  console.log(
    `Defter başlangıcı: ${defterBasi ? defterBasi.toISOString().slice(0, 10) : "— (hiç gerçek tahsilat satırı yok)"}`
  );
  console.log(
    `  KANITLI        : ${say("KANITLI").length.toString().padStart(4)} kayıt — ${tl(topla("KANITLI"))}  (iyzico ödemesi ya da elle girilmiş tahsilat var)`
  );
  console.log(
    `  ŞÜPHELİ        : ${say("SUPHELI").length.toString().padStart(4)} kayıt — ${tl(topla("SUPHELI"))}  ⚠ defter çalışırken açıldı ama hiç tahsilat girilmemiş`
  );
  console.log(
    `  ELDEN          : ${say("ELDEN").length.toString().padStart(4)} kayıt — ${tl(topla("ELDEN"))}  (defterden ESKİ nakit/havale satış — kararı siz verin)`
  );
  console.log(
    `  KANITSIZ       : ${say("KANITSIZ").length.toString().padStart(4)} kayıt — ${tl(topla("KANITSIZ"))}  ⚠ büyük ihtimalle göçün uydurduğu para`
  );
  console.log("");

  const gosterilecek = sadeceKanitsiz
    ? satirlar.filter((s) => s.kanit === "KANITSIZ" || s.kanit === "SUPHELI")
    : satirlar;

  if (gosterilecek.length === 0) {
    console.log("Listelenecek kayıt yok.");
    await prisma.$disconnect();
    return;
  }

  console.log("-".repeat(78));
  for (const s of gosterilecek) {
        const isaret =
      s.kanit === "KANITSIZ" || s.kanit === "SUPHELI" ? "⚠" : " ";
    console.log(
      `${isaret} [${s.kanit.padEnd(8)}] ${s.id}  ${s.createdAt.toISOString().slice(0, 10)}`
    );
    console.log(
      `             ${s.contactName} · ${s.tourTitle.slice(0, 40)} · durum ${s.status} · yöntem ${s.paymentMethod}`
    );
    console.log(
      `             toplam ${tl(s.totalAmount)} · tahsil görünen ${tl(s.paidAmount)}` +
        (s.odenenOnline > 0 ? ` · iyzico ${tl(s.odenenOnline)}` : "") +
        (s.elleGirilen > 0 ? ` · elle girilen ${tl(s.elleGirilen)}` : "")
    );
    if (s.acilisSatiriId)
      console.log(
        `             açılış satırı: ${tl(s.acilisSatiriTutar)}` +
          (s.acilisSatiriKilitli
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
    "  • Toplu    : npx tsx scripts/tahsilat-duzelt.ts --supheli --uygula"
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
