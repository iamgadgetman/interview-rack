// Cloud build: the GadgetCraft provider (plan credits through the account cookie, no visitor key).
import test from "node:test";
import assert from "node:assert";
import http from "node:http";
import fs from "node:fs";
import vm from "node:vm";
import worker from "../cloud/worker.js";

function memStore() {
  const m = new Map();
  return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() };
}
function loadCloud(cfg = {}, fetchImpl = fetch) {
  const ctx = { sessionStorage: memStore(), localStorage: memStore(), CFG: { ...cfg }, JOBS: [], STT_SEND: null, TTS_FETCH: null,
    sttServer: async () => "server", ttsServer: async () => "server", updateMic() {}, renderControls() {}, banner() {}, document: { addEventListener() {} },
    fetch: fetchImpl, FormData, Blob, JSON, String, Object, console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL("../public/cloud.js", import.meta.url), "utf8") +
    "\n;globalThis.__t = {Key, PROVIDERS, cloudSend, errFromStatus, GC};", ctx);
  return ctx;
}
// A stand-in GadgetCraft API: answers with whatever `reply` says and records what it was sent.
async function withApi(reply, fn) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", d => b += d);
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: b ? JSON.parse(b) : null });
      const r = typeof reply === "function" ? reply(seen.length) : reply;
      res.writeHead(r.status || 200, { "content-type": "application/json" });
      res.end(r.body);
    });
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  try { return await fn(`http://127.0.0.1:${srv.address().port}`, seen); }
  finally { await new Promise(r => srv.close(r)); }
}
const OK = { body: JSON.stringify({ content: [{ type: "text", text: "ok" }] }) };

test("gadgetcraft request goes to the GadgetCraft API with the cookie and a tier, never a key or model", async () => {
  await withApi(OK, async (base, seen) => {
    const inits = [];
    const c = loadCloud({ gcApi: base }, (u, init) => { inits.push(init); return fetch(u, init); });
    c.__t.Key.set({ provider: "gadgetcraft" });
    assert.equal(await c.__t.cloudSend("hello", { maxTokens: 50 }), "ok");
    assert.equal(await c.__t.cloudSend("hello", { modelTier: "quick", maxTokens: 50 }), "ok");
    assert.equal(seen.length, 2);
    for (const s of seen) {
      assert.equal(s.method, "POST"); assert.equal(s.url, "/v1/web/messages");
      assert.equal(s.headers["x-api-key"], undefined); assert.equal(s.headers.authorization, undefined);
      assert.ok(!("model" in s.body)); assert.equal(s.body.max_tokens, 50);
      assert.deepEqual(s.body.messages, [{ role: "user", content: "hello" }]);
    }
    assert.equal(seen[0].body.tier, "main"); assert.equal(seen[1].body.tier, "quick");
    assert.ok(inits.every(i => i.credentials === "include"));
  });
});

test("other providers still omit credentials", async () => {
  await withApi(OK, async base => {
    const inits = [];
    const c = loadCloud({ anthropicBase: base }, (u, init) => { inits.push(init); return fetch(u, init); });
    c.__t.Key.set({ provider: "anthropic", key: "test-not-a-key" });
    await c.__t.cloudSend("hi");
    assert.equal(inits[0].credentials, "omit");
  });
});

test("a keep-alive reply with leading spaces parses", async () => {
  await withApi({ body: "   " + OK.body }, async base => {
    const c = loadCloud({ gcApi: base }); c.__t.Key.set({ provider: "gadgetcraft" });
    assert.equal(await c.__t.cloudSend("hi"), "ok");
  });
});

test("an error inside a 200 body throws", async () => {
  await withApi({ body: "   " + JSON.stringify({ type: "error", error: { type: "api_error", message: "x" } }) }, async base => {
    const c = loadCloud({ gcApi: base }); c.__t.Key.set({ provider: "gadgetcraft" });
    await assert.rejects(c.__t.cloudSend("hi"), e => e.code === "upstream_error" && e.message === "x");
  });
  await withApi({ body: " " + JSON.stringify({ type: "error", error: { type: "needs_plan", message: "plan" } }) }, async base => {
    const c = loadCloud({ gcApi: base }); c.__t.Key.set({ provider: "gadgetcraft" });
    await assert.rejects(c.__t.cloudSend("hi"), e => e.code === "needs_plan");
  });
});

