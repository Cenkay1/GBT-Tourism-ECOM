"use client";

// Panodaki tek görev kartı.
//
// Kartta: öncelik rengi (sol şerit + rozet), başlık, son tarih uyarısı,
// durum geçiş düğmeleri ve ilerleme notları. Durum/öncelik değişimi sayfa
// yenilenmeden uygulanır (iyimser güncelleme) — panoda bir işi sürüklerken
// her tıklamada beklemek gerekmesin.
import { useActionState, useOptimistic, useState, useTransition } from "react";
import {
  setTaskStatusAction,
  setTaskPriorityAction,
  addTaskNoteAction,
  deleteTaskAction,
  deleteTaskNoteAction,
} from "@/lib/task-actions";
import TaskForm, { type TaskFormValues } from "@/components/admin/TaskForm";
import TaskAttachments, { AttachmentList } from "@/components/admin/TaskAttachments";
import { BulkCheckbox } from "@/components/admin/BulkDeleteForm";
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_ORDER,
  TASK_STATUSES,
  TASK_STATUS_ORDER,
  dueState,
  isClosedStatus,
  type TaskAttachment,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/tasks-shared";
import type { FormState } from "@/lib/form-state";

export interface TaskCardNote {
  id: string;
  body: string;
  author: string;
  createdLabel: string; // biçimlendirilmiş tarih+saat
  attachments: TaskAttachment[];
}

export interface TaskCardData {
  id: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: string;
  dueDate: string; // "YYYY-MM-DD" ya da ""
  dueLabel: string; // okunur tarih
  closedLabel: string; // kapanış tarihi (varsa)
  createdLabel: string;
  attachments: TaskAttachment[];
  notes: TaskCardNote[];
}

