// A reply that hits its token limit (Anthropic stop_reason "max_tokens", OpenAI-style
// finish_reason "length") is cut off: half a JSON object, or nothing when a thinking
// model spent the budget thinking. It is reported as "truncated", not as an
// unreadable reply that a retry would just cut off again.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const src = f => fs.readFileSync(new URL("../public/" + f, import.meta.url), "utf8");
function memStore() {
  const m = new Map();
  return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() };
}
function loadCloud(reply) {
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push(JSON.parse(init.body)); return new Response(JSON.stringify(reply), { status: 200 }); };
  const ctx = { sessionStorage: memStore(), localStorage: memStore(), CFG: { gcApi: "https://api.example" }, JOBS: [], STT_SEND: null, TTS_FETCH: null,
    sttServer: async () => "server", ttsServer: async () => "server", updateMic() {}, renderControls() {}, banner() {}, document: { addEventListener() {} },
    fetch: fetchImpl, FormData, Blob, JSON, String, Object, console };
  vm.createContext(ctx);
  vm.runInContext(src("cloud.js") + "\n;globalThis.__t = {Key, cloudSend};", ctx);
  ctx.seen = seen;
  return ctx;
}
const send = (c, key) => { c.__t.Key.set(key); return vm.runInContext("cloudSend('hi')", c); };
const ANTH = { provider: "anthropic", key: "test-not-a-key" };
const OR = { provider: "openrouter", key: "test-not-a-key", model: "vendor/m" };
const GC = { provider: "gadgetcraft" };

test("an Anthropic reply stopped at max_tokens is truncated, even with some text", async () => {
  const c = loadCloud({ content: [{ type: "text", text: '{"score": 4, "notes": "Good ans' }], stop_reason: "max_tokens" });
  await assert.rejects(send(c, ANTH), e => e.code === "truncated");
});
test("an Anthropic reply stopped at max_tokens with no text (all thinking) is truncated, not empty", async () => {
  const c = loadCloud({ content: [{ type: "thinking", thinking: "..." }], stop_reason: "max_tokens" });
  await assert.rejects(send(c, ANTH), e => e.code === "truncated");
});
test("an OpenRouter reply with finish_reason length is truncated", async () => {
  const c = loadCloud({ choices: [{ message: { content: '{"a":' }, finish_reason: "length" }] });
  await assert.rejects(send(c, OR), e => e.code === "truncated");
});
test("a GadgetCraft reply stopped at max_tokens is truncated, and marked as the account's", async () => {
  const c = loadCloud({ content: [{ type: "text", text: "{" }], stop_reason: "max_tokens" });
  await assert.rejects(send(c, GC), e => e.code === "truncated" && e.account === true);
});
test("a finished reply still comes through", async () => {
  assert.equal(await send(loadCloud({ content: [{ type: "text", text: "ok" }], stop_reason: "end_turn" }), ANTH), "ok");
  assert.equal(await send(loadCloud({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] }), OR), "ok");
});

test("the self-hosted build passes the call's token budget to the server", async () => {
  const sent = [];
  const ctx = { console, JSON, Object, Array, Math, Date, String, Number, Promise, setTimeout, clearTimeout,
    window: {}, document: {}, navigator: {}, localStorage: { getItem: () => null, setItem() {} },
    fetch: async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: true, json: async () => ({ text: "ok" }) }; } };
  vm.createContext(ctx);
  vm.runInContext(src("data.js") + "\n" + src("core.js") + "\n;globalThis.__send = serverSend;", ctx);
  await ctx.__send("p", { maxTokens: 8000 });
  await ctx.__send("p", { modelTier: "quick" });
  assert.equal(sent[0].max_tokens, 8000);
  assert.equal(sent[1].max_tokens, undefined, "no budget: the server's default");
});

test("errCopy says a cut-off reply was cut off, with what to try", () => {
  const ctx = { console, JSON, Object, Array, Math, Date, String, Number, Promise, setTimeout, clearTimeout, Blob,
    setInterval: () => 1, window: { MediaRecorder: function () {} }, navigator: { mediaDevices: {} },
    document: { querySelector: () => null, querySelectorAll: () => [], contains: () => true, activeElement: null },
    localStorage: { getItem: () => null, setItem() {} }, fetch: async () => ({ ok: true }) };
  ctx.MediaRecorder = ctx.window.MediaRecorder;
  vm.createContext(ctx);
  vm.runInContext(src("data.js") + "\n" + src("core.js") + "\n" + src("ui.js") + "\n" + src("run.js") + "\n;globalThis.__e = errCopy; globalThis.__cfg = CFG;", ctx);
  ctx.__cfg.mode = "cloud";
  assert.match(ctx.__e({ code: "truncated" }), /cut off/);
  assert.match(ctx.__e({ code: "truncated" }), /different model on the Your job tab/);
  assert.match(ctx.__e({ code: "truncated", account: true }), /cut off/);
  assert.doesNotMatch(ctx.__e({ code: "truncated", account: true }), /different model/, "plan credits have no model to change");
  ctx.__cfg.mode = "self";
  assert.match(ctx.__e({ code: "truncated" }), /LLM_MAX_TOKENS/);
});
