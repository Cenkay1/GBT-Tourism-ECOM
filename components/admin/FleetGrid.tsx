"use client";

// Araç takvimi ızgarası — yatayda ARAÇLAR, dikeyde TARİHLER.
//
// Hücreye tıklanınca küçük bir düzenleyici açılır: durum seçilir, şoför ve
// not yazılır, kaydedilir. Kaydedilen hücre sunucu yanıtı beklenmeden boyanır
// (iyimser güncelleme) — görevli bir ayın 31 hücresini doldururken her
// tıklamada sayfanın yenilenmesini beklemesin.
//
// Takvim yalnız ELLE doldurulur; sistemdeki turlar buraya işlenmez.
import { useMemo, useOptimistic, useState, useTransition } from "react";
import { setBusDayAction } from "@/lib/fleet-calendar-actions";
import {
  FLEET_STATUSES,
  MANUAL_STATUSES,
  dayLabel,
  isWeekend,
  type FleetStatus,
} from "@/lib/fleet-calendar-shared";

export interface GridBus {
  id: string;
  name: string;
  plate: string;
  seatCount: number;
  active: boolean;
}

export interface GridCell {
  status: FleetStatus;
  driver: string;
  note: string;
}

const EMPTY: GridCell = { status: "MUSAIT", driver: "", note: "" };

