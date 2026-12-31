-- Порядок прежнего просмотра среды: её блоки, затем общие. Оставляем
-- пустой common для клиентов, открытых до обновления. JPEG остаются на месте.
UPDATE "preparation"
SET "guide" = jsonb_set("guide", '{days,3}', ("guide" #> '{days,3}') || ("guide" -> 'common'))
              || '{"common":[]}'::jsonb,
    "draft" = CASE WHEN "draft" IS NULL THEN NULL ELSE
              jsonb_set("draft", '{days,3}', ("draft" #> '{days,3}') || ("draft" -> 'common'))
              || '{"common":[]}'::jsonb END,
    "version" = "version" + CASE WHEN jsonb_array_length("guide" -> 'common') > 0 THEN 1 ELSE 0 END,
    "revision" = "revision" + 1
WHERE jsonb_array_length("guide" -> 'common') > 0
   OR jsonb_array_length("draft" -> 'common') > 0;
