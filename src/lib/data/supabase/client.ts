/**
 * Supabase Data Layer Implementation
 *
 * This implements the DataLayer interface using Supabase as the backend.
 * Used when NEXT_PUBLIC_DATABASE_BACKEND=supabase
 */

import { createClient, SupabaseClient } from "@supabase/supabase-js";
import type {
  DataLayer,
  SubmissionsService,
  ProfilesService,
  StatsService,
  SubmitData,
  LeaderboardParams,
  DateRangeLeaderboardParams,
  LeaderboardResult,
  DateRangeLeaderboardResult,
  Submission,
  DailyBreakdown,
  ProfileSummary,
  ProfileWithSubmissions,
  GlobalStats,
  SiteStats,
  MonthStats,
  UserMonthStats,
  League,
  LeagueBoardRow,
  LeaguesService,
  ClaimStatus,
  ClaimResult,
  DeleteResult,
  FindProfilesResult,
  PatternSearchOptions,
  HireListing,
  ModelBreakdown,
  TokensService,
  ApiTokenSummary,
  TokenOwner,
} from "../types";
import { generateToken, hashToken, looksLikeToken } from "@/lib/tokens";
import { monthsUserDeleted, monthOfDate, corpusCoversDay, type CorpusSize } from "@/lib/drift";
import { SupabaseRateLimiter, RateLimitError, submitRateLimitChecks } from "./rate-limiter";
import type { BurnRow } from "@/lib/spend-curve";
import { buildWorkInsightBaselines, type WorkInsightBaselines } from "@/lib/work-insights";
import {
  validateCcData,
  inferToolFromModel,
  mergeMachineContribution,
  combineContributionMaps,
  aggregateContributions,
  DEFAULT_MACHINE_ID,
  type DailyAggregate,
  type MachineContribution,
} from "@/lib/ccusage";
import { reviewReasonsFor, mergeReviewReasons } from "@/lib/review";
import { createWeeklyService, type WeeklyDataService } from "@/lib/v2/service";
import { sparkSeries } from "@/lib/profile-summary";
import { createSupabaseWeeklySource, fetchWindowTotals } from "./weekly";

// ============================================================================
// DATABASE TYPES (matching Supabase schema)
// ============================================================================

interface DbSubmission {
  id: string;
  convex_id: string | null;
  username: string;
  github_username: string | null;
  github_name: string | null;
  github_avatar: string | null;
  total_tokens: number;
  total_cost: number;
  input_tokens: number;
  output_tokens: number;
  cache_creation_tokens: number;
  cache_read_tokens: number;
  date_range_start: string;
  date_range_end: string;
  models_used: string[];
  tools: string[] | null;
  submitted_at: string;
  verified: boolean;
  source: "cli" | "oauth" | null;
  claimed_by: string | null;
  flagged_for_review: boolean | null;
  flag_reasons: string[] | null;
  /** Automatic "under review" marks (#183, migration 023). Never hides the row. */
  review_reasons?: string[] | null;
  created_at: string;
  updated_at: string;
}

interface DbDailyBreakdown {
  id: string;
  submission_id: string;
  date: string;
  input_tokens: number;
  output_tokens: number;
  cache_creation_tokens: number;
  cache_read_tokens: number;
  total_tokens: number;
  total_cost: number;
  models_used: string[];
  agents: string[] | null;
  model_breakdowns: ModelBreakdown[] | null;
  // Per-machine slices of this day, keyed by machine id. NULL on legacy rows
  // that predate per-machine tracking (#43).
  machine_contributions?: Record<string, MachineContribution> | null;
  // Distinct machines that contributed this day. Derived on the server from
  // machine_contributions and never selected from Postgres; see
  // countDayMachines.
  machine_count?: number;
}

interface DbProfile {
  id: string;
  convex_id: string | null;
  username: string;
  github_username: string | null;
  github_name: string | null;
  bio: string | null;
  avatar: string | null;
  total_submissions: number;
  best_submission_id: string | null;
  open_to_work: boolean | null;
  open_to_work_email: string | null;
  created_at: string;
  updated_at: string;
}

// ============================================================================
// TYPE CONVERSIONS
// ============================================================================

function convertDbSubmissionToSubmission(
  dbSubmission: DbSubmission,
  dailyBreakdowns: DbDailyBreakdown[]
): Submission {
  return {
    id: dbSubmission.id,
    username: dbSubmission.username,
    githubUsername: dbSubmission.github_username || undefined,
    githubName: dbSubmission.github_name || undefined,
    githubAvatar: dbSubmission.github_avatar || undefined,
    totalTokens: dbSubmission.total_tokens,
    totalCost: Number(dbSubmission.total_cost),
    inputTokens: dbSubmission.input_tokens,
    outputTokens: dbSubmission.output_tokens,
    cacheCreationTokens: dbSubmission.cache_creation_tokens,
    cacheReadTokens: dbSubmission.cache_read_tokens,
    dateRange: {
      start: dbSubmission.date_range_start,
      end: dbSubmission.date_range_end,
    },
    modelsUsed: dbSubmission.models_used || [],
    tools: dbSubmission.tools || [],
    dailyBreakdown: dailyBreakdowns.map(convertDbDailyBreakdown),
    submittedAt: new Date(dbSubmission.submitted_at).getTime(),
    verified: dbSubmission.verified,
    source: dbSubmission.source || undefined,
    claimedBy: dbSubmission.claimed_by || undefined,
    flaggedForReview: dbSubmission.flagged_for_review || undefined,
    flagReasons: dbSubmission.flag_reasons || undefined,
    reviewReasons: dbSubmission.review_reasons?.length ? dbSubmission.review_reasons : undefined,
  };
}

/** One incoming day (one machine's cc.json) as a per-machine contribution. */
function dailyEntryToContribution(
  day: SubmitData["ccData"]["daily"][number]
): MachineContribution {
  return {
    inputTokens: day.inputTokens,
    outputTokens: day.outputTokens,
    cacheCreationTokens: day.cacheCreationTokens,
    cacheReadTokens: day.cacheReadTokens,
    totalTokens: day.totalTokens,
    totalCost: day.totalCost,
    modelsUsed: day.modelsUsed,
    agents: day.agents ?? [],
    modelBreakdowns: day.modelBreakdowns,
    agentBreakdowns: day.agentBreakdowns,
  };
}

/**
 * A stored day as its per-machine map. Legacy rows (pre-#43) have no map, so
 * their columns become the unattributed slice — otherwise the first id'd
 * submission for that day would silently replace the legacy history.
 */
function storedContributions(
  row: DbDailyBreakdown | undefined
): Record<string, MachineContribution> | null {
  if (!row) return null;
  if (row.machine_contributions) return row.machine_contributions;
  return {
    [DEFAULT_MACHINE_ID]: {
      inputTokens: row.input_tokens,
      outputTokens: row.output_tokens,
      cacheCreationTokens: row.cache_creation_tokens,
      cacheReadTokens: row.cache_read_tokens,
      totalTokens: row.total_tokens,
      totalCost: Number(row.total_cost),
      modelsUsed: row.models_used || [],
      agents: row.agents || [],
      modelBreakdowns: row.model_breakdowns ?? undefined,
    },
  };
}

/**
 * Every daily_breakdowns column except `machine_contributions`, whose keys are
 * the CLI's machine IDs. Those are server-only (see /privacy), and migration
 * 017 revokes the column from the anon role, so any read that can run in the
 * browser must name its columns rather than select("*").
 */
const DAILY_PUBLIC_COLUMNS =
  "id, submission_id, date, input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens, total_tokens, total_cost, models_used, agents, model_breakdowns";

/**
 * Reduces a day's machine_contributions to a bare count so the machine IDs
 * (its keys) never reach a DailyBreakdown. The legacy default slot is not a
 * real machine, but a day always had at least one.
 */
function countDayMachines(
  contributions: Record<string, MachineContribution> | null
): number | undefined {
  if (!contributions) return undefined;
  return Math.max(1, Object.keys(contributions).filter((id) => id !== DEFAULT_MACHINE_ID).length);
}

/** The daily_breakdowns columns for one day's aggregate. */
function aggregateToDailyColumns(aggregate: DailyAggregate) {
  return {
    input_tokens: aggregate.inputTokens,
    output_tokens: aggregate.outputTokens,
    cache_creation_tokens: aggregate.cacheCreationTokens,
    cache_read_tokens: aggregate.cacheReadTokens,
    total_tokens: aggregate.totalTokens,
    total_cost: aggregate.totalCost,
    models_used: aggregate.modelsUsed,
    agents: aggregate.agents,
    model_breakdowns: aggregate.modelBreakdowns ?? null,
  };
}

function convertDbDailyBreakdown(db: DbDailyBreakdown): DailyBreakdown {
  return {
    date: db.date,
    inputTokens: db.input_tokens,
    outputTokens: db.output_tokens,
    cacheCreationTokens: db.cache_creation_tokens,
    cacheReadTokens: db.cache_read_tokens,
    totalTokens: db.total_tokens,
    totalCost: Number(db.total_cost),
    modelsUsed: db.models_used || [],
    agents: db.agents || [],
    modelBreakdowns: db.model_breakdowns || undefined,
    ...(db.machine_count !== undefined ? { machineCount: db.machine_count } : {}),
  };
}

// ============================================================================
// PAGINATION
// ============================================================================

/**
 * PostgREST caps every response at the project's `db-max-rows` (1000 by
 * default), and it does so *silently* — a larger `.limit()` is not an error,
 * it just returns the cap. Truncation here is worse than a partial result:
 * callers that group rows by submission see a submission with zero rows and
 * skip it entirely, so a user disappears rather than showing a low total.
 *
 * Page explicitly instead. The caller supplies a builder so the ordering is
 * applied to its own query — a stable order is what makes paging correct, and
 * without one it is arbitrary which rows survive.
 */
/**
 * Minimum lifetime spend before a submission is ranked on tokens-per-dollar.
 *
 * Measured against the live board: unfiltered, the top of the efficiency
 * ranking was a $0.01 submission at 7M tokens/$ against a median of 1.2M —
 * the ratio of a rounding error, not a way of working. At $100 the ranking
 * spans real usage ($112 to $11K of spend) and reads as a genuine second axis.
 */
export const EFFICIENCY_MIN_COST = 100;

const PAGE_SIZE = 1000;

/** Refusal for an unverified submission to a verified username (see findTargetSubmission). */
export const VERIFIED_PROFILE_ERROR = "is verified";
function verifiedProfileMessage(username: string): string {
  return `@${username} ${VERIFIED_PROFILE_ERROR}, so submissions to it need to be signed. Run \`npx viberank-cli login\`, then submit again.`;
}
/**
 * An ilike pattern that matches `value` literally, case aside. `%` and `_`
 * are LIKE wildcards and PostgREST also reads `*` as `%`, so without this
 * `/profile/%` would match every profile.
 */
export function likeLiteral(value: string): string {
  return value.replace(/[\\%_*]/g, "\\$&");
}

/**
 * The one profile a case-insensitive username resolves to.
 *
 * `profiles.username` is unique case-sensitively, and an X-GitHub-User header
 * arrives in whatever casing the submitter typed, so the same handle can own
 * several rows (`Name` and `name`). Reading those with `.single()` errors on
 * every one of them, so each casing 404'd. Pick deterministically, not by the
 * URL's casing, so every casing lands on the same profile: the row with the
 * most submissions, then the oldest.
 */
