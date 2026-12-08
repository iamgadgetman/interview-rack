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
    "\n;globalThis.__t = {Key, PROVIDERS, cloudSend, errFromStatus};", ctx);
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
