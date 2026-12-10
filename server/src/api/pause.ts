import type { FastifyInstance } from "fastify";
import { createLock, listActiveLocks } from "../db/repositories/riskLocks.js";
import { getRiskSettings } from "../db/repositories/settings.js";
import { buildSelfDayOffBlock, buildVoluntaryPauseBlock, type SelfDayOffKind } from "../risk/limits.js";
import { requireAuth } from "./plugins/auth-guard.js";

/**
 * Добровольная пауза «поберечь депозит до лучшего входа» (docs/RISK_ENGINE.md, правило
 * #13): кнопка на дашборде закрывает открытие сделок на два часа. Это единственная
 * блокировка, которую пользователь ставит себе сам — чтобы у сомнения был простой выход,
 * не требующий силы воли в момент, когда её меньше всего.
 */
export async function registerPauseRoutes(app: FastifyInstance): Promise<void> {
  app.post("/pause", { preHandler: requireAuth }, async () => {
    const now = new Date();
    const block = buildVoluntaryPauseBlock(now);
    await createLock(block);
    return {
      type: block.type,
      reason: block.reason,
      until: block.until.toISOString(),
      activeLocks: (await listActiveLocks(now)).length,
    };
  });

  /**
   * «Валерьянка» и «Гулять» (docs/RISK_ENGINE.md, правило #25): круглые кнопки на главном
   * экране закрывают торговлю на весь торговый день, «Валерьянка» с 17:00 — и на завтра.
   * Одно нажатие, снять до срока нельзя.
   */
  app.post<{ Body: { kind?: unknown } }>(
    "/pause/day",
    { preHandler: requireAuth },
    async (request, reply) => {
      const kind = request.body?.kind;
      if (kind !== "valerian" && kind !== "walk") {
        reply.code(400).send({ error: "kind должен быть 'valerian' или 'walk'" });
        return;
      }
      const now = new Date();
      const settings = await getRiskSettings();
      const block = buildSelfDayOffBlock(kind as SelfDayOffKind, now, settings);
      await createLock(block);
      return {
        type: block.type,
        reason: block.reason,
        until: block.until.toISOString(),
        activeLocks: (await listActiveLocks(now)).length,
      };
    },
  );
}