export function pickCanonicalProfile<
  T extends Pick<DbProfile, "total_submissions" | "created_at">,
>(rows: T[] | null | undefined): T | null {
  if (!rows || rows.length === 0) return null;
  return [...rows].sort(
    (a, b) =>
      (b.total_submissions ?? 0) - (a.total_submissions ?? 0) ||
      Date.parse(a.created_at) - Date.parse(b.created_at)
  )[0];
}

const MAX_ROWS = 200_000;

export async function fetchAllPages<T>(
  buildPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  context: string
): Promise<T[]> {
  const all: T[] = [];

  while (all.length < MAX_ROWS) {
    const { data, error } = await buildPage(all.length, all.length + PAGE_SIZE - 1);

    // A failed page must not look like the end of the data. Silently breaking
    // here would reintroduce the truncation this helper exists to prevent.
    if (error) {
      throw new Error(`Failed to query ${context}: ${error.message}`);
    }
    if (!data || data.length === 0) break;

    // Advance by what the server actually returned, and stop only on an empty
    // page. Stopping at `length < PAGE_SIZE` would assume `db-max-rows` is at
    // least PAGE_SIZE — if it were configured lower, every page would come
    // back short and we'd silently truncate at the first one. The cost is one
    // extra empty request per query, which is the right trade for a helper
    // whose entire job is to not lose rows.
    all.push(...data);
  }

  if (all.length >= MAX_ROWS) {
    console.error(
      `fetchAllPages hit the ${MAX_ROWS}-row ceiling for ${context}; results are truncated.`
    );
  }

  return all;
}

/**
 * `.in("col", ids)` is serialised into the query string, so a large id list
 * builds a URL the server refuses. Measured against production: ~350 UUIDs is
 * the ceiling, and past it the request fails outright rather than degrading.
 *
 * That failure was invisible — callers destructured `{ data }` and read a
 * null as "no rows", so `getGlobalStats` silently reported 0 days tracked and
 * the date-range leaderboard returned an empty board. Chunk well under the
 * limit and page each chunk.
 */
const IN_FILTER_CHUNK = 200;

