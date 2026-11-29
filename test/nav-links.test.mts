/**
 * Every internal link in the nav and footer resolves to a page or route
 * under src/app (the "Wrapped 2026" link once pointed at a 404).
 * Run: node --import tsx test/nav-links.test.mts
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const APP = join(ROOT, "src/app");
const SOURCES = ["src/components/NavBar.tsx", "src/components/Footer.tsx"];
const ENTRY_FILES = ["page.tsx", "page.ts", "route.ts", "route.tsx"];

let passed = 0;
const check = (label: string) => { passed++; console.log(`✓ ${label}`); };

/** `href: "/x"` and `href="/x"` literals; template strings never match the quotes. */
function internalHrefs(source: string): string[] {
  const found = [...source.matchAll(/href(?::\s*|=)"(\/[^"]*)"/g)].map((m) => m[1]);
  return found.filter((href) => !href.includes("${") && !href.includes("#") && !href.includes("?"));
}

/** Directories that serve `segments`, walking through (group) folders as if absent. */
function resolveDirs(dir: string, segments: string[]): string[] {
  const groups = readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\(.+\)$/.test(e.name))
    .flatMap((e) => resolveDirs(join(dir, e.name), segments));
  if (segments.length === 0) return [dir, ...groups];
  const next = join(dir, segments[0]);
  const direct = existsSync(next) ? resolveDirs(next, segments.slice(1)) : [];
  return [...direct, ...groups];
}

function servedBy(href: string): string | null {
  const segments = href.split("/").filter(Boolean);
  for (const dir of resolveDirs(APP, segments)) {
    const entry = ENTRY_FILES.find((f) => existsSync(join(dir, f)));
    if (entry) return join(dir, entry);
  }
  return null;
}

{
  const all = SOURCES.flatMap((file) => internalHrefs(readFileSync(join(ROOT, file), "utf8")).map((href) => ({ file, href })));
  assert.ok(all.length >= 10, `found ${all.length} internal hrefs; the extraction regex has drifted`);
  check(`collected ${all.length} internal hrefs from the nav and footer`);

  const broken = all.filter(({ href }) => servedBy(href) === null);
  assert.deepEqual(broken, [], `links with no page.tsx/route.ts under src/app: ${JSON.stringify(broken)}`);
  check("every nav and footer link has a page or route");
}

{
  assert.deepEqual(internalHrefs(`href="/a" href: "/b" href={\`/c/\${x}\`} href="/d#top" href="/e?x=1" href="https://x.y"`), ["/a", "/b"]);
  check("only plain internal literals are checked");
}

console.log(`\n${passed} passed`);
