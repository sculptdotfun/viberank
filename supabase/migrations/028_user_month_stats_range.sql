-- Migration 028: get_user_month_stats reads its month through the date index.
--
-- 015 matched the month with to_char(d.date, 'YYYY-MM') = p_month, which no
-- index can serve: every Monthly Wrapped page view walked all of
-- daily_breakdowns (about 99K rows, 169 MB) and now and then ran into the
-- 8 second statement timeout. The month is now a date range, so the planner
-- uses idx_daily_breakdowns_date. Nothing else changes: same rows, same JSON.
--
-- A malformed p_month still returns the empty result. The CASE keeps
-- to_date() from ever seeing it, because a WHERE clause does not promise the
-- order its conditions are checked in.

CREATE OR REPLACE FUNCTION get_user_month_stats(p_month TEXT, p_username TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH bounds AS (
    SELECT CASE WHEN p_month ~ '^\d{4}-(0[1-9]|1[0-2])$'
                THEN to_date(p_month || '-01', 'YYYY-MM-DD') END AS first_day
  ),
  month_days AS (
    SELECT d.date, d.total_cost, d.total_tokens, d.agents, d.model_breakdowns, s.username
    FROM bounds b
    JOIN daily_breakdowns d
      ON d.date >= b.first_day
     AND d.date < (b.first_day + INTERVAL '1 month')::date
    JOIN submissions s ON s.id = d.submission_id
    WHERE s.flagged_for_review IS NOT TRUE
  ),
  per_user AS (
    SELECT username, SUM(total_cost) AS cost
    FROM month_days
    GROUP BY username
  ),
  mine AS (
    SELECT date, SUM(total_cost) AS cost, SUM(total_tokens) AS tokens
    FROM month_days
    WHERE username = p_username
    GROUP BY date
  ),
  -- Longest consecutive-day run inside the month (gaps-and-islands).
  streaks AS (
    SELECT COUNT(*) AS len
    FROM (
      SELECT date, date - (ROW_NUMBER() OVER (ORDER BY date))::int AS grp
      FROM mine
    ) g
    GROUP BY grp
  )
  SELECT jsonb_build_object(
    'month', p_month,
    'username', p_username,
    'cost', COALESCE((SELECT SUM(cost) FROM mine), 0),
    'tokens', COALESCE((SELECT SUM(tokens) FROM mine), 0),
    'activeDays', (SELECT COUNT(*) FROM mine),
    'bestDayCost', COALESCE((SELECT MAX(cost) FROM mine), 0),
    'longestStreak', COALESCE((SELECT MAX(len) FROM streaks), 0),
    'rank', (
      SELECT COUNT(*) + 1 FROM per_user
      WHERE cost > COALESCE((SELECT cost FROM per_user WHERE username = p_username), 0)
    ),
    'totalActives', (SELECT COUNT(*) FROM per_user),
    'topModels', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('model', model, 'cost', cost) ORDER BY cost DESC)
      FROM (
        SELECT mb->>'modelName' AS model, SUM((mb->>'cost')::numeric) AS cost
        FROM month_days m, LATERAL jsonb_array_elements(m.model_breakdowns) mb
        WHERE m.username = p_username
          AND m.model_breakdowns IS NOT NULL AND mb->>'modelName' IS NOT NULL
        GROUP BY 1 ORDER BY 2 DESC LIMIT 3
      ) x
    ), '[]'::jsonb),
    'tools', COALESCE((
      SELECT jsonb_agg(DISTINCT a.tool)
      FROM month_days m, unnest(m.agents) AS a(tool)
      WHERE m.username = p_username
    ), '[]'::jsonb)
  );
$$;

GRANT EXECUTE ON FUNCTION get_user_month_stats(TEXT, TEXT) TO anon, authenticated, service_role;
