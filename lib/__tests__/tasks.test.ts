// Görev panosu.
//
// Kritik beklentiler:
//   • Öncelik sıralaması METİN kolonuna rağmen doğru (kırmızı en üstte) —
//     veritabanı "YUKSEK < ORTA" diye sıralayamaz, alfabetik sıra yanlıştır.
//   • closedAt kapanışa GEÇİŞTE damgalanır, açılışa dönüşte temizlenir,
//     kapanmış durumlar arasında geçişte korunur.
//   • İlerleme notları bir GEÇMİŞ: üst üste yazılmaz.
//   • Bozuk ek (attachments) verisi listeyi patlatmaz.
import { describe, it, expect, beforeAll } from "vitest";
import type { PrismaClient } from "@/lib/generated/prisma/client";
import { getTestPrisma } from "./helpers/db";
import {
  createTask,
  updateTask,
  setTaskStatus,
  setTaskPriority,
  addTaskNote,
  deleteTaskNote,
  listTasks,
  taskSummary,
  resolveTaskFilters,
} from "@/lib/tasks";
import {
  parseAttachments,
  formatFileSize,
  dueState,
  isClosedStatus,
  TASK_STATUSES,
  TASK_PRIORITIES,
} from "@/lib/tasks-shared";

let prisma: PrismaClient;

beforeAll(async () => {
  prisma = await getTestPrisma();
});

// Her test kendi görevlerini üretiyor; listeler paylaşıldığı için
// filtrelerken başlığa benzersiz bir damga konuyor.
let n = 0;
function damga(): string {
  return `T${++n}-${Date.now()}`;
}

describe("etiketler ve renkler", () => {
  it("dört durum ve üç öncelik tanımlı", () => {
    expect(Object.keys(TASK_STATUSES)).toEqual([
      "YAPILACAK",
      "YAPILIYOR",
      "TAMAMLANDI",
      "IPTAL",
    ]);
    expect(Object.keys(TASK_PRIORITIES)).toEqual(["YUKSEK", "ORTA", "DUSUK"]);
  });

  it("öncelik renkleri istenen biçimde: kırmızı / sarı / yeşil", () => {
    expect(TASK_PRIORITIES.YUKSEK.bar).toContain("red");
    expect(TASK_PRIORITIES.ORTA.bar).toContain("amber");
    expect(TASK_PRIORITIES.DUSUK.bar).toContain("emerald");
  });

  it("yalnız tamamlandı ve iptal kapanmış sayılır", () => {
    expect(isClosedStatus("YAPILACAK")).toBe(false);
    expect(isClosedStatus("YAPILIYOR")).toBe(false);
    expect(isClosedStatus("TAMAMLANDI")).toBe(true);
    expect(isClosedStatus("IPTAL")).toBe(true);
  });
});