async function fetchAllByIds<T>(
  ids: string[],
  buildPage: (
    chunk: string[],
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  context: string
): Promise<T[]> {
  if (ids.length === 0) return [];

  const all: T[] = [];
  for (let i = 0; i < ids.length; i += IN_FILTER_CHUNK) {
    const chunk = ids.slice(i, i + IN_FILTER_CHUNK);
    const rows = await fetchAllPages<T>(
      (from, to) => buildPage(chunk, from, to),
      context
    );
    all.push(...rows);
  }
  return all;
}

// ============================================================================
// RECOMPUTE: days with an unattributed slice beside id'd ones
// ============================================================================

export interface RecomputedSubmission {
  submissionId: string;
  username: string;
  days: number;
  costBefore: number;
  costAfter: number;
  /** Written in this call; false for a dry run or past `limit`. */
  applied: boolean;
}

/**
 * Whether a recomputed day may replace the stored one: no lower on any field
 * and higher on cost or tokens. A stored day above its recomputation is a
 * manual repair or an older, larger observation, and merges are lossless, so
 * the recompute only ever raises days.
 */
export function raisesStoredDay(
  aggregate: DailyAggregate,
  row: Pick<
    DbDailyBreakdown,
    "input_tokens" | "output_tokens" | "cache_creation_tokens" | "cache_read_tokens" | "total_tokens" | "total_cost"
  >
): boolean {
  // numeric columns round-trip through float; don't let that read as a change
  const EPS = 1e-6;
  const pairs: [number, number][] = [
    [aggregate.inputTokens, Number(row.input_tokens) || 0],
    [aggregate.outputTokens, Number(row.output_tokens) || 0],
    [aggregate.cacheCreationTokens, Number(row.cache_creation_tokens) || 0],
    [aggregate.cacheReadTokens, Number(row.cache_read_tokens) || 0],
    [aggregate.totalTokens, Number(row.total_tokens) || 0],
    [aggregate.totalCost, Number(row.total_cost) || 0],
  ];
  if (pairs.some(([next, stored]) => next < stored - EPS)) return false;
  const higherCost = aggregate.totalCost > (Number(row.total_cost) || 0) + 0.005;
  const higherTokens = aggregate.totalTokens > (Number(row.total_tokens) || 0);
  return higherCost || higherTokens;
}

/**
 * Re-derive stored days that hold an unattributed slice next to id'd ones.
 * Aggregates are written when a day is submitted, so a change to how
 * `aggregateContributions` combines slices only reaches the days a user
 * happens to re-submit. This brings the rest in line. Dry run unless `apply`.
 *
 * Only such mixed days can change: a default-only day (including every
 * legacy row with no per-machine map) aggregates to itself either way. A day
 * is written only when `raisesStoredDay` holds; it is never lowered.
 * Back up the affected rows before `apply`. Idempotent, so `limit` lets a caller with a time budget apply the largest
 * changes first and call again until nothing is left.
 */
export async function recomputeUnattributedDays(
  client: SupabaseClient,
  { apply, limit = Infinity }: { apply: boolean; limit?: number }
): Promise<RecomputedSubmission[]> {
  const rows = await fetchAllPages<DbDailyBreakdown>(
    (from, to) =>
      client
        .from("daily_breakdowns")
        .select("*")
        .not(`machine_contributions->${DEFAULT_MACHINE_ID}`, "is", null)
        .order("id", { ascending: true })
        .range(from, to),
    "daily breakdowns with an unattributed slice"
  );

  const changed = new Map<string, { row: DbDailyBreakdown; aggregate: DailyAggregate }[]>();
  for (const row of rows) {
    const contributions = row.machine_contributions;
    if (!contributions || Object.keys(contributions).length < 2) continue;
    const aggregate = aggregateContributions(contributions);
    if (!raisesStoredDay(aggregate, row)) continue;
    const list = changed.get(row.submission_id) ?? [];
    list.push({ row, aggregate });
    changed.set(row.submission_id, list);
  }
  if (changed.size === 0) return [];

  const submissions = await fetchAllByIds<Pick<DbSubmission, "id" | "username" | "total_cost">>(
    [...changed.keys()],
    (chunk, from, to) =>
      client
        .from("submissions")
        .select("id, username, total_cost")
        .in("id", chunk)
        .order("id", { ascending: true })
        .range(from, to),
    "submissions to recompute"
  );

  const report: RecomputedSubmission[] = submissions.map((submission) => {
    const days = changed.get(submission.id) ?? [];
    const delta = days.reduce(
      (acc, { row, aggregate }) => acc + aggregate.totalCost - Number(row.total_cost),
      0
    );
    return {
      submissionId: submission.id,
      username: submission.username,
      days: days.length,
      costBefore: Number(submission.total_cost),
      costAfter: Number(submission.total_cost) + delta,
      applied: false,
    };
  });
  report.sort((a, b) => b.costAfter - b.costBefore - (a.costAfter - a.costBefore));

  if (!apply) return report;

  for (const entry of report.slice(0, limit)) {
    for (const { row, aggregate } of changed.get(entry.submissionId) ?? []) {
      const { error } = await client
        .from("daily_breakdowns")
        .update(aggregateToDailyColumns(aggregate))
        .eq("id", row.id);
      if (error) throw new Error(`Failed to update day ${row.id}: ${error.message}`);
    }

    // Totals from the rows themselves, as every merge path does, so the
    // parent can't drift from its days.
    const all = await fetchAllPages<DbDailyBreakdown>(
      (from, to) =>
        client
          .from("daily_breakdowns")
          .select("*")
          .eq("submission_id", entry.submissionId)
          .order("date", { ascending: true })
          .range(from, to),
      "daily breakdowns for recomputed totals"
    );
    const sum = (pick: (d: DbDailyBreakdown) => number) =>
      all.reduce((acc, d) => acc + Number(pick(d) || 0), 0);
    const { error } = await client
      .from("submissions")
      .update({
        total_cost: sum((d) => d.total_cost),
        total_tokens: sum((d) => d.total_tokens),
        input_tokens: sum((d) => d.input_tokens),
        output_tokens: sum((d) => d.output_tokens),
        cache_creation_tokens: sum((d) => d.cache_creation_tokens),
        cache_read_tokens: sum((d) => d.cache_read_tokens),
      })
      .eq("id", entry.submissionId);
    if (error) throw new Error(`Failed to update submission ${entry.submissionId}: ${error.message}`);
    entry.applied = true;
  }

  return report;
}

// ============================================================================
// SUPABASE SUBMISSIONS SERVICE
// ============================================================================

/** The slice of the rate limiter this service needs — injectable for tests. */
type RateLimitChecker = Pick<SupabaseRateLimiter, "checkLimit">;

export class SupabaseSubmissionsService implements SubmissionsService {
  private client: SupabaseClient;
  private rateLimiter: RateLimitChecker;

  constructor(
    client: SupabaseClient,
    rateLimiter: RateLimitChecker = new SupabaseRateLimiter(client)
  ) {
    this.client = client;
    this.rateLimiter = rateLimiter;
  }

  async submit(data: SubmitData): Promise<string> {
    // Validate before touching the rate limiter: a rejected submission must not
    // spend the user's hourly slot, or fixing the data means waiting an hour
    // to find out whether the fix worked (#150).
    this.validateSubmitData(data);

    // Resolved before the limiter for the same reason: a submission refused
    // for targeting a verified profile shouldn't cost the hourly slot either.
    const existing = await this.findTargetSubmission(data);
    const existingSubmissions = existing ? [existing] : [];

    // Per machine (or per web upload) first, then the username's overall
    // ceiling; see submitRateLimitChecks for why the slots are split.
    for (const check of submitRateLimitChecks(data)) {
      const result = await this.rateLimiter.checkLimit(check.limitType, check.key);
      if (!result.allowed) {
        const retryAt = result.retryAfter || Date.now() + 3600000;
        throw new RateLimitError(check.scope, (retryAt - Date.now()) / 1000);
      }
    }

    // Extract date range and models
    const dates = data.ccData.daily.map((d) => d.date).sort();
    const dateRangeStart = dates[0] || "";
    const dateRangeEnd = dates[dates.length - 1] || "";
    const modelsUsed = Array.from(
      new Set(data.ccData.daily.flatMap((day) => day.modelsUsed))
    );
    // Tools/agents contributing to this submission (claude, codex, …).
    const tools =
      data.ccData.tools ??
      Array.from(new Set(data.ccData.daily.flatMap((day) => day.agents ?? [])));

    // Identify the contributing machine so overlapping dates from distinct
    // machines sum while a same-machine re-submit replaces only its slice (#43).
    // Web uploads / older CLIs send no id ("default"): unattributable, so
    // they replace the whole day rather than sum against id'd slices (#81).
    const machineId = data.machineId || DEFAULT_MACHINE_ID;

    let submissionId: string;

    if (existingSubmissions && existingSubmissions.length > 0) {
      // Merge with existing submission
      submissionId = await this.mergeWithExisting(
        existingSubmissions[0],
        data,
        dateRangeStart,
        dateRangeEnd,
        modelsUsed,
        tools,
        machineId
      );
    } else {
      // Create new submission
      submissionId = await this.createNewSubmission(
        data,
        dateRangeStart,
        dateRangeEnd,
        modelsUsed,
        tools,
        machineId
      );
    }

    // Mark unusual (not invalid) submissions for a maintainer's look (#183).
    // Like the profile projection below, this must never fail an accepted write.
    try {
      await this.markForReview(submissionId, data, existing);
    } catch (reviewError) {
      console.error("Review marking failed after the submission was accepted:", reviewError);
    }

    // The submission is durable by this point. The profile row is a projection
    // of it, so a failure here must be logged rather than raised: turning an
    // accepted submission into a client-visible error is what pushes users to
    // retry a write that already landed (#93).
    try {
      await this.updateProfile(data, submissionId, !existingSubmissions?.length);
    } catch (profileError) {
      console.error(
        "Profile update failed after the submission was accepted:",
        profileError
      );
    }

    return submissionId;
  }

  private async markForReview(
    submissionId: string,
    data: SubmitData,
    previous: DbSubmission | null
  ): Promise<void> {
    const days = await fetchAllPages<{ date: string; total_cost: number }>(
      (from, to) =>
        this.client
          .from("daily_breakdowns")
          .select("date, total_cost")
          .eq("submission_id", submissionId)
          .order("date")
          .range(from, to),
      "days for review"
    );
    const costByDate = new Map(days.map((d) => [d.date, Number(d.total_cost)]));
    const incomingDates = new Set(data.ccData.daily.map((d) => d.date));
    const reasons = reviewReasonsFor({
      incomingDays: [...incomingDates].map((date) => ({ date, totalCost: costByDate.get(date) ?? 0 })),
      history: data.ccData.daily,
      isFirstSubmission: previous === null,
      allDayCosts: [...costByDate.values()],
      previousTotal: previous ? Number(previous.total_cost) : 0,
      newTotal: [...costByDate.values()].reduce((sum, cost) => sum + cost, 0),
    });
    if (reasons.length === 0) return;

    const { data: row, error } = await this.client
      .from("submissions")
      .select("review_reasons")
      .eq("id", submissionId)
      .single();
    // Before migration 023 the column doesn't exist; marking is best effort.
    if (error) throw new Error(`Failed to read review state: ${error.message}`);
    const merged = mergeReviewReasons(row?.review_reasons as string[] | null, reasons);
    const { error: updateError } = await this.client
      .from("submissions")
      .update({ review_reasons: merged })
      .eq("id", submissionId);
    if (updateError) throw new Error(`Failed to mark for review: ${updateError.message}`);
  }

  /** Admin: a maintainer looked, so drop the automatic marks (#183). */
  async clearReview(id: string): Promise<{ success: boolean }> {
    const { error } = await this.client.from("submissions").update({ review_reasons: null }).eq("id", id);
    if (error) throw new Error(`Failed to clear review: ${error.message}`);
    return { success: true };
  }

  /**
   * The one row a submission belongs in. Rows used to be keyed by source and
   * overlapping date range, so a user who switched from web upload to the CLI,
   * or whose ranges didn't overlap, got a second row — 79 users had 171 rows,
   * and the board ranked each row separately. Per-machine slices already make
   * one row safe to share, so every submission from a user lands in the same
   * row, with one exception:
   *
   * An unverified submission is only a claim to the username, so it never
   * writes into a verified row — before, it could, and it flipped the row back
   * to unverified. Once a username is verified, unverified submissions under
   * it are refused with a pointer to `login` instead.
   */
  private async findTargetSubmission(data: SubmitData): Promise<DbSubmission | null> {
    const { data: rows, error } = await this.client
      .from("submissions")
      .select("*")
      .ilike("username", data.username)
      .order("total_cost", { ascending: false })
      .limit(100);

    if (error) {
      throw new Error(`Failed to query existing submissions: ${error.message}`);
    }

    const verifiedRow = (rows ?? []).find((row) => row.verified);
    const unverifiedRow = (rows ?? []).find((row) => !row.verified);

    if (data.verified) return verifiedRow ?? unverifiedRow ?? null;
    if (verifiedRow) throw new Error(verifiedProfileMessage(data.username));
    return unverifiedRow ?? null;
  }

  private validateSubmitData(data: SubmitData): void {
    // All validation lives in the shared, unit-tested validator so every
    // ingestion path enforces the same rules. Data arrives already normalized
    // (period→date, deduped) from src/lib/ccusage.normalizeCcData.
    validateCcData(data.ccData as Parameters<typeof validateCcData>[0]);
  }

  /**
   * Compare the client's per-month corpus against what this machine last
   * reported, and return the months whose lower totals should be honoured.
   *
   * Best effort throughout: a client that sends no corpus, or a table that
   * isn't migrated yet, yields an empty set — which is #111's behaviour, so
   * the worst case is the status quo rather than a failed submission.
   */
  private async classifyCorpusDrift(
    data: SubmitData,
    machineId: string
  ): Promise<Set<string>> {
    const incoming = data.corpus;
    if (!incoming || Object.keys(incoming).length === 0) return new Set();

    // Only a corpus counted in the same directory is comparable. One machine
    // can have two submitters that count different folders (a script over a
    // folder merged from several hosts, and this CLI over ~/.claude/projects);
    // across scopes a smaller count is not a deletion.
    const scope = data.corpusScope ?? "";

    try {
      let scoped = true;
      let { data: rows, error } = await this.client
        .from("corpus_observations")
        .select("month, files, bytes")
        .ilike("username", data.username)
        .eq("machine_id", machineId)
        .eq("scope", scope);

      // Before migration 019 there is no scope column: compare as before.
      if (error && MISSING_COLUMN_CODES.has(error.code)) {
        scoped = false;
        ({ data: rows, error } = await this.client
          .from("corpus_observations")
          .select("month, files, bytes")
          .ilike("username", data.username)
          .eq("machine_id", machineId));
      }

      if (error) {
        if (MISSING_TABLE_CODES.has(error.code)) return new Set();
        console.error("Corpus lookup failed:", error.message);
        return new Set();
      }

      const prior: Record<string, CorpusSize> = {};
      for (const row of rows ?? []) {
        prior[row.month] = { files: Number(row.files), bytes: Number(row.bytes) };
      }

      const deleted = monthsUserDeleted(prior, incoming);

      // Record the new observation so the next submission has something to
      // compare against. Upsert on the natural key rather than delete-insert,
      // so a failure here cannot leave the machine with no history at all.
      const { error: upsertError } = await this.client.from("corpus_observations").upsert(
        Object.entries(incoming).map(([month, size]) => ({
          username: data.username,
          machine_id: machineId,
          ...(scoped ? { scope } : {}),
          month,
          files: Math.max(0, Math.trunc(Number(size.files) || 0)),
          bytes: Math.max(0, Math.trunc(Number(size.bytes) || 0)),
          observed_at: new Date().toISOString(),
        })),
        { onConflict: scoped ? "username,machine_id,scope,month" : "username,machine_id,month" }
      );
      if (upsertError) console.error("Corpus observation upsert failed:", upsertError.message);

      if (deleted.size > 0) {
        console.warn(
          `Corpus shrank for ${data.username} (machine ${machineId}, scope ${scope || "none"}) in ${[...deleted].join(", ")} — honouring the lower totals rather than holding the high-water mark (#112).`
        );
      }

      return deleted;
    } catch (error) {
      console.error("Corpus classification failed:", error);
      return new Set();
    }
  }

  private async mergeWithExisting(
    existing: DbSubmission,
    data: SubmitData,
    dateRangeStart: string,
    dateRangeEnd: string,
    modelsUsed: string[],
    tools: string[],
    machineId: string
  ): Promise<string> {
    // Totals below are recomputed from this map and written back to the parent
    // row, so a truncated read would silently shrink the user's totals. Page it.
    const existingDaily = await fetchAllPages<DbDailyBreakdown>(
      (from, to) =>
        this.client
          .from("daily_breakdowns")
          .select("*")
          .eq("submission_id", existing.id)
          .order("date", { ascending: true })
          .range(from, to),
      "existing daily breakdowns"
    );

    // Create a map of existing daily data
    const dailyMap = new Map<string, DbDailyBreakdown>();
    existingDaily.forEach((day) => dailyMap.set(day.date, day));

    // Fold each incoming day into the existing per-machine map. A day from a new
    // machine adds a slice (sums); a re-submit from the same machine replaces
    // only its own slice (no double-count). #43
    //
    // Build every row first, then write them in one request. This used to be a
    // round-trip per day, which put a multi-year history past the request
    // budget even though each individual write was fast (#93).
    // Which months the user actually cleared, as opposed to months the runtime
    // rewrote (#112). Only the first should be allowed to lower a stored
    // total; #111 held the high-water mark for both, which meant a deliberate
    // deletion left behind a figure the user meant to erase.
    const deletedMonths = await this.classifyCorpusDrift(data, machineId);

    // Days where a re-report came in lower than what we already had, i.e.
    // Claude Code rewrote its own transcript between runs (#83). Counted so
    // the submission response can tell the user rather than silently keeping
    // the higher number.
    const driftedDays: string[] = [];

    const dailyRows = data.ccData.daily.map((day) => {
      const prior = dailyMap.get(day.date);
      const { contributions, aggregate, retainedPrior } = mergeMachineContribution(
        storedContributions(prior),
        machineId,
        dailyEntryToContribution(day),
        // A day inside a month the user cleared takes the lower number — but
        // only if the corpus is evidence about that day. The scan covers
        // ~/.claude/projects alone, so a Codex or Gemini day in the same month
        // keeps its high-water mark regardless of what happened to Claude's
        // transcripts.
        deletedMonths.has(monthOfDate(day.date) ?? "") && corpusCoversDay(day.agents)
      );
      if (retainedPrior) driftedDays.push(day.date);

      const dailyData = {
        submission_id: existing.id,
        date: day.date,
        input_tokens: aggregate.inputTokens,
        output_tokens: aggregate.outputTokens,
        cache_creation_tokens: aggregate.cacheCreationTokens,
        cache_read_tokens: aggregate.cacheReadTokens,
        total_tokens: aggregate.totalTokens,
        total_cost: aggregate.totalCost,
        models_used: aggregate.modelsUsed,
        agents: aggregate.agents,
        model_breakdowns: aggregate.modelBreakdowns ?? null,
        machine_contributions: contributions,
      };

      dailyMap.set(day.date, dailyData as DbDailyBreakdown);
      return dailyData;
    });

    // Upserting on the UNIQUE(submission_id, date) constraint collapses the old
    // insert-or-update branch: the constraint decides, not a prior read.
    if (dailyRows.length > 0) {
      const { error: dailyUpsertError } = await this.client
        .from("daily_breakdowns")
        .upsert(dailyRows, { onConflict: "submission_id,date" });

      if (dailyUpsertError) {
        throw new Error(
          `Failed to update daily breakdowns: ${dailyUpsertError.message}`
        );
      }
    }

    // Recalculate totals from all daily data
    const allDaily = Array.from(dailyMap.values());
    const totals = allDaily.reduce(
      (acc, day) => ({
        inputTokens: acc.inputTokens + day.input_tokens,
        outputTokens: acc.outputTokens + day.output_tokens,
        cacheCreationTokens: acc.cacheCreationTokens + day.cache_creation_tokens,
        cacheReadTokens: acc.cacheReadTokens + day.cache_read_tokens,
        totalTokens: acc.totalTokens + day.total_tokens,
        totalCost: acc.totalCost + Number(day.total_cost),
      }),
      {
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        totalCost: 0,
      }
    );

    // Update date range
    const allDates = allDaily.map((d) => d.date).sort();
    const newDateRangeStart = allDates[0] || dateRangeStart;
    const newDateRangeEnd = allDates[allDates.length - 1] || dateRangeEnd;

    // Merge models and tools
    const allModels = Array.from(
      new Set([...(existing.models_used || []), ...modelsUsed])
    );
    const allTools = Array.from(
      new Set([...(existing.tools || []), ...tools])
    ).sort();

    // Update submission
    const { error: submissionUpdateError } = await this.client
      .from("submissions")
      .update({
        github_username: data.githubUsername,
        github_name: data.githubName,
        github_avatar: data.githubAvatar,
        total_tokens: totals.totalTokens,
        total_cost: totals.totalCost,
        input_tokens: totals.inputTokens,
        output_tokens: totals.outputTokens,
        cache_creation_tokens: totals.cacheCreationTokens,
        cache_read_tokens: totals.cacheReadTokens,
        date_range_start: newDateRangeStart,
        date_range_end: newDateRangeEnd,
        models_used: allModels,
        tools: allTools,
        submitted_at: new Date().toISOString(),
        verified: data.verified,
        source: data.source,
      })
      .eq("id", existing.id);

    if (submissionUpdateError) {
      throw new Error(
        `Failed to update existing submission: ${submissionUpdateError.message}`
      );
    }

    if (driftedDays.length > 0) {
      console.warn(
        `Usage drift for ${data.username}: ${driftedDays.length} day(s) re-reported lower than stored and kept at the earlier figure (#83).`,
        driftedDays.slice(0, 10)
      );
    }

    return existing.id;
  }

  private async createNewSubmission(
    data: SubmitData,
    dateRangeStart: string,
    dateRangeEnd: string,
    modelsUsed: string[],
    tools: string[],
    machineId: string
  ): Promise<string> {
    // Insert submission
    const { data: submission, error } = await this.client
      .from("submissions")
      .insert({
        username: data.username,
        github_username: data.githubUsername,
        github_name: data.githubName,
        github_avatar: data.githubAvatar,
        total_tokens: data.ccData.totals.totalTokens,
        total_cost: data.ccData.totals.totalCost,
        input_tokens: data.ccData.totals.inputTokens,
        output_tokens: data.ccData.totals.outputTokens,
        cache_creation_tokens: data.ccData.totals.cacheCreationTokens,
        cache_read_tokens: data.ccData.totals.cacheReadTokens,
        date_range_start: dateRangeStart,
        date_range_end: dateRangeEnd,
        models_used: modelsUsed,
        tools: tools,
        submitted_at: new Date().toISOString(),
        verified: data.verified,
        source: data.source,
      })
      .select()
      .single();

    if (error || !submission) {
      throw new Error("Failed to create submission: " + error?.message);
    }

    // Insert daily breakdowns. Seed each day's per-machine map with this
    // machine's slice so a later submission from another machine sums (#43).
    const dailyRows = data.ccData.daily.map((day) => ({
      submission_id: submission.id,
      date: day.date,
      input_tokens: day.inputTokens,
      output_tokens: day.outputTokens,
      cache_creation_tokens: day.cacheCreationTokens,
      cache_read_tokens: day.cacheReadTokens,
      total_tokens: day.totalTokens,
      total_cost: day.totalCost,
      models_used: day.modelsUsed,
      agents: day.agents ?? [],
      model_breakdowns: day.modelBreakdowns ?? null,
      machine_contributions: { [machineId]: dailyEntryToContribution(day) },
    }));

    const { error: dailyError } = await this.client
      .from("daily_breakdowns")
      .insert(dailyRows);

    if (dailyError) {
      // Roll back the parent submission so we don't leave a half-written row.
      await this.client.from("submissions").delete().eq("id", submission.id);
      throw new Error("Failed to create daily breakdowns: " + dailyError.message);
    }

    return submission.id;
  }

  private async updateProfile(
    data: SubmitData,
    submissionId: string,
    isNewSubmission: boolean
  ): Promise<void> {
    // Case-insensitive, like findTargetSubmission: the submission already
    // merged into the row for any casing of this handle, so an exact match
    // here would insert a second profile for `name` beside `Name` — which
    // made every casing of that profile 404.
    const { data: candidates, error: profileQueryError } = await this.client
      .from("profiles")
      .select("*")
      .ilike("username", likeLiteral(data.username))
      .limit(10);

    if (profileQueryError) {
      throw new Error(`Failed to query profile: ${profileQueryError.message}`);
    }

    const existingProfile = pickCanonicalProfile(candidates as DbProfile[] | null);

    if (existingProfile) {
      const updates: Record<string, unknown> = {
        best_submission_id: submissionId,
        // Keep the handle's stored casing: a header typed as `name` must not
        // relabel `Name`, and github_username is unique case-sensitively.
        github_username: existingProfile.github_username || data.githubUsername,
        github_name: data.githubName,
        avatar: data.githubAvatar,
      };

      if (isNewSubmission) {
        updates.total_submissions = existingProfile.total_submissions + 1;
      }

      const { error: profileUpdateError } = await this.client
        .from("profiles")
        .update(updates)
        .eq("id", existingProfile.id);

      if (profileUpdateError) {
        throw new Error(`Failed to update profile: ${profileUpdateError.message}`);
      }
    } else {
      const { error: profileInsertError } = await this.client
        .from("profiles")
        .insert({
          username: data.username,
          github_username: data.githubUsername,
          github_name: data.githubName,
          avatar: data.githubAvatar,
          total_submissions: 1,
          best_submission_id: submissionId,
        });

      if (profileInsertError) {
        throw new Error(`Failed to create profile: ${profileInsertError.message}`);
      }
    }
  }

  async deleteOwn(username: string, submissionId: string): Promise<boolean> {
    // Ownership check and delete in one statement: the filter is the guard.
    // Covers rows submitted as this user and unverified rows they claimed.
    const { data, error } = await this.client
      .from("submissions")
      .delete()
      .eq("id", submissionId)
      .or(`username.eq.${username},claimed_by.eq.${username}`)
      .select("id, username");
    if (error) throw new Error(`deleteOwn failed: ${error.message}`);
    if (!data || data.length === 0) return false;

    // Keep the profile's cached rollups honest.
    const owner = data[0].username;
    const { data: remaining } = await this.client
      .from("submissions")
      .select("id, total_cost")
      .eq("username", owner)
      .order("total_cost", { ascending: false });
    await this.client
      .from("profiles")
      .update({
        total_submissions: remaining?.length ?? 0,
        best_submission_id: remaining?.[0]?.id ?? null,
      })
      .eq("username", owner);
    return true;
  }

  /** One leaderboard page, ordered by `orderColumn`, with every filter applied. */
  private buildLeaderboardQuery(
    params: LeaderboardParams,
    sortBy: NonNullable<LeaderboardParams["sortBy"]>,
    orderColumn: string,
    offset: number,
    pageSize: number,
    includeFlagged: boolean
  ) {
    let query = this.client
      .from("submissions")
      .select("*", { count: "exact" })
      .order(orderColumn, { ascending: false, nullsFirst: false })
      .range(offset, offset + pageSize - 1);

    if (!includeFlagged) {
      query = query.or("flagged_for_review.is.null,flagged_for_review.eq.false");
    }

    // Filter to submissions that used a given tool (GIN-indexed array contains).
    if (params.tool) {
      query = query.contains("tools", [params.tool]);
    }

    if (params.verifiedOnly) {
      query = query.eq("verified", true);
    }

    // The spend floor is part of what the efficiency board *means*: below it
    // the ratio is rounding noise rather than a signal about how someone
    // works (a $0.01 submission scored 7M tokens/$ against a median of 1.2M).
    // Applied as a filter so the count and hasMore agree with the rows.
    if (sortBy === "efficiency") {
      query = query.gte("total_cost", EFFICIENCY_MIN_COST);
    }

    return query;
  }

  async getLeaderboard(params: LeaderboardParams): Promise<LeaderboardResult> {
    const sortBy = params.sortBy || "cost";
    const page = params.page || 0;
    const pageSize = Math.min(params.pageSize || 25, 50);
    const offset = page * pageSize;
    const includeFlagged = params.includeFlagged || false;

    // Efficiency is ranked on the volume-weighted efficiency_score (020, see
    // src/lib/efficiency.ts) with a spend floor, so a short cheap history
    // can't outrank a long one; before 020 is applied, on the raw ratio (011).
    const run = (orderColumn: string) => this.buildLeaderboardQuery(params, sortBy, orderColumn, offset, pageSize, includeFlagged);
    let result = await run(
      sortBy === "cost" ? "total_cost" : sortBy === "efficiency" ? "efficiency_score" : "total_tokens"
    );
    if (sortBy === "efficiency" && result.error && MISSING_COLUMN_CODES.has(result.error.code ?? "")) {
      result = await run("tokens_per_dollar");
    }
    const { data: submissions, count, error } = result;

    if (error) {
      throw new Error("Failed to fetch leaderboard: " + error.message);
    }

    // The list view only renders submission-level fields (cost, tokens, tools,
    // date range), so skip fetching daily_breakdowns entirely — that was
    // thousands of rows per page for data the UI never showed. Callers that
    // need daily data use getSubmission/getProfile/date-range queries.
    const items = (submissions || []).map((s) =>
      convertDbSubmissionToSubmission(s, [])
    );

    const totalItems = count || 0;
    const totalPages = Math.ceil(totalItems / pageSize);

    return {
      items,
      page,
      pageSize,
      hasMore: offset + pageSize < totalItems,
      totalPages,
    };
  }

  async getLeaderboardByDateRange(
    params: DateRangeLeaderboardParams
  ): Promise<DateRangeLeaderboardResult> {
    const limit = Math.min(params.limit || 50, 100);
    const sortBy = params.sortBy || "cost";

    // Aggregated per developer in the database (v2_window_totals, migration
    // 024): one row per developer with overlapping submissions deduplicated,
    // instead of paging every submission and its days into the browser and
    // summing here. Flagged rows are always left out by the function, so
    // includeFlagged has no effect on this board.
    const result = await fetchWindowTotals(this.client, {
      from: params.dateFrom,
      to: params.dateTo,
      tool: params.tool,
      sort: sortBy,
      withDays: true,
      limit: limit + 1,
      offset: 0,
      verifiedOnly: params.verifiedOnly,
    });

    const items: Submission[] = result.rows.slice(0, limit).map((row) => ({
      id: row.submissionId ?? row.userKey,
      username: row.username,
      githubAvatar: row.avatarUrl,
      totalTokens: row.tokens,
      totalCost: row.cost,
      inputTokens: row.inputTokens,
      outputTokens: row.outputTokens,
      cacheCreationTokens: row.cacheCreationTokens,
      cacheReadTokens: row.cacheReadTokens,
      dateRange: { start: row.firstDate ?? params.dateFrom, end: row.lastDate ?? params.dateTo },
      modelsUsed: [],
      tools: row.tools,
      dailyBreakdown: (row.dayDetail ?? []).map((day) => ({
        date: day.date,
        inputTokens: day.inputTokens,
        outputTokens: day.outputTokens,
        cacheCreationTokens: day.cacheCreationTokens,
        cacheReadTokens: day.cacheReadTokens,
        totalTokens: day.tokens,
        totalCost: day.cost,
        modelsUsed: [],
      })),
      submittedAt: row.submittedAt ? Date.parse(row.submittedAt) : 0,
      verified: row.verified,
      source: row.source === "cli" || row.source === "oauth" ? row.source : undefined,
      reviewReasons: row.reviewReasons.length ? row.reviewReasons : undefined,
    }));

    return {
      items,
      hasMore: result.total > limit,
      needsMoreData: false,
    };
  }

  async getSubmission(id: string): Promise<Submission | null> {
    const { data: submission } = await this.client
      .from("submissions")
      .select("*")
      .eq("id", id)
      .single();

    if (!submission) return null;

    const { data: dailyBreakdowns } = await this.client
      .from("daily_breakdowns")
      .select(DAILY_PUBLIC_COLUMNS)
      .eq("submission_id", id)
      .order("date");

    return convertDbSubmissionToSubmission(submission, dailyBreakdowns || []);
  }

  async getFlaggedSubmissions(limit: number = 25): Promise<Submission[]> {
    const { data: submissions } = await this.client
      .from("submissions")
      .select("*")
      .eq("flagged_for_review", true)
      .order("submitted_at", { ascending: false })
      .limit(Math.min(limit, 50));

    if (!submissions) return [];

    // Up to 50 submissions here, but each can carry hundreds of daily rows, so
    // the total is well past the 1000-row response cap.
    const submissionIds = submissions.map((s) => s.id);
    const allDailyBreakdowns = await fetchAllByIds<DbDailyBreakdown>(
      submissionIds,
      (chunk, from, to) =>
        this.client
          .from("daily_breakdowns")
          .select(DAILY_PUBLIC_COLUMNS)
          .in("submission_id", chunk)
          .order("submission_id", { ascending: true })
          .order("date", { ascending: true })
          .range(from, to),
      "daily breakdowns for flagged submissions"
    );

    const dailyBySubmission = new Map<string, DbDailyBreakdown[]>();
    allDailyBreakdowns.forEach((db) => {
      const existing = dailyBySubmission.get(db.submission_id) || [];
      existing.push(db);
      dailyBySubmission.set(db.submission_id, existing);
    });

    return submissions.map((s) =>
      convertDbSubmissionToSubmission(s, dailyBySubmission.get(s.id) || [])
    );
  }

  async updateFlagStatus(
    id: string,
    flagged: boolean,
    reason?: string
  ): Promise<{ success: boolean }> {
    const { data: submission } = await this.client
      .from("submissions")
      .select("flag_reasons")
      .eq("id", id)
      .single();

    const updates: { flagged_for_review: boolean; flag_reasons?: string[] | null } = {
      flagged_for_review: flagged,
    };

    if (flagged && reason) {
      updates.flag_reasons = [...(submission?.flag_reasons || []), reason];
    } else if (!flagged) {
      updates.flag_reasons = null;
    }

    await this.client.from("submissions").update(updates).eq("id", id);

    return { success: true };
  }

  async claimAndMergeSubmissions(githubUsername: string): Promise<ClaimResult> {
    const { data: submissions } = await this.client
      .from("submissions")
      .select("*")
      .eq("github_username", githubUsername)
      .limit(100);

    if (!submissions || submissions.length === 0) {
      throw new Error("No submissions found");
    }

    if (submissions.length === 1 && submissions[0].verified) {
      return {
        success: true,
        action: "already_verified",
        submissionId: submissions[0].id,
        mergedCount: 1,
      };
    }

    const cliSubmissions = submissions.filter((s) => s.source === "cli");
    const oauthSubmissions = submissions.filter((s) => s.source === "oauth");

    if (oauthSubmissions.length === 0 && cliSubmissions.length === 1) {
      await this.client
        .from("submissions")
        .update({ verified: true })
        .eq("id", cliSubmissions[0].id);

      return {
        success: true,
        action: "claimed",
        submissionId: cliSubmissions[0].id,
        mergedCount: 1,
      };
    }

    // Merge submissions
    const baseSubmission =
      oauthSubmissions[0] ||
      [...submissions].sort((a, b) =>
        new Date(b.submitted_at).getTime() - new Date(a.submitted_at).getTime()
      )[0];

    // Get all daily breakdowns. The merged result is written back as the
    // surviving submission, so a capped read here would silently discard the
    // days it failed to see — data loss during a claim, not just a bad view.
    const submissionIds = submissions.map((s) => s.id);
    const allDailyBreakdowns = await fetchAllByIds<DbDailyBreakdown>(
      submissionIds,
      (chunk, from, to) =>
        this.client
          .from("daily_breakdowns")
          .select("*")
          .in("submission_id", chunk)
          .order("submission_id", { ascending: true })
          .order("date", { ascending: true })
          .range(from, to),
      "daily breakdowns for claim merge"
    );

    // Combine every row's per-machine slices for each date. This used to pick
    // one whole row per day with OAuth taking priority, then delete the rest —
    // so a shorter web upload erased a longer CLI history (#152). Now the same
    // machine seen twice keeps its larger observation, distinct machines sum,
    // and nothing any row held is dropped.
    const mapsByDate = new Map<string, Array<Record<string, MachineContribution>>>();
    for (const day of allDailyBreakdowns) {
      const maps = mapsByDate.get(day.date) ?? [];
      maps.push(storedContributions(day)!);
      mapsByDate.set(day.date, maps);
    }

    const mergedDaily = Array.from(mapsByDate.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, maps]) => ({ date, ...combineContributionMaps(maps) }));

    // Calculate new totals
    const totals = mergedDaily.reduce(
      (acc, { aggregate }) => ({
        totalTokens: acc.totalTokens + aggregate.totalTokens,
        totalCost: acc.totalCost + aggregate.totalCost,
        inputTokens: acc.inputTokens + aggregate.inputTokens,
        outputTokens: acc.outputTokens + aggregate.outputTokens,
        cacheCreationTokens: acc.cacheCreationTokens + aggregate.cacheCreationTokens,
        cacheReadTokens: acc.cacheReadTokens + aggregate.cacheReadTokens,
      }),
      {
        totalTokens: 0,
        totalCost: 0,
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
      }
    );

    const dateRange = {
      start: mergedDaily[0]?.date || "",
      end: mergedDaily[mergedDaily.length - 1]?.date || "",
    };

    const allModels = Array.from(
      new Set(mergedDaily.flatMap((d) => d.aggregate.modelsUsed))
    );
    // Union tools from the submission rows AND the merged daily agents, so
    // tools set by an earlier normalized submission survive a claim/merge even
    // when older daily_breakdowns rows have empty `agents`.
    const allTools = Array.from(
      new Set([
        ...submissions.flatMap((s) => s.tools || []),
        ...mergedDaily.flatMap((d) => d.aggregate.agents),
      ])
    ).sort();

    // Write the merged days onto the base submission first. Upsert rather than
    // delete-then-insert: the merged dates are a superset of the base's own,
    // so every existing row is overwritten in place and a failed write leaves
    // the base as it was instead of empty.
    const { error: upsertError } = await this.client.from("daily_breakdowns").upsert(
      mergedDaily.map(({ date, contributions, aggregate }) => ({
        submission_id: baseSubmission.id,
        date,
        ...aggregateToDailyColumns(aggregate),
        machine_contributions: contributions,
      })),
      { onConflict: "submission_id,date" }
    );

    if (upsertError) {
      throw new Error("Failed to write merged daily breakdowns: " + upsertError.message);
    }

    const { error: updateError } = await this.client
      .from("submissions")
      .update({
        total_tokens: totals.totalTokens,
        total_cost: totals.totalCost,
        input_tokens: totals.inputTokens,
        output_tokens: totals.outputTokens,
        cache_creation_tokens: totals.cacheCreationTokens,
        cache_read_tokens: totals.cacheReadTokens,
        date_range_start: dateRange.start,
        date_range_end: dateRange.end,
        models_used: allModels,
        tools: allTools,
        submitted_at: new Date().toISOString(),
        verified: true,
        source: oauthSubmissions.length > 0 ? "oauth" : baseSubmission.source,
      })
      .eq("id", baseSubmission.id);

    if (updateError) {
      throw new Error("Failed to update merged submission: " + updateError.message);
    }

    // Delete other submissions (cascade deletes their daily breakdowns).
    // Anything that referenced the deleted submissions via FK
    // (e.g. profiles.best_submission_id ON DELETE SET NULL) will be repaired
    // by the unconditional profile update below.
    for (const submission of submissions) {
      if (submission.id !== baseSubmission.id) {
        await this.client.from("submissions").delete().eq("id", submission.id);
      }
    }

    // Recompute total_submissions from the source of truth (a count of rows
    // post-delete), and always repoint best_submission_id at the surviving
    // base — even if no rows were deleted, this self-heals stale FK state.
    const { data: profile } = await this.client
      .from("profiles")
      .select("id")
      .eq("github_username", githubUsername)
      .single();

    if (profile) {
      const { count: liveCount } = await this.client
        .from("submissions")
        .select("id", { count: "exact", head: true })
        .eq("github_username", githubUsername);

      await this.client
        .from("profiles")
        .update({
          total_submissions: Math.max(1, liveCount ?? 1),
          best_submission_id: baseSubmission.id,
        })
        .eq("id", profile.id);
    }

    return {
      success: true,
      action: "merged",
      submissionId: baseSubmission.id,
      mergedCount: submissions.length,
    };
  }

  async checkClaimableSubmissions(githubUsername: string): Promise<ClaimStatus> {
    const { data: submissions } = await this.client
      .from("submissions")
      .select("*")
      .eq("github_username", githubUsername)
      .limit(100);

    if (!submissions || submissions.length === 0) {
      return {
        actionNeeded: null,
        actionText: "",
        cliCount: 0,
        oauthCount: 0,
        totalSubmissions: 0,
        unverifiedCount: 0,
      };
    }

    const cliCount = submissions.filter((s) => s.source === "cli").length;
    const oauthCount = submissions.filter((s) => s.source === "oauth").length;
    const unverifiedCount = submissions.filter((s) => !s.verified).length;

    let actionNeeded: "claim" | "merge" | null = null;
    let actionText = "";

    if (submissions.length === 1 && submissions[0].verified) {
      actionNeeded = null;
    } else if (unverifiedCount > 0 && submissions.length === 1) {
      actionNeeded = "claim";
      actionText = "Verify your submission";
    } else if (submissions.length > 1) {
      actionNeeded = "merge";
      actionText = `Merge ${submissions.length} submissions into one`;
    }

    return {
      actionNeeded,
      actionText,
      cliCount,
      oauthCount,
      totalSubmissions: submissions.length,
      unverifiedCount,
    };
  }

  async getGlobalRank(totalCost: number): Promise<number> {
    // Rank = how many unflagged submissions beat this cost, plus one. Uses a
    // head-only count so no rows are transferred.
    const { count, error } = await this.client
      .from("submissions")
      .select("id", { count: "exact", head: true })
      .gt("total_cost", totalCost)
      .or("flagged_for_review.is.null,flagged_for_review.eq.false");

    if (error) {
      throw new Error("Failed to compute rank: " + error.message);
    }
    return (count ?? 0) + 1;
  }
}

