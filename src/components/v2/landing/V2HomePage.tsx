import { getServerDataLayer } from "@/lib/data";
import HomeClient from "@/app/HomeClient";
import { HOME_FAQS } from "@/lib/home-faqs";
import { loadBoard } from "../board/load";
import { loadMonthStrip } from "./strip";
import type { SiteFacts } from "./Hero";
import type { RecordRow } from "./Sections";

async function loadFacts(): Promise<SiteFacts | null> {
  try {
    const dataLayer = await getServerDataLayer();
    const site = await dataLayer.stats.getSiteStats();
    if (site) return { developers: site.totalUsers, tokens: site.totalTokens };
    const global = await dataLayer.stats.getGlobalStats();
    return { developers: global.totalUsers, tokens: global.totalTokens };
  } catch (err) {
    console.error("[v2] site facts failed", err);
    return null;
  }
}

const RECORDS_SHOWN = 25;
// The database cuts a request at 8s and loadBoard retries once; past this the
// home renders without the section rather than waiting on a second attempt.
const RECORDS_TIMEOUT_MS = 9_000;

async function fetchRecords(): Promise<RecordRow[] | null> {
  // The exact params /records uses, so both pages read one cached board.
  const { board, failed } = await loadBoard({ window: "all", cls: "ranked", sort: "cost", limit: 50 });
  if (failed) return null;
  return board.rows.slice(0, RECORDS_SHOWN).map(({ rank, username, cost }) => ({ rank, username, cost }));
}

// Fail-soft: a prerender that throws is cached as an error page, and the home
// is worth more than this section.
async function loadRecords(): Promise<RecordRow[] | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), RECORDS_TIMEOUT_MS);
  });
  try {
    return await Promise.race([fetchRecords(), timeout]);
  } catch (err) {
    console.error("[v2] all-time records failed", err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// The v2 landing: this week's Ranked board, first page, rendered on the
// server for SEO and a spinner-free first paint. Served at "/" when
// VIBERANK_HOME=v2 and always at /week.
export default async function V2HomePage() {
  const [{ board, failed }, facts, strip, records] = await Promise.all([
    loadBoard({ window: "week", cls: "ranked", sort: "cost", limit: 50 }),
    loadFacts(),
    loadMonthStrip(),
    loadRecords(),
  ]);

  const faqLd = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity: HOME_FAQS.map((f) => ({
      "@type": "Question",
      name: f.q,
      acceptedAnswer: { "@type": "Answer", text: f.a },
    })),
  };

  return (
    <>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqLd) }} />
      <HomeClient board={board} failed={failed} facts={facts} strip={strip} records={records} />
    </>
  );
}
