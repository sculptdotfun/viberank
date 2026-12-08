# Changelog

## Site — room on Ranked for heavy solo setups (December 2026)

### Changed
- **The Ranked ceiling is 15 plan-equivalents a week, up from 10** (#214). One person running several tools in parallel lands between 10 and 15. Closed weeks keep their snapshot.
- **The Fleets board says "Why fleet" instead of "Declared as".** Entries are placed there by usage; nothing on the site lets anyone declare a team.

### Fixed
- **A first submission is no longer held just for carrying a whole history** (#210). Above $100K it now skips the mark when its pace per day of usage is at or under the Ranked ceiling and its days look measured: the per-model split adds up, at most 5% of the days repeat another day's token mix, costs vary from day to day, and they follow the tokens. The mark names what failed. The outlier-day rule and later additions are unchanged. Marks already set still need a maintainer.

## CLI 1.16.0 — background syncs tell you your recap is ready (December 2026)

### Added
- **One desktop notification a week from the background sync.** After a scheduled `--quiet` run (autosubmit or the Claude Code plugin) has submitted, and last week has frozen (Monday 12:00 UTC), the CLI writes `Week 48 final: #12 of 109 on Ranked · recap: https://www.viberank.app/recap/2026-W48/you` to `~/.viberank/autosubmit.log` and shows one notification: "Week 48 final: you finished #12 of 109. Your card: viberank.app/recap/2026-W48/you". macOS uses `osascript`, Linux `notify-send` when it is on PATH; Windows gets the log line only. Once per week per machine (`~/.viberank/recap-state.json`); never a browser, never a change to the run's outcome or exit code. Every value from the server is checked against a strict pattern and the address is rebuilt locally; anything that fails is no notification. Off with `VIBERANK_NO_NOTIFY=1` or `"notify": false` in `~/.viberank/config.json`.
- **The status line links a final week's card:** `vr wk48 final #41/126 · viberank.app/recap/2026-W48/you`, when the line stays within 80 characters. No extra request. The Claude Code plugin's copy of the script is updated to match.

### Changed
- **The recap line after an interactive submit is no longer limited to Monday to Wednesday.** The first terminal run after the freeze shows it on any day of the week, once. A week shown in the terminal is not notified again, and a week 1.15 already printed counts as shown.

## Site — more ways in from guides, recaps and archives (December 2026)

### Changed
- **The recap line runs all week.** On the weekly board and the profile, last week's recap is offered from one Monday 12:00 UTC freeze to the next, not just Monday to Wednesday. The CLI keeps its Monday-to-Wednesday window (`cliRecapWeek` in `src/lib/v2/week.ts`, mirrored by the CLI).
- **Home description** now names the weekly league and drops the hard-coded developer count.

### Added
- **A copy block near the top of the four main guides** (Claude Code usage, Claude Code cost, Codex usage, OpenCode usage), tracked as `cli_command_copied` with `source: "blog"`.
- **The recap page's "Where do you rank?" command is a copy button**, tracked with `source: "recap"`.
- **Wrapped 2026 links to this week's board**, next to the profile link at the end of the page.
- **A "card" link on every row of a week archive** (`/week/2026-W48`) to that developer's recap for the week; the row still opens the profile.
- **Footer links** to the Codex and OpenCode usage guides.

## Site — headline stats no longer time out (December 2026)

### Fixed
- Site-wide and monthly stats are read from a cache instead of being recomputed from every daily row on each page build (migration 029). A read takes about a millisecond instead of up to 8 seconds; the numbers can be up to 15 minutes old (6 hours for closed months). Under load the old query hit the database timeout, and pages fell back to "no data".
- Model pages (`/model/{slug}`) and monthly reports (`/stats/monthly/{month}`) no longer serve a database timeout as a 404 for an hour: a failed read is an error, the last good page keeps being served, and the next request retries.

## CLI 1.15.0 and the site — your recap card is ready (November 2026)

### Added
- **Last week's result, where you already look.** From Monday 12:00 UTC (when the closed week freezes) to the end of Wednesday, a known visitor with a recap for last week sees one line under their row on the weekly board: "Week 48 closed: you finished #12 on Ranked. Your recap card →". The profile owner sees the same link in the this-week block. It can be dismissed, and goes away for that week once followed. Clicks are tracked as `recap_prompt_click` (`source`: `board` or `profile`).
- **CLI 1.15.0: the same line after a submit**, once per closed week per machine (remembered in `~/.viberank/config.json`): `Week 48 final: #12 on Ranked · recap: https://www.viberank.app/recap/2026-W48/you`. Read from `GET /api/v2/recap/{username}/{weekId}` in parallel with the standing, with a 2-second timeout; nothing is printed on a 404 or any failure, and `--quiet` runs (autosubmit, the Claude Code plugin) never fetch it.

## v2: the weekly league (November 2026)

viberank now runs in weeks. Launch post: [/blog/viberank-v2-weekly-league](https://www.viberank.app/blog/viberank-v2-weekly-league).

### Changed
- **The home page is this week.** A new week starts every Monday 00:00 UTC and only usage dated inside it counts. The lifetime board moved to **`/records`**.
- **Three boards instead of one.** **Ranked**: GitHub-verified, nothing under review, at most 10 plan-equivalents a week (one plan-equivalent is $1,300 of API-equivalent usage a week, #195). **Open**: everyone else below that line, with the reason on the row. **Fleets**: above 10 plan-equivalents a week.
- **"Under review" now holds an entry.** It keeps its profile and sits on Open until a maintainer clears it. Before, the badge was shown and the rank kept (#183).
- **Closed weeks are frozen** 12 hours after they close. Late days update the profile and `/records`, never a finished week (migration 024; a Monday cron snapshots the week).
- Weekly boards are aggregated in SQL instead of in app memory.
- **The home page says what it is:** the hero now calls viberank a public leaderboard of Claude Code and Codex token usage that resets every Monday.
- **The copy buttons on `/start` are tracked** as `cli_command_copied`, with one source per block (terminal, plugin, status line, agent prompt, export); the `/vs` join steps too.

### Added
- **Your row pinned** on the board, with the gap to the person above and your bracket.
- **A Monday recap card** for every closed week, and **weekly archive pages** such as `/week/2026-W48`.
- **Head to head:** `/vs/{a}/{b}` challenge links.
- **`/start`**: every way to join on one page.
- **Private team leagues** on the weekly board.
- **Wrapped 2026**, opening December 10.
- **README badge with weekly rank:** `/api/badge/{user}?style=v2&range=week` (also `7d` and `30d`, #198).
- **Public read API:** `/api/v2/board`, `/api/v2/standing/{user}`, `/api/v2/recap/{user}/{week}`, `/api/v2/wrapped/{user}/{year}`. See the README.
- **CLI 1.14, MCP 1.3 and the Claude Code plugin**: weekly standing after every submit, `status` for status lines, `get_standing`, and sync at session end. Details in the [entry below](#cli-1140-mcp-130-and-a-claude-code-plugin--the-week-in-your-terminal-november-2026).
- **All-time records on the home page:** the lifetime top 25 under the weekly sections, linking each profile and `/records`. Left out when the load fails.
- **A `start_view` event** on `/start`, so the join funnel has a first step.
- **New post:** `/blog/viberank-v2-weekly-league`. `/blog/how-viberank-checks-submissions` now explains Ranked, Open, Fleets and the weekly freeze.

### Fixed
- The "Wrapped 2026" link in the nav, footer and home page returned 404. `/wrapped/2026` now takes you to your own Wrapped or lets you look up a handle.
- The v2 home dropped the Tako banner. It is back, with the same wording, dismissal and `tako_clicked` tracking; the footer's Tako link is now tracked too (`placement: "footer"`).
- The home page's monthly data strip had no link to `/stats`; it has one now.
- Monthly Wrapped no longer serves a database timeout as "no usage" for an hour: a failed read is an error that the next request retries, and the month is read through the date index (migration 028).

## CLI 1.14.0, MCP 1.3.0 and a Claude Code plugin — the week, in your terminal (November 2026)

### Added
- **One-step verification from the terminal.** `npx viberank-cli login` shows a short code (`HXKT-4Q2M`), opens `viberank.app/link?code=…`, and waits; you sign in with GitHub and click Approve, and the CLI saves a token labelled "CLI (linked <date>)". No token to copy. Approval also claims your earlier unverified CLI submissions.
  - First run in a terminal without a token: after reading usage the CLI asks "Verify with GitHub to join the Ranked board? (Y/n)", then one question covers the submit and autosubmit (daily, once, or cancel). Declining submits unverified as before.
  - In an agent's shell or CI it never asks; it prints one line pointing at `npx viberank-cli login`. `login --no-browser` prints the link only; `login --paste` keeps the old paste flow; `logout` removes the token.
  - Server: `POST /api/v2/link/start` (rate-limited per IP), `/poll` (pending, slow_down, expired, or the token exactly once) and `/approve` (GitHub session), on migration 025 `cli_link_codes`. Codes expire after 10 minutes; only a hash of the device secret is stored, and the token is minted in the poll that collects it, so its plaintext is never stored.
- **Server: CLIs older than 1.14 are told the weekly league is live** after a submit, with the command for the latest CLI.
- **CLI: the week comes first after a submit.** Week and day, rank of N on your board (Ranked, Open or Fleets, with the reason when held), movement since last week, spend, tokens and plan-equivalents this week, the gap to the person above (`$27 behind @palewave`) and the streak, from `GET /api/v2/standing/{username}`. Then the week's recap link and the profile with `?me=`. A server without the route gets the 1.13 output, silently.
- **CLI: `~/.viberank/standing.json`** is written after every successful submit and scheduled sync, and the scheduled log line carries the standing.
- **CLI: `status --format short|compact|long|json|<template>`** prints one line (`vr #41/126 ▲6 · $27 to @palewave`) from that file, without the network. Plain `status` does the same when stdout is not a terminal (a status line); in a terminal it shows the full report, now with the week.
- **CLI: `--every <hours>`** sets how long a `--quiet` run skips after a success (default 20).
- **Claude Code plugin** (`packages/viberank-claude-plugin`): SessionStart and SessionEnd hooks start `npx -y viberank-cli@latest submit --quiet --every 1` detached, at most hourly, only with a saved token, and print nothing into the session. A status-line script and `/viberank` read the standing file.
- **MCP 1.3.0: `get_standing`**: the week's `Standing`, plus `gapToAbove` and `recapUrl`. Without a username, uses the saved token's owner.

### Changed
- **CLI: the autosubmit offer is one line and a yes/no question**, still only with a person at a terminal.

## CLI 1.13.0, MCP 1.2.0 and the site — submissions that keep arriving (October 2026)

### Fixed
- **Autosubmit could not start on macOS** (CLI 1.13.0).
  - launchd starts a job with almost no PATH, so every scheduled run exited 127 before the CLI ran, while `status` still said "on". The same happened on Linux with nvm, fnm or volta.
  - The plist and the systemd service now carry an explicit PATH and a stable node path (not the versioned Homebrew Cellar path an upgrade deletes), and systemd arguments are quoted.
  - Windows runs a small `~/.viberank/autosubmit.cmd` that sets PATH.
  - A scheduler that refuses the job leaves nothing half-installed and shows its own error.
  - **Anyone who turned autosubmit on before 1.13 must run `npx viberank-cli autosubmit` once.** The old job cannot start, so it cannot update itself. The server now says so in the submit response to token users on older CLIs.
- **A second machine lost its usage every day.** The limit was one submission an hour per username, and every machine was scheduled for 09:00.
  - Signed-in submissions now get one slot an hour per machine, under a ceiling of six per username. Web uploads have their own slot.
  - 429s carry `Retry-After`. Scheduled runs wait once for short waits.
  - The schedule's minute now comes from the machine id.
- **Runs without a terminal no longer count as scheduled.** Claude Code's shell, CI and agents used to hit "no API token… re-enable autosubmit". Now:
  - a token submits;
  - `--user <handle> --yes` submits unverified;
  - otherwise the CLI says how to proceed, and it never prompts.
- **`status` tells the truth.** It shows the token's owner (checked with the server), the last successful submission and its age (with a warning after 48 hours), the scheduler's last exit code, and the recent runs. Every platform now writes one dated line per run to `~/.viberank/autosubmit.log`.
- **Rejected reports are 400s that say what is wrong.** Validators throw a typed error. Several "exceeds realistic limits" and "don't add up" messages used to fall through to a 500 that blamed the file and pointed at support.
- **The MCP server submits to the right account** (MCP 1.2.0).
  - With a token, the account comes from `/api/token/whoami`.
  - Without one, `github_username` is required. A detected handle (a personal account only, never an org) is offered for the user to confirm, not used.
  - It used to take the git remote's owner, often an organization.
- **Share cards keep their image:** robots.txt allowed `/api/og` and `/api/badge` to nobody, and X reads robots.txt.

### Added
- **CLI:** `login --token`, `--help` and `--version` (they used to start a submission), and an inline login when `autosubmit` or a verified profile needs one.
  - ccusage runs asynchronously with a live spinner and a 180-second timeout, pinned to `ccusage@20`.
  - It retries without `--by-agent` only when that option is unknown.
  - An empty report says no usage was found and where ccusage looked.
  - `cc.json` lives in `~/.viberank` and is regenerated every run, never reused from the working folder.
  - `logout` also turns autosubmit off.
  - Node 18+ and the built-in fetch.
- **MCP:**
  - A Claude Code install line: `claude mcp add --scope user viberank -- npx -y viberank-mcp` (the example config named a package that does not exist).
  - The submit result carries rank, badge and the autosubmit hint.
  - `get_leaderboard`, `get_profile` and a new `get_stats` read real data.
  - The MCP uses the CLI's machine id, runs ccusage without a shell, and has registry metadata (`server.json`, `mcpName`).
- **Read-only JSON routes for clients:** `/api/leaderboard?limit=&tool=` and `/api/profile/{username}`.
- **Client tracking:** submissions record `X-Viberank-Client` (`cli/…`, `mcp/…`, `web`) on `submit_completed`.
- **Profiles invite visitors:** a "Where do you rank?" card with the command, and Share on X / Copy link for everyone. The profile 404 page has the nav and an "Is this you?" card.
- **A web upload ends with somewhere to go:** rank, top % and tier, a profile link, Share on X and the daily autosubmit line, instead of closing after 1.5 seconds.
- **The upload asks for sign-in before the file,** comes back to the open modal after sign-in, and shows the command that makes `cc.json`.
- **The avatar opens an account menu** (My profile, API tokens and autosubmit, Sign out) instead of signing you out.
- Every copy button reports its source.

### Changed
- **The Claude Code and Codex usage posts lead with the answer in their titles and descriptions:**
  - "How to Check Claude Code Usage & Limits: /usage Command (2026)";
  - "How to Check Codex Usage & Limits: Dashboard + /status (2026)".

  Each had about 30K impressions a month at position 4–5 and under 0.7% CTR. Compare from 2026-10-26.
- **One rule decides which profiles are indexed, and the sitemap follows it:** real submission rows and a valid GitHub handle. 137 legacy handles such as "Kevin Foster" are noindex and lose the GitHub link that 404'd.
- `/admin` is noindex. Profile cards and badges share one token formatter ("1.2T", not "1167.3B"). The dead DevBurn link is plain text. llms.txt and the MCP post give the MCP route.
- Profiles read rank and the cohort baselines together, and rank once per request.

## Site — comparison pages lead with measured cost (October 2026)

### Added
- **`/compare/claude-vs-cursor` and `/compare/claude-vs-antigravity`.** Both tools have developers on the board, though too few for a full grid, so only the Claude Code pairing is generated. Kiro has no submissions yet, so it gets no page.
- **Every comparison now shows what we measured.** For each tool it lists the developer count, median monthly API-equivalent spend, the median for developers who use only that tool, median tokens per day, and the share who also use the other tool. These come from the same one-row-per-developer, 30-day-normalised cohort as `/data`. Medians are hidden below 10 developers. The narrow rows are fetched once an hour and shared by every matchup, so building the pages doesn't page through the table once per page.
- **A "which should you use?" section and two new FAQ entries ("Is Codex better than Claude Code?", "Is Cursor cheaper than Claude Code?").** Their answers come from those numbers and each tool's plan prices. No benchmarks we didn't run.

### Changed
- **Titles, H1s and descriptions follow the order people search in, with Claude Code second:** "Codex vs Claude Code (2026): Measured Cost From N Devs", trimmed to about 60 characters. Canonical slugs are unchanged (`claude-vs-codex` stays canonical; `codex-vs-claude` still 308s to it). The intro and FAQ also use the reversed phrasing.
- The `/compare` index lists Claude Code pairings first. The Codex/Gemini and Cursor/Copilot posts link to their comparison pages, and llms.txt describes each page by what it measures.

## Site — pricing pages for Claude Code and Codex (October 2026)

### Added
- **New post: `/blog/codex-pricing`.** It lists which ChatGPT plans include Codex and their prices, API rates for the Codex models, and measured monthly spend per Codex developer. It shows two cohorts: Codex-only developers, and anyone who uses Codex alongside other agents. A cohort under 20 developers isn't shown. Linked from `/tool/codex`, the Codex usage post and the Claude Code cost post.
- `spendRowsForTool` in `cost-benchmark`, and `getSpendRows` now returns each submission's `tools`, so spend can be cut by tool without a new query.

### Changed
- **The Claude Code cost post leads with pricing**: "Claude Code Pricing (2026): Plans vs What Devs Really Spend". It adds a cited plans table (Pro, Max 5x, Max 20x, Team, API) above the measured percentile table. The URL is unchanged.
- **The Codex usage post opens with the official usage dashboard** (`chatgpt.com/codex/settings/usage`) and `/status`. It adds a cited Codex usage limits table.
- Plan and API prices were checked against Anthropic's and OpenAI's own pages on 2026-10-13.

## Site — an "under review" badge for unusual entries (October 2026)

### Added
- **Unusual entries are marked "under review", not hidden** (#183, migration 023 `review_reasons`). A submission is marked when it brings a day over $25K that is also more than 20× the profile's median day, or when one submission adds over $100K. The entry keeps counting and keeps its rank. The badge (on the board row and the profile header) tells readers a maintainer hasn't checked it yet, and its tooltip lists why.
  - Only what a submission brings in can add a reason, so a cleared profile is only re-marked by new evidence. Marking runs after the write and can never fail a submission.
  - `POST /api/admin/review {id}` clears the marks after a maintainer has looked.
  - Existing history was backfilled with the same day rule: 5 entries are marked.

## Database — one profile per handle (October 2026)

### Fixed
- **Duplicate-casing profile rows are folded, and a second casing can no longer be created** (migration 022, a unique index on `lower(username)`). 24 handles had 2–3 rows. Each group kept the row matching the handle's GitHub casing, kept any open-to-work opt-in, and left the submissions untouched (they're already read case-insensitively). Follow-up to #168.

## Site — how submissions are checked (October 2026)

### Added
- **New post: `/blog/how-viberank-checks-submissions`.** It covers the synthetic $1.8M day that reached #1 (#182): what it was, why it passed, the per-day checks from #186, what a verified badge means, and what a leaderboard built on self-reported usage can't prove. It's linked from the footer.

### Fixed
- **The Claude Code cost post reports the month its live figures were refreshed as `dateModified`, not a frozen date from August.** The figures are re-measured hourly.

## Site — models and tools wear their vendor's colors (September 2026)

### Changed
- **Charts color a model by its vendor, not by its rank.** Rank-coloring painted whatever came second in blue, so a profile whose top two models were both Claude showed one in OpenAI's color. Claude models now take Anthropic oranges and golds, OpenAI blues, DeepSeek a distinct indigo, Google greens, Meta purples, Mistral rose, Qwen cyan, GLM lime; xAI and Moonshot are drawn as off-white and slate, since their brand black would vanish on the dark surface. Same-vendor models take that family's shades in order of all-time cost. Applies to the profile usage chart (a model keeps its color in every range, matching the model list; Other stays gray), the model and tool lists, and the /stats model and tool lists. Unknown vendors and harnesses that run any model (OpenCode, OpenClaw, pi, Hermes, …) get hues chosen to be far from every vendor's. A vendor with more models than shades cycles its own family, so a fifth Claude model stays orange-gold, and no real model or tool is ever drawn in Other's gray. Checked with the dataviz validator against the chart surface.
- Tool labels for Antigravity, Grok Build and ZCode, which ccusage 20 reads.

## Site — tier ladder recalibrated, with a new top tier (September 2026)

### Changed
- **The top of the ladder means something again.** Tiers were calibrated in June 2026 (797 developers, top ≈ $57K) so that Supernova was the top 0.5%. Lifetime totals only grow; by September (1,216 developers, top ≈ $440K) the $50K Supernova held the top 6% and Inferno or better the top 17%. The lower rungs keep their thresholds, so getting started is as rewarding as before (Ember $100+, Flame $1K+, Blaze $5K+); the top is re-spaced: **Inferno $25K+** (≈ top 11%), **Supernova $100K+** (≈ top 2.5%) and a new **Hypernova $250K+** (top 0.5%, with its own glow). The legend, FAQ, home copy and the tokenmaxxing post follow.
- `/stats` counts tiers in SQL; migration `021_tier_ladder.sql` redefines `get_site_stats()` with the new buckets (otherwise unchanged from 008), and `test/tiers.test.mts` fails if the SQL and `src/lib/tiers.ts` ever disagree again.

## Site + API — Tako in the house slots (October 2026)

### Added
- **Tako, the maker's open-source Mac terminal for running many Claude Code and Codex agents at once, now has three placements.** It's labelled "from the maker of viberank", not as a sponsor. The placements are:
  - A one-time home banner, dismissible, which replaces the August leagues announcement.
  - A footer link.
  - The line the CLI prints after a submission. A paid `SPONSOR_CLI_NOTICE` still takes that line when it's set.
  - Clicks report `tako_clicked` with the placement.

## Site — usage from a machine that no longer submits stays counted (September 2026)

### Fixed
- **Unattributed usage is compared model by model, not as a whole day.** A day holding both a no-machine-id slice (web uploads, pre-1.2 CLIs) and id'd machine slices showed only the larger of the two (#81), so a replaced or wiped machine's history hid every other machine's usage that day. Where both sides carry a complete per-model split, each model now takes the larger side and models only one side used are added. A copy of an id'd machine's day still matches it model for model and adds nothing, including across ccusage model renames (date suffixes, provider paths, dotted versions, and a `[tool]` prefix a newer ccusage adds, so `[openclaw] google/gemini-3-pro` beside `google/gemini-3-pro` takes the larger, not the sum). The result never falls below the whole-day rule on cost or any token field, so a split that is a little short of its slice can't lower a day. Days without a complete split keep the whole-day rule.
- Same-model days from a retired machine can't be told apart from a copy automatically and remain counted once.

### Operations
- `POST /api/admin/recompute-unattributed` re-derives stored days that hold an unattributed slice beside id'd ones, since aggregates are written at submit time. Admin only. `{}` reports what would change; `{ "apply": true, "limit": 50 }` writes the largest changes first and re-sums each affected submission. It only raises days: a day is written when the new value is no lower on every field and higher on cost or tokens, so manual repairs are never undone. Idempotent: repeat until `pending` is 0. Back up the affected `daily_breakdowns` and `submissions` rows (from the dry-run report) before `apply`, as with any prod repair.

## Site — the profile chart names the models in range (October 2026)

### Fixed
- **New models no longer render as Other on the usage chart.** The chart picked its five colored series by all-time cost and the server folded every other model into Other before the chart saw it, so the 7d / 30d views could only slice days. A long history kept retired models in color while the ones in current use sat in gray (seen on one profile: 93–100% of recent days' cost as Other). The server now passes per-model daily costs, and the chart ranks the top 5 within the selected range and folds the rest plus unattributed cost into Other (#180). Colors follow rank in the view, so they stay distinct, and the legend lists only series in range.

## Site — profile work insights (September 2026)

### Added
- Profiles with at least three active days now show cache use, blended token cost, output share, daily tool and model mix, machine concurrency when available, and activity steadiness. Four token metrics include comparisons with developers who have at least $100 in unflagged submissions; the shared baseline is cached for two minutes. Machine IDs stay server-only.

## Site — dollar figures say what they are (October 2026)

### Fixed
- **Profile dollars no longer read as money paid.** Every dollar figure is ccusage's API-equivalent estimate — what the tokens would cost at list API prices — and most developers pay a flat subscription well below it. The profile's headline tile now reads "API-equivalent" instead of "Total spent" (with a tooltip saying so), "Monthly spend" is "Monthly API-equivalent", the profile sheet shows "Value · API-equivalent", and the profile's title, meta description and structured data say "API-equivalent". The share card, its share text, the homepage OG image ("Total Spent"), the tier badge tooltip ("$X+ spent") and the /stats meta descriptions follow suit. Idea from #177.

## CLI v1.12.0 — the prompt names the account you'll land on (October 2026)

### Fixed
- **An organization's name is no longer pre-filled as your username.** Running the CLI inside an org-owned repository pre-filled the remote's owner, and one Enter created a profile under an organization nobody can sign in as (#181). The CLI now asks GitHub's public `GET /users/{owner}` (unauthenticated, 2s timeout, only the owner name is sent) and pre-fills only a confirmed user. An organization, or an owner GitHub couldn't confirm (offline, rate limited), is shown as a hint in the question, like the `git config` guess.
- **With a saved token, the confirmation shows the token's owner.** The server files token-signed submissions under the token's owner and ignores `X-GitHub-User`, but the CLI still asked for a username and confirmed `Submit to Viberank as @<typed name>`, so the two could disagree (#181). `login` now records the owner, a submit refreshes it, skips the username prompt and confirms `Submit to Viberank as @owner (signed in)`. A revoked token is reported before ccusage runs. Scheduled runs log the owner they submitted as.
- Against a server without the new endpoint, the CLI keeps the username prompt but confirms `Submit to Viberank with your saved token?` rather than naming an account it can't vouch for.

### Added
- `GET /api/token/whoami` returns `{ username }` for a valid `Authorization: Bearer vbr_…` token and 401 otherwise. It uses the same resolver as `/api/submit`.

## Site — one day can't carry a year's allowance (October 2026)

### Fixed
- **A single synthetic day reached #1 on both boards** ([#182](https://github.com/sculptdotfun/viberank/issues/182)). `MAX_DAILY_COST` only ever capped the report's total (× 365), so one $1,825,000 day of pure cache reads, priced exactly at the per-model floor and with no model split, passed every check. Each day is now checked as well. A day over $150,000 is rejected; the largest honest day in the archive is about $126K. A day over $5,000 must carry a per-model split whose costs add up to it within 10%. Across all 4,960 archived payloads, the only day either rule rejects is the synthetic one. The day has been removed from production.
- **The 50-model cap cut real rows from `--by-agent` reports.** Those reports repeat a model once per agent, and the cap ran before the rows were folded together, which left one profile's split short on 280 days. Repeats are now folded first.
- **`X-Machine-Id` can't claim a server slice name.** `default`, colon-suffixed keys and anything outside `[A-Za-z0-9._-]{1,128}` get a 400. All 395 machine IDs in the archive already fit.

## Site + CLI — a different folder's smaller count is not a deletion (September 2026)

### Fixed
- **Totals no longer drop when two submitters on one machine count different folders.** Drift detection (#112) compares a machine's per-month transcript count with its last one and honours lower totals when the count shrinks. A machine with a script that counts a folder merged from several hosts and the CLI counting `~/.claude/projects` sends both under one machine id; the CLI's smaller count read as deleted history and lowered the account every night until the script ran again (seen in production: −$17.6K and −32.6B tokens overnight). The CLI now sends a 16-hex hash of the counted folder with its corpus, and the server compares corpora only within the same scope. A new scope has no prior, so it yields no deletion verdict and the high-water mark holds. Clients without a scope keep comparing exactly as before.
- Migration `019_corpus_scope.sql` adds the `scope` column and re-keys `corpus_observations` on it. Until it is applied, the server falls back to the unscoped comparison.

## Site — the efficiency board weighs volume (September 2026)

### Fixed
- **A short, cheap history no longer tops the efficiency board.** Ranking on raw tokens per dollar rewarded having spent little: 1B tokens for $120 scored 8.3M/$ and ranked #1 over developers with hundreds of billions of tokens at 3–4M/$. The board now ranks on a volume-weighted score — each ratio shrunk toward the site median (1.2M tokens/$) by a prior worth $1,000 of spend — so short histories report roughly the median and long ones their own ratio. The displayed number is still the raw tokens per dollar, and the $100 floor stays. Constants live in `src/lib/efficiency.ts`; migration `020_efficiency_score.sql` stores the score as a generated column, and the board falls back to the raw ratio until it is applied.

## Site — Muse Spark clears the cost floor (September 2026)

### Fixed
- **Muse Spark models get the cheap-model floor.** pi running Meta's Muse Spark over OpenCode Go is priced by ccusage at ~4.6e-9 per token, so a real multi-agent report where pi is 91% of the tokens landed at 3.6e-8 and was rejected as "Cost per token ratio is unrealistic". `muse-spark` now joins `deepseek`, `mimo`, `minimax` and `big-pickle` at `1e-9`; every other model keeps `1e-7`, and the floor still follows the model name, not the tool.

## Site — the leaderboard no longer blanks on a half-set date range (September 2026)

### Fixed
- **Picking one end of a custom date range emptied the board, and so did pressing All afterwards.** The board cleared its rows on every change to the From/To inputs, but a single date isn't a range, so no new query ran to refill them and it sat on "No submissions yet" until the sort was switched. Seen on the tokens board: set From, then clear To and press All to go back, and the board stays blank. The reset now follows the query the board actually runs, so only a real filter change clears it.
- **Loading a date range shows the skeleton instead of "No submissions yet".** The 30-day board takes a few seconds to aggregate, and during that wait it told visitors the leaderboard was empty.

## Site — profiles whose handle exists in two casings open again (September 2026)

### Fixed
- **Every casing of a handle with more than one profile row returned 404.** `profiles.username` is unique case-sensitively and the submit path looked profiles up by exact match, so an `X-GitHub-User` header typed as `some-dev` next to an existing `Some-Dev` inserted a second row. `getProfile` then read both with `ilike` + `.single()`, which errors on two rows, so the page, the modal and the README badge all reported "not found" for either casing while the leaderboard kept listing the user. The sitemap shows 22 such handles today.
- `getProfile` now resolves any casing to one canonical row (most submissions, then oldest), and the submit path matches profiles case-insensitively, so a new casing updates the existing profile instead of creating another.
- Usernames in these lookups are escaped for `ilike`, so `%`, `_` and `*` in a URL match literally instead of matching other profiles.

## MCP v1.1.0 — signed submissions (September 2026)

### Fixed
- **The MCP server signs submissions with the CLI's API token** (`VIBERANK_TOKEN` or `~/.viberank/config.json`) and sends the CLI's machine ID. It only ever sent `X-GitHub-User`, which the server now refuses for verified usernames, and without a machine ID its uploads couldn't be told apart from the same machine's CLI runs.

### Docs
- README, CLI README, VALIDATION.md and the MCP README describe the lossless merge, one row per user, the verified-profile 403, the per-model cost floor, and the 017 deploy-order exception.

## Site — sign-in emails are actually kept (September 2026)

### Fixed
- **The #148 email capture never wrote a row.** `events.signIn` receives the normalized user from `profile()`, not GitHub's raw profile, so reading `profile.login` returned undefined and the handler exited early on every sign-in. It now reads `user.username`, and a failed write is logged instead of ignored. (Hidden until now by the sign-in outage fixed in #156.)

## Site — reconstructed days stay out of the reports (September 2026)

### Changed
- **Days rebuilt from `stats-cache.json` are marked `estimated`** (migration 018) and skipped by the monthly reports, whose medians, p90s and per-model splits are published as measured figures. They still count on the board, profiles and wrapped: the tokens were really spent, only the per-day split is allocated (#138). 91 days are flagged today.

## CLI v1.11.0 — no more accidental second profiles (September 2026)

### Fixed
- **The username prompt pre-fills the handle this machine last submitted as**, and switching to a different one asks first (default: no). A stray reply to the prompt created the `NO` profile next to its owner's real one (#151), and a guessed default created `Matt` (#141).
- The final prompt names the profile it will write to: `Submit to Viberank as @you (https://www.viberank.app/profile/you)?`

## Site — missing profiles return 404

### Fixed
- `/profile/<unknown>` rendered "Profile not found" with a 200 status; it now returns a real 404 with the same page.

## Site — one row per developer (September 2026)

### Fixed
- **Every submission from a user lands in the same row.** Rows were keyed by source (CLI vs web) and overlapping date range, so switching methods or submitting a non-overlapping range created a second row; 79 users had 171 rows and the board ranked each separately. Per-machine slices already make a single row safe to share.
- **Unverified submissions can no longer write into a verified profile.** A username claim without a token could merge into a verified CLI row and flip it back to unverified. Once a username is verified, unverified submissions to it get a 403 that says to run `npx viberank-cli login`, and the refusal doesn't spend the rate limit.

## Site — machine IDs are private again (September 2026)

### Fixed
- **CLI machine IDs were readable through the public API.** `daily_breakdowns.machine_contributions` is keyed by machine ID and the table is public-read, while `/privacy` lists the machine ID as server-only. Browser-reachable reads now name their columns, and migration 017 withholds that column from the anon and authenticated roles.

## Site — cheap models can submit (September 2026)

### Fixed
- **The cost-per-token floor is priced per model.** A flat 1e-7 floor assumed frontier-lab cache pricing, so honest reports from DeepSeek (cache hits at 2% of a miss) and OpenCode's MiMo/MiniMax/big-pickle models could never submit (#150, #154). Each model's tokens are now held to that model's floor; reports using only standard models are checked exactly as before, and a cheap model can't launder inflated tokens from another model in the same report. Replayed all 3,666 archived submissions: none newly rejected.
- DeepSeek Harness is a recognised tool (`/tool/deepseek`), from @dprvda's #154.

## Site — merges and uploads never delete history (September 2026)

### Fixed
- **Merging submissions is lossless and back on.** The merge now combines every row's per-machine slices per day: the same machine seen twice keeps its larger observation, distinct machines sum, and nothing a row held is dropped. It used to pick one whole row per day with web uploads winning, then delete the rest (#152). Dry-run against every user with duplicate rows: the merged total always lands between their largest row and the sum of rows. Rule from @cjrogerlo's #153.
- **A web upload (no machine ID) no longer wipes other machines' or tools' data for its days** (#138), and a CLI submission no longer drops an earlier web upload's days. Unattributed data now sits beside per-machine data; the day shows whichever is larger, never the sum (#81 still holds).
- **Legacy days (pre-#43) are kept** when a newer CLI first submits them, instead of being replaced.
- **A rejected submission no longer spends the hourly rate limit.** Validation ran after the limiter, so a user whose data failed a check had to wait an hour to retry a fix (#150).

## Site — GitHub sign-in works again (September 2026)

### Fixed
- **GitHub sign-in ended at `error=OAuthCallback` for everyone since ~2026-08-21.** GitHub began sending `iss` on OAuth callbacks; next-auth 4.24.11's GitHub provider declared no issuer, so `openid-client` rejected every callback and no session was created. Bumped next-auth to 4.24.15, which carries the upstream fix (nextauthjs/next-auth#13412). CLI submissions and existing API tokens were unaffected; new sign-ins, `/settings/tokens`, verified uploads and sign-in email capture were blocked. Diagnosis credit to @mattw90 (#139) and @dpmango (#147).

## Site — a privacy page (August 2026)

### Added
- **`/privacy`.** Until this week the site stored handles and public usage figures, and the absence of a privacy page was defensible. Storing sign-in emails changed that. The page splits what is public (handle, avatar, usage totals, daily breakdowns, league membership, the opt-in `/hire` address) from what is server-only (the sign-in email, the CLI's machine ID, hashed API tokens, raw ccusage payloads and session-log file counts), says plainly that the email is not used for marketing and that nothing is sent to it today, and documents how to have a profile deleted. Linked from the footer and listed in the sitemap.
- Two things it is careful to state accurately: the CLI's machine ID is a random UUID generated on the user's own machine, not anything derived from their hardware; and the corpus scan records file and byte *counts* of the session-log folder, never contents.

## Site — sign-in emails are kept (August 2026)

### Added
- **The email GitHub already returns at sign-in is now stored.** The `user:email` scope has been requested since launch and the provider callback already mapped `profile.email`, but nothing downstream kept it: the jwt callback carried only `username`, sessions are stateless, and profiles are created by `/api/submit` rather than by signing in. Every sign-in since launch discarded a working address. Measured cost of that: 1,125 developers and 8 addresses on file, all volunteered through `/hire` — so there is no way to tell the 736 profiles whose data stopped more than 90 days ago that autosubmit finally works. Backfill is not available: only 18% of profiles expose a public email on GitHub (7 of a random 40, with 5 accounts no longer resolving), and GitHub's terms prohibit using site information to send unsolicited mail. Capture is therefore forward-only, starting now.
- Addresses live in a new `profile_emails` table (migration 016) rather than a column on `profiles`, following the same reasoning as invite codes in 015: `profiles` carries a `Public read profiles` policy with `USING (true)` and is read with `select("*")` under the anon key in five places, and RLS is row-level rather than column-level — an email column there would be a published email column. The new table has RLS enabled and **no policies at all**, so only the service role can touch it. Verified against production: with a row present, the anon key reads `[]` and its insert is rejected `42501`.
- Persisted from a NextAuth `signIn` **event** rather than a callback, so a write failure can never cost someone their sign-in, and the address never enters the session or reaches the browser.

## CLI v1.10.0 — autosubmit is a backup, not a rank chore (August 2026)

### Changed
- **The autosubmit prompt now leads with what is actually at stake.** Claude Code deletes session transcripts older than `cleanupPeriodDays` — 30 by default — on startup, with no warning and no recovery; every tool reading `~/.claude/projects` loses that history at the same moment, and a report already submitted here survives it. The old pitch ("keep my rank up to date") was the vanity reason and converted badly: 62 of ~1,100 people had ever sent a second report. On our own data 38.7% of submissions span 31 days or less, with the 25th percentile sitting exactly at 30 — the default's fingerprint. When a report reaches back roughly that far the prompt says so, hedged, because a five-week-old install is indistinguishable from a pruned one.
- **Saying yes without a token no longer dead-ends.** It printed two commands to run later and stopped — at the exact moment someone had just agreed. `login` is now a reusable non-fatal token flow the prompt runs inline.
- After enabling, the CLI also says how to stop the loss at its source: `"cleanupPeriodDays": 3650`.

### Fixed
- `historyWindow` read only `date`, but ccusage's aggregate report keys days as `period` — the personalised line would have silently never appeared on a real report while passing every fixture written with `date`. Caught by rendering against a real `cc.json`.
- The history reach was computed from the raw clock, so the same report read 29 days at midnight and 30 at noon.

## CLI v1.9.0 — a Claude cleanup no longer lowers Codex (August 2026)

### Fixed
- **A drift verdict about Claude files lowered the whole day, including other tools** (#125). The corpus scan reads `~/.claude/projects` and is evidence about Claude alone, but a mixed day was stored as one lump per machine, so honouring a Claude deletion took the same day's untouched Codex tokens with it. Mixed days are 9.18% of daily rows but **34.33% of all cost on the board**. The CLI now passes `ccusage --by-agent`, whose per-agent slices reconcile with their row to $0.000000 across a real 103-day report; the server keeps a split only when it reconciles and lowers the corpus agent alone. Reports without a split behave exactly as before, and the flag is dropped silently if an older ccusage rejects it.
- **`git config user.name` was pre-filled as the username prompt's default** (#141), so a reflexive Enter submitted under it. That created a public profile called `Matt` holding 86B tokens belonging to `mattw90` — both submissions shared a machine id. Validation cannot catch this: `Matt` is a well-formed GitHub handle. Only a GitHub remote pre-fills now; a git-config guess is shown in the question instead.

## CLI v1.8.0 — you find out where you landed (August 2026)

### Added
- A successful submission now prints your rank, percentile and tier, plus a paste-ready README badge. Only 3 repositories on GitHub embedded a viberank badge, because the success path never gave anyone anything to share.

## CLI v1.7.0 — autosubmit is offered where it makes sense (August 2026)

### Added
- The CLI offers autosubmit after a successful submission, defaulted to yes, instead of leaving it buried in `/settings/tokens` where almost nobody found it. Deliberately a prompt and not a silent default: it installs a scheduled job that uploads daily.

## CLI v1.6.0 — Windows submissions work again (August 2026)

### Fixed
- **`npx viberank-cli` died on Windows** with `Error: spawnSync C:\Program Files\nodejs\npx.cmd EINVAL`, submitting nothing (#137). v1.5.0 started resolving npx next to the running node binary so scheduled jobs wouldn't need PATH — but on Windows the only thing on disk named npx is `npx.cmd`, and Node has refused to spawn a batch shim without `shell: true` since the CVE-2024-27980 fix (18.20.2 / 20.12.2 / 21.7.3). Every Windows run that regenerated `cc.json` hit it. npx is now invoked as npm's own `npx-cli.js` through the already-running node binary: absolute, shell-free, and identical on every platform (`packages/viberank-cli/lib/npx.js`).
- **Autosubmit on Windows scheduled `npx` as a program**, which Task Scheduler cannot launch either; the daily and logon tasks now carry the same node + `npx-cli.js` argv.
- **Autosubmit under Homebrew node was PATH-dependent on macOS.** Homebrew keeps npm outside the node keg and links the two with a symlinked shim, whose `/usr/bin/env node` shebang a launchd job with a minimal PATH cannot satisfy. The shim is now followed to the real `npx-cli.js`.
- `viberank login` opens the token page with `start "" "<url>"` on Windows — `start` reads its first quoted argument as a window title.

## CLI v1.5.0 — autosubmit actually submits (August 2026)

### Fixed
- **Scheduled autosubmit runs never submitted.** Three compounding bugs: `submit --quiet` still ran interactive prompts, which cancel silently (exit 0) with no TTY; `cc.json` was written to the scheduler's working directory (`/` under launchd); and ccusage was invoked via `npx` from PATH, which launchd/schtasks jobs don't have node on. Every scheduled run since the feature shipped was a no-op that looked successful in the logs. `--quiet` (or any non-TTY stdin) now takes a dedicated prompt-free path: token-authenticated, PATH-safe ccusage invocation resolved next to the running node binary, temp file under `~/.viberank/`, network retries with backoff, and one timestamped log line per run — success or failure, with a real exit code.
- **Missed-run catch-up now works on all three platforms**, not just Linux. launchd's calendar trigger doesn't fire across a power-off, and schtasks DAILY doesn't catch up either; macOS now also runs at login (`RunAtLoad`) and Windows gains an `ONLOGON` companion task. A 20-hour staleness guard in the CLI keeps catch-up triggers from double-submitting.
- The interactive flow now remembers your confirmed GitHub username (`~/.viberank/config.json`) so scheduled runs can label submissions without prompting; the server still resolves identity from the API token either way.

## v2.0 — Multi-tool leaderboard (June 2026)

viberank evolved from a Claude Code leaderboard into the leaderboard for **all AI coding usage** — Claude Code, Codex, Gemini CLI, Copilot, OpenCode and every other tool [ccusage](https://github.com/ryoppippi/ccusage) tracks.

### Fixed
- **Submissions were failing** with `Invalid date format: undefined` — ccusage v20's default report keys daily rows by `period` (not `date`). All ccusage report shapes are now normalized server-side at a single chokepoint (`src/lib/ccusage.ts`), so old and new output both work. (#49)
- **"Token totals don't match" rejections** for Gemini/Codex users — reasoning/thinking tokens are counted in `totalTokens` but not broken out by ccusage. The token check is now one-sided (`total >= components`) with a cost/token ratio guard as the anti-inflation defense. (#48)
- Merge button / web upload RLS failures: all writes (claim/merge, upload, admin flag) now run through authenticated server routes with the service-role client. (#42, #47)
- Token stats now roll over to trillions (`2.3T`, previously `2305.1B`).

### Added
- **Multi-tool support** (#45): submissions record which tools contributed (`submissions.tools[]`, `daily_breakdowns.agents[]`, migration `002`); tool chips on every row; an "All tools / Claude / Codex / …" filter.
- **Per-tool leaderboards** at `/tool/claude`, `/tool/codex`, `/tool/gemini`, `/tool/copilot`, `/tool/opencode` — server-rendered with FAQ + structured data.
- **Server rendering everywhere**: homepage (first page + stats, ISR 5 min), profiles (single cached DB read shared with metadata), tool boards (ISR hourly). Structured data: FAQPage, ProfilePage, BreadcrumbList, BlogPosting.
- **Global rank** on profile pages.
- **Full redesign**: editorial scrolling layout with hero, top-3 podium, sticky filter bar, homepage FAQ, site footer; flat dark theme (no gradients).
- **Blog**: three data-backed posts (tool cost comparison, what Claude Code costs, cutting your AI coding bill) + Tailwind Typography (post formatting was previously broken).
- `pnpm test`: zero-dependency test harness for ccusage normalization/validation (`test/ccusage.test.mts`).

### Changed
- npm packages renamed (the old names belong to the original author): CLI is now [`viberank-cli`](https://www.npmjs.com/package/viberank-cli) (v1.1.0, pinned to `ccusage daily --json`), MCP server is [`viberank-mcp`](https://www.npmjs.com/package/viberank-mcp).
- Branding broadened additively: "Claude Code, Codex & AI Coding Leaderboard" (the Claude Code keyword is preserved everywhere for SEO; no URL changes).
- Historical submissions backfilled with tools derived from their `models_used`.

### Removed
- The dormant Convex backend — viberank is Supabase-only. The Vercel build no longer wraps `convex deploy`.

### Known limitations
- Multi-machine submissions with overlapping dates overwrite rather than sum daily data (#43) — ccusage exposes no machine identifier; a CLI-supplied machine ID is the planned fix.
