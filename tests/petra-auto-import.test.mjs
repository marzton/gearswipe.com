import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { parsePetraFeed } from "../lib/inventory/petra.ts";
import { decodePetraBytes } from "../lib/inventory/petra-stock-refresh.ts";
import {
  buildImportSummaryEmail,
  findCsvAttachment,
  importPetraFile,
  importPetraMail,
  importPetraUrl,
  isAllowedPetraSender,
  sendImportSummary,
  senderAuthenticated,
} from "../lib/inventory/petra-auto-import.ts";

const DAY = 24 * 60 * 60 * 1000;
const FIXTURE = readFileSync(
  new URL("./fixtures/petra-prodlist-2026-12-10.csv", import.meta.url),
);
const FEED = parsePetraFeed(decodePetraBytes(FIXTURE), "fixture.csv");
const FILE_TIME = Date.UTC(2026, 11, 10, 15, 20, 1);
const NOW = FILE_TIME + 2 * 60 * 60 * 1000;

function listedFor(sku, overrides = {}) {
  const row = FEED.rows.find((r) => r.sourceId === sku);
  return {
    gs_id: `inv_${sku}`,
    source_provider: "petra",
    source_payload_hash: `stored-hash-${sku}`,
    source_missing_since: null,
    newest_pending_proposal_at: null,
    newest_import_at: null,
    source_id: sku,
    qty_on_hand: 1,
    po_eta_date: null,
    dealer_cost_cents: row.dealerCostCents,
    map_cents: row.mapCents,
    approved_selling_price_cents: Math.max(row.mapCents ?? 0, row.dealerCostCents + 100),
    availability_checked_at: FILE_TIME - 8 * DAY,
    ...overrides,
  };
}

function fakeDb(listed) {
  const batches = [];
  return {
    batches,
    prepare(sql) {
      return {
        sql,
        params: [],
        bind(...values) {
          return { ...this, params: values };
        },
        async run() {
          return { meta: { changes: 1 } };
        },
        async all() {
          return { results: listed };
        },
      };
    },
    async batch(statements) {
      batches.push(statements);
      return Promise.all(statements.map((s) => s.run()));
    },
  };
}

const CF_PASS =
  "Authentication-Results: mx.cloudflare.net; spf=pass smtp.mailfrom=data@petra.com; dkim=pass header.d=petra.com";

function rawMail({ from, auth = [CF_PASS], attachment = FIXTURE, filename = "prodlist.csv" }) {
  const boundary = "BOUNDARY42";
  const b64 = Buffer.from(attachment).toString("base64").replace(/.{76}/g, "$&\r\n");
  return Buffer.from(
    [
      ...auth,
      `From: ${from}`,
      "To: petra-feed@gearswipe.com",
      "Subject: Product list",
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      "Content-Type: text/plain; charset=utf-8",
      "",
      "Attached.",
      `--${boundary}`,
      `Content-Type: text/csv; name="${filename}"`,
      `Content-Disposition: attachment; filename="${filename}"`,
      "Content-Transfer-Encoding: base64",
      "",
      b64,
      `--${boundary}--`,
      "",
    ].join("\r\n"),
  );
}

const h = (value, key = "Authentication-Results") => [{ key, value }];

test("sender list takes addresses and @domains, and allows no one when empty", () => {
  assert.equal(isAllowedPetraSender("Petra Data <data@petra.com>", "@petra.com"), true);
  assert.equal(isAllowedPetraSender("data@petra.com.evil.io", "@petra.com"), false);
  assert.equal(isAllowedPetraSender("rob@gmail.com", "@petra.com, rob@gmail.com"), true);
  assert.equal(isAllowedPetraSender("other@gmail.com", "@petra.com, rob@gmail.com"), false);
  assert.equal(isAllowedPetraSender("data@petra.com", ""), false);
});

test("a message needs Cloudflare's pass for the sender's own domain", () => {
  const from = "data@petra.com";
  // SPF covers only the envelope sender, so it no longer counts by itself.
  assert.equal(senderAuthenticated(h("mx.cloudflare.net; spf=pass smtp.mailfrom=data@petra.com"), from), false);
  assert.equal(senderAuthenticated(h("mx.cloudflare.net; spf=fail smtp.mailfrom=petra.com; dkim=pass header.d=petra.com"), from), true);
  assert.equal(senderAuthenticated(h("mx.cloudflare.net; dmarc=pass header.from=petra.com"), from), true);
  // ARC results are not trusted, and only Cloudflare's exact authserv-id counts.
  assert.equal(
    senderAuthenticated(h("i=1; mx.cloudflare.net; dkim=pass header.d=petra.com", "ARC-Authentication-Results"), from),
    false,
  );
  assert.equal(senderAuthenticated(h("attacker.cloudflare.net; dkim=pass header.d=petra.com"), from), false);
  // A pass for another domain doesn't authenticate petra.com.
  assert.equal(
    senderAuthenticated(h("mx.cloudflare.net; spf=fail smtp.mailfrom=petra.com; dkim=pass header.d=attacker.example"), from),
    false,
  );
  assert.equal(senderAuthenticated(h("mx.cloudflare.net; dkim=pass header.d=petra.com.attacker.example"), from), false);
  // Results from anyone but Cloudflare are ignored, and only the topmost counts.
  assert.equal(senderAuthenticated(h("mx.attacker.example; dkim=pass header.d=petra.com"), from), false);
  assert.equal(
    senderAuthenticated(
      [
        { key: "Authentication-Results", value: "mx.cloudflare.net; dkim=fail header.d=petra.com" },
        { key: "Authentication-Results", value: "mx.cloudflare.net; dkim=pass header.d=petra.com" },
      ],
      from,
    ),
    false,
  );
  // A sender's own results header on top hides any Cloudflare one below it.
  assert.equal(
    senderAuthenticated(
      [
        { key: "Authentication-Results", value: "mx.attacker.example; dkim=none" },
        { key: "Authentication-Results", value: "mx.cloudflare.net; dkim=pass header.d=petra.com" },
      ],
      from,
    ),
    false,
  );
  assert.equal(senderAuthenticated([], from), false);
});

