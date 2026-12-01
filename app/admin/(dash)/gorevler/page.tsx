// Görevler — acentenin kendi iş takibi.
//
// Durumlara göre kolonlanmış bir pano: Yapılacak · Yapılıyor · Tamamlandı ·
// İptal edildi. Her görevin önceliği renkle görünür (en öncelikli KIRMIZI,
// orta SARI, az öncelikli YEŞİL) ve ilerleme notları — dosya/görsel ekleriyle
// birlikte — görevin altında geçmiş olarak birikir.
//
// Kurallar ve etiketler lib/tasks.ts + lib/tasks-shared.ts içinde ve testli.
import Link from "next/link";
import {
  listTasks,
  taskSummary,
  resolveTaskFilters,
  type TaskView,
} from "@/lib/tasks";
import {
  TASK_PRIORITIES,
  TASK_PRIORITY_ORDER,
  TASK_STATUSES,
  TASK_STATUS_ORDER,
  type TaskStatus,
} from "@/lib/tasks-shared";
import { formatDate, formatDateTime } from "@/lib/shared";
import TaskForm from "@/components/admin/TaskForm";
import TaskCard, { type TaskCardData } from "@/components/admin/TaskCard";
import BulkDeleteForm from "@/components/admin/BulkDeleteForm";

export const dynamic = "force-dynamic";

