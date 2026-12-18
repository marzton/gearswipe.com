"use client";

import Link from "next/link";
import { signIn } from "next-auth/react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SiteSession } from "@/lib/site-session-core";
import { ADMIN_HOME, loginReturnPath } from "@/lib/site-session-core";

const mono = "font-[family-name:var(--font-plex-mono)]";

/**
 * The LOG IN style from goldshore.ai's header (small uppercase mono label,
 * thin copper border, tinted on hover), in GearSwipe's ink and orange.
 * Every account button in the header uses it so the row reads as one set.
 */
export const accountButtonClass =
  `${mono} inline-flex min-h-[40px] items-center justify-center whitespace-nowrap rounded-[2px] border border-[rgba(255,90,31,0.45)] px-[0.8rem] py-[0.6rem] text-xs font-semibold uppercase leading-none tracking-[0.09em] text-[#111111] transition hover:bg-[rgba(255,90,31,0.08)] hover:text-gs-accent-text`;

const SSO_WINDOW_NAME = "gearswipe-sso";
const SSO_MESSAGE = "gearswipe:sso";

function currentPath(): string {
  if (typeof window === "undefined") return "/";
  return `${window.location.pathname}${window.location.search}`;
}

/**
 * Opens Cloudflare Access sign-in in a small pop-up window. Access's own page
 * can't be framed, so a pop-up is the closest thing to an in-page modal. The
 * pop-up lands on /admin/sso-complete, which tells this window it worked and
 * closes itself; this window then goes to the admin dashboard. If the browser
 * blocks pop-ups, the same flow runs in this tab instead.
 */
export function openOperatorSignIn(next: string = ADMIN_HOME): void {
  const target = `/admin/sso-complete?return=${encodeURIComponent(next)}`;
  const width = 520;
  const height = 700;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
  const popup = window.open(
    target,
    SSO_WINDOW_NAME,
    `popup=yes,width=${width},height=${height},left=${left},top=${top}`,
  );
  if (!popup) {
    window.location.assign(target);
    return;
  }
  popup.focus();

  const onMessage = (event: MessageEvent) => {
    if (event.origin !== window.location.origin) return;
    const data = event.data as { type?: string; ok?: boolean; next?: string } | null;
    if (!data || data.type !== SSO_MESSAGE) return;
    window.removeEventListener("message", onMessage);
    window.clearInterval(watcher);
    try {
      popup.close();
    } catch {
      // Already closed.
    }
    if (data.ok) {
      window.location.assign(loginReturnPath(data.next, ADMIN_HOME));
    } else {
      window.location.assign("/access-denied");
    }
  };
  window.addEventListener("message", onMessage);

  // If the person closes the pop-up themselves, stop listening.
  const watcher = window.setInterval(() => {
    if (popup.closed) {
      window.clearInterval(watcher);
      window.removeEventListener("message", onMessage);
    }
  }, 750);
}

type LoginPanelProps = {
  session: Extract<SiteSession, { authenticated: false }> | null;
  returnTo: string;
  onClose?: () => void;
};

/** The choices inside the LOG IN pop-up, also used on the /login page. */
export function LoginPanel({ session, returnTo, onClose }: LoginPanelProps) {
  const google = session?.providers.google ?? false;
  const operatorSso = session?.providers.operatorSso ?? false;
  const primary = `${mono} flex min-h-[48px] w-full items-center justify-center border border-[#111111] bg-[#111111] px-4 py-3 text-xs font-semibold uppercase tracking-[0.08em] text-[#F2F0EA] transition hover:border-[#FF5A1F] hover:bg-[#FF5A1F] hover:text-[#111111] disabled:cursor-not-allowed disabled:opacity-50`;
  const secondary = `${mono} flex min-h-[48px] w-full items-center justify-center border border-[rgba(255,90,31,0.45)] px-4 py-3 text-xs font-semibold uppercase tracking-[0.08em] text-[#111111] transition hover:bg-[rgba(255,90,31,0.08)] hover:text-gs-accent-text`;

  return (
    <div>
      <p className={`${mono} text-xs uppercase tracking-[0.12em] text-gs-accent-text`}>Your account</p>
      <h2 className="mt-2 font-[family-name:var(--font-oswald)] text-2xl font-bold uppercase leading-tight">
        Log in to GearSwipe
      </h2>
      <p className="mt-3 text-sm leading-6 text-[rgba(17,17,17,0.72)]">
        Customers sign in with Google to see their account. Operators sign in through
        Gold Shore&apos;s Google Workspace to reach the admin dashboard.
      </p>

      <div className="mt-6 grid gap-3">
        <button
          type="button"
          className={primary}
          disabled={!google}
          onClick={() => {
            void signIn("google", { redirectTo: loginReturnPath(returnTo, "/") });
          }}
        >
          Continue with Google
        </button>
        {!google ? (
          <p className="text-xs text-[rgba(17,17,17,0.6)]">Customer sign-in isn&apos;t switched on yet.</p>
        ) : null}

        {operatorSso ? (
          <button
            type="button"
            className={secondary}
            onClick={() => {
              onClose?.();
              openOperatorSignIn(ADMIN_HOME);
            }}
          >
            Operator sign-in (Google Workspace SSO)
          </button>
        ) : (
          <a className={secondary} href={`https://gearswipe.com${ADMIN_HOME}`}>
            Operator sign-in on gearswipe.com
          </a>
        )}
      </div>
    </div>
  );
}

