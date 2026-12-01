-- Migration 029: serve get_site_stats() and get_month_stats() from a cache.
--
-- Both functions aggregate daily_breakdowns (about 99K rows, 143 MB) on every
-- call, and every ISR page that shows a headline number calls one of them on
-- its own schedule. get_site_stats() scans the table three times: 756 ms
-- warm, 1,009 ms mean over 23K calls, 8 s worst. Under load it hits the
-- statement timeout (anon 3 s, authenticated and the service role 8 s), the
-- data layer turns the error into null, and /model/[slug] cached that as a
-- 404 for an hour. get_month_stats() took 206 ms because
-- to_char(d.date, 'YYYY-MM') = p_month can use no index (the same pattern 028
-- fixed for get_user_month_stats).
--
-- What changes.
--   stats_cache            one row per payload: 'site' and 'month:YYYY-MM'.
--   compute_site_stats()   the 021 body, unchanged.
--   compute_month_stats()  the 018 body, with the month matched as a date
--                          range so idx_daily_breakdowns_date serves it.
--   stats_cache_get()      read, recompute when stale, store
--                          (stats_cache_compute() maps a key to its body).
--   get_site_stats(), get_month_stats(p_month)
--                          same names, arguments, JSON and grants; now thin
--                          plpgsql wrappers over stats_cache_get().
-- A read is a primary-key lookup (about 1 ms). pg_cron is not installed, so
-- the first caller after a payload goes stale recomputes it.
--
-- Staleness. Site stats and the current UTC month: up to 15 minutes. Past
-- months: up to 6 hours (late submissions still land in last month). Pages
-- already revalidate every 5 to 60 minutes, so this adds at most one window.
--
-- No stampede. Only the caller holding a transaction-scoped advisory lock on
-- the key recomputes; everyone else gets the stale payload at once. With no
-- payload at all (cold start), a caller that misses the lock computes for
-- itself and stores nothing. A cancelled recompute (statement timeout) falls
-- back to the stale payload. A write that fails (read-only transaction,
-- e.g. a PostgREST GET, or anything else) still returns the computed value.
--
-- Only months 2020-01 through the current UTC month are cached, so an
-- anonymous caller cannot fill the table with junk keys; any other p_month
-- is computed and returned exactly as before.
--
-- Safe to re-run, and safe inside one transaction (no CONCURRENTLY). The
-- cache is emptied and re-seeded at the end, so a re-run never serves a
-- payload computed by an older body.
--
-- Rollback: CREATE OR REPLACE get_site_stats() with the 021 body and
-- get_month_stats(TEXT) with the 018 body (both LANGUAGE sql STABLE SECURITY
-- DEFINER, grants to anon, authenticated, service_role), then
--   DROP FUNCTION stats_cache_get(TEXT, INTERVAL);
--   DROP FUNCTION stats_cache_compute(TEXT);
--   DROP FUNCTION compute_month_stats(TEXT);
--   DROP FUNCTION compute_site_stats();
--   DROP TABLE stats_cache;
--   NOTIFY pgrst, 'reload schema';

-- ============================================================================
-- TABLE
-- ============================================================================

