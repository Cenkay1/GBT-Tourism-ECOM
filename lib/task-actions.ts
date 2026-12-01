"use server";

// Görev panosu server action'ları.
//
// İş mantığı lib/tasks.ts'te; burada yalnız yetki kontrolü, form okuma,
// önbellek tazeleme ve FormState dönüşümü var (lib/seat-board-actions.ts
// deseni).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getSessionEmail } from "@/lib/auth";
import {
  createTask,
  updateTask,
  setTaskStatus,
  setTaskPriority,
  addTaskNote,
  deleteTaskNote,
} from "@/lib/tasks";
import { softDeleteRecord, softDeleteMany, TRASH_RETENTION_DAYS } from "@/lib/trash";
import { parseAttachments } from "@/lib/tasks-shared";
import type { FormState } from "@/lib/form-state";

async function requireAdmin(): Promise<string> {
  const email = await getSessionEmail();
  if (!email) redirect("/admin/login");
  return email;
}

function s(fd: FormData, k: string): string {
  return (fd.get(k) as string | null)?.trim() ?? "";
}

function refresh() {
  revalidatePath("/admin/gorevler");
  // Panelin ana sayfasındaki açık iş sayacı da tazelenmeli.
  revalidatePath("/admin");
}

// Ekler istemciden JSON dizi olarak geliyor (yükleme /api/admin/gorev-dosya
// üzerinden ÖNCE yapılıyor, form yalnız sonucu taşıyor). parseAttachments
// bozuk/eksik kayıtları ayıklar.
function attachmentsFrom(fd: FormData, key = "attachments") {
  return parseAttachments(s(fd, key));
}

export async function createTaskAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const res = await createTask({
    title: s(fd, "title"),
    description: s(fd, "description"),
    status: s(fd, "status"),
    priority: s(fd, "priority"),
    assignee: s(fd, "assignee"),
    dueDate: s(fd, "dueDate") || null,
    attachments: attachmentsFrom(fd),
  });
  if (!res.ok) return { ok: false, error: res.error };
  refresh();
  return { ok: true, message: "Görev eklendi." };
}

export async function updateTaskAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const id = s(fd, "taskId");
  if (!id) return { ok: false, error: "Görev belirtilmedi." };

  const res = await updateTask(id, {
    title: s(fd, "title"),
    description: s(fd, "description"),
    status: s(fd, "status"),
    priority: s(fd, "priority"),
    assignee: s(fd, "assignee"),
    dueDate: s(fd, "dueDate") || null,
    attachments: attachmentsFrom(fd),
  });
  if (!res.ok) return { ok: false, error: res.error };
  refresh();
  return { ok: true, message: "Görev güncellendi." };
}

// Panodaki hızlı durum/öncelik geçişleri — form değil, doğrudan çağrı.
export async function setTaskStatusAction(
  id: string,
  status: string
): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin();
  const res = await setTaskStatus(id, status);
  refresh();
  return res.ok ? { ok: true } : { ok: false, error: res.error };
}

export async function setTaskPriorityAction(
  id: string,
  priority: string
): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin();
  const res = await setTaskPriority(id, priority);
  refresh();
  return res.ok ? { ok: true } : { ok: false, error: res.error };
}

export async function addTaskNoteAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  const email = await requireAdmin();
  const taskId = s(fd, "taskId");
  if (!taskId) return { ok: false, error: "Görev belirtilmedi." };

  const res = await addTaskNote({
    taskId,
    body: s(fd, "body"),
    author: email,
    attachments: attachmentsFrom(fd),
  });
  if (!res.ok) return { ok: false, error: res.error };
  refresh();
  return { ok: true, message: "Not eklendi." };
}

export async function deleteTaskNoteAction(id: string): Promise<void> {
  await requireAdmin();
  const res = await deleteTaskNote(id);
  if (!res.ok) throw new Error(res.error);
  refresh();
}

// Görev silme — çöp kutusuna taşır (panelin her yerindeki kuralla aynı).
export async function deleteTaskAction(id: string): Promise<void> {
  await requireAdmin();
  const res = await softDeleteRecord("Task", id);
  if (!res.ok) throw new Error(res.error);
  refresh();
  revalidatePath("/admin/son-silinenler");
}

export async function bulkDeleteTasksAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const ids = fd.getAll("ids").map((v) => String(v)).filter(Boolean);
  if (ids.length === 0) return { ok: false, error: "Hiç görev seçilmedi." };

  const res = await softDeleteMany("Task", ids);
  refresh();
  revalidatePath("/admin/son-silinenler");

  if (res.done === 0)
    return { ok: false, error: res.firstError ?? "Seçilen görevler silinemedi." };
  let message = `${res.done} görev çöp kutusuna taşındı (${TRASH_RETENTION_DAYS} gün içinde geri alınabilir).`;
  if (res.failed > 0) message += ` ${res.failed} kayıt atlandı.`;
  return { ok: true, message };
}
