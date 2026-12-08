import { type ClassValue, clsx } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatNumber(num: number): string {
  if (num >= 1e12) return `${(num / 1e12).toFixed(1)}T`;
  if (num >= 1e9) return `${(num / 1e9).toFixed(1)}B`;
  if (num >= 1e6) return `${(num / 1e6).toFixed(1)}M`;
  if (num >= 1e3) return `${(num / 1e3).toFixed(1)}K`;
  return num.toLocaleString();
}

/**
 * Compact token counts for share cards and badges: 940M, 26.1B, 1.2T.
 *
 * The profile share card had its own formatter that stopped at billions,
 * so heavy users' cards read "1167.3B tokens". Anything that prints a token
 * count into an image or badge goes through this one.
 */
export function formatTokensCompact(tokens: number): string {
  const value = Number.isFinite(tokens) && tokens > 0 ? tokens : 0;
  if (value >= 1e12) return `${(value / 1e12).toFixed(1)}T`;
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)}B`;
  if (value >= 1e6) return `${Math.round(value / 1e6)}M`;
  if (value >= 1e3) return `${Math.round(value / 1e3)}K`;
  return String(Math.round(value));
}

// Friendly display labels for ccusage tool/agent keys.
const TOOL_LABELS: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  gemini: "Gemini",
  copilot: "Copilot",
  opencode: "OpenCode",
  openclaw: "OpenClaw",
  amp: "Amp",
  droid: "Droid",
  goose: "Goose",
  qwen: "Qwen",
  kimi: "Kimi",
  hermes: "Hermes",
  pi: "pi",
  codebuff: "Codebuff",
  kilo: "Kilo",
  deepseek: "DeepSeek Harness",
  // Read by ccusage 20 but unnamed here until now, so they showed as
  // "Antigravity"-style fallbacks or "Zcode".
  antigravity: "Antigravity",
  grok: "Grok Build",
  zcode: "ZCode",
};

export function toolLabel(tool: string): string {
  return TOOL_LABELS[tool.toLowerCase()] ?? tool.charAt(0).toUpperCase() + tool.slice(1);
}

// Tools that get their own SEO landing page (/tool/<key>). One-liners are used
// in page copy + meta descriptions.
export const FEATURED_TOOLS: { key: string; blurb: string }[] = [
  { key: "claude", blurb: "Anthropic's Claude Code CLI" },
  { key: "codex", blurb: "OpenAI's Codex CLI" },
  { key: "gemini", blurb: "Google's Gemini CLI" },
  { key: "copilot", blurb: "GitHub Copilot CLI" },
  { key: "opencode", blurb: "the OpenCode agent" },
  { key: "antigravity", blurb: "Google's Antigravity coding agent" },
  { key: "hermes", blurb: "Nous Research's self-improving Hermes Agent" },
  { key: "openclaw", blurb: "the OpenClaw personal AI assistant" },
  { key: "pi", blurb: "the Pi coding agent from pi.dev" },
  { key: "kimi", blurb: "Moonshot AI's Kimi Code CLI" },
  { key: "deepseek", blurb: "DeepSeek's DeepSeek Harness agent" },
];

export function toolBlurb(tool: string): string {
  return FEATURED_TOOLS.find((t) => t.key === tool.toLowerCase())?.blurb ?? `the ${toolLabel(tool)} CLI`;
}

/** "[openclaw] anthropic/claude-sonnet-4-20250514" → "claude-sonnet-4". */
export function prettyModelName(raw: string): string {
  let m = raw.replace(/^\[[^\]]+\]\s*/, ""); // "[openclaw] x/y" → "x/y"
  m = m.split("/").pop() ?? m; // drop provider path
  m = m.replace(/-\d{8}$/, ""); // drop date suffix
  return m;
}

export function formatCurrency(num: number): string {
  return num.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

/**
 * Money with the symbol attached, and cents only where they carry meaning.
 * `formatCurrency` deliberately omits the symbol because the leaderboard
 * styles it separately; this is the plain-prose counterpart.
 */
export function formatUsd(num: number): string {
  const value = Number.isFinite(num) ? num : 0;
  const cents = Math.abs(value) < 100;
  return `$${value.toLocaleString("en-US", {
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  })}`;
}

export function formatLargeNumber(num: number): string {
  return num.toLocaleString('en-US');
}

export function formatDateRange(start: string, end: string): string {
  const startDate = new Date(start);
  const endDate = new Date(end);
  
  const options: Intl.DateTimeFormatOptions = { 
    month: 'short', 
    day: 'numeric', 
    year: 'numeric' 
  };
  
  return `${startDate.toLocaleDateString('en-US', options)} - ${endDate.toLocaleDateString('en-US', options)}`;
}

export function getGitHubAvatarUrl(username: string, size: number = 40): string {
  // Hit the avatar CDN directly — github.com/<user>.png 302s to it, which
  // costs an extra round trip per avatar.
  return `https://avatars.githubusercontent.com/${username}?s=${size}`;
}

/** Append a size param to a GitHub avatar URL so we don't download full-res images. */
export function sizedAvatarUrl(url: string, size: number): string {
  if (!/githubusercontent\.com/.test(url) || /[?&]s=/.test(url)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}s=${size}`;
}