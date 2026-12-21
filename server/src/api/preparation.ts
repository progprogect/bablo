import { randomUUID } from "node:crypto";
import { and, eq, inArray, lt, notInArray } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { getDb } from "../db/client.js";
import { getRiskSettings } from "../db/repositories/settings.js";
import { preparation, preparationImages as images } from "../db/schema.js";
import { eventBus } from "../events/bus.js";
import { canConfirm, imageIds, preparationStatus, validGuide } from "../preparation/logic.js";
import { requireAuth } from "./plugins/auth-guard.js";

const conflict = { error: "День или материалы изменились. Открой подготовку заново." };
const refresh = () => eventBus.emitTyped("refresh", { reason: "preparation.updated" });

export async function registerPreparationRoutes(app: FastifyInstance) {
  app.addHook("onRequest", async (_, reply) => { reply.header("Cache-Control", "private, no-store"); });
  app.addHook("preHandler", requireAuth);

  app.get("/preparation", async () => {
    const [row] = await getDb().select().from(preparation);
    if (!row) throw new Error("Нет документа подготовки");
    return { guide: row.guide, draft: row.draft, revision: row.revision,
      ...preparationStatus(row, await getRiskSettings(), new Date()) };
  });

  app.put<{ Body: { revision: number; guide: unknown; action: string } }>(
    "/preparation", async (req, reply) => {
      const { revision, guide, action } = req.body ?? {};
      if (!Number.isInteger(revision) || !validGuide(guide) || !["draft", "publish", "discard"].includes(action)) {
        return reply.code(400).send({ error: "Проверь содержимое документа" });
      }
      const result = await getDb().transaction(async tx => {
        const [row] = await tx.select().from(preparation).for("update");
        if (!row || row.revision !== revision) return null;
        const ids = imageIds(guide);
        if (ids.length && action !== "discard") {
          const found = await tx.select({ id: images.id }).from(images).where(inArray(images.id, ids));
          if (found.length !== ids.length) return null;
        }
        const published = action === "publish" ? guide : row.guide;
        const version = action === "publish" ? row.version + 1 : row.version;
        await tx.update(preparation).set({
          guide: published, version, revision: revision + 1, draft: action === "draft" ? guide : null,
        }).where(eq(preparation.id, 1));
        if (action !== "draft") {
          // Оставляем запас для загрузок из другой вкладки, ещё не попавших в черновик.
          const keep = imageIds(published);
          await tx.delete(images).where(and(lt(images.createdAt, new Date(Date.now() - 86400000)),
            keep.length ? notInArray(images.id, keep) : undefined));
        }
        return { version, revision: revision + 1 };
      });
      if (!result) return reply.code(409).send(conflict);
      if (action === "publish") refresh();
      return result;
    });

  app.post<{ Body: { day: string; version: number } }>("/preparation/check", async (req, reply) => {
    const config = await getRiskSettings();
    const [row] = await getDb().select().from(preparation);
    if (!row) throw new Error("Нет документа подготовки");
    const status = preparationStatus(row, config, new Date());
    if (!canConfirm(status, req.body ?? {})) return reply.code(409).send(conflict);
    const updated = await getDb().update(preparation).set({ checkedDay: status.day })
      .where(eq(preparation.version, status.version)).returning({ id: preparation.id });
    if (!updated.length) return reply.code(409).send(conflict);
    refresh();
    return { ok: true };
  });

  app.post<{ Body: { jpeg: string } }>("/preparation/images", { bodyLimit: 5 * 1024 * 1024 }, async (req, reply) => {
    const jpeg = req.body?.jpeg;
    if (typeof jpeg !== "string" || !jpeg.startsWith("/9j/") || !Buffer.from(jpeg, "base64").subarray(-2).equals(Buffer.from([255, 217]))) {
      return reply.code(400).send({ error: "Не удалось прочитать изображение" });
    }
    const id = randomUUID();
    await getDb().insert(images).values({ id, jpeg });
    return { id };
  });

  app.get<{ Params: { id: string } }>("/preparation/images/:id", async (req, reply) => {
    const [row] = await getDb().select().from(images).where(eq(images.id, req.params.id));
    if (!row) return reply.code(404).send({ error: "Изображение не найдено" });
    return reply.header("X-Content-Type-Options", "nosniff").type("image/jpeg").send(Buffer.from(row.jpeg, "base64"));
  });
}
