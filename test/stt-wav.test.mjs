// GadgetCraft dictation sends 16 kHz mono WAV: Whisper on Cloudflare can't decode the WebM that
// Chrome's recorder now writes (seek index + cues), but decodes WAV. Long answers go in pieces.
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
function loadCloud(cfg = {}) {
  const ctx = { sessionStorage: memStore(), localStorage: memStore(), CFG: { ...cfg }, JOBS: [], STT_SEND: null, TTS_FETCH: null,
    STT_ON: () => false, STT_PICK: null, window: {},
    sttServer: async () => "server", ttsServer: async () => "server", updateMic() {}, renderControls() {}, banner() {}, document: { addEventListener() {} },
    fetch, FormData, Blob, JSON, String, Object, Math, Float32Array, Uint8Array, DataView, ArrayBuffer, console, setTimeout };
  vm.createContext(ctx);
  vm.runInContext(src("cloud.js") + `
;globalThis.__t = {gcSTT, wavBytes, splitSamples, WAV_RATE, WAV_PIECE_SECONDS, setDecode: f => { AUDIO_DECODE = f; }};`, ctx);
  return ctx;
}
// A stand-in GadgetCraft that records each upload and answers with its number.
async function server(fn) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    const parts = []; req.on("data", d => parts.push(d));
    req.on("end", () => {
      const body = Buffer.concat(parts); seen.push({ url: req.url, type: req.headers["content-type"], body });
      const [status, j, headers] = fn ? fn(seen.length) : [200, { text: "part" + seen.length }];
      res.writeHead(status, { "content-type": "application/json", ...(headers || {}) }); res.end(JSON.stringify(j));
    });
  });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  return { seen, base: `http://127.0.0.1:${srv.address().port}`, close: () => srv.close() };
}
const rec = () => new Blob([new Uint8Array(4000)], { type: "audio/webm;codecs=opus" });

test("wav: wavBytes writes a 16-bit mono PCM WAV of the samples, clamped", () => {
  const t = loadCloud().__t;
  const b = t.wavBytes(new Float32Array([0, 1, -1, 2, -2, 0.5]), 16000);
  assert.equal(b.length, 44 + 12);
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), str = (o, n) => String.fromCharCode(...b.slice(o, o + n));
  assert.equal(str(0, 4), "RIFF"); assert.equal(v.getUint32(4, true), 36 + 12); assert.equal(str(8, 8), "WAVEfmt ");
  assert.equal(v.getUint16(20, true), 1, "PCM"); assert.equal(v.getUint16(22, true), 1, "mono");
  assert.equal(v.getUint32(24, true), 16000); assert.equal(v.getUint32(28, true), 32000); assert.equal(v.getUint16(32, true), 2); assert.equal(v.getUint16(34, true), 16);
  assert.equal(str(36, 4), "data"); assert.equal(v.getUint32(40, true), 12);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => v.getInt16(44 + i * 2, true)), [0, 32767, -32768, 32767, -32768, 16384]);
});

test("wav: splitSamples cuts a long answer into pieces of at most WAV_PIECE_SECONDS", () => {
  const t = loadCloud().__t;
  assert.ok(t.WAV_PIECE_SECONDS * t.WAV_RATE * 2 + 44 < 5 * 1024 * 1024, "a piece fits GadgetCraft's 5 MB cap");
  const s = new Float32Array(t.WAV_RATE * 200);
  const p = t.splitSamples(s, t.WAV_RATE, 90);
  assert.deepEqual([...p].map(x => x.length / t.WAV_RATE), [90, 90, 20]);
  assert.deepEqual([...t.splitSamples(new Float32Array(10), t.WAV_RATE, 90)].map(x => x.length), [10]);
});

test("wav: gcSTT sends the decoded recording as WAV pieces, in order, and joins the text", async () => {
  const s = await server();
  try {
    const c = loadCloud({ gcApi: s.base }), t = c.__t;
    const secs = t.WAV_PIECE_SECONDS * 2 + 5;
    t.setDecode(async () => ({ rate: t.WAV_RATE, channels: [new Float32Array(t.WAV_RATE * secs).fill(0.25)] }));
    assert.equal(await t.gcSTT(rec()), "part1 part2 part3");
    assert.equal(s.seen.length, 3);
    for (const x of s.seen) { assert.equal(x.url, "/v1/web/transcribe"); assert.equal(x.type, "audio/wav"); assert.equal(String(x.body.slice(0, 4)), "RIFF"); }
    assert.deepEqual(s.seen.map(x => (x.body.length - 44) / 2 / t.WAV_RATE), [t.WAV_PIECE_SECONDS, t.WAV_PIECE_SECONDS, 5]);
  } finally { s.close(); }
});

test("wav: a stereo recording is mixed down to mono", async () => {
  const s = await server();
  try {
    const c = loadCloud({ gcApi: s.base }), t = c.__t;
    t.setDecode(async () => ({ rate: t.WAV_RATE, channels: [new Float32Array(4).fill(0.5), new Float32Array(4).fill(-0.5)] }));
    await t.gcSTT(rec());
    const b = s.seen[0].body;
    assert.equal(b.length, 44 + 8); assert.equal(b.readUInt16LE(22), 1);
    assert.deepEqual([0, 1, 2, 3].map(i => b.readInt16LE(44 + i * 2)), [0, 0, 0, 0]);
  } finally { s.close(); }
});