// ============================================================================
// SUPABASE PROFILES SERVICE
// ============================================================================

export class SupabaseProfilesService implements ProfilesService {
  private client: SupabaseClient;

  constructor(client: SupabaseClient, private serverRead = false) {
    this.client = client;
  }

  async getProfile(
    username: string,
    submissionLimit: number = 10
  ): Promise<ProfileWithSubmissions | null> {
    // Case-insensitive, and never .single(): a handle can own one row per
    // casing, and .single() errors on all of them (see pickCanonicalProfile).
    // The profile and its submissions are read together: both match the
    // handle case-insensitively, and the canonical profile's username equals
    // the requested one but for case, so the submission read need not wait.
    const limit = Math.min(submissionLimit, 25);
    const [{ data: candidates, error }, { data: submissions }] = await Promise.all([
      this.client.from("profiles").select("*").ilike("username", likeLiteral(username)).limit(10),
      this.client
        .from("submissions")
        .select("*")
        .ilike("username", likeLiteral(username))
        .order("submitted_at", { ascending: false })
        .limit(limit),
    ]);

    if (error) {
      console.error(`Failed to load profile ${username}:`, error.message);
      return null;
    }

    const profile = pickCanonicalProfile(candidates as DbProfile[] | null);
    if (!profile) return null;

    // A heavy user's few submissions can still hold thousands of daily rows,
    // so an uncapped read here truncated the profile's own history.
    const submissionIds = (submissions || []).map((s) => s.id);
    const allDailyBreakdowns = await fetchAllByIds<DbDailyBreakdown>(
      submissionIds,
      (chunk, from, to) => {
        // Only the service-role layer may read machine_contributions
        // (migration 017 revokes it from anon). It is named explicitly, never
        // via select("*"), and reduced to a count right after the fetch.
        const table = this.client.from("daily_breakdowns");
        const query = this.serverRead
          ? table.select(`${DAILY_PUBLIC_COLUMNS}, machine_contributions`)
          : table.select(DAILY_PUBLIC_COLUMNS);
        return query
          .in("submission_id", chunk)
          .order("submission_id", { ascending: true })
          .order("date", { ascending: true })
          .range(from, to);
      },
      "daily breakdowns for profile"
    );

    const dailyBySubmission = new Map<string, DbDailyBreakdown[]>();
    allDailyBreakdowns.forEach(({ machine_contributions, ...publicColumns }) => {
      // Drop the machine IDs here so nothing downstream can serialize them.
      const db: DbDailyBreakdown = {
        ...publicColumns,
        machine_count: countDayMachines(machine_contributions ?? null),
      };
      const existing = dailyBySubmission.get(db.submission_id) || [];
      existing.push(db);
      dailyBySubmission.set(db.submission_id, existing);
    });

    return {
      id: profile.id,
      username: profile.username,
      githubUsername: profile.github_username || undefined,
      githubName: profile.github_name || undefined,
      bio: profile.bio || undefined,
      avatar: profile.avatar || undefined,
      totalSubmissions: profile.total_submissions,
      bestSubmission: profile.best_submission_id || undefined,
      openToWork: profile.open_to_work || false,
      openToWorkEmail: profile.open_to_work_email || undefined,
      createdAt: new Date(profile.created_at).getTime(),
      submissions: (submissions || []).map((s) =>
        convertDbSubmissionToSubmission(s, dailyBySubmission.get(s.id) || [])
      ),
    };
  }

