import { getRuntimeEnv } from "@/db";
import { verifyCFAccessIdentity } from "@/lib/cf-access-auth";
import { getOperatorAllowlist } from "@/lib/operator-auth";
import type { D1Like } from "@/lib/license-pool";
import { imageMime, maxCreativeBytes, pilotOrigin, pilotRole, previewAllowed, slots, validDestination } from "@/lib/ad-pilot/rules";
import { createPilotStore } from "@/lib/ad-pilot/store";

export const runtime = "edge";
export const dynamic = "force-dynamic";
const path = "/ad-pilot";
const maxBody = maxCreativeBytes + 16 * 1024;
const headers = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
const escape = (value: string) => value.replace(/[&<>"']/g, (x) => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[x] ?? ""));
const page = (body: string, status = 200) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>GearSwipe Ad Studio pilot</title><style>
body{max-width:55rem;margin:2rem auto;padding:0 1rem;font:1rem/1.55 system-ui;background:#f9f7ef;color:#161a17}
section,form{padding:1rem;border:1px solid #a7a99a;border-radius:.65rem;margin:1rem 0;background:white}
label{display:block;margin:.65rem 0} input,select,button{max-width:100%;font:inherit} img{display:block;max-width:100%;max-height:25rem} .chip{font-size:.875rem;color:#31543d}
.fixture{border-left:3px solid #75a081;padding-left:1rem}
</style></head><body><main><small>GEARSWIPE · PRIVATE PREVIEW</small><h1>Ad Studio pilot</h1><p class="chip">Test only. Not published. No payment is taken.</p>${body}</main></body></html>`, {
  status, headers: {...headers,"content-type":"text/html; charset=utf-8"},
});
const back = (id: string) => new Response(null,{status:303,headers:{...headers,location:`${path}?ad=${encodeURIComponent(id)}`}});
function stringField(form: FormData, name: string) {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

async function getPilot(request: Request) {
  const env = getRuntimeEnv() as unknown as { AD_PILOT_ENABLED?: string; AD_PILOT_DB?: D1Like; AD_PILOT_ADVERTISER?: string; AD_PILOT_VERIFIED_HOST?: string } | undefined;
  if (!previewAllowed(new URL(request.url).origin, env?.AD_PILOT_ENABLED === "on")) return null;
  if (!env?.AD_PILOT_DB || !env.AD_PILOT_ADVERTISER || !env.AD_PILOT_VERIFIED_HOST) return null;
  const verified = await verifyCFAccessIdentity(request.headers);
  if (!verified.valid) return null;
  const email = verified.email.toLowerCase();
  const advertiser = env.AD_PILOT_ADVERTISER.trim().toLowerCase();
  const role = pilotRole(email, getOperatorAllowlist().has(email), advertiser);
  if (!role) return null;
  return { role, email, advertiser, store: createPilotStore(env.AD_PILOT_DB), verifiedHost: env.AD_PILOT_VERIFIED_HOST };
}

async function readUpload(request: Request) {
  const type = request.headers.get("content-type");
  if (!type?.startsWith("multipart/form-data;") || !request.body) throw new Error("Upload required");
  const buf = new Uint8Array(maxBody);
  const reader = request.body.getReader();
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > maxBody) { await reader.cancel(); throw new Error("Upload too large"); }
      buf.set(value, size);
      size += value.length;
    }
  } finally { reader.releaseLock(); }
  return new Response(buf.slice(0, size), {headers:{"content-type":type}}).formData();
}

export async function GET(request: Request) {
  const access = await getPilot(request);
  if (!access) return new Response("Not found", { status: 404, headers });
  const requestedId = new URL(request.url).searchParams.get("ad");
  const entries = await access.store.list(access.advertiser);
  const item = requestedId ? await access.store.get(requestedId, access.advertiser) : null;
  const sidebar = entries.length ? `<ul>${entries.map((ad) => `<li><a href="${path}?ad=${encodeURIComponent(ad.id)}">${escape(ad.title)}</a> · ${escape(ad.state)}</li>`).join("")}</ul>` : "<p>No creatives submitted yet.</p>";
  const upload = access.role === "advertiser" ? `<form method="post" enctype="multipart/form-data" action="${path}">
<h2>Submit a test creative</h2><input type="hidden" name="action" value="submit">
<label>Title <input name="title" required maxlength="100"></label>
<label>Destination on ${escape(access.verifiedHost)} <input type="url" name="destination" required maxlength="1500"></label>
<label>Placement <select name="slot">${Object.entries(slots).map(([key,label])=>`<option value="${key}">${label}</option>`).join("")}</select></label>
<label>PNG or JPEG (256 KiB max) <input required type="file" name="creative" accept="image/png,image/jpeg"></label>
<button>Submit for review</button></form>` : "";
  const decision = access.role === "publisher" && item?.state === "submitted" ? `<form method="post" enctype="multipart/form-data" action="${path}">
<input type="hidden" name="id" value="${escape(item.id)}"><button name="action" value="approve">Approve this test revision</button> <button name="action" value="reject">Reject</button></form>` : "";
  const fixture = item?.slot === "article-inline" ? "Example article intro" : item?.slot === "loop-insert" ? "Example product cards 1–4" : "Example template navigation";
  const preview = item ? `<section><h2>Placement preview: ${slots[item.slot]}</h2><p>State: ${escape(item.state)} · Destination: ${escape(item.destination)}</p><div class="fixture"><p>${fixture}</p><small>Sponsored · test creative</small><img src="${escape(item.creative_data_url)}" alt="${escape(item.title)}"></div></section>` : "";
  return page(`<p>Signed in as ${access.role}.</p>${upload}<h2>Test submissions</h2>${sidebar}${preview}${decision}`);
}

export async function POST(request: Request) {
  const access = await getPilot(request);
  if (!access) return new Response("Not found", { status: 404, headers });
  if (request.headers.get("origin") !== pilotOrigin) return page("<p>Request origin is not allowed.</p>",403);
  let form: FormData;
  try { form = await readUpload(request); }
  catch { return page("<p>Invalid form or file exceeds the size limit.</p>",400); }
  const action = stringField(form, "action");
  if (action === "submit" && access.role === "advertiser") {
    const title = stringField(form,"title");
    const destination = stringField(form,"destination");
    const slot = stringField(form,"slot") as keyof typeof slots;
    const file = form.get("creative");
    if (!title || title.length > 100 || destination.length > 1500 || !validDestination(destination,access.verifiedHost) ||
      !Object.hasOwn(slots, slot) || !(file instanceof File) || file.size > maxCreativeBytes) {
      return page("<p>Check the title, verified destination, slot and image before submitting.</p>",400);
    }
    const data = new Uint8Array(await file.arrayBuffer());
    const mime = imageMime(data,file.type);
    if (!mime) return page("<p>Only PNG and JPEG images are accepted.</p>",400);
    // No remote creative, SVG, executable tag, or active redirect.
    let binary = "";
    for (const byte of data) binary += String.fromCharCode(byte);
    const id = crypto.randomUUID();
    await access.store.submit({id,advertiser:access.advertiser,title,destination,slot,creative_data_url:`data:${mime};base64,${btoa(binary)}`},Date.now());
    return back(id);
  }
  if (access.role === "publisher" && (action === "approve" || action === "reject")) {
    const id = stringField(form,"id");
    if (!await access.store.get(id,access.advertiser)) return page("<p>Submission not found.</p>",404);
    const recorded = await access.store.decide(id,access.email,action === "approve" ? "approved" : "rejected",Date.now());
    return recorded ? back(id) : page("<p>This revision was already reviewed.</p>",409);
  }
  return page("<p>This role cannot perform that action.</p>",403);
}
