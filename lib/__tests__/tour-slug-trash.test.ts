// Tur adresi (slug) üretimi ÇÖP KUTUSUNDAKİ turları da hesaba katmalı.
//
// Hatanın mekanizması: lib/db.ts'teki çöp kutusu filtresi findUnique'e DE
// uygulanıyor, yani `prisma.tour.findUnique({ where: { slug } })` silinmiş bir
// turu göremiyor. uniqueSlug o adresi "boş" sanıp oraya yazmaya çalışıyordu;
// veritabanının UNIQUE kuralı ise silinmiş satırı hâlâ sayıyor ve P2002
// veriyordu. Görevli yalnızca fiyatı değiştirmek istediğinde bile
// "Bu kayıt zaten var (benzersizlik çakışması)" hatası alıyordu.
//
// Gerçek örnek: canlıda "safranbolu-turu-3" adresli bir tur vardı — yani
// "safranbolu-turu" ve "-2" bir zamanlar açılıp çöp kutusuna atılmıştı.
import { describe, it, expect, beforeAll } from "vitest";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { getTestPrisma } from "./helpers/db";
// filtreli: uygulamanın gerçekte kullandığı istemci (çöp kutusu filtresi var)
// ham    : filtresiz — silinmiş kayıtları da görür
// getTestPrisma() FİLTRESİZ bir istemci döndürüyor, bu yüzden "filtreli"
// senaryo için lib/db.ts'teki gerçek istemci import ediliyor.
import { prisma as filtreli, rawPrismaClient } from "@/lib/db";

let prisma: PrismaClient;
let raw: ReturnType<typeof rawPrismaClient>;

beforeAll(async () => {
  prisma = await getTestPrisma();
  raw = rawPrismaClient();
});

let n = 0;

async function tur(slug: string, baslik: string) {
  return prisma.tour.create({
    data: {
      slug,
      title: baslik,
      destination: "Test",
      category: "YURT_ICI",
      bookingType: "KONTENJAN",
      departureLocation: "Test",
      departureDate: new Date(Date.now() + 30 * 86400000),
      price: 1000,
      coverImage: "",
      capacity: 10,
    },
  });
}

// lib/admin-actions.ts'teki uniqueSlug ile AYNI mantık. Fonksiyonun kendisi
// dışa açılmadığı için (server action dosyası) davranışı burada aynen
// kurularak sınanıyor; filtreli/filtresiz istemci farkı test edilen şey.
async function uniqueSlugIle(
  db: { tour: { findUnique: (a: { where: { slug: string }; select: { id: true } }) => Promise<{ id: string } | null> } },
  root: string,
  excludeId?: string
): Promise<string> {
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
}

describe("tur adresi üretimi — çöp kutusu", () => {
  it("FİLTRELİ istemci silinmiş turun adresini boş sanır (hatanın kaynağı)", async () => {
    const kok = `zz-filtre-${++n}-${Date.now()}`;
    const eski = await tur(kok, "ZZ Filtre");
    await raw.tour.update({
      where: { id: eski.id },
      data: { deletedAt: new Date() },
    });

    // Çöp kutusu filtresi yüzünden adres boş görünüyor.
    const slug = await uniqueSlugIle(filtreli, kok);
    expect(slug).toBe(kok);

    // Ama veritabanı o adresi hâlâ dolu sayıyor: yazmaya çalışmak P2002 verir.
    const canli = await tur(`${kok}-2`, "ZZ Filtre");
    await expect(
      prisma.tour.update({ where: { id: canli.id }, data: { slug } })
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("FİLTRESİZ istemci silinmiş turun adresini atlar (düzeltme)", async () => {
    const kok = `zz-ham-${++n}-${Date.now()}`;
    const eski = await tur(kok, "ZZ Ham");
    await raw.tour.update({
      where: { id: eski.id },
      data: { deletedAt: new Date() },
    });
    const canli = await tur(`${kok}-2`, "ZZ Ham");

    // Silinmiş tur görüldüğü için bir sonraki boş adrese geçer.
    const slug = await uniqueSlugIle(raw, kok, canli.id);
    expect(slug).toBe(`${kok}-2`);

    // Ve bu adresle güncelleme sorunsuz geçer — fiyat değişikliği artık çalışır.
    await prisma.tour.update({
      where: { id: canli.id },
      data: { slug, price: 1500 },
    });
    const sonra = await prisma.tour.findUnique({ where: { id: canli.id } });
    expect(sonra?.price).toBe(1500);
    expect(sonra?.slug).toBe(`${kok}-2`);
  });

  it("turun KENDİ adresi çakışma sayılmaz (adı değişmeyen tur yerinde kalır)", async () => {
    const kok = `zz-kendi-${++n}-${Date.now()}`;
    const t = await tur(kok, "ZZ Kendi");

    const slug = await uniqueSlugIle(raw, kok, t.id);

    expect(slug).toBe(kok);
  });

  it("üst üste silinmiş turlar varken ilk GERÇEKTEN boş adresi bulur", async () => {
    const kok = `zz-zincir-${++n}-${Date.now()}`;
    for (const s of [kok, `${kok}-2`, `${kok}-3`]) {
      const t = await tur(s, "ZZ Zincir");
      await raw.tour.update({
        where: { id: t.id },
        data: { deletedAt: new Date() },
      });
    }

    const slug = await uniqueSlugIle(raw, kok);

    expect(slug).toBe(`${kok}-4`);
  });
});
