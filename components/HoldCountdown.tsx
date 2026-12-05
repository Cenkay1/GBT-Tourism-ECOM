"use client";

// Koltuk tutma geri sayımı — müşterinin "ne kadar sürem kaldı" sorusunun
// TEK cevabı.
//
// Neden ayrı bileşen: süre önce yalnız başlıktaki sepet rozetinde canlı
// akıyordu; yolcu formunda ve ödeme ekranında sabit bir "15 dakika süreniz
// var" cümlesi yazıyordu. Müşteri formu doldururken gerçekte kaç dakikası
// kaldığını göremiyordu. Artık aynı bileşen üç yerde de aynı bitiş zaman
// damgasından sayıyor.
//
// Sayaç kalan saniyeyi DEĞİL bitiş anını temel alır: sunucudan yeni veri
// geldiğinde ya da sekme arka planda uyuduğunda kalan süre kendiliğinden
// doğru olur (saniye sayacı böyle durumlarda kayar).
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { HOLD_MINUTES } from "@/lib/shared";

// Son 2 dakikada uyarı rengine geçilir.
const URGENT_SECONDS = 120;

export function mmss(totalSeconds: number): string {
  const t = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(t / 60);
  const s = t % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

// Bitiş anından kalan saniyeyi canlı döndüren çengel. Süre dolduğunda bir kez
// router.refresh() çağırır: sunucu tarafı süpürmesi koltuğu bırakmıştır,
// ekrandaki şema ve rozet tazelenmeli.
export function useSecondsLeft(expiresAt: string | null | undefined): number {
  const router = useRouter();
  const [now, setNow] = useState(() => Date.now());
  // Tazeleme BİR KEZ yapılır. Bayrak state değil ref: effect içinde setState
  // kaskad render tetikliyor ve burada render'ı etkileyen bir bilgi değil.
  const refreshed = useRef(false);

  useEffect(() => {
    if (!expiresAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [expiresAt]);

  const left = expiresAt
    ? Math.max(0, Math.floor((new Date(expiresAt).getTime() - now) / 1000))
    : 0;

  useEffect(() => {
    if (!expiresAt || left > 0 || refreshed.current) return;
    refreshed.current = true;
    router.refresh();
  }, [expiresAt, left, router]);

  return left;
}

export default function HoldCountdown({
  expiresAt,
  // "chip" başlık/satır içi küçük rozet, "banner" form ve ödeme ekranındaki
  // açıklamalı şerit.
  variant = "chip",
  label = "Koltuklarınız sizin için tutuluyor",
  className = "",
}: {
  expiresAt: string | null | undefined;
  variant?: "chip" | "banner";
  label?: string;
  className?: string;
}) {
  const left = useSecondsLeft(expiresAt);
  const urgent = left > 0 && left <= URGENT_SECONDS;
  const over = left <= 0;

  if (!expiresAt) return null;

  if (variant === "chip") {
    return (
      <span
        aria-live="polite"
        className={`rounded-md px-2 py-1 text-xs font-bold tabular-nums ${
          over
            ? "bg-slate-100 text-slate-500"
            : urgent
              ? "bg-red-50 text-red-700"
              : "bg-slate-100 text-slate-600"
        } ${className}`}
      >
        {over ? "süre doldu" : mmss(left)}
      </span>
    );
  }

  return (
    <div
      aria-live="polite"
      className={`rounded-xl border px-4 py-3 text-sm ${
        over
          ? "border-slate-200 bg-slate-50 text-slate-600"
          : urgent
            ? "border-red-200 bg-red-50 text-red-800"
            : "border-emerald-200 bg-emerald-50 text-emerald-900"
      } ${className}`}
    >
      {over ? (
        <p className="font-semibold">
          Koltuk tutma süreniz doldu. Koltuklar satışa açıldı — lütfen yeniden
          seçin.
        </p>
      ) : (
        <p>
          <strong className="font-bold">{label}:</strong>{" "}
          <span className="font-extrabold tabular-nums">{mmss(left)}</span>{" "}
          <span className="text-xs opacity-80">
            (sepete eklendiğinde başlayan {HOLD_MINUTES} dakikalık süreden
            kalan). Süre dolduğunda koltuklar satışa açılır.
          </span>
        </p>
      )}
    </div>
  );
}
