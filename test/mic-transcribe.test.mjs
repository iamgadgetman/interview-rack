// A failed transcription keeps the recording for a retry (core.js MIC), and the cloud build
// sends recordings through GadgetCraft when the visitor's AI is GadgetCraft (cloud.js).
import test from "node:test";
import assert from "node:assert";
import http from "node:http";
import fs from "node:fs";
import vm from "node:vm";

const src = f => fs.readFileSync(new URL("../public/" + f, import.meta.url), "utf8");

// core.js with a fake recorder: MIC.record() stands in for a finished recording.
function loadCore() {
  const banners = [];
  const ctx = { console, JSON, Object, Array, Math, Date, String, Number, Promise, setTimeout, clearTimeout, Blob, banners,
    window: { MediaRecorder: function () {} }, navigator: { mediaDevices: { getUserMedia() {} } },
    document: { querySelector: s => (s === "#banner" ? { set textContent(v) { banners.push(v); } } : null), querySelectorAll: () => [], contains: el => !el.gone },
    localStorage: { getItem: () => null, setItem() {} }, fetch: async () => ({ ok: true }) };
  ctx.MediaRecorder = ctx.window.MediaRecorder;
  vm.createContext(ctx);
  vm.runInContext(src("data.js") + "\n" + src("core.js") + `
;CFG.mode = "cloud";
// A recording that has just ended, ready for stopRec(true).
MIC.record = (ta) => { MIC.ta = ta; MIC.server = true; MIC.on = true; MIC.stream = {getTracks: () => []};
  MIC.chunks = [new Blob([new Uint8Array(4000)], {type: "audio/webm"})];
  MIC.mr = {mimeType: "audio/webm", stop() { this.onstop(); }}; };
globalThis.__c = {MIC, useServerSTT, setSend: f => { STT_SEND = f; }, setOn: f => { STT_ON = f; }, setPick: f => { STT_PICK = f; }, CFG};`, ctx);
  return ctx;
}
const box = (v = "") => ({ value: v });

test("mic: a failed transcription keeps the recording, and Retry puts the text in the answer", async () => {
  const c = loadCore(), t = c.__c, ta = box();
  let calls = 0, ok = false;
  t.setSend(async blob => { calls++; assert.ok(blob.size >= 4000); if (!ok) throw {message: "Transcription failed. Try again, or type your answer."}; return "I would check the neighbors."; });
  t.MIC.record(ta); await t.MIC.stopRec(true);
  assert.equal(ta.value, "");
  assert.ok(t.MIC.held, "the recording is kept");
  assert.equal(t.MIC.keeps(), true);
  assert.match(c.banners.at(-1), /Retry/, "the banner says it can be retried");
  await t.MIC.retry();                           // fails again: still kept
  assert.ok(t.MIC.held); assert.equal(calls, 2);
  ok = true; await t.MIC.retry();
  assert.equal(ta.value, "I would check the neighbors.");
  assert.equal(t.MIC.held, null); assert.equal(t.MIC.keeps(), false);
  assert.equal(calls, 3);
});

test("mic: a kept recording is dropped once its question is gone, and a new recording replaces it", async () => {
  const c = loadCore(), t = c.__c;
  t.setSend(async () => { throw {message: "nope"}; });
  const ta = box(); t.MIC.record(ta); await t.MIC.stopRec(true);
  assert.equal(t.MIC.keeps(), true);
  ta.gone = true;                                 // the next question drew a new answer box
  assert.equal(t.MIC.keeps(), false);
  let sent = 0; t.setSend(async () => { sent++; return "x"; });
  await t.MIC.retry(); assert.equal(sent, 0, "nothing sent for a question that is gone");
  const ta2 = box(); t.MIC.record(ta2); await t.MIC.stopRec(true);
  assert.equal(ta2.value, "x"); assert.equal(t.MIC.held, null);
});

test("mic: cancelling a recording throws it away without sending or keeping it", async () => {
  const c = loadCore(), t = c.__c;
  let sent = 0; t.setSend(async () => { sent++; return "x"; });
  t.MIC.record(box()); await t.MIC.stopRec(false);
  assert.equal(sent, 0); assert.equal(t.MIC.held, null);
});

