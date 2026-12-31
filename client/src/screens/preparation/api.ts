import { request } from "../../api/http";
import type { Guide, Preparation } from "../../../../shared/preparation";

export const loadGuide = () => request<Preparation>("/preparation", { cache: "no-store" });
export const saveGuide = (action: "draft" | "publish" | "discard", revision: number, guide: Guide) =>
  request<{ revision: number; version: number }>("/preparation", {
    method: "PUT", body: JSON.stringify({ action, revision, guide }),
  });
export const checkGuide = ({ day, version }: Preparation) =>
  request("/preparation/check", { method: "POST", body: JSON.stringify({ day, version }) });
export const imageUrl = (id: string) => "/api/preparation/images/" + id;

// Убираем метаданные и ограничиваем размер до отправки. Одновременно обрабатываем один файл.
export async function uploadImage(file: File) {
  const img = new Image();
  img.src = URL.createObjectURL(file);
  try {
    await img.decode();
    const scale = Math.min(1, 3200 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Не удалось обработать фото");
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
    if (!jpeg || jpeg.length > 5000000) throw new Error("Выбери изображение поменьше");
    return await request<{ id: string }>("/preparation/images", {
      method: "POST", body: JSON.stringify({ jpeg }),
    });
  } finally {
    URL.revokeObjectURL(img.src);
  }
}
