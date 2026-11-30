"use client";

// Profil fotoğrafı — yükleme, değiştirme ve kaldırma.
//
// Google ile giren üyenin fotoğrafı Google'dan gelir; buradan kendi
// fotoğrafını yükleyerek değiştirebilir ya da kaldırıp baş harfe dönebilir.
// Yükleme /api/profil/foto'ya gidiyor (server action gövde sınırı 1 MB,
// telefon fotoğrafı bunu aşar).
import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";

export default function ProfilePhoto({
  image,
  name,
}: {
  image: string | null;
  name: string;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [, startTransition] = useTransition();

  const initial = (name.trim().charAt(0) || "?").toUpperCase();

  async function upload(file: File) {
    setError("");
    setMessage("");
    setBusy(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const res = await fetch("/api/profil/foto", { method: "POST", body });
      const data = (await res.json()) as { url?: string; error?: string };
      if (!res.ok) {
        setError(data.error ?? "Fotoğraf yüklenemedi.");
        return;
      }
      setMessage("Profil fotoğrafınız güncellendi.");
      startTransition(() => router.refresh());
    } catch {
      setError("Fotoğraf yüklenemedi. Bağlantınızı kontrol edip tekrar deneyin.");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function remove() {
    setError("");
    setMessage("");
    setBusy(true);
    try {
      const res = await fetch("/api/profil/foto", { method: "DELETE" });
      if (!res.ok) {
        setError("Fotoğraf kaldırılamadı.");
        return;
      }
      setMessage("Profil fotoğrafınız kaldırıldı.");
      startTransition(() => router.refresh());
    } catch {
      setError("Fotoğraf kaldırılamadı.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-4">
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={image}
          alt="Profil fotoğrafı"
          referrerPolicy="no-referrer"
          className="h-20 w-20 shrink-0 rounded-full object-cover ring-2 ring-slate-100"
        />
      ) : (
        <span className="flex h-20 w-20 shrink-0 items-center justify-center rounded-full bg-brand text-2xl font-bold text-white">
          {initial}
        </span>
      )}

      <div className="min-w-0">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
            className="rounded-lg bg-accent px-4 py-2 text-sm font-bold text-white transition enabled:hover:bg-accent-dark disabled:opacity-50"
          >
            {busy ? "Yükleniyor…" : image ? "Fotoğrafı değiştir" : "Fotoğraf yükle"}
          </button>
          {image && (
            <button
              type="button"
              disabled={busy}
              onClick={remove}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-600 transition enabled:hover:bg-slate-50 disabled:opacity-50"
            >
              Kaldır
            </button>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) upload(file);
          }}
        />
        <p className="mt-2 text-xs text-slate-400">
          JPG, PNG veya WEBP · en çok 8 MB. Fotoğrafınız yalnız hesabınızda ve
          başlıktaki hesap menüsünde görünür.
        </p>
        {error && (
          <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs font-medium text-red-700">
            ⚠ {error}
          </p>
        )}
        {message && (
          <p className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">
            ✓ {message}
          </p>
        )}
      </div>
    </div>
  );
}
