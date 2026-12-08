/**
 * Measured or made up (#210). Synthetic histories from a seeded generator.
 * Run: node --import tsx test/history-check.test.mts [ccusage.json ...]
 * Any ccusage file passed as an argument has to come out clean.
 */
import fs from "node:fs";

const { historyProblems } = await import("../src/lib/history-check.ts");
const { normalizeCcData } = await import("../src/lib/ccusage.ts");

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail: unknown = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${JSON.stringify(detail)}`); }
}

let state = 1;
const seed = (n: number) => { state = n; };
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
const spread = (sigma: number) => Math.exp(sigma * normal());

// USD per token: input, output, cache write, cache read.
const PRICES = [5e-6, 25e-6, 6.25e-6, 0.5e-6];
const SHARES = [0.005, 0.2, 0.3, 0.495];

/** Tokens that cost exactly `cost`, with a mix that varies from day to day. */
function tokensFor(cost: number): number[] {
  const shares = SHARES.map((share) => share * spread(0.4));
  const total = shares.reduce((a, b) => a + b, 0);
  return shares.map((share, i) => Math.round((cost * share) / total / PRICES[i]));
}
function day(cost: number, tokens: number[], splitCost = cost) {
  const [inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens] = tokens;
  const counts = { inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens };
  return { ...counts, totalCost: cost, modelBreakdowns: [{ ...counts, modelName: "model-a", cost: splitCost }] };
}
const spiky = () => 665 * spread(0.9);
const history = (make: () => ReturnType<typeof day>) => Array.from({ length: 143 }, make);
const RUNS = 50;
const runs = (make: () => ReturnType<typeof day>) =>
  Array.from({ length: RUNS }, (_, i) => { seed(i + 1); return historyProblems(history(make)); });
const all = (results: string[][], problem: string) => results.every((found) => found.includes(problem));

console.log("\n[1] Usage that was measured");
{
  const clean = runs(() => { const cost = spiky(); return day(cost, tokensFor(cost)); });
  seed(1);
  const outputOnly = () => { const cost = spiky(); return day(cost, [0, Math.round(cost / PRICES[1]), 0, 0]); };
  const few = [...history(() => { const cost = spiky(); return day(cost, tokensFor(cost)); }), outputOnly(), outputOnly(), outputOnly()];
  ok("three output-only days share a mix by chance", historyProblems(few).length === 0, historyProblems(few));
  ok(`uneven days priced from their tokens pass, ${RUNS} of ${RUNS}`, clean.every((found) => found.length === 0), clean.find((found) => found.length));
}

console.log("\n[2] Histories that were made up");
{
  const even = runs(() => { const cost = 959 * (0.9 + 0.2 * random()); return day(cost, tokensFor(cost)); });
  ok("the same amount every day", all(even, "daily cost is too even"), even[0]);

  const copied = runs(() => { const cost = spiky(); return day(cost, [900, 8_000, 48_000, 990_000].map((tokens) => Math.round(tokens * cost))); });
  ok("one day copied at different sizes", all(copied, "days repeat the same token mix"), copied[0]);

  const unrelated = runs(() => day(spiky(), tokensFor(spiky())));
  ok("costs that have nothing to do with the tokens", all(unrelated, "costs don't follow the tokens"), unrelated[0]);

  const loose = runs(() => { const cost = spiky(); return day(cost, tokensFor(cost).map((tokens) => Math.round(tokens * spread(0.7)))); });
  ok("tokens that only roughly match the cost", all(loose, "costs don't follow the tokens"), loose[0]);

  const off = runs(() => { const cost = spiky(); return day(cost, tokensFor(cost), cost * 0.9); });
  ok("a split that misses the day by 10%", all(off, "the per-model split doesn't add up to the day"), off[0]);

  const header = runs(() => { const cost = spiky(); return { ...day(cost, tokensFor(cost)), outputTokens: 1, cacheReadTokens: Math.round(1e9 * random()) }; });
  ok("a split that explains other tokens than the day's", all(header, "the per-model split doesn't add up to the day"), header[0]);

  // Cost grows with input and falls with output: a perfect fit with an impossible price.
  const negative = runs(() => { const input = 4e7 + 1.6e8 * random(); const output = 1e7 * random(); return day(input * 5e-6 - output * 15e-6, [input, output, 0, 0].map(Math.round)); });
  ok("a fit that needs a negative price", all(negative, "costs don't follow the tokens"), negative[0]);
}

console.log("\n[3] Not enough to tell keeps the doubt");
{
  seed(1);
  ok("no days", historyProblems([]).length > 0);
  const bare = history(() => { const cost = spiky(); return { ...day(cost, tokensFor(cost)), modelBreakdowns: [] }; });
  ok("no per-model split", historyProblems(bare).length > 0);
  const short = Array.from({ length: 11 }, () => { const cost = 10_000 * spread(0.9); return day(cost, tokensFor(cost)); });
  ok("eleven days", historyProblems(short).includes("too few days per model to check prices"), historyProblems(short));
}

for (const file of process.argv.slice(2)) {
  const found = historyProblems(normalizeCcData(JSON.parse(fs.readFileSync(file, "utf8"))).daily);
  ok(`${file} comes out clean`, found.length === 0, found);
}

console.log(`\n${failed === 0 ? "✅" : "❌"} ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
