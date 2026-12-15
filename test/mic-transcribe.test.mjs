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
globalThis.__c = {MIC, useServerSTT, setSend: f => { STT_SEND = f; }, setOn: f => { STT_ON = f; }, setPick: f => { STT_PICK = f; }, setTap: f => { PCM_TAP = f; }, CFG};`, ctx);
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
    // this stand-in recording can't be turned into WAV (no audio decoder here), so a 502 says it couldn't be converted
    assert.match(await msg(502, { error: { type: "api_error" } }), /couldn.t convert the recording/);
  } finally { srv.close(); }
});

// ---------- review: the run view (run.js submit and timer, ui.js controls) ----------

// data.js + core.js + ui.js + run.js with a fake page. tick() runs the run timer once.
function loadRun({ gc = false, sttEngine = "auto" } = {}) {
  let tick = null;
  const els = {};
  const el = id => (els[id] ||= { id, value: "", textContent: "", hidden: false, style: {}, classList: { toggle() {} }, setAttribute() {}, innerHTML: "", firstElementChild: { style: {} } });
  const ctx = { console, JSON, Object, Array, Math, Date, String, Number, Promise, setTimeout, clearTimeout, Blob, els,
    setInterval: f => { tick = f; return 1; },
    window: { MediaRecorder: function () {} }, navigator: { mediaDevices: { getUserMedia() {} } },
    document: { querySelector: s => (s.startsWith("#") ? el(s.slice(1)) : null), querySelectorAll: () => [], contains: x => !x.gone, activeElement: null },
    localStorage: { getItem: () => null, setItem() {} }, fetch: async () => ({ ok: true }) };
  ctx.MediaRecorder = ctx.window.MediaRecorder;
  vm.createContext(ctx);
  vm.runInContext(src("data.js") + "\n" + src("core.js") + "\n" + src("ui.js") + "\n" + src("run.js") + `
;MIC.record = (ta) => { MIC.ta = ta; MIC.server = true; MIC.on = true; MIC.stream = {getTracks: () => []};
  MIC.chunks = [new Blob([new Uint8Array(4000)], {type: "audio/webm"})]; MIC.mr = {mimeType: "audio/webm", stop() { this.onstop(); }}; };
CFG.mode = "cloud"; render = () => {}; TTS.speak = (t, done) => {}; TTS.cancel = () => {};
S.sttEngine = ${JSON.stringify(sttEngine)}; S.perQ = 10; S.autoSubmit = true; S.total = 0; S.followups = 0;
${gc ? "STT_ON = () => true; gcSTTOn = () => true;" : ""}
globalThis.__r = {get run() { return run; }, set run(v) { run = v; }, MIC, submit, ctlLiveHTML, S,
  setSend: f => { STT_SEND = f; }, setView: v => { view = v; }, startRun, curE, showCurrent, nexts: () => nexts};
