/**
 * Automatic review marks (#183): unusual, not invalid, never hidden.
 * Run: node --import tsx test/review.test.mts
 */
const { reviewReasonsFor, mergeReviewReasons, median } = await import("../src/lib/review.ts");

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}

const days = (n: number, cost: number) => Array.from({ length: n }, () => cost);

console.log("\n[1] Outlier days");
{
  // A profile of $300 days that suddenly reports $1.8M in one day (#182).
  const r = reviewReasonsFor({
    incomingDays: [{ date: "2026-10-08", totalCost: 1_825_000 }],
    allDayCosts: [...days(87, 300), 1_825_000],
    previousTotal: 25_920,
    newTotal: 1_850_920,
  });
  ok("a synthetic-sized day is marked", r.some((x) => x.startsWith("2026-10-08")), JSON.stringify(r));
  ok("and so is the size of the addition", r.some((x) => x.startsWith("One submission added")));

  // A steady heavy user: $40K days every day is their normal.
  const steady = reviewReasonsFor({
    incomingDays: [{ date: "2026-10-01", totalCost: 45_000 }],
    allDayCosts: days(60, 40_000),
    previousTotal: 2_400_000,
    newTotal: 2_445_000,
  });
  ok("a steady heavy user's big day is not marked", steady.length === 0, JSON.stringify(steady));

  // A light user with one $20K day: unusual but under the absolute floor.
  const light = reviewReasonsFor({
    incomingDays: [{ date: "2026-10-01", totalCost: 20_000 }],
    allDayCosts: [...days(40, 50), 20_000],
    previousTotal: 2_000,
    newTotal: 22_000,
  });
  ok("a $20K spike stays under the absolute floor", light.length === 0, JSON.stringify(light));
}

console.log("\n[2] Large additions");
{
  const r = reviewReasonsFor({
    incomingDays: Array.from({ length: 30 }, (_, i) => ({ date: `2026-09-${String(i + 1).padStart(2, "0")}`, totalCost: 4_000 })),
    allDayCosts: days(30, 4_000),
    previousTotal: 0,
    newTotal: 120_000,
  });
  ok("a $120K first upload spread over 30 even days is marked once", r.length === 1 && r[0].includes("$120,000"), JSON.stringify(r));
}

console.log("\n[2b] A first submission carries a whole history (#210)");
{
  // Uneven days whose costs come from their tokens, $959 a day on average unless scaled.
  const PRICES = [5e-6, 25e-6, 6.25e-6, 0.5e-6];
  const measured = (n: number, mean: number) => {
    const weights = Array.from({ length: n }, (_, i) => 1 + 0.8 * Math.sin(i * 1.7));
    const unit = (mean * n) / weights.reduce((a, b) => a + b, 0);
    return weights.map((weight, i) => {
      const cost = weight * unit;
      const raw = [0.01, 0.2 + 0.1 * Math.sin(i), 0.3 + 0.1 * Math.cos(i * 2.3), 0.5];
      const total = raw.reduce((a, b) => a + b, 0);
      const [inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens] = raw.map((share, k) => Math.round((cost * share) / total / PRICES[k]));
      const counts = { inputTokens, outputTokens, cacheCreationTokens, cacheReadTokens };
      return { date: `day-${i}`, ...counts, totalTokens: inputTokens + outputTokens + cacheCreationTokens + cacheReadTokens, totalCost: cost, modelsUsed: ["model-a"], agents: [], modelBreakdowns: [{ ...counts, modelName: "model-a", cost }] };
    });
  };
  const review = (history: ReturnType<typeof measured>, previousTotal = 0, withHistory = true, isFirstSubmission = previousTotal === 0) =>
    reviewReasonsFor({
      incomingDays: history.map(({ date, totalCost }) => ({ date, totalCost })),
      history: withHistory ? history : undefined,
      isFirstSubmission,
      allDayCosts: history.map((day) => day.totalCost),
      previousTotal,
      newTotal: previousTotal + history.reduce((total, day) => total + day.totalCost, 0),
    });

  // $137K over 143 days is 5.2 plan-equivalents a week: large in size, ordinary in pace.
  const usual = measured(143, 959);
  ok("143 measured days at $959 are not marked", review(usual).length === 0, JSON.stringify(review(usual)));
  // The line is the Ranked ceiling: 15 plans x $1,300 / 7 = $2,785.71 a day.
  ok("just under the ceiling is not marked", review(measured(60, 2_785)).length === 0, JSON.stringify(review(measured(60, 2_785))));
  ok("just over the ceiling is marked", review(measured(60, 2_786)).length === 1);
  ok("the same days on top of an existing total are marked", review(usual, 500).length === 1);
  ok("an existing row at $0 is not a first submission", review(usual, 0, true, false).length === 1);
  // 60 days at $3,000 are 16.2 plans a week; ten empty days must not bring that to 13.8.
  const empty = measured(10, 1).map((day, i) => ({ ...day, date: `empty-${i}`, inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0, totalCost: 0, modelBreakdowns: [] }));
  ok("empty days don't slow the pace", review([...measured(60, 3_000), ...empty]).length === 1);
  ok("without the reported days it is marked", review(usual, 0, false).length === 1);

  const flat = review(usual.map((day) => ({ ...day, totalCost: 959, modelBreakdowns: [{ ...day.modelBreakdowns[0], cost: 959 }] })));
  ok("a made-up history is marked, and the mark says why", flat.length === 1 && flat[0].includes("daily cost is too even"), JSON.stringify(flat));
}

console.log("\n[3] Merging reasons");
{
  ok("repeats are dropped", mergeReviewReasons(["a", "b"], ["b", "c"]).join() === "a,b,c");
  ok("null existing works", mergeReviewReasons(null, ["x"]).join() === "x");
  ok("median of an even list", median([1, 3, 5, 7]) === 4);
}

console.log(`\n${failed === 0 ? "✅" : "❌"} ${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
