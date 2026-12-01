// Görev panosu — veri katmanı.
//
// Pano durumlara göre kolonlanır (Yapılacak · Yapılıyor · Tamamlandı · İptal);
// her görevin önceliği renkle görünür ve ilerleme notları zaman sırasıyla
// birikir. Etiketler/renkler lib/tasks-shared.ts'te (istemci de okuyor).
import { prisma } from "@/lib/db";
import {
  isTaskStatus,
  isTaskPriority,
  isClosedStatus,
  parseAttachments,
  ATTACHMENT_MAX,
  TASK_PRIORITIES,
  type TaskAttachment,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/tasks-shared";

export type TaskResult =
  | { ok: true; taskId: string; message?: string }
  | { ok: false; error: string };

const TITLE_MAX = 200;
const TEXT_MAX = 4000;

export interface TaskNoteView {
  id: string;
  body: string;
  author: string;
  createdAt: Date;
  attachments: TaskAttachment[];
}

export interface TaskView {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: string;
  dueDate: Date | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  attachments: TaskAttachment[];
  notes: TaskNoteView[];
}

export interface TaskFilters {
  status: TaskStatus | null;
  priority: TaskPriority | null;
  q: string;
}

export function resolveTaskFilters(params: {
  durum?: string;
  oncelik?: string;
  q?: string;
}): TaskFilters {
  const durum = (params.durum ?? "").trim().toUpperCase();
  const oncelik = (params.oncelik ?? "").trim().toUpperCase();
  return {
    status: isTaskStatus(durum) ? durum : null,
    priority: isTaskPriority(oncelik) ? oncelik : null,
    q: (params.q ?? "").trim(),
  };
}

// Görev listesi.
//
// Sıralama: ÖNCELİK önce (kırmızı en üstte), sonra kolon içi el sırası,
// sonra son tarih. "Önce neye bakmalıyım" sorusunun cevabı listenin başında
// durmalı.
export async function listTasks(filters?: TaskFilters): Promise<TaskView[]> {
  const where: Record<string, unknown> = {};
  if (filters?.status) where.status = filters.status;
  if (filters?.priority) where.priority = filters.priority;
  if (filters?.q) {
    // SQLite'ta contains büyük/küçük harfe duyarlı: üç biçim denenir.
    const v = [
      filters.q,
      filters.q.toLocaleLowerCase("tr"),
      filters.q.toLocaleUpperCase("tr"),
    ];
    where.OR = v.flatMap((x) => [
      { title: { contains: x } },
      { description: { contains: x } },
      { assignee: { contains: x } },
      { notes: { some: { body: { contains: x } } } },
    ]);
  }

  const rows = await prisma.task.findMany({
    where,
    orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
    include: { notes: { orderBy: { createdAt: "desc" } } },
  });

  const out = rows.map(toView);
  // Öncelik sıralaması bellekte: öncelik bir METİN kolonu, veritabanı onu
  // "YUKSEK < ORTA" diye sıralayamaz (alfabetik sıra yanlış sonuç verir).
  out.sort(
    (a, b) =>
      TASK_PRIORITIES[a.priority].weight - TASK_PRIORITIES[b.priority].weight ||
      dueValue(a) - dueValue(b)
  );
  return out;
}

// Son tarihi olmayan görev sona: tarihi olan iş daha acil.
function dueValue(t: TaskView): number {
  return t.dueDate ? t.dueDate.getTime() : Number.MAX_SAFE_INTEGER;
}

function toView(row: {
  id: string;
  title: string;
  description: string;
  status: string;
  priority: string;
  assignee: string;
  dueDate: Date | null;
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  attachments: string;
  notes: {
    id: string;
    body: string;
    author: string;
    createdAt: Date;
    attachments: string;
  }[];
}): TaskView {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    // Bilinmeyen değer (elle düzenleme, eski kayıt) listeyi bozmasın.
    status: isTaskStatus(row.status) ? row.status : "YAPILACAK",
    priority: isTaskPriority(row.priority) ? row.priority : "ORTA",
    assignee: row.assignee,
    dueDate: row.dueDate,
    closedAt: row.closedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    attachments: parseAttachments(row.attachments),
    notes: row.notes.map((n) => ({
      id: n.id,
      body: n.body,
      author: n.author,
      createdAt: n.createdAt,
      attachments: parseAttachments(n.attachments),
    })),
  };
}

