// Görev panosu — saf tipler, etiketler ve renkler.
//
// Neden ayrı dosya: lib/tasks.ts Prisma'ya bağlı (sunucu), pano ve form
// istemci bileşeni. Durum/öncelik etiketleri ve renkleri TEK kaynaktan
// gelmeli (lib/coupons-codes.ts ve lib/fleet-calendar-shared.ts ile aynı
// gerekçe): aksi halde sunucunun yazdığı değer ile ekrandaki renk ayrışır.

export type TaskStatus = "YAPILACAK" | "YAPILIYOR" | "TAMAMLANDI" | "IPTAL";
export type TaskPriority = "YUKSEK" | "ORTA" | "DUSUK";

export const TASK_STATUSES: Record<
  TaskStatus,
  { label: string; badge: string; column: string; closed: boolean }
> = {
  YAPILACAK: {
    label: "Yapılacak",
    badge: "bg-slate-100 text-slate-700",
    column: "border-slate-300",
    closed: false,
  },
  YAPILIYOR: {
    label: "Yapılıyor",
    badge: "bg-sky-100 text-sky-800",
    column: "border-sky-400",
    closed: false,
  },
  TAMAMLANDI: {
    label: "Tamamlandı",
    badge: "bg-emerald-100 text-emerald-800",
    column: "border-emerald-400",
    // Kapanmış görevler panoda soluk gösterilir ve sayımlarda "açık iş"
    // sayılmaz.
    closed: true,
  },
  IPTAL: {
    label: "İptal edildi",
    badge: "bg-red-100 text-red-700",
    column: "border-red-300",
    closed: true,
  },
};

// Öncelik renkleri istenen biçimde: en öncelikli KIRMIZI, orta SARI, az
// öncelikli YEŞİL.
export const TASK_PRIORITIES: Record<
  TaskPriority,
  { label: string; badge: string; bar: string; dot: string; weight: number }
> = {
  YUKSEK: {
    label: "Yüksek öncelik",
    badge: "bg-red-100 text-red-800",
    bar: "bg-red-500",
    dot: "bg-red-500",
    // Sıralamada küçük olan önce — yüksek öncelik en üstte.
    weight: 0,
  },
  ORTA: {
    label: "Orta öncelik",
    badge: "bg-amber-100 text-amber-800",
    bar: "bg-amber-400",
    dot: "bg-amber-400",
    weight: 1,
  },
  DUSUK: {
    label: "Az öncelik",
    badge: "bg-emerald-100 text-emerald-800",
    bar: "bg-emerald-500",
    dot: "bg-emerald-500",
    weight: 2,
  },
};

export const TASK_STATUS_ORDER = Object.keys(TASK_STATUSES) as TaskStatus[];
export const TASK_PRIORITY_ORDER = Object.keys(TASK_PRIORITIES) as TaskPriority[];

export function isTaskStatus(value: string): value is TaskStatus {
  return value in TASK_STATUSES;
}

export function isTaskPriority(value: string): value is TaskPriority {
  return value in TASK_PRIORITIES;
}

export function taskStatusLabel(value: string): string {
  return TASK_STATUSES[value as TaskStatus]?.label ?? value;
}

export function taskPriorityLabel(value: string): string {
  return TASK_PRIORITIES[value as TaskPriority]?.label ?? value;
}

// Durumun "kapanmış" olup olmadığı — closedAt yazımı ve açık iş sayımı buna
// bakar, iki yerde ayrı liste tutulmasın.
export function isClosedStatus(value: string): boolean {
  return TASK_STATUSES[value as TaskStatus]?.closed ?? false;
}

// Göreve eklenen dosya.
export interface TaskAttachment {
  name: string; // görünen ad (yüklenen dosyanın adı)
  url: string; // /api/uploads/<dosya>
  size?: number; // bayt
  type?: string; // "image" | "file" — önizleme için
}

// Ek listesini JSON'dan çöz. Bozuk veri listeyi patlatmasın: okunamayan
// değerler atılır (tur görsellerindeki parseJsonArray ile aynı yaklaşım).
export function parseAttachments(raw: unknown): TaskAttachment[] {
  if (typeof raw !== "string" || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (a): a is TaskAttachment =>
          Boolean(a) &&
          typeof a === "object" &&
          typeof (a as TaskAttachment).url === "string" &&
          typeof (a as TaskAttachment).name === "string"
      )
      .slice(0, ATTACHMENT_MAX);
  } catch {
    return [];
  }
}

export const ATTACHMENT_MAX = 20; // tek kayıtta en çok ek

// Görünen dosya boyutu: "1,4 MB".
export function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(".", ",")} MB`;
}

// Son tarih durumu — panoda kırmızı/sarı uyarı için.
export function dueState(
  dueDate: Date | string | null | undefined,
  closed: boolean,
  now = new Date()
): "GECTI" | "YAKIN" | "VAR" | null {
  if (!dueDate) return null;
  // Kapanmış görevde son tarih uyarısı gösterilmez: iş bitti.
  if (closed) return "VAR";
  const d = new Date(dueDate).getTime();
  if (!Number.isFinite(d)) return null;
  const diff = d - now.getTime();
  if (diff < 0) return "GECTI";
  if (diff <= 2 * 86400000) return "YAKIN";
  return "VAR";
}
