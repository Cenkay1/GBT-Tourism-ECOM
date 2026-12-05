"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { addToCartAction, removeFromCartAction } from "@/lib/cart-actions";
import HoldCountdown from "@/components/HoldCountdown";
import { HOLD_MINUTES } from "@/lib/shared";
import {
  Tour,
  TourDeparture,
  Gender,
  SeatGenderRule,
  buildSeatGrid,
  formatPrice,
  vehicleLabel,
  allowedGendersFor,
  genderBlockMessage,
  genderLabel,
} from "@/lib/shared";
import { BusIcon } from "@/components/Icons";
import BoardingSelector from "@/components/BoardingSelector";

const MAX_SEATS = 6;

interface Picked {
  code: string;
  gender: Gender;
}

export default function SeatMap({
  tour,
  departure,
  holdExpiresAt = null,
}: {
  tour: Tour;
  departure?: TourDeparture;
  // Sepetteki kilidin bitiş anı (ISO). Şema modal olarak açıldığı için
  // başlıktaki sepet rozeti görünmüyor: geri sayım burada da gösterilmeli.
  holdExpiresAt?: string | null;
}) {
  // Koltuk durumu sefer bazlıdır; sefer verilmezse tur seviyesi duruma düşülür.
  const rows = useMemo(
    () =>
      buildSeatGrid(
        tour,
        departure
          ? {
              soldSeats: departure.soldSeats,
              blockedSeats: departure.blockedSeats,
              seatGenders: departure.seatGenders,
              myCartSeats: departure.myCartSeats,
              // Araç sefere göre değişebilir: düzen seçili seferden gelir.
              vehicleType: departure.vehicleType,
              seatRows: departure.seatRows,
              backRowFull: departure.backRowFull,
              seatMap: departure.seatMap,
            }
          : undefined
      ),
    [tour, departure]
  );
  // Sepette tutulan koltuklar seçili olarak başlar: müşteri sayfayı
  // yenilediğinde ya da geri döndüğünde seçimini kaybetmesin. Bunlar
  // sunucuda zaten kilitli (SEPETIMDE durumu).
  const cartSeats: Picked[] = useMemo(() => {
    const codes = departure?.myCartSeats ?? tour.myCartSeats ?? [];
    const genders = departure?.seatGenders ?? tour.seatGenders ?? {};
    return codes.map((code) => ({ code, gender: (genders[code] ?? "E") as Gender }));
  }, [departure, tour]);

  const [selected, setSelected] = useState<Picked[]>(cartSeats);
  const [picking, setPicking] = useState<string | null>(null);
  const [warning, setWarning] = useState<string>("");
  const [adding, startAdding] = useTransition();
  const router = useRouter();

  // Seçimin tamamı zaten sepette mi? O zaman buton "Devam Et" olur ve
  // doğrudan forma geçilir (sunucuya yeniden eklemek süreyi boşuna yeniler).
  const alreadyInCart =
    selected.length > 0 &&
    selected.every((s) => cartSeats.some((c) => c.code === s.code));

  // Koltuklar "Sepete Ekle" ile SUNUCUDA kilitlenir; ardından rezervasyon
  // formuna geçilir. Önceden koltuk ödeme adımına kadar hiç tutulmuyordu ve
  // müşteri formu doldururken başkası alabiliyordu.
  function addToCart() {
    if (selected.length === 0) return;
    if (!departure) {
      setWarning("Sefer seçilmedi.");
      return;
    }
    setWarning("");
    if (alreadyInCart) {
      goToCheckout();
      return;
    }
    startAdding(async () => {
      const res = await addToCartAction({
        tourId: tour.id,
        departureId: departure.id,
        seats: selected.map((s) => ({ code: s.code, gender: s.gender })),
      });
      if (!res.ok) {
        setWarning(res.error);
        // Koltuk az önce başkasına gitmiş olabilir: şemayı tazele.
        router.refresh();
        return;
      }
      goToCheckout();
    });
  }

  // Yan yana kuralı için etkin düzen: serbest plan varsa plandan, yoksa harfli düzenden.
  const layout = departure?.seatLayout ?? tour.seatLayout ?? "2+2";
  const seatMap = departure?.seatMap ?? tour.seatMap;
  const doorAfterRow = departure?.doorAfterRow ?? tour.doorAfterRow;
  const takenGenders = departure?.seatGenders ?? tour.seatGenders ?? {};

  // Biniş durakları (varsa) — seçime göre kişi başı fiyat değişir.
  const stops = (tour.places ?? []).filter((p) => p.type === "BINIS");
  const [boardingId, setBoardingId] = useState<string | null>(
    stops.length ? stops[0].id : null
  );
  const boardingStop = stops.find((s) => s.id === boardingId);
  const unitPrice = boardingStop?.price ?? tour.price;

  function isSelected(code: string) {
    return selected.some((s) => s.code === code);
  }

  function onSeatClick(code: string, status: string) {
    setWarning("");
    // SEPETIMDE: koltuk bu müşterinin sepetinde — tıklanabilir (seçimden
    // çıkarılabilir), "dolu" gibi davranılmaz.
    if (status === "SATILDI" || status === "BLOKE") return;
    if (isSelected(code)) {
      setSelected((prev) => prev.filter((s) => s.code !== code));
      // Koltuk sepette kilitliyse sunucudan da bırak: yalnız yerel seçimi
      // temizlemek koltuğu başkasına kapalı bırakıyordu.
      if (status === "SEPETIMDE" && departure) {
        startAdding(async () => {
          await removeFromCartAction(departure.id, code);
          router.refresh();
        });
      }
      return;
    }
    if (selected.length >= MAX_SEATS) {
      setWarning(`En fazla ${MAX_SEATS} koltuk seçebilirsiniz.`);
      return;
    }
    const rule = ruleFor(code);
    if (!rule.E && !rule.K) {
      setWarning(
        `${code} koltuğunun iki yanında farklı cinsiyette yolcular var; bu koltuk seçilemiyor.`
      );
      return;
    }
    setPicking(code);
  }

  // Kendi seçtiğim koltuklar kuralı bağlamaz: aynı rezervasyonda seyahat
  // edenler yan yana karışık oturabilir.
  const selectedCodes = useMemo(
    () => new Set(selected.map((s) => s.code)),
    [selected]
  );

  // Yan yana kuralı: bu koltuğa hangi cinsiyet oturabilir? Kural lib/shared.ts'te
  // duruyor — sunucu da (sepete ekleme, devir) aynı fonksiyonu çağırır.
  function ruleFor(code: string): SeatGenderRule {
    return allowedGendersFor(code, { seatMap, layout }, takenGenders, selectedCodes);
  }

  function chooseGender(gender: Gender) {
    if (!picking) return;
    const reason = genderBlockMessage(picking, gender, ruleFor(picking));
    if (reason) {
      setWarning(reason);
      setPicking(null);
      return;
    }
    setSelected((prev) => [...prev, { code: picking, gender }]);
    setPicking(null);
  }

  function goToCheckout() {
    const koltuklar = selected.map((s) => `${s.code}:${s.gender}`).join(",");
    const params = new URLSearchParams({ tur: tour.slug, koltuklar });
    if (departure) params.set("sefer", departure.id);
    if (boardingId) params.set("durak", boardingId);
    router.push(`/rezervasyon?${params}`);
  }

  const total = selected.length * unitPrice;

  // Koltuğun üzerine gelince görünen açıklama. Kısıtlı koltukta SEBEBİ yazar.
  function seatTitle(code: string, status: string, gender?: Gender | null) {
    if (status === "SEPETIMDE") return `${code} — sepetinizde tutuluyor`;
    if (status === "BLOKE") return `${code} — satışa kapalı`;
    if (status === "SATILDI")
      return `${code} — dolu${gender ? " (" + genderLabel(gender) + ")" : ""}`;
    const rule = ruleFor(code);
    if (!rule.E && !rule.K)
      return `${code} — iki yanında farklı cinsiyette yolcular var, seçilemiyor`;
    if (!rule.E) return `${code} — yanında kadın yolcu var, sadece kadın seçebilirsiniz`;
    if (!rule.K) return `${code} — yanında erkek yolcu var, sadece erkek seçebilirsiniz`;
    return code;
  }

  function seatClasses(code: string, status: string, gender?: Gender | null) {
    // Seçili ya da sepette: mavi/pembe dolgu.
    //
    // DİKKAT: burada `selected.find(...)!` kullanılamaz. Sepetteki bir koltuk
    // seçimden çıkarıldığında sunucudan gelen durum bir sonraki tazelemeye
    // kadar SEPETIMDE kalıyor; bu durumda find() undefined dönüyor ve
    // `.gender` okuması TypeError fırlatıp tüm şemayı (dolayısıyla ekranı)
    // çökertiyordu. Cinsiyet artık güvenli sırayla çözülüyor.
    if (isSelected(code) || status === "SEPETIMDE") {
      const g = selected.find((s) => s.code === code)?.gender ?? gender ?? "E";
      return g === "K" ? "bg-pink-600 text-white" : "bg-blue-600 text-white";
    }
    if (status === "BLOKE") {
      return "cursor-not-allowed bg-slate-200 text-slate-400 line-through";
    }
    if (status === "SATILDI") {
      if (gender === "K") return "cursor-not-allowed bg-pink-200 text-pink-700";
      if (gender === "E") return "cursor-not-allowed bg-blue-200 text-blue-800";
      return "cursor-not-allowed bg-slate-300 text-slate-500";
    }
    // Boş koltuk: kenarlık rengi hangi cinsiyetin oturabileceğini söyler. Düz
    // yeşil bırakılsaydı kısıtlı koltuk serbestmiş gibi görünür, müşteri basar
    // ve reddedilirdi.
    const rule = ruleFor(code);
    if (!rule.E && !rule.K) {
      return "cursor-not-allowed bg-slate-200 text-slate-400";
    }
    if (!rule.E) {
      return "bg-emerald-100 text-emerald-800 ring-2 ring-inset ring-pink-400 hover:bg-emerald-200";
    }
    if (!rule.K) {
      return "bg-emerald-100 text-emerald-800 ring-2 ring-inset ring-blue-400 hover:bg-emerald-200";
    }
    return "bg-emerald-100 text-emerald-800 hover:bg-emerald-200";
  }

  return (
    // Mobil işlem şeridi içeriği örtmesin: seçim varken alta boşluk eklenir.
    <div className={`space-y-6 ${selected.length > 0 ? "pb-24 md:pb-0" : ""}`}>
      {stops.length > 0 && (
        <BoardingSelector
          places={tour.places ?? []}
          value={boardingId}
          onChange={setBoardingId}
          basePrice={tour.price}
          currency={tour.currency}
        />
      )}
      <div className="grid gap-6 md:grid-cols-[1fr_260px]">
      {/* Araç şeması */}
      <div className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5">
        <div className="mb-4 flex items-center justify-between">
          <span className="text-sm font-semibold text-brand">Koltuk Seçimi</span>
          <span className="flex items-center gap-1.5 rounded-md bg-slate-100 px-2 py-1 text-xs text-slate-500">
            <BusIcon width={14} height={14} />
            {vehicleLabel(tour.vehicleType)} · {layout}
          </span>
        </div>

        {warning && (
          <p className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {warning}
          </p>
        )}

        {/* Şema mobilde taşabiliyor (geniş/serbest koltuk planlarında 5+
            kolon). Kendi içinde yatay kaydırılır; sayfanın gövdesi yatay
            kaymaz. */}
        <div className="-mx-2 overflow-x-auto px-2">
        <div className="mx-auto w-fit rounded-xl border-2 border-slate-200 p-3 sm:p-4">
          <div className="mb-3 flex items-center justify-start text-slate-400">
            <span className="text-[10px] uppercase tracking-wide">Şoför</span>
          </div>
          <div className="flex flex-col gap-2">
            {rows.map((row, r) => (
              <div key={r}>
                <div className="flex items-center gap-2">
                  <span className="w-4 text-right text-[10px] text-slate-400">{r + 1}</span>
                  {row.map((seat, c) =>
                    seat.code === "aisle" ? (
                      <div key={c} className="w-8" />
                    ) : (
                      <button
                        key={c}
                        onClick={() => onSeatClick(seat.code, seat.status)}
                        disabled={
                          seat.status === "SATILDI" ||
                          seat.status === "BLOKE" ||
                          (seat.status === "BOS" &&
                            !ruleFor(seat.code).E &&
                            !ruleFor(seat.code).K)
                        }
                        title={seatTitle(seat.code, seat.status, seat.gender)}
                        className={`h-8 w-8 rounded-md text-[10px] font-semibold transition ${seatClasses(seat.code, seat.status, seat.gender)}`}
                      >
                        {seat.code}
                      </button>
                    )
                  )}
                </div>
                {doorAfterRow === r + 1 && (
                  <div className="my-2 flex items-center gap-2 text-[10px] font-semibold text-slate-400">
                    <span className="h-px flex-1 bg-slate-200" />Kapı<span className="h-px flex-1 bg-slate-200" />
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
        </div>

        <div className="mt-4 flex flex-wrap justify-center gap-3 text-xs text-slate-500">
          <Legend className="bg-emerald-100" label="Boş" />
          <Legend className="bg-blue-200" label="Erkek (dolu)" />
          <Legend className="bg-pink-200" label="Kadın (dolu)" />
          <Legend className="bg-emerald-100 ring-2 ring-inset ring-pink-400" label="Sadece kadın" />
          <Legend className="bg-emerald-100 ring-2 ring-inset ring-blue-400" label="Sadece erkek" />
          <Legend className="bg-slate-200" label="Kapalı" />
          <Legend className="bg-blue-600" label="Seçtiğiniz / sepetinizde" />
        </div>
      </div>

      {/* Özet */}
      <aside className="h-fit rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5 md:sticky md:top-24">
        <h3 className="font-bold text-brand">Seçim Özeti</h3>
        <div className="mt-3 min-h-[40px] text-sm">
          {selected.length === 0 ? (
            <p className="text-slate-400">Henüz koltuk seçmediniz.</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {selected.map((s) => (
                <span
                  key={s.code}
                  className={`rounded-md px-2 py-1 text-xs font-semibold ${
                    s.gender === "K" ? "bg-pink-100 text-pink-700" : "bg-blue-100 text-blue-700"
                  }`}
                >
                  {s.code} · {genderLabel(s.gender)}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="mt-4 space-y-1 border-t border-slate-100 pt-4 text-sm">
          <Row label="Koltuk" value={`${selected.length} adet`} />
          {boardingStop && <Row label="Biniş" value={boardingStop.name} />}
          <Row label="Kişi başı" value={formatPrice(unitPrice, tour.currency)} />
          <div className="flex items-center justify-between pt-2 text-base font-extrabold text-brand">
            <span>Toplam</span>
            <span className="text-accent">{formatPrice(total, tour.currency)}</span>
          </div>
        </div>
        <button
          disabled={selected.length === 0 || adding}
          onClick={addToCart}
          className="mt-5 w-full rounded-xl bg-accent py-3 text-sm font-bold text-white transition enabled:hover:bg-accent-dark disabled:cursor-not-allowed disabled:opacity-40"
        >
          {adding
            ? "Sepete ekleniyor…"
            : selected.length === 0
            ? "Koltuk Seçin"
            : alreadyInCart
            ? `Devam Et (${selected.length} koltuk)`
            : `Sepete Ekle (${selected.length} koltuk)`}
        </button>
        {/* Sepette koltuk varsa CANLI geri sayım; yoksa kuralın kendisi. */}
        {holdExpiresAt && cartSeats.length > 0 ? (
          <HoldCountdown
            expiresAt={holdExpiresAt}
            variant="banner"
            label="Koltuklarınız sizin için tutuluyor"
            className="mt-3"
          />
        ) : (
          <p className="mt-2 text-center text-[11px] text-slate-400">
            {selected.length > 0
              ? `Sepete eklediğinizde koltuklarınız ${HOLD_MINUTES} dakika sizin için tutulur.`
              : "Güvenli ödeme • iyzico"}
          </p>
        )}
      </aside>

      {/* Mobil işlem şeridi — koltuk seçildiği an ekranın altında sabit durur.
          Mobilde özet kutusu şemanın ALTINDA kaldığı için müşteri "Sepete
          Ekle"yi görmek için aşağı kaydırmak zorunda kalıyordu; seçimden sonra
          düğme artık parmağın altında. (md ve üstünde sağdaki özet kartı var.) */}
      {selected.length > 0 && (
        // z-20: şema içeriğinin üstünde ama cinsiyet seçim penceresinin
        // (z-50) ALTINDA kalır — ikisi de modalın aynı yığın bağlamında.
        <div className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200 bg-white/95 px-4 py-3 shadow-[0_-4px_16px_rgba(0,0,0,0.12)] backdrop-blur md:hidden">
          <div className="mx-auto flex max-w-md items-center gap-3">
            <div className="min-w-0">
              <span className="block text-[11px] leading-none text-slate-400">
                {selected.length} koltuk
              </span>
              <p className="truncate text-base font-extrabold text-brand">
                {formatPrice(total, tour.currency)}
              </p>
            </div>
            <button
              type="button"
              disabled={adding}
              onClick={addToCart}
              className="flex-1 rounded-xl bg-accent py-3 text-center text-sm font-bold text-white transition enabled:hover:bg-accent-dark disabled:opacity-50"
            >
              {adding
                ? "Sepete ekleniyor…"
                : alreadyInCart
                ? "Devam Et"
                : "Sepete Ekle"}
            </button>
          </div>
        </div>
      )}

      {/* Cinsiyet seçim penceresi */}
      {picking && (() => {
        // Kural pencere açılırken BİR KEZ hesaplanır: yasaklı cinsiyetin butonu
        // pasif gelir ve gerekçe pencerenin içinde yazar. Müşteri basıp
        // reddedilmiyor, basmadan önce nedenini görüyor.
        const pick = picking;
        const pickRule = ruleFor(pick);
        const blockedMsg =
          (!pickRule.E && genderBlockMessage(pick, "E", pickRule)) ||
          (!pickRule.K && genderBlockMessage(pick, "K", pickRule)) ||
          null;
        return (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setPicking(null)}
        >
          <div
            className="w-full max-w-xs rounded-2xl bg-white p-6 text-center shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="text-sm text-slate-500">Koltuk</p>
            <p className="text-2xl font-extrabold text-brand">{pick}</p>
            <p className="mt-2 text-sm text-slate-600">Yolcunun cinsiyetini seçin</p>
            {blockedMsg && (
              <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-left text-xs text-amber-800">
                {blockedMsg}
              </p>
            )}
            <div className="mt-4 grid grid-cols-2 gap-3">
              <button
                onClick={() => chooseGender("E")}
                disabled={!pickRule.E}
                title={pickRule.E ? "" : genderBlockMessage(pick, "E", pickRule) ?? ""}
                className="rounded-xl bg-blue-600 py-3 text-sm font-bold text-white transition enabled:hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400"
              >
                Erkek
              </button>
              <button
                onClick={() => chooseGender("K")}
                disabled={!pickRule.K}
                title={pickRule.K ? "" : genderBlockMessage(pick, "K", pickRule) ?? ""}
                className="rounded-xl bg-pink-600 py-3 text-sm font-bold text-white transition enabled:hover:bg-pink-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400"
              >
                Kadın
              </button>
            </div>
            <button
              onClick={() => setPicking(null)}
              className="mt-3 text-xs text-slate-400 hover:text-slate-600"
            >
              Vazgeç
            </button>
          </div>
        </div>
        );
      })()}
      </div>
    </div>
  );
}

function Legend({ className, label }: { className: string; label: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className={`h-4 w-4 rounded ${className}`} />
      {label}
    </span>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between text-slate-500">
      <span>{label}</span>
      <span className="font-medium text-slate-700">{value}</span>
    </div>
  );
}