export interface TaskInput {
  title: string;
  description?: string;
  status?: string;
  priority?: string;
  assignee?: string;
  dueDate?: string | null; // "YYYY-MM-DD"
  attachments?: TaskAttachment[];
}

function cleanAttachments(list: TaskAttachment[] | undefined): string {
  if (!list || list.length === 0) return "[]";
  const safe = list
    .filter((a) => a && typeof a.url === "string" && typeof a.name === "string")
    .slice(0, ATTACHMENT_MAX)
    .map((a) => ({
      name: a.name.slice(0, 200),
      url: a.url,
      size: typeof a.size === "number" ? a.size : undefined,
      type: a.type === "image" ? "image" : "file",
    }));
  return JSON.stringify(safe);
}

// Son tarih çözümleme. Geçersiz biçim SESSİZCE yok sayılmaz: görevli yanlış
// yazdığını görmeli (lib/booking-edit.ts ile aynı kural).
function parseDue(raw: string | null | undefined): Date | null | "ERR" {
  const v = (raw ?? "").trim();
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return "ERR";
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? "ERR" : d;
}

export async function createTask(input: TaskInput): Promise<TaskResult> {
  const title = input.title.trim().slice(0, TITLE_MAX);
  if (!title) return { ok: false, error: "Görev başlığı zorunlu." };

  const status = isTaskStatus((input.status ?? "").toUpperCase())
    ? ((input.status ?? "").toUpperCase() as TaskStatus)
    : "YAPILACAK";
  const priority = isTaskPriority((input.priority ?? "").toUpperCase())
    ? ((input.priority ?? "").toUpperCase() as TaskPriority)
    : "ORTA";

  const due = parseDue(input.dueDate);
  if (due === "ERR") return { ok: false, error: "Son tarihi GG.AA.YYYY olarak seçin." };

  // Yeni görev kendi durumunun EN ÜSTÜNE gelsin: en son girilen iş gözden
  // kaçmasın. (sortOrder küçük olan önce.)
  const min = await prisma.task.aggregate({
    where: { status },
    _min: { sortOrder: true },
  });
  const sortOrder = (min._min.sortOrder ?? 0) - 1;

  const task = await prisma.task.create({
    data: {
      title,
      description: (input.description ?? "").trim().slice(0, TEXT_MAX),
      status,
      priority,
      assignee: (input.assignee ?? "").trim().slice(0, 120),
      dueDate: due,
      sortOrder,
      attachments: cleanAttachments(input.attachments),
      closedAt: isClosedStatus(status) ? new Date() : null,
    },
  });
  return { ok: true, taskId: task.id };
}

export async function updateTask(
  id: string,
  input: TaskInput
): Promise<TaskResult> {
  const existing = await prisma.task.findUnique({ where: { id } });
  if (!existing) return { ok: false, error: "Görev bulunamadı." };

  const title = input.title.trim().slice(0, TITLE_MAX);
  if (!title) return { ok: false, error: "Görev başlığı zorunlu." };

  const status = isTaskStatus((input.status ?? "").toUpperCase())
    ? ((input.status ?? "").toUpperCase() as TaskStatus)
    : existing.status as TaskStatus;
  const priority = isTaskPriority((input.priority ?? "").toUpperCase())
    ? ((input.priority ?? "").toUpperCase() as TaskPriority)
    : (existing.priority as TaskPriority);

  const due = parseDue(input.dueDate);
  if (due === "ERR") return { ok: false, error: "Son tarihi GG.AA.YYYY olarak seçin." };

  await prisma.task.update({
    where: { id },
    data: {
      title,
      description: (input.description ?? "").trim().slice(0, TEXT_MAX),
      status,
      priority,
      assignee: (input.assignee ?? "").trim().slice(0, 120),
      dueDate: due,
      attachments: cleanAttachments(input.attachments),
      closedAt: closedAtFor(existing.status, status, existing.closedAt),
    },
  });
  return { ok: true, taskId: id };
}