export default function TaskCard({ task }: { task: TaskCardData }) {
  const [editing, setEditing] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [error, setError] = useState("");
  const [, startTransition] = useTransition();

  // İyimser durum/öncelik: sunucu yanıtı beklenmeden kart boyanır.
  const [status, setStatus] = useOptimistic<TaskStatus, TaskStatus>(
    task.status,
    (_prev, next) => next
  );
  const [priority, setPriority] = useOptimistic<TaskPriority, TaskPriority>(
    task.priority,
    (_prev, next) => next
  );

  const [noteState, noteAction, notePending] = useActionState<FormState, FormData>(
    addTaskNoteAction,
    {}
  );

  const closed = isClosedStatus(status);
  const due = dueState(task.dueDate || null, closed);
  const prio = TASK_PRIORITIES[priority];

  function changeStatus(next: TaskStatus) {
    setError("");
    startTransition(async () => {
      setStatus(next);
      const res = await setTaskStatusAction(task.id, next);
      if (!res.ok) setError(res.error ?? "Durum değiştirilemedi.");
    });
  }

  function changePriority(next: TaskPriority) {
    setError("");
    startTransition(async () => {
      setPriority(next);
      const res = await setTaskPriorityAction(task.id, next);
      if (!res.ok) setError(res.error ?? "Öncelik değiştirilemedi.");
    });
  }

  if (editing) {
    const values: TaskFormValues = {
      id: task.id,
      title: task.title,
      description: task.description,
      status,
      priority,
      assignee: task.assignee,
      dueDate: task.dueDate,
      attachments: task.attachments,
    };
    return <TaskForm initial={values} onDone={() => setEditing(false)} />;
  }

  return (
    <article
      className={`overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-black/5 ${
        closed ? "opacity-70" : ""
      }`}
    >
      {/* Öncelik şeridi — kartın kimliği: kırmızı/sarı/yeşil */}
      <div className={`h-1.5 w-full ${prio.bar}`} aria-hidden />

      <div className="p-4">
        <div className="flex items-start gap-2">
          <span className="pt-0.5">
            <BulkCheckbox id={task.id} />
          </span>

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${prio.badge}`}>
                {prio.label}
              </span>
              <span
                className={`rounded-full px-2 py-0.5 text-xs font-semibold ${TASK_STATUSES[status].badge}`}
              >
                {TASK_STATUSES[status].label}
              </span>
              {task.assignee && (
                <span className="text-xs text-slate-500">👤 {task.assignee}</span>
              )}
              {due && task.dueLabel && (
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                    due === "GECTI"
                      ? "bg-red-100 text-red-800"
                      : due === "YAKIN"
                        ? "bg-amber-100 text-amber-800"
                        : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {due === "GECTI" ? "⚠ Gecikti: " : "Son tarih: "}
                  {task.dueLabel}
                </span>
              )}
            </div>

            <h3
              className={`mt-2 font-bold text-slate-800 ${
                closed ? "line-through decoration-slate-300" : ""
              }`}
            >
              {task.title}
            </h3>
            {task.description && (
              <p className="mt-1 whitespace-pre-line text-sm text-slate-600">
                {task.description}
              </p>
            )}

            <AttachmentList items={task.attachments} />

            <p className="mt-2 text-[11px] text-slate-400">
              {task.createdLabel} tarihinde açıldı
              {task.closedLabel && ` · ${task.closedLabel} tarihinde kapandı`}
              {task.notes.length > 0 && ` · ${task.notes.length} not`}
            </p>
          </div>
        </div>

        {error && (
          <p className="mt-2 rounded-lg bg-red-50 px-2 py-1.5 text-xs font-medium text-red-700">
            ⚠ {error}
          </p>
        )}

        {/* Durum geçişleri */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3">
          <span className="text-[11px] font-semibold uppercase text-slate-400">Durum</span>
          {TASK_STATUS_ORDER.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => changeStatus(s)}
              disabled={s === status}
              className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                s === status
                  ? "bg-brand text-white"
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {TASK_STATUSES[s].label}
            </button>
          ))}
        </div>

        {/* Öncelik geçişleri */}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-semibold uppercase text-slate-400">
            Öncelik
          </span>
          {TASK_PRIORITY_ORDER.map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => changePriority(p)}
              disabled={p === priority}
              title={TASK_PRIORITIES[p].label}
              className={`flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                p === priority
                  ? TASK_PRIORITIES[p].badge
                  : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              <span
                className={`h-2 w-2 rounded-full ${TASK_PRIORITIES[p].dot}`}
                aria-hidden
              />
              {TASK_PRIORITIES[p].label.replace(" öncelik", "")}
            </button>
          ))}
        </div>

        {/* İşlemler */}
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setNotesOpen((v) => !v)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-brand transition hover:bg-slate-50"
          >
            {notesOpen ? "Notları kapat" : `İlerleme notları (${task.notes.length})`}
          </button>
          <button
            type="button"
            onClick={() => setEditing(true)}
            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-brand transition hover:bg-slate-50"
          >
            Düzenle
          </button>
          {/* Silme çöp kutusuna taşır; onay metni bunu söylüyor. */}
          <form
            action={async () => {
              await deleteTaskAction(task.id);
            }}
            onSubmit={(e) => {
              if (
                !confirm(
                  "Görev Son Silinenler'e taşınacak (25 gün içinde geri alınabilir). Devam edilsin mi?"
                )
              )
                e.preventDefault();
            }}
          >
            <button className="rounded-lg px-3 py-1.5 text-xs font-semibold text-red-600 transition hover:bg-red-50">
              Sil
            </button>
          </form>
        </div>

        {notesOpen && (
          <div className="mt-3 space-y-3 border-t border-slate-100 pt-3">
            {/* Yeni not — metin ve/veya dosya */}
            <form action={noteAction} className="space-y-2">
              <input type="hidden" name="taskId" value={task.id} />
              {noteState.error && (
                <p className="rounded-lg bg-red-50 px-2 py-1.5 text-xs font-medium text-red-700">
                  ⚠ {noteState.error}
                </p>
              )}
              <textarea
                name="body"
                rows={2}
                maxLength={4000}
                placeholder="Ne yapıldı, ne bekleniyor…"
                className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand"
              />
              {/* key: not eklendikten sonra ek listesi sıfırlansın */}
              <TaskAttachments
                key={`note-${task.id}-${task.notes.length}`}
                label="Nota dosya ekle"
              />
              <button
                disabled={notePending}
                className="rounded-lg bg-brand px-3 py-1.5 text-xs font-bold text-white transition enabled:hover:opacity-90 disabled:opacity-50"
              >
                {notePending ? "Ekleniyor…" : "Not Ekle"}
              </button>
            </form>

            {task.notes.length === 0 ? (
              <p className="text-xs text-slate-400">
                Henüz not yok. İlerleme kaydettikçe buraya yazın — notlar üst
                üste yazılmaz, geçmiş olarak birikir.
              </p>
            ) : (
              <ul className="space-y-2">
                {task.notes.map((note) => (
                  <li key={note.id} className="rounded-xl bg-slate-50 px-3 py-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        {note.body && (
                          <p className="whitespace-pre-line text-sm text-slate-700">
                            {note.body}
                          </p>
                        )}
                        <AttachmentList items={note.attachments} />
                        <p className="mt-1 text-[11px] text-slate-400">
                          {note.createdLabel}
                          {note.author && ` · ${note.author}`}
                        </p>
                      </div>
                      <form
                        action={async () => {
                          await deleteTaskNoteAction(note.id);
                        }}
                      >
                        <button className="shrink-0 text-[11px] font-medium text-red-600 hover:underline">
                          Sil
                        </button>
                      </form>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
