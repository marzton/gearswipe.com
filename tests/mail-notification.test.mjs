import assert from "node:assert/strict";
import test from "node:test";

/**
 * Mail notification outcome reporting (contact + subscribe fallback).
 *
 * The forms store the submission first, then attempt a notification email.
 * The response must report that outcome truthfully:
 *   notification: "accepted"       — Resend accepted the send (NOT delivery)
 *   notification: "failed"         — Resend was called and rejected/errored
 *   notification: "not_configured" — no RESEND_API_KEY, no send attempted
 * and the message copy may say "saved" whenever the submission is stored,
 * but may claim the notification was sent only on "accepted".
 *
 * No real Resend key or network: the provider and Turnstile endpoints are
 * stubbed through globalThis.fetch, and RESEND_API_KEY is a dummy value or
 * deleted outright. The send path reads process.env at call time (verified
 * in the built bundle), so per-test env control is reliable.
 */

async function loadWorker() {
  // @cloudflare/vite-plugin 2.x emits the built Worker bundle in its Build
  // Output directory instead of dist/server (the 1.x location).
  const workerUrl = new URL(
    "../.cloudflare/output/v1/workers/default/bundle/index.js",
    import.meta.url,
  );
  workerUrl.searchParams.set("test", `${process.pid}-${Date.now()}`);
  const { default: worker } = await import(workerUrl.href);
  return worker;
}

const env = {
  ASSETS: {
    fetch: async () => new Response("Not found", { status: 404 }),
  },
};
const ctx = {
  waitUntil() {},
  passThroughOnException() {},
};

async function withWorker(t, run) {
  try {
    const worker = await loadWorker();
    await run(worker);
  } catch (error) {
    if (
      error.code === "ERR_UNSUPPORTED_ESM_URL_SCHEME" &&
      error.message.includes("cloudflare:")
    ) {
      t.skip("Cloudflare modules not available in Node.js test environment");
      return;
    }
    throw error;
  }
}

function fetchPath(worker, path, init) {
  return worker.fetch(new Request(`http://localhost${path}`, init), env, ctx);
}

const realFetch = globalThis.fetch;

/**
 * Stub the two external endpoints the mail paths call. `resend` is a
 * function returning the Response Resend should give; every other URL is
 * delegated to the real fetch. Returns the captured Resend requests.
 */
function stubExternalFetch(resend) {
  const resendRequests = [];
  globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    if (url.startsWith("https://api.resend.com/")) {
      resendRequests.push({ url, init });
      return resend();
    }
    if (url.startsWith("https://challenges.cloudflare.com/")) {
      return Response.json({
        success: true,
        action: "subscribe",
        hostname: "gearswipe.com",
      });
    }
    return realFetch(input, init);
  };
  return resendRequests;
}

function restoreExternalFetch() {
  globalThis.fetch = realFetch;
}

const ENV_KEYS = ["RESEND_API_KEY", "EMAIL_FROM", "TURNSTILE_SECRET_KEY"];

