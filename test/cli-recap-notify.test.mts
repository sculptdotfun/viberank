/**
 * Tests for last week's recap after a scheduled sync: the strict checks on
 * every server value, the notification and log text, the opt-out, the
 * command handed to osascript or notify-send (never run here: spawn is a
 * fake), the once-per-week state, and the interactive window.
 * Run: node --import tsx test/cli-recap-notify.test.mts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const {
  recapFacts, shortRecapAddress, recapLogLine, notificationText, notificationsOff, appleScriptString,
  notifyCommand, sendNotification, readRecapState, writeRecapState, tellRecapOnce, settleRecap,
} = await import("../packages/viberank-cli/lib/notify.js");
const { recapToShow, recapToAnnounce, fetchRecapStatus, fetchRecap } = await import("../packages/viberank-cli/lib/standing.js");

let passed = 0;
const check = (label: string) => { passed++; console.log(`✓ ${label}`); };

const SITE = "https://www.viberank.app";
const recap = { username: "you", week: { id: "2026-W48" }, cls: "ranked", rank: 12, of: 109 };

{
  assert.deepEqual(recapFacts(recap), { weekId: "2026-W48", username: "you", rank: 12, of: 109, cls: "ranked" });
  assert.ok(recapFacts({ ...recap, username: "a-b-C9".padEnd(39, "x") }), "39 characters");
  const bad: Array<[string, unknown]> = [
    ["no recap", null],
    ["40-character name", { ...recap, username: "x".repeat(40) }],
    ["empty name", { ...recap, username: "" }],
    ["quote in name", { ...recap, username: 'you" & do shell script "rm' }],
    ["slash in name", { ...recap, username: "you/../x" }],
    ["newline in name", { ...recap, username: "you\n" }],
    ["unicode in name", { ...recap, username: "yóu" }],
    ["week shape", { ...recap, week: { id: "2026-W48\"" } }],
    ["short week", { ...recap, week: { id: "2026-W4" } }],
    ["no week", { ...recap, week: null }],
    ["no rank", { ...recap, rank: null }],
    ["rank zero", { ...recap, rank: 0 }],
    ["rank string", { ...recap, rank: "12" }],
    ["fractional rank", { ...recap, rank: 1.5 }],
    ["negative total", { ...recap, of: -1 }],
    ["total below rank", { ...recap, of: 11 }],
    ["huge total", { ...recap, of: 1e12 }],
    ["unknown class", { ...recap, cls: "toString" }],
  ];
  for (const [label, value] of bad) assert.equal(recapFacts(value), null, label);
  check("every server value is checked against its pattern; anything off is no notice");
}

{
  const facts = recapFacts(recap);
  assert.equal(shortRecapAddress(facts), "viberank.app/recap/2026-W48/you");
  assert.deepEqual(notificationText(facts), {
    title: "viberank",
    body: "Week 48 final: you finished #12 of 109. Your card: viberank.app/recap/2026-W48/you",
  });
  assert.equal(notificationText(recapFacts({ ...recap, cls: "open", rank: 3, of: 40, week: { id: "2027-W01" } })).body,
    "Week 1 final: you finished #3 of 40 on Open. Your card: viberank.app/recap/2027-W01/you", "board named off Ranked");
  assert.equal(recapLogLine(facts, SITE), `Week 48 final: #12 of 109 on Ranked · recap: ${SITE}/recap/2026-W48/you`);
  check("the notification and log text, with the address rebuilt from the checked values");
}

{
  assert.equal(notificationsOff({ env: {}, config: {} }), false);
  assert.equal(notificationsOff({ env: { VIBERANK_NO_NOTIFY: "1" }, config: {} }), true);
  assert.equal(notificationsOff({ env: { VIBERANK_NO_NOTIFY: "true" }, config: {} }), true);
  assert.equal(notificationsOff({ env: { VIBERANK_NO_NOTIFY: "0" }, config: {} }), false);
  assert.equal(notificationsOff({ env: { VIBERANK_NO_NOTIFY: "" }, config: {} }), false);
  assert.equal(notificationsOff({ env: {}, config: { notify: false } }), true);
  assert.equal(notificationsOff({ env: {}, config: { notify: true } }), false);
  check("opt-out: VIBERANK_NO_NOTIFY=1 or \"notify\": false in config.json");
}

{
  assert.equal(appleScriptString('a "b" \\c'), '"a \\"b\\" \\\\c"');
  assert.equal(appleScriptString("a\nb\u0007"), '"a b "');
  const text = notificationText(recapFacts(recap));
  assert.deepEqual(notifyCommand(text, { platform: "darwin" }), {
    file: "osascript",
    args: ["-e", 'display notification "Week 48 final: you finished #12 of 109. Your card: viberank.app/recap/2026-W48/you" with title "viberank"'],
  });
  assert.deepEqual(notifyCommand(text, { platform: "linux", hasCommand: () => true }), {
    file: "notify-send", args: ["--app-name=viberank", "viberank", text.body],
  });
  assert.equal(notifyCommand(text, { platform: "linux", hasCommand: () => false }), null, "no notify-send on PATH");
  assert.equal(notifyCommand(text, { platform: "win32", hasCommand: () => true }), null, "Windows: skipped");
  assert.equal(notifyCommand(text, { platform: "freebsd", hasCommand: () => true }), null);
  check("osascript on macOS, notify-send on Linux when present, nothing elsewhere; AppleScript quoting");
}

{
  const calls: Array<{ file: string, args: string[], options: Record<string, unknown> }> = [];
  let unrefs = 0;
  const handlers: Record<string, () => void> = {};
  const spawn = (file: string, args: string[], options: Record<string, unknown>) => {
    calls.push({ file, args, options });
    return { on: (event: string, fn: () => void) => { handlers[event] = fn; }, unref: () => { unrefs++; } };
  };
  const text = notificationText(recapFacts(recap));
  assert.equal(sendNotification(text, { spawn, platform: "darwin" }), true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].file, "osascript");
  assert.equal(calls[0].options.shell, false);
  assert.equal(calls[0].options.detached, true);
  assert.equal(calls[0].options.stdio, "ignore");
  assert.equal(calls[0].options.timeout, 3000);
  assert.equal(unrefs, 1, "the sync does not wait for it");
  assert.equal(typeof handlers.error, "function", "a missing binary is swallowed");
  handlers.error();

  assert.equal(sendNotification(text, { spawn, platform: "win32" }), false);
  assert.equal(calls.length, 1, "nothing spawned on Windows");
  assert.equal(sendNotification(text, { spawn: () => { throw new Error("EAGAIN"); }, platform: "darwin" }), false, "spawn throwing is swallowed");
  check("sendNotification: no shell, detached, unref'd, short timeout, never throws");
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vr-recap-"));
try {
  const file = path.join(tmp, "nested", "recap-state.json");
  assert.deepEqual(readRecapState(file), { notified: null, shown: null }, "no file yet");
  assert.equal(writeRecapState({ shown: "2026-W47" }, file), true);
  assert.equal(writeRecapState({ notified: "2026-W48" }, file), true);
  assert.deepEqual(readRecapState(file), { notified: "2026-W48", shown: "2026-W47" }, "patches merge");
  fs.writeFileSync(file, '{"notified":"rm -rf","shown":7}');
  assert.deepEqual(readRecapState(file), { notified: null, shown: null }, "anything off is read as none");
  fs.writeFileSync(file, "not json");
  assert.deepEqual(readRecapState(file), { notified: null, shown: null });
  assert.equal(writeRecapState({ notified: "2026-W48" }, path.join(tmp, "missing-file-as-dir", "\u0000bad")), false, "a failed write is false, not a throw");
  check("the state file: merged patches, strict reads, no throws");
}
finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), "vr-recap-"));
try {
  const stateFile = path.join(tmp2, "recap-state.json");
  const logged: string[] = [];
  const notified: Array<{ title: string, body: string }> = [];
  const deps = (extra = {}) => ({
    site: SITE, stateFile, log: (l: string) => { logged.push(l); }, notify: (t: { title: string, body: string }) => { notified.push(t); return true; }, ...extra,
  });

  assert.equal(tellRecapOnce(recap, deps()), "notified");
  assert.equal(logged.length, 1);
  assert.equal(logged[0], `Week 48 final: #12 of 109 on Ranked · recap: ${SITE}/recap/2026-W48/you`);
  assert.equal(notified[0].body, "Week 48 final: you finished #12 of 109. Your card: viberank.app/recap/2026-W48/you");
  assert.equal(readRecapState(stateFile).notified, "2026-W48");

  assert.equal(tellRecapOnce(recap, deps()), "skipped", "the hourly sync after it");
  assert.equal(tellRecapOnce(recap, deps()), "skipped");
  assert.equal(logged.length, 1);
  assert.equal(notified.length, 1, "once per week");

  const next = { ...recap, week: { id: "2026-W49" }, rank: 9 };
  assert.equal(tellRecapOnce(next, deps({ off: true })), "logged", "opted out: the log line, no notification");
  assert.equal(notified.length, 1);
  assert.equal(logged.length, 2);
  assert.equal(tellRecapOnce(next, deps()), "skipped", "an opted-out week is still done");

  const unranked = { ...recap, week: { id: "2026-W50" }, rank: null };
  assert.equal(tellRecapOnce(unranked, deps()), "skipped", "no rank, nothing to say");
  assert.equal(readRecapState(stateFile).notified, "2026-W50", "but not fetched again every hour");

  assert.equal(tellRecapOnce(null, deps()), "skipped");
  assert.equal(tellRecapOnce({ ...recap, week: { id: "2026-W51" }, username: "x y" }, deps()), "skipped", "bad name");
  assert.equal(notified.length, 1);

  const throwing = tellRecapOnce({ ...recap, week: { id: "2026-W52" } }, deps({ log: () => { throw new Error("disk"); } }));
  assert.equal(throwing, "skipped", "a failing log never throws");

  const readOnly = path.join(tmp2, "ro");
  fs.mkdirSync(readOnly, { mode: 0o500 });
  const roNotified: unknown[] = [];
  const result = tellRecapOnce({ ...recap, week: { id: "2026-W48" } }, deps({ stateFile: path.join(readOnly, "sub", "s.json"), notify: (t: unknown) => { roNotified.push(t); return true; } }));
  if (process.getuid?.() !== 0) {
    assert.equal(result, "skipped", "unwritable home: silent instead of notifying every sync");
    assert.equal(roNotified.length, 0);
  }
  fs.chmodSync(readOnly, 0o700);
  check("tellRecapOnce: once per week, opt-out keeps the log line, silent when state cannot be saved");
}
finally {
  fs.rmSync(tmp2, { recursive: true, force: true });
}

const tmp3 = fs.mkdtempSync(path.join(os.tmpdir(), "vr-recap-"));
try {
  const stateFile = path.join(tmp3, "recap-state.json");
  const body = {
    username: "you", week: { id: "2026-W48", day: 7, closesAt: "2026-11-30T00:00:00.000Z", closed: true },
    cls: "ranked", rank: 12, of: 109, cost: 900,
  };
  const answer = (status: number, json: unknown = {}) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => json });
  const fetchWith = (fetch: unknown) => fetchRecapStatus(SITE, "you", "2026-W48", { fetch, timeoutMs: 50 });
  const logged: string[] = [];
  const deps = { site: SITE, stateFile, log: (l: string) => { logged.push(l); }, notify: () => true };

  assert.deepEqual(await fetchWith(answer(404)), { status: "none" });
  assert.deepEqual(await fetchWith(answer(503)), { status: "error" });
  assert.deepEqual(await fetchWith(answer(500)), { status: "error" });
  assert.deepEqual(await fetchWith(async () => { throw new Error("ECONNRESET"); }), { status: "error" });
  const hang = (_u: string, init: { signal: AbortSignal }) =>
    new Promise((_r, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted"))));
  assert.deepEqual(await fetchWith(hang), { status: "error" }, "timeout");
  assert.deepEqual(await fetchWith(answer(200, { ...body, week: { ...body.week, id: "2026-W47" } })), { status: "error" }, "wrong week");
  assert.equal((await fetchWith(answer(200, body))).status, "ok");
  assert.equal(await fetchRecap(SITE, "you", "2026-W48", { fetch: answer(404) }), null, "fetchRecap keeps its null");

  for (const transient of [answer(503), async () => { throw new Error("offline"); }, hang]) {
    assert.equal(settleRecap("2026-W48", await fetchWith(transient), deps), "skipped");
    assert.equal(readRecapState(stateFile).notified, null, "transient: a later sync retries");
  }
  assert.equal(settleRecap("2026-W48", await fetchWith(answer(404)), deps), "recorded");
  assert.equal(readRecapState(stateFile).notified, "2026-W48", "404: the week is done, no request on later syncs");
  assert.equal(recapToShow(new Date("2026-12-02T10:00:00Z"), readRecapState(stateFile).notified), null, "so the next sync does not fetch");
  assert.equal(logged.length, 0, "nothing logged for a week without a recap");

  assert.equal(settleRecap("2026-W49", await fetchRecapStatus(SITE, "you", "2026-W49", {
    fetch: answer(200, { ...body, week: { ...body.week, id: "2026-W49" } }),
  }), deps), "notified");
  assert.equal(logged.length, 1, "a recap still goes through tellRecapOnce");
  assert.equal(settleRecap("bad", { status: "none" }, deps), "skipped", "a week outside the pattern is never written");
  check("a 404 records the week; a timeout, network error or 5xx leaves it for a later sync");
}
finally {
  fs.rmSync(tmp3, { recursive: true, force: true });
}

{
  const at = (iso: string) => new Date(iso);
  assert.equal(recapToShow(at("2026-11-30T11:59:59Z"), null), null, "Monday before the freeze");
  assert.equal(recapToShow(at("2026-11-30T12:00:00Z"), null), "2026-W48", "Monday at the freeze");
  assert.equal(recapToShow(at("2026-12-03T09:00:00Z"), null), "2026-W48", "Thursday: outside the old window");
  assert.equal(recapToAnnounce(at("2026-12-03T09:00:00Z"), null), null, "the site's Monday-to-Wednesday window is unchanged");
  assert.equal(recapToShow(at("2026-12-06T23:59:59Z"), null), "2026-W48", "Sunday night");
  assert.equal(recapToShow(at("2026-12-07T08:00:00Z"), "2026-W48"), null, "next Monday before its freeze");
  assert.equal(recapToShow(at("2026-12-07T12:00:00Z"), "2026-W48"), "2026-W49", "next Monday after its freeze");
  assert.equal(recapToShow(at("2026-12-04T09:00:00Z"), "2026-W48"), null, "already told this week");
  assert.equal(recapToShow(at("2026-12-04T09:00:00Z"), "2026-W47"), "2026-W48", "an older week told");
  assert.equal(recapToShow(at("2027-01-07T09:00:00Z"), null), "2026-W53", "across a year");
  check("recapToShow: from the Monday freeze to the end of the week, once");
}

console.log(`\n${passed} checks passed`);
