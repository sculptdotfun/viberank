"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { X, Users } from "lucide-react";

/** Visible until dismissed once per `id`, in this browser. */
function useAnnouncement(id: string): { visible: boolean; dismiss: () => void } {
  const key = `viberank-announcement-${id}`;
  // Start hidden so SSR/hydration match; reveal only for un-dismissed browsers.
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (!localStorage.getItem(key)) setVisible(true);
    } catch {
      // Storage blocked — better to stay quiet than to nag on every load.
    }
  }, [key]);

  const dismiss = () => {
    setVisible(false);
    try {
      localStorage.setItem(key, "1");
    } catch {
      // Session-only dismissal is fine.
    }
  };

  return { visible, dismiss };
}

function BannerLink({ href, className, onClick, children }: { href: string; className?: string; onClick: () => void; children: React.ReactNode }) {
  if (/^https?:\/\//.test(href)) {
    return (
      <a href={href} target="_blank" rel="noopener" onClick={onClick} className={className}>
        {children}
      </a>
    );
  }
  return (
    <Link href={href} onClick={onClick} className={className}>
      {children}
    </Link>
  );
}

/**
 * One-line launch announcement, dismissible forever per `id`. Change the id
 * for a future announcement and everyone sees it exactly once again — no
 * server state, no nagging. `variant="v2"` renders it in the v2 strip style
 * (the claim banner's), same storage key, so a dismissal holds across homes.
 */
export default function AnnouncementBanner({ id, href, children, icon, onOpen, variant = "legacy" }: {
  id: string;
  /** An http(s) URL opens in a new tab; anything else is an in-site route. */
  href: string;
  children: React.ReactNode;
  icon?: React.ReactNode;
  onOpen?: () => void;
  variant?: "legacy" | "v2";
}) {
  const { visible, dismiss } = useAnnouncement(id);
  if (!visible) return null;

  const open = () => {
    onOpen?.();
    dismiss();
  };

  if (variant === "v2") {
    return (
      <div className="vr-claim">
        <div className="vr-in">
          <span>
            <BannerLink href={href} onClick={open}>{children}</BannerLink>
          </span>
          <button type="button" className="vr-linkbtn" onClick={dismiss} aria-label="Dismiss announcement">Dismiss</button>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-surface-1 border-b border-accent/30">
      <div className="max-w-6xl mx-auto px-4 sm:px-6 py-2 flex items-center gap-3 text-sm">
        {icon ?? <Users className="w-4 h-4 text-accent flex-shrink-0" />}
        <BannerLink href={href} onClick={open} className="flex-1 min-w-0 truncate text-foreground hover:text-accent transition-colors">
          {children}
        </BannerLink>
        <button
          onClick={dismiss}
          aria-label="Dismiss announcement"
          className="text-muted hover:text-foreground transition-colors flex-shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>
    </div>
  );
}
