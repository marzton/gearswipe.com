"use client";

import { useEffect } from "react";

/**
 * Runs inside the sign-in pop-up once Cloudflare Access has let the operator
 * through. It tells the page that opened the pop-up, then closes. Opened as a
 * full page instead (pop-ups blocked), it just moves on to the dashboard.
 */
export function SsoComplete({ next }: { next: string }) {
  useEffect(() => {
    const opener = window.opener as Window | null;
    if (opener && !opener.closed) {
      try {
        opener.postMessage({ type: "gearswipe:sso", ok: true, next }, window.location.origin);
        window.close();
        return;
      } catch {
        // Fall through to a normal redirect.
      }
    }
    window.location.replace(next);
  }, [next]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#F2F0EA] p-8 text-[#111111]">
      <p className="font-[family-name:var(--font-plex-mono)] text-[11px] uppercase tracking-[0.1em]">
        Signed in. Opening the admin dashboard…
      </p>
    </main>
  );
}
