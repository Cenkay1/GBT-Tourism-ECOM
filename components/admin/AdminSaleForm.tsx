"use client";

import { useMemo, useState } from "react";
import {
  Tour,
  TourDeparture,
  Gender,
  buildSeatGrid,
  formatPrice,
  genderLabel,
  departureSeatsLeft,
  depositFor,
  balanceDueDateFor,
  formatDate,
  passengerFareBand,
  needsIdDocument,
  fareBandLabel,
  idFieldError,
  nameFieldError,
  phoneFieldError,
  emailFieldError,
  HOLD_MINUTES,
} from "@/lib/shared";

interface PassRow {
  // Yaş bandı (0-3 ücretsiz, 4-6 %50 indirimli) doğum tarihinden hesaplanıyor;
  // elden satışta da alınmalı, aksi halde çocuk yolcu tam ücrete yazılır.
  birthDate?: string;
  // İndirim yaşın BELGEYLE doğrulanmasını gerektiriyor. Online müşteri kimlik
  // görseli yükler; gişede görevli belgeyi önünde gördüğünü onaylar.
  ageDocumentVerified?: boolean;
  seatCode?: string;
  firstName: string;
  lastName: string;
  idNumber: string;
  gender: Gender | "";
}

const emptyRow = (seatCode?: string): PassRow => ({
  seatCode,
  firstName: "",
  lastName: "",
  idNumber: "",
  gender: "",
  birthDate: "",
  ageDocumentVerified: false,
});

