import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import test from "node:test";

const pagePath = new URL("../app/carpe-diem/page.tsx", import.meta.url);
const capturePath = new URL("../components/carpe-diem-capture.tsx", import.meta.url);
const subscribeRoutePath = new URL("../app/api/subscribe/route.ts", import.meta.url);
const imagePath = new URL("../public/carpe-diem.jpg", import.meta.url);

test("Carpe Diem page presents the demand test without a purchase flow", async () => {
  const page = await readFile(pagePath, "utf8");

  await access(imagePath);
  assert.match(page, /Carpe/);
  assert.match(page, /Diem/);
  assert.match(page, /split two-tone leopard cardigan/i);
  assert.match(page, /Declare Interest/);
  assert.match(page, /Build Her Gift List/);
  assert.match(page, /No payment\. No obligation\./);
  assert.match(page, /quality survives the swipe/i);
  assert.match(page, /\/carpe-diem\.jpg/);
  assert.doesNotMatch(page, /checkout|add to cart/i);
});

test("Carpe Diem forms reuse the subscribe endpoint with tagged sources", async () => {
  const capture = await readFile(capturePath, "utf8");

  assert.match(capture, /fetch\("\/api\/subscribe"/);
  assert.match(capture, /carpe-diem-interest/);
  assert.match(capture, /carpe-diem-concierge/);
  assert.match(capture, /name="email"/);
  assert.match(capture, /name="size"/);
  assert.match(capture, /name="name"/);
  assert.match(capture, /name="recipient"/);
  assert.match(capture, /name="budgetRange"/);
  assert.match(capture, /utm_source/);
  assert.match(capture, /utm_medium/);
  assert.match(capture, /utm_campaign/);
  assert.match(capture, /TurnstileField action="subscribe"/);
});

test("subscribe route only forwards allowlisted Carpe Diem sources", async () => {
  const route = await readFile(subscribeRoutePath, "utf8");

  assert.match(route, /"gearswipe-subscribe"/);
  assert.match(route, /"carpe-diem-interest"/);
  assert.match(route, /"carpe-diem-concierge"/);
  assert.match(route, /SUBSCRIBE_SOURCES\.has\(source\)/);
  assert.match(route, /metadata/);
});