export default async function AdminTasks({
  searchParams,
}: {
  searchParams: Promise<{ durum?: string; oncelik?: string; q?: string; gorunum?: string }>;
}) {
  const params = await searchParams;
  const filters = resolveTaskFilters(params);
  const [tasks, summary] = await Promise.all([listTasks(filters), taskSummary()]);

  // Görünüm: pano (durum kolonları) ya da tek liste. Filtre uygulandığında
  // liste daha okunur — kolonların çoğu boş kalıyor.
  const listView = params.gorunum === "liste" || Boolean(filters.status);

  const byStatus = new Map<TaskStatus, TaskView[]>();
  for (const s of TASK_STATUS_ORDER) byStatus.set(s, []);
  for (const t of tasks) byStatus.get(t.status)?.push(t);

  const chip = (active: boolean) =>
    `rounded-full px-3 py-1.5 text-xs font-semibold transition ${
      active
        ? "bg-brand text-white"
        : "bg-white text-brand ring-1 ring-slate-200 hover:bg-slate-50"
    }`;

  // Filtre bağlantıları diğer seçimleri korusun.
  const href = (over: Record<string, string | undefined>) => {
    const p = new URLSearchParams();
    if (filters.q) p.set("q", filters.q);
    if (filters.status) p.set("durum", filters.status);
    if (filters.priority) p.set("oncelik", filters.priority);
    if (params.gorunum) p.set("gorunum", params.gorunum);
    for (const [k, v] of Object.entries(over)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    const q = p.toString();
    return `/admin/gorevler${q ? `?${q}` : ""}`;
  };

  return (
    <div>
      <div>
        <h1 className="text-2xl font-bold text-brand">Görevler</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-500">
          Yapılacak işleri buraya girin, ilerledikçe durumunu değiştirip not
          ekleyin. Öncelik rengi kartın üstünde: <strong>kırmızı</strong> en
          öncelikli, <strong>sarı</strong> orta, <strong>yeşil</strong> az
          öncelikli. Notlara belge ve görsel eklenebilir.
        </p>
      </div>

      {/* Özet */}
      <div className="mt-6 grid gap-4 sm:grid-cols-4">
        <Stat label="Açık iş" value={summary.open} detail="yapılacak + yapılıyor" />
        <Stat
          label="Yüksek öncelikli"
          value={summary.highOpen}
          detail="açık ve kırmızı"
          danger={summary.highOpen > 0}
        />
        <Stat
          label="Gecikmiş"
          value={summary.overdue}
          detail="son tarihi geçti"
          danger={summary.overdue > 0}
        />
        <Stat
          label="Tamamlanan"
          value={summary.byStatus.TAMAMLANDI}
          detail="tüm zamanlar"
        />
      </div>

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_360px]">
        <div>
          {/* Filtreler */}
          <div className="space-y-3 rounded-2xl bg-slate-50 p-4">
            <form className="flex flex-wrap items-center gap-2">
              {filters.status && <input type="hidden" name="durum" value={filters.status} />}
              {filters.priority && (
                <input type="hidden" name="oncelik" value={filters.priority} />
              )}
              {params.gorunum && (
                <input type="hidden" name="gorunum" value={params.gorunum} />
              )}
              <input
                name="q"
                defaultValue={filters.q}
                placeholder="Görev, açıklama, kişi veya not içinde ara"
                className="w-full max-w-sm rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-brand"
              />
              <button className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:opacity-90">
                Ara
              </button>
              {(filters.q || filters.status || filters.priority) && (
                <Link
                  href="/admin/gorevler"
                  className="text-xs font-medium text-slate-500 hover:text-brand"
                >
                  Temizle
                </Link>
              )}
            </form>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase text-slate-400">
                Durum
              </span>
              <Link href={href({ durum: undefined })} className={chip(!filters.status)}>
                Tümü
              </Link>
              {TASK_STATUS_ORDER.map((s) => (
                <Link
                  key={s}
                  href={href({ durum: filters.status === s ? undefined : s })}
                  className={chip(filters.status === s)}
                >
                  {TASK_STATUSES[s].label} ({summary.byStatus[s]})
                </Link>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase text-slate-400">
                Öncelik
              </span>
              <Link
                href={href({ oncelik: undefined })}
                className={chip(!filters.priority)}
              >
                Tümü
              </Link>
              {TASK_PRIORITY_ORDER.map((p) => (
                <Link
                  key={p}
                  href={href({ oncelik: filters.priority === p ? undefined : p })}
                  className={`flex items-center gap-1.5 ${chip(filters.priority === p)}`}
                >
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${TASK_PRIORITIES[p].dot}`}
                    aria-hidden
                  />
                  {TASK_PRIORITIES[p].label}
                </Link>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-semibold uppercase text-slate-400">
                Görünüm
              </span>
              <Link href={href({ gorunum: undefined })} className={chip(!listView)}>
                Pano
              </Link>
              <Link href={href({ gorunum: "liste" })} className={chip(listView)}>
                Liste
              </Link>
            </div>
          </div>

          {/* Görevler */}
          {tasks.length === 0 ? (
            <div className="mt-6 rounded-2xl border border-dashed border-slate-200 bg-white p-10 text-center">
              <p className="text-sm text-slate-500">
                {filters.q || filters.status || filters.priority
                  ? "Bu filtrelerle eşleşen görev yok."
                  : "Henüz görev yok. Sağdaki formla ilk görevinizi ekleyin."}
              </p>
            </div>
          ) : (
            <div className="mt-6">
              <BulkDeleteForm model="Task" itemLabel="görevi" total={tasks.length}>
                {listView ? (
                  <div className="space-y-3">
                    {tasks.map((t) => (
                      <TaskCard key={t.id} task={toCard(t)} />
                    ))}
                  </div>
                ) : (
                  // Pano: durum kolonları. Mobilde tek kolona iner.
                  <div className="grid gap-4 xl:grid-cols-2">
                    {TASK_STATUS_ORDER.map((s) => {
                      const rows = byStatus.get(s) ?? [];
                      return (
                        <section key={s}>
                          <h2
                            className={`mb-2 flex items-center justify-between rounded-lg border-l-4 bg-white px-3 py-2 text-sm font-bold text-brand shadow-sm ${TASK_STATUSES[s].column}`}
                          >
                            {TASK_STATUSES[s].label}
                            <span className="text-xs font-semibold text-slate-400">
                              {rows.length}
                            </span>
                          </h2>
                          {rows.length === 0 ? (
                            <p className="rounded-xl border border-dashed border-slate-200 px-3 py-6 text-center text-xs text-slate-400">
                              Bu durumda görev yok.
                            </p>
                          ) : (
                            <div className="space-y-3">
                              {rows.map((t) => (
                                <TaskCard key={t.id} task={toCard(t)} />
                              ))}
                            </div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}
              </BulkDeleteForm>
            </div>
          )}
        </div>

        {/* Yeni görev formu */}
        <div className="h-fit lg:sticky lg:top-6">
          <TaskForm />
        </div>
      </div>
    </div>
  );
}

// Sunucudaki görev → karta geçen düz veri. Tarihler burada biçimlendiriliyor:
// istemciye Date geçmek yerine hazır metin göndermek saat dilimi farkını
// ortadan kaldırıyor (sunucu UTC, görevli Türkiye'de).
function toCard(t: TaskView): TaskCardData {
  return {
    id: t.id,
    title: t.title,
    description: t.description,
    status: t.status,
    priority: t.priority,
    assignee: t.assignee,
    dueDate: t.dueDate ? t.dueDate.toISOString().slice(0, 10) : "",
    dueLabel: t.dueDate ? formatDate(t.dueDate.toISOString()) : "",
    closedLabel: t.closedAt ? formatDate(t.closedAt.toISOString()) : "",
    createdLabel: formatDate(t.createdAt.toISOString()),
    attachments: t.attachments,
    notes: t.notes.map((n) => ({
      id: n.id,
      body: n.body,
      author: n.author,
      createdLabel: formatDateTime(n.createdAt.toISOString()),
      attachments: n.attachments,
    })),
  };
}

function Stat({
  label,
  value,
  detail,
  danger,
}: {
  label: string;
  value: number;
  detail: string;
  danger?: boolean;
}) {
  return (
    <div className="rounded-2xl bg-white p-4 shadow-sm">
      <p className="text-xs text-slate-500">{label}</p>
      <p
        className={`mt-1 text-2xl font-extrabold ${
          danger ? "text-red-600" : "text-brand"
        }`}
      >
        {value}
      </p>
      <p className="mt-0.5 text-xs text-slate-400">{detail}</p>
    </div>
  );
}
