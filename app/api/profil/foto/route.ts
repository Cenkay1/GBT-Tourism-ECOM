// Müşteri profil fotoğrafı yükleme / kaldırma.
//
// Neden route handler, server action değil: server action gövdesi varsayılan
// olarak 1 MB ile sınırlı; telefonla çekilmiş bir fotoğraf bunu kolayca aşıyor.
// Yükleme bu yüzden admin görsel yüklemesiyle (app/api/admin/upload) aynı
// deseni izliyor — fark yalnızca yetkide: burada MÜŞTERİ oturumu aranıyor.
//
// Google ile giren üyenin fotoğrafı Google'dan gelir (User.image bir dış URL).
// Buraya bir dosya yüklendiğinde User.image kendi sunucumuzdaki adrese döner;
// "Fotoğrafı kaldır" ise alanı boşaltır ve baş harf gösterilir.
import { NextResponse } from "next/server";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/session";
import { prisma } from "@/lib/db";
import { uploadDir, uploadUrl } from "@/lib/uploads";

const MAX_BYTES = 8 * 1024 * 1024; // 8 MB
const ALLOWED: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Önce giriş yapın." }, { status: 401 });
  }

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Dosya bulunamadı." }, { status: 400 });
  }
  const ext = ALLOWED[file.type];
  if (!ext) {
    return NextResponse.json(
      { error: "Sadece JPG, PNG veya WEBP yükleyebilirsiniz." },
      { status: 400 }
    );
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "Dosya boyutu 8 MB'ı aşamaz." }, { status: 400 });
  }

  // Dosya adı SUNUCUDA üretilir (istemciden gelen ad kullanılmaz): klasör
  // geçişi ve beklenmeyen uzantı riski kalmaz.
  const name = `profil-${randomUUID()}.${ext}`;
  const dir = uploadDir();
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, name), Buffer.from(await file.arrayBuffer()));

  const url = uploadUrl(name);
  await prisma.user.update({ where: { id: user.id }, data: { image: url } });

  // Fotoğraf başlıktaki hesap menüsünde de görünüyor: tüm müşteri yüzü tazelenir.
  revalidatePath("/hesabim", "layout");
  revalidatePath("/", "layout");

  return NextResponse.json({ url });
}

// Fotoğrafı kaldır — eski dosya diskte BIRAKILIR (başka bir kayıt ona
// işaret edebilir; profil fotoğrafı silmek bir veri temizliği işi değil).
export async function DELETE() {
  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: "Önce giriş yapın." }, { status: 401 });
  }
  await prisma.user.update({ where: { id: user.id }, data: { image: null } });
  revalidatePath("/hesabim", "layout");
  revalidatePath("/", "layout");
  return NextResponse.json({ ok: true });
}
