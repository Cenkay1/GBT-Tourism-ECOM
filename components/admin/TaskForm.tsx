"use client";

// Görev ekleme / düzenleme formu.
//
// Öncelik ve durum düğme olarak seçilir (açılır liste değil): renk kodu
// seçimle birlikte görünsün — kırmızı/sarı/yeşil ayrımı panonun temel
// okuma biçimi.
import { useActionState, useState } from "react";
import { createTaskAction, updateTaskAction } from "@/lib/task-actions";
import TaskAttachments from "@/components/admin/TaskAttachments";
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_ORDER,
  TASK_STATUSES,
  TASK_STATUS_ORDER,
  type TaskAttachment,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/tasks-shared";
import type { FormState } from "@/lib/form-state";

export interface TaskFormValues {
  id?: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: string;
  dueDate: string; // "YYYY-MM-DD" ya da ""
  attachments: TaskAttachment[];
}

const EMPTY: TaskFormValues = {
  title: "",
  description: "",
  status: "YAPILACAK",
  priority: "ORTA",
  assignee: "",
  dueDate: "",
  attachments: [],
};

export default function TaskForm({
  initial,
  onDone,
}: {
  // Verilirse düzenleme kipi.
  initial?: TaskFormValues;
  onDone?: () => void;
}) {
  const editing = Boolean(initial?.id);
  const [state, action, pending] = useActionState<FormState, FormData>(
    editing ? updateTaskAction : createTaskAction,
    {}
  );
  const [values, setValues] = useState<TaskFormValues>(initial ?? EMPTY);

  const field =
    "mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand";
  const label = "block text-xs font-medium text-slate-500";

  // Başarıdan sonra ekleme formu temizlenir; düzenleme formu kapanır.
  const done = state.ok === true;

  return (
    <form
      action={action}
      onSubmit={() => {
        if (!editing) setValues(EMPTY);
      }}
      className="space-y-3 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5"
    >
      {editing && <input type="hidden" name="taskId" value={initial!.id} />}
      <input type="hidden" name="status" value={values.status} />
      <input type="hidden" name="priority" value={values.priority} />

      <div className="flex items-center justify-between gap-2">
        <h2 className="font-bold text-brand">
          {editing ? "Görevi Düzenle" : "Yeni Görev"}
        </h2>
        {onDone && (
          <button
            type="button"
            onClick={onDone}
            className="text-xs text-slate-400 hover:text-slate-600"
          >
            Kapat
          </button>
        )}
      </div>

      {state.error && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-700">
          ⚠ {state.error}
        </p>
      )}
      {done && state.message && (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-sm font-semibold text-emerald-800">
          ✓ {state.message}
        </p>
      )}

      <label className={label}>
        Görev *
        <input
          name="title"
          required
          maxLength={200}
          value={values.title}
          onChange={(e) => setValues((v) => ({ ...v, title: e.target.value }))}
          placeholder="Örn. Kapadokya oteliyle sözleşme imzala"
          className={field}
        />
      </label>

      <label className={label}>
        Açıklama
        <textarea
          name="description"
          rows={3}
          maxLength={4000}
          value={values.description}
          onChange={(e) => setValues((v) => ({ ...v, description: e.target.value }))}
          placeholder="Ayrıntılar, kiminle görüşülecek, hangi tutar…"
          className={field}
        />
      </label>

      {/* Öncelik — renk seçimle birlikte görünür */}
      <div>
        <span className={label}>Öncelik</span>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {TASK_PRIORITY_ORDER.map((p) => {
            const def = TASK_PRIORITIES[p];
            const active = values.priority === p;
            return (
              <button
                key={p}
                type="button"
                onClick={() => setValues((v) => ({ ...v, priority: p }))}
                aria-pressed={active}
                className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active ? def.badge + " ring-2 ring-offset-1" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                <span className={`h-2.5 w-2.5 rounded-full ${def.dot}`} aria-hidden />
                {def.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Durum */}
      <div>
        <span className={label}>Durum</span>
        <div className="mt-1 flex flex-wrap gap-1.5">
          {TASK_STATUS_ORDER.map((s) => {
            const active = values.status === s;
            return (
              <button
                key={s}
                type="button"
                onClick={() => setValues((v) => ({ ...v, status: s }))}
                aria-pressed={active}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  active
                    ? "bg-brand text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {TASK_STATUSES[s].label}
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <label className={label}>
          Kim yapacak
          <input
            name="assignee"
            maxLength={120}
            value={values.assignee}
            onChange={(e) => setValues((v) => ({ ...v, assignee: e.target.value }))}
            placeholder="Görevli adı"
            className={field}
          />
        </label>
        <label className={label}>
          Son tarih
          <input
            type="date"
            name="dueDate"
            value={values.dueDate}
            onChange={(e) => setValues((v) => ({ ...v, dueDate: e.target.value }))}
            className={field}
          />
        </label>
      </div>

      <div>
        <span className={label}>Ekler</span>
        <div className="mt-1">
          {/* key: gönderimden sonra ekleme formunun ek listesi de sıfırlansın */}
          <TaskAttachments
            key={editing ? initial!.id : `yeni-${done}`}
            initial={values.attachments}
          />
        </div>
        <p className="mt-1 text-[11px] text-slate-400">
          Görsel, PDF, Word, Excel · en çok 20 MB. Bu dosyalar bağlantıyı bilen
          herkese açıktır; kimlik fotokopisi gibi belgeleri buraya yüklemeyin.
        </p>
      </div>

      <button
        disabled={pending}
        className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white transition enabled:hover:bg-accent-dark disabled:opacity-50"
      >
        {pending ? "Kaydediliyor…" : editing ? "Görevi Kaydet" : "Görev Ekle"}
      </button>
    </form>
  );
}