  async getProfileSummary(username: string): Promise<ProfileSummary | null> {
    // Three independent reads in one round trip. Days come deduplicated from
    // v2_user_history (one developer, so it is cheap) instead of paging every
    // daily_breakdowns row into the server the way getProfile does.
    const [profileRead, submissionsRead, historyRead] = await Promise.all([
      this.client.from("profiles").select("*").ilike("username", likeLiteral(username)).limit(10),
      this.client
        .from("submissions")
        .select("total_cost, total_tokens, tools, github_avatar")
        .ilike("username", likeLiteral(username))
        .or("flagged_for_review.is.null,flagged_for_review.eq.false"),
      this.client.rpc("v2_user_history", { p_username: username, p_from: null, p_to: null }),
    ]);
    if (profileRead.error) throw new Error(`Failed to load profile ${username}: ${profileRead.error.message}`);
    if (submissionsRead.error) throw new Error(`Failed to load submissions for ${username}: ${submissionsRead.error.message}`);
    if (historyRead.error) throw new Error(`v2_user_history failed: ${historyRead.error.message}`);

    const profile = pickCanonicalProfile(profileRead.data as DbProfile[] | null);
    if (!profile) return null;

    const rows = (submissionsRead.data ?? []) as Pick<DbSubmission, "total_cost" | "total_tokens" | "tools" | "github_avatar">[];
    const history = (historyRead.data ?? null) as { days?: { date: string; cost: number | string }[] } | null;
    const days = (history?.days ?? []).map((day) => ({ date: String(day.date), cost: Number(day.cost) || 0 }));
    const costs = rows.map((row) => Number(row.total_cost) || 0);

    return {
      username: profile.username,
      githubUsername: profile.github_username || undefined,
      githubName: profile.github_name || undefined,
      avatar: profile.avatar || rows.find((row) => row.github_avatar)?.github_avatar || undefined,
      totalCost: costs.reduce((sum, cost) => sum + cost, 0),
      totalTokens: rows.reduce((sum, row) => sum + (Number(row.total_tokens) || 0), 0),
      daysActive: days.length,
      bestCost: costs.length > 0 ? Math.max(...costs) : 0,
      tools: Array.from(new Set(rows.flatMap((row) => row.tools ?? []))).sort(),
      spark: sparkSeries(days),
    };
  }

