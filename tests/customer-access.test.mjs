import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import test from "node:test";
import { authorizeOperator } from "../lib/operator-auth.ts";
import { buildSiteSession, parseAllowlist } from "../lib/site-session-core.ts";

/**
 * The customer level of access on gearswipe.com.
 *
 * Customers sign in with Google (Auth.js) and get their own /account page only. Every /admin page and /api/admin
 * route needs a verified Cloudflare Access operator, so a customer session is refused there, even when the customer's
 * email is on the operator allowlist.
 */

const root = new URL("..", import.meta.url).pathname;
const operator = "owner@goldshore.ai";
process.env.GEARSWIPE_ADMIN_EMAILS = operator;

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

test("a Google sign-in is a customer, never an admin", () => {
  const admins = parseAllowlist(operator);
  const base = { adminEmails: admins, googleEnabled: true, operatorSsoAvailable: true };

  const customer = buildSiteSession({ ...base, accessEmail: null, customer: { name: "Pat", email: "pat@example.com" } });
  assert.equal(customer.role, "customer");
  assert.equal(customer.isAdmin, false);
  assert.equal(customer.links.admin, null);
  assert.equal(customer.links.account, "/account");

  // The operator's own email, signed in through Google rather than Access, is still a customer session.
  const operatorAsCustomer = buildSiteSession({ ...base, accessEmail: null, customer: { email: operator } });
  assert.equal(operatorAsCustomer.role, "customer");

  const accessOperator = buildSiteSession({ ...base, accessEmail: operator, customer: null });
  assert.equal(accessOperator.role, "admin");

  // An Access-verified person who is not on the allowlist is not an admin either.
  const accessStranger = buildSiteSession({ ...base, accessEmail: "someone@example.com", customer: null });
  assert.equal(accessStranger.role, "customer");
  assert.equal(accessStranger.isAdmin, false);
});

test("a customer session is refused by the operator check in production", async () => {
  for (const session of [
    { user: { email: "pat@example.com", role: "customer" } },
    { user: { email: operator, role: "customer" } },
    // Even a session that claims admin cannot stand in for Cloudflare Access in production.
    { user: { email: operator, role: "admin" } },
  ]) {
    const result = await authorizeOperator({ headers: new Headers(), session, environment: "production" });
    assert.equal(result.authorized, false, JSON.stringify(session));
  }
});

test("a customer session is refused by the development fallback too", async () => {
  const previous = process.env.GEARSWIPE_ENABLE_NEXTAUTH_OPERATOR_FALLBACK;
  process.env.GEARSWIPE_ENABLE_NEXTAUTH_OPERATOR_FALLBACK = "true";
  try {
    const result = await authorizeOperator({
      headers: new Headers(), session: { user: { email: operator, role: "customer" } }, environment: "development",
    });
    assert.equal(result.authorized, false);
    assert.equal(result.status, 403);
  } finally {
    if (previous === undefined) delete process.env.GEARSWIPE_ENABLE_NEXTAUTH_OPERATOR_FALLBACK;
    else process.env.GEARSWIPE_ENABLE_NEXTAUTH_OPERATOR_FALLBACK = previous;
  }
});

test("every /api/admin handler runs the operator check", () => {
  const routes = walk(join(root, "app/api/admin")).filter((path) => path.endsWith("route.ts"));
  assert.ok(routes.length > 10, "expected the admin API routes");
  for (const path of routes) {
    const source = readFileSync(path, "utf8");
    const handlers = [...source.matchAll(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]);
    assert.ok(handlers.length > 0, `${relative(root, path)} exports no handler`);
    const checks = (source.match(/await authorizeOperator\(/g) ?? []).length;
    assert.ok(checks >= handlers.length, `${relative(root, path)}: ${handlers.length} handlers, ${checks} operator checks`);
  }
});

test("every /admin page sits behind the operator layout and the proxy", () => {
  const layout = readFileSync(join(root, "app/admin/layout.tsx"), "utf8");
  assert.match(layout, /await requireAdminAuth\(\)/);
  // No nested layout under /admin may replace the root admin layout's check with a weaker one.
  for (const path of walk(join(root, "app/admin")).filter((p) => p.endsWith("layout.tsx") && p !== join(root, "app/admin/layout.tsx"))) {
    assert.match(readFileSync(path, "utf8"), /requireAdminAuth|authorizeOperator/, relative(root, path));
  }
  const proxy = readFileSync(join(root, "proxy.ts"), "utf8");
  assert.match(proxy, /"\/admin\/:path\*"/);
  assert.match(proxy, /"\/api\/admin\/:path\*"/);
});

test("the admin helper never falls back to a customer sign-in", () => {
  const source = readFileSync(join(root, "lib/admin-auth.ts"), "utf8");
  assert.doesNotMatch(source, /from "@\/auth"/);
  assert.match(source, /authorizeOperator\(\)/);
});

test("the content revalidation webhook needs a signature once a secret is set", () => {
  const source = readFileSync(join(root, "app/api/revalidate/route.ts"), "utf8");
  assert.match(source, /if \(secret && !signature\)/);
});
