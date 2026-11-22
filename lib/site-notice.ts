// Site henüz yayına girmediğini bildiren duyuru şeridi.
//
// Site canlıda erişilebilir ama tanıtım/test aşamasında: ziyaretçi sitenin
// resmen açılmadığını görmeli. Rezervasyon ve ödeme akışları ÇALIŞMAYA DEVAM
// EDER (bilinçli karar) — şerit yalnız bilgilendirir.
//
// Kapatmak için sunucudaki .env dosyasına şunu ekleyip yeniden başlatın:
//   NEXT_PUBLIC_SITE_NOTICE=0
// Böylece kod değişikliği ve yeni dağıtım gerekmeden duyuru kalkar.
//
// NEXT_PUBLIC_ öneki zorunlu: değer istemci bileşeninde okunuyor ve Next
// yalnız bu önekli değişkenleri tarayıcıya gönderiyor.
export const SITE_NOTICE_ACTIVE = process.env.NEXT_PUBLIC_SITE_NOTICE !== "0";

export const SITE_NOTICE_TITLE = "Sitemiz henüz yayında değil";
export const SITE_NOTICE_TEXT =
  "Bu sayfa hazırlık ve test aşamasındadır. Tur bilgileri ve fiyatlar değişebilir; " +
  "rezervasyon yapmadan önce lütfen bizimle telefonla teyit edin.";