describe("createTask", () => {
  it("başlıksız görev açılmaz", async () => {
    const res = await createTask({ title: "   " });
    expect(res.ok).toBe(false);
  });

  it("varsayılan durum YAPILACAK, öncelik ORTA", async () => {
    const d = damga();
    const res = await createTask({ title: d });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const row = await prisma.task.findUnique({ where: { id: res.taskId } });
    expect(row!.status).toBe("YAPILACAK");
    expect(row!.priority).toBe("ORTA");
    expect(row!.closedAt).toBeNull();
  });

  it("bilinmeyen durum/öncelik varsayılana düşer", async () => {
    const res = await createTask({
      title: damga(),
      status: "UCTU",
      priority: "ACIL_ACIL",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const row = await prisma.task.findUnique({ where: { id: res.taskId } });
    expect(row!.status).toBe("YAPILACAK");
    expect(row!.priority).toBe("ORTA");
  });

  it("küçük harfli durum/öncelik kabul edilir", async () => {
    const res = await createTask({
      title: damga(),
      status: "yapiliyor",
      priority: "yuksek",
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const row = await prisma.task.findUnique({ where: { id: res.taskId } });
    expect(row!.status).toBe("YAPILIYOR");
    expect(row!.priority).toBe("YUKSEK");
  });

  it("kapanmış durumda açılan görev closedAt damgası alır", async () => {
    const res = await createTask({ title: damga(), status: "TAMAMLANDI" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const row = await prisma.task.findUnique({ where: { id: res.taskId } });
    expect(row!.closedAt).not.toBeNull();
  });

  it("geçersiz son tarihi REDDEDER (sessizce yok saymaz)", async () => {
    const res = await createTask({ title: damga(), dueDate: "12.05.2031" });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error).toMatch(/GG.AA.YYYY/);
  });

  it("son tarihi kaydeder", async () => {
    const res = await createTask({ title: damga(), dueDate: "2031-05-12" });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const row = await prisma.task.findUnique({ where: { id: res.taskId } });
    expect(row!.dueDate?.toISOString().slice(0, 10)).toBe("2031-05-12");
  });

  it("yeni görev kendi durumunun EN ÜSTÜNE gelir", async () => {
    const d = damga();
    const ilk = await createTask({ title: `${d}-ilk` });
    const son = await createTask({ title: `${d}-son` });
    expect(ilk.ok && son.ok).toBe(true);
    if (!ilk.ok || !son.ok) return;

    const a = await prisma.task.findUnique({ where: { id: ilk.taskId } });
    const b = await prisma.task.findUnique({ where: { id: son.taskId } });
    expect(b!.sortOrder).toBeLessThan(a!.sortOrder);
  });

  it("uzun başlık ve açıklama kırpılır", async () => {
    const res = await createTask({
      title: "x".repeat(400),
      description: "y".repeat(5000),
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const row = await prisma.task.findUnique({ where: { id: res.taskId } });
    expect(row!.title).toHaveLength(200);
    expect(row!.description).toHaveLength(4000);
  });
});

describe("durum geçişleri ve closedAt", () => {
  it("kapanışa geçişte damgalar, açılışa dönüşte temizler", async () => {
    const res = await createTask({ title: damga() });
    if (!res.ok) throw new Error("kurulum");
    const id = res.taskId;

    await setTaskStatus(id, "TAMAMLANDI");
    const kapali = await prisma.task.findUnique({ where: { id } });
    expect(kapali!.closedAt).not.toBeNull();

    await setTaskStatus(id, "YAPILIYOR");
    const acik = await prisma.task.findUnique({ where: { id } });
    expect(acik!.closedAt).toBeNull();
  });

  it("kapanmış durumlar arası geçişte ilk kapanış tarihi KORUNUR", async () => {
    const res = await createTask({ title: damga(), status: "TAMAMLANDI" });
    if (!res.ok) throw new Error("kurulum");
    const once = await prisma.task.findUnique({ where: { id: res.taskId } });

    await setTaskStatus(res.taskId, "IPTAL");
    const sonra = await prisma.task.findUnique({ where: { id: res.taskId } });
    expect(sonra!.status).toBe("IPTAL");
    expect(sonra!.closedAt?.getTime()).toBe(once!.closedAt?.getTime());
  });

  it("geçersiz durum ve olmayan görev reddedilir", async () => {
    const res = await createTask({ title: damga() });
    if (!res.ok) throw new Error("kurulum");
    expect((await setTaskStatus(res.taskId, "UCTU")).ok).toBe(false);
    expect((await setTaskStatus("yok-boyle-gorev", "IPTAL")).ok).toBe(false);
  });

  it("öncelik ayrıca değiştirilebilir", async () => {
    const res = await createTask({ title: damga() });
    if (!res.ok) throw new Error("kurulum");
    expect((await setTaskPriority(res.taskId, "YUKSEK")).ok).toBe(true);
    const row = await prisma.task.findUnique({ where: { id: res.taskId } });
    expect(row!.priority).toBe("YUKSEK");
    expect((await setTaskPriority(res.taskId, "SUPER")).ok).toBe(false);
  });
});

describe("updateTask", () => {
  it("alanları günceller, verilmeyen durumu korur", async () => {
    const res = await createTask({ title: damga(), status: "YAPILIYOR" });
    if (!res.ok) throw new Error("kurulum");

    const d = damga();
    const upd = await updateTask(res.taskId, {
      title: d,
      description: "güncel açıklama",
      assignee: "Ayşe",
      dueDate: "2031-06-01",
    });
    expect(upd.ok).toBe(true);

    const row = await prisma.task.findUnique({ where: { id: res.taskId } });
    expect(row!.title).toBe(d);
    expect(row!.description).toBe("güncel açıklama");
    expect(row!.assignee).toBe("Ayşe");
    // Durum verilmedi → korunur.
    expect(row!.status).toBe("YAPILIYOR");
  });

  it("son tarihi boşaltabilir", async () => {
    const res = await createTask({ title: damga(), dueDate: "2031-05-12" });
    if (!res.ok) throw new Error("kurulum");
    await updateTask(res.taskId, { title: "yine", dueDate: "" });
    const row = await prisma.task.findUnique({ where: { id: res.taskId } });
    expect(row!.dueDate).toBeNull();
  });

  it("olmayan görevde hata döner", async () => {
    expect((await updateTask("yok", { title: "x" })).ok).toBe(false);
  });
});

describe("ekler", () => {
  it("dosya ekleri kaydedilir ve geri okunur", async () => {
    const res = await createTask({
      title: damga(),
      attachments: [
        { name: "sozlesme.pdf", url: "/api/uploads/a.pdf", size: 2048, type: "file" },
        { name: "foto.jpg", url: "/api/uploads/b.jpg", size: 4096, type: "image" },
      ],
    });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    const liste = await listTasks();
    const task = liste.find((t) => t.id === res.taskId)!;
    expect(task.attachments).toHaveLength(2);
    expect(task.attachments[0].name).toBe("sozlesme.pdf");
    expect(task.attachments[1].type).toBe("image");
  });

  it("bozuk ek verisi listeyi patlatmaz", () => {
    expect(parseAttachments("bu json degil")).toEqual([]);
    expect(parseAttachments(null)).toEqual([]);
    expect(parseAttachments("{}")).toEqual([]);
    // Eksik alanlı öğeler ayıklanır.
    expect(
      parseAttachments(JSON.stringify([{ name: "a" }, { url: "/x", name: "b" }]))
    ).toHaveLength(1);
  });

  it("ek sayısı üst sınırla kırpılır", async () => {
    const many = Array.from({ length: 50 }, (_, i) => ({
      name: `d${i}.pdf`,
      url: `/api/uploads/${i}.pdf`,
    }));
    const res = await createTask({ title: damga(), attachments: many });
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const liste = await listTasks();
    const task = liste.find((t) => t.id === res.taskId)!;
    expect(task.attachments).toHaveLength(20);
  });

  it("dosya boyutu okunur biçimde yazılır", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(2048)).toBe("2 KB");
    expect(formatFileSize(1572864)).toBe("1,5 MB");
    expect(formatFileSize(0)).toBe("");
    expect(formatFileSize(undefined)).toBe("");
  });
});

describe("ilerleme notları", () => {
  it("notlar birikir, üst üste yazılmaz", async () => {
    const res = await createTask({ title: damga() });
    if (!res.ok) throw new Error("kurulum");

    expect((await addTaskNote({ taskId: res.taskId, body: "ilk not" })).ok).toBe(true);
    expect((await addTaskNote({ taskId: res.taskId, body: "ikinci not" })).ok).toBe(true);

    const liste = await listTasks();
    const task = liste.find((t) => t.id === res.taskId)!;
    expect(task.notes).toHaveLength(2);
    // En yeni önce.
    expect(task.notes[0].body).toBe("ikinci not");
  });

  it("nota dosya eklenebilir", async () => {
    const res = await createTask({ title: damga() });
    if (!res.ok) throw new Error("kurulum");

    await addTaskNote({
      taskId: res.taskId,
      body: "belgeyi aldım",
      author: "admin@test",
      attachments: [{ name: "belge.pdf", url: "/api/uploads/c.pdf", type: "file" }],
    });

    const liste = await listTasks();
    const note = liste.find((t) => t.id === res.taskId)!.notes[0];
    expect(note.attachments).toHaveLength(1);
    expect(note.author).toBe("admin@test");
  });

  it("yalnız dosyalı (metinsiz) not kabul edilir", async () => {
    const res = await createTask({ title: damga() });
    if (!res.ok) throw new Error("kurulum");
    const note = await addTaskNote({
      taskId: res.taskId,
      body: "",
      attachments: [{ name: "x.jpg", url: "/api/uploads/x.jpg", type: "image" }],
    });
    expect(note.ok).toBe(true);
  });

  it("tamamen boş not reddedilir", async () => {
    const res = await createTask({ title: damga() });
    if (!res.ok) throw new Error("kurulum");
    const note = await addTaskNote({ taskId: res.taskId, body: "   " });
    expect(note.ok).toBe(false);
  });

  it("not silinebilir, görev kalır", async () => {
    const res = await createTask({ title: damga() });
    if (!res.ok) throw new Error("kurulum");
    await addTaskNote({ taskId: res.taskId, body: "silinecek" });

    const row = await prisma.taskNote.findFirst({ where: { taskId: res.taskId } });
    expect((await deleteTaskNote(row!.id)).ok).toBe(true);
    expect(await prisma.taskNote.count({ where: { taskId: res.taskId } })).toBe(0);
    expect(await prisma.task.findUnique({ where: { id: res.taskId } })).not.toBeNull();
  });

  it("görev silinince notları da gider (cascade)", async () => {
    const res = await createTask({ title: damga() });
    if (!res.ok) throw new Error("kurulum");
    await addTaskNote({ taskId: res.taskId, body: "not" });

    await prisma.task.delete({ where: { id: res.taskId } });
    expect(await prisma.taskNote.count({ where: { taskId: res.taskId } })).toBe(0);
  });
});

describe("listeleme ve filtreler", () => {
  it("öncelik sırası: yüksek (kırmızı) en üstte", async () => {
    const d = damga();
    const dusuk = await createTask({ title: `${d}-dusuk`, priority: "DUSUK" });
    const yuksek = await createTask({ title: `${d}-yuksek`, priority: "YUKSEK" });
    const orta = await createTask({ title: `${d}-orta`, priority: "ORTA" });
    if (!dusuk.ok || !yuksek.ok || !orta.ok) throw new Error("kurulum");

    const liste = await listTasks(resolveTaskFilters({ q: d }));
    expect(liste.map((t) => t.priority)).toEqual(["YUKSEK", "ORTA", "DUSUK"]);
  });

  it("aynı öncelikte son tarihi yakın olan önce", async () => {
    const d = damga();
    const uzak = await createTask({
      title: `${d}-uzak`,
      priority: "ORTA",
      dueDate: "2031-12-01",
    });
    const yakin = await createTask({
      title: `${d}-yakin`,
      priority: "ORTA",
      dueDate: "2031-05-05",
    });
    if (!uzak.ok || !yakin.ok) throw new Error("kurulum");

    const liste = await listTasks(resolveTaskFilters({ q: d }));
    expect(liste[0].id).toBe(yakin.taskId);
  });

  it("son tarihi olmayan görev tarihi olanın ARDINDAN gelir", async () => {
    const d = damga();
    const tarihsiz = await createTask({ title: `${d}-tarihsiz`, priority: "ORTA" });
    const tarihli = await createTask({
      title: `${d}-tarihli`,
      priority: "ORTA",
      dueDate: "2031-07-01",
    });
    if (!tarihsiz.ok || !tarihli.ok) throw new Error("kurulum");

    const liste = await listTasks(resolveTaskFilters({ q: d }));
    expect(liste.map((t) => t.id)).toEqual([tarihli.taskId, tarihsiz.taskId]);
  });

  it("duruma ve önceliğe göre filtreler", async () => {
    const d = damga();
    const a = await createTask({ title: `${d}-a`, status: "YAPILIYOR", priority: "YUKSEK" });
    const b = await createTask({ title: `${d}-b`, status: "YAPILACAK", priority: "DUSUK" });
    if (!a.ok || !b.ok) throw new Error("kurulum");

    const byStatus = await listTasks(resolveTaskFilters({ q: d, durum: "YAPILIYOR" }));
    expect(byStatus.map((t) => t.id)).toEqual([a.taskId]);

    const byPriority = await listTasks(resolveTaskFilters({ q: d, oncelik: "DUSUK" }));
    expect(byPriority.map((t) => t.id)).toEqual([b.taskId]);
  });

  it("arama başlıkta, açıklamada, kişide ve NOTLARDA çalışır", async () => {
    const d = damga();
    const res = await createTask({
      title: `${d} otel görüşmesi`,
      description: "Kapadokya oteliyle fiyat",
      assignee: "Burak",
    });
    if (!res.ok) throw new Error("kurulum");
    await addTaskNote({ taskId: res.taskId, body: "sözleşme taslağı geldi" });

    for (const q of [d, "otel görüşmesi", "Kapadokya", "Burak", "taslağı"]) {
      const liste = await listTasks(resolveTaskFilters({ q }));
      expect(liste.map((t) => t.id)).toContain(res.taskId);
    }
  });

  it("bilinmeyen filtre değerleri yok sayılır", () => {
    const f = resolveTaskFilters({ durum: "UCTU", oncelik: "SUPER" });
    expect(f.status).toBeNull();
    expect(f.priority).toBeNull();
  });
});

describe("taskSummary", () => {
  it("açık iş, gecikmiş ve yüksek öncelikli sayılarını verir", async () => {
    // Bu test tüm görevleri sayıyor; sayıların kendisi değil ARTIŞI test
    // ediliyor (başka testler de görev üretiyor).
    const once = await taskSummary();

    const d = damga();
    await createTask({ title: `${d}-1`, priority: "YUKSEK", dueDate: "2020-01-01" });
    await createTask({ title: `${d}-2`, status: "TAMAMLANDI" });

    const sonra = await taskSummary();
    expect(sonra.open).toBe(once.open + 1);
    expect(sonra.highOpen).toBe(once.highOpen + 1);
    // Son tarihi geçmiş ve hâlâ açık.
    expect(sonra.overdue).toBe(once.overdue + 1);
    expect(sonra.byStatus.TAMAMLANDI).toBe(once.byStatus.TAMAMLANDI + 1);
  });
});

describe("dueState", () => {
  const now = new Date("2031-05-01T12:00:00.000Z");

  it("geçmiş tarih GECTI", () => {
    expect(dueState("2031-04-30", false, now)).toBe("GECTI");
  });

  it("iki gün içindeki tarih YAKIN", () => {
    expect(dueState("2031-05-02", false, now)).toBe("YAKIN");
  });

  it("uzak tarih VAR", () => {
    expect(dueState("2031-06-01", false, now)).toBe("VAR");
  });

  it("kapanmış görevde uyarı gösterilmez", () => {
    expect(dueState("2031-04-01", true, now)).toBe("VAR");
  });

  it("tarih yoksa null", () => {
    expect(dueState(null, false, now)).toBeNull();
    expect(dueState("tarih-degil", false, now)).toBeNull();
  });
});
