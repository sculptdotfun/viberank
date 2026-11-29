"use client";

import type { ReactNode } from "react";
import { TAKO_URL } from "@/lib/sponsor";
import { takoClicked } from "@/lib/analytics";

/** An outbound Tako link that records which placement earned the click, for server components such as the footer. */
export default function TakoLink({ placement, children, className }: { placement: string; children: ReactNode; className?: string }) {
  return (
    <a href={TAKO_URL} target="_blank" rel="noopener noreferrer" className={className} onClick={() => takoClicked(placement)}>
      {children}
    </a>
  );
}
