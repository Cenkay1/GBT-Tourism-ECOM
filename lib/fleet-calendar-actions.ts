"use server";

// Araç takvimi server action'ları.
//
// İş mantığı lib/fleet-calendar.ts'te; burada yalnız yetki kontrolü, form
// okuma ve önbellek tazeleme var (lib/seat-board-actions.ts deseni).
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getSessionEmail } from "@/lib/auth";
import { setBusDayPlan, setBusDayRange } from "@/lib/fleet-calendar";
import type { FormState } from "@/lib/form-state";

async function requireAdmin() {
  const email = await getSessionEmail();
  if (!email) redirect("/admin/login");
}

function s(fd: FormData, k: string): string {
  return (fd.get(k) as string | null)?.trim() ?? "";
}

// Tek hücre. Izgaradan doğrudan çağrılıyor (form değil) — bu yüzden
// FormState değil düz bir sonuç döner.
export async function setBusDayAction(input: {
  busId: string;
  day: string;
  status: string;
  driver?: string;
  note: string;
}): Promise<{ ok: boolean; error?: string }> {
  await requireAdmin();
  const res = await setBusDayPlan(input);
  revalidatePath("/admin/arac-takvimi");
  if (!res.ok) return { ok: false, error: res.error };
  return { ok: true };
}

// Tarih aralığı formu ("12-18 Mayıs özel kiralama").
export async function setBusRangeAction(
  _prev: FormState,
  fd: FormData
): Promise<FormState> {
  await requireAdmin();
  const res = await setBusDayRange({
    busId: s(fd, "busId"),
    from: s(fd, "from"),
    to: s(fd, "to"),
    status: s(fd, "status"),
    driver: s(fd, "driver"),
    note: s(fd, "note"),
  });
  revalidatePath("/admin/arac-takvimi");
  if (!res.ok) return { ok: false, error: res.error };
  return {
    ok: true,
    message: `${res.days ?? 0} gün güncellendi.`,
  };
}