  async setOpenToWork(
    githubUsername: string,
    open: boolean,
    workEmail?: string | null
  ): Promise<{ success: boolean; error?: string }> {
    const { data, error } = await this.client
      .from("profiles")
      .update({
        open_to_work: open,
        open_to_work_email: open ? workEmail ?? null : null,
      })
      .ilike("github_username", githubUsername)
      .select("id");

    if (error) return { success: false, error: error.message };
    if (!data || data.length === 0) {
      return { success: false, error: "No profile found — submit your stats first." };
    }
    return { success: true };
  }

  /**
   * Persist the sign-in address. Upsert on the handle so repeat sign-ins
   * refresh rather than accumulate, and lowercase it on the way in to match
   * the unique index — GitHub handles are case-insensitive and arrive in
   * whatever casing the user typed when they registered.
   */
  async recordSignInEmail(
    githubUsername: string,
    email: string
  ): Promise<{ success: boolean; error?: string }> {
    const { error } = await this.client.from("profile_emails").upsert(
      {
        github_username: githubUsername.toLowerCase(),
        email,
        source: "github_oauth",
        updated_at: new Date().toISOString(),
      },
      { onConflict: "github_username" }
    );

    if (error) return { success: false, error: error.message };
    return { success: true };
  }

  async getHireListings(): Promise<HireListing[]> {
    const { data: profiles } = await this.client
      .from("profiles")
      .select("*")
      .eq("open_to_work", true);

    if (!profiles || profiles.length === 0) return [];

    // Best submission per opted-in profile, plus the full cost ladder so we
    // can attach the same global rank the leaderboard would show.
    const usernames = profiles.map((p) => p.username);
    const [{ data: subs }, { data: ladder }] = await Promise.all([
      this.client.from("submissions").select("*").in("username", usernames),
      this.client
        .from("submissions")
        .select("total_cost")
        .order("total_cost", { ascending: false }),
    ]);

    const costs = (ladder || []).map((r) => Number(r.total_cost));
    const bestByUser = new Map<string, DbSubmission>();
    (subs || []).forEach((s) => {
      const cur = bestByUser.get(s.username);
      if (!cur || Number(s.total_cost) > Number(cur.total_cost)) bestByUser.set(s.username, s);
    });

    return profiles
      .filter((p) => p.github_username && bestByUser.has(p.username))
      .map((p) => {
        const best = bestByUser.get(p.username)!;
        const bestCost = Number(best.total_cost);
        return {
          username: p.username,
          githubUsername: p.github_username!,
          githubName: p.github_name || best.github_name || undefined,
          avatar: p.avatar || best.github_avatar || undefined,
          bestCost,
          totalTokens: Number(best.total_tokens),
          tools: best.tools && best.tools.length > 0 ? best.tools : ["claude"],
          rank: costs.length > 0 ? costs.filter((c) => c > bestCost).length + 1 : null,
          verified: best.verified,
          workEmail: p.open_to_work_email || undefined,
        };
      })
      .sort((a, b) => b.bestCost - a.bestCost);
  }

  async deleteByPattern(
    patterns: string[],
    options: PatternSearchOptions & { dryRun?: boolean }
  ): Promise<DeleteResult> {
    const { searchField = "githubUsername", caseSensitive = false, dryRun = false } = options;

    // Matching happens in memory, so a capped read would silently narrow the
    // match set — a delete that quietly skips accounts is worse than one that
    // errors. Page the scan.
    const allProfiles = await fetchAllPages<DbProfile>(
      (from, to) =>
        this.client
          .from("profiles")
          .select("*")
          .order("id", { ascending: true })
          .range(from, to),
      "profiles for delete"
    );

    const matchingProfiles = allProfiles.filter((profile) => {
      const githubUsername = profile.github_username || "";
      const username = profile.username || "";

      let fieldsToCheck: string[] = [];
      if (searchField === "githubUsername") {
        fieldsToCheck = [githubUsername];
      } else if (searchField === "username") {
        fieldsToCheck = [username];
      } else {
        fieldsToCheck = [githubUsername, username];
      }

      return fieldsToCheck.some((field) => {
        const fieldToCheck = caseSensitive ? field : field.toLowerCase();
        return patterns.some((pattern) => {
          const patternToCheck = caseSensitive ? pattern : pattern.toLowerCase();
          return fieldToCheck.includes(patternToCheck);
        });
      });
    });

    // Removing a profile alone does not remove the user from the site. The
    // leaderboard reads `submissions`, and `raw_submissions` archives the
    // original payload with no FK to either table — so a profile-only delete
    // leaves the entry ranked and the raw data stored. Collect every row that
    // belongs to these accounts, then delete children before parents.
    const usernames = matchingProfiles.map((p) => p.username);

    const ownedSubmissions = usernames.length
      ? await fetchAllPages<DbSubmission>(
          (from, to) =>
            this.client
              .from("submissions")
              .select("*")
              .in("username", usernames)
              .order("id", { ascending: true })
              .range(from, to),
          "submissions for delete"
        )
      : [];
    const submissionIds = ownedSubmissions.map((s) => s.id);

    const ownedDaily = submissionIds.length
      ? await fetchAllPages<DbDailyBreakdown>(
          (from, to) =>
            this.client
              .from("daily_breakdowns")
              .select("*")
              .in("submission_id", submissionIds)
              .order("id", { ascending: true })
              .range(from, to),
          "daily breakdowns for delete"
        )
      : [];

    const ownedRaw = usernames.length
      ? await fetchAllPages<{ id: string }>(
          (from, to) =>
            this.client
              .from("raw_submissions")
              .select("id")
              .in("username", usernames)
              .order("id", { ascending: true })
              .range(from, to),
          "raw submissions for delete"
        )
      : [];

    const deletedRows = {
      profiles: 0,
      submissions: 0,
      dailyBreakdowns: 0,
      rawSubmissions: 0,
    };

    if (!dryRun) {
      if (submissionIds.length > 0) {
        // daily_breakdowns is ON DELETE CASCADE, but delete it explicitly so a
        // failure surfaces here rather than being assumed.
        const { error: dailyError } = await this.client
          .from("daily_breakdowns")
          .delete()
          .in("submission_id", submissionIds);
        if (dailyError) {
          throw new Error(`Failed to delete daily breakdowns: ${dailyError.message}`);
        }
        deletedRows.dailyBreakdowns = ownedDaily.length;

        const { error: submissionError } = await this.client
          .from("submissions")
          .delete()
          .in("id", submissionIds);
        if (submissionError) {
          throw new Error(`Failed to delete submissions: ${submissionError.message}`);
        }
        deletedRows.submissions = submissionIds.length;
      }

      if (ownedRaw.length > 0) {
        const { error: rawError } = await this.client
          .from("raw_submissions")
          .delete()
          .in("id", ownedRaw.map((r) => r.id));
        if (rawError) {
          throw new Error(`Failed to delete raw submissions: ${rawError.message}`);
        }
        deletedRows.rawSubmissions = ownedRaw.length;
      }

      for (const profile of matchingProfiles) {
        const { error: profileError } = await this.client
          .from("profiles")
          .delete()
          .eq("id", profile.id);
        if (profileError) {
          throw new Error(`Failed to delete profile: ${profileError.message}`);
        }
        deletedRows.profiles++;
      }
    }

    const wouldDelete = {
      profiles: matchingProfiles.length,
      submissions: submissionIds.length,
      dailyBreakdowns: ownedDaily.length,
      rawSubmissions: ownedRaw.length,
    };
    const summary = (counts: typeof wouldDelete) =>
      `${counts.profiles} profiles, ${counts.submissions} submissions, ` +
      `${counts.dailyBreakdowns} daily rows, ${counts.rawSubmissions} archived payloads`;

    return {
      message: dryRun
        ? `Dry run: would delete ${summary(wouldDelete)}`
        : `Deleted ${summary(deletedRows)}`,
      matchedCount: matchingProfiles.length,
      deletedCount: dryRun ? 0 : deletedRows.profiles,
      dryRun,
      patterns,
      searchField,
      profiles: matchingProfiles.map((p) => ({
        id: p.id,
        githubUsername: p.github_username || undefined,
        username: p.username,
        createdAt: new Date(p.created_at).getTime(),
      })),
      deletedRows: dryRun ? { profiles: 0, submissions: 0, dailyBreakdowns: 0, rawSubmissions: 0 } : deletedRows,
    };
  }

