// Başlıktaki sepet rozetinin sunucu sarmalayıcısı.
//
// Sepet anahtarı httpOnly çerezde olduğu için istemci onu okuyamaz; sepeti
// burada (sunucuda) okuyup istemci bileşenine veri olarak geçiyoruz.
//
// Sepet BOŞ olsa da bileşen basılır: ikon her sayfada (ana sayfa dahil)
// duruyor. Önceden boş sepette null dönülüyordu ve müşteri sepetinin nerede
// olduğunu ancak koltuk seçtikten sonra öğreniyordu.
import { readCart } from "@/lib/cart-actions";
import CartBadge from "@/components/CartBadge";

export default async function HeaderCart() {
  const cart = await readCart();
  return <CartBadge initialCart={cart} />;
}