let nexts = 0; const _nm = nextMain; nextMain = () => { nexts++; };`, ctx);
  return { ctx, r: ctx.__r, tick: () => tick() };
}
// An interview on its first question, with the clock running and a recording just failed to transcribe.
async function failedAnswer(h) {
  const { r } = h;
  r.run = { id: "s_t", groups: [{ s: "x", d: 1, ex: [{ q: "Tell me about BGP.", a: "", secs: 0 }] }], gi: 0, queue: [1], qi: 0,
    qsecs: 0, tsecs: 0, clock: true, clockStarted: true, paused: false, busy: false, ending: false, last: Date.now(), open: {} };
  h.ctx.els.ans = undefined; r.setView("run");
  const ta = h.ctx.document.querySelector("#ans");
  r.setSend(async () => { throw { message: "GadgetCraft couldn't transcribe that." }; });
  r.MIC.record(ta); await r.MIC.stopRec(true);
  assert.equal(r.MIC.keeps(), true);
  return ta;
}

test("review: Submit with a kept recording and no answer stays on the question", async () => {
  const h = loadRun(); const { r } = h;
  await failedAnswer(h);
  await r.submit();
  assert.equal(r.nexts(), 0, "not skipped");
  assert.equal(r.run.busy, false);
  assert.equal(r.run.groups[0].skipped, undefined);
  assert.equal(h.ctx.els.think ? h.ctx.els.think.textContent : "", "", "no stale 'Transcribing...'");
});

test("review: after a failed transcription the timer doesn't auto-submit again", async () => {
  const h = loadRun(); const { r } = h;
  const ta = await failedAnswer(h);
  r.run.qsecs = 999;                       // the per-question limit has passed
  await r.submit();                        // the auto-submit that found nothing transcribed
  ta.value = "I";                          // the visitor starts typing
  for (let i = 0; i < 5; i++) { r.run.last = Date.now() - 300; h.tick(); await new Promise(res => setTimeout(res, 0)); }
  assert.equal(r.nexts(), 0, "the half-typed answer was not submitted");
  assert.equal(r.run.groups[0].ex[0].a, "", "nothing was taken as the answer");
});

test("review: the speech recognition choice shows with GadgetCraft dictation, naming GadgetCraft", () => {
  const html = loadRun({ gc: true, sttEngine: "browser" }).r.ctlLiveHTML();
  assert.match(html, /id="k-stt"/, "the choice is there, so Browser can be switched back");
  assert.match(html, /GadgetCraft/);
  assert.doesNotMatch(html, /Auto \(speech key\)/);
  assert.doesNotMatch(loadRun().r.ctlLiveHTML(), /id="k-stt"/, "no recorder at all: no choice, as before");
});

test("review: Submit during a recording that then fails clears the 'Transcribing' note", async () => {
  const h = loadRun(); const { r } = h;
  await failedAnswer(h);
  const ta = h.ctx.document.querySelector("#ans");
  r.MIC.record(ta);                        // recording again; this one fails too
  await r.submit();
  assert.equal(r.nexts(), 0);
  assert.equal(h.ctx.els.think.textContent, "");
});

test("live: a recording carries the audio the tap captured, and Retry keeps it", async () => {
  const c = loadCore(), t = c.__c, ta = box(); const sent = [];
  t.setSend(async blob => { sent.push(blob); if (sent.length === 1) throw {message: "nope"}; return "ok"; });
  t.MIC.record(ta);
  let stopped = 0; t.MIC.tap = {stop: () => { stopped++; return {rate: 16000, samples: "pcm"}; }};
  await t.MIC.stopRec(true);
  assert.equal(stopped, 1); assert.equal(t.MIC.tap, null);
  assert.deepEqual(sent[0].pcm, {rate: 16000, samples: "pcm"});
  await t.MIC.retry();
  assert.equal(sent[1], sent[0], "Retry sends the same recording, audio and all");
  assert.equal(ta.value, "ok");
});

test("live: a cancelled recording stops the tap too", async () => {
  const c = loadCore(), t = c.__c; let stopped = 0;
  t.MIC.record(box()); t.MIC.tap = {stop: () => { stopped++; return null; }};
  await t.MIC.stopRec(false);
  assert.equal(stopped, 1); assert.equal(t.MIC.tap, null);
});

test("live: startRec starts the tap on the mic stream once recording has begun", async () => {
  const c = loadCore(), t = c.__c, stream = {getTracks: () => []}; const seen = [];
  c.navigator.mediaDevices.getUserMedia = async () => stream;
  c.MediaRecorder = c.window.MediaRecorder = function () { this.start = () => seen.push("start"); };
  c.MediaRecorder.isTypeSupported = () => true;
  c.document.querySelector = s => (s === "#ans" ? box() : null);
  t.setTap(s => { seen.push(s === stream ? "tap" : "wrong stream"); return {stop: () => null}; });
  await t.MIC.startRec();
  assert.deepEqual(seen, ["start", "tap"]);
  assert.ok(t.MIC.tap);
  t.setTap(() => { throw new Error("boom"); });
  await t.MIC.startRec();
  assert.equal(t.MIC.tap, null, "a tap that fails to start never stops the recording");
  assert.equal(t.MIC.on, true);
});

test("live: a recording that starts before the last one has finished stopping keeps its own tap", async () => {
  const c = loadCore(), t = c.__c; let fire; const got = [];
  t.setSend(async blob => { got.push(blob.pcm && blob.pcm.samples); return "x"; });
  t.MIC.record(box()); t.MIC.tap = {stop: () => ({rate: 16000, samples: "first"})};
  t.MIC.mr.stop = function () { fire = () => this.onstop(); };   // the browser fires onstop later
  const done = t.MIC.stopRec(true);
  const second = {stop: () => ({rate: 16000, samples: "second"})};
  t.MIC.tap = second;                                              // the next answer's recording has started
  fire(); await done;
  assert.deepEqual(got, ["first"]);
  assert.equal(t.MIC.tap, second, "the new recording's tap is left alone");
});

// ---------- review: one recording at a time ----------
function liveRig(c) {
  const t = c.__c, streams = [], recs = [];
  c.window.isSecureContext = true; t.setOn(() => true);
  c.navigator.mediaDevices.getUserMedia = async () => { const s = {stopped: 0, getTracks: () => [{stop: () => s.stopped++}]}; streams.push(s); return s; };
  c.MediaRecorder = c.window.MediaRecorder = function () { recs.push(this); this.mimeType = "audio/webm"; this.start = () => {}; this.stop = () => { this.fire = () => this.onstop(); }; };
  c.MediaRecorder.isTypeSupported = () => true;
  c.document.querySelector = s => (s === "#ans" ? box() : null);
  return {t, streams, recs};
}
const chunk = n => ({data: new Blob([new Uint8Array(n)])});

test("review: two start() calls before the mic opens make one recording, not two", async () => {
  const c = loadCore(), {t, streams, recs} = liveRig(c);
  await Promise.all([t.MIC.start(), t.MIC.start()]);   // the TTS callback used to start the mic twice
  assert.equal(streams.length, 1, "the mic is opened once");
  assert.equal(recs.length, 1, "one recorder");
});

test("review: the interviewer finishing a line starts the mic once", () => {
  const run = src("run.js"), cb = run.match(/TTS\.speak\(say, \(\) => \{([^}]*)\}/);
  assert.ok(cb, "found the TTS callback");
  assert.doesNotMatch(cb[1], /MIC\.start\(\)/, "startClock() already starts the mic");
});

test("review: each recording keeps its own audio, and stopping one never touches the next", async () => {
  const c = loadCore(), {t, streams, recs} = liveRig(c); const got = [];
  t.setSend(async blob => { got.push(blob.size); return "x"; });
  await t.MIC.start(); const A = recs[0];
  A.ondataavailable(chunk(3000));
  const done = t.MIC.stopRec(true);                    // A's onstop comes later
  await t.MIC.start(); const B = recs[1];
  B.ondataavailable(chunk(5000));
  A.ondataavailable(chunk(1000));                      // A's last data arrives after B began
  A.fire(); await done;
  assert.deepEqual(got, [4000], "A's recording is A's audio only");
  assert.equal(streams[0].stopped, 1, "A's mic is released");
  assert.equal(streams[1].stopped, 0, "B's mic keeps running");
  const done2 = t.MIC.stopRec(true); B.fire(); await done2;
  assert.deepEqual(got, [4000, 5000], "B's recording is B's audio only");
});
