// Rezervasyonlar & Satışlar.
//
// Liste eskiden "gelen her şeyi tarihe göre" basıyordu; birkaç yüz kayıttan
// sonra içinden kişi bulmak imkânsız hâle geliyordu. Şimdi üç şey var:
//   • Filtreler — tur, sefer, durum, ödeme yöntemi, açık bakiye ve arama
//     (müşteri adı, telefon, e-posta, YOLCU adı/TC'si, koltuk kodu).
//     Kurallar lib/booking-filters.ts'te ve testlenmiş.
//   • TURA GÖRE GRUPLAMA — tur seçili değilken kayıtlar turlarına göre
//     başlıklanır: "hangi turda kimler var" sorusu listeyi okumadan cevaplanır.
//   • Toplu seçip silme — satırları tek tek silmek kullanılamaz hâle gelmişti.
//     Silinenler Son Silinenler'e gider (25 gün).
import Link from "next/link";
import { prisma } from "@/lib/db";
import { formatPrice, formatDate } from "@/lib/tours";
import {
  PAYMENT_METHODS,
  paymentMethodLabel,
  balanceOf,
  paymentStateOf,
  PAYMENT_STATE_BADGE,
} from "@/lib/shared";
import {
  resolveBookingFilters,
  bookingWhere,
  bookingOrderBy,
  hasActiveFilters,
} from "@/lib/booking-filters";
import BulkDeleteForm, { BulkCheckbox } from "@/components/admin/BulkDeleteForm";

export const dynamic = "force-dynamic";

// Tek sayfada basılan en çok kayıt. Üstü filtreyle daraltılır — 2000 satırlık
// bir tabloyu tarayıcıya yüklemek listeyi yine kullanılamaz yapardı.
const LIST_LIMIT = 300;

const statusStyle: Record<string, string> = {
  ODENDI: "bg-emerald-50 text-emerald-700",
  BEKLIYOR: "bg-amber-50 text-amber-700",
  IPTAL: "bg-red-50 text-red-600",
  SURE_DOLDU: "bg-slate-100 text-slate-500",
};
const statusLabel: Record<string, string> = {
  ODENDI: "Ödendi",
  BEKLIYOR: "Bekliyor",
  IPTAL: "İptal",
  SURE_DOLDU: "Süre Doldu",
};

// Yaş onayı bekleyen (çocuk/bebek, onaylanmamış) yolcu sayısı.
function pendingAgeCount(
  passengers: { ageBand: string | null; ageVerified: boolean }[]
): number {
  return passengers.filter(
    (p) => p.ageBand && p.ageBand !== "ADULT" && !p.ageVerified
  ).length;
}