export default function AdminSaleForm({
  tour,
  action,
  prefill,
}: {
  tour: Tour;
  action: (fd: FormData) => void;
  // Yedek listeden gelen satışta müşterinin bilgileri önden dolu gelir —
  // görevli telefonda aldığı bilgiyi ikinci kez yazmasın.
  prefill?: { contactName?: string; contactPhone?: string; contactEmail?: string };
}) {
  const isKoltuk = tour.bookingType === "KOLTUK";

  // Elden satışta da sefer seçilir: koltuklar/kontenjan sefer bazlıdır.
  const departures: TourDeparture[] = tour.departures ?? [];
  const [departureId, setDepartureId] = useState<string>(
    departures.find((d) => d.status === "AKTIF")?.id ?? departures[0]?.id ?? ""
  );
  const departure = departures.find((d) => d.id === departureId);

  const grid = useMemo(
    () =>
      isKoltuk
        ? buildSeatGrid(
            tour,
            departure
              ? {
                  soldSeats: departure.soldSeats,
                  blockedSeats: departure.blockedSeats,
                  seatGenders: departure.seatGenders,
                  // Araç sefere göre değişebilir: düzen seçili seferden gelir.
                  vehicleType: departure.vehicleType,
                  seatRows: departure.seatRows,
                  doorAfterRow: departure.doorAfterRow,
                  backRowFull: departure.backRowFull,
                  seatMap: departure.seatMap,
                }
              : undefined
          )
        : [],
    [tour, isKoltuk, departure]
  );

  // KOLTUK: her seçilen koltuk bir yolcu satırı. KONTENJAN: quantity kadar satır.
  const [rows, setRows] = useState<PassRow[]>(isKoltuk ? [] : [emptyRow()]);
  const [quantity, setQuantity] = useState(isKoltuk ? 0 : 1);
  const [paymentMethod, setPaymentMethod] = useState<"NAKIT" | "HAVALE" | "KREDI_KARTI">("NAKIT");
  // İletişim alanları KONTROLLÜ: hatayı sayfa yenilenmeden gösterebilmek için.
  // (Önceden sunucu hata döndürünce ?hata= ile sayfa yeniden yükleniyor ve
  // girilen bütün bilgiler kayboluyordu.)
  const [contact, setContact] = useState({
    name: prefill?.contactName ?? "",
    phone: prefill?.contactPhone ?? "",
    email: prefill?.contactEmail ?? "",
  });
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitted, setSubmitted] = useState(false);
  const markTouched = (key: string) =>
    setTouched((prev) => (prev[key] ? prev : { ...prev, [key]: true }));
  // Rıza teyidi: görevli, müşterinin sözleşmeleri okuduğunu onaylar. Sunucuda
  // ayrıca zorunludur (lib/consent.ts) — kutu tek başına kanıt değil.
  const [consentOk, setConsentOk] = useState(false);
  const [totalTouched, setTotalTouched] = useState(false);
  const [total, setTotal] = useState(tour.price);
  // Şimdi ELDEN ALINAN tutar. Dokunulmadıkça toplamı izler (peşin satış);
  // görevli daha azını girerse rezervasyon açık bakiyeli kaydedilir.
  const [collectedTouched, setCollectedTouched] = useState(false);
  const [collected, setCollected] = useState(tour.price);

  const count = isKoltuk ? rows.length : quantity;
  const autoTotal = tour.price * count;
  const shownTotal = totalTouched ? total : autoTotal;
  const shownCollected = collectedTouched
    ? Math.min(collected, shownTotal)
    : shownTotal;
  const remaining = Math.max(0, shownTotal - shownCollected);
  const depositSuggestion =
    (tour.depositPercent ?? 0) > 0
      ? depositFor(shownTotal, tour.depositPercent!)
      : 0;
  // Kalan ödemenin son tarihi: seçili seferin kalkışından balanceDueDays gün önce.
  const balanceDue = departure
    ? balanceDueDateFor(departure.departureDate, tour.balanceDueDays ?? 5)
    : null;

  const capacityLeft =
    tour.bookingType === "KONTENJAN"
      ? departure
        ? departureSeatsLeft(tour, departure)
        : Math.max(0, (tour.capacity ?? 0) - (tour.sold ?? 0))
      : undefined;

  function toggleSeat(code: string, status: string) {
    if (status === "SATILDI") return;
    setRows((prev) => {
      const exists = prev.find((r) => r.seatCode === code);
      if (exists) return prev.filter((r) => r.seatCode !== code);
      return [...prev, emptyRow(code)];
    });
  }

  function setQty(q: number) {
    const safe = Math.max(1, Math.min(q, capacityLeft ?? q));
    setQuantity(safe);
    setRows((prev) => {
      const next = [...prev];
      while (next.length < safe) next.push(emptyRow());
      return next.slice(0, safe);
    });
  }

  function updateRow(i: number, patch: Partial<PassRow>) {
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  const seatCodes = isKoltuk ? rows.map((r) => r.seatCode!).filter(Boolean) : [];

  function seatClass(code: string, status: string) {
    if (status === "SATILDI") return "bg-slate-300 text-slate-500 cursor-not-allowed";
    const picked = rows.find((r) => r.seatCode === code);
    if (picked) return "bg-accent text-white ring-2 ring-accent";
    // Kapalı (BLOKE) koltuk: online satışa kapalı ama acente elden satabilir.
    if (status === "BLOKE") return "bg-red-100 text-red-700 ring-1 ring-red-300 hover:bg-red-200";
    return "bg-emerald-50 text-emerald-700 hover:bg-emerald-100";
  }

  // --- Canlı doğrulama -----------------------------------------------------
  // Elden satışta hatalar ÖNCEDEN sunucuda yakalanıyordu: sunucu `?hata=` ile
  // geri yönlendiriyor, sayfa yeniden yükleniyor ve girilen bütün yolcu
  // bilgileri kayboluyordu. Artık kontrol burada yapılıyor: hatalı yolcu
  // bloğu kırmızıya döner, sebebi bloğun içinde yazar ve sayfa YENİLENMEZ.
  function rowErrors(r: PassRow): Record<string, string> {
    const e: Record<string, string> = {};
    const first = nameFieldError(r.firstName, "Ad");
    if (first) e.firstName = first;
    const last = nameFieldError(r.lastName, "Soyad");
    if (last) e.lastName = last;
    // Yurt dışı turunda pasaport da kabul edilir (müşteri formuyla aynı kural).
    const id = idFieldError(r.idNumber, tour.category === "YURT_DISI");
    if (id) e.idNumber = id;
    if (!r.gender) e.gender = "Cinsiyet seçin.";
    return e;
  }

  const rowErrorList = rows.map(rowErrors);

  // Bir satırın hatası ŞU AN görünür mü: satıra dokunulduysa ya da kaydet'e
  // basıldıysa. Yeni eklenen koltuk satırı anında kırmızı olmaz.
  function shownRowError(i: number, field: string): string | undefined {
    const err = rowErrorList[i]?.[field];
    if (!err) return undefined;
    return submitted || touched[`r_${i}_${field}`] ? err : undefined;
  }

  function shownRowErrors(i: number): string[] {
    return ["firstName", "lastName", "idNumber", "gender"]
      .map((f) => shownRowError(i, f))
      .filter((m): m is string => Boolean(m));
  }

  const contactErrors: Record<string, string> = {};
  const cName = nameFieldError(contact.name, "Ad soyad");
  if (cName) contactErrors.contactName = cName;
  const cPhone = phoneFieldError(contact.phone);
  if (cPhone) contactErrors.contactPhone = cPhone;
  // E-posta normalde isteğe bağlı; kredi kartında iyzico zorunlu tutuyor.
  const cEmail = emailFieldError(contact.email, paymentMethod === "KREDI_KARTI");
  if (cEmail) contactErrors.contactEmail = cEmail;

  const shownContactError = (key: string): string | undefined =>
    submitted || touched[key] ? contactErrors[key] : undefined;

  const hasErrors =
    count === 0 ||
    rowErrorList.some((e) => Object.keys(e).length > 0) ||
    Object.keys(contactErrors).length > 0;

  function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    if (!hasErrors) return;
    e.preventDefault();
    setSubmitted(true);
    requestAnimationFrame(() => {
      document
        .querySelector("[data-error='1']")
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
  }

  const label = "block text-xs font-medium text-slate-500";
  // Hatalı alanın kutusu: kırmızı kenar + hafif kırmızı zemin.
  const fieldCls = (err?: string) =>
    `rounded-lg border px-3 py-2 text-sm outline-none focus:border-brand ${
      err ? "border-red-400 bg-red-50 text-red-900" : "border-slate-200"
    }`;

  return (
    <form action={action} onSubmit={handleSubmit} className="space-y-6">
      <input type="hidden" name="tourId" value={tour.id} />
      <input type="hidden" name="departureId" value={departureId} />
      <input type="hidden" name="passengers" value={JSON.stringify(rows)} />
      <input type="hidden" name="seatCodes" value={JSON.stringify(seatCodes)} />
      <input type="hidden" name="quantity" value={String(count)} />
      <input type="hidden" name="totalAmount" value={String(shownTotal)} />
      <input type="hidden" name="collectedAmount" value={String(shownCollected)} />

      {/* Sefer seçimi — koltuk/kontenjan sefere göre değişir */}
      {departures.length > 1 && (
        <div className="rounded-2xl bg-white p-6 shadow-sm">
          <h2 className="mb-1 font-bold text-brand">Sefer</h2>
          <p className="mb-4 text-xs text-slate-400">
            Bu turun birden çok kalkış tarihi var. Satışın hangi sefere yazılacağını seçin.
          </p>
          <div className="flex flex-wrap gap-2">
            {departures.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => {
                  setDepartureId(d.id);
                  setRows(isKoltuk ? [] : [emptyRow()]);
                  if (!isKoltuk) setQuantity(1);
                }}
                className={`rounded-lg px-3 py-2 text-xs font-semibold transition ${
                  d.id === departureId
                    ? "bg-brand text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {new Date(d.departureDate).toLocaleString("tr-TR", {
                  timeZone: "Europe/Istanbul",
                  day: "numeric",
                  month: "long",
                  year: "numeric",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
                {d.bus && ` · ${d.bus.plate}`}
                {d.status === "KAPALI" && " · kapalı"}
                {d.isPast && " · arşiv"}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Koltuk / kontenjan seçimi */}
      <div className="rounded-2xl bg-white p-6 shadow-sm">
        <h2 className="mb-4 font-bold text-brand">
          {isKoltuk ? "Koltuk Seçimi" : "Kişi Sayısı"}
        </h2>

        {isKoltuk ? (
          <div className="space-y-2">
            {grid.map((row, ri) => (
              <div key={ri} className="flex items-center justify-center gap-1.5">
                {row.map((seat, ci) =>
                  seat.code === "aisle" ? (
                    <span key={ci} className="w-4" />
                  ) : (
                    <button
                      key={ci}
                      type="button"
                      disabled={seat.status === "SATILDI"}
                      onClick={() => toggleSeat(seat.code, seat.status)}
                      className={`h-8 w-8 rounded-md text-[10px] font-semibold transition ${seatClass(
                        seat.code,
                        seat.status
                      )}`}
                      title={seat.status === "SATILDI" ? "Dolu" : seat.code}
                    >
                      {seat.code}
                    </button>
                  )
                )}
              </div>
            ))}
            <p className="pt-2 text-center text-xs text-slate-400">
              Yeşil: boş · Turuncu: seçili · Kırmızı: kapalı (elden satılabilir) · Gri: dolu
            </p>
          </div>
        ) : (
          <div className="flex items-center gap-3">
            <input
              type="number"
              min={1}
              max={capacityLeft}
              value={quantity}
              onChange={(e) => setQty(Number(e.target.value) || 1)}
              className="w-28 rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand"
            />
            <span className="text-sm text-slate-500">
              kişi{capacityLeft != null ? ` (kalan kontenjan: ${capacityLeft})` : ""}
            </span>
          </div>
        )}
      </div>

      {/* İletişim */}
      <div className="rounded-2xl bg-white p-6 shadow-sm">
        <h2 className="mb-4 font-bold text-brand">İletişim Bilgileri</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <ContactField
            name="contactName"
            labelText="Ad Soyad *"
            label={label}
            value={contact.name}
            onChange={(v) => setContact((c) => ({ ...c, name: v }))}
            onTouch={() => markTouched("contactName")}
            error={shownContactError("contactName")}
          />
          <ContactField
            name="contactPhone"
            labelText="Telefon *"
            label={label}
            value={contact.phone}
            onChange={(v) => setContact((c) => ({ ...c, phone: v }))}
            onTouch={() => markTouched("contactPhone")}
            error={shownContactError("contactPhone")}
            placeholder="5xx xxx xx xx"
            inputMode="tel"
          />
          <ContactField
            name="contactEmail"
            labelText={
              paymentMethod === "KREDI_KARTI" ? "E-posta *" : "E-posta"
            }
            label={label}
            value={contact.email}
            onChange={(v) => setContact((c) => ({ ...c, email: v }))}
            onTouch={() => markTouched("contactEmail")}
            error={shownContactError("contactEmail")}
            type="email"
          />
        </div>
      </div>

      {/* Yolcular */}
      <div className="rounded-2xl bg-white p-6 shadow-sm">
        <h2 className="mb-4 font-bold text-brand">Yolcular ({count})</h2>
        {count === 0 ? (
          <p className="text-sm text-slate-400">
            {isKoltuk ? "Yukarıdan koltuk seçin." : "Kişi sayısı girin."}
          </p>
        ) : (
          <div className="space-y-3">
            {rows.map((r, i) => {
              const errs = shownRowErrors(i);
              const bad = errs.length > 0;
              const idMax = tour.category === "YURT_DISI" ? 15 : 11;
              return (
              <div
                key={r.seatCode ?? i}
                data-error={bad ? "1" : undefined}
                className={`grid gap-2 rounded-xl border p-3 transition sm:grid-cols-[auto_1fr_1fr_1fr_auto_auto] ${
                  bad
                    ? "border-red-300 bg-red-50/60 ring-1 ring-red-200"
                    : "border-slate-100"
                }`}
              >
                {/* Hatalı yolcu bloğunun gerekçesi — sayfa yenilenmeden. */}
                {bad && (
                  <div className="rounded-lg bg-red-100/70 px-3 py-2 text-xs text-red-800 sm:col-span-6">
                    <strong>
                      {r.seatCode ? `Koltuk ${r.seatCode}` : `${i + 1}. yolcu`}:
                    </strong>{" "}
                    {errs.join(" ")}
                  </div>
                )}
                <span className="flex items-center text-xs font-semibold text-slate-400">
                  {r.seatCode ? `Koltuk ${r.seatCode}` : `#${i + 1}`}
                </span>
                <input
                  placeholder="Ad"
                  value={r.firstName}
                  onChange={(e) => updateRow(i, { firstName: e.target.value })}
                  onBlur={() => markTouched(`r_${i}_firstName`)}
                  aria-invalid={shownRowError(i, "firstName") ? true : undefined}
                  className={fieldCls(shownRowError(i, "firstName"))}
                />
                <input
                  placeholder="Soyad"
                  value={r.lastName}
                  onChange={(e) => updateRow(i, { lastName: e.target.value })}
                  onBlur={() => markTouched(`r_${i}_lastName`)}
                  aria-invalid={shownRowError(i, "lastName") ? true : undefined}
                  className={fieldCls(shownRowError(i, "lastName"))}
                />
                <input
                  placeholder={tour.category === "YURT_DISI" ? "TC / Pasaport" : "TC Kimlik No"}
                  value={r.idNumber}
                  inputMode={tour.category === "YURT_DISI" ? "text" : "numeric"}
                  maxLength={idMax}
                  onChange={(e) => {
                    updateRow(i, { idNumber: e.target.value });
                    // 11 hane dolduğu an sonucu söyle: görevli alandan
                    // çıkmayı beklemeden yanlış TC'yi görür.
                    if (e.target.value.trim().length >= 11)
                      markTouched(`r_${i}_idNumber`);
                  }}
                  onBlur={() => markTouched(`r_${i}_idNumber`)}
                  aria-invalid={shownRowError(i, "idNumber") ? true : undefined}
                  className={fieldCls(shownRowError(i, "idNumber"))}
                />
                <select
                  value={r.gender}
                  onChange={(e) => {
                    updateRow(i, { gender: e.target.value as Gender | "" });
                    markTouched(`r_${i}_gender`);
                  }}
                  onBlur={() => markTouched(`r_${i}_gender`)}
                  aria-invalid={shownRowError(i, "gender") ? true : undefined}
                  className={`${fieldCls(shownRowError(i, "gender"))} px-2`}
                >
                  <option value="">Cinsiyet</option>
                  <option value="E">{genderLabel("E")}</option>
                  <option value="K">{genderLabel("K")}</option>
                </select>
                <input
                  type="date"
                  title="Doğum tarihi — yaş indirimi buradan hesaplanır"
                  value={r.birthDate ?? ""}
                  max={new Date().toISOString().slice(0, 10)}
                  onChange={(e) => updateRow(i, { birthDate: e.target.value })}
                  className="rounded-lg border border-slate-200 px-2 py-2 text-sm outline-none focus:border-brand"
                />

                {/* İndirimli banda denk gelen yolcuda belge onayı istenir:
                    indirim ancak yaş belgeyle doğrulanmışsa uygulanır. */}
                {(() => {
                  if (!r.birthDate) return null;
                  const band = passengerFareBand(
                    { birthDate: r.birthDate },
                    tour.departureDate,
                    Boolean(tour.hasAccommodation)
                  );
                  if (!needsIdDocument(band)) return null;
                  return (
                    <label className="flex items-center gap-2 text-xs text-slate-600 sm:col-span-6">
                      <input
                        type="checkbox"
                        checked={r.ageDocumentVerified ?? false}
                        onChange={(e) =>
                          updateRow(i, { ageDocumentVerified: e.target.checked })
                        }
                        className="h-4 w-4 rounded border-slate-300"
                      />
                      <span>
                        <strong>{fareBandLabel(band)}</strong> indirimi için yaşı
                        kimlik belgesinden doğruladım.
                        {!r.ageDocumentVerified && (
                          <span className="ml-1 text-amber-700">
                            Onaylanmazsa tam ücret uygulanır.
                          </span>
                        )}
                      </span>
                    </label>
                  );
                })()}
              </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Tutar */}
      <div className="rounded-2xl bg-white p-6 shadow-sm">
        <h2 className="mb-4 font-bold text-brand">Toplam Tutar</h2>
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="number"
            min={0}
            value={shownTotal}
            onChange={(e) => {
              setTotalTouched(true);
              setTotal(Number(e.target.value) || 0);
            }}
            className="w-40 rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand"
          />
          <span className="text-sm text-slate-500">
            Otomatik: {formatPrice(autoTotal, tour.currency)} ({count} × {formatPrice(tour.price, tour.currency)})
          </span>
          {totalTouched && (
            <button
              type="button"
              onClick={() => setTotalTouched(false)}
              className="text-xs text-brand hover:underline"
            >
              Otomatiğe dön
            </button>
          )}
        </div>

        {/* Şimdi alınan para — peşin mi, ön ödeme mi */}
        <div className="mt-5 border-t border-slate-100 pt-5">
          <h3 className="font-bold text-brand">Şimdi Alınan Tutar</h3>
          <p className="mt-0.5 mb-3 text-xs text-slate-400">
            Müşteriden şu anda aldığınız parayı girin. Toplamın tamamını aldıysanız
            dokunmanıza gerek yok. Daha azını aldıysanız rezervasyon{" "}
            <strong>açık bakiyeli</strong> kaydedilir; kalan tahsilatları rezervasyon
            sayfasından eksilte eksilte girebilirsiniz.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <input
              type="number"
              min={0}
              max={shownTotal}
              value={shownCollected}
              onChange={(e) => {
                setCollectedTouched(true);
                setCollected(Number(e.target.value) || 0);
              }}
              className="w-40 rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-brand"
            />
            <button
              type="button"
              onClick={() => setCollectedTouched(false)}
              className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200"
            >
              Tamamı ({formatPrice(shownTotal, tour.currency)})
            </button>
            {depositSuggestion > 0 && (
              <button
                type="button"
                onClick={() => {
                  setCollectedTouched(true);
                  setCollected(depositSuggestion);
                }}
                className="rounded-lg bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-200"
              >
                %{tour.depositPercent} ön ödeme ({formatPrice(depositSuggestion, tour.currency)})
              </button>
            )}
          </div>
          <div
            className={`mt-3 rounded-lg px-3 py-2 text-sm font-semibold ${
              remaining > 0
                ? "bg-red-50 text-red-700"
                : "bg-emerald-50 text-emerald-700"
            }`}
          >
            {remaining > 0 ? (
              <>
                Kalan (açık) bakiye: {formatPrice(remaining, tour.currency)}
                {balanceDue && (
                  <span className="mt-0.5 block text-xs font-normal">
                    Son ödeme tarihi {formatDate(balanceDue.toISOString())} olarak
                    kaydedilecek; bu tarihe kadar tamamlanmazsa rezervasyon otomatik
                    iptal edilir.
                  </span>
                )}
              </>
            ) : (
              <>Ödeme tamamlandı — açık bakiye yok.</>
            )}
          </div>
        </div>
      </div>

      {/* Ödeme yöntemi */}
      <div className="rounded-2xl bg-white p-6 shadow-sm">
        <h2 className="mb-1 font-bold text-brand">Ödeme Yöntemi</h2>
        <p className="mb-4 text-xs text-slate-400">
          Nakit ve havale anında “Ödendi” kaydedilir. Kredi kartında kart bilgileri sistemimize
          girilmez: iyzico’nun güvenli ödeme sayfasına yönlendirilirsiniz.
        </p>
        <div className="grid gap-3 sm:grid-cols-3">
          {(
            [
              ["NAKIT", "Nakit", "Para elden alındı"],
              ["HAVALE", "Havale / EFT", "Banka transferi alındı"],
              ["KREDI_KARTI", "Kredi Kartı", "iyzico güvenli sayfasında çekilir"],
            ] as const
          ).map(([value, title, hint]) => (
            <label
              key={value}
              className={`cursor-pointer rounded-xl border-2 p-4 transition ${
                paymentMethod === value
                  ? "border-accent bg-accent/5"
                  : "border-slate-200 hover:border-slate-300"
              }`}
            >
              <input
                type="radio"
                name="paymentMethod"
                value={value}
                checked={paymentMethod === value}
                onChange={() => setPaymentMethod(value)}
                className="sr-only"
              />
              <span className="block text-sm font-bold text-slate-800">{title}</span>
              <span className="mt-0.5 block text-xs text-slate-500">{hint}</span>
            </label>
          ))}
        </div>
        {paymentMethod === "KREDI_KARTI" && (
          <p className="mt-3 rounded-lg bg-sky-50 px-3 py-2 text-xs text-sky-800">
            Kaydedince iyzico ödeme sayfası açılır; kartı orada girin. Karttan yalnız
            yukarıda girdiğiniz <strong>{formatPrice(shownCollected, tour.currency)}</strong>{" "}
            çekilir. Ödeme tamamlanınca rezervasyon “Ödendi” olur ve müşteriye onay gider.
            İyzico için müşterinin geçerli e-posta ve cep telefonu zorunludur. Koltuklar
            ödeme için {HOLD_MINUTES} dakika kilitli kalır.
          </p>
        )}
      </div>

      {/* Rıza teyidi — KVKK ve mesafeli satış. Online satışta müşteri kendi
          işaretler; elden satışta bunu görevli teyit eder. */}
      <div className="rounded-2xl bg-white p-6 shadow-sm">
        <h2 className="mb-3 font-bold text-brand">Sözleşme Onayı</h2>
        <label className="flex items-start gap-2.5 text-sm leading-relaxed text-slate-600">
          <input
            type="checkbox"
            name="onayMesafeliSatis"
            checked={consentOk}
            onChange={(e) => setConsentOk(e.target.checked)}
            className="mt-0.5 h-4 w-4 shrink-0 cursor-pointer accent-accent"
            required
          />
          <span>
            Müşteriye <strong>Mesafeli Satış Sözleşmesi</strong>,{" "}
            <strong>İptal / İade Koşulları</strong> ve{" "}
            <strong>KVKK Aydınlatma Metni</strong> hakkında bilgi verildi; müşteri okudu ve
            onayladı.
          </span>
        </label>
        {/* Elden satışta tek kutu var; sunucu iki onay beklediği için ikincisi
            aynı teyitten türetilir. */}
        <input type="hidden" name="onayKvkk" value={consentOk ? "on" : ""} />
        <p className="mt-2 text-xs text-slate-400">
          Bu teyit, tarih ve saatiyle birlikte rezervasyon kaydına işlenir.
        </p>
      </div>

      {/* Kaydet'e basıldığında eksik kalanların özeti. Sunucuya hiç gidilmez,
          dolayısıyla girilen bilgiler kaybolmaz. */}
      {submitted && hasErrors && (
        <div className="rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <p className="font-bold">Satış kaydedilemedi — eksik/yanlış bilgi var</p>
          <ul className="mt-1.5 list-disc space-y-0.5 pl-5 text-xs">
            {count === 0 && (
              <li>{isKoltuk ? "Koltuk seçilmedi." : "Kişi sayısı girilmedi."}</li>
            )}
            {rows.map((r, i) => {
              const errs = shownRowErrors(i);
              if (errs.length === 0) return null;
              return (
                <li key={r.seatCode ?? i}>
                  <strong>
                    {r.seatCode ? `Koltuk ${r.seatCode}` : `${i + 1}. yolcu`}:
                  </strong>{" "}
                  {errs.join(" ")}
                </li>
              );
            })}
            {Object.entries(contactErrors).map(([k, v]) => (
              <li key={k}>{v}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="flex gap-3">
        <button
          disabled={count === 0 || !consentOk}
          className="rounded-lg bg-accent px-6 py-2.5 text-sm font-bold text-white hover:bg-accent-dark disabled:opacity-50"
        >
          {paymentMethod === "KREDI_KARTI"
            ? `iyzico Ödeme Sayfasına Geç (${formatPrice(shownCollected, tour.currency)})`
            : `Elden Satışı Kaydet (${formatPrice(shownCollected, tour.currency)} tahsil)`}
        </button>
        <a
          href="/admin/rezervasyonlar"
          className="rounded-lg border border-slate-200 px-6 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50"
        >
          Vazgeç
        </a>
      </div>
    </form>
  );
}

// Elden satış iletişim alanı — hatayı alanın altında, kutuyu kırmızı gösterir.
function ContactField({
  name,
  labelText,
  label,
  value,
  onChange,
  onTouch,
  error,
  placeholder,
  type = "text",
  inputMode,
}: {
  name: string;
  labelText: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  onTouch: () => void;
  error?: string;
  placeholder?: string;
  type?: string;
  inputMode?: "text" | "tel" | "email" | "numeric";
}) {
  return (
    <label className={label}>
      {labelText}
      <input
        name={name}
        type={type}
        inputMode={inputMode}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onTouch}
        aria-invalid={error ? true : undefined}
        data-error={error ? "1" : undefined}
        className={`mt-1 w-full rounded-lg border px-3 py-2 text-sm outline-none focus:border-brand ${
          error ? "border-red-400 bg-red-50 text-red-900" : "border-slate-200"
        }`}
      />
      {error && (
        <span className="mt-1 block text-xs font-medium text-red-600">⚠ {error}</span>
      )}
    </label>
  );
}