function saveEnv() {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv(saved) {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
}

function contactFormData() {
  const formData = new FormData();
  formData.set("workspace", "Gearswipe");
  formData.set("name", "Notification Test");
  formData.set("email", "sender@example.com");
  formData.set("subject", "Outcome reporting");
  formData.set("message", "Proving the notification outcome is reported.");
  return formData;
}

function assertSavedCopy(payload) {
  assert.equal(payload.ok, true);
  assert.ok("notification" in payload, "response carries a notification field");
  assert.match(payload.message, /saved/);
  assert.doesNotMatch(payload.message, /delivered/i);
}

test("contact without RESEND_API_KEY reports notification not_configured", async (t) => {
  await withWorker(t, async (worker) => {
    const saved = saveEnv();
    delete process.env.RESEND_API_KEY;
    try {
      const response = await fetchPath(worker, "/api/contact", {
        method: "POST",
        body: contactFormData(),
      });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assertSavedCopy(payload);
      assert.equal(payload.notification, "not_configured");
      assert.doesNotMatch(payload.message, /notification sent/);
    } finally {
      restoreEnv(saved);
    }
  });
});

test("contact with a rejecting provider reports notification failed", async (t) => {
  await withWorker(t, async (worker) => {
    const saved = saveEnv();
    process.env.RESEND_API_KEY = "test-key-not-real";
    const resendRequests = stubExternalFetch(
      async () =>
        Response.json(
          { name: "validation_error", message: "API key is invalid" },
          { status: 401 },
        ),
    );
    try {
      const response = await fetchPath(worker, "/api/contact", {
        method: "POST",
        body: contactFormData(),
      });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assertSavedCopy(payload);
      assert.equal(payload.notification, "failed");
      assert.doesNotMatch(payload.message, /notification sent/);
      assert.equal(resendRequests.length, 1, "the send was actually attempted");
    } finally {
      restoreExternalFetch();
      restoreEnv(saved);
    }
  });
});

test("contact with an accepting provider reports notification accepted and the route sender", async (t) => {
  await withWorker(t, async (worker) => {
    const saved = saveEnv();
    process.env.RESEND_API_KEY = "test-key-not-real";
    // Decoy: EMAIL_FROM must NOT win over the route's own `from`
    // (lib/mail-routing.ts: no-reply@gearswipe.com for Gearswipe contact).
    process.env.EMAIL_FROM = "decoy@example.com";
    const resendRequests = stubExternalFetch(
      async () => Response.json({ id: "msg_test_123" }, { status: 200 }),
    );
    try {
      const response = await fetchPath(worker, "/api/contact", {
        method: "POST",
        body: contactFormData(),
      });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assertSavedCopy(payload);
      assert.equal(payload.notification, "accepted");
      assert.match(payload.message, /notification sent/);

      assert.equal(resendRequests.length, 1);
      const body = JSON.parse(resendRequests[0].init.body);
      assert.equal(body.from, "no-reply@gearswipe.com");
    } finally {
      restoreExternalFetch();
      restoreEnv(saved);
    }
  });
});

test("contact with a 2xx provider response missing the message id reports notification failed", async (t) => {
  await withWorker(t, async (worker) => {
    const saved = saveEnv();
    process.env.RESEND_API_KEY = "re_test_dummy";
    const resendRequests = stubExternalFetch(
      async () => Response.json({}, { status: 200 }),
    );
    try {
      const response = await fetchPath(worker, "/api/contact", {
        method: "POST",
        body: contactFormData(),
      });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assertSavedCopy(payload);
      assert.equal(payload.notification, "failed");
      assert.doesNotMatch(payload.message, /notification sent/);
      assert.equal(resendRequests.length, 1, "the send was actually attempted");
    } finally {
      restoreExternalFetch();
      restoreEnv(saved);
    }
  });
});

test("contact with a network-level provider failure reports notification failed", async (t) => {
  await withWorker(t, async (worker) => {
    const saved = saveEnv();
    process.env.RESEND_API_KEY = "re_test_dummy";
    const resendRequests = stubExternalFetch(async () => {
      throw new Error("fetch failed");
    });
    try {
      const response = await fetchPath(worker, "/api/contact", {
        method: "POST",
        body: contactFormData(),
      });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assertSavedCopy(payload);
      assert.equal(payload.notification, "failed");
      assert.doesNotMatch(payload.message, /notification sent/);
      assert.equal(resendRequests.length, 1, "the send was actually attempted");
    } finally {
      restoreExternalFetch();
      restoreEnv(saved);
    }
  });
});

function subscribeFormData() {
  const formData = new FormData();
  formData.set("workspace", "Gearswipe");
  formData.set("email", "reader@example.com");
  formData.set("cf-turnstile-response", "test-turnstile-token");
  return formData;
}

test("subscribe fallback without RESEND_API_KEY reports notification not_configured", async (t) => {
  await withWorker(t, async (worker) => {
    const saved = saveEnv();
    delete process.env.RESEND_API_KEY;
    delete globalThis.__GEARSWIPE_ENV__;
    process.env.TURNSTILE_SECRET_KEY = "test-turnstile-secret";
    stubExternalFetch(async () => {
      throw new Error("Resend must not be called when unconfigured");
    });
    try {
      const response = await fetchPath(worker, "/api/subscribe", {
        method: "POST",
        body: subscribeFormData(),
      });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assert.equal(payload.ok, true);
      assert.equal(payload.notification, "not_configured");
      assert.match(payload.message, /Subscription saved/);
      assert.doesNotMatch(payload.message, /delivered/i);
    } finally {
      restoreExternalFetch();
      restoreEnv(saved);
    }
  });
});

test("subscribe fallback with an accepting provider reports notification accepted", async (t) => {
  await withWorker(t, async (worker) => {
    const saved = saveEnv();
    process.env.RESEND_API_KEY = "test-key-not-real";
    delete globalThis.__GEARSWIPE_ENV__;
    process.env.TURNSTILE_SECRET_KEY = "test-turnstile-secret";
    stubExternalFetch(
      async () => Response.json({ id: "msg_test_456" }, { status: 200 }),
    );
    try {
      const response = await fetchPath(worker, "/api/subscribe", {
        method: "POST",
        body: subscribeFormData(),
      });
      assert.equal(response.status, 200);
      const payload = await response.json();
      assert.equal(payload.ok, true);
      assert.equal(payload.notification, "accepted");
      assert.match(payload.message, /Subscription saved/);
    } finally {
      restoreExternalFetch();
      restoreEnv(saved);
    }
  });
});