test("401, 402 and quota 429 map to signed_out, needs_plan and no_credits; anthropic mapping unchanged", async () => {
  const A = { account: true };
  const c = loadCloud(), e = c.__t.errFromStatus;
  assert.equal(e(401, { error: "signed_out" }, A), "signed_out");
  assert.equal(e(402, { type: "error", error: { type: "needs_plan", message: "x" } }, A), "needs_plan");
  assert.equal(e(200, { error: { type: "needs_plan" } }, A), "needs_plan");
  assert.equal(e(429, { error: { type: "rate_limit_error", message: "You have used your monthly quota" } }, A), "no_credits");
  assert.equal(e(429, { error: { type: "rate_limit_error", message: "slow down" } }, A), "rate_limited");
  assert.equal(e(403, { error: "bad_origin" }, A), "upstream_error");
  assert.equal(e(401, {}, A), "upstream_error", "a 401 that does not say signed_out is not a sign-out");
  assert.equal(e(401, { error: "something_else" }, A), "upstream_error");
  assert.equal(e(400, { error: { type: "invalid_request_error" } }, A), "upstream_error");
  // existing mapping, no third argument
  assert.equal(e(401, {}), "bad_key"); assert.equal(e(403, {}), "bad_key");
  assert.equal(e(402, {}), "no_credits"); assert.equal(e(429, {}), "rate_limited");
  assert.equal(e(401, { error: { message: "CORS requests are not allowed" } }), "cors_blocked");
  assert.equal(e(429, { error: { message: "monthly quota" } }), "rate_limited");
  assert.equal(e(500, {}), "upstream_error");
});

test("a failing HTTP reply from the GadgetCraft API throws the account code, and errCopy words it", async () => {
  const ctxFor = base => loadCloud({ gcApi: base });
  const run = vm.createContext({ AIC: () => "Claude", AI: () => "Claude", setInterval() {}, setTimeout() {}, document: { addEventListener() {} }, addEventListener() {} });
  vm.runInContext(fs.readFileSync(new URL("../public/run.js", import.meta.url), "utf8") + "\n;globalThis.__e = errCopy;", run);
  for (const [status, body, code, copy] of [
    [401, { error: "signed_out" }, "signed_out", "You're signed out of GadgetCraft. Sign in again on the Your job tab."],
    [402, { type: "error", error: { type: "needs_plan", message: "x" } }, "needs_plan", "GadgetCraft credits need a plan. Upgrade at gadgetcraft.cloud/account, or use your own AI key."],
    [429, { type: "error", error: { type: "rate_limit_error", message: "monthly quota used" } }, "no_credits", "This month's GadgetCraft credits are used up. Upgrade at gadgetcraft.cloud/account, or use your own AI key until they reset."],
  ]) {
    await withApi({ status, body: JSON.stringify(body) }, async base => {
      const c = ctxFor(base); c.__t.Key.set({ provider: "gadgetcraft" });
      await assert.rejects(c.__t.cloudSend("hi"), e => { assert.equal(e.code, code); assert.equal(run.__e(e), copy); return true; });
    });
  }
  // another provider's no_credits copy is unchanged
  assert.match(run.__e({ code: "no_credits" }), /out of credit or hit its spend limit/);
});

test("config and CSP name the GadgetCraft API only when GC_API is set", async () => {
  const env = extra => ({ ASSETS: { fetch: async () => new Response("<html></html>", { headers: { "content-type": "text/html" } }) }, ...extra });
  const get = async (e, p) => worker.fetch(new Request("https://interview.example" + p), e);
  const off = env({}), on = env({ GC_API: "https://api.gadgetcraft.cloud" });
  assert.equal((await (await get(off, "/api/config")).json()).gcApi, "");
  assert.equal((await (await get(on, "/api/config")).json()).gcApi, "https://api.gadgetcraft.cloud");
  assert.ok(!(await get(off, "/")).headers.get("content-security-policy").includes("gadgetcraft"));
  assert.match((await get(on, "/")).headers.get("content-security-policy"), /connect-src [^;]*https:\/\/api\.gadgetcraft\.cloud/);
});