// Yalnız durum değiştir (panodaki hızlı geçiş).
export async function setTaskStatus(
  id: string,
  status: string
): Promise<TaskResult> {
  if (!isTaskStatus(status)) return { ok: false, error: "Durum geçersiz." };
  const existing = await prisma.task.findUnique({
    where: { id },
    select: { status: true, closedAt: true },
  });
  if (!existing) return { ok: false, error: "Görev bulunamadı." };

  await prisma.task.update({
    where: { id },
    data: {
      status,
      closedAt: closedAtFor(existing.status, status, existing.closedAt),
    },
  });
  return { ok: true, taskId: id };
}

export async function setTaskPriority(
  id: string,
  priority: string
): Promise<TaskResult> {
  if (!isTaskPriority(priority)) return { ok: false, error: "Öncelik geçersiz." };
  const existing = await prisma.task.findUnique({
    where: { id },
    select: { id: true },
  });
  if (!existing) return { ok: false, error: "Görev bulunamadı." };
  await prisma.task.update({ where: { id }, data: { priority } });
  return { ok: true, taskId: id };
}

// closedAt kuralı: kapanışa GEÇİŞTE damgalanır, açılışa dönüşte temizlenir,
// kapanmış durumlar arasında geçişte (TAMAMLANDI → IPTAL) KORUNUR — iş o an
// kapandı, ikinci bir damga ilk kapanış tarihini yok ederdi.
function closedAtFor(
  oldStatus: string,
  newStatus: string,
  current: Date | null
): Date | null {
  const wasClosed = isClosedStatus(oldStatus);
  const willClose = isClosedStatus(newStatus);
  if (!willClose) return null;
  if (wasClosed && current) return current;
  return new Date();
}

// Göreve ilerleme notu ekle (ekleriyle birlikte).
export async function addTaskNote(input: {
  taskId: string;
  body: string;
  author?: string;
  attachments?: TaskAttachment[];
}): Promise<TaskResult> {
  const task = await prisma.task.findUnique({
    where: { id: input.taskId },
    select: { id: true },
  });
  if (!task) return { ok: false, error: "Görev bulunamadı." };

  const body = input.body.trim().slice(0, TEXT_MAX);
  const attachments = cleanAttachments(input.attachments);
  // Boş not + eksiz kayıt anlamsız: en az biri olmalı.
  if (!body && attachments === "[]")
    return { ok: false, error: "Not metni veya dosya ekleyin." };

  await prisma.taskNote.create({
    data: {
      taskId: input.taskId,
      body,
      attachments,
      author: (input.author ?? "").slice(0, 200),
    },
  });
  // Not eklemek görevi "dokunulmuş" sayar: pano son hareketi gösterebilsin.
  await prisma.task.update({
    where: { id: input.taskId },
    data: { updatedAt: new Date() },
  });
  return { ok: true, taskId: input.taskId };
}

export async function deleteTaskNote(id: string): Promise<TaskResult> {
  const note = await prisma.taskNote.findUnique({
    where: { id },
    select: { taskId: true },
  });
  if (!note) return { ok: false, error: "Not bulunamadı." };
  await prisma.taskNote.delete({ where: { id } });
  return { ok: true, taskId: note.taskId };
}

// Pano özeti — başlıktaki sayaçlar.
export interface TaskSummary {
  byStatus: Record<TaskStatus, number>;
  open: number;
  overdue: number;
  highOpen: number;
}

export async function taskSummary(now = new Date()): Promise<TaskSummary> {
  const rows = await prisma.task.findMany({
    select: { status: true, priority: true, dueDate: true },
  });

  const byStatus = {
    YAPILACAK: 0,
    YAPILIYOR: 0,
    TAMAMLANDI: 0,
    IPTAL: 0,
  } as Record<TaskStatus, number>;
  let open = 0;
  let overdue = 0;
  let highOpen = 0;

  for (const r of rows) {
    const status = isTaskStatus(r.status) ? r.status : "YAPILACAK";
    byStatus[status]++;
    if (isClosedStatus(status)) continue;
    open++;
    if (r.priority === "YUKSEK") highOpen++;
    if (r.dueDate && r.dueDate.getTime() < now.getTime()) overdue++;
  }

  return { byStatus, open, overdue, highOpen };
}
