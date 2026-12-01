import fs from 'fs';
import os from 'os';
import path from 'path';
import { recapUrl } from './standing.js';

/**
 * Last week's recap, told once per closed week per machine: one line in the
 * autosubmit log and one desktop notification after a scheduled sync, or the
 * line under the standing after an interactive submit.
 *
 * A scheduled run writes to a log nobody reads, so without the notification
 * the developers who sync in the background never learn their card exists.
 * Every value from the server is checked against a strict pattern and the
 * address is rebuilt here, because the notification is handed to another
 * program (osascript or notify-send) and must never carry server text.
 */

export const RECAP_STATE_FILE = path.join(os.homedir(), '.viberank', 'recap-state.json');

const WEEK_ID = /^\d{4}-W\d{2}$/;
const USERNAME = /^[A-Za-z0-9-]{1,39}$/;
const COUNT = /^\d{1,7}$/;
const CLASS_LABEL = { ranked: 'Ranked', open: 'Open', fleets: 'Fleets' };

/** The four facts a notice uses, or null if any of them fails its pattern or there is no rank. */
export function recapFacts(recap) {
  if (!recap || typeof recap !== 'object') return null;
  const weekId = recap.week?.id;
  const { username, rank, of, cls } = recap;
  if (typeof weekId !== 'string' || !WEEK_ID.test(weekId)) return null;
  if (typeof username !== 'string' || !USERNAME.test(username)) return null;
  if (!Number.isInteger(rank) || !COUNT.test(String(rank)) || rank < 1) return null;
  if (!Number.isInteger(of) || !COUNT.test(String(of)) || of < rank) return null;
  if (!Object.hasOwn(CLASS_LABEL, cls)) return null;
  return { weekId, username, rank, of, cls };
}

/** "viberank.app/recap/2026-W48/you": short enough for a notification. */
export function shortRecapAddress({ weekId, username }) {
  return recapUrl('viberank.app', weekId, username);
}

const weekNumberOf = (weekId) => String(Number(weekId.slice(6)));

/** The log line: "Week 48 final: #12 of 109 on Ranked · recap: https://www.viberank.app/recap/2026-W48/you". */
export function recapLogLine(facts, site) {
  const { weekId, username, rank, of, cls } = facts;
  return `Week ${weekNumberOf(weekId)} final: #${rank} of ${of} on ${CLASS_LABEL[cls]} · recap: ${recapUrl(site, weekId, username)}`;
}

/** Title and body. The board is named only off Ranked, where "#12 of 40" would otherwise mislead. */
export function notificationText(facts) {
  const board = facts.cls === 'ranked' ? '' : ` on ${CLASS_LABEL[facts.cls]}`;
  return {
    title: 'viberank',
    body: `Week ${weekNumberOf(facts.weekId)} final: you finished #${facts.rank} of ${facts.of}${board}. Your card: ${shortRecapAddress(facts)}`,
  };
}

/** Off with VIBERANK_NO_NOTIFY set (to anything but 0 or false), or `"notify": false` in config.json. */
export function notificationsOff({ env = process.env, config = {} } = {}) {
  const flag = String(env.VIBERANK_NO_NOTIFY ?? '').trim().toLowerCase();
  if (flag && flag !== '0' && flag !== 'false') return true;
  return config.notify === false;
}

/** An AppleScript string literal. The text is already pattern-checked; this is the second fence. */
export function appleScriptString(text) {
  const clean = String(text).replace(/[\u0000-\u001f\u007f]/g, ' ');
  return `"${clean.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** Whether an executable called `name` is on PATH. */
export function onPath(name, env = process.env) {
  for (const dir of String(env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    try {
      fs.accessSync(path.join(dir, name), fs.constants.X_OK);
      return true;
    } catch {
      // Not in this directory.
    }
  }
  return false;
}

/** The program and its arguments for this platform, or null where there is no supported notifier. */
export function notifyCommand({ title, body }, { platform = process.platform, hasCommand = onPath } = {}) {
  if (platform === 'darwin') {
    return { file: 'osascript', args: ['-e', `display notification ${appleScriptString(body)} with title ${appleScriptString(title)}`] };
  }
  if (platform === 'linux' && hasCommand('notify-send')) {
    return { file: 'notify-send', args: ['--app-name=viberank', title, body] };
  }
  return null;
}

/**
 * Show the notification without waiting for it: no shell, detached, ignored
 * output, a short timeout, and every error swallowed. True if a notifier was
 * started.
 */
export function sendNotification(text, { spawn, platform, hasCommand, timeoutMs = 3000 } = {}) {
  try {
    const command = notifyCommand(text, { platform, hasCommand });
    if (!command) return false;
    const child = spawn(command.file, command.args, { detached: true, stdio: 'ignore', shell: false, timeout: timeoutMs, windowsHide: true });
    child.on?.('error', () => {});
    child.unref?.();
    return true;
  } catch {
    return false;
  }
}

/** { notified, shown }: the last week told by notification, and by the terminal line. */
export function readRecapState(file = RECAP_STATE_FILE) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    const week = (value) => (typeof value === 'string' && WEEK_ID.test(value) ? value : null);
    return { notified: week(parsed?.notified), shown: week(parsed?.shown) };
  } catch {
    return { notified: null, shown: null };
  }
}

/** Merge `patch` into the state file; false instead of throwing on a read-only home. */
export function writeRecapState(patch, file = RECAP_STATE_FILE) {
  try {
    const next = { ...readRecapState(file), ...patch };
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(next)}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/**
 * After a scheduled sync, once per week per machine: record the week, then
 * log the final line and, unless `off`, notify. The week is recorded before
 * anything is shown, so a home that cannot be written to stays silent rather
 * than notifying on every sync. Returns 'notified', 'logged' or 'skipped'.
 */
export function tellRecapOnce(recap, { site, log, notify, off = false, stateFile = RECAP_STATE_FILE }) {
  try {
    const weekId = recap?.week?.id;
    if (typeof weekId !== 'string' || !WEEK_ID.test(weekId)) return 'skipped';
    if (readRecapState(stateFile).notified === weekId) return 'skipped';
    if (!writeRecapState({ notified: weekId }, stateFile)) return 'skipped';
    const facts = recapFacts(recap);
    if (!facts) return 'skipped';
    log(recapLogLine(facts, site));
    if (off) return 'logged';
    return notify(notificationText(facts)) ? 'notified' : 'logged';
  } catch {
    return 'skipped';
  }
}

/**
 * The scheduled sync's answer to a fetchRecapStatus result for `weekId`: a
 * recap goes to tellRecapOnce; a 404 ('none') records the week, since there
 * will never be a recap and asking on every sync would only cost requests;
 * anything transient leaves the state alone so a later sync retries.
 * Returns 'notified', 'logged', 'recorded' or 'skipped'.
 */
export function settleRecap(weekId, result, deps) {
  try {
    if (result?.status === 'ok') return tellRecapOnce(result.recap, deps);
    if (result?.status !== 'none' || typeof weekId !== 'string' || !WEEK_ID.test(weekId)) return 'skipped';
    return writeRecapState({ notified: weekId }, deps.stateFile ?? RECAP_STATE_FILE) ? 'recorded' : 'skipped';
  } catch {
    return 'skipped';
  }
}