// ---------- the sign-in card, boot and privacy copy ----------
// A wider context: enough of the page's globals to render the Your job tab, boot, and run the sign-in buttons.
function loadUI(cfg = {}, fetchImpl = fetch) {
  const els = {}, el = id => (els[id] ||= { id, value: "", checked: false, textContent: "", hidden: false, after() {}, scrollIntoView() {} });
  const tsCalls = [];
  const ctx = { sessionStorage: memStore(), localStorage: memStore(), CFG: { ...cfg }, JOBS: [], STT_SEND: null, TTS_FETCH: null,
    sttServer: async () => "server", ttsServer: async () => "server", updateMic() {}, renderControls() {}, banner() {},
    document: { addEventListener() {}, querySelector: () => null, getElementById: () => null, createElement: () => el("c-ts"), head: { appendChild() {} } },
    window: { turnstile: { render: (box, o) => { tsCalls.push(o); Promise.resolve().then(() => o.callback("ts-token")); return 1; }, remove() {} } },
    $: s => el(s.replace(/^#/, "")), esc: s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    opt: (vals, cur) => vals.map(([v, l]) => `<option value="${v}"${String(v) === String(cur) ? " selected" : ""}>${l}</option>`).join(""),
    errCopy: e => "copy:" + (e && e.code), AIC: () => "Claude", S: {}, RESUME: "", SAMPLE: null, view: "", Store: { loadCloud() {}, save() {} },
    applyJob() {}, render() {}, makeSample: send => ({ send }), fetch: fetchImpl, FormData, Blob, JSON, String, Object, Promise, console };
  ctx.turnstile = ctx.window.turnstile;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL("../public/cloud.js", import.meta.url), "utf8") +
    "\n;globalThis.__t = {Key, GC, INTAKE, gcMe, viewIntake, cloudBoot, gcStart, gcConfirm, gcSignOut, useGadgetCraft};", ctx);
  ctx.el = el; ctx.tsCalls = tsCalls;
  return ctx;
}
const ME = { email: "a<b>@example.com", tier: "pro", tier_title: "Pro", credits: { pool: 100, used: 58, left: 42 }, features: { gadgetcraft_provider: true } };
const NOTE = "Your interview text goes from your browser to GadgetCraft, which passes it to Anthropic and keeps no copy. Credits come from your GadgetCraft plan.";

test("the GadgetCraft option is offered only when gcApi is set", () => {
  for (const cfg of [{}, { gcApi: "" }]) {
    const c = loadUI(cfg);
    assert.ok(!c.__t.viewIntake().includes('value="gadgetcraft"'));
    // a stored choice of GadgetCraft falls back to the default provider, in the select and in the card
    c.__t.INTAKE.provider = "gadgetcraft";
    let h = c.__t.viewIntake();
    assert.match(h, /value="anthropic" selected/); assert.ok(h.includes('id="c-key"')); assert.ok(!h.includes(NOTE));
    c.__t.INTAKE.provider = "anthropic"; c.__t.Key.set({ provider: "gadgetcraft" });
    h = c.__t.viewIntake();
    assert.match(h, /value="anthropic" selected/); assert.ok(h.includes('id="c-key"'));
  }
  const c = loadUI({ gcApi: "https://api.example" });
  assert.ok(c.__t.viewIntake().includes('value="gadgetcraft"'));
  assert.match(c.__t.viewIntake(), /value="anthropic" selected/);
  c.__t.INTAKE.provider = "gadgetcraft";
  const h = c.__t.viewIntake();
  assert.match(h, /value="gadgetcraft" selected/);
  assert.ok(!h.includes('id="c-key"'), "no key field"); assert.ok(!h.includes(">Models<"), "no Models section");
  assert.ok(h.includes(NOTE)); assert.ok(h.includes('id="c-gc-email"')); assert.ok(h.includes("Email me a code"));
  c.__t.GC.step = "code";
  const h2 = c.__t.viewIntake();
  assert.ok(h2.includes('id="c-gc-code"')); assert.ok(h2.includes("Stay signed in on this device")); assert.ok(h2.includes(">Sign in<"));
});

test("a stored GadgetCraft choice is not used to send when gcApi is off", async () => {
  const c = loadUI({});
  c.__t.Key.set({ provider: "gadgetcraft" });
  await assert.rejects(vm.runInContext("cloudSend('hi')", c), e => e.code === "no_key");
});

test("the card shows how many interviews are left when GadgetCraft reports it", () => {
  const c = loadUI({ gcApi: "https://api.example" });
  c.__t.INTAKE.provider = "gadgetcraft";
  c.__t.GC.me = { ...ME, credits: { ...ME.credits, left: 700, interviews: 46 } };
  let h = c.__t.viewIntake();
  assert.ok(h.includes("700 credits left this month · about 46 interviews"), "interviews left shown");
  c.__t.GC.me = { ...ME, credits: { ...ME.credits, left: 9, interviews: 0 } };
  h = c.__t.viewIntake();
  assert.ok(h.includes("9 credits left this month · not enough for an interview"), "none left said plainly");
  c.__t.GC.me = { ...ME, credits: { ...ME.credits, left: 30, interviews: 1 } };
  assert.ok(c.__t.viewIntake().includes("· about 1 interview<"), "singular");
  c.__t.GC.me = ME;   // an older server without the field: nothing extra
  h = c.__t.viewIntake();
  assert.ok(h.includes("42 credits left this month</p>"));
});

