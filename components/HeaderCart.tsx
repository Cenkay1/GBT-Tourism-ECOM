// Başlıktaki sepet rozetinin sunucu sarmalayıcısı.
//
// Sepet anahtarı httpOnly çerezde olduğu için istemci onu okuyamaz; sepeti
// burada (sunucuda) okuyup istemci bileşenine veri olarak geçiyoruz.
//
// Sepet BOŞ olsa da bileşen basılır: ikon her sayfada (ana sayfa dahil)
// duruyor. Önceden boş sepette null dönülüyordu ve müşteri sepetinin nerede
// olduğunu ancak koltuk seçtikten sonra öğreniyordu.
//
// Yarım kalmış ödeme de burada okunur: müşteri ödemeden geri çıktığında
// koltukları artık rezervasyonda duruyor, sepette değil. Rozet o durumda
// "ödemeniz yarım kaldı" diyor ve geri sayımı göstermeye devam ediyor —
// önceden sepet boş görünüyor, müşteri koltuklarını kaybettiğini sanıyordu.
import { readCart, readPendingCheckout } from "@/lib/cart-actions";
import CartBadge from "@/components/CartBadge";

export default async function HeaderCart() {
  const [cart, pending] = await Promise.all([
    readCart(),
    readPendingCheckout(),
  ]);
  return <CartBadge initialCart={cart} initialPending={pending} />;
}
