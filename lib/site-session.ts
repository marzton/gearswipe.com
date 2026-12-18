import { verifyCFAccessIdentity } from "./cf-access-auth.ts";
import { getOperatorAllowlist } from "./operator-auth.ts";
import {
  ACCESS_COOKIE,
  buildSiteSession,
  operatorSsoAvailableOn,
  readCookie,
  type SiteSession,
} from "./site-session-core.ts";

type CustomerSession = { user?: { name?: string | null; email?: string | null } | null } | null;

export type SiteSessionOptions = {
  headers: Headers;
  hostname: string;
  logoutReturn?: string;
  /** Injected in tests; defaults to Cloudflare Access verification. */
  verifyAccess?: typeof verifyCFAccessIdentity;
  /** Injected in tests; defaults to the Auth.js session. */
  loadCustomer?: () => Promise<CustomerSession>;
  googleEnabled?: boolean;
};

/**
 * Who is signed in on this request, for the header and the account page.
 *
 * The Access token comes from the Cf-Access-Jwt-Assertion header on paths
 * Access covers, or from the CF_Authorization cookie Access set on this
 * hostname when the person signed in to /admin. Either way it is verified
 * against the team's signing keys and this app's audience; an unverified
 * cookie or header never counts.
 */
export async function getSiteSession(options: SiteSessionOptions): Promise<SiteSession> {
  const token =
    options.headers.get("cf-access-jwt-assertion") ??
    readCookie(options.headers.get("cookie"), ACCESS_COOKIE);

  let accessEmail: string | null = null;
  if (token) {
    const verified = await (options.verifyAccess ?? verifyCFAccessIdentity)(
      new Headers({ "cf-access-jwt-assertion": token }),
    );
    if (verified.valid) accessEmail = verified.email;
  }

  let customer: CustomerSession = null;
  let googleEnabled = options.googleEnabled ?? false;
  if (!accessEmail) {
    try {
      if (options.loadCustomer) {
        customer = await options.loadCustomer();
      } else {
        const authModule = await import("../auth.ts");
        googleEnabled = options.googleEnabled ?? authModule.isGoogleAuthConfigured;
        customer = await authModule.auth();
      }
    } catch (error) {
      console.error("Customer session lookup failed:", error);
      customer = null;
    }
  } else if (options.googleEnabled === undefined) {
    try {
      googleEnabled = (await import("../auth.ts")).isGoogleAuthConfigured;
    } catch {
      googleEnabled = false;
    }
  }

  return buildSiteSession({
    accessEmail,
    customer: customer?.user ?? null,
    adminEmails: getOperatorAllowlist(),
    googleEnabled,
    operatorSsoAvailable: operatorSsoAvailableOn(options.hostname),
    logoutReturn: options.logoutReturn,
  });
}
