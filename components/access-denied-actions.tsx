"use client";

import { useEffect, useState } from "react";
import { openOperatorSignIn } from "./account-controls";
import { ADMIN_HOME } from "../lib/site-session-core";

type Mode = "sign-in" | "elsewhere" | "denied";

export function AccessDeniedActions({ mode }: { mode: Mode }) {
  const [inPopup, setInPopup] = useState(false);

  useEffect(() => {
    const opener = window.opener as Window | null;
    if (window.name === "gearswipe-sso" && opener && !opener.closed) {
      setInPopup(true);
      // Tell the page that opened the pop-up that sign-in didn't get through.
      try {
        opener.postMessage({ type: "gearswipe:sso", ok: false }, window.location.origin);
      } catch {
        // Opener on another origin or gone; nothing to tell.
      }
    }
  }, []);

  if (inPopup) {
    return (
      <button type="button" className="gs-button gs-button-primary" onClick={() => window.close()}>
        Close this window
      </button>
    );
  }

  return (
    <div className="flex flex-wrap gap-3">
      {mode === "sign-in" ? (
        <button type="button" className="gs-button gs-button-primary" onClick={() => openOperatorSignIn(ADMIN_HOME)}>
          Sign in as an operator
        </button>
      ) : null}
      {mode === "elsewhere" ? (
        <a className="gs-button gs-button-primary" href={`https://gearswipe.com${ADMIN_HOME}`}>
          Open admin on gearswipe.com
        </a>
      ) : null}
      {mode === "denied" ? (
        <a className="gs-button gs-button-primary" href="/logout?return=%2F">
          Log out and use another account
        </a>
      ) : null}
      <a className="gs-button" href="/">Return to GearSwipe</a>
    </div>
  );
}
