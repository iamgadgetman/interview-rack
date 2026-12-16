"use strict";
// Runs server.js against a fake upstream for each provider and checks the request it sends and the reply it returns.
// npm test   (or: node --test)
const { test } = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const { spawn } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

function fakeUpstream(reply) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = ""; req.on("data", c => b += c);
    req.on("end", () => { seen.push({ url: req.url, headers: req.headers, body: JSON.parse(b || "{}") });
      const [code, body] = reply(req); res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); });
  });
  return new Promise(r => srv.listen(0, "127.0.0.1", () => r({ srv, seen, url: `http://127.0.0.1:${srv.address().port}` })));
}
async function startApp(env) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const data = fs.mkdtempSync(path.join(os.tmpdir(), "irack-"));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(LLM_|ANTHROPIC_|CLAUDE_|AUTH_|ALLOW_FROM|GOALS_)/.test(k)));
  const p = spawn(process.execPath, [path.join(__dirname, "..", "server.js")], { env: { ...clean, PORT: String(port), DATA_DIR: data, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let err = ""; p.stderr.on("data", c => err += c);
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`http://127.0.0.1:${port}/healthz`); if (r.ok) break; } catch (e) {}
    if (p.exitCode !== null) throw new Error("server exited: " + err);
    await new Promise(r => setTimeout(r, 100));
  }
  return { base: `http://127.0.0.1:${port}`, stop: () => { p.kill(); fs.rmSync(data, { recursive: true, force: true }); } };
}
const ask = (base, tier) => fetch(base + "/api/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "hello", tier }) });

test("anthropic: messages API, key header, model tiers", async () => {
  const up = await fakeUpstream(() => [200, { content: [{ type: "text", text: '{"ok":1}' }] }]);
  const app = await startApp({ LLM_PROVIDER: "anthropic", LLM_API_KEY: "k-test", LLM_BASE_URL: up.url, LLM_MODEL: "big", LLM_MODEL_QUICK: "small" });
  try {
    const cfg = await (await fetch(app.base + "/api/config")).json();
    assert.deepStrictEqual([cfg.ai, cfg.provider, cfg.aiName], [true, "anthropic", "Claude"]);
    assert.strictEqual((await (await ask(app.base)).json()).text, '{"ok":1}');
    await ask(app.base, "quick");
    assert.strictEqual(up.seen[0].url, "/v1/messages");
    assert.strictEqual(up.seen[0].headers["x-api-key"], "k-test");
    assert.deepStrictEqual(up.seen.map(s => s.body.model), ["big", "small"]);
  } finally { app.stop(); up.srv.close(); }
});

test("anthropic: with no model set, both tiers default to Haiku", async () => {
  const up = await fakeUpstream(() => [200, { content: [{ type: "text", text: "ok" }] }]);
  const app = await startApp({ LLM_PROVIDER: "anthropic", LLM_API_KEY: "k-test", LLM_BASE_URL: up.url });
  try {
    await ask(app.base); await ask(app.base, "quick");
    assert.deepStrictEqual(up.seen.map(s => s.body.model), ["claude-haiku-5-5", "claude-haiku-5-5"]);
  } finally { app.stop(); up.srv.close(); }
});

test("anthropic: legacy ANTHROPIC_API_KEY / CLAUDE_MODEL still work, /api/claude still answers", async () => {
  const up = await fakeUpstream(() => [200, { content: [{ type: "text", text: "hi" }] }]);
  const app = await startApp({ ANTHROPIC_API_KEY: "legacy", ANTHROPIC_BASE_URL: up.url, CLAUDE_MODEL: "old-model" });
  try {
    const r = await fetch(app.base + "/api/claude", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "x" }) });
    assert.strictEqual((await r.json()).text, "hi");
    assert.strictEqual(up.seen[0].headers["x-api-key"], "legacy");
    assert.strictEqual(up.seen[0].body.model, "old-model");
  } finally { app.stop(); up.srv.close(); }
});

test("openai-compatible: chat completions, no key needed, think tags stripped, quick falls back to main model", async () => {
  const up = await fakeUpstream(() => [200, { choices: [{ message: { content: "<think>hmm</think>\n{\"a\":2}" } }] }]);
  const app = await startApp({ LLM_PROVIDER: "openai", LLM_BASE_URL: up.url + "/v1", LLM_MODEL: "qwen3:14b" });
  try {
    const cfg = await (await fetch(app.base + "/api/config")).json();
    assert.deepStrictEqual([cfg.ai, cfg.provider, cfg.aiName], [true, "openai", "the AI"]);
    assert.strictEqual((await (await ask(app.base, "quick")).json()).text, '{"a":2}');
    assert.strictEqual(up.seen[0].url, "/v1/chat/completions");
    assert.strictEqual(up.seen[0].headers.authorization, undefined);
    assert.strictEqual(up.seen[0].body.model, "qwen3:14b");
    assert.deepStrictEqual(up.seen[0].body.messages, [{ role: "user", content: "hello" }]);
  } finally { app.stop(); up.srv.close(); }
});

