import { prisma } from "@/lib/db";
import { formatDate } from "@/lib/shared";
import { POINTS_PER_LIRA } from "@/lib/coupons";
import CouponForm from "@/components/admin/CouponForm";
import CouponCancelButton from "@/components/admin/CouponCancelButton";
import BulkDeleteForm, { BulkCheckbox } from "@/components/admin/BulkDeleteForm";
import { GiftIcon } from "@/components/Icons";

export const dynamic = "force-dynamic";

const statusStyle: Record<string, { label: string; cls: string }> = {
  AKTIF: { label: "Kullanılabilir", cls: "bg-emerald-50 text-emerald-700" },
  KULLANILDI: { label: "Kullanıldı", cls: "bg-slate-100 text-slate-500" },
  IPTAL: { label: "İptal", cls: "bg-red-50 text-red-600" },
  SURE_DOLDU: { label: "Süresi geçti", cls: "bg-slate-100 text-slate-500" },
};

// Listede gösterilen en çok kayıt. Toplu kampanyalarda (100+ kupon) tüm
// kuponları basmak sayfayı kullanılamaz hâle getiriyor; arama ile daraltılır.
const LIST_LIMIT = 200;

// Kuponlar — müşterinin puanını çevirdiği ve adminin kampanya için
// oluşturduğu indirim kuponları.