export default async function AdminBookings({
  searchParams,
}: {
  searchParams: Promise<{
    tur?: string;
    sefer?: string;
    durum?: string;
    odeme?: string;
    tahsilat?: string;
    q?: string;
    sirala?: string;
  }>;
}) {
  const params = await searchParams;
  const filters = resolveBookingFilters(params);
  const where = bookingWhere(filters);

  const [total, bookings, tours] = await Promise.all([
    prisma.booking.count({ where }),
    prisma.booking.findMany({
      where,
      orderBy: bookingOrderBy(filters.sort),
      take: LIST_LIMIT,
      include: {
        tour: { select: { id: true, title: true, currency: true, bookingType: true } },
        departure: { select: { id: true, departureDate: true } },
        passengers: {
          select: {
            seatCode: true,
            firstName: true,
            lastName: true,
            ageBand: true,
            ageVerified: true,
          },
        },
      },
    }),
    // Filtre açılır listesi: hangi turda rezervasyon var? Boş turları
    // listelemek seçiciyi gereksiz uzatıyor.
    prisma.tour.findMany({
      where: { bookings: { some: {} } },
      orderBy: { departureDate: "desc" },
      select: {
        id: true,
        title: true,
        departureDate: true,
        _count: { select: { bookings: true } },
        departures: {
          orderBy: { departureDate: "asc" },
          select: { id: true, departureDate: true },
        },
      },
    }),
  ]);

  // Seçili turun seferleri — sefer seçicisi yalnız o turda anlamlı.
  const selectedTour = filters.tourId
    ? tours.find((t) => t.id === filters.tourId)
    : undefined;

  // Tura göre gruplama: tur seçiliyken gruplamanın anlamı yok (tek grup olur).
  const grouped = !filters.tourId;
  const groups = new Map<string, { title: string; rows: typeof bookings }>();
  if (grouped) {
    for (const b of bookings) {
      const g = groups.get(b.tour.id) ?? { title: b.tour.title, rows: [] };
      g.rows.push(b);
      groups.set(b.tour.id, g);
    }
  }

  // Özet: filtrelenmiş kümenin tutarı ve açık bakiyesi.
  const toplamTutar = bookings.reduce((t, b) => t + b.totalAmount, 0);
  const acikBakiye = bookings.reduce(
    (t, b) =>
      b.status === "IPTAL" || b.status === "SURE_DOLDU"
        ? t
        : t + balanceOf(b.totalAmount, b.paidAmount),
    0
  );

  const select =
    "rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-sm outline-none focus:border-brand";

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-brand">Rezervasyonlar & Satışlar</h1>
          <p className="mt-1 text-sm text-slate-500">
            Tura göre gruplanmış kayıtlar. Yukarıdan filtreleyin, satırları
            seçip toplu silin — silinenler <strong>Son Silinenler</strong>&apos;e
            gider.
          </p>
        </div>
        <Link
          href="/admin/rezervasyonlar/yeni"
          className="rounded-lg bg-accent px-4 py-2.5 text-sm font-bold text-white hover:bg-accent-dark"
        >
          + Elden Satış Ekle
        </Link>
      </div>

      {/* Filtreler — düz GET formu: bağlantı paylaşılabilir ve geri tuşu çalışır. */}
      <form className="mt-6 rounded-2xl bg-white p-4 shadow-sm">
        <div className="flex flex-wrap items-end gap-2">
          <label className="block text-xs font-medium text-slate-500">
            Ara
            <input
              name="q"
              defaultValue={filters.q}
              placeholder="İsim, telefon, TC, koltuk…"
              className={`${select} mt-1 w-56`}
            />
          </label>

          <label className="block text-xs font-medium text-slate-500">
            Tur
            <select name="tur" defaultValue={filters.tourId ?? ""} className={`${select} mt-1 max-w-[16rem]`}>
              <option value="">Tüm turlar</option>
              {tours.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} ({t._count.bookings})
                </option>
              ))}
            </select>
          </label>

          {/* Sefer seçimi yalnız bir tur seçiliyken anlamlı: aksi halde
              yüzlerce seferi tek listede göstermek gerekirdi. */}
          {selectedTour && selectedTour.departures.length > 1 && (
            <label className="block text-xs font-medium text-slate-500">
              Sefer
              <select
                name="sefer"
                defaultValue={filters.departureId ?? ""}
                className={`${select} mt-1`}
              >
                <option value="">Tüm seferler</option>
                {selectedTour.departures.map((d) => (
                  <option key={d.id} value={d.id}>
                    {formatDate(d.departureDate.toISOString())}
                  </option>
                ))}
              </select>
            </label>
          )}

          <label className="block text-xs font-medium text-slate-500">
            Durum
            <select name="durum" defaultValue={filters.status ?? ""} className={`${select} mt-1`}>
              <option value="">Tümü</option>
              {Object.entries(statusLabel).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-500">
            Ödeme
            <select name="odeme" defaultValue={filters.paymentMethod ?? ""} className={`${select} mt-1`}>
              <option value="">Tümü</option>
              {Object.keys(PAYMENT_METHODS).map((m) => (
                <option key={m} value={m}>
                  {paymentMethodLabel(m)}
                </option>
              ))}
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-500">
            Tahsilat
            <select name="tahsilat" defaultValue={filters.balance ?? ""} className={`${select} mt-1`}>
              <option value="">Tümü</option>
              <option value="ACIK">Açık bakiyeli</option>
              <option value="TAMAM">Ödemesi tamam</option>
            </select>
          </label>

          <label className="block text-xs font-medium text-slate-500">
            Sırala
            <select name="sirala" defaultValue={filters.sort} className={`${select} mt-1`}>
              <option value="YENI">En yeni</option>
              <option value="ESKI">En eski</option>
              <option value="KALKIS">Kalkış tarihi</option>
              <option value="TUTAR">Tutar (yüksek)</option>
            </select>
          </label>

          <button className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:opacity-90">
            Filtrele
          </button>
          {hasActiveFilters(filters) && (
            <Link
              href="/admin/rezervasyonlar"
              className="px-2 py-2 text-xs font-medium text-slate-500 hover:text-brand"
            >
              Temizle
            </Link>
          )}
        </div>

        <div className="mt-3 flex flex-wrap gap-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
          <span>
            <strong className="text-brand">{total}</strong> kayıt
            {total > LIST_LIMIT && ` — ilk ${LIST_LIMIT} tanesi listelenir`}
          </span>
          <span>
            Toplam tutar:{" "}
            <strong className="text-brand">
              {toplamTutar.toLocaleString("tr-TR")} ₺
            </strong>
          </span>
          {acikBakiye > 0 && (
            <span className="font-semibold text-red-700">
              Açık bakiye: {acikBakiye.toLocaleString("tr-TR")} ₺
            </span>
          )}
        </div>
      </form>

      {bookings.length === 0 ? (
        <div className="mt-6 rounded-2xl border border-dashed border-slate-200 bg-white p-10 text-center">
          <p className="text-sm text-slate-500">
            {hasActiveFilters(filters)
              ? "Bu filtrelerle eşleşen rezervasyon yok. Filtreleri temizleyip tekrar deneyin."
              : "Henüz rezervasyon yok."}
          </p>
        </div>
      ) : (
        <div className="mt-6">
          <BulkDeleteForm model="Booking" itemLabel="rezervasyonu" total={bookings.length}>
            {grouped ? (
              <div className="space-y-5">
                {[...groups.entries()].map(([tourId, group]) => (
                  <section
                    key={tourId}
                    className="overflow-hidden rounded-2xl bg-white shadow-sm"
                  >
                    <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50 px-4 py-3">
                      <h2 className="font-bold text-brand">{group.title}</h2>
                      <span className="flex items-center gap-3 text-xs text-slate-500">
                        <span>{group.rows.length} kayıt</span>
                        <span>
                          {group.rows
                            .reduce((t, b) => t + b.totalAmount, 0)
                            .toLocaleString("tr-TR")}{" "}
                          ₺
                        </span>
                        <Link
                          href={`/admin/rezervasyonlar?tur=${tourId}`}
                          className="font-semibold text-brand hover:underline"
                        >
                          Yalnız bu tur
                        </Link>
                      </span>
                    </header>
                    <BookingTable rows={group.rows} showTour={false} />
                  </section>
                ))}
              </div>
            ) : (
              <div className="overflow-hidden rounded-2xl bg-white shadow-sm">
                <BookingTable rows={bookings} showTour={false} />
              </div>
            )}
          </BulkDeleteForm>
        </div>
      )}
    </div>
  );
}

