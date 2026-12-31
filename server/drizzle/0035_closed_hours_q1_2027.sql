-- Разовый срок для шести часов в локальном времени риск-плана.
DO $$
DECLARE
  tz_shift interval := make_interval(mins => COALESCE(
    (SELECT (value->>'tzOffsetMinutes')::integer FROM settings WHERE key = 'risk_settings'), 180
  ));
  start_time timestamptz := timestamptz '2026-12-31 00:00:00+00' - tz_shift;
  end_time timestamptz := timestamptz '2027-04-01 00:00:00+00' - tz_shift;
  target_hour integer;
BEGIN
  IF now() < start_time OR now() >= end_time THEN RETURN; END IF;

  FOREACH target_hour IN ARRAY ARRAY[1, 2, 7, 8, 9, 10] LOOP
    UPDATE manual_trading_blocks
       SET ends_at = greatest(ends_at, end_time)
     WHERE kind = 'hour' AND hour = target_hour AND ends_at > now();
    IF NOT FOUND THEN
      INSERT INTO manual_trading_blocks (kind, hour, starts_at, ends_at)
      VALUES ('hour', target_hour, start_time, end_time);
    END IF;
  END LOOP;
END $$;