test("signed in with a plan shows credits and Use GadgetCraft; without a plan shows Upgrade and no Use button", () => {
  const c = loadUI({ gcApi: "https://api.example" });
  c.__t.INTAKE.provider = "gadgetcraft"; c.__t.GC.me = ME;
  let h = c.__t.viewIntake();
  assert.ok(h.includes("Signed in as a&lt;b&gt;@example.com · Pro · 42 credits left this month"), "email escaped, credits shown");
  assert.ok(h.includes("Use GadgetCraft")); assert.ok(h.includes("Sign out"));
  assert.match(h, /<a [^>]*href="https:\/\/gadgetcraft\.cloud\/account"[^>]*>Manage plan<\/a>/);
  assert.ok(!h.includes('id="c-gc-email"'));
  c.__t.GC.me = { ...ME, tier: null, tier_title: null, credits: { pool: 0, used: 0, left: 0 } };
  h = c.__t.viewIntake();
  assert.ok(h.includes("Signed in as a&lt;b&gt;@example.com")); assert.ok(h.includes("copy:needs_plan"));
  assert.match(h, /<a [^>]*href="https:\/\/gadgetcraft\.cloud\/account"[^>]*>Upgrade<\/a>/);
  assert.ok(!h.includes("Use GadgetCraft"));
});

test("boot keeps GadgetCraft when /v1/me is signed in with a tier, and clears it when signed out", async () => {
  for (const [reply, keep] of [[{ body: JSON.stringify(ME) }, true], [{ status: 401, body: JSON.stringify({ error: "signed_out" }) }, false],
    [{ body: JSON.stringify({ ...ME, tier: null, tier_title: null }) }, false]]) {
    await withApi(reply, async (base, seen) => {
      const inits = [];
      const c = loadUI({ gcApi: base }, (u, init) => { inits.push(init); return fetch(u, init); });
      c.__t.Key.set({ provider: "gadgetcraft" });
      await c.__t.cloudBoot();
      assert.equal(seen.length, 1); assert.equal(seen[0].method, "GET"); assert.equal(seen[0].url, "/v1/me");
      assert.equal(inits[0].credentials, "include");
      if (keep) { assert.equal(c.__t.Key.get().provider, "gadgetcraft"); assert.ok(c.SAMPLE); assert.equal(c.CFG.aiName, "Claude"); assert.equal(c.__t.GC.me.email, ME.email); }
      else { assert.equal(c.__t.Key.get(), null); assert.equal(c.SAMPLE, null); }
      assert.equal(c.view, "intake");
    });
  }
  // no GadgetCraft API configured: cleared without a request
  const calls = [];
  const c = loadUI({}, (...a) => { calls.push(a); return fetch(...a); });
  c.__t.Key.set({ provider: "gadgetcraft" });
  await c.__t.cloudBoot();
  assert.equal(calls.length, 0); assert.equal(c.__t.Key.get(), null);
  // gcMe: 401 means null
  await withApi({ status: 401, body: "{}" }, async base => assert.equal(await loadUI({ gcApi: base }).__t.gcMe(), null));
});

test("sign-in sends the email with a login bot check, then the code with stay; errors are worded", async () => {
  const replies = [
    { body: JSON.stringify({ error: "turnstile" }), status: 400 },
    { body: JSON.stringify({ status: "check_email" }) },
    { body: JSON.stringify({ error: "bad_code" }), status: 400 },
    { body: JSON.stringify({ error: "too_many_tries" }), status: 429 },
    { body: JSON.stringify({ status: "signed_in", me: ME }) },
    { body: JSON.stringify({ status: "signed_out" }) },
  ];
  await withApi(n => replies[n - 1], async (base, seen) => {
    const inits = [];
    const c = loadUI({ gcApi: base, turnstileSiteKey: "site" }, (u, init) => { inits.push(init); return fetch(u, init); }), t = c.__t, note = () => c.el("c-gc-note").textContent;
    c.el("c-gc-email").value = " me@example.com ";
    await t.gcStart();
    assert.equal(note(), "The bot check failed. Try again."); assert.equal(t.GC.step, "email");
    await t.gcStart();
    assert.equal(c.tsCalls[0].action, "login");
    assert.deepEqual(seen[1].body, { email: "me@example.com", turnstile: "ts-token" }); assert.equal(seen[1].url, "/v1/auth/start");
    assert.equal(t.GC.step, "code"); assert.equal(t.GC.email, "me@example.com");
    t.INTAKE.provider = "gadgetcraft"; const codeView = t.viewIntake(); t.INTAKE.provider = "anthropic";
    assert.match(codeView, /id="c-gc-code"/); assert.doesNotMatch(codeView, /inputmode="numeric"/);
    assert.match(codeView, /id="c-gc-code"[^>]*inputmode="text"[^>]*autocapitalize="characters"[^>]*autocomplete="one-time-code"[^>]*spellcheck="false"/);
    c.el("c-gc-code").value = "ABCD-EFGH"; c.el("c-gc-stay").checked = true;
    await t.gcConfirm();
    assert.equal(note(), "That code is wrong or has expired.");
    await t.gcConfirm();
    assert.equal(note(), "Too many wrong codes. Wait an hour, or ask for a new code from another network.");
    assert.equal(t.GC.me, null);
    await t.gcConfirm();
    assert.equal(seen[4].url, "/v1/auth/confirm"); assert.deepEqual(seen[4].body, { email: "me@example.com", code: "ABCD-EFGH", stay: true });
    assert.equal(t.GC.me.email, ME.email);
    t.Key.set({ provider: "gadgetcraft" });
    await t.gcSignOut();
    assert.equal(seen[5].url, "/v1/auth/logout"); assert.equal(t.GC.me, null); assert.equal(t.Key.get(), null); assert.equal(t.GC.step, "email");
    assert.ok(inits.every(i => i.credentials === "include"));
  });
});