CREATE TABLE IF NOT EXISTS stats_cache (
  key TEXT PRIMARY KEY,
  payload JSONB NOT NULL,
  computed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Read and written only through the SECURITY DEFINER functions below.
ALTER TABLE stats_cache ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON stats_cache FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- COMPUTE: site stats (021 body, unchanged)
-- ============================================================================

CREATE OR REPLACE FUNCTION compute_site_stats()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'totalUsers', (SELECT COUNT(*) FROM profiles),
    'totalSubmissions', (SELECT COUNT(*) FROM submissions WHERE flagged_for_review IS NOT TRUE),
    'totalCost', COALESCE((SELECT SUM(total_cost) FROM submissions WHERE flagged_for_review IS NOT TRUE), 0),
    'totalTokens', COALESCE((SELECT SUM(total_tokens) FROM submissions WHERE flagged_for_review IS NOT TRUE), 0),
    'inputTokens', COALESCE((SELECT SUM(input_tokens) FROM submissions WHERE flagged_for_review IS NOT TRUE), 0),
    'outputTokens', COALESCE((SELECT SUM(output_tokens) FROM submissions WHERE flagged_for_review IS NOT TRUE), 0),
    'cacheReadTokens', COALESCE((SELECT SUM(cache_read_tokens) FROM submissions WHERE flagged_for_review IS NOT TRUE), 0),
    'cacheCreationTokens', COALESCE((SELECT SUM(cache_creation_tokens) FROM submissions WHERE flagged_for_review IS NOT TRUE), 0),
    'firstDate', (SELECT MIN(date_range_start) FROM submissions WHERE flagged_for_review IS NOT TRUE),
    'lastDate', (SELECT MAX(date_range_end) FROM submissions WHERE flagged_for_review IS NOT TRUE),
    'activeDays', (
      SELECT COUNT(DISTINCT d.date)
      FROM daily_breakdowns d
      JOIN submissions s ON s.id = d.submission_id
      WHERE s.flagged_for_review IS NOT TRUE
    ),
    'monthly', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('month', month, 'cost', cost, 'users', users) ORDER BY month)
      FROM (
        SELECT to_char(d.date, 'YYYY-MM') AS month,
               SUM(d.total_cost) AS cost,
               COUNT(DISTINCT s.username) AS users
        FROM daily_breakdowns d
        JOIN submissions s ON s.id = d.submission_id
        WHERE s.flagged_for_review IS NOT TRUE
        GROUP BY 1
        ORDER BY 1 DESC
        LIMIT 12
      ) x
    ), '[]'::jsonb),
    'tiers', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('tier', tier, 'users', users))
      FROM (
        SELECT CASE
                 WHEN best >= 250000 THEN 'hypernova'
                 WHEN best >= 100000 THEN 'supernova'
                 WHEN best >= 25000 THEN 'inferno'
                 WHEN best >= 5000  THEN 'blaze'
                 WHEN best >= 1000  THEN 'flame'
                 WHEN best >= 100   THEN 'ember'
                 ELSE 'spark'
               END AS tier,
               COUNT(*) AS users
        FROM (
          SELECT username, MAX(total_cost) AS best
          FROM submissions
          WHERE flagged_for_review IS NOT TRUE
          GROUP BY 1
        ) u
        GROUP BY 1
      ) x
    ), '[]'::jsonb),
    'tools', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('tool', tool, 'users', users) ORDER BY users DESC)
      FROM (
        SELECT t.tool, COUNT(DISTINCT s.username) AS users
        FROM submissions s, unnest(s.tools) AS t(tool)
        WHERE s.flagged_for_review IS NOT TRUE
        GROUP BY t.tool
      ) x
    ), '[]'::jsonb),
    'models', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('model', model, 'users', users) ORDER BY users DESC)
      FROM (
        SELECT m.model, COUNT(DISTINCT s.username) AS users
        FROM submissions s, unnest(s.models_used) AS m(model)
        WHERE s.flagged_for_review IS NOT TRUE
          AND m.model IS NOT NULL AND m.model <> ''
        GROUP BY m.model
        ORDER BY COUNT(DISTINCT s.username) DESC
        LIMIT 20
      ) x
    ), '[]'::jsonb),
    'modelSpend', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('model', model, 'cost', cost) ORDER BY cost DESC)
      FROM (
        SELECT mb->>'modelName' AS model, SUM((mb->>'cost')::numeric) AS cost
        FROM daily_breakdowns d
        JOIN submissions s ON s.id = d.submission_id,
        LATERAL jsonb_array_elements(d.model_breakdowns) mb
        WHERE s.flagged_for_review IS NOT TRUE
          AND d.model_breakdowns IS NOT NULL
          AND mb->>'modelName' IS NOT NULL
        GROUP BY 1
        ORDER BY 2 DESC
        LIMIT 20
      ) x
    ), '[]'::jsonb)
  );
$$;

