// Wrapped 2026 landing. The nav, footer and home tile link here; the finder
// sends visitors on to their own /wrapped/2026/{user}. Static on purpose: who
// is looking is worked out in the browser, so this page never fails to render.
import type { Metadata } from "next";
import NavBar from "@/components/NavBar";
import Footer from "@/components/Footer";
import TrackView from "@/components/v2/TrackView";
import WrappedFinder from "@/components/v2/share/WrappedFinder";
import { SITE } from "@/components/v2/share/format";

const YEAR = 2026;
const TITLE = `Wrapped ${YEAR} · viberank`;
const DESCRIPTION = `Your ${YEAR} in AI coding on one page: active days, tokens, API-equivalent spend, streaks, models and tools.`;

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  alternates: { canonical: `${SITE}/wrapped/${YEAR}` },
  openGraph: { title: TITLE, description: DESCRIPTION, url: `${SITE}/wrapped/${YEAR}`, siteName: "Viberank", type: "website" },
};

export default function Wrapped2026Landing() {
  return (
    <div className="min-h-screen bg-bg">
      <NavBar />
      <TrackView event="wrapped_landing_view" props={{ year: YEAR }} />
      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-14 sm:py-20">
        <h1 className="text-[44px] sm:text-[72px] font-medium leading-[0.98] tracking-[-0.05em] text-ink mb-6">Wrapped {YEAR}</h1>
        <p className="text-ink-2 text-[15px] max-w-xl mb-10">
          Your year in AI coding on one page. It shows the year so far and keeps filling in as you submit, until the year
          ends.
        </p>
        <div className="border-t border-line pt-8">
          <WrappedFinder />
        </div>
      </main>
      <Footer />
    </div>
  );
}