test("finds the CSV attachment in a raw message", async () => {
  const found = await findCsvAttachment(rawMail({ from: "data@petra.com" }));
  assert.equal(found.name, "prodlist.csv");
  assert.deepEqual(Buffer.from(found.bytes), FIXTURE);
});

test("an allowed, authenticated email applies the guarded stock refresh", async () => {
  const db = fakeDb([listedFor("PIOTSA2000LB"), listedFor("HBSF20G5SIOT")]);
  const result = await importPetraMail(
    db,
    { from: "data@petra.com", to: "petra-feed@gearswipe.com", raw: rawMail({ from: "data@petra.com" }) },
    { now: NOW },
  );
  assert.equal(result.ok, true, result.reason);
  assert.deepEqual(result.applied.sort(), ["HBSF20G5SIOT", "PIOTSA2000LB"]);
  assert.equal(db.batches.length, 1);
  // Stock check time is the file's own stamp, not the arrival time.
  assert.equal(db.batches[0][0].params[2], FILE_TIME);
  assert.equal(db.batches[0][0].params[3], NOW);
});

test("an allowed gmail address needs its own signed From, not just any gmail.com pass", async () => {
  const db = fakeDb([listedFor("PIOTSA2000LB")]);
  const gmailPass = "Authentication-Results: mx.cloudflare.net; spf=fail smtp.mailfrom=rob@gmail.com; dkim=pass header.d=gmail.com";
  // Another gmail user signs their own message but spoofs only the envelope.
  const spoof = await importPetraMail(
    db,
    { from: "rob@gmail.com", to: "petra-feed@gearswipe.com", raw: rawMail({ from: "mallory@gmail.com", auth: [gmailPass] }) },
    { allowedSenders: "rob@gmail.com", now: NOW },
  );
  assert.equal(spoof.ok, false);
  assert.match(spoof.reason, /From address isn't on/);
  assert.equal(db.batches.length, 0);
  const real = await importPetraMail(
    db,
    { from: "rob@gmail.com", to: "petra-feed@gearswipe.com", raw: rawMail({ from: "Rob <rob@gmail.com>", auth: [gmailPass] }) },
    { allowedSenders: "rob@gmail.com", now: NOW },
  );
  assert.equal(real.ok, true, real.reason);
});

test("email from an unlisted or unauthenticated sender changes nothing", async () => {
  const db = fakeDb([listedFor("PIOTSA2000LB")]);
  const stranger = await importPetraMail(
    db,
    { from: "x@evil.io", to: "petra-feed@gearswipe.com", raw: rawMail({ from: "x@evil.io" }) },
    { now: NOW },
  );
  assert.equal(stranger.ok, false);
  const spoofed = await importPetraMail(
    db,
    { from: "data@petra.com", to: "petra-feed@gearswipe.com", raw: rawMail({ from: "data@petra.com", auth: [] }) },
    { now: NOW },
  );
  assert.equal(spoofed.ok, false);
  assert.equal(db.batches.length, 0);
  // Anyone can mail the address, so these refusals send no summary email.
  let mailed = 0;
  const send = async () => {
    mailed += 1;
    return { success: true };
  };
  assert.equal(stranger.untrustedSender, true);
  assert.equal(await sendImportSummary(stranger, send, "https://gearswipe.com"), false);
  assert.equal(await sendImportSummary(spoofed, send, "https://gearswipe.com"), false);
  assert.equal(mailed, 0);
});

test("a file over 7 days old or stamped in the future is refused", async () => {
  const db = fakeDb([listedFor("PIOTSA2000LB")]);
  const old = await importPetraFile(db, FIXTURE, "prodlist.csv", { source: "test", now: FILE_TIME + 8 * DAY });
  assert.equal(old.ok, false);
  assert.match(old.reason, /more than 7 days old/);
  const future = await importPetraFile(db, FIXTURE, "prodlist.csv", { source: "test", now: FILE_TIME - DAY });
  assert.equal(future.ok, false);
  assert.match(future.reason, /future/);
  assert.equal(db.batches.length, 0);
});

test("the feed link must be https and a failed fetch changes nothing", async () => {
  const db = fakeDb([listedFor("PIOTSA2000LB")]);
  const plain = await importPetraUrl(db, "http://feeds.example.com/prodlist.csv", { now: NOW });
  assert.match(plain.reason, /https/);
  const down = await importPetraUrl(db, "https://feeds.example.com/prodlist.csv", {
    now: NOW,
    fetcher: async () => new Response("nope", { status: 403 }),
  });
  assert.match(down.reason, /HTTP 403/);
  const downgraded = await importPetraUrl(db, "https://feeds.example.com/prodlist.csv", {
    now: NOW,
    fetcher: async () => {
      const r = new Response(FIXTURE);
      Object.defineProperty(r, "url", { value: "http://feeds.example.com/prodlist.csv" });
      return r;
    },
  });
  assert.match(downgraded.reason, /isn't https/);
  // A redirect hop through plain http is refused before that hop is requested.
  const asked = [];
  const viaHttp = await importPetraUrl(db, "https://feeds.example.com/prodlist.csv", {
    now: NOW,
    fetcher: async (url) => {
      asked.push(url);
      if (url.startsWith("https://feeds.example.com/")) {
        return new Response(null, { status: 302, headers: { location: "http://mirror.example.com/prodlist.csv" } });
      }
      return new Response(FIXTURE);
    },
  });
  assert.match(viaHttp.reason, /isn't https/);
  assert.deepEqual(asked, ["https://feeds.example.com/prodlist.csv"]);
  // An https redirect is followed.
  const moved = await importPetraUrl(db, "https://feeds.example.com/prodlist.csv", {
    now: NOW,
    fetcher: async (url) =>
      url === "https://feeds.example.com/prodlist.csv"
        ? new Response(null, { status: 301, headers: { location: "/v2/prodlist.csv" } })
        : new Response("nope", { status: 404 }),
  });
  assert.match(moved.reason, /HTTP 404/);
  // An endless redirect loop gives up.
  const loop = await importPetraUrl(db, "https://feeds.example.com/prodlist.csv", {
    now: NOW,
    fetcher: async () => new Response(null, { status: 302, headers: { location: "https://feeds.example.com/prodlist.csv" } }),
  });
  assert.match(loop.reason, /redirected more than/);
  const huge = await importPetraUrl(db, "https://feeds.example.com/prodlist.csv", {
    now: NOW,
    fetcher: async () => new Response(new Uint8Array(21 * 1024 * 1024)),
  });
  assert.match(huge.reason, /more than 20 MB/);
  const ok = await importPetraUrl(db, "https://feeds.example.com/prodlist.csv", {
    now: NOW,
    fetcher: async () => new Response(FIXTURE),
  });
  assert.equal(ok.ok, true, ok.reason);
  assert.deepEqual(ok.applied, ["PIOTSA2000LB"]);
});

test("summary email says what changed, or why a file was refused", () => {
  const refused = buildImportSummaryEmail(
    { ok: false, source: "email from x@evil.io", file: "-", generated: null, reason: "not allowed", applied: [], skipped: [], held: [], changes: [], expiresAt: null },
    "https://gearswipe.com/admin/stock",
  );
  assert.match(refused.subject, /refused/);
  assert.match(refused.text, /nothing changed/);
  const applied = buildImportSummaryEmail(
    {
      ok: true,
      source: "email from data@petra.com",
      file: "prodlist.csv",
      generated: "Generated 12-10-2026 at 10:20:01am",
      applied: ["A"],
      skipped: [],
      held: [{ sku: "B", reason: "MAP above price" }],
      changes: [{ sku: "A", qtyBefore: 1, qtyAfter: 5, notes: [] }],
      expiresAt: FILE_TIME + 7 * DAY,
    },
    "https://gearswipe.com/admin/stock",
  );
  assert.match(applied.subject, /updated for 1, 1 need a look/);
  assert.match(applied.text, /Updated A: 1 → 5/);
  assert.match(applied.text, /Held B: MAP above price/);
});

test("a message with thousands of MIME parts is refused before parsing", async () => {
  const db = fakeDb([listedFor("PIOTSA2000LB")]);
  const parts = Array.from({ length: 500 }, () => "--B\r\nContent-Type: text/plain\r\n\r\nx").join("\r\n");
  const raw = Buffer.from(`From: data@petra.com\r\nContent-Type: multipart/mixed; boundary="B"\r\n\r\n${parts}\r\n--B--\r\n`);
  const result = await importPetraMail(db, { from: "data@petra.com", to: "petra-feed@gearswipe.com", raw }, { now: NOW });
  assert.match(result.reason, /too many parts/);
  assert.equal(result.untrustedSender, true);
  assert.equal(db.batches.length, 0);
});