export default async function AdminCoupons({
  searchParams,
}: {
  searchParams: Promise<{ ara?: string }>;
}) {
  const { ara } = await searchParams;
  const q = (ara ?? "").trim();

  // Arama: kupon kodu ya da not (kampanya adı). SQLite'ta contains
  // büyük/küçük harfe duyarlı olduğu için kod BÜYÜK harfle aranıyor.
  const where = q
    ? {
        OR: [
          { code: { contains: q.toUpperCase() } },
          { note: { contains: q } },
        ],
      }
    : {};

  const total = await prisma.coupon.count({ where });
  const coupons = await prisma.coupon.findMany({
    where,
    orderBy: [{ status: "asc" }, { createdAt: "desc" }],
    take: LIST_LIMIT,
    include: {
      user: { select: { id: true, name: true, email: true } },
      booking: { select: { id: true } },
    },
  });

  // Özet kartları TÜM kuponları sayar (arama özeti bozmasın).
  const [aktifSayi, aktifToplam, kullanilanSayi, kullanilanToplam, genelToplam] =
    await Promise.all([
      prisma.coupon.count({ where: { status: "AKTIF" } }),
      prisma.coupon.aggregate({
        where: { status: "AKTIF" },
        _sum: { amount: true },
      }),
      prisma.coupon.count({ where: { status: "KULLANILDI" } }),
      prisma.coupon.aggregate({
        where: { status: "KULLANILDI" },
        _sum: { amount: true },
      }),
      prisma.coupon.count(),
    ]);


  return (
    <div>
      <div>
        <h1 className="text-2xl font-bold text-brand">Kuponlar</h1>
        <p className="mt-1 text-sm text-slate-500">
          İndirim kuponları. Müşteriler puanlarını kupona çevirebilir (
          {POINTS_PER_LIRA} puan = 1 ₺); buradan kampanya kuponu da
          oluşturabilirsiniz. Kupon tek kullanımlıktır.
        </p>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <Stat
          label="Kullanılabilir Kupon"
          value={`${aktifSayi} adet`}
          detail={`${(aktifToplam._sum.amount ?? 0).toLocaleString("tr-TR")} ₺ açık yükümlülük`}
        />
        <Stat
          label="Kullanılmış"
          value={`${kullanilanSayi} adet`}
          detail={`${(kullanilanToplam._sum.amount ?? 0).toLocaleString("tr-TR")} ₺ indirim verildi`}
        />
        <Stat label="Toplam Kupon" value={`${genelToplam} adet`} detail="tüm zamanlar" />
      </div>

      <div className="mt-6">
        <CouponForm />
      </div>

      {/* Arama — toplu kampanyalarda (GBT110-001…100) kodu ya da kampanya
          adını yazarak daraltın. */}
      <form className="mt-6 flex flex-wrap items-center gap-2">
        <input
          name="ara"
          defaultValue={q}
          placeholder="Kupon kodu veya kampanya adı ara"
          className="w-full max-w-sm rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-brand"
        />
        <button className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white transition hover:opacity-90">
          Ara
        </button>
        {q && (
          <a
            href="/admin/kuponlar"
            className="text-xs font-medium text-slate-500 hover:text-brand"
          >
            Aramayı temizle
          </a>
        )}
        <span className="text-xs text-slate-400">
          {q ? `${total} sonuç` : `${genelToplam} kupon`}
          {total > LIST_LIMIT && ` — ilk ${LIST_LIMIT} tanesi listelenir`}
        </span>
      </form>

      {/* Toplu seçip silme — 100 adetlik bir kampanyayı tek tek silmek
          kullanılamaz hâle geliyordu. Silinenler Son Silinenler'e gider. */}
      <BulkDeleteForm model="Coupon" itemLabel="kuponu" total={coupons.length}>
      <div className="mt-6 overflow-hidden rounded-2xl bg-white shadow-sm">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="bg-slate-50 text-left text-xs uppercase text-slate-400">
              <tr>
                <th className="w-10 px-4 py-3" />
                <th className="px-4 py-3">Kod</th>
                <th className="px-4 py-3">Tutar</th>
                <th className="px-4 py-3">Sahibi</th>
                <th className="px-4 py-3">Kaynak</th>
                <th className="px-4 py-3">Durum</th>
                <th className="px-4 py-3">Tarih</th>
                <th className="px-4 py-3 text-right">İşlem</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {coupons.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-slate-400">
                    {q
                      ? "Aramanızla eşleşen kupon yok."
                      : "Henüz kupon yok. Yukarıdaki formla kampanya kuponu oluşturabilirsiniz."}
                  </td>
                </tr>
              ) : (
                coupons.map((c) => {
                  const st = statusStyle[c.status] ?? statusStyle.IPTAL;
                  return (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <BulkCheckbox id={c.id} />
                      </td>
                      <td className="px-4 py-3 font-mono font-semibold text-brand">
                        {c.code}
                      </td>
                      <td className="px-4 py-3 font-semibold text-accent">
                        {c.amount.toLocaleString("tr-TR")} ₺
                      </td>
                      <td className="px-4 py-3">
                        {c.user ? (
                          <span className="text-slate-600">
                            {c.user.name ?? c.user.email}
                          </span>
                        ) : (
                          <span className="text-slate-400">herkes</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-500">
                        {c.createdBy === "ADMIN" ? (
                          <span className="flex items-center gap-1 text-xs">
                            <GiftIcon width={13} height={13} /> Kampanya
                          </span>
                        ) : (
                          <span className="text-xs">
                            {c.pointsSpent.toLocaleString("tr-TR")} puan
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-full px-2 py-1 text-xs font-semibold ${st.cls}`}
                        >
                          {st.label}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-500">
                        {formatDate(c.createdAt.toISOString())}
                        {c.expiresAt && (
                          <span className="block text-slate-400">
                            son: {formatDate(c.expiresAt.toISOString())}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        {c.status === "AKTIF" && <CouponCancelButton id={c.id} />}
                        {c.status === "KULLANILDI" && c.booking && (
                          <a
                            href={`/admin/rezervasyonlar/${c.booking.id}`}
                            className="text-xs font-semibold text-brand hover:underline"
                          >
                            Rezervasyon
                          </a>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      </BulkDeleteForm>
    </div>
  );
}

function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="rounded-2xl bg-white p-4 shadow-sm">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="mt-1 text-xl font-extrabold text-brand">{value}</p>
      <p className="mt-0.5 text-xs text-slate-400">{detail}</p>
    </div>
  );
}