type AccountControlsProps = {
  /** "row" for the desktop header, "stack" for the mobile menu. */
  layout?: "row" | "stack";
  onNavigate?: () => void;
};

/**
 * Header buttons that follow the sign-in state:
 *  - signed out: LOG IN, which opens the sign-in pop-up
 *  - signed in: the person's name (their account) and LOG OUT
 *  - admins also get ADMIN
 */
export function AccountControls({ layout = "row", onNavigate }: AccountControlsProps) {
  const [session, setSession] = useState<SiteSession | null>(null);
  const [returnTo, setReturnTo] = useState("/");
  const dialogRef = useRef<HTMLDialogElement>(null);

  const openLogin = useCallback(() => {
    onNavigate?.();
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, [onNavigate]);

  useEffect(() => {
    const path = currentPath();
    setReturnTo(path);
    let cancelled = false;
    fetch(`/api/session?return=${encodeURIComponent(path)}`, {
      credentials: "same-origin",
      cache: "no-store",
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: SiteSession | null) => {
        if (cancelled) return;
        setSession(body ?? { authenticated: false, providers: { google: false, operatorSso: false } });
      })
      .catch(() => {
        if (!cancelled) setSession({ authenticated: false, providers: { google: false, operatorSso: false } });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const wrapper = layout === "row" ? "flex items-center gap-2" : "flex flex-col items-start gap-3";
  const logoutHref = `/logout?return=${encodeURIComponent(returnTo)}`;

  if (!session) {
    // Hold the space so the header doesn't jump when the state arrives.
    return <span className={`${wrapper} min-h-[40px] min-w-[64px]`} aria-hidden="true" />;
  }

  return (
    <div className={wrapper}>
      {session.authenticated ? (
        <>
          {session.isAdmin ? (
            session.source === "access" ? (
              <Link href={ADMIN_HOME} className={accountButtonClass} onClick={onNavigate}>
                Admin
              </Link>
            ) : (
              <button
                type="button"
                className={accountButtonClass}
                onClick={() => {
                  onNavigate?.();
                  openOperatorSignIn(ADMIN_HOME);
                }}
              >
                Admin
              </button>
            )
          ) : null}
          <Link
            href={session.links.account}
            className={accountButtonClass}
            title={`Signed in as ${session.user.email}`}
            onClick={onNavigate}
          >
            {session.user.name}
          </Link>
          <a href={logoutHref} className={accountButtonClass}>
            Log out
          </a>
        </>
      ) : layout === "row" ? (
        <button type="button" className={accountButtonClass} onClick={openLogin} aria-haspopup="dialog">
          Log in
        </button>
      ) : (
        // The mobile menu closes on tap, which would take a pop-up with it, so
        // here LOG IN goes to the same choices on the /login page.
        <Link
          href={`/login?return=${encodeURIComponent(returnTo)}`}
          className={accountButtonClass}
          onClick={onNavigate}
        >
          Log in
        </Link>
      )}

      {!session.authenticated && layout === "row" ? (
        <dialog
          ref={dialogRef}
          aria-label="Log in to GearSwipe"
          className="w-[min(30rem,calc(100%-2rem))] border border-[rgba(255,90,31,0.45)] bg-[#F2F0EA] p-8 text-[#111111] backdrop:bg-[rgba(17,17,17,0.6)] backdrop:backdrop-blur-sm"
          onClick={(event) => {
            if (event.target === dialogRef.current) dialogRef.current?.close();
          }}
        >
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            className={`${mono} absolute right-4 top-4 text-xs uppercase tracking-[0.1em] text-[rgba(17,17,17,0.6)] hover:text-gs-accent-text`}
          >
            Close
          </button>
          <LoginPanel session={session} returnTo={returnTo} onClose={() => dialogRef.current?.close()} />
        </dialog>
      ) : null}
    </div>
  );
}
