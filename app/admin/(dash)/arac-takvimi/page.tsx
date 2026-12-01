// Araç takvimi — hangi araç hangi gün dolu (yatayda araçlar, dikeyde tarihler).
//
// Doluluk iki kaynaktan: sistemdeki seferler (otomatik) ve acentenin elle
// girdiği planlar — özel kiralama, bakım, tutuldu. Ayrıntılar
// lib/fleet-calendar.ts başında.
import Link from "next/link";
import { getFleetCalendar } from "@/lib/fleet-calendar";
import {
  dayKeyOf,
  periodLabel,
  periodQuery,
  resolvePeriod,
  shiftPeriod,
  MONTH_NAMES,
  daysInMonth,
} from "@/lib/fleet-calendar-shared";
import FleetGrid from "@/components/admin/FleetGrid";
import FleetRangeForm from "@/components/admin/FleetRangeForm";

export const dynamic = "force-dynamic";

export default async function FleetCalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ yil?: string; ay?: string; gorunum?: string }>;
}) {
  const params = await searchParams;
  const now = new Date();
  const period = resolvePeriod(params, now);
  const calendar = await getFleetCalendar(period);

  const prev = shiftPeriod(period, -1);
  const next = shiftPeriod(period, 1);
  const today = dayKeyOf(now);

  // Toplu doldurma formunun varsayılan aralığı: görüntülenen ayın tamamı.
  const ayIlk = `${period.year}-${String(period.month).padStart(2, "0")}-01`;
  const aySon = `${period.year}-${String(period.month).padStart(2, "0")}-${String(
    daysInMonth(period.year, period.month)
  ).padStart(2, "0")}`;

  // Dönem özeti: kaç araç-gün dolu, kaç hücrede şoför yazılı.
  let doluHucre = 0;
  let soforluHucre = 0;
  for (const perBus of Object.values(calendar.cells)) {
    for (const cell of Object.values(perBus)) {
      if (cell.status !== "MUSAIT") doluHucre++;
      if (cell.driver) soforluHucre++;
    }
  }
  const toplamHucre = calendar.buses.length * calendar.days.length;

  const indirQuery = new URLSearchParams(periodQuery(period)).toString();

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-brand">Araç Takvimi</h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500">
            Yatayda araçlarınız, dikeyde tarihler. Hücreye tıklayıp durumu
            (dolu, özel kiralama, bakım, tutuldu), <strong>şoförü</strong> ve
            notu siz girersiniz — turlar buraya otomatik işlenmez. Excel olarak
            da indirebilirsiniz.
          </p>
        </div>
        <a
          href={`/admin/arac-takvimi/indir?${indirQuery}`}
          className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:opacity-90"
        >
          Excel indir
        </a>
      </div>

      {/* Dönem seçimi */}
      <div className="mt-6 flex flex-wrap items-center gap-2">
        <Link
          href={`/admin/arac-takvimi?${periodQuery(prev)}`}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-brand transition hover:bg-slate-50"
        >
          ← Önceki
        </Link>
        <span className="rounded-lg bg-white px-4 py-2 text-sm font-bold text-brand shadow-sm">
          {periodLabel(period)}
        </span>
        <Link
          href={`/admin/arac-takvimi?${periodQuery(next)}`}
          className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-semibold text-brand transition hover:bg-slate-50"
        >
          Sonraki →
        </Link>

        <span className="mx-1 h-6 w-px bg-slate-200" />

        {/* Ay / yıl görünümü */}
        {(
          [
            ["AY", "Ay"],
            ["YIL", "Yıl"],
          ] as const
        ).map(([v, lbl]) => (
          <Link
            key={v}
            href={`/admin/arac-takvimi?${periodQuery({ ...period, view: v })}`}
            className={`rounded-lg px-3 py-2 text-sm font-semibold transition ${
              period.view === v
                ? "bg-brand text-white"
                : "border border-slate-200 bg-white text-brand hover:bg-slate-50"
            }`}
          >
            {lbl}
          </Link>
        ))}

        <span className="mx-1 h-6 w-px bg-slate-200" />

        {/* Ay atlama — yıl görünümünde gereksiz */}
        {period.view === "AY" && (
          <form className="flex items-center gap-2">
            <input type="hidden" name="gorunum" value="ay" />
            <select
              name="ay"
              defaultValue={String(period.month)}
              className="rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm outline-none focus:border-brand"
            >
              {MONTH_NAMES.map((name, i) => (
                <option key={name} value={i + 1}>
                  {name}
                </option>
              ))}
            </select>
            <input
              name="yil"
              type="number"
              min={2020}
              max={2100}
              defaultValue={period.year}
              className="w-24 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm outline-none focus:border-brand"
            />
            <button className="rounded-lg bg-slate-100 px-3 py-2 text-sm font-semibold text-slate-600 transition hover:bg-slate-200">
              Git
            </button>
          </form>
        )}

        <Link
          href="/admin/arac-takvimi"
          className="text-xs font-medium text-slate-500 hover:text-brand"
        >
          Bugüne dön
        </Link>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <Stat
          label="Araç"
          value={`${calendar.buses.length} adet`}
          detail={`${calendar.days.length} günlük dönem`}
        />
        <Stat
          label="Dolu Araç-Gün"
          value={`${doluHucre}`}
          detail={
            toplamHucre > 0
              ? `${Math.round((doluHucre / toplamHucre) * 100)}% doluluk`
              : "—"
          }
        />
        <Stat
          label="Şoför Atanmış"
          value={`${soforluHucre}`}
          detail="araç-gün"
        />
      </div>

      <div className="mt-6">
        <FleetRangeForm
          buses={calendar.buses.map((b) => ({
            id: b.id,
            plate: b.plate,
            active: b.active,
          }))}
          defaultFrom={ayIlk}
          defaultTo={aySon}
        />
      </div>

      <div className="mt-6">
        <FleetGrid
          buses={calendar.buses}
          days={calendar.days}
          cells={calendar.cells}
          today={today}
        />
      </div>
    </div>
  );
}

function Stat({
  label,
  value,
  detail,
}: {
  label: string;
  value: string;
  detail: string;
}) {
  return (
    <div className="rounded-2xl bg-white p-4 shadow-sm">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-extrabold text-brand">{value}</p>
      <p className="mt-0.5 text-xs text-slate-400">{detail}</p>
    </div>
  );
}