-- ============================================================================
-- COMPUTE: one month (018 body; the month is now a date range)
-- ============================================================================
-- 018 kept rows where p_month ~ '^\d{4}-\d{2}$' AND to_char(date) = p_month.
-- to_char only ever yields ASCII digits and months 01-12, so a row matched
-- exactly when p_month is ^[0-9]{4}-(0[1-9]|1[0-2])$ and the date falls in
-- that month. bounds checks that stricter pattern before to_date() sees the
-- string (to_date raises on '2026-13'; year 0000, which to_char never prints,
-- is kept from it too); anything else gives a NULL first_day,
-- no rows, and the same all-zero object 018 returned, 'month' echoed as given.

CREATE OR REPLACE FUNCTION compute_month_stats(p_month TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH bounds AS (
    SELECT CASE WHEN p_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
                 AND left(p_month, 4) <> '0000'
                THEN to_date(p_month || '-01', 'YYYY-MM-DD') END AS first_day
  ),
  month_days AS (
    SELECT d.date,
           d.total_cost,
           d.total_tokens,
           d.input_tokens,
           d.output_tokens,
           d.cache_read_tokens,
           d.cache_creation_tokens,
           d.agents,
           d.model_breakdowns,
           s.username
    FROM bounds b
    JOIN daily_breakdowns d
      ON d.date >= b.first_day
     AND d.date < (b.first_day + INTERVAL '1 month')::date
    JOIN submissions s ON s.id = d.submission_id
    WHERE s.flagged_for_review IS NOT TRUE
      AND d.estimated IS NOT TRUE
  ),
  per_user AS (
    SELECT username,
           SUM(total_cost) AS cost,
           SUM(total_tokens) AS tokens,
           COUNT(DISTINCT date) AS active_days
    FROM month_days
    GROUP BY username
  )
  SELECT jsonb_build_object(
    'month', p_month,
    'cost', COALESCE((SELECT SUM(total_cost) FROM month_days), 0),
    'tokens', COALESCE((SELECT SUM(total_tokens) FROM month_days), 0),
    'outputTokens', COALESCE((SELECT SUM(output_tokens) FROM month_days), 0),
    'cacheReadTokens', COALESCE((SELECT SUM(cache_read_tokens) FROM month_days), 0),
    'users', (SELECT COUNT(*) FROM per_user),
    'activeDays', (SELECT COUNT(DISTINCT date) FROM month_days),
    'medianUserCost', COALESCE((
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY cost) FROM per_user
    ), 0),
    'p90UserCost', COALESCE((
      SELECT percentile_cont(0.9) WITHIN GROUP (ORDER BY cost) FROM per_user
    ), 0),
    'topSpenders', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'username', username, 'cost', cost, 'tokens', tokens, 'activeDays', active_days))
      FROM (
        SELECT * FROM per_user ORDER BY cost DESC LIMIT 10
      ) t
    ), '[]'::jsonb),
    'perTool', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('tool', tool, 'cost', cost, 'users', users) ORDER BY cost DESC)
      FROM (
        SELECT a.tool, SUM(m.total_cost) AS cost, COUNT(DISTINCT m.username) AS users
        FROM month_days m, unnest(m.agents) AS a(tool)
        GROUP BY a.tool
      ) x
    ), '[]'::jsonb),
    'perModel', COALESCE((
      SELECT jsonb_agg(jsonb_build_object('model', model, 'cost', cost) ORDER BY cost DESC)
      FROM (
        SELECT mb->>'modelName' AS model, SUM((mb->>'cost')::numeric) AS cost
        FROM month_days m,
        LATERAL jsonb_array_elements(m.model_breakdowns) mb
        WHERE m.model_breakdowns IS NOT NULL
          AND mb->>'modelName' IS NOT NULL
        GROUP BY 1
        ORDER BY 2 DESC
        LIMIT 10
      ) x
    ), '[]'::jsonb)
  );
$$;

-- ============================================================================
-- CACHE: read, recompute when stale, store
-- ============================================================================
-- p_key is 'site' or 'month:YYYY-MM' (already validated by the caller).
-- VOLATILE so each statement takes a fresh snapshot: the re-read after the
-- lock sees a payload another caller committed a moment ago.

