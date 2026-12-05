// Toplu seçim sarmalayıcıları satırları bir <form> İÇİNE SARMAMALI.
//
// Neden test var: HTML'de <form> iç içe geçemez — tarayıcının ayrıştırıcısı
// içteki <form> etiketini sessizce düşürür. Satırların kendi işlem formları
// ("Pasifleştir", "Sil", "Geri yükle", "Devret", "Not ekle"…) bu yüzden DIŞ
// formun submit düğmesine dönüşüyor ve kendi sunucu eylemleri yerine toplu
// silmeyi boş seçimle çalıştırıyordu: afiş pasifleştirme, afiş silme, çöp
// kutusundan geri yükleme ve yedek liste işlemleri hep sessizce bozulmuştu.
//
// Hata görsel değil YAPISAL olduğu için kontrol kaynakta: bileşen ağacını
// tarayıcıda kurmadan "children bir formun içinde mi" sorusu cevaplanabiliyor.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const WRAPPERS = [
  "components/admin/BulkDeleteForm.tsx",
  "components/admin/TrashBulkForm.tsx",
];

// Yorumlar (`// …` ve `/* … */`) atılır: bu dosyalardaki açıklamalarda
// "<form>" kelimesi geçiyor, sayım onlara takılmasın.
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^[ \t]*\/\/.*$/gm, "");
}

// `{children}` noktasındaki açık <form> derinliği.
function formDepthAtChildren(src: string): number {
  const code = stripComments(src);
  const tokens = [...code.matchAll(/<form\b|<\/form>|\{children\}/g)];
  let depth = 0;
  for (const t of tokens) {
    if (t[0] === "{children}") return depth;
    depth += t[0] === "<form" ? 1 : -1;
  }
  throw new Error("{children} bulunamadı");
}

describe("toplu seçim sarmalayıcıları", () => {
  for (const file of WRAPPERS) {
    it(`${file} satırları <form> içine sarmıyor`, () => {
      const src = readFileSync(join(process.cwd(), file), "utf8");
      expect(formDepthAtChildren(src)).toBe(0);
    });

    it(`${file} seçili id'leri kendi işlem formuna gizli input olarak yazıyor`, () => {
      const src = stripComments(
        readFileSync(join(process.cwd(), file), "utf8")
      );
      // Satır kutuları artık formun dışında kaldığı için seçim ancak gizli
      // input'larla sunucuya taşınabilir; bu satır giderse toplu silme
      // "hiç kayıt seçilmedi" demeye başlar.
      expect(src).toMatch(/type="hidden"\s+name="ids"/);
    });
  }

  it("satır kutuları checkbox seçicisiyle okunuyor (gizli id input'ları sayılmasın)", () => {
    const src = readFileSync(
      join(process.cwd(), "components/admin/BulkDeleteForm.tsx"),
      "utf8"
    );
    expect(src).toContain('input[type="checkbox"][name="ids"]');
  });
});
