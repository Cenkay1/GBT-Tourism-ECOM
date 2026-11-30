// Kupon kodu biçimi — istemci bileşenleri de okuyor.
//
// Neden ayrı dosya: lib/coupons.ts Prisma'ya bağlı (sunucu), bu yüzden admin
// kupon formu onu import edemez. Kodun normalleştirilmesi ve doğrulanması
// TEK kaynaktan gelmeli — formdaki önizleme ile sunucunun ürettiği kod
// birbirinden kaymasın (lib/coupons-limits.ts ile aynı gerekçe).

export const COUPON_BATCH_MAX = 500; // tek seferde üretilecek en çok kupon
export const COUPON_CODE_MIN_LEN = 3;
export const COUPON_CODE_MAX_LEN = 24;

// Admin girdisini kupon koduna çevirir: büyük harf, boşluklar tireye döner.
export function normalizeCouponCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

// Kodun biçim hatası (null = geçerli). Yalnız harf, rakam ve tire kabul
// edilir: kod telefonda okunuyor ve URL'de görünebiliyor.
export function couponCodeError(raw: string): string | null {
  const code = normalizeCouponCode(raw);
  if (!code) return "Kupon kodu girin.";
  if (code.length < COUPON_CODE_MIN_LEN)
    return `Kupon kodu en az ${COUPON_CODE_MIN_LEN} karakter olmalı.`;
  if (code.length > COUPON_CODE_MAX_LEN)
    return `Kupon kodu en çok ${COUPON_CODE_MAX_LEN} karakter olabilir.`;
  if (!/^[A-Z0-9-]+$/.test(code))
    return "Kupon kodunda yalnız harf, rakam ve tire kullanılabilir.";
  return null;
}

// Toplu üretimde numaralı kod: "GBT110-007". Genişlik adede göre (en az 3
// hane) — listelerde sıralı görünsün. Önizleme ve üretim aynı fonksiyonu
// kullanır.
export function numberedCouponCode(
  prefix: string,
  n: number,
  width: number
): string {
  return `${prefix}-${String(n).padStart(width, "0")}`;
}

export function couponCodeWidth(lastNumber: number): number {
  return Math.max(3, String(lastNumber).length);
}
