// GadgetCraft dictation builds its WAV from the mic's own audio, captured while the visitor speaks, so it
// never depends on the browser decoding the finished recording (one long answer failed that way and went
// to Whisper as WebM, which it can't read). Plus: the Speech key card names the key in use.
import test from "node:test";
import assert from "node:assert";
import http from "node:http";
import fs from "node:fs";
import vm from "node:vm";

const src = f => fs.readFileSync(new URL("../public/" + f, import.meta.url), "utf8");
function memStore() {
  const m = new Map();
  return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() };
}
// A stand-in AudioContext: feed(samples) runs the capture node once, as the browser would per buffer.
function fakeAC(rate = 48000, state = "running") {
  const ac = { sampleRate: rate, state, closed: false, destination: {}, wired: [],
    createMediaStreamSource: stream => ({ stream, connect(n) { ac.wired.push(n); }, disconnect() {} }),
    createScriptProcessor() { const p = { connect() {}, disconnect() { p.off = true; }, onaudioprocess: null }; ac.proc = p; return p; },
    resume() { return Promise.resolve(); }, close() { ac.closed = true; return Promise.resolve(); } };
  ac.feed = arr => ac.proc.onaudioprocess({ inputBuffer: { getChannelData: () => arr } });
  return ac;
}
function loadCloud(cfg = {}) {
  const ctx = { sessionStorage: memStore(), localStorage: memStore(), CFG: { ...cfg }, JOBS: [], STT_SEND: null, TTS_FETCH: null,
    STT_ON: () => false, STT_PICK: null, PCM_TAP: () => null, window: {},
    sttServer: async () => "server", ttsServer: async () => "server", updateMic() {}, renderControls() {}, banner() {}, document: { addEventListener() {} },
    esc: s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    opt: (vals, cur) => vals.map(([v, l]) => `<option value="${v}"${String(v) === String(cur) ? " selected" : ""}>${l}</option>`).join(""),
    fetch, FormData, Blob, JSON, String, Object, Math, Date, Float32Array, Int16Array, Uint8Array, DataView, ArrayBuffer, console, setTimeout };
  vm.createContext(ctx);
  vm.runInContext(src("cloud.js") + `
;globalThis.__t = {gcSTT, gcPcmTap, SpeechKey, speechCard, setDecode: f => { AUDIO_DECODE = f; }, setCtx: f => { PCM_CTX = f; },
  setClock: f => { PCM_CLOCK = f; }, setProv: p => { SPROV = p; }, gcOn: v => (v ? Key.set({provider: "gadgetcraft", key: "", model: ""}) : Key.clear()), WAV_RATE, WAV_PIECE_SECONDS};`, ctx);
  return ctx;
}
async function server() {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const parts = []; req.on("data", d => parts.push(d));
    req.on("end", () => { seen.push({ type: req.headers["content-type"], body: Buffer.concat(parts) });
      res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ text: "part" + seen.length })); });
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  return { seen, base: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() };
}
const rec = () => new Blob([new Uint8Array(4000)], { type: "audio/webm;codecs=opus" });
const wavInt16 = b => { const v = new DataView(b.buffer, b.byteOffset, b.byteLength); return Array.from({ length: (b.length - 44) / 2 }, (_, i) => v.getInt16(44 + i * 2, true)); };

test("live: the tap captures the mic at 16 kHz mono while recording, and stop() hands back the samples", () => {
  const c = loadCloud(), t = c.__t, ac = fakeAC(48000);
  t.gcOn(true); t.setCtx(() => ac);
  const tap = t.gcPcmTap({ id: "stream" });
  assert.ok(tap, "a tap starts when GadgetCraft dictation is on");
  assert.equal(ac.wired.length, 1, "the mic is wired into the capture node");
  for (let k = 0; k < 4; k++) ac.feed(new Float32Array(4800).fill(0.5));   // 0.4 s at 48 kHz
  const pcm = tap.stop();
  assert.equal(pcm.rate, 16000);
  assert.ok(pcm.samples instanceof c.Int16Array);
  assert.equal(pcm.samples.length, 6400, "0.4 s at 16 kHz");
  assert.ok(pcm.samples.every(x => Math.abs(x - 16384) <= 1), "a steady 0.5 stays 0.5");
  assert.equal(ac.closed, true, "the audio context is closed");
  assert.equal(ac.proc.off, true, "the capture node is disconnected");
});

test("live: a 44.1 kHz mic comes out at 16 kHz too, without drift across buffers", () => {
  const t = loadCloud().__t, ac = fakeAC(44100);
  t.gcOn(true); t.setCtx(() => ac);
  const tap = t.gcPcmTap({});
  for (let k = 0; k < 10; k++) ac.feed(new Float32Array(4410).fill(-0.25));   // 1 s
  const pcm = tap.stop();
  assert.equal(pcm.rate, 16000);
  assert.ok(Math.abs(pcm.samples.length - 16000) <= 1, "1 s at 16 kHz, got " + pcm.samples.length);
});

test("live: no tap when GadgetCraft dictation is off, or the browser has no audio context", () => {
  const t = loadCloud().__t;
  t.gcOn(false); t.setCtx(() => fakeAC());
  assert.equal(t.gcPcmTap({}), null);
  t.gcOn(true); t.setCtx(() => { throw new Error("no AudioContext"); });
  assert.equal(t.gcPcmTap({}), null);
});

