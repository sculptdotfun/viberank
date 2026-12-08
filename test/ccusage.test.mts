/**
 * Tests for ccusage normalization + validation.
 * Run: pnpm test [path-to-cc.json]
 *
 * No test framework in this repo, so this is a tiny self-contained harness.
 */
import { readFileSync } from "node:fs";
// Dynamic import: Node's native .ts loader reparses as ESM at runtime, so a
// static `import {…} from "….ts"` fails name resolution; dynamic import works.
const { normalizeCcData, validateCcData, mergeMachineContribution, combineContributionMaps, isClientMachineId, canonicalToolKey } = await import("../src/lib/ccusage.ts");

let passed = 0;
let failed = 0;

function ok(name: string, cond: boolean, detail = "") {
  if (cond) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name} ${detail}`);
  }
}

function throws(name: string, fn: () => void, expectMsg?: string) {
  try {
    fn();
    failed++;
    console.log(`  ✗ ${name} (expected throw, got none)`);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (expectMsg && !msg.includes(expectMsg)) {
      failed++;
      console.log(`  ✗ ${name} (wrong msg: "${msg}")`);
    } else {
      passed++;
      console.log(`  ✓ ${name}`);
    }
  }
}

function doesNotThrow(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed++;
    console.log(`  ✗ ${name} (threw: ${e instanceof Error ? e.message : e})`);
  }
}

const FIXED_NOW = new Date("2030-01-01T00:00:00Z"); // far future so test dates are never "future"

// ---------------------------------------------------------------------------
console.log("\n[1] Aggregate report: period-keyed rows with agent:'all'");
{
  const raw = {
    totals: {
      inputTokens: 10,
      outputTokens: 20,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 30,
      totalCost: 0.01,
    },
    daily: [
      {
        period: "2025-10-03",
        agent: "all",
        inputTokens: 10,
        outputTokens: 20,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 30,
        totalCost: 0.01,
        modelsUsed: ["gpt-5-codex"],
        metadata: { agents: ["codex"] },
      },
    ],
  };
  const n = normalizeCcData(raw);
  ok("date derived from period", n.daily[0].date === "2025-10-03");
  ok("agents from metadata.agents", JSON.stringify(n.daily[0].agents) === '["codex"]');
  ok("submission tools = [codex]", JSON.stringify(n.tools) === '["codex"]');
  doesNotThrow("validates", () => validateCcData(n, FIXED_NOW));
}

// ---------------------------------------------------------------------------
console.log("\n[2] Single-source report: date-keyed, no agent field");
{
  const raw = {
    totals: {
      inputTokens: 100,
      outputTokens: 50,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 150,
      totalCost: 0.5,
    },
    daily: [
      {
        date: "2025-09-01",
        inputTokens: 100,
        outputTokens: 50,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 150,
        totalCost: 0.5,
        modelsUsed: ["claude-opus-4-8"],
      },
    ],
  };
  const n = normalizeCcData(raw);
  ok("date preserved", n.daily[0].date === "2025-09-01");
  ok("agent inferred from model -> claude", JSON.stringify(n.daily[0].agents) === '["claude"]');
}

// ---------------------------------------------------------------------------
console.log("\n[3] Reasoning tokens: totalTokens > sum(components) is accepted");
{
  const raw = {
    totals: {
      inputTokens: 1000,
      outputTokens: 500,
      cacheCreationTokens: 0,
      cacheReadTokens: 0,
      totalTokens: 1600, // +100 reasoning tokens not in components
      totalCost: 0.02,
    },
    daily: [
      {
        period: "2026-02-01",
        agent: "all",
        inputTokens: 1000,
        outputTokens: 500,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 1600,
        totalCost: 0.02,
        modelsUsed: ["gemini-3-pro-preview"],
        metadata: { agents: ["gemini"] },
      },
    ],
  };
  const n = normalizeCcData(raw);
  doesNotThrow("reasoning inflation accepted (was rejected before #48 fix)", () =>
    validateCcData(n, FIXED_NOW)
  );
}

// ---------------------------------------------------------------------------
console.log("\n[4] Anti-cheat still holds");
{
  // total LESS than components -> reject
  throws(
    "totalTokens < components rejected",
    () =>
      validateCcData(
        {
          totals: { inputTokens: 1000, outputTokens: 1000, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 5, totalCost: 0.01 },
          daily: [{ date: "2025-01-01", inputTokens: 1000, outputTokens: 1000, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 5, totalCost: 0.01, modelsUsed: [], agents: [] }],
        },
        FIXED_NOW
      ),
    "Token totals don't match"
  );
  // absurd token count with tiny cost -> cost/token ratio floor catches it
  throws(
    "inflated tokens (ratio too low) rejected",
    () =>
      validateCcData(
        {
          totals: { inputTokens: 50_000_000_000, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 50_000_000_000, totalCost: 0.01, },
          daily: [{ date: "2025-01-01", inputTokens: 50_000_000_000, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 50_000_000_000, totalCost: 0.01, modelsUsed: [], agents: [] }],
        },
        FIXED_NOW
      ),
    "Cost per token ratio is unrealistic"
  );
  // heavy cache-read user: totalTokens trips the old absolute cap but
  // non-cache-read tokens are well under it, cost is far below the cap, and the
  // cost/token ratio is in band -> must be accepted (#77).
  doesNotThrow(
    "cache-read-heavy submission accepted (was rejected by token cap)",
    () =>
      validateCcData(
        {
          totals: {
            inputTokens: 25_000_000_000,
            outputTokens: 113_577_997,
            cacheCreationTokens: 0,
            cacheReadTokens: 66_351_156_098,
            totalTokens: 91_464_734_095,
            totalCost: 44_218,
          },
          daily: [
            {
              date: "2025-01-01",
              inputTokens: 25_000_000_000,
              outputTokens: 113_577_997,
              cacheCreationTokens: 0,
              cacheReadTokens: 66_351_156_098,
              totalTokens: 91_464_734_095,
              totalCost: 44_218,
              modelsUsed: ["claude-opus-4-8"],
              agents: ["claude"],
              // A day this large must account for its cost per model (#182).
              modelBreakdowns: [{ modelName: "claude-opus-4-8", inputTokens: 25_000_000_000, outputTokens: 113_577_997, cacheCreationTokens: 0, cacheReadTokens: 66_351_156_098, cost: 44_218 }],
            },
          ],
        },
        FIXED_NOW
      )
  );
  // but inflating *non-cache-read* tokens past the cap is still rejected (cap
  // still bites when cache reads aren't doing the inflating).
  throws(
    "non-cache-read tokens over cap still rejected",
    () =>
      validateCcData(
        {
          totals: { inputTokens: 100_000_000_000, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 100_000_000_000, totalCost: 1_000_000 },
          daily: [{ date: "2025-01-01", inputTokens: 100_000_000_000, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 100_000_000_000, totalCost: 1_000_000, modelsUsed: [], agents: [] }],
        },
        FIXED_NOW
      ),
    "Total tokens exceed realistic limits"
  );
  // future date -> reject
  throws(
    "future date rejected",
    () =>
      validateCcData(
        {
          totals: { inputTokens: 1, outputTokens: 1, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 2, totalCost: 0.001 },
          daily: [{ date: "2031-01-01", inputTokens: 1, outputTokens: 1, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 2, totalCost: 0.001, modelsUsed: [], agents: [] }],
        },
        FIXED_NOW
      ),
    "Future date"
  );
}

// ---------------------------------------------------------------------------
console.log("\n[5] Double-count guard: 'all' row preferred over per-agent rows");
{
  const raw = {
    totals: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0, totalCost: 0 },
    daily: [
      { period: "2025-05-01", agent: "all", inputTokens: 100, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 100, totalCost: 0.1, modelsUsed: ["claude-opus-4-8", "gpt-5-codex"], metadata: { agents: ["claude", "codex"] } },
      { period: "2025-05-01", agent: "claude", inputTokens: 60, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 60, totalCost: 0.06, modelsUsed: ["claude-opus-4-8"] },
      { period: "2025-05-01", agent: "codex", inputTokens: 40, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 40, totalCost: 0.04, modelsUsed: ["gpt-5-codex"] },
    ],
  };
  const n = normalizeCcData(raw);
  ok("one row per date (no double-count)", n.daily.length === 1);
  ok("uses 'all' total (100, not 200)", n.daily[0].totalTokens === 100, `got ${n.daily[0].totalTokens}`);
  ok("tools union [claude, codex]", JSON.stringify(n.tools) === '["claude","codex"]');
}

// ---------------------------------------------------------------------------
console.log("\n[5b] Mixed payload: per-date strategy keeps per-agent-only days");
{
  const raw = {
    totals: { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0, totalCost: 0 },
    daily: [
      // date A has an aggregate "all" row + per-agent siblings -> use "all" only
      { period: "2025-05-01", agent: "all", inputTokens: 100, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 100, totalCost: 0.1, modelsUsed: ["claude-opus-4-8"], metadata: { agents: ["claude"] } },
      { period: "2025-05-01", agent: "claude", inputTokens: 100, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 100, totalCost: 0.1, modelsUsed: ["claude-opus-4-8"] },
      // date B has ONLY a per-agent row, no "all" -> must NOT be dropped
      { period: "2025-05-02", agent: "codex", inputTokens: 40, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 40, totalCost: 0.04, modelsUsed: ["gpt-5-codex"] },
    ],
  };
  const n = normalizeCcData(raw);
  ok("both dates kept", n.daily.length === 2, `got ${n.daily.length}`);
  ok("date A uses 'all' (100, not 200)", n.daily[0].totalTokens === 100, `got ${n.daily[0].totalTokens}`);
  ok("date B (per-agent only) preserved", n.daily[1]?.totalTokens === 40, `got ${n.daily[1]?.totalTokens}`);
  ok("tools union [claude, codex]", JSON.stringify(n.tools) === '["claude","codex"]');
}

// ---------------------------------------------------------------------------
console.log("\n[6] Bad input rejected");
{
  throws("empty daily", () => normalizeCcData({ totals: {} as any, daily: [] }), "non-empty array");
  throws("missing date and period", () =>
    normalizeCcData({ totals: {} as any, daily: [{ inputTokens: 1, outputTokens: 1, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 2, totalCost: 0 } as any] }),
    "Invalid date format"
  );
}

// ---------------------------------------------------------------------------
console.log("\n[7] Real cc.json (your machine, if present)");
{
  const path = process.argv[2];
  if (path) {
    try {
      const raw = JSON.parse(readFileSync(path, "utf8"));
      const n = normalizeCcData(raw);
      ok("normalizes real data", n.daily.length > 0, `days=${n.daily.length}`);
      ok("real data has tools", n.tools.length > 0, `tools=${n.tools.join(",")}`);
      doesNotThrow("real data validates (was REJECTED before fix)", () => validateCcData(n));
      console.log(`     -> ${n.daily.length} days, tools: [${n.tools.join(", ")}], totalCost=$${n.totals.totalCost.toFixed(2)}, totalTokens=${n.totals.totalTokens.toLocaleString()}`);
    } catch (e) {
      console.log(`  (skipped real-data test: ${e instanceof Error ? e.message : e})`);
    }
  } else {
    console.log("  (no path arg given, skipping)");
  }
}

// ---------------------------------------------------------------------------
console.log("\n[8] Per-machine daily merge (#43)");
{
  const contrib = (cost: number, models: string[] = ["claude-opus-4-8"], agents: string[] = ["claude"]) => ({
    inputTokens: cost * 100,
    outputTokens: cost * 10,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalTokens: cost * 110,
    totalCost: cost,
    modelsUsed: models,
    agents,
  });

  // Two distinct machines on the same day -> SUM.
  const m1 = mergeMachineContribution(null, "machineA", contrib(15));
  const m2 = mergeMachineContribution(m1.contributions, "machineB", contrib(10));
  ok("distinct machines sum cost ($15+$10=$25)", m2.aggregate.totalCost === 25, `got ${m2.aggregate.totalCost}`);
  ok("distinct machines sum tokens", m2.aggregate.totalTokens === 110 * 25, `got ${m2.aggregate.totalTokens}`);
  ok("both machines tracked", Object.keys(m2.contributions).sort().join(",") === "machineA,machineB");

  // Same machine re-submits (ccusage is authoritative) -> REPLACE its slice, no double-count.
  const m3 = mergeMachineContribution(m2.contributions, "machineA", contrib(20));
  ok("same-machine re-submit replaces ($20+$10=$30, not $45)", m3.aggregate.totalCost === 30, `got ${m3.aggregate.totalCost}`);

  // Legacy row (null contributions) -> first id'd submission starts fresh.
  const legacy = mergeMachineContribution(null, "machineA", contrib(12));
  ok("legacy null starts at incoming ($12)", legacy.aggregate.totalCost === 12, `got ${legacy.aggregate.totalCost}`);

  // Models/agents unioned across machines.
  const u1 = mergeMachineContribution(null, "machineA", contrib(5, ["claude-opus-4-8"], ["claude"]));
  const u2 = mergeMachineContribution(u1.contributions, "machineB", contrib(5, ["gpt-5-codex"], ["codex"]));
  ok("agents unioned across machines", u2.aggregate.agents.sort().join(",") === "claude,codex");
  ok("models unioned across machines", u2.aggregate.modelsUsed.sort().join(",") === "claude-opus-4-8,gpt-5-codex");
}

// ---------------------------------------------------------------------------
console.log("\n[9] Default bucket never sums against id'd slices (#81) — and is never deleted (#138)");
{
  const contrib = (cost: number, agents = ["claude"]) => ({
    inputTokens: cost * 100,
    outputTokens: cost * 10,
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalTokens: cost * 110,
    totalCost: cost,
    modelsUsed: ["claude-opus-4-8"],
    agents,
  });

  // The #81 doubling: no-id submission filled "default", then the same machine
  // re-submits with an id. The day must not become $30.
  const d1 = mergeMachineContribution(null, "default", contrib(15));
  const d2 = mergeMachineContribution(d1.contributions, "machineA", contrib(15));
  ok("id'd submission over default does not double ($15, not $30)", d2.aggregate.totalCost === 15, `got ${d2.aggregate.totalCost}`);
  ok("default slice is kept, not deleted", Object.keys(d2.contributions).sort().join(",") === "default,machineA");

  // Id'd slices survive an id'd submission from another machine.
  const d3 = mergeMachineContribution(d2.contributions, "machineB", contrib(10));
  ok("distinct id'd machines still sum ($15+$10=$25)", d3.aggregate.totalCost === 25, `got ${d3.aggregate.totalCost}`);

  // #138: a no-id upload used to replace the whole day, wiping machineA and
  // machineB. Now it is one more observation: the day shows the larger view.
  const d4 = mergeMachineContribution(d3.contributions, "default", contrib(30));
  ok("larger no-id upload holds the day up ($30, not $55)", d4.aggregate.totalCost === 30, `got ${d4.aggregate.totalCost}`);
  ok("id'd slices survive a no-id upload", Object.keys(d4.contributions).sort().join(",") === "default,machineA,machineB");

  const small = mergeMachineContribution(d3.contributions, "default", contrib(5, ["claude"]));
  ok("smaller no-id upload cannot wipe other machines ($25 kept)", small.aggregate.totalCost === 25, `got ${small.aggregate.totalCost}`);

  // No-id re-submit over a default-only day is a high-water mark like any slice.
  const d5 = mergeMachineContribution(d4.contributions, "default", contrib(12));
  ok("lower no-id re-report keeps the observed high ($30)", d5.aggregate.totalCost === 30, `got ${d5.aggregate.totalCost}`);
}

console.log("\n[10] Claim merge combines rows without losing any (#152)");
{
  const contrib = (cost: number, tokens = cost * 110) => ({
    inputTokens: tokens, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0,
    totalTokens: tokens, totalCost: cost, modelsUsed: ["claude-opus-4-8"], agents: ["claude"],
  });

  // The reported case: CLI row held $38k-scale history for machineA, a later
  // web upload (no id) held a shorter, lower view of the same day.
  const cliRow = { machineA: contrib(100) };
  const webRow = { default: contrib(60) };
  const merged = combineContributionMaps([webRow, cliRow]);
  ok("lower web upload does not replace a higher CLI day ($100)", merged.aggregate.totalCost === 100, `got ${merged.aggregate.totalCost}`);
  ok("both observations are kept", Object.keys(merged.contributions).sort().join(",") === "default,machineA");

  const higherWeb = combineContributionMaps([cliRow, { default: contrib(140) }]);
  ok("a genuinely higher upload still wins ($140)", higherWeb.aggregate.totalCost === 140, `got ${higherWeb.aggregate.totalCost}`);

  // The same machine in two rows is one machine: keep its larger slice, never sum.
  const same = combineContributionMaps([{ machineA: contrib(40) }, { machineA: contrib(70) }]);
  ok("same machine across rows is high-water, not summed ($70)", same.aggregate.totalCost === 70, `got ${same.aggregate.totalCost}`);

  // Distinct machines across rows add up, exactly as they would in one row.
  const two = combineContributionMaps([{ machineA: contrib(40) }, { machineB: contrib(70) }]);
  ok("distinct machines across rows sum ($110)", two.aggregate.totalCost === 110, `got ${two.aggregate.totalCost}`);

  // Unpriced models: tokens break the $0 tie.
  const unpriced = combineContributionMaps([{ machineA: contrib(0, 1_000) }, { machineA: contrib(0, 5_000) }]);
  ok("tokens break ties for unpriced models", unpriced.aggregate.totalTokens === 5_000, `got ${unpriced.aggregate.totalTokens}`);
}

console.log("\n[10b] Unattributed usage is compared model by model");
{
  const model = (modelName: string, cost: number) => ({
    modelName, inputTokens: cost * 100, outputTokens: cost * 10, cacheCreationTokens: 0, cacheReadTokens: 0, cost,
  });
  const slice = (models: ReturnType<typeof model>[], agents = ["claude"]) => ({
    inputTokens: models.reduce((a, m) => a + m.inputTokens, 0),
    outputTokens: models.reduce((a, m) => a + m.outputTokens, 0),
    cacheCreationTokens: 0,
    cacheReadTokens: 0,
    totalTokens: models.reduce((a, m) => a + m.inputTokens + m.outputTokens, 0),
    totalCost: models.reduce((a, m) => a + m.cost, 0),
    modelsUsed: models.map((m) => m.modelName),
    agents,
    modelBreakdowns: models,
  });

  // A retired machine's web upload used a model the current machine never
  // touched that day. Whole-day max showed $60 and lost the $20 CLI day.
  const retired = { default: slice([model("claude-opus-4-8", 60)]) };
  const current = { machineA: slice([model("gpt-6-astra", 20)], ["codex"]) };
  const disjoint = combineContributionMaps([retired, current]);
  ok("a model only the unattributed slice used is added ($80)", disjoint.aggregate.totalCost === 80, `got ${disjoint.aggregate.totalCost}`);
  ok("both tools are listed", disjoint.aggregate.agents.sort().join(",") === "claude,codex");

  // #81 still holds: a copy of an id'd machine's day adds nothing, even when
  // a newer ccusage renamed the model (date suffix, provider path, dots).
  const copy = combineContributionMaps([
    { default: slice([model("anthropic/claude-opus-4.8-20260101", 30)]) },
    { machineA: slice([model("claude-opus-4-8", 30)]) },
  ]);
  ok("a renamed copy of the same day is not doubled ($30)", copy.aggregate.totalCost === 30, `got ${copy.aggregate.totalCost}`);

  // Same model on both sides: the larger wins per model, never the sum.
  const overlap = combineContributionMaps([
    { default: slice([model("claude-opus-4-8", 50), model("claude-haiku-4-5", 5)]) },
    { machineA: slice([model("claude-opus-4-8", 30)]), machineB: slice([model("claude-opus-4-8", 10)]) },
  ]);
  ok("shared models take the larger side, others add ($50 + $5)", overlap.aggregate.totalCost === 55, `got ${overlap.aggregate.totalCost}`);

  // The tool prefix is treated as a rename across the two sides: a ccusage
  // upgrade can start prefixing the same usage with `[tool]`, so an
  // unattributed copy reported by the other version must not be added. This
  // under-counts a genuinely separate tool's use of the model on that day,
  // which is the conservative side of #81.
  const tools = combineContributionMaps([
    { default: slice([model("[openclaw] anthropic/claude-opus-4.8", 12)]) },
    { machineA: slice([model("claude-opus-4-8", 30)]) },
  ]);
  ok("a tool-prefixed name matches its unprefixed form ($30, not $42)", tools.aggregate.totalCost === 30, `got ${tools.aggregate.totalCost}`);
  const gemini = combineContributionMaps([
    { default: slice([model("[openclaw] google/gemini-3-pro", 25)]) },
    { machineA: slice([model("google/gemini-3-pro", 25)]) },
  ]);
  ok("a prefixed copy of the same day is not doubled ($25)", gemini.aggregate.totalCost === 25, `got ${gemini.aggregate.totalCost}`);

  // Lossless: a split accepted within 1% must not pull the day below the
  // whole-day rule. Unattributed $100 / 1,000,000 tokens with a $99.20 /
  // 992,000 split beside an id'd $40 day of the same model: main gives $100.
  const short = combineContributionMaps([
    {
      default: {
        ...slice([{ modelName: "claude-opus-4-8", inputTokens: 992_000, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, cost: 99.2 }]),
        inputTokens: 1_000_000, totalTokens: 1_000_000, totalCost: 100,
      },
    },
    { machineA: slice([{ modelName: "claude-opus-4-8", inputTokens: 400_000, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, cost: 40 }]) },
  ]);
  ok("a short split never lowers the day ($100)", short.aggregate.totalCost === 100, `got ${short.aggregate.totalCost}`);
  ok("nor its tokens (1,000,000)", short.aggregate.totalTokens === 1_000_000 && short.aggregate.inputTokens === 1_000_000, `got ${short.aggregate.totalTokens}/${short.aggregate.inputTokens}`);

  // Without a complete split on both sides, the whole-day rule applies.
  const noSplit = combineContributionMaps([
    { default: { ...slice([model("claude-opus-4-8", 60)]), modelBreakdowns: undefined } },
    current,
  ]);
  ok("no split falls back to the whole-day max ($60)", noSplit.aggregate.totalCost === 60, `got ${noSplit.aggregate.totalCost}`);

  const partial = combineContributionMaps([
    { default: { ...slice([model("claude-opus-4-8", 60)]), totalCost: 90 } },
    current,
  ]);
  ok("a split that misses part of the day falls back ($90)", partial.aggregate.totalCost === 90, `got ${partial.aggregate.totalCost}`);
}

console.log("\n[11] Cost floor is priced per model (#150, #154)");
{
  const mb = (modelName: string, cacheRead: number, io: number, cost: number) => ({
    modelName, inputTokens: io, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: cacheRead, cost,
  });
  const report = (models: ReturnType<typeof mb>[], extraTokens = 0) => {
    const tokens = models.reduce((a, m) => a + m.inputTokens + m.cacheReadTokens, 0) + extraTokens;
    const cost = models.reduce((a, m) => a + m.cost, 0);
    const cacheRead = models.reduce((a, m) => a + m.cacheReadTokens, 0);
    return {
      totals: { inputTokens: tokens - cacheRead, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: cacheRead, totalTokens: tokens, totalCost: cost },
      daily: [{ date: "2026-09-01", inputTokens: tokens - cacheRead, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: cacheRead,
        totalTokens: tokens, totalCost: cost, modelsUsed: models.map((m) => m.modelName), agents: ["opencode"], modelBreakdowns: models }],
    };
  };
  const passes = (d: unknown) => { try { validateCcData(d as never); return true; } catch { return false; } };

  // #150: OpenCode on MiMo + the unpriced big-pickle, ~2e-8 per token.
  const opencode = report([mb("mimo-v2.5", 2_350_054_304, 118_066_095, 51.18), mb("big-pickle", 234_308_288, 12_258_444, 0)]);
  ok("honest MiMo/big-pickle report is accepted", passes(opencode));

  // #154: DeepSeek Harness, 99% cache reads at 2% of the miss price.
  const deepseek = report([mb("deepseek-flash", 16_760_000_000, 142_020_120, 109.59)]);
  ok("honest DeepSeek report is accepted", passes(deepseek));
  ok("DeepSeek with 100x inflated cache reads is rejected",
    !passes(report([mb("deepseek-flash", 1_676_000_000_000, 142_020_120, 109.59)])));

  // The floor follows the model, not the tool or agent tag.
  ok("the same ratio on a Claude model is still rejected",
    !passes(report([mb("claude-opus-4-8", 16_760_000_000, 142_020_120, 109.59)])));

  // A cheap model can't launder inflated Claude tokens in the same report.
  ok("inflated Claude tokens beside a cheap model are rejected",
    !passes(report([mb("deepseek-flash", 16_760_000_000, 142_020_120, 109.59), mb("claude-opus-4-8", 50_000_000_000, 0, 20)])));

  // Tokens beyond the per-model split are charged at the day's cheapest floor.
  ok("unsplit tokens on a Claude-only day keep the default floor",
    !passes(report([mb("claude-opus-4-8", 1_000_000, 0, 5)], 100_000_000_000)));

  // Default-floor-only reports behave exactly as before: 1e-7 per token.
  ok("Claude report just above 1e-7 passes", passes(report([mb("claude-opus-4-8", 1_000_000_000, 0, 101)])));
  ok("Claude report just below 1e-7 fails", !passes(report([mb("claude-opus-4-8", 1_000_000_000, 0, 99)])));
}

console.log("\n[12] Muse Spark (pi over OpenCode Go) clears the per-model floor");
{
  // A real multi-agent report from one machine over 51 days: pi on Muse Spark
  // is 91% of the tokens but 12% of the cost, so the whole report sits at
  // 3.6e-8 and a single default floor rejected it. Shaped like
  // `ccusage daily --json --by-agent`: an `agent: "all"` row, a per-model
  // split and a per-agent split that reconciles with the row.
  type Part = { agent: string; model: string; tokens: number; cost: number };
  const slice = (p: Part) => {
    const input = Math.round(p.tokens * 0.03); // agentic loops: ~97% cache reads
    return { input, cacheRead: p.tokens - input };
  };
  const byAgentReport = (parts: Part[], opts: { split?: boolean } = {}) => {
    const split = opts.split ?? true;
    const tokens = parts.reduce((a, p) => a + p.tokens, 0);
    const cost = parts.reduce((a, p) => a + p.cost, 0);
    const input = parts.reduce((a, p) => a + slice(p).input, 0);
    const cacheRead = tokens - input;
    const row: Record<string, unknown> = {
      period: "2026-09-16", agent: "all",
      inputTokens: input, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: cacheRead,
      totalTokens: tokens, totalCost: cost,
      modelsUsed: parts.map((p) => p.model),
      metadata: { agents: Array.from(new Set(parts.map((p) => p.agent))) },
    };
    if (split) {
      row.modelBreakdowns = parts.map((p) => ({
        modelName: p.model, inputTokens: slice(p).input, outputTokens: 0,
        cacheCreationTokens: 0, cacheReadTokens: slice(p).cacheRead, cost: p.cost,
      }));
      row.agents = parts.map((p) => ({
        agent: p.agent, inputTokens: slice(p).input, outputTokens: 0, cacheCreationTokens: 0,
        cacheReadTokens: slice(p).cacheRead, totalTokens: p.tokens, totalCost: p.cost,
      }));
    }
    return {
      totals: { inputTokens: input, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: cacheRead, totalTokens: tokens, totalCost: cost },
      daily: [row],
    };
  };
  const accepted = (raw: unknown) => {
    try { validateCcData(normalizeCcData(raw as never), FIXED_NOW); return true; } catch { return false; }
  };

  // The numbers from the rejected submission: 51,111,141,344 tokens, $1,841.82.
  const pi: Part = { agent: "pi", model: "muse-spark-1.3-contributor", tokens: 46_433_090_832, cost: 214.01 };
  const claude: Part = { agent: "claude", model: "claude-opus-4-8", tokens: 2_000_000_000, cost: 900 };
  const codex: Part = { agent: "codex", model: "gpt-5.5", tokens: 2_678_050_512, cost: 727.81 };
  const honest = byAgentReport([pi, claude, codex]);
  const ratio = honest.totals.totalCost / honest.totals.totalTokens;
  ok("whole report sits under the default floor (3.6e-8)", ratio > 3.5e-8 && ratio < 3.7e-8, `got ${ratio}`);
  ok("per-agent split reconciles and is kept",
    Object.keys(normalizeCcData(honest as never).daily[0].agentBreakdowns ?? {}).length === 3);
  ok("honest pi + Claude + Codex report is accepted", accepted(honest));
  ok("honest pi-only report (4.6e-9) is accepted", accepted(byAgentReport([pi])));
  ok("provider-prefixed model name gets the same floor",
    accepted(byAgentReport([{ ...pi, model: "meta/muse-spark-1.3-contributor" }])));

  // One agent with an invented ratio, an order of magnitude under the floor.
  ok("pi at 1e-10 per token is rejected",
    !accepted(byAgentReport([{ ...pi, cost: pi.tokens * 1e-10 }])));
  ok("pi with 100x inflated tokens beside honest Claude/Codex is rejected",
    !accepted(byAgentReport([{ ...pi, tokens: pi.tokens * 100 }, claude, codex])));

  // The floor still follows the model: the same pi ratio on a Claude model fails.
  ok("the same pi ratio on a default-floor model is rejected",
    !accepted(byAgentReport([{ ...pi, model: "claude-opus-4-8" }])));

  // No per-agent or per-model split and only default-floor models: the old
  // aggregate check applies unchanged.
  ok("unsplit default-model report at 3.6e-8 is rejected",
    !accepted(byAgentReport([{ ...pi, model: "claude-opus-4-8" }, claude, codex], { split: false })));
}

// ---------------------------------------------------------------------------
console.log("\n[13] Per-day limits: a single day can't carry a year's allowance (#182)");
{
  type Model = { modelName: string; cost: number; cacheReadTokens: number; outputTokens?: number };
  const day = (date: string, cost: number, cacheRead: number, output: number, models?: Model[]) => ({
    date, inputTokens: 0, outputTokens: output, cacheCreationTokens: 0, cacheReadTokens: cacheRead,
    totalTokens: cacheRead + output, totalCost: cost, modelsUsed: models ? models.map((m) => m.modelName) : ["claude-opus-4-8"],
    ...(models ? { modelBreakdowns: models.map((m) => ({ inputTokens: 0, outputTokens: m.outputTokens ?? 0, cacheCreationTokens: 0, cacheReadTokens: m.cacheReadTokens, cost: m.cost, modelName: m.modelName })) } : {}),
  });
  const report = (days: ReturnType<typeof day>[]) => ({
    daily: days,
    totals: days.reduce((t, d) => ({
      inputTokens: 0, outputTokens: t.outputTokens + d.outputTokens, cacheCreationTokens: 0,
      cacheReadTokens: t.cacheReadTokens + d.cacheReadTokens, totalTokens: t.totalTokens + d.totalTokens, totalCost: t.totalCost + d.totalCost,
    }), { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0, totalCost: 0 }),
  });
  const check = (raw: unknown) => validateCcData(normalizeCcData(raw as never), FIXED_NOW);

  // The live payload: exactly MAX_DAILY_COST × 365, priced exactly at the floor, no split.
  throws("the synthetic $1,825,000 day is rejected",
    () => check(report([day("2026-10-08", 1_825_000, 18_250_000_000_000, 0)])), "exceeds realistic limits");
  throws("a $150K+ day is rejected even with a matching split",
    () => check(report([day("2026-10-08", 160_000, 1_000_000_000_000, 1_000_000_000, [{ modelName: "claude-opus-5", cost: 160_000, cacheReadTokens: 1_000_000_000_000, outputTokens: 1_000_000_000 }])])), "exceeds realistic limits");
  doesNotThrow("the largest honest day on record ($126K, split matches) passes",
    () => check(report([day("2026-09-08", 126_233, 153_000_000_000, 575_000_000, [{ modelName: "claude-opus-5", cost: 116_000, cacheReadTokens: 140_000_000_000, outputTokens: 500_000_000 }, { modelName: "gpt-6-sol", cost: 10_233, cacheReadTokens: 13_000_000_000, outputTokens: 75_000_000 }])])));
  throws("a $20K day with no per-model split is rejected",
    () => check(report([day("2026-10-01", 20_000, 150_000_000_000, 50_000_000)])), "per-model costs");
  throws("a $20K day whose split covers only $2K is rejected",
    () => check(report([day("2026-10-01", 20_000, 150_000_000_000, 50_000_000, [{ modelName: "claude-opus-5", cost: 2_000, cacheReadTokens: 150_000_000_000, outputTokens: 50_000_000 }])])), "per-model costs");
  doesNotThrow("a $20K day whose split is 5% short (rounding, reasoning) passes",
    () => check(report([day("2026-10-01", 20_000, 150_000_000_000, 50_000_000, [{ modelName: "claude-opus-5", cost: 19_000, cacheReadTokens: 150_000_000_000, outputTokens: 50_000_000 }])])));
  doesNotThrow("a $3K day with no split still passes (old CLIs, web uploads)",
    () => check(report([day("2026-10-01", 3_000, 20_000_000_000, 10_000_000)])));

  // --by-agent reports repeat a model once per agent; the cap used to cut real rows.
  const repeated = Array.from({ length: 80 }, () => ({ modelName: "claude-opus-4-6", cost: 100, cacheReadTokens: 1_000_000_000 }));
  const n = normalizeCcData(report([day("2026-09-01", 8_000, 80_000_000_000, 0, repeated)]) as never);
  ok("repeated model rows fold into one before the 50-row cap",
    n.daily[0].modelBreakdowns?.length === 1 && n.daily[0].modelBreakdowns[0].cost === 8_000, JSON.stringify(n.daily[0].modelBreakdowns?.[0]));
  doesNotThrow("so an honest 80-row $8K by-agent day passes", () => check(report([day("2026-09-01", 8_000, 80_000_000_000, 0, repeated)])));
}

console.log("\n[14] Client machine IDs can't claim server slice names");
{
  ok("a UUID is accepted", isClientMachineId("3f2b8c1e-9a4d-4e2f-8b1c-0d9e7a6f5b4c"));
  ok("a hostname-style id is accepted", isClientMachineId("work-mbp.local_2"));
  ok("'default' is refused", !isClientMachineId("default") && !isClientMachineId("DEFAULT"));
  ok("an ':estimated' suffix is refused", !isClientMachineId("abc:estimated"));
  ok("a 'retired:' key is refused", !isClientMachineId("retired:deadbeef"));
  ok("over 128 chars is refused", !isClientMachineId("a".repeat(129)));
}

console.log("\n[15] Antigravity tool aliases canonicalise to antigravity");
{
  ok("antigravity -> antigravity", canonicalToolKey("antigravity") === "antigravity");
  ok("antigravity-cli -> antigravity", canonicalToolKey("antigravity-cli") === "antigravity");
  ok("antigravity-acp -> antigravity", canonicalToolKey("antigravity-acp") === "antigravity");
  ok("agy -> antigravity", canonicalToolKey("agy") === "antigravity");
}

console.log(`\n${failed === 0 ? "✅" : "❌"} ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
