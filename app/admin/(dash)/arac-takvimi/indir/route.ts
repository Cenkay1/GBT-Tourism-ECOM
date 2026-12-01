import * as XLSX from "xlsx";
import { getSessionEmail } from "@/lib/auth";
import { getFleetCalendar } from "@/lib/fleet-calendar";
import {
  dayLabel,
  periodLabel,
  resolvePeriod,
  FLEET_STATUSES,
} from "@/lib/fleet-calendar-shared";

// Araç takvimini Excel olarak indirir: yatayda ARAÇLAR, dikeyde TARİHLER —
// ekrandaki ızgaranın birebir karşılığı.
//
// Sorgu parametreleri sayfayla aynı: ?yil=&ay=&gorunum=ay|yil
//
// Her araç için İKİ kolon çıkar: durum/not ve şoför. Dosya elden
// paylaşıldığında (şoför, ortak) o günün kime ait olduğu da okunabilsin.
export async function GET(req: Request) {
  const email = await getSessionEmail();
  if (!email) return new Response("Yetkisiz", { status: 401 });

  const url = new URL(req.url);
  const period = resolvePeriod(
    {
      yil: url.searchParams.get("yil") ?? undefined,
      ay: url.searchParams.get("ay") ?? undefined,
      gorunum: url.searchParams.get("gorunum") ?? undefined,
    },
    new Date()
  );

  const calendar = await getFleetCalendar(period);

  // Araç başına iki kolon: "<plaka>" (durum + not) ve "<plaka> şoför".
  // Aynı plakadan iki kolon olduğu için başlıklar benzersiz tutuluyor —
  // json_to_sheet anahtarı kolon adı olarak kullanıyor.
  const durumKey = (plate: string) => plate;
  const soforKey = (plate: string) => `${plate} — şoför`;

  const rows = calendar.days.map((day) => {
    const row: Record<string, string> = { Tarih: dayLabel(day) };
    for (const bus of calendar.buses) {
      const cell = calendar.cells[bus.id]?.[day];
      row[durumKey(bus.plate)] = cell ? describe(cell) : "";
      row[soforKey(bus.plate)] = cell?.driver ?? "";
    }
    return row;
  });

  // Kayıt yoksa bile başlıklı tablo çıksın (lib'deki yolcu listesiyle aynı
  // gerekçe: boş dosya indiren görevli neyin eksik olduğunu anlayamaz).
  if (rows.length === 0) {
    const bos: Record<string, string> = { Tarih: "Kayıt yok" };
    for (const bus of calendar.buses) {
      bos[durumKey(bus.plate)] = "";
      bos[soforKey(bus.plate)] = "";
    }
    rows.push(bos);
  }

  const header = [
    "Tarih",
    ...calendar.buses.flatMap((b) => [durumKey(b.plate), soforKey(b.plate)]),
  ];
  const ws = XLSX.utils.json_to_sheet(rows, { header });
  ws["!cols"] = [
    { wch: 18 },
    ...calendar.buses.flatMap(() => [{ wch: 24 }, { wch: 18 }]),
  ];
  // Tarih kolonu ve başlık satırı dondurulur: 365 satırlık yıl tablosunda
  // kaydırırken hangi araca baktığı görünsün.
  ws["!freeze"] = { xSplit: "1", ySplit: "1" };

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Arac Takvimi");
  const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;

  // Dosya adı: HTTP başlıkları yalnız ASCII taşır — "Mayıs" gibi bir ad
  // doğrudan yazılırsa yanıt oluşturulurken patlar (ByteString hatası). Bu
  // yüzden ASCII ad (yıl-ay) ile birlikte okunur Türkçe ad RFC 5987
  // biçiminde (filename*) veriliyor; tarayıcılar ikincisini tercih eder.
  const asciiAd =
    period.view === "YIL"
      ? `arac-takvimi-${period.year}.xlsx`
      : `arac-takvimi-${period.year}-${String(period.month).padStart(2, "0")}.xlsx`;
  const okunurAd = `Arac Takvimi ${periodLabel(period)}.xlsx`;

  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition":
        `attachment; filename="${asciiAd}"; ` +
        `filename*=UTF-8''${encodeURIComponent(okunurAd)}`,
    },
  });
}

function describe(cell: { status: string; note: string }): string {
  const parts: string[] = [];
  const label = FLEET_STATUSES[cell.status as "MUSAIT"]?.label ?? cell.status;
  if (cell.status !== "MUSAIT") parts.push(label);
  if (cell.note) parts.push(`(${cell.note})`);
  return parts.join(" — ");
}
