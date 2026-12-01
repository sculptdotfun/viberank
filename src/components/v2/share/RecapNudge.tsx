"use client";

// "Your recap is ready": one line, from one Monday 12:00 UTC freeze to the
// next, pointing a known visitor at the last frozen week's card. Cards were
// viewed but almost never shared because nobody was told they existed.
import Link from "next/link";
import { useState } from "react";
import { recapPromptClicked, type RecapPromptSource } from "@/lib/analytics";
import type { Standing } from "@/lib/v2/contract";
import { previousWeekId } from "@/lib/v2/week";
import { dismissRecap, useLastRecap, useMe, useRecapNudgeWeek } from "../useMe";
import { recapNudgeText, recapPath, weekNumber } from "./format";

function NudgeLine({ weekId, username, text, source, className }: {
  weekId: string;
  username: string;
  text: string;
  source: RecapPromptSource;
  className: string;
}) {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const close = () => {
    dismissRecap(weekId);
    setHidden(true);
  };
  return (
    <div className={className}>
      <Link
        href={recapPath(weekId, username)}
        className="min-w-0 truncate text-ink underline-offset-2 hover:underline"
        onClick={() => {
          recapPromptClicked(source);
          dismissRecap(weekId);
        }}
      >
        {text}
      </Link>
      <button type="button" className="vr-linkbtn ml-auto shrink-0" aria-label={`Dismiss the week ${weekNumber(weekId)} recap`} onClick={close}>
        ×
      </button>
    </div>
  );
}

/** Under the visitor's own row on the weekly board, from the recap itself. */
export function BoardRecapNudge({ me }: { me: string }) {
  const recap = useLastRecap(me);
  if (!recap) return null;
  return (
    <NudgeLine
      weekId={recap.week.id}
      username={recap.username || me}
      text={recapNudgeText(recap.week.id, recap.rank, recap.cls)}
      source="board"
      className="vr-gap"
    />
  );
}

/** Usage last week, read off this week's streak: it counts this week only once it has usage. */
function hadUsageLastWeek(standing: Standing): boolean {
  return standing.streakWeeks >= (standing.rank === null ? 1 : 2);
}

/**
 * The profile owner's last closed week, from the standing the block already
 * has (no fetch, so no rank). Shown only to the owner.
 */
export function ProfileRecapNudge({ username, standing }: { username: string; standing: Standing }) {
  const { me } = useMe();
  const owner = Boolean(me && me.toLowerCase() === username.toLowerCase());
  const weekId = useRecapNudgeWeek(owner && hadUsageLastWeek(standing));
  // A cached standing from before Monday would name the wrong week. Between
  // Monday 00:00 and the freeze this also hides the line, since the streak
  // check below reads the week that is still settling.
  if (!weekId || weekId !== previousWeekId(standing.week.id)) return null;
  return (
    <NudgeLine
      weekId={weekId}
      username={username}
      text={recapNudgeText(weekId, null, null)}
      source="profile"
      className="flex items-center gap-3 font-mono text-[12.5px] text-ink-3"
    />
  );
}