// Tablonun beklediği satır — yukarıdaki sorgunun seçtiği alanlar.
interface Row {
  id: string;
  status: string;
  totalAmount: number;
  paidAmount: number;
  quantity: number;
  contactName: string;
  contactPhone: string;
  paymentMethod: string;
  createdAt: Date;
  balanceDueAt: Date | null;
  tour: { id: string; title: string; currency: string; bookingType: string };
  departure: { id: string; departureDate: Date } | null;
  passengers: {
    seatCode: string | null;
    firstName: string;
    lastName: string;
    ageBand: string | null;
    ageVerified: boolean;
  }[];
}

function BookingTable({ rows, showTour }: { rows: Row[]; showTour: boolean }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[820px] text-sm">
        <thead className="bg-slate-50 text-left text-xs uppercase text-slate-400">
          <tr>
            <th className="w-10 px-4 py-3" />
            <th className="px-4 py-3">Müşteri</th>
            {showTour && <th className="px-4 py-3">Tur</th>}
            <th className="px-4 py-3">Kalkış</th>
            <th className="px-4 py-3">Yolcular</th>
            <th className="px-4 py-3">Tutar</th>
            <th className="px-4 py-3">Tahsilat</th>
            <th className="px-4 py-3">Durum</th>
            <th className="px-4 py-3">Ödeme</th>
            <th className="px-4 py-3 text-right">Detay</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((b) => (
            <tr key={b.id} className="align-top hover:bg-slate-50">
              <td className="px-4 py-3">
                <BulkCheckbox id={b.id} />
              </td>
              <td className="px-4 py-3">
                <p className="font-medium text-slate-800">{b.contactName}</p>
                <p className="text-xs text-slate-400">{b.contactPhone}</p>
                <p className="text-xs text-slate-400">
                  {formatDate(b.createdAt.toISOString())} kaydı
                </p>
              </td>
              {showTour && <td className="px-4 py-3 text-slate-600">{b.tour.title}</td>}
              <td className="px-4 py-3 text-xs text-slate-500">
                {b.departure
                  ? formatDate(b.departure.departureDate.toISOString())
                  : "—"}
              </td>
              {/* Yolcular doğrudan satırda: "turda kimler var" sorusu için
                  her kaydı açmak gerekmesin. */}
              <td className="px-4 py-3 text-xs text-slate-600">
                {b.tour.bookingType === "KOLTUK" ? (
                  b.passengers.length === 0 ? (
                    "—"
                  ) : (
                    <ul className="space-y-0.5">
                      {b.passengers.map((p, i) => (
                        <li key={i}>
                          {p.seatCode && (
                            <span className="mr-1 rounded bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-600">
                              {p.seatCode}
                            </span>
                          )}
                          {p.firstName} {p.lastName}
                        </li>
                      ))}
                    </ul>
                  )
                ) : (
                  `${b.quantity} kişi`
                )}
              </td>
              <td className="px-4 py-3 font-semibold text-accent">
                {formatPrice(b.totalAmount, b.tour.currency)}
              </td>
              {/* Tahsilat: ödeme tamamlandıysa yeşil, açık bakiye varsa
                  kırmızı — görevli listeye bakınca eksik parayı görsün. */}
              <td className="px-4 py-3">
                {b.status === "IPTAL" || b.status === "SURE_DOLDU" ? (
                  <span className="text-xs text-slate-400">—</span>
                ) : (
                  <>
                    <span
                      className={`rounded-full px-2 py-1 text-xs font-semibold ${
                        PAYMENT_STATE_BADGE[
                          paymentStateOf(b.totalAmount, b.paidAmount)
                        ]
                      }`}
                    >
                      {formatPrice(b.paidAmount, b.tour.currency)} ödendi
                    </span>
                    {balanceOf(b.totalAmount, b.paidAmount) > 0 && (
                      <span className="mt-1 block text-xs font-semibold text-red-700">
                        Kalan:{" "}
                        {formatPrice(
                          balanceOf(b.totalAmount, b.paidAmount),
                          b.tour.currency
                        )}
                        {b.balanceDueAt && (
                          <span className="block font-normal text-slate-400">
                            son ödeme {formatDate(b.balanceDueAt.toISOString())}
                            {b.balanceDueAt < new Date() ? " · SÜRESİ GEÇTİ" : ""}
                          </span>
                        )}
                      </span>
                    )}
                  </>
                )}
              </td>
              <td className="px-4 py-3">
                <span
                  className={`rounded-full px-2 py-1 text-xs font-semibold ${
                    statusStyle[b.status] ?? "bg-slate-100 text-slate-500"
                  }`}
                >
                  {statusLabel[b.status] ?? b.status}
                </span>
                {/* Çocuk/bebek yaşı onay bekliyorsa listede de görünsün. */}
                {pendingAgeCount(b.passengers) > 0 && (
                  <span className="mt-1 block rounded-full bg-amber-50 px-2 py-1 text-xs font-semibold text-amber-800">
                    ⚠ {pendingAgeCount(b.passengers)} yaş onayı bekliyor
                  </span>
                )}
              </td>
              <td className="px-4 py-3">
                <span
                  className={`rounded-full px-2 py-1 text-xs font-semibold ${
                    PAYMENT_METHODS[b.paymentMethod as keyof typeof PAYMENT_METHODS]
                      ?.badge ?? "bg-slate-100 text-slate-500"
                  }`}
                >
                  {paymentMethodLabel(b.paymentMethod)}
                </span>
              </td>
              <td className="px-4 py-3 text-right">
                <Link
                  href={`/admin/rezervasyonlar/${b.id}`}
                  className="rounded-md px-3 py-1.5 text-xs font-semibold text-brand hover:bg-slate-100"
                >
                  Görüntüle
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