test("live: a tap that never ran, or missed part of the answer, hands back nothing", () => {
  const t = loadCloud().__t; let now = 0;
  t.gcOn(true); t.setClock(() => now);
  let ac = fakeAC(48000, "suspended"); t.setCtx(() => ac);
  let tap = t.gcPcmTap({}); now = 5000;
  assert.equal(tap.stop(), null, "nothing captured");
  ac = fakeAC(48000); t.setCtx(() => ac); now = 0;
  tap = t.gcPcmTap({});
  ac.feed(new Float32Array(48000));                  // 1 s of audio over a 10 s answer
  now = 10000;
  assert.equal(tap.stop(), null, "a capture that covers only part of the answer is not used");
  ac = fakeAC(48000); t.setCtx(() => ac); now = 0;
  tap = t.gcPcmTap({});
  for (let k = 0; k < 10; k++) ac.feed(new Float32Array(48000));
  now = 10400;                                       // buffers still in flight at stop are fine
  assert.ok(tap.stop(), "a full capture is used");
});

test("live: gcSTT sends the captured audio as WAV without decoding the recording", async () => {
  const s = await server();
  try {
    const t = loadCloud({ gcApi: s.base }).__t; let decoded = 0;
    t.setDecode(async () => { decoded++; throw new Error("can't decode"); });
    const b = rec(); const n = t.WAV_RATE * (t.WAV_PIECE_SECONDS + 10);
    b.pcm = { rate: t.WAV_RATE, samples: new Int16Array(n).map((_, i) => i % 1000) };
    assert.equal(await t.gcSTT(b), "part1 part2");
    assert.equal(decoded, 0, "the recording is never decoded");
    assert.deepEqual(s.seen.map(x => x.type), ["audio/wav", "audio/wav"]);
    assert.deepEqual(s.seen.map(x => (x.body.length - 44) / 2 / t.WAV_RATE), [t.WAV_PIECE_SECONDS, 10]);
    const first = wavInt16(s.seen[0].body), second = wavInt16(s.seen[1].body);
    assert.deepEqual(first.slice(0, 3), [0, 1, 2], "samples are copied as they are");
    assert.equal(second[0], (t.WAV_RATE * t.WAV_PIECE_SECONDS) % 1000, "the second piece continues where the first ended");
  } finally { s.close(); }
});

test("live: when no WAV can be made and GadgetCraft can't read the recording, the message says it couldn't be converted", async () => {
  const srv = http.createServer((req, res) => { req.resume(); req.on("end", () => { res.writeHead(502, { "content-type": "application/json" }); res.end(JSON.stringify({ error: "upstream_error" })); }); });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  try {
    const t = loadCloud({ gcApi: `http://127.0.0.1:${srv.address().port}` }).__t;
    t.setDecode(async () => { throw new Error("can't decode"); });
    await assert.rejects(t.gcSTT(rec()), e => /couldn't convert/i.test(e.message));
    t.setDecode(async () => ({ rate: t.WAV_RATE, channels: [new Float32Array(t.WAV_RATE)] }));
    await assert.rejects(t.gcSTT(rec()), e => /couldn't transcribe/i.test(e.message) && !/convert/i.test(e.message), "a WAV GadgetCraft rejects keeps the usual message");
  } finally { srv.close(); }
});

test("card: the Speech key heading names the provider whose key is in use", () => {
  const t = loadCloud().__t;
  assert.doesNotMatch(t.speechCard(), /in use/);
  t.SpeechKey.set({ provider: "groq", key: "test-not-a-key" }); t.setProv("groq");
  assert.match(t.speechCard(), /Groq key in use for this tab/);
});

test("card: picking another provider keeps the 'your old key stays in use' note on every redraw", () => {
  const t = loadCloud().__t;
  t.SpeechKey.set({ provider: "groq", key: "test-not-a-key" }); t.setProv("elevenlabs");
  const html = t.speechCard();
  assert.match(html, /Paste a key for ElevenLabs, then press Use this speech key\. Until then your Groq key stays in use\./);
  assert.match(t.speechCard(), /Until then your Groq key stays in use/, "still there after another render");
  t.setProv("groq");
  assert.doesNotMatch(t.speechCard(), /stays in use/);
});

test("review: a capture missing more than a moment of the answer is not used", () => {
  const t = loadCloud().__t; let now = 0;
  t.gcOn(true); t.setClock(() => now);
  const run = (secs, wall) => { const ac = fakeAC(16000); t.setCtx(() => ac); now = 0; const tap = t.gcPcmTap({});
    for (let k = 0; k < secs; k++) ac.feed(new Float32Array(16000)); now = wall * 1000; return tap.stop(); };
  assert.equal(run(75, 80), null, "5 s missing from an 80 s answer (the opening sentence)");
  assert.ok(run(79, 80), "under a second short is just startup");
});

test("review: a capture whose audio stopped partway through is not used", () => {
  const t = loadCloud().__t; let now = 0;
  t.gcOn(true); t.setClock(() => now);
  const ac = fakeAC(16000); t.setCtx(() => ac);
  const tap = t.gcPcmTap({});
  for (let k = 0; k < 5; k++) ac.feed(new Float32Array(16000));
  ac.state = "suspended"; ac.onstatechange && ac.onstatechange();   // e.g. a phone call interrupts the audio
  ac.state = "running"; ac.onstatechange && ac.onstatechange();
  for (let k = 0; k < 5; k++) ac.feed(new Float32Array(16000));
  now = 10000;
  assert.equal(tap.stop(), null);
});
