# viberank-cli

Submit your AI coding usage stats — **Claude Code, Codex, Gemini CLI, Copilot, OpenCode and more** — to the [viberank](https://www.viberank.app) leaderboard.

## Usage

No install needed:

```bash
npx viberank-cli
```

This will:
1. Generate your usage data with `ccusage@20 daily --json` (aggregated across **all** AI coding tools detected on your machine), saved to `~/.viberank/cc.json` rather than your current folder
2. Submit it to the viberank leaderboard
3. Show your week: rank of N on your board, movement since last week, spend this week, and the gap to the person above
4. Give you your week's recap link and your profile

```
  Week 48 · day 3 of 7 · 4d 9h left
  #41 of 126 Ranked   ▲6 since last week
  $835 this week · 1.1B tokens · ≈ 0.6 plans
  $27 behind @palewave · 4-week streak

  Recap:   https://www.viberank.app/recap/2026-W48/you
  Profile: https://www.viberank.app/profile/you?me=you
```

### Verify with GitHub, from the terminal

The Ranked board lists GitHub-verified people only. On a first run in a terminal, after reading your usage, the CLI asks **"Verify with GitHub to join the Ranked board? (Y/n)"**. Say yes and it shows a short code and opens your browser:

```
  Verify with GitHub

  Your code   HXKT-4Q2M
  Approve at  https://www.viberank.app/link?code=HXKT-4Q2M
```

Check the code matches, sign in with GitHub and click **Approve**. The terminal picks it up within seconds, saves a token, and asks one last question: submit and keep it current daily (autosubmit), submit once, or cancel. Your earlier unverified submissions under that GitHub name become yours. No token to copy.

`npx viberank-cli login` runs the same sign-in on its own (add `--no-browser` to just print the link). In an agent's shell or CI the CLI never asks; it prints one line pointing at `npx viberank-cli login`.

Weeks run Monday to Sunday, UTC. Only GitHub-verified, human-scale entries are on the Ranked board; anything else shows its board (Open or Fleets) and why. Against a server without weekly standings, the CLI prints the lifetime rank as before.

From Monday 12:00 to Wednesday UTC, once a week has closed and frozen, the first submit on each machine adds one line with that week's final result and its recap card: `Week 48 final: #12 on Ranked · recap: https://www.viberank.app/recap/2026-W48/you`. It is shown once per week (remembered in `~/.viberank/config.json`), never in `--quiet` runs, and skipped silently if the site does not answer within 2 seconds.

Each submit also saves `~/.viberank/standing.json`, which `status --format` and the Claude Code plugin's status line read without touching the network.

If ccusage finds no usage at all, nothing is submitted, and the CLI says where ccusage looked and the usual reasons it came back empty (a different machine, WSL versus Windows, a custom config folder).

### Without a terminal

In an agent's shell, CI or a pipe, the CLI never prompts. It submits when it has a token, or when you name the account and confirm up front:

```bash
npx viberank-cli login --token vbr_…          # once; or set VIBERANK_TOKEN
npx viberank-cli                              # then submits, verified

npx viberank-cli --user your-github-handle --yes   # unverified, no token
```

With neither, it prints those options and exits without submitting.

## Stay on the board

Claude Code deletes session transcripts older than `cleanupPeriodDays` — **30 days by default** — on startup, with no warning and no recovery. Every tool that reads those files loses that history at the same moment. What you have already submitted here survives it.

A one-off submission also freezes your rank on the day you ran it. Two commands fix both:

```bash
npx viberank-cli login       # approve in the browser with GitHub
npx viberank-cli autosubmit  # submit once a day, in the background
```

Most people run these once and never think about it again. After a submit in a terminal, the CLI offers this in one line with a yes/no question; it never asks in an agent's shell, CI or `--quiet`.

**Using Claude Code?** The [viberank plugin](../viberank-claude-plugin) syncs when sessions start and end (at most hourly) and puts your rank in the status line, with no scheduler job.

To stop the deletion at the source as well, add `"cleanupPeriodDays": 3650` to `~/.claude/settings.json`.

`autosubmit` registers with your operating system's own scheduler — **launchd** on macOS, a **systemd user timer** on Linux, **Task Scheduler** on Windows — instead of running a daemon of its own. Those already survive reboots, catch up after a missed run, and write logs; a node process sitting in your tray to fire once a day would be a worse version of software you already have.

It runs at the hour you choose (9 by default) and at a minute fixed per machine, so not everyone submits at once. Without a saved token it walks you through `login` first; a scheduled job cannot see `VIBERANK_TOKEN`, so it needs the saved one. If the scheduler refuses the job, nothing is left half-installed and you see the scheduler's own error. Every scheduled run writes one dated line to `~/.viberank/autosubmit.log` (kept to the last 200).

`npx viberank-cli status` tells you whether it is working: whose token it is, or that it was revoked; the schedule and the scheduler's last exit code; the last successful submission and how long ago, with a warning after 48 hours without one; your saved standing for the week; and the recent log lines.

### Your recap card, once a week

Each Monday at 12:00 UTC last week freezes and you get a shareable recap card. The first background sync (autosubmit or the Claude Code plugin) after that writes one line to the log and shows one desktop notification:

```
Week 48 final: you finished #12 of 109. Your card: viberank.app/recap/2026-W48/you
```

Once per week per machine (remembered in `~/.viberank/recap-state.json`), only after a submission has gone through, and never with a browser. macOS uses `osascript`, Linux uses `notify-send` when it is installed; Windows gets the log line only. If your first run of the week is in a terminal instead, the same line is printed under your standing, on any day of the week. To turn the notification off, set `VIBERANK_NO_NOTIFY=1` or add `"notify": false` to `~/.viberank/config.json`; the log line stays. A scheduled job does not see your shell's environment, so for autosubmit the config setting is the one that works.

## Status line

`npx viberank-cli status --format short` prints one line from the saved standing, and never touches the network:

```
vr #41/126 ▲6 · $27 to @palewave
```

Once the week has closed it says `final` and adds your recap address when the line stays within 80 characters: `vr wk48 final #41/126 · viberank.app/recap/2026-W48/you`.

Formats: `short` (default), `compact` (`#41 ▲6`), `long` (`viberank wk48 d3 · #41/126 Ranked ▲6 · $835 · $27 to @palewave · 4w streak`), `json`, or a template such as `"{rank}/{of} {move}"` (keys: rank, of, move, gap, above, week, day, cost, tokens, plans, class, streak, user, status). Without a terminal on stdout (inside a status line), plain `status` prints the short line too. For a status line, `node ~/.viberank/statusline.mjs` (installed by the Claude Code plugin) starts faster than npx.

> **Turned autosubmit on before 1.13?** Run `npx viberank-cli autosubmit` once. Older jobs started without a PATH, so they could not find node and never submitted, and a job that cannot start cannot update itself.

## Commands

| Command | What it does |
|---|---|
| `npx viberank-cli` | Submit now (interactively when there is a terminal) |
| `npx viberank-cli login` | Verify with GitHub in the browser and save a token (or pass `--token vbr_…`) |
| `npx viberank-cli logout` | Forget the saved token, and turn autosubmit off |
| `npx viberank-cli autosubmit` | Submit once a day in the background |
| `npx viberank-cli autosubmit off` | Stop submitting automatically |
| `npx viberank-cli status` | Token, schedule, last submission, this week and recent runs |
| `npx viberank-cli status --format short` | One line of weekly standing for a status line (offline) |
| `npx viberank-cli --help` | Every command and option |

| Option | What it does |
|---|---|
| `--user <handle>` | GitHub handle to submit as, when there is no token |
| `-y`, `--yes` | Submit without asking for confirmation |
| `--token <token>` | With `login`: the token to save, without a prompt |
| `--no-browser` | With `login`: print the link instead of opening a browser |
| `--paste` | With `login`: paste a token from the site instead of approving in the browser |
| `--quiet` | Scheduled mode: no prompts, one line per run in the log |
| `--every <hours>` | With `--quiet`: skip if a submission landed within this many hours (default 20) |
| `--format <format>` | With `status`: `short`, `compact`, `long`, `json` or a template |
| `-v`, `--version` | Print the version |

### Global install (optional)

```bash
npm install -g viberank-cli
viberank
```

## Prerequisites

- Node.js 18 or higher
- You've used at least one supported AI coding tool (Claude Code, Codex, Gemini CLI, …)
- Either an API token (`viberank login`), or git configured with your GitHub username

## Tokens

`npx viberank-cli login` gets you one without leaving the terminal (it shows up on the tokens page as "CLI (linked <date>)"), or mint one by hand at **[viberank.app/settings/tokens](https://www.viberank.app/settings/tokens)**. A token both authenticates a background run and marks the submission **verified**, so it earns a blue check without a browser sign-in.

`login` writes it to `~/.viberank/config.json` at mode `0600`. `VIBERANK_TOKEN` takes precedence, so CI and containers never need a file on disk:

```bash
VIBERANK_TOKEN=vbr_… npx viberank-cli
```

Only the SHA-256 of a token is ever stored server-side; the plaintext is shown once and is unrecoverable. Revoke a leaked one from the same page.

## Multiple machines

Supported — a laptop and a desktop sum into one profile rather than overwriting each other. Each machine writes an anonymous random UUID to `~/.viberank/machine-id` on first run and the server keeps usage as a per-machine slice. No hardware or identifying information is involved.

Your totals also never silently drop: if a re-submission reports less than that machine previously contributed — a pruned `~/.claude/projects`, a fresh install — the higher prior figure is retained. The CLI does report per-month file and byte **counts** of your transcript corpus so genuine deletion can be told apart from a partial export, plus a short hash of the folder it counted so they are only ever compared with earlier counts of that same folder. Counts and the hash only; no transcript content or path leaves your machine.

## Manual usage

The CLI always generates a fresh report, so a stale one is never what gets sent; it no longer picks up a `cc.json` in the current folder. To send a report you made yourself, upload it on the site or post it directly:

```bash
# Generate usage data across all detected tools
npx ccusage@20 daily --json --by-agent > cc.json
```

## Direct API usage

```bash
GITHUB_USER=your-github-username   # your GitHub login, not your display name

curl -X POST https://www.viberank.app/api/submit \
  -H "Content-Type: application/json" \
  -H "X-GitHub-User: $GITHUB_USER" \
  -d @cc.json
```

## Verification

Submissions made with a token (`viberank login`) are **verified** and get a blue check immediately.

Without one, the CLI falls back to an `X-GitHub-User` header — anyone can set that, so those rows appear with a `cli` badge (unverified). Once a username is verified, unverified submissions to it are refused: run `npx viberank-cli login` and submit again.

With a saved token there is no username prompt: the server files the submission under the token's owner, so the CLI looks that owner up and confirms `Submit to Viberank as @you (signed in)`.

Without one, the username prompt pre-fills the handle this machine last submitted as, and asks before switching to a different one, so a stray answer can't start a second profile. On a first run it pre-fills the repository remote's owner only when GitHub confirms that owner is a user, not an organization.

## Troubleshooting

- **"npx viberank-cli" not found** — try `npx viberank-cli@latest` or clear the npx cache with `npx clear-npx-cache`
- **"Failed to submit data"** — the report that was sent is in `~/.viberank/cc.json`; make sure you are on the latest CLI (`npx viberank-cli@latest`) and retry
- **"GitHub username not found"** — just type it at the prompt. The CLI no longer pre-fills `git config user.name`, because that is usually a display name and accepting it created profiles belonging to nobody (#141)
- **"ccusage found no usage"** — the CLI lists where ccusage looked. Run it on the machine (or the side of WSL) where you use your AI coding tools, or point `CLAUDE_CONFIG_DIR` / `CODEX_HOME` / `ANTIGRAVITY_DATA_DIR` at a custom folder (T3 Code Antigravity ACP profiles under `~/.t3` are discovered automatically)
- **"There is no terminal here to ask questions in"** — see [Without a terminal](#without-a-terminal)
- **Autosubmit isn't firing** — `npx viberank-cli status` shows the scheduler's last exit code, the last successful submission, and the last few lines of `~/.viberank/autosubmit.log`. Exit code 127 means the job could not find node: run `npx viberank-cli autosubmit` once to rewrite it
- **WSL: "systemctl --user daemon-reload failed"** — WSL runs without systemd unless `[boot] systemd=true` is set in `/etc/wsl.conf` (then `wsl --shutdown`). Or run `npx viberank-cli submit --quiet` from cron
- **"Rate limit exceeded"** — the server limits how often one account can submit; the CLI says how long to wait, and a scheduled run sits out a wait of up to ten minutes by itself
- **"@you is verified, so submissions to it need to be signed"** — your profile is verified and this run had no token. In a terminal the CLI offers to sign you in and resends the same report; elsewhere, run `npx viberank-cli login --token vbr_…`, then submit again
- **"Cost per token ratio is unrealistic"** — the report claims more tokens than its cost could buy at those models' prices. Regenerate with the latest `ccusage`; if it still fails with honest data from a cheap model, open an issue with the model names
- **"Invalid token"** — it may have been revoked; mint a fresh one at [viberank.app/settings/tokens](https://www.viberank.app/settings/tokens) and run `login` again

## Data validation

Submissions are validated server-side:
- **Token math** — `totalTokens >= input + output + cache_creation + cache_read`. The total may exceed the components because reasoning/thinking tokens (Gemini, Codex, Claude extended thinking) are counted in the total but not broken out by `ccusage`
- **Cost floor, per model** — each model's tokens must be covered at that model's price floor (the anti-inflation guard; cheap-cache models like DeepSeek and MiMo have a lower floor)
- No negative values; dates must be valid `YYYY-MM-DD` and not past end-of-tomorrow UTC
- Implausibly high totals are rejected; unusually high daily usage may be flagged for review

Full ruleset: [VALIDATION.md](https://github.com/sculptdotfun/viberank/blob/main/VALIDATION.md).

## About

viberank is a community leaderboard for AI coding usage — real costs and tokens measured by [ccusage](https://github.com/ryoppippi/ccusage), not self-reported numbers. See how you stack up at [viberank.app](https://www.viberank.app), or browse the per-tool boards: [Claude](https://www.viberank.app/tool/claude) · [Codex](https://www.viberank.app/tool/codex) · [Gemini](https://www.viberank.app/tool/gemini).
