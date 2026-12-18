import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

test("preview route: upload, placement preview, separate publisher approval, no public access", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../migrations/0018_adcreate_pilot.sql", import.meta.url), "utf8"));
  const origin = "https://gearswipe-preview.goldshore.workers.dev";
  const testEnv = {
    AD_PILOT_ENABLED: "on",
    AD_PILOT_ADVERTISER: "pilot@example.com",
    AD_PILOT_VERIFIED_HOST: "example.com",
    AD_PILOT_DB: { prepare(sql) { const stmt = db.prepare(sql); return {
      bind(...args) { return { first: async () => stmt.get(...args) ?? null, run: async () => stmt.run(...args),
        all: async () => ({results:stmt.all(...args)}) }; },
    }; } },
  };
  globalThis.__AD_PILOT_ROUTE_TEST__ = testEnv;
  const useStub = (source) => ({url:"data:text/javascript,"+encodeURIComponent(source),shortCircuit:true});
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL?.endsWith("/app/ad-pilot/route.ts")) {
      if (specifier === "@/db") return useStub("export const getRuntimeEnv=()=>globalThis.__AD_PILOT_ROUTE_TEST__");
      if (specifier === "@/lib/cf-access-auth") return useStub("export const verifyCFAccessIdentity=async(h)=>h.get('fake-test-identity') ? {valid:true,email:h.get('fake-test-identity')} : {valid:false}");
      if (specifier === "@/lib/operator-auth") return useStub("export const getOperatorAllowlist=()=>new Set(['publisher@example.com'])");
      if (specifier.startsWith("@/lib/ad-pilot/")) return {url:new URL("../../"+specifier.slice(2)+".ts",context.parentURL).href,shortCircuit:true};
    }
    return next(specifier, context);
  } });
  try {
    const { GET, POST } = await import("../app/ad-pilot/route.ts");
    const advertiser = {"fake-test-identity":"pilot@example.com"};
    const publisher = {"fake-test-identity":"publisher@example.com"};
    const submit = new FormData();
    submit.set("action","submit");
    submit.set("title","Example <Sponsor>");
    submit.set("destination","https://example.com/test");
    submit.set("slot","loop-insert");
    submit.set("creative",new Blob([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMC/tJ+elgAAAAASUVORK5CYII=","base64")],{type:"image/png"}),"fixture.png");
    assert.equal((await GET(new Request(origin+"/ad-pilot"))).status,404);
    assert.equal((await GET(new Request("https://gearswipe.com/ad-pilot",{headers:publisher}))).status,404);
    assert.equal((await POST(new Request(origin+"/ad-pilot",{method:"POST",headers:{...advertiser,origin:"https://other.example"},body:submit}))).status,403);
    const created = await POST(new Request(origin+"/ad-pilot",{method:"POST",headers:{...advertiser,origin},body:submit}));
    assert.equal(created.status,303);
    const detail = new URL(created.headers.get("location"),origin);
    const decision = new FormData();
    decision.set("action","approve");
    decision.set("id",detail.searchParams.get("ad"));
    const review = () => POST(new Request(origin+"/ad-pilot",{method:"POST",headers:{...publisher,origin},body:decision}));
    const preview = await (await GET(new Request(detail,{headers:advertiser}))).text();
    assert.match(preview,/After the fourth listing card/);
    assert.match(preview,/Example &lt;Sponsor&gt;/);
    assert.match(preview,/State: submitted/);
    assert.equal((await POST(new Request(origin+"/ad-pilot",{method:"POST",headers:{...advertiser,origin},body:decision}))).status,403);
    assert.equal((await review()).status,303);
    assert.equal((await review()).status,409);
    assert.match(await (await GET(new Request(detail,{headers:advertiser}))).text(),/State: approved/);
  } finally {
    hooks.deregister();
    delete globalThis.__AD_PILOT_ROUTE_TEST__;
    db.close();
  }
});
