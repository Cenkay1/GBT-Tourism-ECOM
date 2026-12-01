"use client";

// Görev/not eklerini yükleyen ve listeleyen alan.
//
// Yükleme FORMDAN ÖNCE yapılıyor: dosya /api/admin/gorev-dosya'ya gidiyor,
// dönen kayıt burada tutuluyor ve form gönderildiğinde gizli bir alanda JSON
// olarak taşınıyor. Neden böyle: server action gövdesi varsayılan 1 MB ile
// sınırlı — 5 MB'lık bir sözleşme formla gönderilemez.
import { useRef, useState } from "react";
import {
  formatFileSize,
  type TaskAttachment,
} from "@/lib/tasks-shared";

export default function TaskAttachments({
  name = "attachments",
  initial = [],
  label = "Dosya / görsel ekle",
}: {
  // Gizli alanın adı — form bunu okuyor.
  name?: string;
  initial?: TaskAttachment[];
  label?: string;
}) {
  const [items, setItems] = useState<TaskAttachment[]>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  async function upload(files: FileList) {
    setError("");
    setBusy(true);
    try {
      // Birden çok dosya seçilebilir; sırayla yüklenir ki hata veren dosya
      // diğerlerini düşürmesin.
      for (const file of Array.from(files)) {
        const body = new FormData();
        body.append("file", file);
        const res = await fetch("/api/admin/gorev-dosya", { method: "POST", body });
        const data = (await res.json()) as TaskAttachment & { error?: string };
        if (!res.ok || data.error) {
          setError(data.error ?? "Dosya yüklenemedi.");
          continue;
        }
        setItems((prev) => [
          ...prev,
          { name: data.name, url: data.url, size: data.size, type: data.type },
        ]);
      }
    } catch {
      setError("Dosya yüklenemedi. Bağlantınızı kontrol edip tekrar deneyin.");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  return (
    <div>
      {/* Form bu alanı okuyor; ekler JSON olarak taşınıyor. */}
      <input type="hidden" name={name} value={JSON.stringify(items)} />

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-brand transition enabled:hover:bg-slate-50 disabled:opacity-50"
        >
          {busy ? "Yükleniyor…" : `📎 ${label}`}
        </button>
        {items.length > 0 && (
          <span className="text-xs text-slate-400">{items.length} dosya</span>
        )}
      </div>

      <input
        ref={fileRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,image/gif,application/pdf,.doc,.docx,.xls,.xlsx,.txt"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) upload(e.target.files);
        }}
      />

      {error && (
        <p className="mt-2 rounded-lg bg-red-50 px-2 py-1.5 text-xs font-medium text-red-700">
          ⚠ {error}
        </p>
      )}

      {items.length > 0 && (
        <ul className="mt-2 space-y-1.5">
          {items.map((a, i) => (
            <li
              key={`${a.url}-${i}`}
              className="flex items-center gap-2 rounded-lg bg-slate-50 px-2 py-1.5"
            >
              {a.type === "image" ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={a.url}
                  alt=""
                  className="h-8 w-8 shrink-0 rounded object-cover"
                />
              ) : (
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-white text-sm">
                  📄
                </span>
              )}
              <a
                href={a.url}
                target="_blank"
                rel="noreferrer"
                className="min-w-0 flex-1 truncate text-xs font-medium text-brand hover:underline"
              >
                {a.name}
              </a>
              {a.size ? (
                <span className="shrink-0 text-[11px] text-slate-400">
                  {formatFileSize(a.size)}
                </span>
              ) : null}
              <button
                type="button"
                onClick={() => setItems((prev) => prev.filter((_, idx) => idx !== i))}
                className="shrink-0 text-[11px] font-medium text-red-600 hover:underline"
              >
                Çıkar
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// Kayıtlı ekleri salt-okunur listeler (görev kartı ve not geçmişi).
export function AttachmentList({ items }: { items: TaskAttachment[] }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-1.5">
      {items.map((a, i) => (
        <li key={`${a.url}-${i}`}>
          <a
            href={a.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 rounded-lg bg-slate-100 px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-200"
            title={a.name}
          >
            {a.type === "image" ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={a.url} alt="" className="h-5 w-5 rounded object-cover" />
            ) : (
              <span>📄</span>
            )}
            <span className="max-w-[10rem] truncate">{a.name}</span>
            {a.size ? (
              <span className="text-slate-400">{formatFileSize(a.size)}</span>
            ) : null}
          </a>
        </li>
      ))}
    </ul>
  );
}
