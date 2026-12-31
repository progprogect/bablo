-- Максимум расстояния до стопа — свой у каждого актива (просьба пользователя от
-- 31.12.2026). До этого он был один на всех в настройках риск-плана
-- (settings.risk_settings.maxStopDistancePct). Чтобы ничего не поменялось в момент
-- выката, текущее общее значение переносится в каждый актив; дальше максимумы
-- правятся по отдельности в «Настройках». Нет общего значения — у активов NULL
-- (без ограничения сверху), как и было. Повторный прогон ничего не меняет.
ALTER TABLE "assets" ADD COLUMN IF NOT EXISTS "max_stop_pct" double precision;
--> statement-breakpoint
UPDATE "assets"
SET "max_stop_pct" = (
  SELECT ("value"->>'maxStopDistancePct')::double precision
  FROM "settings"
  WHERE "key" = 'risk_settings'
)
WHERE "max_stop_pct" IS NULL;
