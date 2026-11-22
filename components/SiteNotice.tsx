"use client";

// "Sitemiz henüz yayında değil" duyuru şeridi.
//
// Başlığın ÜSTÜNDE durur, sayfa akışının içinde: sabit (fixed) yapılmadı,
// çünkü mobilde zaten sabit bir satın alma şeridi var (MobileBookingBar) ve
// iki sabit şerit ekranı yiyor.
//
// Kapatma oturum boyu hatırlanır (sessionStorage): aynı ziyaretçi her sayfada
// yeniden görmesin, ama siteye tekrar gelen biri duyuruyu görsün —
// localStorage kullanılsaydı duyuru bir kez kapatılıp sonsuza dek kaybolurdu.
import { useCallback, useSyncExternalStore } from "react";
import {
  SITE_NOTICE_ACTIVE,
  SITE_NOTICE_TITLE,
  SITE_NOTICE_TEXT,
} from "@/lib/site-notice";
import { COMPANY, telHref } from "@/lib/company";

const STORAGE_KEY = "gbt_duyuru_kapali";

// Kapatma durumu sessionStorage'da, yani React'in dışında bir "store".
// useSyncExternalStore tam bu iş için var: effect içinde setState çağırmak
// (kaskad render) yerine değer doğrudan kaynaktan okunuyor ve sunucu için
// ayrı bir anlık görüntü veriliyor — hidrasyon uyuşmazlığı olmuyor.
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => listeners.delete(onChange);
}

function isDismissed(): boolean {
  try {
    return sessionStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    // Gizli sekmede sessionStorage erişimi engellenebilir; duyuru görünür kalır.
    return false;
  }
}

// Sunucuda sessionStorage yok: duyuru GÖRÜNÜR kabul edilir. Tersi yapılsaydı
// duyuru her yüklemede bir an gecikmeyle "zıplayarak" açılırdı.
function isDismissedOnServer(): boolean {
  return false;
}

export default function SiteNotice() {
  const hidden = useSyncExternalStore(subscribe, isDismissed, isDismissedOnServer);

  const close = useCallback(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, "1");
    } catch {
      // Saklayamazsak sorun değil: sayfa değişince duyuru yine çıkar.
    }
    // Aboneleri uyar: şerit bu render'da kaybolur.
    for (const l of listeners) l();
  }, []);

  if (!SITE_NOTICE_ACTIVE || hidden) return null;

  return (
    <div
      role="status"
      className="border-b border-amber-200 bg-amber-50 text-amber-900"
    >
      <div className="mx-auto flex max-w-6xl items-start gap-3 px-4 py-2.5">
        <span aria-hidden className="mt-0.5 text-base leading-none">
          🚧
        </span>
        <p className="flex-1 text-xs leading-relaxed sm:text-sm">
          <strong className="font-bold">{SITE_NOTICE_TITLE}.</strong>{" "}
          {SITE_NOTICE_TEXT}{" "}
          <a
            href={telHref(COMPANY.phones[0])}
            className="whitespace-nowrap font-bold underline decoration-amber-400 underline-offset-2 hover:text-amber-950"
          >
            {COMPANY.phones[0]}
          </a>
        </p>
        <button
          type="button"
          onClick={close}
          aria-label="Duyuruyu kapat"
          className="-mr-1 shrink-0 rounded-md px-2 py-1 text-amber-700 transition hover:bg-amber-100"
        >
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      </div>
    </div>
  );
}
