// Görev eklerinin yükleme ucu — görsel VE belge birlikte.
//
// Neden ayrı uç nokta: /api/admin/upload yalnız görsel, /api/admin/dosya
// yalnız PDF/Word kabul ediyor. Görev notuna hem fotoğraf hem sözleşme
// eklenebilmesi gerekiyor; iki ayrı seçici koymak yerine tek uç ikisini de
// alıyor ve dönen kayıtta türü ("image" | "file") bildiriyor — pano
// görselleri önizleyip belgeleri bağlantı olarak gösterebilsin.
//
// UYARI: buraya yüklenen dosyalar /api/uploads üzerinden HERKESE açıktır
// (tur görselleriyle aynı klasör). Kişisel veri içeren belge — kimlik
// fotokopisi gibi — buraya YÜKLENMEMELİ; onun yeri /api/admin/kimlik.
import { NextResponse } from "next/server";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { getSessionEmail } from "@/lib/auth";
import { uploadDir, uploadUrl } from "@/lib/uploads";

const MAX_BYTES = 20 * 1024 * 1024; // 20 MB

// MIME → uzantı. Görseller "image", diğerleri "file" olarak işaretlenir.
const IMAGES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

const DOCS: Record<string, string> = {
  "application/pdf": "pdf",
  "application/msword": "doc",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "text/plain": "txt",
};

// Bazı tarayıcı/işletim sistemi birleşimleri Word ve Excel için boş ya da
// genel bir tür gönderiyor; bu durumda uzantıya bakılır.
const DOC_EXT = ["pdf", "doc", "docx", "xls", "xlsx", "txt"];
const IMAGE_EXT = ["jpg", "jpeg", "png", "webp", "gif"];

export async function POST(req: Request) {
  const email = await getSessionEmail();
  if (!email) {
    return NextResponse.json({ error: "Yetkisiz." }, { status: 401 });
  }

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Dosya bulunamadı." }, { status: 400 });
  }

  const rawExt = (file.name.split(".").pop() ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");

  let ext = IMAGES[file.type] ?? DOCS[file.type] ?? null;
  let kind: "image" | "file" | null = IMAGES[file.type]
    ? "image"
    : DOCS[file.type]
      ? "file"
      : null;

  if (!ext) {
    if (IMAGE_EXT.includes(rawExt)) {
      ext = rawExt === "jpeg" ? "jpg" : rawExt;
      kind = "image";
    } else if (DOC_EXT.includes(rawExt)) {
      ext = rawExt;
      kind = "file";
    }
  }

  if (!ext || !kind) {
    return NextResponse.json(
      {
        error:
          "Desteklenmeyen dosya türü. Görsel (JPG, PNG, WEBP, GIF) ya da belge (PDF, Word, Excel, TXT) yükleyin.",
      },
      { status: 400 }
    );
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "Dosya boyutu 20 MB'ı aşamaz." }, { status: 400 });
  }

  // Depolanan ad SUNUCUDA üretilir: klasör geçişi ve çakışma riski kalmaz.
  const stored = `gorev-${randomUUID()}.${ext}`;
  const dir = uploadDir();
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, stored), Buffer.from(await file.arrayBuffer()));

  return NextResponse.json({
    url: uploadUrl(stored),
    // Görünen ad kullanıcının dosya adı — panoda bu yazıyor.
    name: file.name.slice(0, 200),
    size: file.size,
    type: kind,
  });
}
