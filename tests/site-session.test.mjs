import assert from "node:assert/strict";
import test from "node:test";
import {
  accountLabel,
  buildSiteSession,
  clearSessionCookies,
  loginReturnPath,
  logoutRedirectUrl,
  logoutReturnPath,
  operatorSsoAvailableOn,
  parseAllowlist,
  readCookie,
  safeReturnPath,
} from "../lib/site-session-core.ts";

const admins = parseAllowlist("Owner@GoldShore.ai, ops@gearswipe.com");
const base = { adminEmails: admins, googleEnabled: true, operatorSsoAvailable: true };

test("signed-out visitors get LOG IN choices only", () => {
  const session = buildSiteSession({ ...base, accessEmail: null, customer: null });
  assert.deepEqual(session, { authenticated: false, providers: { google: true, operatorSso: true } });
});

test("an Access-verified admin gets ADMIN, their name and LOG OUT", () => {
  const session = buildSiteSession({ ...base, accessEmail: "owner@goldshore.ai", customer: null, logoutReturn: "/shop" });
  assert.equal(session.authenticated, true);
  assert.equal(session.isAdmin, true);
  assert.equal(session.source, "access");
  assert.equal(session.user.name, "owner");
  assert.equal(session.links.admin, "/admin/store");
  assert.equal(session.links.account, "/account");
  assert.equal(session.links.logout, "/logout?return=%2Fshop");
});

test("a customer gets their name and LOG OUT, never ADMIN", () => {
  const session = buildSiteSession({
    ...base,
    accessEmail: null,
    customer: { name: "Dana Rivera", email: "dana@example.com" },
  });
  assert.equal(session.authenticated, true);
  assert.equal(session.isAdmin, false);
  assert.equal(session.links.admin, null);
  assert.equal(session.user.name, "Dana Rivera");
  assert.equal(session.source, "customer");
});

test("an allowlisted email signed in as a customer sees ADMIN but is not Access-proven", () => {
  const session = buildSiteSession({ ...base, accessEmail: null, customer: { email: "OPS@gearswipe.com" } });
  assert.equal(session.isAdmin, true);
  assert.equal(session.source, "customer");
});

test("an Access identity outside the allowlist is a signed-in non-admin", () => {
  const session = buildSiteSession({ ...base, accessEmail: "someone@goldshore.org", customer: null });
  assert.equal(session.authenticated, true);
  assert.equal(session.isAdmin, false);
});

test("return paths stay on this site", () => {
  assert.equal(safeReturnPath("/shop?x=1#y"), "/shop?x=1#y");
  for (const bad of ["https://evil.example/", "//evil.example", "/\\evil.example", "javascript:alert(1)", "", null, 42]) {
    assert.equal(safeReturnPath(bad), "/", String(bad));
  }
});

test("login never loops back to login, logout or the API", () => {
  assert.equal(loginReturnPath("/compare"), "/compare");
  assert.equal(loginReturnPath("/login?return=/x"), "/");
  assert.equal(loginReturnPath("/logout"), "/");
  assert.equal(loginReturnPath("/api/session", "/admin/store"), "/admin/store");
});

test("logout returns to the page, or home when that page needs a session", () => {
  assert.equal(logoutReturnPath("/shop/car-stereos"), "/shop/car-stereos");
  assert.equal(logoutReturnPath("/admin/store"), "/");
  assert.equal(logoutReturnPath("/account"), "/");
  assert.equal(logoutReturnPath("/administrator-tips"), "/administrator-tips");
  assert.equal(logoutReturnPath("https://evil.example"), "/");
});

test("account label prefers a name and trims long ones", () => {
  assert.equal(accountLabel(null, "marstonr6@gmail.com"), "marstonr6");
  assert.equal(accountLabel("  Rob  ", "x@y.z"), "Rob");
  assert.equal(accountLabel("x@y.z", "x@y.z"), "x");
  assert.equal(accountLabel("A".repeat(40), "x@y.z").length, 24);
});

test("cookies are read by exact name", () => {
  assert.equal(readCookie("a=1; CF_Authorization=tok; b=2", "CF_Authorization"), "tok");
  assert.equal(readCookie("XCF_Authorization=no", "CF_Authorization"), null);
  assert.equal(readCookie(null, "CF_Authorization"), null);
});

test("operator sign-in is offered only where Cloudflare Access guards /admin", () => {
  assert.equal(operatorSsoAvailableOn("gearswipe.com"), true);
  assert.equal(operatorSsoAvailableOn("WWW.gearswipe.com"), true);
  assert.equal(operatorSsoAvailableOn("gearswipe-preview.goldshore.workers.dev"), false);
});

test("logout expires the Access cookie and every Auth.js cookie", () => {
  const cookies = clearSessionCookies(true);
  assert.ok(cookies.some((c) => c.startsWith("CF_Authorization=;")));
  assert.ok(cookies.some((c) => c.startsWith("__Secure-authjs.session-token=;")));
  assert.ok(cookies.every((c) => c.includes("Max-Age=0") && c.includes("Path=/")));
  assert.ok(clearSessionCookies(false).filter((c) => c.startsWith("__")).every((c) => c.includes("Secure")));
});

test("logout ends the Access session on gearswipe.com and returns to the page", () => {
  assert.equal(
    logoutRedirectUrl("https://gearswipe.com", "gearswipe.com", "/shop"),
    "https://gearswipe.com/cdn-cgi/access/logout?returnTo=https%3A%2F%2Fgearswipe.com%2Fshop",
  );
  assert.equal(
    logoutRedirectUrl("https://gearswipe.com", "gearswipe.com", "/admin/store"),
    "https://gearswipe.com/cdn-cgi/access/logout?returnTo=https%3A%2F%2Fgearswipe.com%2F",
  );
  assert.equal(
    logoutRedirectUrl("https://gearswipe-preview.goldshore.workers.dev", "gearswipe-preview.goldshore.workers.dev", "/compare"),
    "https://gearswipe-preview.goldshore.workers.dev/compare",
  );
});

test("logout also expires chunked Auth.js session cookies", () => {
  const cookies = clearSessionCookies(true, "__Secure-authjs.session-token.6=x; other=1");
  assert.ok(cookies.some((c) => c.startsWith("__Secure-authjs.session-token.0=;")));
  assert.ok(cookies.some((c) => c.startsWith("__Secure-authjs.session-token.6=;")));
  assert.ok(!cookies.some((c) => c.startsWith("other=")));
});
