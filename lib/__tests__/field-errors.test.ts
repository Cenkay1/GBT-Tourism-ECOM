// Alan hatası metinleri — form doğrulamasının TEK kaynağı.
//
// Neden ayrı test: bu metinler müşteri formunda ve elden satışta canlı olarak
// gösteriliyor; "geçersiz" demekle yetinmeyip nedenini söylemeleri gerekiyor.
// Metin değişirse test değişsin — ama kural (hangi girdi geçerli) isValidId
// ile AYNI kalmalı.
import { describe, it, expect } from "vitest";
import {
  idFieldError,
  isValidId,
  nameFieldError,
  phoneFieldError,
  emailFieldError,
} from "@/lib/shared";

// Doğrulama algoritmasını geçen gerçek biçimli örnek numaralar.
const GECERLI_TC = "10000000146";

describe("idFieldError", () => {
  it("boş değerde zorunluluk söyler", () => {
    expect(idFieldError("", false)).toMatch(/zorunlu/);
    expect(idFieldError("   ", false)).toMatch(/zorunlu/);
  });

  it("geçerli TC için hata vermez", () => {
    expect(isValidId(GECERLI_TC, false)).toBe(true);
    expect(idFieldError(GECERLI_TC, false)).toBeNull();
  });

  it("eksik hanede kaç hane girildiğini yazar", () => {
    expect(idFieldError("1234", false)).toMatch(/11 hane olmalı — 4 hane/);
  });

  it("rakam olmayan karakteri ayrıca uyarır", () => {
    expect(idFieldError("1234A6789012", false)).toMatch(/yalnız rakam/);
  });

  it("11 hane ama doğrulama hanesi tutmayan numarayı reddeder", () => {
    expect(isValidId("12345678901", false)).toBe(false);
    expect(idFieldError("12345678901", false)).toMatch(/geçersiz/);
  });

  it("yabancı uyruklu için pasaport kabul eder", () => {
    expect(idFieldError("AB123456", true)).toBeNull();
    expect(idFieldError("AB12", true)).toMatch(/6-15/);
  });

  it("yabancı uyrukluda 11 haneli değer TC gibi doğrulanır", () => {
    expect(idFieldError(GECERLI_TC, true)).toBeNull();
    expect(idFieldError("12345678901", true)).toMatch(/geçersiz/);
  });

  it("isValidId ile aynı kararı verir", () => {
    const ornekler = ["", "123", GECERLI_TC, "12345678901", "AB123456", "ABCDE"];
    for (const v of ornekler) {
      for (const foreign of [false, true]) {
        expect(idFieldError(v, foreign) === null).toBe(isValidId(v, foreign));
      }
    }
  });
});

describe("nameFieldError", () => {
  it("boş ve tek harfi reddeder, etiketi kullanır", () => {
    expect(nameFieldError("", "Soyad")).toBe("Soyad zorunlu.");
    expect(nameFieldError("A", "Soyad")).toMatch(/en az 2 harf/);
    expect(nameFieldError("Ak", "Soyad")).toBeNull();
  });
});

describe("phoneFieldError", () => {
  it("TR cep biçimini bekler", () => {
    expect(phoneFieldError("")).toMatch(/zorunlu/);
    expect(phoneFieldError("1234")).toMatch(/0\(5xx\)/);
    expect(phoneFieldError("05551112233")).toBeNull();
    expect(phoneFieldError("5551112233")).toBeNull();
  });
});

describe("emailFieldError", () => {
  it("zorunluluk bayrağına uyar", () => {
    expect(emailFieldError("")).toMatch(/zorunlu/);
    expect(emailFieldError("", false)).toBeNull();
    expect(emailFieldError("ali@")).toMatch(/Geçerli/);
    expect(emailFieldError("ali@x.com")).toBeNull();
  });
});