test("wav: if the browser can't decode the recording, it is sent as recorded", async () => {
  const s = await server();
  try {
    const c = loadCloud({ gcApi: s.base }), t = c.__t;
    t.setDecode(async () => { throw new Error("EncodingError"); });
    assert.equal(await t.gcSTT(rec()), "part1");
    assert.equal(s.seen.length, 1); assert.equal(s.seen[0].type, "audio/webm;codecs=opus"); assert.equal(s.seen[0].body.length, 4000);
  } finally { s.close(); }
});

test("wav: a piece that fails fails the whole recording, with GadgetCraft's reason", async () => {
  const s = await server(n => n === 2 ? [401, { error: "signed_out" }] : [200, { text: "ok" }]);
  try {
    const c = loadCloud({ gcApi: s.base }), t = c.__t;
    t.setDecode(async () => ({ rate: t.WAV_RATE, channels: [new Float32Array(t.WAV_RATE * (t.WAV_PIECE_SECONDS * 2 + 1))] }));
    await assert.rejects(t.gcSTT(rec()), e => /signed out/i.test(e.message));
    assert.equal(s.seen.length, 2, "stops at the failed piece");
  } finally { s.close(); }
});

test("wav: empty pieces add no stray spaces", async () => {
  const s = await server(n => [200, { text: n === 2 ? "" : "word" + n }]);
  try {
    const c = loadCloud({ gcApi: s.base }), t = c.__t;
    t.setDecode(async () => ({ rate: t.WAV_RATE, channels: [new Float32Array(t.WAV_RATE * (t.WAV_PIECE_SECONDS * 2 + 5))] }));
    assert.equal(await t.gcSTT(rec()), "word1 word3");
  } finally { s.close(); }
});

// ---------- review fixes ----------

// A signal that differs along its length, so no two pieces are byte-for-byte the same.
const longRec = (t, secs) => async () => { const n = t.WAV_RATE * secs; return { rate: t.WAV_RATE, channels: [new Float32Array(n).map((_, i) => i / n - 0.5)] }; };

test("review: Retry resumes at the piece that failed, so earlier pieces aren't sent (or paid for) again", async () => {
  let failed = false;
  const s = await server(n => (n === 2 && !failed) ? (failed = true, [502, { error: { type: "api_error" } }]) : [200, { text: "p" + n }]);
  try {
    const c = loadCloud({ gcApi: s.base }), t = c.__t, blob = rec();
    t.setDecode(longRec(t, t.WAV_PIECE_SECONDS * 2 + 10));
    await assert.rejects(t.gcSTT(blob));
    assert.equal(s.seen.length, 2);
    const first = s.seen[0].body;
    assert.equal(await t.gcSTT(blob), "p1 p3 p4", "piece 1's text kept; pieces 2 and 3 sent now");
    assert.equal(s.seen.length, 4);
    assert.ok(!s.seen[2].body.equals(first), "piece 1 was not sent again");
    assert.equal(await t.gcSTT(blob) !== undefined, true);
    assert.equal(s.seen.length, 7, "a finished recording sent again starts over (a fresh transcription)");
  } finally { s.close(); }
});

test("review: when GadgetCraft is busy (per-minute limit), the piece waits as told and is tried once more", async () => {
  const s = await server(n => n === 2 ? [429, { error: { type: "rate_limit_error", message: "Interview Rack: more than 10 requests per minute; slow down" } }, { "retry-after": "0" }] : [200, { text: "p" + n }]);
  try {
    const c = loadCloud({ gcApi: s.base }), t = c.__t;
    t.setDecode(longRec(t, t.WAV_PIECE_SECONDS + 10));
    assert.equal(await t.gcSTT(rec()), "p1 p3");
    assert.equal(s.seen.length, 3);
  } finally { s.close(); }
});

test("review: busy twice in a row gives up with the busy message; used-up credits never wait", async () => {
  const busy = [429, { error: { type: "rate_limit_error", message: "more than 10 requests per minute" } }, { "retry-after": "0" }];
  let s = await server(() => busy);
  try {
    const c = loadCloud({ gcApi: s.base }), t = c.__t;
    t.setDecode(longRec(t, 5));
    await assert.rejects(t.gcSTT(rec()), e => /busy/i.test(e.message));
    assert.equal(s.seen.length, 2);
  } finally { s.close(); }
  s = await server(() => [429, { error: { type: "rate_limit_error", message: "Interview Rack: monthly quota of 700 credits used up; resets 2027-01-01" } }, { "retry-after": "0" }]);
  try {
    const c = loadCloud({ gcApi: s.base }), t = c.__t;
    t.setDecode(longRec(t, 5));
    await assert.rejects(t.gcSTT(rec()), e => /used up/i.test(e.message));
    assert.equal(s.seen.length, 1);
  } finally { s.close(); }
});

test("review: a last piece under 2 seconds joins the one before it", () => {
  const t = loadCloud().__t, r = t.WAV_RATE, P = t.WAV_PIECE_SECONDS;
  const secs = (n) => [...t.splitSamples(new Float32Array(Math.round(r * n)), r, P)].map(x => +(x.length / r).toFixed(2));
  assert.deepEqual(secs(P + 0.01), [P + 0.01]);
  assert.deepEqual(secs(P + 1.9), [P + 1.9]);
  assert.deepEqual(secs(P + 2.5), [P, 2.5]);
  assert.deepEqual(secs(P * 2 + 1), [P, P + 1]);
  assert.ok((P + 2) * r * 2 + 44 < 5 * 1024 * 1024, "a joined piece still fits the 5 MB cap");
});
