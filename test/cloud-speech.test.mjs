// Cloud build speech key: kept only in this tab, sent only to the visitor's speech provider, and allowed by the CSP.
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
// Runs public/cloud.js in a bare context with just the globals it touches here.
function loadCloud(cfg = {}) {
  const ctx = { sessionStorage: memStore(), localStorage: memStore(), CFG: { ...cfg }, JOBS: [], STT_SEND: null,
    sttServer: async () => "server", updateMic() {}, banner() {}, document: { addEventListener() {} },
    fetch, FormData, Blob, JSON, String, Object, console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL("../public/cloud.js", import.meta.url), "utf8") +
    "\n;globalThis.__t = {SpeechKey, Local, cloudSTT, useSpeechKey, SKEY_SLOT, SPEECH};", ctx);
  return ctx;
}

test("speech key lives in this tab only, survives Remember, and is erased by wipe", () => {
  const c = loadCloud(), t = c.__t;
  t.SpeechKey.set({ provider: "groq", key: "test-not-a-key" });
  assert.equal(t.SpeechKey.get().provider, "groq");
  t.Local.setRemember(true);
  assert.equal(c.localStorage.getItem(t.SKEY_SLOT), null, "never copied to the device");
  for (let i = 0; i < c.localStorage.length; i++) assert.ok(!c.localStorage.getItem(c.localStorage.key(i)).includes("test-not-a-key"));
  t.Local.wipe();
  assert.equal(t.SpeechKey.get(), null);
});

test("useSpeechKey turns recording mode on and off", () => {
  const c = loadCloud(), t = c.__t;
  t.useSpeechKey(true); assert.equal(c.CFG.stt, true); assert.equal(c.STT_SEND, t.cloudSTT);
  t.useSpeechKey(false); assert.equal(c.CFG.stt, false); assert.equal(c.STT_SEND, c.sttServer);
});

test("cloudSTT posts the recording to the provider with the visitor's key and returns the text", async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const chunks = []; req.on("data", d => chunks.push(d));
    req.on("end", () => {
      seen.push({ url: req.url, auth: req.headers.authorization, xi: req.headers["xi-api-key"], type: req.headers["content-type"], body: Buffer.concat(chunks).toString("latin1") });
      const bad = req.headers.authorization !== "Bearer test-not-a-key" && req.headers["xi-api-key"] !== "test-not-a-key";
      res.writeHead(bad ? 401 : 200, { "content-type": "application/json" });
      res.end(JSON.stringify(bad ? { error: { message: "bad key" } } : { text: " I would check BGP state first. " }));
    });
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}/v1`;
  try {
    for (const provider of ["groq", "openai", "elevenlabs"]) {
      const c = loadCloud({ sttBase: base }), t = c.__t;
      c.JOBS = [{ title: "Network Engineer" }];
      t.SpeechKey.set({ provider, key: "test-not-a-key" });
      const text = await t.cloudSTT(new Blob([new Uint8Array(4000)], { type: "audio/ogg;codecs=opus" }));
      assert.equal(text.trim(), "I would check BGP state first.");
      const s = seen.at(-1);
      assert.match(s.type, /^multipart\/form-data/);
      assert.match(s.body, /filename="answer\.ogg"/);
      if (provider === "elevenlabs") {
        assert.equal(s.url, "/v1/speech-to-text");
        assert.equal(s.xi, "test-not-a-key"); assert.equal(s.auth, undefined);
        assert.match(s.body, /name="model_id"\r\n\r\nscribe_v3/);
        assert.match(s.body, /name="language_code"\r\n\r\nen/);
        assert.match(s.body, /name="tag_audio_events"\r\n\r\nfalse/);
      } else {
        assert.equal(s.url, "/v1/audio/transcriptions");
        assert.equal(s.auth, "Bearer test-not-a-key"); assert.equal(s.xi, undefined);
        assert.match(s.body, provider === "groq" ? /whisper-large-v3-turbo/ : /name="model"\r\n\r\nwhisper-1/);
        assert.match(s.body, /Network Engineer role/);
      }
    }
    const c = loadCloud({ sttBase: base });
    c.__t.SpeechKey.set({ provider: "groq", key: "wrong" });
    await assert.rejects(c.__t.cloudSTT(new Blob([new Uint8Array(4000)], { type: "audio/webm" })), e => /speech key was rejected/.test(e.message));
    const none = loadCloud();
    await assert.rejects(none.__t.cloudSTT(new Blob(["x"])), e => /Add a speech key/.test(e.message));
  } finally { srv.close(); }
});

test("an ElevenLabs key limited to some endpoints is recognised, a bad one is not", () => {
  const E = loadCloud().__t.SPEECH.elevenlabs;
  assert.ok(E.scoped({ detail: { status: "missing_permissions", message: "The API key you used is missing the permission models_read" } }));
  assert.ok(!E.scoped({ detail: { status: "invalid_api_key" } }));
  assert.ok(!loadCloud().__t.SPEECH.groq.scoped);
});

test("CSP allows the speech providers; STT_BASE is added only when set", async () => {
  const env = { ASSETS: { fetch: async () => new Response("ok") } };
  const csp = r => r.headers.get("content-security-policy").split("; ").find(d => d.startsWith("connect-src"));
  const plain = csp(await worker.fetch(new Request("https://x.example/"), env));
  for (const o of ["https://api.groq.com", "https://api.openai.com", "https://api.elevenlabs.io", "https://api.anthropic.com", "https://openrouter.ai"]) assert.ok(plain.includes(o), o);
  assert.ok(!plain.includes("127.0.0.1"));
  const cfg = await (await worker.fetch(new Request("https://x.example/api/config"), env)).json();
  assert.equal(cfg.sttBase, undefined);
  const dev = csp(await worker.fetch(new Request("https://x.example/"), { ...env, STT_BASE: "http://127.0.0.1:18501/v1" }));
  assert.ok(dev.includes("http://127.0.0.1:18501"));
});