  async findByPattern(
    patterns: string[],
    options: PatternSearchOptions
  ): Promise<FindProfilesResult> {
    const { searchField = "githubUsername", caseSensitive = false } = options;

    // This is the preview for deleteByPattern. It must page for the same
    // reason the delete does — a capped preview would show fewer accounts
    // than the delete goes on to remove.
    const allProfiles = await fetchAllPages<DbProfile>(
      (from, to) =>
        this.client
          .from("profiles")
          .select("*")
          .order("id", { ascending: true })
          .range(from, to),
      "profiles for search"
    );

    const matchingProfiles = allProfiles.filter((profile) => {
      const githubUsername = profile.github_username || "";
      const username = profile.username || "";

      let fieldsToCheck: string[] = [];
      if (searchField === "githubUsername") {
        fieldsToCheck = [githubUsername];
      } else if (searchField === "username") {
        fieldsToCheck = [username];
      } else {
        fieldsToCheck = [githubUsername, username];
      }

      return fieldsToCheck.some((field) => {
        const fieldToCheck = caseSensitive ? field : field.toLowerCase();
        return patterns.some((pattern) => {
          const patternToCheck = caseSensitive ? pattern : pattern.toLowerCase();
          return fieldToCheck.includes(patternToCheck);
        });
      });
    });

    return {
      count: matchingProfiles.length,
      patterns,
      searchField,
      profiles: matchingProfiles.map((p) => ({
        id: p.id,
        githubUsername: p.github_username || undefined,
        username: p.username,
        createdAt: new Date(p.created_at).getTime(),
        avatar: p.avatar || undefined,
        totalSubmissions: p.total_submissions,
      })),
    };
  }
}

// ============================================================================
// SUPABASE STATS SERVICE
// ============================================================================

export class SupabaseStatsService implements StatsService {
  private client: SupabaseClient;

  constructor(client: SupabaseClient) {
    this.client = client;
  }

  async getGlobalStats(): Promise<GlobalStats> {
    // Get profile count
    const { count: profileCount } = await this.client
      .from("profiles")
      .select("*", { count: "exact", head: true });

    // Get top submissions by cost
    const { data: topByCost } = await this.client
      .from("submissions")
      .select("*")
      .or("flagged_for_review.is.null,flagged_for_review.eq.false")
      .order("total_cost", { ascending: false })
      .limit(500);

    let totalCost = 0;
    let totalTokens = 0;
    let totalDays = 0;
    let validSubmissions = 0;
    const uniqueUsers = new Set<string>();
    const modelUsage: Record<string, number> = {};
    let topSubmission: DbSubmission | null = null;

    // Get daily breakdown counts for totalDays.
    //
    // This asked for 500 ids in one `.in()`, which exceeds what the server
    // will accept in a URL — the request failed, the null was read as "no
    // rows", and every submission contributed 0 days. The site reported
    // totalDays: 0 while every other stat looked right.
    const submissionIds = (topByCost || []).map((s) => s.id);
    const dailyCounts = await fetchAllByIds<{ submission_id: string }>(
      submissionIds,
      (chunk, from, to) =>
        this.client
          .from("daily_breakdowns")
          .select("submission_id")
          .in("submission_id", chunk)
          .order("submission_id", { ascending: true })
          .range(from, to),
      "daily counts for global stats"
    );

    const daysPerSubmission = new Map<string, number>();
    dailyCounts.forEach((d) => {
      daysPerSubmission.set(
        d.submission_id,
        (daysPerSubmission.get(d.submission_id) || 0) + 1
      );
    });

    for (const submission of topByCost || []) {
      validSubmissions++;
      uniqueUsers.add(submission.username);
      totalCost += Number(submission.total_cost);
      totalTokens += submission.total_tokens;
      totalDays += daysPerSubmission.get(submission.id) || 0;

      if (!topSubmission || Number(submission.total_cost) > Number(topSubmission.total_cost)) {
        topSubmission = submission;
      }

      // Count submissions per tool (claude, codex, gemini, …). Prefer the
      // stored `tools`; fall back to classifying models for legacy rows.
      const submissionTools =
        submission.tools && submission.tools.length > 0
          ? submission.tools
          : Array.from(
              new Set((submission.models_used || []).map(inferToolFromModel))
            );
      submissionTools.forEach((tool: string) => {
        modelUsage[tool] = (modelUsage[tool] || 0) + 1;
      });
    }

    // Get total submission count
    const { count: totalSubmissionCount } = await this.client
      .from("submissions")
      .select("*", { count: "exact", head: true })
      .or("flagged_for_review.is.null,flagged_for_review.eq.false");

    const uniqueUserCount = Math.max(uniqueUsers.size, profileCount || 0);
    const avgCostPerUser = uniqueUserCount > 0 ? totalCost / uniqueUserCount : 0;
    const avgTokensPerUser = uniqueUserCount > 0 ? totalTokens / uniqueUserCount : 0;

    return {
      totalUsers: uniqueUserCount,
      totalSubmissions: Math.max(validSubmissions, totalSubmissionCount || 0),
      totalCost,
      totalTokens,
      avgCostPerUser,
      topCost: topSubmission ? Number(topSubmission.total_cost) : 0,
      topUser: topSubmission?.username || "N/A",
      modelUsage,
      totalDays,
      avgTokensPerUser,
      isApproximate: true,
      basedOnTop: 500,
    };
  }

  async getSiteStats(): Promise<SiteStats | null> {
    // Exact aggregates computed in-database (migration 007). Returns null when
    // the function isn't deployed yet so callers can fall back to the
    // approximate getGlobalStats().
    const { data, error } = await this.client.rpc("get_site_stats");
    if (error || !data) {
      if (error) console.error("get_site_stats failed:", error.message);
      return null;
    }
    return data as SiteStats;
  }

  async getWorkInsightBaselines(): Promise<WorkInsightBaselines> {
    const rows = await fetchAllPages<{
      username: string;
      input_tokens: number;
      output_tokens: number;
      cache_creation_tokens: number;
      cache_read_tokens: number;
      total_tokens: number;
      total_cost: number;
    }>(
      (from, to) => this.client
        .from("submissions")
        .select("username,input_tokens,output_tokens,cache_creation_tokens,cache_read_tokens,total_tokens,total_cost")
        .or("flagged_for_review.is.null,flagged_for_review.eq.false")
        .order("id", { ascending: true })
        .range(from, to),
      "work insight baselines"
    );
    return buildWorkInsightBaselines(rows.map((row) => ({
      username: row.username,
      inputTokens: Number(row.input_tokens),
      outputTokens: Number(row.output_tokens),
      cacheCreationTokens: Number(row.cache_creation_tokens),
      cacheReadTokens: Number(row.cache_read_tokens),
      totalTokens: Number(row.total_tokens),
      totalCost: Number(row.total_cost),
    })), EFFICIENCY_MIN_COST);
  }

  async getMonthStats(month: string): Promise<MonthStats | null> {
    // Exact per-month aggregates (migration 013). The function validates the
    // month format server-side; invalid input returns an empty-month object.
    if (!/^\d{4}-\d{2}$/.test(month)) return null;
    const { data, error } = await this.client.rpc("get_month_stats", { p_month: month });
    if (error || !data) {
      if (error) console.error("get_month_stats failed:", error.message);
      return null;
    }
    return data as MonthStats;
  }

  async getUserMonthStats(month: string, username: string): Promise<UserMonthStats | null> {
    if (!/^\d{4}-\d{2}$/.test(month)) return null;
    const { data, error } = await this.client.rpc("get_user_month_stats", {
      p_month: month,
      p_username: username,
    });
    // Thrown, not null: null means "no usage that month" and the page turns
    // it into a 404 that stays cached for an hour.
    if (error) throw new Error(`get_user_month_stats failed: ${error.message}`);
    if (!data) return null;
    const stats = data as UserMonthStats;
    return stats.activeDays > 0 ? stats : null;
  }

  async getSpendRows(): Promise<BurnRow[]> {
    // Only the narrow columns the spend curve and /compare cohorts need, paged.
    // The whole table is ~1k rows and every caller is ISR-cached hourly, so
    // this is cheaper than the aggregates /stats already runs — no RPC or
    // migration required.
    const rows = await fetchAllPages<{
      username: string;
      total_cost: number;
      total_tokens: number | null;
      tools: string[] | null;
      date_range_start: string;
      date_range_end: string;
    }>(
      (from, to) =>
        this.client
          .from("submissions")
          .select("username,total_cost,total_tokens,tools,date_range_start,date_range_end")
          .or("flagged_for_review.is.null,flagged_for_review.eq.false")
          .order("id", { ascending: true })
          .range(from, to),
      "submissions for spend curve"
    );

    return rows.map((r) => ({
      username: r.username,
      totalCost: Number(r.total_cost),
      totalTokens: Number(r.total_tokens ?? 0),
      tools: r.tools ?? [],
      start: r.date_range_start,
      end: r.date_range_end,
    }));
  }
}

