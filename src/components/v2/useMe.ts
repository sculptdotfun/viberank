"use client";

// Who is looking at the board. Only ever used to highlight a row and pin a
// standing: knowing a handle grants nothing, so an unverified hint is fine.
//
// Order: the signed-in GitHub user, then `?me=<handle>` (the link the CLI
// prints after a sync, remembered for next time), then the remembered handle.
import { useEffect, useState } from "react";
import { useSession } from "next-auth/react";
import type { Standing, WeekRecap } from "@/lib/v2/contract";
import { recapNudgeWeek } from "@/lib/v2/week";

const KEY = "vr_me";
/** A GitHub handle, as the CLI link and the Wrapped lookup accept it. */
export const HANDLE = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,38})$/;

export type MeSource = "session" | "link" | "remembered";

function readRemembered(): string | null {
  try {
    const stored = window.localStorage.getItem(KEY);
    if (stored && HANDLE.test(stored)) return stored;
  } catch {
    // storage blocked: fall through to the cookie
  }
  const match = document.cookie.match(/(?:^|;\s*)vr_me=([^;]+)/);
  const fromCookie = match ? decodeURIComponent(match[1]) : null;
  return fromCookie && HANDLE.test(fromCookie) ? fromCookie : null;
}

function remember(handle: string) {
  try {
    window.localStorage.setItem(KEY, handle);
  } catch {
    // storage blocked: the cookie still carries it
  }
  document.cookie = `${KEY}=${encodeURIComponent(handle)}; path=/; max-age=31536000; samesite=lax`;
}

/** Reads `?me=` once, remembers it, and drops it from the address bar. */
function takeLinkHandle(): string | null {
  const url = new URL(window.location.href);
  const raw = url.searchParams.get("me");
  if (raw === null) return null;
  url.searchParams.delete("me");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
  if (!HANDLE.test(raw)) return null;
  remember(raw);
  return raw;
}

export function useMe(): { me: string | null; source: MeSource | null } {
  const { data: session } = useSession();
  const sessionUser = session?.user?.username ?? null;
  const [hint, setHint] = useState<{ me: string; source: MeSource } | null>(null);

  useEffect(() => {
    const fromLink = takeLinkHandle();
    if (fromLink) return setHint({ me: fromLink, source: "link" });
    const stored = readRemembered();
    if (stored) setHint({ me: stored, source: "remembered" });
  }, []);

  if (sessionUser) return { me: sessionUser, source: "session" };
  return hint ? { me: hint.me, source: hint.source } : { me: null, source: null };
}

/** This week's standing for a handle; null while loading, unknown, or not on the board. */
export function useStanding(me: string | null, initial?: Standing | null): Standing | null {
  const [standing, setStanding] = useState<Standing | null>(initial ?? null);

  useEffect(() => {
    if (initial !== undefined) return;
    if (!me) return setStanding(null);
    const ctrl = new AbortController();
    fetch(`/api/v2/standing/${encodeURIComponent(me)}`, { signal: ctrl.signal })
      .then((res) => (res.ok ? (res.json() as Promise<Standing>) : null))
      .then((data) => setStanding(data))
      .catch(() => {
        // aborted or offline: the board still renders without a pinned row
      });
    return () => ctrl.abort();
  }, [me, initial]);

  return standing;
}

const RECAP_DISMISSED_KEY = "vr_recap_dismissed";

function readRecapDismissed(): string | null {
  try {
    return window.localStorage.getItem(RECAP_DISMISSED_KEY);
  } catch {
    return null;
  }
}

/** Remembers that a week's recap line was closed or followed, so it does not come back. */
export function dismissRecap(weekId: string) {
  try {
    window.localStorage.setItem(RECAP_DISMISSED_KEY, weekId);
  } catch {
    // storage blocked: the line returns on the next visit, which is harmless
  }
}

/** Last week's id while its recap is worth offering (see recapNudgeWeek); read after mount, as it needs the clock and storage. */
export function useRecapNudgeWeek(enabled: boolean): string | null {
  const [weekId, setWeekId] = useState<string | null>(null);
  useEffect(() => {
    setWeekId(enabled ? recapNudgeWeek(new Date(), readRecapDismissed()) : null);
  }, [enabled]);
  return weekId;
}

/** Last week's recap for a handle, only inside the nudge window; null otherwise, on 404 or on any failure. */
export function useLastRecap(me: string | null): WeekRecap | null {
  const weekId = useRecapNudgeWeek(Boolean(me));
  const [recap, setRecap] = useState<WeekRecap | null>(null);

  useEffect(() => {
    if (!me || !weekId) return setRecap(null);
    const ctrl = new AbortController();
    fetch(`/api/v2/recap/${encodeURIComponent(me)}/${weekId}`, { signal: ctrl.signal })
      .then((res) => (res.ok ? (res.json() as Promise<WeekRecap>) : null))
      .then((data) => setRecap(data && data.week?.id === weekId ? data : null))
      .catch(() => {
        // aborted or offline: no line, the board is unaffected
      });
    return () => ctrl.abort();
  }, [me, weekId]);

  return recap;
}
