/**
 * Does a long history look measured, or made up? (#210)
 *
 * Used only to decide whether a large first submission can skip the "One
 * submission added…" mark. Any doubt keeps the mark, so a false alarm costs no
 * more than the size rule alone did.
 *
 * Everything is checked against the report itself, with no price table to keep
 * up to date. A forger who prices invented tokens from the real rates, or who
 * multiplies a real report, still gets through: this raises the effort, it does
 * not prove a history.
 */

import type { NormalizedDaily, NormalizedModelBreakdown } from "./ccusage";

/** Smaller days are too noisy to say anything. */
const MIN_DAY_COST = 50;
/** ccusage's per-model split adds up to the day, in cost and in tokens; this leaves room for rounding. */
const SPLIT_TOLERANCE = 0.01;
/** Share of days that may repeat another day's token mix by chance. */
const MAX_REPEATED_DAYS = 0.05;
/** Standard deviation over mean of daily cost. Real work has quiet days and heavy days. */
const MIN_DAY_VARIATION = 0.25;
/** Days a model needs before its implied prices mean anything (there are four of them). */
const MIN_MODEL_DAYS = 12;
/** Typical error allowed when one set of prices explains a model's whole history. */
const MAX_PRICE_ERROR = 0.15;
/** How far below zero a token type's average share of the cost may fall. A price is never negative; a tiny column is noise. */
const MAX_NEGATIVE_SHARE = 0.05;
/** Share of the total cost that the price check has to reach. */
const MIN_PRICE_COVERAGE = 0.5;

export type HistoryDay = Pick<
  NormalizedDaily,
  "inputTokens" | "outputTokens" | "cacheCreationTokens" | "cacheReadTokens" | "totalCost" | "modelBreakdowns"
>;
type TokenCounts = Pick<NormalizedModelBreakdown, "inputTokens" | "outputTokens" | "cacheCreationTokens" | "cacheReadTokens">;

const tokensOf = (t: TokenCounts) => [t.inputTokens, t.outputTokens, t.cacheCreationTokens, t.cacheReadTokens];
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

function medianOf(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Solves a small symmetric system by Gaussian elimination with pivoting. */
function solve(matrix: number[][], target: number[]): number[] {
  const rows = matrix.map((row, i) => [...row, target[i]]);
  const n = rows.length;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(rows[r][col]) > Math.abs(rows[pivot][col])) pivot = r;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = rows[r][col] / rows[col][col];
      for (let c = col; c <= n; c++) rows[r][c] -= factor * rows[col][c];
    }
  }
  return rows.map((row, i) => row[n] / row[i]);
}

/**
 * Cost is a price per token type times the tokens, so one set of prices has to
 * explain every day of a model. Fits those prices by least squares on relative
 * error and returns the median miss. Not exactly zero on real data: cache
 * writes have two prices and rates change. Infinity when the best fit needs a
 * negative price for a token type that matters to the cost (MAX_NEGATIVE_SHARE).
 */
function priceError(days: NormalizedModelBreakdown[]): number {
  const raw = days.map((day) => tokensOf(day).map((tokens) => tokens / day.cost));
  const scale = [0, 1, 2, 3].map((i) => Math.sqrt(sum(raw.map((row) => row[i] ** 2)) / raw.length) || 1);
  const rows = raw.map((row) => row.map((value, i) => value / scale[i]));
  // The small ridge keeps a token type that is always zero from breaking the solve.
  const normal = scale.map((_, i) => scale.map((__, j) => sum(rows.map((row) => row[i] * row[j])) + (i === j ? 1e-6 * rows.length : 0)));
  const prices = solve(normal, scale.map((_, i) => sum(rows.map((row) => row[i]))));
  const shares = prices.map((price, i) => (price * sum(rows.map((row) => row[i]))) / rows.length);
  if (shares.some((share) => !(share >= -MAX_NEGATIVE_SHARE))) return Infinity;
  return medianOf(rows.map((row) => Math.abs(sum(row.map((value, i) => value * prices[i])) - 1)));
}

/** What doesn't look measured. Empty means nothing stood out. */
export function historyProblems(days: HistoryDay[]): string[] {
  const problems: string[] = [];
  const large = days.filter((day) => day.totalCost >= MIN_DAY_COST);
  if (large.length === 0) return ["no day large enough to check"];

  const splitIsOff = (day: HistoryDay) => {
    const models = day.modelBreakdowns ?? [];
    const costGap = Math.abs(sum(models.map((model) => model.cost)) - day.totalCost);
    const tokens = tokensOf(day);
    const tokenGap = sum(tokens.map((count, i) => Math.abs(sum(models.map((model) => tokensOf(model)[i])) - count)));
    return costGap > day.totalCost * SPLIT_TOLERANCE || tokenGap > sum(tokens) * SPLIT_TOLERANCE;
  };
  if (large.some(splitIsOff)) problems.push("the per-model split doesn't add up to the day");

  // The mix of token types, to six decimals, survives rescaling a copied day. A few
  // repeats can be chance, e.g. days made of a single token type.
  const mixes = large.map((day) => {
    const total = sum(tokensOf(day));
    return tokensOf(day).map((tokens) => (total > 0 ? tokens / total : 0).toFixed(6)).join("/");
  });
  if (mixes.length - new Set(mixes).size > mixes.length * MAX_REPEATED_DAYS) problems.push("days repeat the same token mix");

  const costs = large.map((day) => day.totalCost);
  const mean = sum(costs) / costs.length;
  const deviation = Math.sqrt(sum(costs.map((cost) => (cost - mean) ** 2)) / costs.length);
  if (deviation / mean < MIN_DAY_VARIATION) problems.push("daily cost is too even");

  const byModel = new Map<string, NormalizedModelBreakdown[]>();
  for (const model of days.flatMap((day) => day.modelBreakdowns ?? [])) {
    if (model.cost >= 1) byModel.set(model.modelName, [...(byModel.get(model.modelName) ?? []), model]);
  }
  const checked = [...byModel.values()]
    .filter((entries) => entries.length >= MIN_MODEL_DAYS)
    .map((entries) => ({ cost: sum(entries.map((entry) => entry.cost)), error: priceError(entries) }));
  const checkedCost = sum(checked.map((model) => model.cost));
  if (checkedCost < sum(days.map((day) => day.totalCost)) * MIN_PRICE_COVERAGE) {
    problems.push("too few days per model to check prices");
  } else if (!(sum(checked.map((model) => model.cost * model.error)) / checkedCost <= MAX_PRICE_ERROR)) {
    problems.push("costs don't follow the tokens");
  }
  return problems;
}