CREATE OR REPLACE FUNCTION stats_cache_compute(p_key TEXT)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
           WHEN p_key = 'site' THEN compute_site_stats()
           ELSE compute_month_stats(substr(p_key, length('month:') + 1))
         END;
$$;

CREATE OR REPLACE FUNCTION stats_cache_get(p_key TEXT, p_max_age INTERVAL)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_stale JSONB;
  v_at TIMESTAMPTZ;
  v_payload JSONB;
BEGIN
  SELECT payload, computed_at INTO v_stale, v_at FROM stats_cache WHERE key = p_key;
  IF v_at > now() - p_max_age THEN
    RETURN v_stale;
  END IF;

  IF NOT pg_try_advisory_xact_lock(hashtext('stats_cache'), hashtext(p_key)) THEN
    -- Someone else is recomputing. Serve what we have; only a cold start
    -- computes here, and leaves the store to the lock holder.
    RETURN COALESCE(v_stale, stats_cache_compute(p_key));
  END IF;

  -- The previous holder may have committed between our read and our lock.
  SELECT payload, computed_at INTO v_stale, v_at FROM stats_cache WHERE key = p_key;
  IF v_at > now() - p_max_age THEN
    RETURN v_stale;
  END IF;

  -- A timed-out recompute must not turn a stale page into an error.
  BEGIN
    v_payload := stats_cache_compute(p_key);
  EXCEPTION WHEN query_canceled THEN
    IF v_stale IS NULL THEN
      RAISE;
    END IF;
    RETURN v_stale;
  END;

  -- A failed write must never fail the read.
  BEGIN
    INSERT INTO stats_cache (key, payload, computed_at)
    VALUES (p_key, v_payload, now())
    ON CONFLICT (key) DO UPDATE
      SET payload = EXCLUDED.payload, computed_at = EXCLUDED.computed_at;
  EXCEPTION
    WHEN read_only_sql_transaction THEN
      NULL;  -- PostgREST GET runs read-only; the next POST stores it
    WHEN query_canceled OR others THEN
      RAISE LOG 'stats_cache: could not store %: % (%)', p_key, SQLERRM, SQLSTATE;
  END;
  RETURN v_payload;
END;
$$;

-- ============================================================================
-- PUBLIC WRAPPERS: same signatures, JSON and grants as 021 / 018
-- ============================================================================

CREATE OR REPLACE FUNCTION get_site_stats()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN stats_cache_get('site', INTERVAL '15 minutes');
END;
$$;

CREATE OR REPLACE FUNCTION get_month_stats(p_month TEXT)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_current CONSTANT TEXT := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
BEGIN
  -- Cache real months only (2020-01 .. now), so callers cannot add keys.
  IF p_month IS NULL
     OR p_month !~ '^[0-9]{4}-(0[1-9]|1[0-2])$'
     OR p_month < '2020-01'
     OR p_month > v_current THEN
    RETURN compute_month_stats(p_month);
  END IF;

  RETURN stats_cache_get(
    'month:' || p_month,
    CASE WHEN p_month = v_current THEN INTERVAL '15 minutes' ELSE INTERVAL '6 hours' END
  );
END;
$$;

-- ============================================================================
-- GRANTS
-- ============================================================================
-- Supabase's default privileges grant EXECUTE on new functions to anon and
-- authenticated directly, so revoking from PUBLIC alone is not enough.

REVOKE EXECUTE ON FUNCTION compute_site_stats() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION compute_month_stats(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION stats_cache_compute(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION stats_cache_get(TEXT, INTERVAL) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION get_site_stats() TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION get_month_stats(TEXT) TO anon, authenticated, service_role;

-- ============================================================================
-- SEED
-- ============================================================================
-- Empty first so a re-run of this file never keeps a payload from an older
-- body, then warm the two rows every page reads.

DELETE FROM stats_cache;

SELECT get_site_stats() IS NOT NULL AS site_seeded,
       get_month_stats(to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM')) IS NOT NULL AS month_seeded;

NOTIFY pgrst, 'reload schema';