// ============================================================================
// DATA LAYER FACTORY
// ============================================================================


// ============================================================================
// SUPABASE TOKENS SERVICE
// ============================================================================

/**
 * The table is missing because the migration hasn't been applied yet.
 *
 * Two codes, because two layers can notice: PostgREST answers PGRST205 when
 * the table isn't in its schema cache, and Postgres answers 42P01 if a query
 * does reach it. Checking only the Postgres code was not enough — verified
 * against the live project, which returns PGRST205 — and missing it would
 * have turned every submission into a 500 the moment this deployed ahead of
 * the migration.
 */
const MISSING_TABLE_CODES = new Set(["PGRST205", "42P01"]);
/** Undefined column (Postgres) / not in PostgREST's schema cache. */
const MISSING_COLUMN_CODES = new Set(["42703", "PGRST204"]);

export class SupabaseTokensService implements TokensService {
  constructor(private client: SupabaseClient) {}

  async issue(username: string, githubUsername: string, label: string) {
    const { plaintext, hash, hint } = generateToken();

    const { data, error } = await this.client
      .from("api_tokens")
      .insert({
        username,
        github_username: githubUsername,
        token_hash: hash,
        label: label.slice(0, 60) || "CLI",
        hint,
      })
      .select("id, label, hint, created_at, last_used_at")
      .single();

    if (error) throw new Error(`Failed to issue token: ${error.message}`);

    return {
      // The only time the plaintext exists outside the caller's terminal.
      plaintext,
      token: {
        id: data.id,
        label: data.label,
        hint: data.hint,
        createdAt: new Date(data.created_at).getTime(),
        lastUsedAt: data.last_used_at ? new Date(data.last_used_at).getTime() : null,
      },
    };
  }

  async list(username: string): Promise<ApiTokenSummary[]> {
    const { data, error } = await this.client
      .from("api_tokens")
      .select("id, label, hint, created_at, last_used_at")
      .ilike("username", username)
      .is("revoked_at", null)
      .order("created_at", { ascending: false });

    if (error) {
      if (MISSING_TABLE_CODES.has(error.code)) return [];
      throw new Error(`Failed to list tokens: ${error.message}`);
    }

    return (data ?? []).map((row) => ({
      id: row.id,
      label: row.label,
      hint: row.hint,
      createdAt: new Date(row.created_at).getTime(),
      lastUsedAt: row.last_used_at ? new Date(row.last_used_at).getTime() : null,
    }));
  }

  async revoke(username: string, id: string): Promise<boolean> {
    // Scoped by username as well as id so one user cannot revoke another's
    // token by guessing a uuid.
    const { data, error } = await this.client
      .from("api_tokens")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", id)
      .ilike("username", username)
      .is("revoked_at", null)
      .select("id");

    if (error) throw new Error(`Failed to revoke token: ${error.message}`);
    return (data ?? []).length > 0;
  }

  async resolve(plaintext: string): Promise<TokenOwner | null> {
    if (!looksLikeToken(plaintext)) return null;

    const { data, error } = await this.client
      .from("api_tokens")
      .select("id, username, github_username, revoked_at")
      .eq("token_hash", hashToken(plaintext))
      .limit(1);

    if (error) {
      // Deploying the code before applying the migration must not break
      // submissions — degrade to "no token auth" rather than 500.
      if (MISSING_TABLE_CODES.has(error.code)) return null;
      console.error("Token lookup failed:", error.message);
      return null;
    }

    const row = (data ?? [])[0];
    if (!row || row.revoked_at) return null;

    // Best effort: a failed touch must not fail the submission it authorised.
    void this.client
      .from("api_tokens")
      .update({ last_used_at: new Date().toISOString() })
      .eq("id", row.id)
      .then(undefined, () => undefined);

    return { username: row.username, githubUsername: row.github_username };
  }
}


class SupabaseLeaguesService implements LeaguesService {
  constructor(private client: SupabaseClient) {}

  async create(name: string, creator: string): Promise<{ league: League; inviteCode: string }> {
    const trimmed = name.trim();
    if (trimmed.length < 2 || trimmed.length > 60) {
      throw new Error("League names are 2-60 characters.");
    }

    const { count } = await this.client
      .from("leagues")
      .select("id", { count: "exact", head: true })
      .eq("created_by", creator);
    if ((count ?? 0) >= 5) throw new Error("You already run 5 leagues — that's the cap.");

    // Slug from the name; a short random suffix resolves collisions without a
    // read-check race.
    const base = trimmed.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "league";
    const slug = `${base}-${randomToken(4)}`;
    const inviteCode = randomToken(10);

    const { data: league, error } = await this.client
      .from("leagues")
      .insert({ slug, name: trimmed, created_by: creator })
      .select()
      .single();
    if (error || !league) throw new Error(`Could not create league: ${error?.message}`);

    const { error: inviteError } = await this.client
      .from("league_invites")
      .insert({ league_id: league.id, code: inviteCode });
    if (inviteError) {
      await this.client.from("leagues").delete().eq("id", league.id);
      throw new Error(`Could not create league invite: ${inviteError.message}`);
    }
    await this.client.from("league_members").insert({ league_id: league.id, username: creator });

    return { league: mapLeague(league), inviteCode };
  }

  async joinByCode(code: string, username: string): Promise<League> {
    const { data: invite } = await this.client
      .from("league_invites")
      .select("league_id")
      .eq("code", code.trim())
      .maybeSingle();
    if (!invite) throw new Error("That invite code doesn't match any league.");

    const { count } = await this.client
      .from("league_members")
      .select("username", { count: "exact", head: true })
      .eq("league_id", invite.league_id);
    if ((count ?? 0) >= 100) throw new Error("This league is full (100 members).");

    // Idempotent: joining twice is a no-op, not an error.
    await this.client
      .from("league_members")
      .upsert({ league_id: invite.league_id, username }, { onConflict: "league_id,username" });

    const { data: league } = await this.client
      .from("leagues")
      .select()
      .eq("id", invite.league_id)
      .single();
    if (!league) throw new Error("League vanished mid-join.");
    return mapLeague(league);
  }

  async previewByCode(code: string): Promise<{ league: League; memberCount: number } | null> {
    const { data: invite } = await this.client
      .from("league_invites")
      .select("league_id")
      .eq("code", code.trim())
      .maybeSingle();
    if (!invite) return null;

    const { data: league } = await this.client
      .from("leagues")
      .select()
      .eq("id", invite.league_id)
      .maybeSingle();
    if (!league) return null;

    const { count } = await this.client
      .from("league_members")
      .select("username", { count: "exact", head: true })
      .eq("league_id", invite.league_id);

    return { league: mapLeague(league), memberCount: count ?? 0 };
  }

  async getBySlug(slug: string): Promise<{ league: League; members: LeagueBoardRow[] } | null> {
    const { data: league } = await this.client.from("leagues").select().eq("slug", slug).maybeSingle();
    if (!league) return null;

    const { data: memberRows } = await this.client
      .from("league_members")
      .select("username, joined_at")
      .eq("league_id", league.id);
    const usernames = (memberRows ?? []).map((m) => m.username);

    // Best submission per member; the whole set is small (≤100 members), so
    // dedupe client-side rather than grow the query surface.
    const best = new Map<string, { totalCost: number; totalTokens: number; verified: boolean }>();
    if (usernames.length > 0) {
      const { data: subs } = await this.client
        .from("submissions")
        .select("username, total_cost, total_tokens, verified")
        .in("username", usernames)
        .or("flagged_for_review.is.null,flagged_for_review.eq.false");
      for (const sub of subs ?? []) {
        const prior = best.get(sub.username);
        if (!prior || sub.total_cost > prior.totalCost) {
          best.set(sub.username, {
            totalCost: sub.total_cost,
            totalTokens: sub.total_tokens,
            verified: sub.verified,
          });
        }
      }
    }

    const members: LeagueBoardRow[] = (memberRows ?? [])
      .map((m) => ({
        username: m.username,
        joinedAt: m.joined_at,
        totalCost: best.get(m.username)?.totalCost ?? 0,
        totalTokens: best.get(m.username)?.totalTokens ?? 0,
        verified: best.get(m.username)?.verified ?? false,
      }))
      .sort((a, b) => b.totalCost - a.totalCost);

    return { league: mapLeague(league), members };
  }

  async getInviteCode(slug: string, requester: string): Promise<string | null> {
    const { data: league } = await this.client.from("leagues").select("id").eq("slug", slug).maybeSingle();
    if (!league) return null;
    const { data: membership } = await this.client
      .from("league_members")
      .select("username")
      .eq("league_id", league.id)
      .eq("username", requester)
      .maybeSingle();
    if (!membership) return null;
    const { data: invite } = await this.client
      .from("league_invites")
      .select("code")
      .eq("league_id", league.id)
      .maybeSingle();
    return invite?.code ?? null;
  }

  async listForUser(username: string): Promise<League[]> {
    const { data } = await this.client
      .from("league_members")
      .select("leagues(*)")
      .eq("username", username);
    return (data ?? [])
      .map((row) => (row as unknown as { leagues: LeagueRow | null }).leagues)
      .filter((l): l is LeagueRow => Boolean(l))
      .map(mapLeague);
  }
}

interface LeagueRow {
  id: string;
  slug: string;
  name: string;
  created_by: string;
  created_at: string;
}

function mapLeague(row: LeagueRow): League {
  return { id: row.id, slug: row.slug, name: row.name, createdBy: row.created_by, createdAt: row.created_at };
}

/** URL-safe random token; crypto-strength because invite codes gate joins. */
function randomToken(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(36).padStart(2, "0")).join("").slice(0, bytes + 6);
}

class SupabaseDataLayer implements DataLayer {
  tokens: TokensService;
  submissions: SubmissionsService;
  profiles: ProfilesService;
  stats: StatsService;
  leagues: LeaguesService;
  weekly: WeeklyDataService;

  constructor(client: SupabaseClient, serverRead = false) {
    this.tokens = new SupabaseTokensService(client);
    this.submissions = new SupabaseSubmissionsService(client);
    this.profiles = new SupabaseProfilesService(client, serverRead);
    this.stats = new SupabaseStatsService(client);
    this.leagues = new SupabaseLeaguesService(client);
    // Only the service-role client may store frozen weeks; a server instance
    // also memoises window reads for a minute, since one page render asks for
    // the board, the standing and the previous week together.
    this.weekly = createWeeklyService(createSupabaseWeeklySource(client, serverRead), {
      cacheMs: serverRead ? 60_000 : 0,
    });
  }
}

/**
 * Create a Supabase data layer for client-side use
 */
export function createSupabaseDataLayer(): DataLayer {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error("Supabase environment variables not set");
  }

  const client = createClient(supabaseUrl, supabaseAnonKey);
  return new SupabaseDataLayer(client);
}

/**
 * Create a Supabase data layer for server-side use
 * Uses the service key for elevated permissions
 */
export function createSupabaseServerDataLayer(): DataLayer {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error("Supabase server environment variables not set");
  }

  const client = createClient(supabaseUrl, supabaseServiceKey);
  return new SupabaseDataLayer(client, true);
}