test("mic: STT_ON and STT_PICK let the cloud build turn recording on and choose where it goes", async () => {
  const c = loadCore(), t = c.__c;
  assert.equal(t.useServerSTT(), false, "off by default");
  t.setOn(() => true);
  assert.equal(t.useServerSTT(), true);
  const ta = box(); let used = "";
  t.setSend(async () => { used = "send"; return "a"; });
  t.setPick(() => async () => { used = "picked"; return "b"; });
  t.MIC.record(ta); await t.MIC.stopRec(true);
  assert.equal(used, "picked"); assert.equal(ta.value, "b");
});

// ---------- cloud.js: GadgetCraft transcription ----------

function memStore() {
  const m = new Map();
  return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() };
}
function loadCloud(cfg = {}) {
  const ctx = { sessionStorage: memStore(), localStorage: memStore(), CFG: { ...cfg }, JOBS: [], STT_SEND: null, TTS_FETCH: null,
    STT_ON: () => false, STT_PICK: null,
    sttServer: async () => "server", ttsServer: async () => "server", updateMic() {}, renderControls() {}, banner() {}, document: { addEventListener() {} },
    fetch, FormData, Blob, JSON, String, Object, console };
  vm.createContext(ctx);
  vm.runInContext(src("cloud.js") + "\n;globalThis.__t = {Key, SpeechKey, gcSTT, cloudSTT, useSpeechKey};", ctx);
  return ctx;
}

test("cloud: with GadgetCraft as the AI, recording is on and goes to GadgetCraft, even beside a speech key", () => {
  const c = loadCloud(), t = c.__t;
  assert.equal(c.STT_ON(), false, "no key, no speech key: the browser's own dictation");
  t.Key.set({ provider: "gadgetcraft" });
  assert.equal(c.STT_ON(), true);
  assert.equal(c.STT_PICK(), t.gcSTT);
  t.SpeechKey.set({ provider: "groq", key: "test-not-a-key" }); t.useSpeechKey(true);
  assert.equal(c.STT_PICK(), t.gcSTT, "GadgetCraft wins; the speech key still voices the interviewer");
  t.Key.set({ provider: "anthropic", key: "test-not-a-key" });
  assert.equal(c.STT_PICK(), c.STT_SEND); assert.equal(c.STT_SEND, t.cloudSTT);
  assert.equal(c.STT_ON(), true, "the speech key alone still records");
  t.SpeechKey.clear(); t.useSpeechKey(false);
  assert.equal(c.STT_ON(), false);
});

test("cloud: gcSTT posts the recording to /v1/web/transcribe with the sign-in cookie and returns the text", async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const parts = []; req.on("data", d => parts.push(d));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, type: req.headers["content-type"], size: Buffer.concat(parts).length });
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ text: " Check the neighbors. ", seconds: 12 }));
    });
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  try {
    const c = loadCloud({ gcApi: `http://127.0.0.1:${srv.address().port}` }), t = c.__t;
    const text = await t.gcSTT(new Blob([new Uint8Array(4000)], { type: "audio/webm;codecs=opus" }));
    assert.equal(text, "Check the neighbors.");
    assert.deepEqual(seen, [{ method: "POST", url: "/v1/web/transcribe", type: "audio/webm;codecs=opus", size: 4000 }]);
  } finally { srv.close(); }
});

test("cloud: gcSTT turns GadgetCraft's refusals into words for the banner", async () => {
  let reply = [200, {}];
  const srv = http.createServer((req, res) => { req.resume(); req.on("end", () => { res.writeHead(reply[0], { "content-type": "application/json" }); res.end(JSON.stringify(reply[1])); }); });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  try {
    const c = loadCloud({ gcApi: `http://127.0.0.1:${srv.address().port}` }), t = c.__t;
    const msg = async (status, body) => { reply = [status, body]; try { await t.gcSTT(new Blob([new Uint8Array(10)], { type: "audio/webm" })); return null; } catch (e) { return e.message; } };
    assert.match(await msg(401, { error: "signed_out" }), /signed out/i);
    assert.match(await msg(429, { error: { type: "rate_limit_error", message: "Interview Rack: monthly quota of 2,500 credits used up; resets 2027-01-01" } }), /credits are used up/i);
    assert.match(await msg(413, { error: { type: "invalid_request_error", message: "recording too long" } }), /too long/i);
    assert.match(await msg(502, { error: { type: "api_error" } }), /couldn.t transcribe/);
  } finally { srv.close(); }
});
