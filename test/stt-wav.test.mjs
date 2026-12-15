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
    fetch, FormData, Blob, JSON, String, Object, Math, Float32Array, Uint8Array, DataView, ArrayBuffer, console };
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
      const [status, j] = fn ? fn(seen.length) : [200, { text: "part" + seen.length }];
      res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(j));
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
    t.setDecode(async () => ({ rate: t.WAV_RATE, channels: [new Float32Array(t.WAV_RATE * (t.WAV_PIECE_SECONDS * 2 + 1))] }));
    assert.equal(await t.gcSTT(rec()), "word1 word3");
  } finally { s.close(); }
});
