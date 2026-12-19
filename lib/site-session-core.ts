/**
 * Pure helpers for the public sign-in state shown in the site header.
 *
 * Nothing here touches the network or Next.js, so the decisions (who counts as
 * an admin, what name the account button shows, where login and logout send
 * people) are unit-tested in tests/site-session.test.mjs.
 *
 * Two kinds of signed-in people exist on gearswipe.com:
 *  - operators, proven by a Cloudflare Access token (the CF_Authorization
 *    cookie Access sets on this hostname, or the Cf-Access-Jwt-Assertion
 *    header on Access-covered paths). They see ADMIN, their name and LOG OUT.
 *  - customers, signed in through Auth.js (Google). They see their name and
 *    LOG OUT. An Auth.js session never grants admin; an allowlisted email
 *    signed in as a customer still sees ADMIN, and the dashboard itself makes
 *    them pass Cloudflare Access first.
 *
 * Every session also carries a role. "admin" needs both a verified Access
 * token and an allowlisted email; everyone else is a "customer", who can use
 * only their own account page (/account) and never /admin or /api/admin.
 */

export type SiteRole = "admin" | "customer";

export const ACCESS_COOKIE = "CF_Authorization";

/** Auth.js / NextAuth cookies cleared on logout (secure and local variants). */
export const AUTHJS_COOKIES = [
  "authjs.session-token",
  "__Secure-authjs.session-token",
  "authjs.callback-url",
  "__Secure-authjs.callback-url",
  "authjs.csrf-token",
  "__Host-authjs.csrf-token",
  "next-auth.session-token",
  "__Secure-next-auth.session-token",
] as const;

export const ADMIN_HOME = "/admin/store";
export const ACCOUNT_HOME = "/account";

/** Paths that only make sense while signed in; logout never returns to them. */
const SIGNED_IN_ONLY_PREFIXES = ["/admin", "/account", "/api", "/access-denied", "/logout", "/login"];

/** Paths a login must never bounce back to (they would loop). */
const LOGIN_LOOP_PREFIXES = ["/login", "/logout", "/api", "/cdn-cgi", "/access-denied"];