test("openai-compatible: bearer key sent; upstream 429 and 401 map to app error codes", async () => {
  let code = 429;
  const up = await fakeUpstream(() => [code, { error: "nope" }]);
  const app = await startApp({ LLM_PROVIDER: "openai", LLM_BASE_URL: up.url, LLM_API_KEY: "sk-x", LLM_MODEL: "m" });
  try {
    let r = await ask(app.base);
    assert.strictEqual(r.status, 429); assert.strictEqual((await r.json()).error.code, "rate_limited");
    assert.strictEqual(up.seen[0].headers.authorization, "Bearer sk-x");
    code = 401; r = await ask(app.base);
    assert.strictEqual((await r.json()).error.code, "sampling_disabled");
  } finally { app.stop(); up.srv.close(); }
});

test("no provider configured: config says ai off, calls get 503", async () => {
  const app = await startApp({});
  try {
    assert.strictEqual((await (await fetch(app.base + "/api/config")).json()).ai, false);
    const r = await ask(app.base); assert.strictEqual(r.status, 503);
  } finally { app.stop(); }
});

test("anthropic: a reply stopped at max_tokens is 502 truncated", async () => {
  const up = await fakeUpstream(() => [200, { content: [{ type: "text", text: '{"a":' }], stop_reason: "max_tokens" }]);
  const app = await startApp({ LLM_PROVIDER: "anthropic", LLM_API_KEY: "k-test", LLM_BASE_URL: up.url });
  try {
    const r = await ask(app.base);
    assert.strictEqual(r.status, 502);
    assert.strictEqual((await r.json()).error.code, "truncated");
  } finally { app.stop(); up.srv.close(); }
});

test("openai-compatible: finish_reason length is 502 truncated", async () => {
  const up = await fakeUpstream(() => [200, { choices: [{ message: { content: "{" }, finish_reason: "length" }] }]);
  const app = await startApp({ LLM_PROVIDER: "openai", LLM_BASE_URL: up.url, LLM_MODEL: "m" });
  try {
    const r = await ask(app.base);
    assert.strictEqual(r.status, 502);
    assert.strictEqual((await r.json()).error.code, "truncated");
  } finally { app.stop(); up.srv.close(); }
});

test("the server honours a call's max_tokens up to 8000 (or LLM_MAX_TOKENS when higher)", async () => {
  const up = await fakeUpstream(() => [200, { content: [{ type: "text", text: "ok" }] }]);
  const app = await startApp({ LLM_PROVIDER: "anthropic", LLM_API_KEY: "k-test", LLM_BASE_URL: up.url });
  const askMax = (max_tokens) => fetch(app.base + "/api/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "x", max_tokens }) });
  try {
    await askMax(undefined); await askMax(8000); await askMax(99999); await askMax("lots"); await askMax(-5);
    assert.deepStrictEqual(up.seen.map(s => s.body.max_tokens), [2500, 8000, 8000, 2500, 2500]);
  } finally { app.stop(); up.srv.close(); }
  const up2 = await fakeUpstream(() => [200, { content: [{ type: "text", text: "ok" }] }]);
  const app2 = await startApp({ LLM_PROVIDER: "anthropic", LLM_API_KEY: "k-test", LLM_BASE_URL: up2.url, LLM_MAX_TOKENS: "12000" });
  try {
    await fetch(app2.base + "/api/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "x", max_tokens: 12000 }) });
    await fetch(app2.base + "/api/ai", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "x" }) });
    assert.deepStrictEqual(up2.seen.map(s => s.body.max_tokens), [12000, 12000]);
  } finally { app2.stop(); up2.srv.close(); }
});

test("bundled example job pack loads", async () => {
  const app = await startApp({});
  try {
    const { jobs } = await (await fetch(app.base + "/api/jobs")).json();
    assert.ok(jobs.some(j => j.id === "example-campus-ne"), "example pack missing: " + JSON.stringify(jobs.map(j => j.id)));
  } finally { app.stop(); }
});