test("Use GadgetCraft sets the provider and runs the quick check", async () => {
  await withApi(OK, async (base, seen) => {
    const c = loadUI({ gcApi: base }), t = c.__t;
    t.GC.me = ME;
    await t.useGadgetCraft();
    assert.equal(t.Key.get().provider, "gadgetcraft"); assert.ok(c.SAMPLE);
    assert.equal(seen[0].url, "/v1/web/messages"); assert.equal(seen[0].body.max_tokens, 200); assert.equal(seen[0].body.tier, "quick");
  });
  await withApi({ status: 402, body: JSON.stringify({ error: { type: "needs_plan" } }) }, async base => {
    const c = loadUI({ gcApi: base }), t = c.__t;
    t.Key.set({ provider: "anthropic", key: "test-not-a-key" });
    await t.useGadgetCraft();
    assert.equal(t.Key.get().provider, "anthropic", "the previous key comes back");
    assert.equal(c.el("c-key-note").textContent, "copy:needs_plan");
  });
});

test("privacy page mentions GadgetCraft credits and links its policy", () => {
  const h = fs.readFileSync(new URL("../public/privacy.html", import.meta.url), "utf8");
  assert.match(h, /<h2>If you use GadgetCraft credits<\/h2>/);
  assert.match(h, /href="https:\/\/gadgetcraft\.cloud\/privacy"/);
  assert.match(h, /emailed code/); assert.match(h, /sign-in email, plan and credit use/);
  assert.match(h, /no accounts, no sign-in, and no email collected/i, "the no-account text stays, qualified");
});