function hasPrefix(pathname: string, prefixes: readonly string[]): boolean {
  return prefixes.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * Keep a return target on this site. Anything absolute, protocol-relative,
 * backslash-tricked or unparsable falls back to `fallback`.
 */
export function safeReturnPath(value: unknown, fallback = "/"): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\")) return fallback;
  let url: URL;
  try {
    url = new URL(trimmed, "https://gearswipe.invalid");
  } catch {
    return fallback;
  }
  if (url.origin !== "https://gearswipe.invalid") return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** Where a successful login lands: the page asked for, or the default. */
export function loginReturnPath(value: unknown, fallback = "/"): string {
  const path = safeReturnPath(value, fallback);
  const pathname = path.split(/[?#]/)[0];
  return hasPrefix(pathname, LOGIN_LOOP_PREFIXES) ? fallback : path;
}

/**
 * Where logout lands: the page the person was reading, unless that page needs
 * a session (admin, account), in which case home.
 */
export function logoutReturnPath(value: unknown): string {
  const path = safeReturnPath(value, "/");
  const pathname = path.split(/[?#]/)[0];
  return hasPrefix(pathname, SIGNED_IN_ONLY_PREFIXES) ? "/" : path;
}

export function readCookie(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) {
      const value = part.slice(index + 1).trim();
      return value || null;
    }
  }
  return null;
}

export function parseAllowlist(value: unknown): Set<string> {
  return new Set(
    String(value ?? "")
      .split(",")
      .map((email) => email.trim().toLowerCase())
      .filter(Boolean),
  );
}

/** The label on the account button: the person's name, else the part of the email before @. */
export function accountLabel(name: string | null | undefined, email: string): string {
  const cleanName = typeof name === "string" ? name.trim() : "";
  if (cleanName && !cleanName.includes("@")) {
    return cleanName.length > 24 ? `${cleanName.slice(0, 23)}…` : cleanName;
  }
  const local = email.split("@")[0] || email;
  return local.length > 24 ? `${local.slice(0, 23)}…` : local;
}

export type SiteSession =
  | {
      authenticated: false;
      providers: { google: boolean; operatorSso: boolean };
    }
  | {
      authenticated: true;
      user: { name: string; email: string };
      isAdmin: boolean;
      /** "admin" only for an Access-verified allowlisted operator; everyone else is a customer. */
      role: SiteRole;
      /** "access" when a Cloudflare Access token proved the identity. */
      source: "access" | "customer";
      links: { admin: string | null; account: string; logout: string };
      providers: { google: boolean; operatorSso: boolean };
    };

export type SiteSessionInput = {
  accessEmail: string | null;
  accessName?: string | null;
  customer: { name?: string | null; email?: string | null } | null;
  adminEmails: ReadonlySet<string>;
  googleEnabled: boolean;
  operatorSsoAvailable: boolean;
  logoutReturn?: string;
};

export function buildSiteSession(input: SiteSessionInput): SiteSession {
  const providers = { google: input.googleEnabled, operatorSso: input.operatorSsoAvailable };
  const accessEmail = input.accessEmail?.trim().toLowerCase() || null;
  const customerEmail = input.customer?.email?.trim().toLowerCase() || null;
  const email = accessEmail ?? customerEmail;
  if (!email) return { authenticated: false, providers };

  const name = accessEmail ? input.accessName ?? null : input.customer?.name ?? null;
  const isAdmin = input.adminEmails.has(email);
  const role: SiteRole = accessEmail && isAdmin ? "admin" : "customer";
  const logout = `/logout?return=${encodeURIComponent(logoutReturnPath(input.logoutReturn ?? "/"))}`;

  return {
    authenticated: true,
    user: { name: accountLabel(name, email), email },
    isAdmin,
    role,
    source: accessEmail ? "access" : "customer",
    links: { admin: isAdmin ? ADMIN_HOME : null, account: ACCOUNT_HOME, logout },
    providers,
  };
}

/** Hosts where Cloudflare Access sits in front of /admin. workers.dev never has it. */
export function operatorSsoAvailableOn(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "gearswipe.com" || host === "www.gearswipe.com";
}

/** Set-Cookie values that expire every sign-in cookie this site can see. */
export function clearSessionCookies(secure: boolean, cookieHeader?: string | null): string[] {
  // Auth.js splits a large session into "<name>.0", "<name>.1", ... cookies.
  // Expire every chunk the browser sent, plus the first few in case none came.
  const sessionNames = AUTHJS_COOKIES.filter((name) => name.endsWith("session-token"));
  const chunks = new Set<string>();
  for (const name of sessionNames) {
    for (let i = 0; i < 4; i += 1) chunks.add(`${name}.${i}`);
  }
  for (const part of (cookieHeader ?? "").split(";")) {
    const name = part.split("=")[0]?.trim();
    if (name && sessionNames.some((base) => name.startsWith(`${base}.`))) chunks.add(name);
  }
  const names = [ACCESS_COOKIE, ...AUTHJS_COOKIES, ...chunks];
  return names.map((name) => {
    const needsSecure = secure || name.startsWith("__Secure-") || name.startsWith("__Host-");
    return `${name}=; Path=/; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${needsSecure ? "; Secure" : ""}`;
  });
}

/**
 * The final hop of a logout. On hosts Cloudflare Access protects, go through
 * Access's own logout so the operator's Access session ends everywhere (not
 * just this cookie), with returnTo bringing them back to `returnPath` here.
 * Access accepts returnTo for application domains in the same account, which
 * gearswipe.com is. Elsewhere (workers.dev previews) go straight back.
 */
export function logoutRedirectUrl(origin: string, hostname: string, returnPath: unknown): string {
  const destination = new URL(logoutReturnPath(returnPath), origin).toString();
  if (!operatorSsoAvailableOn(hostname)) return destination;
  return `${new URL("/cdn-cgi/access/logout", origin).toString()}?returnTo=${encodeURIComponent(destination)}`;
}
