"use client";

// Gets a visitor from /wrapped/2026 to their own Wrapped: straight there when
// we know who they are and they have 2026 usage, otherwise a handle lookup.
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { signIn, useSession } from "next-auth/react";
import { HANDLE, useMe } from "@/components/v2/useMe";
import { wrappedPath } from "@/components/v2/share/format";

type Check = "found" | "missing" | "error";
type Lookup = { handle: string; status: Check | "checking" };

const PRIMARY = "inline-flex items-center h-9 px-3.5 rounded-md bg-btn text-btn-ink text-[13px] font-medium hover:opacity-90 disabled:opacity-40";
const SECONDARY = "inline-flex items-center h-9 px-3.5 rounded-md border border-line-2 text-[13px] font-medium text-ink hover:bg-raised";

/** 200 is a Wrapped, 404 is no 2026 usage; null when the request was aborted. */
async function checkWrapped(handle: string, signal: AbortSignal): Promise<Check | null> {
  try {
    const res = await fetch(`/api/v2/wrapped/${encodeURIComponent(handle)}/2026`, { signal });
    if (res.ok) return "found";
    return res.status === 404 ? "missing" : "error";
  } catch {
    return signal.aborted ? null : "error";
  }
}

function normalizeHandle(raw: string): string | null {
  const handle = raw.trim().replace(/^@/, "");
  return HANDLE.test(handle) ? handle : null;
}

/** The known visitor's Wrapped: replaces this page with it when it exists. */
function useOwnWrapped(me: string | null): Lookup | null {
  const router = useRouter();
  const [own, setOwn] = useState<Lookup | null>(null);

  useEffect(() => {
    if (!me) return setOwn(null);
    const ctrl = new AbortController();
    setOwn({ handle: me, status: "checking" });
    checkWrapped(me, ctrl.signal).then((status) => {
      if (status === null) return;
      setOwn({ handle: me, status });
      if (status === "found") router.replace(wrappedPath(me));
    });
    return () => ctrl.abort();
  }, [me, router]);

  return own;
}

/** A typed-in handle; only the latest submit can navigate or set the message. */
function useHandleLookup(): { lookup: Lookup | null; invalid: boolean; find: (raw: string) => void } {
  const router = useRouter();
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [invalid, setInvalid] = useState(false);
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => () => inFlight.current?.abort(), []);

  const find = (raw: string) => {
    const handle = normalizeHandle(raw);
    setInvalid(handle === null);
    inFlight.current?.abort();
    if (!handle) return setLookup(null);
    const ctrl = new AbortController();
    inFlight.current = ctrl;
    setLookup({ handle, status: "checking" });
    checkWrapped(handle, ctrl.signal).then((status) => {
      if (status === null) return;
      setLookup({ handle, status });
      if (status === "found") router.push(wrappedPath(handle));
    });
  };

  return { lookup, invalid, find };
}

function Message({ lookup }: { lookup: Lookup }) {
  const { handle, status } = lookup;
  if (status === "checking") return <>Looking for @{handle}&apos;s Wrapped…</>;
  if (status === "found") return <>Opening @{handle}&apos;s Wrapped…</>;
  if (status === "missing") {
    return (
      <>
        No 2026 usage for @{handle} yet.{" "}
        <Link href="/start" className="vr-ul text-ink-2">Get on the board</Link>
      </>
    );
  }
  return (
    <>
      Couldn&apos;t check @{handle} just now.{" "}
      <Link href={wrappedPath(handle)} className="vr-ul text-ink-2">Try @{handle}&apos;s Wrapped</Link>
    </>
  );
}

function LookupForm({ onFind, busy }: { onFind: (raw: string) => void; busy: boolean }) {
  const id = useId();
  const [value, setValue] = useState("");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    onFind(value);
  };
  return (
    <form onSubmit={submit} className="max-w-md">
      <label htmlFor={id} className="block font-mono text-xs text-ink-3 mb-2">GitHub handle</label>
      <div className="flex gap-2">
        <div className="flex flex-1 min-w-0 items-center gap-1 border border-line-2 rounded-[10px] bg-bg px-3 h-11 focus-within:border-ink-3">
          <span className="font-mono text-[15px] text-ink-3" aria-hidden>@</span>
          <input
            id={id}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="github-handle"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            className="flex-1 min-w-0 bg-transparent outline-none font-mono text-[15px] text-ink placeholder:text-ink-3"
          />
        </div>
        <button type="submit" disabled={busy} className={`${PRIMARY} h-11`}>
          See Wrapped
        </button>
      </div>
    </form>
  );
}

export default function WrappedFinder() {
  const { me } = useMe();
  const { status: session } = useSession();
  const own = useOwnWrapped(me);
  const { lookup, invalid, find } = useHandleLookup();
  // The latest thing the visitor did wins the message line.
  const shown = lookup ?? own;
  const redirecting = shown?.status === "found";

  return (
    <div className="flex flex-col gap-6">
      <p aria-live="polite" className="font-mono text-[13px] text-ink-2 m-0 min-h-[20px]">
        {invalid ? "That isn't a GitHub handle." : shown && <Message lookup={shown} />}
      </p>
      {!redirecting && <LookupForm onFind={find} busy={lookup?.status === "checking"} />}
      {!redirecting && session === "unauthenticated" && (
        <div>
          <button type="button" className={SECONDARY} onClick={() => signIn("github", { callbackUrl: "/wrapped/2026" })}>
            Sign in with GitHub
          </button>
        </div>
      )}
    </div>
  );
}
