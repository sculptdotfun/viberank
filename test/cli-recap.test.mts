/**
 * Tests for the CLI's "last week's recap" line: the ISO week id (checked
 * against the server's), the Monday-to-Wednesday window, the once-per-week
 * memory, the fetch and the printed line.
 * Run: node --import tsx test/cli-recap.test.mts
 */
import assert from "node:assert/strict";

const { isoWeekId, lastClosedWeekId, recapToAnnounce, fetchRecap, recapLine } = await import("../packages/viberank-cli/lib/standing.js");
const server = await import("../src/lib/v2/week.ts");

let passed = 0;
const check = (label: string) => { passed++; console.log(`✓ ${label}`); };

const SITE = "https://www.viberank.app";
const at = (iso: string) => new Date(iso);

{
  assert.equal(isoWeekId(at("2026-11-29T23:59:59Z")), "2026-W48", "Sunday night is still the week");
  assert.equal(isoWeekId(at("2026-11-30T00:00:00Z")), "2026-W49", "Monday 00:00 starts the next week");
  assert.equal(isoWeekId(at("2027-01-01T12:00:00Z")), "2026-W53", "1 Jan 2027 (a Friday) is 2026-W53");
  assert.equal(isoWeekId(at("2025-12-29T00:00:00Z")), "2026-W01", "29 Dec 2025 (a Monday) is 2026-W01");
  assert.equal(isoWeekId(at("2021-01-03T10:00:00Z")), "2020-W53");
  check("ISO week ids at the Monday and year boundaries");
}

{
  // Every 7 hours across five years, so each weekday and hour band is hit.
  for (let t = Date.UTC(2024, 0, 1); t < Date.UTC(2029, 0, 1); t += 7 * 3_600_000) {
    const d = new Date(t);
    assert.equal(isoWeekId(d), server.weekIdOf(d), d.toISOString());
    assert.equal(lastClosedWeekId(d), server.lastClosedWeekId(d), d.toISOString());
    assert.equal(recapToAnnounce(d, null), server.recapNudgeWeek(d, null), d.toISOString());
  }
  check("week id, last closed week and window match src/lib/v2/week.ts");
}

{
  assert.equal(lastClosedWeekId(at("2026-11-30T00:00:00Z")), "2026-W48");
  assert.equal(lastClosedWeekId(at("2027-01-04T12:00:00Z")), "2026-W53", "first Monday of 2027");
  assert.equal(lastClosedWeekId(at("2026-01-05T12:00:00Z")), "2026-W01");
  check("last closed week, including across a year");
}

{
  assert.equal(recapToAnnounce(at("2026-11-30T11:59:59Z"), null), null, "Monday before the freeze");
  assert.equal(recapToAnnounce(at("2026-11-30T12:00:00Z"), null), "2026-W48", "Monday at the freeze");
  assert.equal(recapToAnnounce(at("2026-12-02T23:59:59Z"), null), "2026-W48", "Wednesday night");
  assert.equal(recapToAnnounce(at("2026-12-03T00:00:00Z"), null), null, "Thursday");
  assert.equal(recapToAnnounce(at("2026-11-29T20:00:00Z"), null), null, "Sunday");
  check("the window: Monday 12:00 to the end of Wednesday, UTC");
}

{
  const tuesday = at("2026-12-01T09:00:00Z");
  assert.equal(recapToAnnounce(tuesday, undefined), "2026-W48", "nothing remembered yet");
  assert.equal(recapToAnnounce(tuesday, "2026-W47"), "2026-W48", "an older week remembered");
  assert.equal(recapToAnnounce(tuesday, "2026-W48"), null, "this week already announced");
  check("once per closed week: the remembered week silences it");
}

const recap = {
  username: "you", week: { id: "2026-W48", start: "2026-11-23", end: "2026-11-29", day: 7, closesAt: "2026-11-30T00:00:00.000Z", closed: true },
  cls: "ranked", rank: 12, of: 140, cost: 900, tokens: 1e9, planEq: 0.7, movement: 3, above: null, below: null, bracket: [],
  streakWeeks: 2, bestWeek: null, days: [0, 0, 0, 0, 0, 0, 0], trust: "verified", activeDays: 5, topModels: [], tools: [], percentile: 90,
};
const res = (status: number, body: unknown) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

{
  let url = "";
  const got = await fetchRecap(SITE, "you", "2026-W48", { fetch: async (u: string) => { url = u; return res(200, recap); } });
  assert.equal(url, `${SITE}/api/v2/recap/you/2026-W48`);
  assert.equal(got?.rank, 12);
  assert.equal(await fetchRecap(SITE, "you", "2026-W48", { fetch: async () => res(404, { error: "No usage" }) }), null, "404");
  assert.equal(await fetchRecap(SITE, "you", "2026-W48", { fetch: async () => res(200, { ...recap, week: { ...recap.week, id: "2026-W47" } }) }), null, "another week");
  assert.equal(await fetchRecap(SITE, "you", "2026-W48", { fetch: async () => { throw new Error("offline"); } }), null, "offline");
  const hang = (_u: string, init: { signal: AbortSignal }) =>
    new Promise((_r, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  const started = Date.now();
  assert.equal(await fetchRecap(SITE, "you", "2026-W48", { fetch: hang, timeoutMs: 50 }), null, "timeout");
  assert.ok(Date.now() - started < 1000);
  check("fetchRecap: the recap, else null on 404, a wrong week, an error or the timeout");
}

{
  assert.equal(recapLine(recap, SITE), `Week 48 final: #12 on Ranked · recap: ${SITE}/recap/2026-W48/you`);
  assert.equal(recapLine({ ...recap, cls: "fleets", rank: 3 }, SITE), `Week 48 final: #3 on Fleets · recap: ${SITE}/recap/2026-W48/you`);
  assert.equal(recapLine({ ...recap, rank: null }, SITE), `Week 48 final · recap: ${SITE}/recap/2026-W48/you`);
  check("the line, with the class label and without a rank clause when there is no rank");
}

console.log(`\n${passed} checks passed`);
