"use client";

import { track } from "@vercel/analytics";

/**
 * Client-side funnel events.
 *
 * Two questions were unanswerable before this existed: does search traffic ever
 * become a submission, and where does the league invite funnel break. Both were
 * dark because only the terminal step (a row landing in the database) was ever
 * recorded — a league with two members is equally consistent with "nobody saw
 * the banner", "nobody shared the code", and "the join page is broken", and
 * those need different fixes.
 *
 * Deliberately a thin wrapper over the analytics already installed rather than
 * a second vendor: the event names are the asset, and they stay stable if the
 * backend is swapped later. Names are snake_case and past-tense-or-noun so they
 * read consistently in a funnel builder.
 */

type Props = Record<string, string | number | boolean | null>;

function emit(event: string, props?: Props) {
  try {
    if (props) track(event, props);
    else track(event);
  } catch {
    // Analytics must never break a user flow. A blocked script, an ad blocker,
    // or a server-side render all land here and all should be silent.
  }
}

/* ---------- submission funnel ---------- */

/** Submit modal opened. `from` distinguishes nav, empty state, post-search CTA. */
export const submitOpened = (from: string) => emit("submit_opened", { from });

/**
 * Which copy button was pressed. Only the modal's fired before, so the hero
 * and sidebar buttons, the first ones most visitors see, were invisible.
 */
export type CopySource =
  | "hero"
  | "sidebar"
  | "profile"
  | "profile_not_found"
  | "modal"
  | "upload_success"
  | "closing"
  // /start, one per kind of block, so the join funnel shows which way people pick.
  | "start_cli"
  | "start_plugin"
  | "start_statusline"
  | "start_agent_prompt"
  | "start_export"
  // /vs invite page: the short version of /start.
  | "vs_cli"
  | "vs_plugin"
  // The join block on the top search guides; the page path tells the posts apart.
  | "blog"
  // Under a recap card, for visitors who are not its owner.
  | "recap";

/** `npx viberank-cli` copied — the CLI path's intent signal. */
export const cliCommandCopied = (source: CopySource) => emit("cli_command_copied", { source });

/** `npx viberank-cli login && … autosubmit` copied — the retention intent signal. */
export const autosubmitCommandCopied = (source: CopySource) => emit("autosubmit_command_copied", { source });

/** The `claude mcp add … viberank-mcp` line copied — the agent path's intent signal. */
export const mcpCommandCopied = (source: CopySource) => emit("mcp_command_copied", { source });

/** Landed on the token page, i.e. started enabling autosubmit for real. */
export const tokenPageViewed = (from: string) => emit("token_page_viewed", { from });

/** A token was minted — the closest proxy for autosubmit actually being set up. */
export const tokenMinted = () => emit("token_minted");

/* ---------- Tako (house promo) ---------- */

/** A Tako link was followed; `placement` says which surface earned it. */
export const takoClicked = (placement: string) => emit("tako_clicked", { placement });

/* ---------- league funnel ---------- */

export const leagueBannerClicked = () => emit("league_banner_clicked");
export const leagueCreated = () => emit("league_created");
/** The invite code was copied — the step between creating and anyone joining. */
export const leagueInviteCopied = () => emit("league_invite_copied");
/** An invite link was opened. `signedIn` splits the auth wall from disinterest. */
export const leagueInviteOpened = (signedIn: boolean) =>
  emit("league_invite_opened", { signed_in: signedIn });
export const leagueJoined = () => emit("league_joined");

/* ---------- data / citation funnel ---------- */

/** Someone copied the citation line — a leading indicator of an inbound link. */
export const citationCopied = () => emit("citation_copied");
/** The public API was surfaced to a human (docs page, not the endpoint itself). */
export const apiDocsViewed = () => emit("api_docs_viewed");

/* ---------- v2 weekly league funnel ---------- */

/** A board was shown: on load and on every window or class change. */
export const boardViewed = (window: string, cls: string) => emit("board_view", { window, cls });
/** "Top" / "Your bracket" switched on a board. */
export const bracketToggled = (on: boolean) => emit("bracket_toggle", { on });
/** A share card was shared. `card` says which: the week recap or Wrapped. */
export type ShareMethod = "x" | "copy" | "download";
export const recapShared = (method: ShareMethod, card: "week" | "wrapped") => emit("recap_share", { method, card });
/** The "your recap card" line was followed; `source` says where it was shown. */
export type RecapPromptSource = "board" | "profile";
export const recapPromptClicked = (source: RecapPromptSource) => emit("recap_prompt_click", { source });
/** README badge markdown copied, for the week or all-time. */
export const badgeCopied = (range: "week" | "all") => emit("badge_copy", { range });

/** Page views worth a funnel step of their own; fired once on mount by <TrackView>. */
export type ViewEvent = "wrapped_view" | "wrapped_landing_view" | "week_archive_view" | "start_view";
export const viewTracked = (event: ViewEvent, props?: Props) => emit(event, props);