test("privacy page says where dictation on GadgetCraft credits goes", () => {
  const text = fs.readFileSync(new URL("../public/privacy.html", import.meta.url), "utf8").replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
  assert.match(text, /Your recorded answers, if you dictate, go from your browser to GadgetCraft, which passes them to Whisper, a speech-to-text model run by Cloudflare, and doesn't store them\./);
  assert.match(text, /even if you also added a speech key/);
  assert.match(text, /logs note, against your account, when each recording was sent, its length and size and what it cost, but not the recording or its text/);
  assert.match(text, /server logs of each request to GadgetCraft \(the time, your IP address, approximate location and browser details\), deleted after 7 days/);
  assert.match(text, /If you use GadgetCraft credits, your interview text and recorded answers pass through GadgetCraft to the AI, and aren't stored\./);
  assert.match(text, /unless you use GadgetCraft credits, as explained below/);
  assert.match(text, /set Speech recognition to Browser/);
  assert.match(text, /Without a speech key or GadgetCraft credits, Chrome and Edge use their built-in speech recognition/);
  assert.doesNotMatch(text, /Without a speech key, Chrome and Edge/);
});

test("privacy page is true with and without a GadgetCraft sign-in", () => {
  const h = fs.readFileSync(new URL("../public/privacy.html", import.meta.url), "utf8");
  const text = h.replace(/<[^>]+>/g, "");
  // each no-account claim survives only with a qualifier in the same sentence or list item
  for (const [claim, qual] of [
    [/GadgetCraft stores nothing about you/, /Unless you sign in to GadgetCraft \(for credits, saved keys or synced history\), GadgetCraft stores nothing about you/],
    [/Your keys and this content never pass through GadgetCraft's server\./, null],
    [/no accounts, no sign-in, and no email collected/i, /Unless you sign in to GadgetCraft: no accounts, no sign-in, and no email collected/],
    [/no cookies set by this app\./, null],
    [/We don't sell or share data, because we don't have any\./, null],
    [/There is nothing on GadgetCraft's side to delete\./, null],
  ]) {
    if (qual) assert.match(text, qual); else assert.doesNotMatch(text, claim, String(claim));
  }
  assert.match(text, /unless you choose GadgetCraft credits/);
  assert.match(text, /cookie/); assert.match(text, /Stay signed in/); assert.match(text, /hashed/); assert.match(text, /cleared after about a day/);
  assert.match(text, /Delete your account at gadgetcraft\.cloud\/account|delete your account at gadgetcraft\.cloud\/account/);
  assert.match(text, /Last updated 2026-12-16/);
  assert.match(text, /encrypts them with a passphrase only you know/); assert.match(text, /can't read them/);
  assert.match(text, /doesn't store it/, "the pass-through line stays");
});

test("Stop using GadgetCraft appears only while it is in use, and uses the Forget key action (no sign-out)", () => {
  const c = loadUI({ gcApi: "https://api.example" }), t = c.__t;
  t.INTAKE.provider = "gadgetcraft"; t.GC.me = ME;
  assert.ok(!t.viewIntake().includes("Stop using GadgetCraft"));
  t.Key.set({ provider: "gadgetcraft" });
  assert.match(t.viewIntake(), /<button [^>]*data-act="c-key-clear"[^>]*>Stop using GadgetCraft<\/button>/);
  t.GC.me = { ...ME, tier: null };
  assert.ok(!t.viewIntake().includes("Stop using GadgetCraft"), "not without a plan");
});

test("gcMe: only a 401 is signed out; a network error at boot keeps the key unused and unknown", async () => {
  // network error
  const c = loadUI({ gcApi: "https://api.example" }, async () => { throw new TypeError("network down"); }), t = c.__t;
  assert.equal(await t.gcMe(), "unknown");
  t.Key.set({ provider: "gadgetcraft" });
  await t.cloudBoot();
  assert.equal(t.Key.get().provider, "gadgetcraft", "kept"); assert.equal(c.SAMPLE, null, "not used"); assert.equal(t.GC.known, false);
  // a 500 is not signed out either
  await withApi({ status: 500, body: "{}" }, async base => assert.equal(await loadUI({ gcApi: base }).__t.gcMe(), "unknown"));
  // a 401 clears it
  await withApi({ status: 401, body: JSON.stringify({ error: "signed_out" }) }, async base => {
    const d = loadUI({ gcApi: base }); d.__t.Key.set({ provider: "gadgetcraft" });
    await d.__t.cloudBoot();
    assert.equal(d.__t.Key.get(), null); assert.equal(d.__t.GC.known, true);
  });
});

test("a double click on Email me a code sends one request, and the button is disabled while busy", async () => {
  await withApi({ body: JSON.stringify({ status: "check_email" }) }, async (base, seen) => {
    const c = loadUI({ gcApi: base, turnstileSiteKey: "site" }), t = c.__t;
    t.INTAKE.provider = "gadgetcraft"; t.GC.known = true;
    c.el("c-gc-email").value = "me@example.com";
    let html = "";
    c.render = () => { html = t.viewIntake(); };
    vm.runInContext("render = globalThis.render", c);
    const a = t.gcStart(), b = t.gcStart();
    assert.match(html, /data-act="c-gc-start" disabled/);
    await Promise.all([a, b]);
    assert.equal(seen.length, 1);
    assert.equal(t.GC.busy, false); assert.equal(t.GC.step, "code");
  });
});

test("a 401 or 402 mid-interview resets the signed-in state; a successful send marks credits stale", async () => {
  for (const [status, body, code, step] of [
    [401, { error: "signed_out" }, "signed_out", "email"],
    [402, { type: "error", error: { type: "needs_plan", message: "x" } }, "needs_plan", "code"],
  ]) {
    await withApi({ status, body: JSON.stringify(body) }, async base => {
      const c = loadCloud({ gcApi: base }), GC = c.__t.GC;
      c.__t.Key.set({ provider: "gadgetcraft" });
      Object.assign(GC, { me: { email: "me@example.com", tier: "pro" }, known: true, step: "code" });
      await assert.rejects(c.__t.cloudSend("hi"), e => e.code === code);
      assert.equal(GC.me, null); assert.equal(GC.known, false); assert.equal(GC.step, step);
    });
  }
  await withApi(OK, async base => {
    const c = loadCloud({ gcApi: base }), GC = c.__t.GC;
    c.__t.Key.set({ provider: "gadgetcraft" });
    Object.assign(GC, { me: { email: "me@example.com", tier: "pro" }, known: true });
    assert.equal(await c.__t.cloudSend("hi"), "ok");
    assert.equal(GC.known, false); assert.equal(GC.me.email, "me@example.com", "the cached account stays until the re-check");
  });
  // an ordinary provider's failure leaves the account state alone
  const c = loadCloud({}, async () => ({ ok: false, status: 401, json: async () => ({}) }));
  c.__t.Key.set({ provider: "anthropic", key: "test-not-a-key" });
  Object.assign(c.__t.GC, { me: { email: "x" }, known: true });
  await assert.rejects(c.__t.cloudSend("hi"), e => e.code === "bad_key");
  assert.ok(c.__t.GC.me && c.__t.GC.known);
});

// ---- the account's gadgetcraft_provider switch ----
const OFF = "GadgetCraft credits aren't available right now.";

test("signed in with a plan but the provider flag off: no Use GadgetCraft button, says not available", () => {
  const c = loadUI({ gcApi: "https://api.example" });
  c.__t.INTAKE.provider = "gadgetcraft";
  for (const features of [{}, { gadgetcraft_provider: false }, undefined]) {
    c.__t.GC.me = { ...ME, features };
    const h = c.__t.viewIntake();
    assert.ok(h.includes("Signed in as a&lt;b&gt;@example.com"));
    assert.ok(h.includes(OFF.replace("'", "&#39;")));
    assert.ok(!h.includes("Use GadgetCraft"));
    assert.ok(!h.includes("credits left this month"));
    assert.ok(h.includes("Sign out"));
    assert.match(h, /<a [^>]*href="https:\/\/gadgetcraft\.cloud\/account"[^>]*>Manage plan<\/a>/);
  }
});

test("a tab using GadgetCraft stops using it at load when the flag is off", async () => {
  await withApi({ body: JSON.stringify({ ...ME, features: { gadgetcraft_provider: false } }) }, async base => {
    const c = loadUI({ gcApi: base });
    c.__t.Key.set({ provider: "gadgetcraft" });
    await c.__t.cloudBoot();
    assert.equal(c.__t.Key.get(), null);
    assert.equal(c.SAMPLE, null);
    assert.equal(c.CFG.aiName, "the AI");
  });
});

test("flag on: Use GadgetCraft shown as before", () => {
  const c = loadUI({ gcApi: "https://api.example" });
  c.__t.INTAKE.provider = "gadgetcraft"; c.__t.GC.me = ME;
  const h = c.__t.viewIntake();
  assert.ok(h.includes("Use GadgetCraft"));
  assert.ok(!h.includes(OFF.replace("'", "&#39;")));
});

test("a real /v1/me with the switch off clears a GadgetCraft key on the Your job tab", () => {
  const c = loadUI({ gcApi: "https://api.example" });
  c.__t.Key.set({ provider: "gadgetcraft" }); c.SAMPLE = { send() {} }; c.CFG.aiName = "Claude"; c.view = "intake";
  vm.runInContext("gcSetMe", c)({ ...ME, features: { gadgetcraft_provider: false } });
  assert.equal(c.__t.Key.get(), null);
  assert.equal(c.SAMPLE, null);
  assert.equal(c.CFG.aiName, "the AI");
  c.__t.INTAKE.provider = "anthropic";
  assert.match(c.__t.viewIntake(), /value="anthropic" selected/);
});

test("the switch going off mid-interview leaves the running interview alone; unknown /v1/me changes nothing", () => {
  const c = loadUI({ gcApi: "https://api.example" });
  const sample = { send() {} };
  c.__t.Key.set({ provider: "gadgetcraft" }); c.SAMPLE = sample; c.view = "interview";
  vm.runInContext("gcSetMe", c)({ ...ME, features: { gadgetcraft_provider: false } });
  assert.equal(c.__t.Key.get().provider, "gadgetcraft");
  assert.equal(c.SAMPLE, sample);
  c.view = "intake";
  vm.runInContext("gcSetMe", c)(vm.runInContext("GC_UNKNOWN", c));
  assert.equal(c.__t.Key.get().provider, "gadgetcraft");
});

test("switch off with GadgetCraft still in use shows Stop using GadgetCraft", () => {
  const c = loadUI({ gcApi: "https://api.example" });
  c.__t.INTAKE.provider = "gadgetcraft"; c.__t.Key.set({ provider: "gadgetcraft" });
  c.__t.GC.me = { ...ME, features: { gadgetcraft_provider: false } };
  assert.match(c.__t.viewIntake(), /data-act="c-key-clear"[^>]*>Stop using GadgetCraft/);
});

// ---- the server's provider_off refusal ----
const PROVIDER_OFF = { type: "error", error: { type: "provider_off", message: "Interview Rack: GadgetCraft credits aren't available right now" } };

test("a 503 provider_off maps to provider_off for GadgetCraft only", () => {
  const e = loadCloud().__t.errFromStatus;
  assert.equal(e(503, PROVIDER_OFF, { account: true }), "provider_off");
  assert.equal(e(503, PROVIDER_OFF), "upstream_error", "another provider's 503 is unchanged");
  assert.equal(e(503, {}, { account: true }), "upstream_error");
});

test("provider_off: cloudSend throws it, asks for a re-check, keeps the sign-in and the key; errCopy words it", async () => {
  const run = vm.createContext({ AIC: () => "Claude", AI: () => "Claude", setInterval() {}, setTimeout() {}, document: { addEventListener() {} }, addEventListener() {} });
  vm.runInContext(fs.readFileSync(new URL("../public/run.js", import.meta.url), "utf8") + "\n;globalThis.__e = errCopy;", run);
  await withApi({ status: 503, body: JSON.stringify(PROVIDER_OFF) }, async base => {
    const c = loadCloud({ gcApi: base }), GC = c.__t.GC;
    c.__t.Key.set({ provider: "gadgetcraft" });
    Object.assign(GC, { me: { email: "me@example.com", tier: "pro" }, known: true, step: "code" });
    await assert.rejects(c.__t.cloudSend("hi"), e => {
      assert.equal(e.code, "provider_off"); assert.equal(e.account, true);
      assert.equal(run.__e(e), "GadgetCraft credits aren't available right now. Use your own AI key on the Your job tab.");
      return true;
    });
    assert.equal(GC.known, false, "the card re-checks /v1/me");
    assert.equal(GC.me.email, "me@example.com"); assert.equal(GC.step, "code");
    assert.equal(c.__t.Key.get().provider, "gadgetcraft", "a running interview keeps its key");
  });
});

test("Use GadgetCraft does nothing but explain when a real /v1/me says the switch is off", async () => {
  await withApi(OK, async (base, seen) => {
    const c = loadUI({ gcApi: base }), t = c.__t;
    t.Key.set({ provider: "anthropic", key: "test-not-a-key" });
    t.GC.me = { ...ME, features: { gadgetcraft_provider: false } };
    await t.useGadgetCraft();
    assert.equal(seen.length, 0, "no request");
    assert.equal(t.Key.get().provider, "anthropic");
    assert.equal(c.el("c-key-note").textContent, OFF);
  });
});

test("your own Anthropic key defaults to Haiku for both models; a typed main model still wins", async () => {
  const c = loadCloud({});
  assert.equal(c.__t.PROVIDERS.anthropic.main, "claude-haiku-5-5");
  assert.equal(c.__t.PROVIDERS.anthropic.quick, "claude-haiku-5-5");
  const seen = [];
  const f = async (url, init) => { seen.push(JSON.parse(init.body)); return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }] }), { status: 200 }); };
  const d = loadCloud({}, f);
  d.__t.Key.set({ provider: "anthropic", key: "test-not-a-key" });
  await vm.runInContext("cloudSend('hi')", d);
  d.__t.Key.set({ provider: "anthropic", key: "test-not-a-key", model: "claude-sonnet-5-5" });
  await vm.runInContext("cloudSend('hi')", d);
  assert.deepEqual(seen.map(b => b.model), ["claude-haiku-5-5", "claude-sonnet-5-5"]);
});

test("the Main model hint offers Sonnet for an Anthropic key only", () => {
  const c = loadUI({});
  c.__t.INTAKE.provider = "anthropic";
  assert.ok(c.__t.viewIntake().includes("For sharper feedback, try claude-sonnet-5-5"));
  c.__t.INTAKE.provider = "openrouter";
  assert.ok(!c.__t.viewIntake().includes("claude-sonnet-5-5"));
});

test("Sonnet typed as the main model leaves an Anthropic key's quick model on Haiku", async () => {
  const seen = [];
  const f = async (url, init) => { seen.push(JSON.parse(init.body)); return new Response(JSON.stringify({ content: [{ type: "text", text: "ok" }] }), { status: 200 }); };
  const d = loadCloud({}, f);
  d.__t.Key.set({ provider: "anthropic", key: "test-not-a-key", model: "claude-sonnet-5-5" });
  await vm.runInContext("cloudSend('hi', {modelTier: 'quick'})", d);
  d.__t.Key.set({ provider: "anthropic", key: "test-not-a-key", model: "claude-sonnet-5-5", quick: "claude-opus-5-5" });
  await vm.runInContext("cloudSend('hi', {modelTier: 'quick'})", d);
  assert.deepEqual(seen.map(b => b.model), ["claude-haiku-5-5", "claude-opus-5-5"]);
});
test("OpenRouter with a blank quick model still uses its main model", async () => {
  const seen = [];
  const f = async (url, init) => { seen.push(JSON.parse(init.body)); return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 }); };
  const d = loadCloud({}, f);
  d.__t.Key.set({ provider: "openrouter", key: "test-not-a-key", model: "vendor/big" });
  await vm.runInContext("cloudSend('hi', {modelTier: 'quick'})", d);
  assert.equal(seen[0].model, "vendor/big");
});
