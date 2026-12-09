-- Лестница уровней поправлена (просьба пользователя от 09.12.2026): убраны ступени
-- 150/250/350/450 USDT, добавлены 820/870/920/970 USDT. Ступеней по-прежнему 50.
--
-- Правка точечная, а не перезапись всей таблицы, как в 0012: удаляются только строки с
-- этими суммами и вставляются только новые, остальные строки (с их required_r, в том
-- числе отредактированные в админке) не меняются. После этого уровни перенумеровываются
-- по возрастанию риска. Уровни 1–12 (до 140 USDT) не сдвигаются.
--
-- Номер уровня — ссылка из risk_state.current_level и level_withdrawals.level, поэтому
-- ссылки переводятся на новый номер ТОЙ ЖЕ ступени (тот же риск). Если ссылка вела на
-- удаляемую ступень — на ближайшую оставшуюся НИЖЕ по риску: размер позиции не должен
-- молча вырасти, это реальные деньги. Накопленные R не трогаются.
--
-- Повторный прогон ничего не меняет: удалять уже нечего, новые ступени уже есть,
-- нумерация та же.
DO $$
DECLARE
  removed numeric[] := ARRAY[150, 250, 350, 450];
BEGIN
  -- 1. Новые ступени — пока с временными отрицательными номерами (номер уникален).
  INSERT INTO risk_levels (level, risk_usd, required_r)
  SELECT -v.risk_usd::integer, v.risk_usd, 5
    FROM (VALUES (820::numeric), (870), (920), (970)) AS v(risk_usd)
   WHERE NOT EXISTS (SELECT 1 FROM risk_levels rl WHERE rl.risk_usd = v.risk_usd);

  -- 2. Карта «старый номер → новый номер», пока старые номера ещё на месте.
  CREATE TEMP TABLE ladder_remap ON COMMIT DROP AS
  WITH survivors AS (
    SELECT id, risk_usd, row_number() OVER (ORDER BY risk_usd, id)::integer AS new_level
      FROM risk_levels
     WHERE risk_usd <> ALL (removed)
  )
  SELECT old.level AS old_level,
         (SELECT s.new_level
            FROM survivors s
           WHERE s.risk_usd <= old.risk_usd
           ORDER BY s.risk_usd DESC, s.new_level DESC
           LIMIT 1) AS new_level
    FROM risk_levels old
   WHERE old.level > 0;

  UPDATE risk_state rs
     SET current_level = m.new_level, updated_at = now()
    FROM ladder_remap m
   WHERE m.old_level = rs.current_level
     AND m.new_level IS NOT NULL
     AND m.new_level <> rs.current_level;

  UPDATE level_withdrawals lw
     SET level = m.new_level
    FROM ladder_remap m
   WHERE m.old_level = lw.level
     AND m.new_level IS NOT NULL
     AND m.new_level <> lw.level;

  -- 3. Убираем ступени и перенумеровываем оставшиеся по возрастанию риска. Сначала все
  -- номера уводятся в отрицательные, чтобы перестановка не споткнулась об уникальность.
  DELETE FROM risk_levels WHERE risk_usd = ANY (removed);

  UPDATE risk_levels SET level = -1000000 - id;

  UPDATE risk_levels rl
     SET level = n.new_level
    FROM (SELECT id, row_number() OVER (ORDER BY risk_usd, id)::integer AS new_level
            FROM risk_levels) n
   WHERE n.id = rl.id;
END $$;