export default function FleetGrid({
  buses,
  days,
  cells,
  today,
}: {
  buses: GridBus[];
  days: string[];
  cells: Record<string, Record<string, GridCell>>;
  today: string;
}) {
  const [edit, setEdit] = useState<{ busId: string; day: string } | null>(null);
  const [error, setError] = useState("");
  const [, startTransition] = useTransition();

  // İyimser durum — anahtar "busId|day".
  const [patches, addPatch] = useOptimistic<
    Record<string, GridCell>,
    { key: string; cell: GridCell }
  >({}, (prev, next) => ({ ...prev, [next.key]: next.cell }));

  const cellOf = (busId: string, day: string): GridCell =>
    patches[`${busId}|${day}`] ?? cells[busId]?.[day] ?? EMPTY;

  // Araç başına dolu gün sayısı — kolon başlığında özet.
  const busyCount = useMemo(() => {
    const out: Record<string, number> = {};
    for (const bus of buses) {
      out[bus.id] = days.filter((d) => cellOf(bus.id, d).status !== "MUSAIT").length;
    }
    return out;
  }, [buses, days, cells, patches]); // eslint-disable-line react-hooks/exhaustive-deps

  function save(busId: string, day: string, cell: GridCell) {
    setError("");
    setEdit(null);
    startTransition(async () => {
      addPatch({ key: `${busId}|${day}`, cell });
      const res = await setBusDayAction({ busId, day, ...cell });
      if (!res.ok) setError(res.error ?? "Kaydedilemedi.");
    });
  }

  if (buses.length === 0) {
    return (
      <p className="rounded-2xl bg-white px-4 py-10 text-center text-sm text-slate-400 shadow-sm">
        Henüz araç tanımlı değil. <strong>Otobüslerim</strong> sekmesinden araç
        ekleyin; takvim buraya kendiliğinden gelir.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {error && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-700">
          ⚠ {error}
        </p>
      )}

      {/* Izgara: tarih kolonu ve araç başlıkları yapışkan — 31 satır × 8 araç
          kaydırılırken hangi gün/araç olduğu görünmeye devam etsin. */}
      <div className="max-h-[75vh] overflow-auto rounded-2xl bg-white shadow-sm ring-1 ring-black/5">
        <table className="w-full border-separate border-spacing-0 text-sm">
          <thead>
            <tr>
              <th className="sticky left-0 top-0 z-30 border-b border-r border-slate-200 bg-slate-50 px-3 py-2 text-left text-xs font-semibold uppercase text-slate-500">
                Tarih
              </th>
              {buses.map((bus) => (
                <th
                  key={bus.id}
                  className="sticky top-0 z-20 min-w-[8rem] border-b border-r border-slate-200 bg-slate-50 px-2 py-2 text-center"
                >
                  <span className="block truncate text-xs font-bold text-brand">
                    {bus.plate}
                  </span>
                  <span className="block truncate text-[11px] font-normal text-slate-400">
                    {bus.seatCount} koltuk
                    {!bus.active && " · pasif"}
                  </span>
                  <span className="mt-0.5 block text-[10px] text-slate-400">
                    {busyCount[bus.id]}/{days.length} gün dolu
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {days.map((day) => {
              const weekend = isWeekend(day);
              const isToday = day === today;
              return (
                <tr key={day}>
                  <th
                    scope="row"
                    className={`sticky left-0 z-10 whitespace-nowrap border-b border-r border-slate-200 px-3 py-1.5 text-left text-xs font-medium ${
                      isToday
                        ? "bg-accent/10 text-accent"
                        : weekend
                          ? "bg-slate-100 text-slate-500"
                          : "bg-white text-slate-600"
                    }`}
                  >
                    {dayLabel(day)}
                    {isToday && " ·"}
                  </th>
                  {buses.map((bus) => {
                    const cell = cellOf(bus.id, day);
                    const def = FLEET_STATUSES[cell.status];
                    const open = edit?.busId === bus.id && edit?.day === day;
                    const filled = cell.status !== "MUSAIT";
                    return (
                      <td
                        key={bus.id}
                        className={`relative border-b border-r border-slate-200 p-0 ${
                          weekend && !filled ? "bg-slate-50" : ""
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setEdit(open ? null : { busId: bus.id, day })}
                          title={cellTitle(cell)}
                          className={`h-full min-h-[2.25rem] w-full px-1.5 py-1 text-left text-[11px] leading-tight transition ${def.cell}`}
                        >
                          <span className="flex items-center gap-1">
                            {filled && (
                              <span
                                aria-hidden
                                className={`h-1.5 w-1.5 shrink-0 rounded-full ${def.dot}`}
                              />
                            )}
                            <span className="truncate font-semibold">{def.short}</span>
                          </span>
                          {/* Şoför ve not: hücrede okunur kalsın diye şoför
                              öne alınır (takvimin asıl sorusu "kim sürüyor"). */}
                          {cell.driver && (
                            <span className="block truncate text-[10px] font-medium opacity-90">
                              🚍 {cell.driver}
                            </span>
                          )}
                          {cell.note && (
                            <span className="block truncate text-[10px] opacity-70">
                              {cell.note}
                            </span>
                          )}
                        </button>

                        {open && (
                          <CellEditor
                            cell={cell}
                            busLabel={`${bus.plate} · ${dayLabel(day)}`}
                            onClose={() => setEdit(null)}
                            onSave={(next) => save(bus.id, day, next)}
                          />
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Renk anahtarı */}
      <div className="flex flex-wrap gap-3 text-xs text-slate-500">
        {MANUAL_STATUSES.map((s) => (
          <span key={s} className="flex items-center gap-1.5">
            <span
              className={`h-4 w-4 rounded border border-slate-200 ${FLEET_STATUSES[s].cell}`}
            />
            {FLEET_STATUSES[s].label}
          </span>
        ))}
      </div>
    </div>
  );
}

function cellTitle(cell: GridCell): string {
  const parts = [FLEET_STATUSES[cell.status].label];
  if (cell.driver) parts.push(`Şoför: ${cell.driver}`);
  if (cell.note) parts.push(`Not: ${cell.note}`);
  return parts.join(" — ");
}

// Hücre düzenleyici — durum listesi + şoför + not.
function CellEditor({
  cell,
  busLabel,
  onClose,
  onSave,
}: {
  cell: GridCell;
  busLabel: string;
  onClose: () => void;
  onSave: (cell: GridCell) => void;
}) {
  const [driver, setDriver] = useState(cell.driver);
  const [note, setNote] = useState(cell.note);
  const field =
    "mt-1 w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs outline-none focus:border-brand";

  return (
    <>
      {/* Dışa tıklayınca kapat */}
      <span className="fixed inset-0 z-40 cursor-default" onClick={onClose} aria-hidden />
      <div className="absolute left-0 top-full z-50 mt-1 w-56 rounded-xl bg-white p-3 text-left shadow-xl ring-1 ring-black/10">
        <p className="truncate text-xs font-bold text-brand">{busLabel}</p>

        <div className="mt-2 grid gap-1">
          {MANUAL_STATUSES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => onSave({ status: s, driver, note })}
              className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs font-medium transition ${
                cell.status === s ? "bg-brand text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${FLEET_STATUSES[s].dot}`}
                aria-hidden
              />
              {FLEET_STATUSES[s].label}
            </button>
          ))}
        </div>

        <label className="mt-2 block text-[11px] font-medium text-slate-500">
          Şoför
          <input
            value={driver}
            onChange={(e) => setDriver(e.target.value)}
            maxLength={200}
            placeholder="Şoför adı"
            className={field}
          />
        </label>

        <label className="mt-2 block text-[11px] font-medium text-slate-500">
          Not
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={200}
            placeholder="Kim için, hangi iş…"
            className={field}
          />
        </label>

        <div className="mt-2 flex items-center justify-between">
          <button
            type="button"
            onClick={() => onSave({ status: cell.status, driver, note })}
            className="rounded-lg bg-accent px-3 py-1.5 text-xs font-bold text-white transition hover:bg-accent-dark"
          >
            Kaydet
          </button>
          <button
            type="button"
            onClick={onClose}
            className="text-[11px] text-slate-400 hover:text-slate-600"
          >
            Kapat
          </button>
        </div>
        {/* Boşaltma yolu açıkça yazılı: "Müsait" + boş alanlar hücreyi siler. */}
        <p className="mt-2 text-[10px] leading-snug text-slate-400">
          Hücreyi boşaltmak için <strong>Müsait</strong> seçin ve şoför/not
          alanlarını temizleyin.
        </p>
      </div>
    </>
  );
}
