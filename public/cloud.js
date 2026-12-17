/* ---------- cloud build: visitor's own AI key, data kept in the browser, interview built from a job listing ----------
   Loaded in both builds but inert unless /api/config says mode "cloud" (the Cloudflare Worker in cloud/). */

/* ---------- storage in the browser: this tab always, this device only if the visitor opts in ---------- */
const Local = {
  P: "irack:doc:", FLAG: "irack:remember",
  remember() { try { return localStorage.getItem(this.FLAG) === "1"; } catch (e) { return false; } },
  put(id, obj) {
    const v = JSON.stringify(obj);
    try { sessionStorage.setItem(this.P + id, v); } catch (e) { banner("This browser's storage is full, so the latest change was not kept."); return false; }
    if (this.remember()) try { localStorage.setItem(this.P + id, v); } catch (e) { return false; }
    return true;
  },
  drop(id) { for (const st of [sessionStorage, localStorage]) try { st.removeItem(this.P + id); } catch (e) {} },
  // The stored JSON for one doc (this tab's copy first), or null: lets a save tell whether anything changed.
  raw(id) { try { const v = sessionStorage.getItem(this.P + id); return v !== null ? v : (this.remember() ? localStorage.getItem(this.P + id) : null); } catch (e) { return null; } },
  read(st, out) {
    try { for (let i = 0; i < st.length; i++) { const k = st.key(i); if (k && k.startsWith(this.P)) try { out[k.slice(this.P.length)] = JSON.parse(st.getItem(k)); } catch (e) {} } } catch (e) {}
  },
  // This tab's copy wins over the device copy.
  all() { const out = {}; if (this.remember()) this.read(localStorage, out); this.read(sessionStorage, out); return out; },
  keys(st) { const a = []; try { for (let i = 0; i < st.length; i++) { const k = st.key(i); if (k && k.startsWith("irack:")) a.push(k); } } catch (e) {} return a; },
  setRemember(on) {
    if (on) { try { localStorage.setItem(this.FLAG, "1"); const tab = {}; this.read(sessionStorage, tab); for (const [id, v] of Object.entries(tab)) localStorage.setItem(this.P + id, JSON.stringify(v)); } catch (e) { banner("This browser would not let the app save on the device."); } }
    else this.keys(localStorage).forEach(k => localStorage.removeItem(k));   // switching it off wipes what it saved
  },
  // Keeps the sync pending list: a delete waiting to reach the account must still get there, or the interview comes back.
  wipe() { for (const st of [sessionStorage, localStorage]) this.keys(st).filter(k => k !== "irack:sync:pending").forEach(k => st.removeItem(k)); }
};

/* ---------- the visitor's AI key: memory and this tab only, never sent to the Worker ---------- */
const KEY_SLOT = "irack:key";   // sessionStorage only, so a reload keeps it and closing the tab drops it
const PROVIDERS = {
  anthropic: {
    name: "Anthropic (Claude)", aiName: "Claude", keyHint: "sk-ant-...", main: "claude-haiku-5-5", quick: "claude-haiku-5-5",
    req(k, model, prompt, max) {
      return {url: (CFG.anthropicBase || "https://api.anthropic.com") + "/v1/messages",
        headers: {"content-type": "application/json", "x-api-key": k, "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true"},
        body: {model, max_tokens: max, messages: [{role: "user", content: prompt}]}};
    },
    text: j => (j.content || []).filter(b => b.type === "text").map(b => b.text).join(""),
  },
  openrouter: {
    name: "OpenRouter (many models)", aiName: "the AI", keyHint: "sk-or-...", main: "", quick: "",
    req(k, model, prompt, max) {
      return {url: "https://openrouter.ai/api/v1/chat/completions",
        headers: {"content-type": "application/json", "Authorization": "Bearer " + k, "X-OpenRouter-Title": "Interview Rack"},
        body: {model, max_tokens: max, messages: [{role: "user", content: prompt}]}};
    },
    text: j => String(((j.choices || [])[0] || {}).message && j.choices[0].message.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim(),
  },
  // Plan credits: the server holds the model and the Anthropic key; the visitor's sign-in cookie is the credential.
  gadgetcraft: {
    name: "GadgetCraft (plan credits)", aiName: "Claude", keyHint: "", main: "main", quick: "quick", account: true, credentials: "include",
    req(_k, tier, prompt, max) {
      return {url: CFG.gcApi + "/v1/web/messages", headers: {"content-type": "application/json"},
        body: {tier, max_tokens: max, messages: [{role: "user", content: prompt}]}};
    },
    text: j => (j.content || []).filter(b => b.type === "text").map(b => b.text).join(""),
  },
};
const Key = {
  get() { try { return JSON.parse(sessionStorage.getItem(KEY_SLOT)) || null; } catch (e) { return null; } },
  set(v) { try { sessionStorage.setItem(KEY_SLOT, JSON.stringify(v)); } catch (e) {} },
  clear() { try { sessionStorage.removeItem(KEY_SLOT); } catch (e) {} },
};
function errFromStatus(status, body, opts = {}) {
  const msg = String(body && body.error && (body.error.message || body.error.type) || "");
  if (opts.account) {   // GadgetCraft plan credits: the cookie, not a key, is what can be wrong
    if (body && body.error && body.error.type === "provider_off") return "provider_off";   // GadgetCraft switched its credits off
    if (status === 401) return body && body.error === "signed_out" ? "signed_out" : "upstream_error";
    if (status === 402 || (body && body.error && body.error.type === "needs_plan")) return "needs_plan";
    if (status === 429) return /monthly quota/i.test(msg) ? "no_credits" : "rate_limited";
    return "upstream_error";
  }
  if (status === 401 && /CORS requests are not allowed/i.test(msg)) return "cors_blocked";
  if (status === 401 || status === 403) return "bad_key";
  if (status === 402 || /credit balance|insufficient credit/i.test(msg)) return "no_credits";
  if (status === 429) return body && body.error && body.error.details && body.error.details.error_code === "enforced_spend_limit_reached" ? "no_credits" : "rate_limited";
  return "upstream_error";
}
// Calls the provider straight from the browser with the visitor's key.
async function cloudSend(prompt, opts = {}) {
  const k = Key.get(); if (!k) throw {code: "no_key", message: "no key"};
  const P = PROVIDERS[k.provider] || PROVIDERS.anthropic, acct = !!P.account;
  if (acct ? !CFG.gcApi : !k.key) throw {code: "no_key", message: "no key"};
  const model = acct ? (opts.modelTier === "quick" ? P.quick : P.main)
    : opts.modelTier === "quick" ? (k.quick || P.quick || k.model || P.main) : (k.model || P.main);   // a provider's own quick model beats a typed main one (OpenRouter has none)
  const q = P.req(k.key, model, prompt, opts.maxTokens || 2500);
  let r;
  try { r = await fetch(q.url, {method: "POST", headers: q.headers, body: JSON.stringify(q.body), signal: opts.signal, referrerPolicy: "no-referrer", credentials: P.credentials || "omit"}); }
  catch (e) { throw {code: opts.signal && opts.signal.aborted ? "cancelled" : "upstream_error", message: String(e)}; }
  const j = await r.json().catch(() => ({}));
  const fail = (code, m) => {
    const e = {code, message: m};
    if (acct) {
      e.account = true;
      // the sign-in or plan changed mid-interview: make the Your job card re-check /v1/me
      if (code === "signed_out" || code === "needs_plan") { GC.me = null; GC.known = false; if (code === "signed_out") { GC.step = "email"; gcSeen(null); vaultForget(); } }
      if (code === "provider_off") GC.known = false;   // the card re-checks /v1/me, which says the switch is off
      if (code === "truncated") GC.known = false;   // a cut-off reply was still charged: refresh credits left
    }
    return e;
  };
  if (!r.ok) throw fail(errFromStatus(r.status, j, {account: acct}), String(j.error && j.error.message || r.status));
  if (j.error) throw fail(errFromStatus(+j.error.code || (acct && j.error.type === "rate_limit_error" ? 429 : 0), j, {account: acct}), String(j.error.message || ""));   // OpenRouter mid-generation errors arrive as 200
  // Stopped at its token limit: half a JSON object, or nothing when a thinking model spent the budget thinking.
  // Said plainly, since a retry of the same call would only be cut off again.
  // The partial text rides along: a complete JSON answer followed by filler is still usable (makeSample).
  const text = P.text(j);
  if (j.stop_reason === "max_tokens" || (((j.choices || [])[0] || {}).finish_reason === "length")) throw Object.assign(fail("truncated", "reply cut off at max_tokens"), {text});
  if (!text.trim()) throw {code: "empty_completion", message: "empty reply"};
  if (acct) GC.known = false;   // credits left changes with every send: refresh it the next time the card renders
  return text;
}
function useKey(k) {
  const P = PROVIDERS[k.provider] || PROVIDERS.anthropic;
  CFG.aiName = P.aiName; SAMPLE = makeSample(cloudSend);
}

/* ---------- optional speech key: dictation in any browser, same rules as the AI key ---------- */
const SKEY_SLOT = "irack:sttkey";   // sessionStorage only, never on the device
// Groq and OpenAI share the OpenAI Whisper API; ElevenLabs has its own (xi-api-key header, model_id, language_code).
const whisper = {
  path: "/audio/transcriptions",
  auth: key => ({"Authorization": "Bearer " + key}),
  form(fd, P, prompt) { fd.append("model", P.model); fd.append("language", "en"); fd.append("response_format", "json"); if (prompt) fd.append("prompt", prompt); },
};
const SPEECH = {
  groq: {name: "Groq", keyHint: "gsk_...", where: "console.groq.com, under API Keys", base: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo", ...whisper},
  openai: {name: "OpenAI", keyHint: "sk-...", where: "platform.openai.com, under API keys", base: "https://api.openai.com/v1", model: "whisper-1", ...whisper},
  elevenlabs: {name: "ElevenLabs", keyHint: "sk_...", where: "elevenlabs.io, under Developers, API Keys", base: "https://api.elevenlabs.io/v1", model: "scribe_v3",
    path: "/speech-to-text",
    auth: key => ({"xi-api-key": key}),
    form(fd, P) { fd.append("model_id", P.model); fd.append("language_code", "en"); fd.append("tag_audio_events", "false"); fd.append("timestamps_granularity", "none"); },
    // Keys can be limited to some endpoints: one that is valid but may not list models can still transcribe.
    scoped: body => /missing_permissions/.test(JSON.stringify(body || {})),
  },
};
const SpeechKey = {
  get() { try { return JSON.parse(sessionStorage.getItem(SKEY_SLOT)) || null; } catch (e) { return null; } },
  set(v) { try { sessionStorage.setItem(SKEY_SLOT, JSON.stringify(v)); } catch (e) {} },
  clear() { try { sessionStorage.removeItem(SKEY_SLOT); } catch (e) {} },
};
const speechBase = P => CFG.sttBase || P.base;   // sttBase: local testing against a stand-in only
function speechErr(status) {
  return status === 401 || status === 403 ? "Your speech key was rejected. Check it on the Your job tab and enter it again."
    : status === 429 ? "Your speech provider is rate limited or out of credit. Wait a minute, or type your answer."
    : "Transcription failed. Try again, or type your answer.";
}
// Sends the recording straight from the browser to the visitor's speech provider.
async function cloudSTT(blob) {
  const k = SpeechKey.get(); if (!k || !k.key) throw {message: "Add a speech key on the Your job tab first."};
  const P = SPEECH[k.provider] || SPEECH.groq;
  const ext = (/(webm|ogg|mp4|mpeg|wav)/.exec(blob.type || "") || ["", "webm"])[1];
  const job = JOBS && JOBS[0], prompt = job && job.title ? "Job interview for the " + String(job.title).slice(0, 120) + " role." : "";
  const fd = new FormData(); fd.append("file", blob, "answer." + ext); P.form(fd, P, prompt);
  let r;
  try { r = await fetch(speechBase(P) + P.path, {method: "POST", headers: P.auth(k.key), body: fd, referrerPolicy: "no-referrer", credentials: "omit"}); }
  catch (e) { throw {message: "Couldn't reach your speech provider. Try again, or type your answer."}; }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw {message: speechErr(r.status)};
  return String(j.text || "");
}
/* ---------- GadgetCraft dictation: with GadgetCraft as the AI, recordings are transcribed on plan credits ---------- */
const gcSTTOn = () => { const k = Key.get(); return !!(k && k.provider === "gadgetcraft"); };
// Whisper on Cloudflare can't decode the WebM Chrome's recorder writes (it adds a seek index and cues), but it
// decodes WAV. So the recording is decoded here and sent as 16 kHz mono WAV, the rate Whisper works at, in pieces
// short enough for GadgetCraft's 5 MB cap. A browser that can't decode it sends the recording as it is.
const WAV_RATE = 16000, WAV_PIECE_SECONDS = 90;   // 90 s of 16-bit 16 kHz mono is about 2.9 MB
// Decodes a recording at WAV_RATE: {rate, channels: [Float32Array, ...]}.
let AUDIO_DECODE = async blob => {
  const Ctx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Ctx) throw new Error("no audio decoder");
  const ab = await new Ctx(1, 1, WAV_RATE).decodeAudioData(await blob.arrayBuffer());
  return {rate: ab.sampleRate, channels: Array.from({length: ab.numberOfChannels}, (_, i) => ab.getChannelData(i))};
};
function wavBytes(samples, rate) {
  const n = samples.length, b = new Uint8Array(44 + n * 2), v = new DataView(b.buffer);
  const str = (o, t) => { for (let i = 0; i < t.length; i++) b[o + i] = t.charCodeAt(i); };
  str(0, "RIFF"); v.setUint32(4, 36 + n * 2, true); str(8, "WAVEfmt "); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, "data"); v.setUint32(40, n * 2, true);
  if (samples instanceof Int16Array) { for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, samples[i], true); return b; }   // captured audio, already 16-bit
  for (let i = 0; i < n; i++) { const x = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, Math.round(x < 0 ? x * 32768 : x * 32767), true); }
  return b;
}
// Pieces of `secs` seconds; a last piece under 2 s joins the one before it rather than go to Whisper alone.
function splitSamples(samples, rate, secs) {
  const step = rate * secs, out = [];
  for (let i = 0; i < samples.length; i += step) out.push(samples.subarray(i, i + step));
  if (out.length > 1 && out[out.length - 1].length < 2 * rate) { out.pop(); out[out.length - 1] = samples.subarray((out.length - 1) * step); }
  return out.length ? out : [samples];
}
// Captures the mic's own audio while the visitor speaks, at 16 kHz mono (or the mic's rate if lower), so the WAV never
// depends on decoding the finished recording. One answer did fail to decode, and then went to Whisper as WebM.
// stop() returns {samples: Int16Array, rate}, or null when the capture missed part of the answer (the audio context
// couldn't start, or stopped); the recording is then decoded as before.
let PCM_CTX = () => { const C = window.AudioContext || window.webkitAudioContext; return new C(); };
let PCM_CLOCK = () => Date.now();
function gcPcmTap(stream) {
  if (!gcSTTOn()) return null;
  let ac, src, node;
  try {
    ac = PCM_CTX();
    if (ac.state !== "running" && ac.resume) ac.resume().catch(() => {});
    src = ac.createMediaStreamSource(stream);
    node = ac.createScriptProcessor(4096, 1, 1);   // simple, and in every browser; it only copies samples out
  } catch (e) { try { ac && ac.close(); } catch (_) {} return null; }
  const rate = Math.min(WAV_RATE, ac.sampleRate), step = ac.sampleRate / rate, parts = [], t0 = PCM_CLOCK();
  let sum = 0, cnt = 0, pos = 0, total = 0, broke = false, ran = false;
  ac.onstatechange = () => { if (ac.state === "running") ran = true; else if (ran && ac.state !== "closed") broke = true; };   // paused partway: a hole
  node.onaudioprocess = e => {   // averages each output sample's span of input: a light low-pass with the resample
    ran = true;
    const x = e.inputBuffer.getChannelData(0), out = new Int16Array(Math.ceil(x.length / step) + 1); let k = 0;
    for (let i = 0; i < x.length; i++) {
      sum += x[i]; cnt++; pos++;
      if (pos >= step) { const v = Math.max(-1, Math.min(1, sum / cnt)); out[k++] = Math.round(v < 0 ? v * 32768 : v * 32767); sum = 0; cnt = 0; pos -= step; }
    }
    if (k) { parts.push(out.subarray(0, k)); total += k; }
  };
  src.connect(node); node.connect(ac.destination);   // the node only runs while connected; its output is silence
  return {stop() {
    try { node.onaudioprocess = null; ac.onstatechange = null; src.disconnect(); node.disconnect(); } catch (e) {}
    try { ac.close(); } catch (e) {}
    const wall = (PCM_CLOCK() - t0) / 1000;
    if (!total || broke || total / rate < wall - 1.5) return null;   // a gap: don't send an answer with a piece missing
    const samples = new Int16Array(total); let o = 0;
    for (const p of parts) { samples.set(p, o); o += p.length; }
    return {samples, rate};
  }};
}
PCM_TAP = gcPcmTap;
// The recording as WAV pieces, or null when this browser can't decode it.
async function wavPieces(blob) {
  let d;
  try { d = await AUDIO_DECODE(blob); } catch (e) { return null; }
  const ch = d.channels, n = ch.length ? ch[0].length : 0, mono = ch.length === 1 ? ch[0] : new Float32Array(n);
  if (ch.length > 1) for (let i = 0; i < n; i++) { let sum = 0; for (const c of ch) sum += c[i]; mono[i] = sum / ch.length; }
  return splitSamples(mono, d.rate, WAV_PIECE_SECONDS).map(p => new Blob([wavBytes(p, d.rate)], {type: "audio/wav"}));
}
// Sends the recording to GadgetCraft (Whisper on Cloudflare), paid from the account's plan; the sign-in cookie is the credential.
// Progress per recording, so Retry on a kept recording resumes at the piece that failed.
const GC_STT_DONE = new WeakMap();
async function gcSTT(blob) {
  let st = GC_STT_DONE.get(blob);
  if (!st) {
    const wav = blob.pcm ? splitSamples(blob.pcm.samples, blob.pcm.rate, WAV_PIECE_SECONDS).map(p => new Blob([wavBytes(p, blob.pcm.rate)], {type: "audio/wav"}))
      : await wavPieces(blob);
    st = {pieces: wav || [blob], raw: !wav, texts: []}; GC_STT_DONE.set(blob, st);
  }
  try { while (st.texts.length < st.pieces.length) st.texts.push(await gcSTTPiece(st.pieces[st.texts.length])); }
  catch (e) {   // sent as recorded because no WAV could be made: say so, rather than a bare "couldn't transcribe"
    if (st.raw && e && e.unread) throw {message: "This browser couldn't convert the recording, and GadgetCraft couldn't read it as recorded."};
    throw e;
  }
  GC_STT_DONE.delete(blob);
  return st.texts.filter(Boolean).join(" ");
}
// One piece; when GadgetCraft is busy (its per-minute limit), wait as told and try it once more.
async function gcSTTPiece(p) {
  try { return await gcSTTOne(p); }
  catch (e) {
    if (!e || !(e.wait >= 0)) throw e;
    await new Promise(r => setTimeout(r, e.wait));
    return gcSTTOne(p);
  }
}
async function gcSTTOne(blob) {
  let r;
  try { r = await fetch(CFG.gcApi + "/v1/web/transcribe", {method: "POST", headers: {"content-type": blob.type || "audio/webm"}, body: blob, credentials: "include", referrerPolicy: "no-referrer"}); }
  catch (e) { throw {message: "Couldn't reach GadgetCraft to transcribe."}; }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const code = errFromStatus(r.status, j, {account: true});
    const wait = code === "rate_limited" ? Math.min(60, Math.max(0, Number(r.headers.get("retry-after")) || 5)) * 1000 : undefined;
    throw {wait, message: r.status === 413 ? "That answer is too long to transcribe in one go."
      : code === "signed_out" ? "You're signed out of GadgetCraft. Sign in again on the Your job tab."
      : code === "no_credits" ? "This month's GadgetCraft credits are used up."
      : code === "needs_plan" ? "GadgetCraft dictation needs a plan."
      : code === "provider_off" ? "GadgetCraft dictation isn't available right now."
      : code === "rate_limited" ? "GadgetCraft is busy. Wait a moment."
      : "GadgetCraft couldn't transcribe that.", unread: ![401, 402, 403, 413, 429, 503].includes(r.status) && !["signed_out", "no_credits", "needs_plan", "provider_off", "rate_limited"].includes(code)};
  }
  return String(j.text || "").trim();
}
STT_ON = () => CFG.stt || gcSTTOn();
STT_PICK = () => gcSTTOn() ? gcSTT : STT_SEND;
/* ---------- the same key voices the interviewer ---------- */
// Each provider: the model, a starting voice list (id -> name), and the request for one sentence.
const VOICES = {
  groq: {model: "canopylabs/orpheus-v1-english", list: {troy: "Troy", hannah: "Hannah", austin: "Austin"},
    req: (P, key, text, voice) => ({url: speechBase(P) + "/audio/speech", headers: {"Authorization": "Bearer " + key, "content-type": "application/json"},
      body: {model: VOICES.groq.model, voice, input: text, response_format: "wav"}})},
  openai: {model: "gpt-4o-mini-tts", list: {alloy: "Alloy", ash: "Ash", coral: "Coral", echo: "Echo", nova: "Nova", onyx: "Onyx", sage: "Sage", shimmer: "Shimmer"},
    req: (P, key, text, voice, speed) => ({url: speechBase(P) + "/audio/speech", headers: {"Authorization": "Bearer " + key, "content-type": "application/json"},
      body: {model: VOICES.openai.model, voice, input: text, response_format: "mp3", speed}})},
  elevenlabs: {model: "eleven_flash_v2_5", list: {JBFqnCBsd6RMkjVDRZzb: "George"},   // replaced by the account's own list when it loads
    req: (P, key, text, voice, speed) => ({url: speechBase(P) + "/text-to-speech/" + encodeURIComponent(voice) + "?output_format=mp3_44100_128",
      headers: {"xi-api-key": key, "content-type": "application/json"},
      body: {text, model_id: VOICES.elevenlabs.model, voice_settings: {speed: Math.min(1.2, Math.max(0.7, speed))}}}),
    async load(P, key) {
      const r = await fetch(speechBase(P).replace(/\/v1$/, "/v2") + "/voices?page_size=30", {headers: {"xi-api-key": key}, referrerPolicy: "no-referrer", credentials: "omit"});
      if (!r.ok) return null;
      const out = {}; for (const v of (await r.json()).voices || []) if (v && v.voice_id) out[v.voice_id] = String(v.name || v.voice_id).split(" - ")[0].slice(0, 40);
      return Object.keys(out).length ? out : null;
    }},
};
// The provider's own words about a failed request (Groq and OpenAI: error.message, ElevenLabs: detail), fit for the banner.
function providerSaid(P, key, status, body) {
  const d = body && body.detail, m = (body && body.error && body.error.message) || (Array.isArray(d) ? d[0] && d[0].msg : d && d.message) || d;
  if (typeof m !== "string" || !m.trim()) return `${P.name} returned error ${status}.`;
  const s = m.split(key).join("[your key]").replace(/\s+/g, " ").trim().slice(0, 300);
  return `${P.name} said: ${s}${/[.!?]$/.test(s) ? "" : "."}`;
}
let VOICE_LIST = null;   // the voice list in use for this tab's speech key
async function cloudTTS(text, voice, speed) {
  const k = SpeechKey.get(); if (!k || !k.key) throw {message: "There is no speech key in this tab."};
  const P = SPEECH[k.provider], V = VOICES[k.provider];
  const q = V.req(P, k.key, text, voice, speed);
  const lost = () => { throw {message: `Couldn't reach ${P.name}.`}; };
  const r = await fetch(q.url, {method: "POST", headers: q.headers, body: JSON.stringify(q.body), referrerPolicy: "no-referrer", credentials: "omit"}).catch(lost);
  if (!r.ok) throw {message: providerSaid(P, k.key, r.status, await r.json().catch(() => null))};
  return r.blob().catch(lost);
}
function setVoices(list) {
  VOICE_LIST = list; CFG.ttsVoices = Object.keys(list); CFG.ttsVoiceNames = list;
  if (typeof renderControls === "function") renderControls();
}
function useSpeechKey(on) {
  CFG.stt = !!on; STT_SEND = on ? cloudSTT : sttServer;
  const k = on && SpeechKey.get(), V = k && VOICES[k.provider];
  CFG.tts = !!V; TTS_FETCH = V ? cloudTTS : ttsServer;
  if (V) {
    setVoices({...V.list});
    if (V.load) V.load(SPEECH[k.provider], k.key).then(list => { const now = SpeechKey.get(); if (list && now && now.key === k.key) setVoices(list); }).catch(() => {});
  } else { VOICE_LIST = null; CFG.ttsVoices = []; CFG.ttsVoiceNames = {}; }
  if (typeof updateMic === "function") updateMic();
}
let speechBusy = false, SPROV = "groq";   // SPROV: the provider picked in the card
function speechCard() {
  const k = SpeechKey.get(), prov = SPEECH[SPROV] ? SPROV : "groq", P = SPEECH[prov];
  return `<section class="gc-card card"><h2>Speech key <small>${k ? esc((SPEECH[k.provider] || {}).name || "A") + " key in use for this tab" : "optional: a natural interviewer voice, and dictation in any browser"}</small></h2>
    <p class="note">With a speech key, the interviewer speaks in a natural voice from your speech provider instead of the browser's, and you can dictate in any browser. Chrome and Edge can dictate without one; Firefox and Safari need one.</p>
    <div class="field"><label for="c-sprov">Speech provider</label>
      <select class="gc-input" id="c-sprov">${opt(Object.entries(SPEECH).map(([id, p]) => [id, p.name + " (" + p.model + ")"]), prov)}</select></div>
    <div class="field"><label for="c-skey">Speech API key<small>Create one at ${esc(P.where)}.</small></label>
      <input id="c-skey" class="gc-input" type="password" autocomplete="off" spellcheck="false" placeholder="${k ? "A key is set. Paste a new one to replace it." : P.keyHint}"></div>
    <div class="row" style="margin-top:10px"><button class="gc-btn btn" data-act="c-skey-save" ${speechBusy ? "disabled" : ""}>${speechBusy ? "Checking..." : "Use this speech key"}</button>
      ${k ? '<button class="gc-btn btn" data-act="c-skey-clear">Forget speech key</button>' : ""}<span class="note" id="c-skey-note">${k && k.provider !== prov && SPEECH[k.provider] ? esc("Paste a key for " + P.name + ", then press Use this speech key. Until then your " + SPEECH[k.provider].name + " key stays in use.") : ""}</span></div>
    <p class="note">Your browser sends this key, your recorded answers and the interviewer's lines straight to ${esc(P.name)}. They never reach this site's server. The key lasts until you close this tab, and is never saved on the device, even with Remember on. Voice and transcription are billed to your account.</p>
  </section>`;
}
async function saveSpeechKey() {
  const prov = $("#c-sprov").value, raw = $("#c-skey").value.trim(), old = SpeechKey.get();
  const key = raw || (old && old.provider === prov ? old.key : "");
  if (!key) { $("#c-skey-note").textContent = "Paste your speech API key first."; return; }
  speechBusy = true; render();
  let msg;
  try {   // listing models is free and checks the key without sending audio
    const P = SPEECH[prov];
    const r = await fetch(speechBase(P) + "/models", {headers: P.auth(key), referrerPolicy: "no-referrer", credentials: "omit"});
    const scoped = !r.ok && P.scoped && P.scoped(await r.json().catch(() => ({})));
    if (r.ok || scoped) { SpeechKey.set({provider: prov, key}); useSpeechKey(true); vaultSave();
      msg = scoped ? "Key accepted. It is limited to some endpoints, so it will be fully checked on your first dictated answer." : "Speech key works."; }
    else msg = speechErr(r.status);
  } catch (e) { msg = "Couldn't reach " + SPEECH[prov].name + ". Try again."; }
  speechBusy = false; render(); $("#c-skey-note").textContent = msg;
}

/* ---------- intake: the job listing and resume the interview is built from ---------- */
let INTAKE = {listing: "", provider: "anthropic", model: "", quick: ""};
let DRAFT = null;          // generated pack waiting for review
let buildBusy = false, keyBusy = false, keyPrev = null;   // keyPrev: the key in use before a check (checkKey)
// The key in use: while a new one is being checked it isn't yet, so the cards keep showing the one before it.
const keyInUse = () => keyBusy ? keyPrev : Key.get();
const saveIntakeSoon = (() => { let t; return () => { clearTimeout(t); t = setTimeout(() => Store.save("intake", INTAKE), 500); }; })();
const saveResumeSoon = (() => { let t; return () => { clearTimeout(t); t = setTimeout(() => Store.save("resume", {text: RESUME, ts: Date.now()}), 500); }; })();

// A provider is offered only when it can be used: GadgetCraft needs the API address from /api/config.
const provOk = id => !!PROVIDERS[id] && (!PROVIDERS[id].account || !!CFG.gcApi);
// The provider the card shows: the key in use, else the last pick, else the default.
function cardProv() {
  const k = Key.get(), p = (k && k.provider) || INTAKE.provider || "anthropic";
  return provOk(p) ? p : "anthropic";
}

/* ---------- GadgetCraft sign-in (plan credits): an emailed code, then the account cookie ---------- */
const GC = {me: null, step: "email", email: "", known: false, busy: false, unreachable: false};
const GC_UNKNOWN = "unknown";   // gcMe could not tell: network error, timeout or an unexpected reply
const GC_ACCOUNT = "https://gadgetcraft.cloud/account";
const gcFetch = (path, body) => fetch(CFG.gcApi + path, body === undefined
  ? {credentials: "include", referrerPolicy: "no-referrer", signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined}
  : {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body), credentials: "include", referrerPolicy: "no-referrer"});
// The signed-in account (/v1/me); null only for a real 401 (or no API configured); GC_UNKNOWN when it can't tell.
async function gcMe() {
  if (!CFG.gcApi) return null;
  try {
    const r = await gcFetch("/v1/me");
    if (r.status === 401) return null;
    const j = r.ok ? await r.json().catch(() => null) : null;
    return j && j.email ? j : GC_UNKNOWN;
  } catch (e) { return GC_UNKNOWN; }
}
// " · about 46 interviews" from /v1/me's credits.interviews (whole interviews
// the credits left pay for; GadgetCraft works it out). Nothing from an older
// server that doesn't send it.
function gcInterviewsLeft(c) {
  const n = c && Number.isInteger(c.interviews) && c.interviews >= 0 ? c.interviews : null;
  if (n === null) return "";
  return n === 0 ? " · not enough for an interview" : ` · about ${n} interview${n === 1 ? "" : "s"}`;
}
function gcCard() {
  const me = GC.me, busy = GC.busy ? "disabled" : "", k = Key.get(), inUse = !!(k && k.provider === "gadgetcraft");
  // Also offered while the unlocked saved keys hold GadgetCraft back, so that choice can be dropped from them
  // (locked, replaced or deleted saved keys can't be saved to, so then it isn't offered).
  const STOP = '<button class="gc-btn btn" data-act="c-key-clear">Stop using GadgetCraft</button>', held = !!(VAULT.heldAi && VAULT.key);
  const stopBtn = inUse || held ? STOP : "", heldBtn = held ? STOP : "";   // the no-plan card offers it for a held choice only
  let body;
  if (!me && GC.unreachable) body = `<p class="note">Couldn't reach GadgetCraft to check your sign-in.</p>
    <div class="row"><button class="gc-btn btn" data-act="c-gc-retry">Try again</button></div>`;
  else if (me && !gcProviderOn()) body = `<p>Signed in as ${esc(me.email)}</p><p class="note">${esc(GC_PROVIDER_OFF)}</p>
    <div class="row"><button class="gc-btn btn" data-act="c-gc-recheck" ${busy}>Check again</button>
      ${stopBtn}
      <button class="gc-btn btn" data-act="c-gc-out" ${busy}>Sign out</button><a class="note" href="${GC_ACCOUNT}" target="_blank" rel="noopener">Manage plan</a></div>`;
  else if (me && me.tier) body = `<p>Signed in as ${esc(me.email)} · ${esc(me.tier_title || me.tier)} · ${esc(me.credits ? me.credits.left : 0)} credits left this month${gcInterviewsLeft(me.credits)}</p>
    <div class="row"><button class="gc-btn gc-btn--primary btn pri" data-act="c-gc-use" ${keyBusy ? "disabled" : ""}>${keyBusy ? "Checking..." : "Use GadgetCraft"}</button>
      ${stopBtn}
      <button class="gc-btn btn" data-act="c-gc-out" ${busy}>Sign out</button><a class="note" href="${GC_ACCOUNT}" target="_blank" rel="noopener">Manage plan</a></div>`;
  else if (me) body = `<p>Signed in as ${esc(me.email)}</p><p class="note">${esc(errCopy({code: "needs_plan"}))}</p>
    <div class="row"><a class="gc-btn gc-btn--primary btn pri" href="${GC_ACCOUNT}" target="_blank" rel="noopener">Upgrade</a>
      <button class="gc-btn btn" data-act="c-gc-recheck" ${busy}>Check again</button>
      ${heldBtn}
      <button class="gc-btn btn" data-act="c-gc-out" ${busy}>Sign out</button></div>`;
  else if (GC.step === "code") body = `<div class="field"><label for="c-gc-code">Code<small>We emailed a code to ${esc(GC.email)}.</small></label>
      <input id="c-gc-code" class="gc-input" type="text" inputmode="text" autocapitalize="characters" autocomplete="one-time-code" spellcheck="false"></div>
    <div class="field"><label for="c-gc-stay">Stay signed in on this device</label><input id="c-gc-stay" type="checkbox"></div>
    <div class="row"><button class="gc-btn gc-btn--primary btn pri" data-act="c-gc-confirm" ${busy}>Sign in</button>
      <button class="gc-btn btn" data-act="c-gc-back" ${busy}>Use another email</button></div>`;
  else body = `<div class="field"><label for="c-gc-email">Email<small>Sign in to your GadgetCraft account with a code sent to this address.</small></label>
      <input id="c-gc-email" class="gc-input" type="email" autocomplete="email" spellcheck="false" value="${esc(GC.email)}"></div>
    <div class="row"><button class="gc-btn gc-btn--primary btn pri" data-act="c-gc-start" ${busy}>Email me a code</button></div>`;
  return `${body}<p class="note" id="c-gc-note"></p>
    <p class="note" id="c-key-note"></p>
    <p class="note">Your interview text goes from your browser to GadgetCraft, which passes it to Anthropic and keeps no copy. Credits come from your GadgetCraft plan.</p>`;
}
const GC_ERRORS = {bad_code: "That code is wrong or has expired.", too_many_tries: "Too many wrong codes. Wait an hour, or ask for a new code from another network.",
  bad_email: "That email address doesn't look right."};
async function gcStart() {
  const inp = $("#c-gc-email"), email = inp ? inp.value.trim() : "", note = () => $("#c-gc-note");
  if (GC.busy) return;
  if (!email) { note().textContent = "Enter your email address."; return; }
  GC.email = email; GC.busy = true; render(); note().textContent = "Checking you're not a bot...";
  let msg = "";
  try {
    const token = await turnstileToken(note(), "login");
    note().textContent = "Sending a code...";
    const r = await gcFetch("/v1/auth/start", {email, turnstile: token});
    dropTurnstile();   // tokens are single-use
    const j = await r.json().catch(() => ({}));
    if (r.ok) { GC.step = "code"; msg = "Check your email for the code."; }
    else msg = j.error === "turnstile" ? FETCH_ERRORS.turnstile : GC_ERRORS[j.error] || "Couldn't send a code. Try again.";
  } catch (e) { dropTurnstile(); msg = (e && e.message) || "Couldn't reach GadgetCraft. Try again."; }
  GC.busy = false; render(); note().textContent = msg;
}
async function gcConfirm() {
  const code = ($("#c-gc-code") || {}).value || "", stay = !!($("#c-gc-stay") || {}).checked, note = () => $("#c-gc-note");
  if (GC.busy) return;
  if (!code.trim()) { note().textContent = "Enter the code from the email."; return; }
  GC.busy = true; render();
  let msg = "";
  try {
    const r = await gcFetch("/v1/auth/confirm", {email: GC.email, code: code.trim(), stay});
    const j = await r.json().catch(() => ({}));
    if (r.ok && j.me) { gcSetMe(j.me); GC.step = "email"; GC.known = true; GC.unreachable = false; msg = j.me.tier ? "Signed in." : ""; }
    else msg = GC_ERRORS[j.error] || "Couldn't sign in. Try again.";
  } catch (e) { msg = "Couldn't reach GadgetCraft. Try again."; }
  GC.busy = false; render(); note().textContent = msg;
}
async function gcSignOut() {
  GC.busy = true; render();
  try { await gcFetch("/v1/auth/logout", {}); } catch (e) {}
  GC.me = null; GC.step = "email"; GC.busy = false;
  gcSeen(null); vaultForget();   // the derived key goes with the sign-in, so another account never gets these keys
  gcDropKey();
  render();
}
async function useGadgetCraft() {
  if (!CFG.gcApi) return;
  // Only a real /v1/me saying off stops it here; with none (or unknown) the server answers provider_off itself.
  if (GC.me && GC.me !== GC_UNKNOWN && !gcProviderOn()) { const n = $("#c-key-note"); if (n) n.textContent = GC_PROVIDER_OFF; return; }
  await checkKey({provider: "gadgetcraft"}, "GadgetCraft is in use for this tab.");
}

/* ---------- saved keys: the AI and speech keys, encrypted in this tab with a passphrase (vault.js) and kept in the GadgetCraft account ---------- */
const GC_SEEN = "irack:gc";   // sessionStorage: this tab was signed in, so a reload checks the sign-in (and the saved keys) again
const VAULT = {state: "none", row: null, key: null, step: "", busy: false, again: false, who: null, heldAi: null};   // who: the account email the vault belongs to; heldAi: a saved AI choice not applied (GadgetCraft without a plan)
const VAULT_COPY = {
  none: "Save your AI and speech keys to your GadgetCraft account, locked with a passphrase only you know. GadgetCraft can't read them. If you forget the passphrase they can't be recovered: delete them and paste your keys again.",
  open: "Your keys are saved to your account. Changes to your keys are saved there too.",
  wrong: "That passphrase doesn't open your saved keys.",
  conflict: "Your saved keys were changed on another device, so this tab now uses those.",
  unreachable: "Couldn't reach GadgetCraft. The keys in this tab still work.",
  replaced: "Your saved keys were replaced on another device. Unlock them with that device's passphrase. The keys in this tab still work.",
  deleted: "Your saved keys were deleted on another device. The keys in this tab still work.",
  noPlan: "Your saved keys use GadgetCraft credits, but this account has no plan. Pick another provider under Your AI."};
let VAULT_NOTE = "";
// Vault work can finish late (600,000 PBKDF2 rounds, network): redraw only on the Your job tab, never mid-interview.
const vaultRender = () => { if (view === "intake") render(); };
// GadgetCraft credits can be switched off by the account service; only a real /v1/me saying true turns them on.
const gcProviderOn = () => !!(GC.me && GC.me !== GC_UNKNOWN && GC.me.features && GC.me.features.gadgetcraft_provider === true);
const GC_PROVIDER_OFF = "GadgetCraft credits aren't available right now.";
const vaultOn = () => !!(CFG.gcApi && GC.me && GC.me !== GC_UNKNOWN && GC.me.features && GC.me.features.vault === true);
const vaultFetch = (method, body) => fetch(CFG.gcApi + "/v1/vault", {method, credentials: "include", referrerPolicy: "no-referrer",
  ...(body ? {headers: {"content-type": "application/json"}, body: JSON.stringify(body)} : {})});
const gcWho = () => (GC.me && GC.me !== GC_UNKNOWN ? GC.me.email : null);
const vaultContents = () => ({v: 1, ai: Key.get() || VAULT.heldAi, speech: SpeechKey.get()});
function gcSeen(me) { try { if (me && me !== GC_UNKNOWN) sessionStorage.setItem(GC_SEEN, "1"); else if (me === null) sessionStorage.removeItem(GC_SEEN); } catch (e) {} }
// Every place that learns who is signed in comes through here: a different account (or none) forgets the vault.
function gcSetMe(me) {
  GC.me = me; gcSeen(me); syncSetMe(me);
  if (!me || (me !== GC_UNKNOWN && me.email !== VAULT.who)) vaultForget();
  if (vaultOn()) { VAULT.who = me.email; if (!VAULT.key) vaultLoad(); }
  // GadgetCraft credits switched off: stop using them, but never under a running interview (the next load clears it).
  // With the saved keys unlocked, the dropped choice is held, so a later save keeps it and it returns when credits do.
  if (me && me !== GC_UNKNOWN && !gcProviderOn() && view === "intake") {
    const dropped = gcDropKey();
    if (dropped && VAULT.key) VAULT.heldAi = dropped;   // the card says why (vaultHeldNote); an unrelated note stays
  }
  // Credits back on: the GadgetCraft choice the unlocked vault held back goes into use, unless another key is in use.
  const held = VAULT.heldAi;
  if (held && VAULT.key && PROVIDERS[held.provider] && PROVIDERS[held.provider].account && me && me !== GC_UNKNOWN && me.tier && gcProviderOn()
    && !Key.get() && view === "intake") { VAULT.heldAi = null; Key.set(held); useKey(held); }
}
// Stops using GadgetCraft credits in this tab (a key from another provider stays). Returns the key it dropped, if any.
function gcDropKey() { const k = Key.get(); if (k && k.provider === "gadgetcraft") { Key.clear(); SAMPLE = null; CFG.aiName = "the AI"; return k; } return null; }
// Why the unlocked saved keys hold GadgetCraft back, in vaultApply's order (no plan first). "" when nothing is held,
// the saved keys aren't unlocked, another provider's key is in use (a save writes that key over the held one), or
// nothing stops it. A GadgetCraft key a running interview kept still gets its reason.
// Worked out each time the card is drawn and never stored, so it can't go stale as the plan, switch or key changes.
function vaultHeldNote() {
  const k = keyInUse();
  if (!VAULT.heldAi || !VAULT.key || (k && !(PROVIDERS[k.provider] && PROVIDERS[k.provider].account))) return "";
  const me = GC.me;
  return !(me && me !== GC_UNKNOWN && me.tier) ? VAULT_COPY.noPlan : !gcProviderOn() ? GC_PROVIDER_OFF : "";
}
// What the Saved keys card says: a one-off note (couldn't reach, conflict...) first, else why a choice is held.
const vaultNoteShown = () => VAULT_NOTE || vaultHeldNote();
// Re-reads /v1/me before a write that could land on the wrong account: the cookie is shared, so another tab
// may have signed in as someone else. True when the same account is still signed in (or GadgetCraft can't say).
async function gcStill(who) {
  const me = await gcMe();
  if (me === GC_UNKNOWN || (me && me.email === who)) return true;
  if (me) { gcSetMe(me); GC.known = true; } else vaultSignedOut();
  vaultRender();
  return false;
}
function vaultForget() { Object.assign(VAULT, {state: "none", row: null, key: null, step: "", busy: false, again: false, who: null, heldAi: null}); VAULT_NOTE = ""; }
function vaultSignedOut() { GC.me = null; GC.known = false; GC.step = "email"; gcSeen(null); vaultForget(); }
// The keys from an unlocked vault go into use the way pasted keys do, without the test request (an unlock costs nothing).
function vaultApply(obj) {
  const ai = obj && obj.ai, sp = obj && obj.speech;
  VAULT.heldAi = null;
  if (ai && PROVIDERS[ai.provider]) {
    // Held back (kept in the vault): credits need a plan, and can be switched off. When the card has a reason to give,
    // it replaces an earlier one-off note; with another key in use there is none, so that note (a conflict, say) stays.
    if (PROVIDERS[ai.provider].account && !(GC.me && GC.me !== GC_UNKNOWN && GC.me.tier && gcProviderOn())) {
      VAULT.heldAi = ai; if (view === "intake") gcDropKey(); if (!keyBusy && vaultHeldNote()) VAULT_NOTE = "";   // mid-check, a one-off note stays
    }
    else { Key.set(ai); useKey(ai); }
  }
  if (sp && SPEECH[sp.provider] && sp.key) { SpeechKey.set(sp); SPROV = sp.provider; useSpeechKey(true); }
}
// Reads the account's vault: "locked" when there is one, "none" when not, "unknown" when GadgetCraft can't say.
// A second call while a load for the same account runs gets that same load. While an unlock, setup or save is
// under way (busy) nothing new is read: replacing VAULT.row then would make a correct unlock fail.
let VAULT_LOADING = null;
function vaultLoad() {
  const who = gcWho();
  if (VAULT_LOADING && VAULT_LOADING.who === who) return VAULT_LOADING.p;
  if (!vaultOn() || VAULT.key || VAULT.busy) return Promise.resolve();
  const p = vaultLoadNow(who).finally(() => { if (VAULT_LOADING && VAULT_LOADING.p === p) VAULT_LOADING = null; });
  VAULT_LOADING = {who, p};
  return p;
}
async function vaultLoadNow(who) {
  let state = "unknown", row = null, status = 0;
  VAULT.busy = true;
  try {
    const r = await vaultFetch("GET");
    status = r.status;
    if (r.status === 404) state = "none";
    else if (r.ok) { row = await r.json(); state = row && row.blob && row.salt ? "locked" : "unknown"; }
  } catch (e) {}
  if (gcWho() !== who || VAULT.key) {   // signed out, another account, or unlocked meanwhile
    if (VAULT.who === who) VAULT.busy = false;   // not forgotten (e.g. a needs_plan reply cleared GC.me only): don't leave the card stuck
    return;
  }
  VAULT.busy = false;
  if (status === 401) { vaultSignedOut(); vaultRender(); return; }
  VAULT.state = state; VAULT.row = state === "locked" ? row : null;
  if (state !== "none") VAULT.step = "";
  if (VAULT_NOTE === VAULT_COPY.unreachable) VAULT_NOTE = "";
  vaultRender();
}
async function vaultSetup(p1, p2) {
  const err = vaultPassCheck(p1, p2);
  if (err) { VAULT_NOTE = err; vaultRender(); return false; }
  if (!vaultOn() || VAULT.busy) return false;
  const who = gcWho();
  VAULT.busy = true; VAULT_NOTE = ""; vaultRender();
  try {
    const salt = vaultSalt(), key = await vaultDerive(p1, salt);
    const row = {blob: await vaultSeal(key, vaultContents()), salt: b64(salt), kdf: VAULT_KDF};
    if (!(await gcStill(who))) return false;
    const r = await vaultFetch("PUT", {...row, version: 1});
    const j = await r.json().catch(() => ({}));
    if (gcWho() !== who) return false;
    if (r.ok) { Object.assign(VAULT, {key, row: {...row, version: j.version, updated_at: j.updated_at}, state: "open", step: ""}); if (SYNC.wantOn) { SYNC.wantOn = false; SYNC.work = SYNC.work.then(() => syncSwitch(true)).catch(() => {}); } else syncAfterUnlock(); return true; }
    if (r.status === 401) vaultSignedOut();
    else if (r.status === 409) { VAULT.busy = false; await vaultLoad(); }   // another device saved keys first: unlock those instead
    else VAULT_NOTE = VAULT_COPY.unreachable;
  } catch (e) { VAULT_NOTE = VAULT_COPY.unreachable; }
  finally { VAULT.busy = false; vaultRender(); }
  return false;
}
async function vaultUnlock(pass) {
  const row = VAULT.row, who = gcWho();
  if (!vaultOn() || VAULT.state !== "locked" || !row || VAULT.busy) return false;
  VAULT.busy = true; VAULT_NOTE = ""; vaultRender();
  try {
    const key = await vaultDerive(String(pass || ""), unb64(row.salt));
    const obj = await vaultOpen(key, row.blob);
    if (gcWho() !== who || VAULT.row !== row) return false;
    Object.assign(VAULT, {key, state: "open"});
    vaultApply(obj);
    syncAfterUnlock();
    return true;
  } catch (e) { VAULT_NOTE = VAULT_COPY.wrong; return false; }
  finally { VAULT.busy = false; vaultRender(); }
}
// Re-encrypts this tab's keys and saves them, while unlocked. A 409 never overwrites: see vaultAdopt.
// keepNote: a save that works leaves "Couldn't reach GadgetCraft" alone (it reports a failed delete, not this save).
async function vaultSave(keepNote) {
  if (VAULT.state !== "open" || !VAULT.key || !vaultOn()) return;
  if (VAULT.busy) { VAULT.again = true; return; }
  const who = gcWho(), key = VAULT.key, row = VAULT.row;
  VAULT.busy = true;
  try {
    const blob = await vaultSeal(key, vaultContents());
    const r = await vaultFetch("PUT", {blob, salt: row.salt, kdf: row.kdf, version: row.version + 1});
    const j = await r.json().catch(() => ({}));
    if (gcWho() !== who || VAULT.key !== key) return;
    if (r.ok) { VAULT.row = {...row, blob, version: j.version, updated_at: j.updated_at}; if (!keepNote && VAULT_NOTE === VAULT_COPY.unreachable) VAULT_NOTE = ""; }
    else if (r.status === 401) vaultSignedOut();
    else if (r.status === 409) await vaultAdopt(key, row.salt, who);
    else VAULT_NOTE = VAULT_COPY.unreachable;
  } catch (e) { VAULT_NOTE = VAULT_COPY.unreachable; }
  finally {
    VAULT.busy = false; vaultRender();
    if (VAULT.again) { VAULT.again = false; vaultSave(); }
  }
}
// Another device saved first. Same passphrase (same salt): use its keys. A new passphrase: lock on that vault,
// keeping this tab's keys. Deleted there: back to setup. GadgetCraft unreachable: stay unlocked; the next save retries.
async function vaultAdopt(key, salt, who) {
  VAULT.again = false;
  if (!(await gcStill(who))) return;
  let r = null, row = null;
  try { r = await vaultFetch("GET"); row = r.ok ? await r.json() : null; } catch (e) { r = null; }
  if (gcWho() !== who || VAULT.key !== key) return;
  if (r && r.status === 401) { vaultSignedOut(); return; }
  if (!r || (!r.ok && r.status !== 404)) { VAULT_NOTE = VAULT_COPY.unreachable; return; }
  if (r.status === 404) { Object.assign(VAULT, {key: null, row: null, state: "none", step: ""}); VAULT_NOTE = VAULT_COPY.deleted; return; }
  if (row && row.salt === salt) {
    try {
      const obj = await vaultOpen(key, row.blob);
      if (gcWho() !== who || VAULT.key !== key) return;
      VAULT.row = row; VAULT_NOTE = VAULT_COPY.conflict; vaultApply(obj);
      return;
    } catch (e) {}
    if (gcWho() !== who || VAULT.key !== key) return;
  }
  if (row && row.blob && row.salt) { Object.assign(VAULT, {key: null, row, state: "locked"}); VAULT_NOTE = VAULT_COPY.replaced; return; }
  Object.assign(VAULT, {key: null, row: null, state: "unknown"}); VAULT_NOTE = "";
  VAULT.busy = false;
  await vaultLoad();
}
function vaultLock() { Object.assign(VAULT, {key: null, again: false, heldAi: null}); if (VAULT.row) VAULT.state = "locked"; VAULT_NOTE = ""; vaultRender(); }
async function vaultDelete() {
  if (!vaultOn() || VAULT.busy) return;
  const who = gcWho();
  VAULT.busy = true; VAULT_NOTE = ""; vaultRender();
  try {
    const r = await vaultFetch("DELETE");
    if (gcWho() !== who) return;
    if (r.ok) { vaultForget(); SYNC.on = false; syncSetPending([]); }   // the keys in this tab stay; GadgetCraft deleted synced history too
    else if (r.status === 401) vaultSignedOut();
    else VAULT_NOTE = VAULT_COPY.unreachable;
  } catch (e) { VAULT_NOTE = VAULT_COPY.unreachable; }
  finally {   // a save asked for meanwhile (Forget key, Stop using GadgetCraft) runs now if the saved keys are still there;
    VAULT.busy = false; vaultRender();   // a failed delete's note stays
    if (VAULT.again) { VAULT.again = false; vaultSave(true); }
  }
}
function vaultCard() {
  if (!vaultOn()) return "";
  const busy = VAULT.busy ? "disabled" : "", del = `<button class="gc-btn btn danger" data-act="c-vault-delete" ${busy}>Delete saved keys</button>`;
  let body;
  if (VAULT.state === "unknown") body = `<p class="note">${esc(VAULT_COPY.unreachable)}</p>
    <div class="row"><button class="gc-btn btn" data-act="c-vault-retry" ${busy}>Try again</button></div>`;
  else if (VAULT.state === "open") body = `<p>${esc(VAULT_COPY.open)}</p>
    <div class="row"><button class="gc-btn btn" data-act="c-vault-lock" ${busy}>Lock</button>${del}</div>`;
  else if (VAULT.state === "locked") body = `<div class="field"><label for="c-vault-pass">Unlock saved keys</label>
      <input id="c-vault-pass" class="gc-input" type="password" autocomplete="current-password" spellcheck="false"></div>
    <div class="row"><button class="gc-btn gc-btn--primary btn pri" data-act="c-vault-unlock" ${busy}>Unlock</button>${del}</div>`;
  else if (VAULT.step === "setup") body = `<p class="note">${esc(VAULT_COPY.none)}</p>
    <div class="field"><label for="c-vault-p1">Passphrase<small>At least 10 characters.</small></label>
      <input id="c-vault-p1" class="gc-input" type="password" autocomplete="new-password" spellcheck="false"></div>
    <div class="field"><label for="c-vault-p2">Passphrase again</label>
      <input id="c-vault-p2" class="gc-input" type="password" autocomplete="new-password" spellcheck="false"></div>
    <div class="row"><button class="gc-btn gc-btn--primary btn pri" data-act="c-vault-setup" ${busy}>Save my keys to my account</button>
      <button class="gc-btn btn" data-act="c-vault-cancel" ${busy}>Cancel</button></div>`;
  else body = `<p class="note">${esc(VAULT_COPY.none)}</p>
    <div class="row"><button class="gc-btn gc-btn--primary btn pri" data-act="c-vault-start" ${busy}>Save my keys to my account</button></div>`;
  return `<section class="gc-card card"><h2>Saved keys</h2>${body}<p class="note" id="c-vault-note">${esc(vaultNoteShown())}</p>${syncCardHtml()}</section>`;
}
// Reads a passphrase field and empties it straight away.
function takeField(id) { const f = $("#" + id); if (!f) return ""; const v = f.value; f.value = ""; return v; }

/* ---------- synced history: every interview and one profile, encrypted with the saved-keys key (sync.js), kept in the GadgetCraft account ---------- */
const SYNC_PENDING = "irack:sync:pending";   // sessionStorage: changes not on GadgetCraft yet, {who, list: [{op: "put"|"del", id}]}
const SYNC_COPY = {
  remoteOff: "Sync was switched off on another device. This browser keeps its data.",
  vaultChanged: "Your saved keys changed on another device. Unlock again to keep syncing.",
  tooBig: "An interview is too big to sync (over 512 KB). It stays in this browser.",
  took: "This browser took the settings, question pool, resume and job from your account.",
  setFirst: "Set a passphrase first. It locks your saved keys and your synced history.",
  off: "Sync is off. The copies on your account were deleted. This browser keeps its data.",
  noVault: "Set up saved keys first, then turn on sync."};
// The list survives a reload (the vault is locked after every reload) and belongs to the account that made it.
function syncReadPending() {
  try {
    const v = JSON.parse(sessionStorage.getItem(SYNC_PENDING));
    const list = v && Array.isArray(v.list) ? v.list.filter(e => e && (e.op === "put" || e.op === "del") && syncIdOk(e.id)) : [];
    return {who: v && typeof v.who === "string" ? v.who : null, list};
  } catch (e) { return {who: null, list: []}; }
}
const SYNC_SAVED = syncReadPending();
const SYNC = {on: false, who: null, pendingWho: SYNC_SAVED.who, flushing: null, again: false, pending: SYNC_SAVED.list, note: "", timer: null, work: Promise.resolve(), switching: false, wantOn: false};
function syncSetPending(list) { SYNC.pending = list; try { sessionStorage.setItem(SYNC_PENDING, JSON.stringify({who: SYNC.pendingWho, list})); } catch (e) {} }
function syncQueue(op, id) { syncSetPending(pendingAdd(SYNC.pending, op, id)); }
const syncFeature = () => !!(vaultOn() && GC.me.features.history_sync === true);
const syncActive = () => syncFeature() && SYNC.on && VAULT.state === "open" && !!VAULT.key;
const syncWanted = () => syncFeature() && SYNC.on;   // the account syncs: changes are queued even while locked
const syncFetch = (method, path, body) => fetch(CFG.gcApi + "/v1/history" + path, {method, credentials: "include", referrerPolicy: "no-referrer",
  ...(body ? {headers: {"content-type": "application/json"}, body: JSON.stringify(body)} : {})});
// Ids the account trimmed, never uploaded again. Kept per account ({who, ids}) and forgotten when sync goes off,
// because the account forgets them too.
const syncTrimmedIds = () => { const v = Local.all().sync_trimmed; return v && v.who === SYNC.who && Array.isArray(v.ids) ? v.ids : []; };
function syncAddTrimmed(ids) {
  const have = syncTrimmedIds(), add = ids.filter(id => !have.includes(id));
  if (add.length) Local.put("sync_trimmed", {who: SYNC.who, ids: have.concat(add)});
}
// Sync went off (here, elsewhere, or for this account): nothing more to send, no timer, no trimmed list.
function syncStopped() { syncSetPending([]); if (SYNC.timer) { clearTimeout(SYNC.timer); SYNC.timer = null; } Local.drop("sync_trimmed"); }
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
// From gcSetMe: the account's one switch. Off (or another account, or signed out) drops what was waiting.
function syncSetMe(me) {
  if (me === GC_UNKNOWN) return;
  const on = !!(me && me.history && me.history.sync_on), who = me ? me.email : null;
  if (SYNC.on && !on && who === SYNC.who && SYNC.pending.length) SYNC.note = SYNC_COPY.remoteOff;
  // Kept across a page load for the same account; dropped when sync is off or another account signs in.
  if (!on || who !== SYNC.pendingWho) { SYNC.pendingWho = who; syncStopped(); }
  SYNC.on = on; SYNC.who = who;
}
function syncRemoteOff() {
  if (SYNC.on && !SYNC.switching) SYNC.note = SYNC_COPY.remoteOff;   // this browser's own switch-off says so itself
  SYNC.on = false; syncStopped();
}
// After an unlock or setup: merge with the account, then send what's waiting. SYNC.work is the running job.
function syncAfterUnlock() {
  if (!syncActive()) return SYNC.work;
  return (SYNC.work = SYNC.work.then(async () => { await syncMerge(); await syncFlush(); }).catch(() => {}));
}
async function syncMerge() {
  if (!syncActive()) return;
  const who = gcWho(), key = VAULT.key;
  let j = null;
  try {
    const r = await syncFetch("GET", "");
    if (r.status === 401) { vaultSignedOut(); vaultRender(); return; }
    if (r.ok) j = await r.json();
  } catch (e) {}
  if (gcWho() !== who || VAULT.key !== key) return;
  if (!j) { SYNC.note = VAULT_COPY.unreachable; vaultRender(); return; }
  if (!j.sync_on) { syncRemoteOff(); vaultRender(); return; }
  const items = [], bad = []; let profile = null;
  for (const it of Array.isArray(j.items) ? j.items : []) {
    if (!it || !syncIdOk(it.id)) continue;
    try { const obj = await syncOpen(key, it.id, it.blob); if (it.id === "profile") profile = obj; else items.push({id: it.id, obj}); }
    catch (e) { bad.push(it.id); }
  }
  if (gcWho() !== who || VAULT.key !== key) return;
  const serverGone = (Array.isArray(j.gone) ? j.gone : []).filter(g => g && syncIdOk(g.id));
  syncAddTrimmed(serverGone.filter(g => g.reason === "trimmed").map(g => g.id));
  // Deletes made here that haven't reached the account yet count as deleted, so the merge never brings them back.
  const localDeleted = SYNC.pending.filter(e => e.op === "del").map(e => ({id: e.id, reason: "deleted"}));
  const gone = localDeleted.concat(serverGone.filter(g => !localDeleted.some(x => x.id === g.id)));
  for (const id of syncTrimmedIds()) if (!gone.some(g => g.id === id)) gone.push({id, reason: "trimmed"});
  const d = Local.all(), seen = d.sync_seen === who;
  const local = Object.entries(d).filter(([k, v]) => k.startsWith("s_") && v && v.id === k).map(([, v]) => v);
  const plan = planSyncMerge({local, items, bad, gone, profile, profileTs: Number(d.profile_ts) || 0, seen});
  for (const id of plan.drops) Local.drop(id);
  for (const [id, obj] of plan.saves) Local.put(id, obj);
  if (plan.takeProfile) {
    for (const [id, obj] of profileSaves(profile, {defaults: DEFAULTS, checkPack: v => PackCheck.checkJob(v, builtinIds())})) Local.put(id, obj);
    Local.put("profile_ts", Number(profile.saved_at) || 0);
  }
  // A change queued while locked never goes over a server copy this browser can't read (counted in the banner instead).
  if (bad.length) syncSetPending(SYNC.pending.filter(e => !(e.op === "put" && bad.includes(e.id))));
  for (const id of plan.uploads) syncQueue("put", id);
  if (plan.uploadProfile) syncQueue("put", "profile");
  Local.put("sync_seen", who);
  Store.loadCloud(); applyJob();
  const s = plan.summary, bits = [];
  if (s.added) bits.push("added " + plural(s.added, "interview", "interviews"));
  if (s.replacedCopies) bits.push(`updated ${plural(s.replacedCopies, "interview", "interviews")} with more feedback`);
  let t = "Synced with your account." + (bits.length ? " " + bits.join(", ").replace(/^./, c => c.toUpperCase()) + "." : "");
  if (s.removed) t += ` Removed ${plural(s.removed, "interview", "interviews")} deleted on another device.`;
  if (plan.takeProfile && !seen) t += " " + SYNC_COPY.took;
  if (s.bad) t += ` ${plural(s.bad, "synced item", "synced items")} couldn't be read and ${s.bad === 1 ? "was" : "were"} skipped.`;
  if (!Local.remember()) t += " Remember on this device is off, so it lasts only until you close this tab.";
  banner(t);
  vaultRender();
}
// Sends what's waiting, oldest first. An entry leaves the list only on success, or when the account says it never will succeed.
// A call while a flush runs gets that flush, which goes round once more for anything queued meanwhile
// (not after a failure: that waits for the next save, unlock or online event).
function syncFlush() {
  if (SYNC.flushing) { SYNC.again = true; return SYNC.flushing; }
  if (!syncActive() || !SYNC.pending.length) return Promise.resolve();
  SYNC.flushing = (async () => {
    try { let stopped; do { SYNC.again = false; stopped = await syncFlushOnce(); } while (!stopped && SYNC.again && syncActive() && SYNC.pending.length); }
    finally { SYNC.flushing = null; vaultRender(); }
  })();
  return SYNC.flushing;
}
async function syncFlushOnce() {
  const who = gcWho(), key = VAULT.key;
  while (SYNC.pending.length && syncActive() && VAULT.key === key && gcWho() === who) {
    const e = SYNC.pending[0];
    if (await syncSend(e, key) === "stop") return true;
    syncSetPending(SYNC.pending.filter(x => x !== e));
  }
  return false;
}
// One request. "done" removes the entry; "stop" keeps it (and the rest) for the next try.
async function syncSend(e, key) {
  let body = null;
  if (e.op === "put") {
    if (syncTrimmedIds().includes(e.id)) return "done";
    let obj;
    if (e.id === "profile") obj = buildProfile(collectBackupState(), Number(Local.all().profile_ts) || Date.now(), DEFAULTS);
    else { obj = Local.all()[e.id]; if (!obj) return "done"; }   // deleted here meanwhile: never sent empty
    try { body = {blob: await syncSeal(key, e.id, obj), vault_tag: await syncTag(VAULT.row.salt)}; } catch (err) { return "stop"; }
  }
  let r, j;
  try { r = await syncFetch(e.op === "put" ? "PUT" : "DELETE", "/" + encodeURIComponent(e.id), body); j = await r.json().catch(() => ({})); }
  catch (err) { return "stop"; }
  if (r.ok) {
    if (Array.isArray(j.trimmed) && j.trimmed.length) {
      syncAddTrimmed(j.trimmed);
      banner(`Your oldest ${j.trimmed.length === 1 ? "interview was" : j.trimmed.length + " interviews were"} removed from your account to stay under 2 MB. ${j.trimmed.length === 1 ? "It's" : "They're"} still in this browser.`);
    }
    return "done";
  }
  if (r.status === 401) { vaultSignedOut(); return "stop"; }
  if (r.status === 409 && j.error === "sync_off") { syncRemoteOff(); return "stop"; }
  if (r.status === 409 && j.error === "vault_changed") { vaultLock(); VAULT_NOTE = SYNC_COPY.vaultChanged; return "stop"; }
  if (r.status === 410) { if (j.reason === "trimmed") syncAddTrimmed([e.id]); return "done"; }
  if (r.status === 413) { SYNC.note = SYNC_COPY.tooBig; return "done"; }
  return "stop";
}
// The account's one switch. On needs the vault unlocked (and set up first if there is none), then merges.
// Off deletes the copies on GadgetCraft and stops every browser; each keeps its own data.
async function syncSwitch(on) {
  if (!syncFeature() || SYNC.switching) return;
  if (on && VAULT.state !== "open") {
    if (VAULT.state === "none") { SYNC.wantOn = true; VAULT.step = "setup"; VAULT_NOTE = SYNC_COPY.setFirst; }
    vaultRender(); return;
  }
  const who = gcWho();
  SYNC.switching = true; SYNC.note = ""; vaultRender();
  try {
    const r = await syncFetch("PUT", "/sync", {on});
    const j = await r.json().catch(() => ({}));
    if (gcWho() !== who) return;
    if (r.status === 401) { vaultSignedOut(); return; }
    if (!r.ok) { SYNC.note = j.error === "no_vault" ? SYNC_COPY.noVault : VAULT_COPY.unreachable; return; }
    SYNC.on = !!j.sync_on; SYNC.who = who;
    if (!SYNC.on) { syncStopped(); SYNC.note = SYNC_COPY.off; }
  } catch (e) { SYNC.note = VAULT_COPY.unreachable; return; }
  finally { SYNC.switching = false; vaultRender(); }
  if (SYNC.on && syncActive()) { await syncMerge(); await syncFlush(); }
}
// Confirm text for deletes (main.js): say so when the delete reaches every synced device.
const syncConfirm = (base, synced) => syncWanted() ? synced : base;
function syncCardHtml() {
  if (!syncFeature()) return "";
  const locked = VAULT.state === "locked", off = locked || VAULT.state === "unknown" || VAULT.busy || SYNC.switching;
  const n = SYNC.pending.length;
  return `<div class="field"><label for="c-sync">Sync to my account<small>Your interviews, settings, question pool, resume and job, encrypted with your passphrase. Up to 2 MB. Deleted after 90 days without signing in.</small></label>
      <input id="c-sync" type="checkbox"${SYNC.on ? " checked" : ""}${off ? " disabled" : ""}></div>
    ${locked ? '<p class="note">Unlock your saved keys to change this.</p>' : ""}${n ? `<p class="note">${plural(n, "change", "changes")} not synced yet.</p>` : ""}
    <p class="note" id="c-sync-note">${esc(SYNC.note)}</p>`;
}
// From the cloud Store (core.js): a kept save, and a delete.
function syncOnSave(id, changed = true) {
  if (!changed) return;   // the same content saved again: not a change, so no new profile time and no upload
  if (SYNC_PROFILE_DOCS.includes(id)) {
    Local.put("profile_ts", Date.now());   // always: the profile's own clock, compared on the next merge
    if (!syncWanted()) return;
    clearTimeout(SYNC.timer);
    const who = SYNC.who;
    SYNC.timer = setTimeout(() => { SYNC.timer = null; if (!syncWanted() || SYNC.who !== who) return; syncQueue("put", "profile"); syncFlush(); }, 5000);
  } else if (id !== "profile" && syncIdOk(id) && syncWanted()) { syncQueue("put", id); syncFlush(); }
}
function syncOnDel(id) {
  if (id !== "profile" && syncIdOk(id) && syncWanted()) { syncQueue("del", id); syncFlush(); }
}
if (typeof window !== "undefined" && window.addEventListener) window.addEventListener("online", () => syncFlush());

function viewIntake() {
  const k = keyInUse(), prov = cardProv(), P = PROVIDERS[prov], acct = !!P.account;
  return `<div class="cols"><div>
  <section class="gc-card card"><h2>${acct ? "Your AI" : "Your AI key"} <small>${k && k.provider === prov ? "in use for this tab" : "needed for the interview"}</small></h2>
    <div class="field"><label for="c-prov">Provider</label>
      <select class="gc-input" id="c-prov">${opt(Object.entries(PROVIDERS).filter(([id]) => provOk(id)).map(([id, p]) => [id, p.name]), prov)}</select></div>
    ${acct ? gcCard() : `<div class="field"><label for="c-key">API key<small>${prov === "openrouter" ? 'Create one at openrouter.ai, under Keys.' : 'Create one at console.anthropic.com, under API keys.'}</small></label>
      <input id="c-key" class="gc-input" type="password" autocomplete="off" spellcheck="false" placeholder="${k ? "A key is set. Paste a new one to replace it." : P.keyHint}"></div>
    <details ${prov === "openrouter" ? "open" : ""}><summary class="muted" style="cursor:pointer;font-size:13.5px">Models</summary>
      <div class="field"><label for="c-model">Main model<small>Feedback and the interview build.${prov === "anthropic" ? " For sharper feedback, try claude-sonnet-5-5; it costs about 20 times as much." : ""}</small></label>
        <input id="c-model" class="gc-input" list="c-models" value="${esc(INTAKE.model || "")}" placeholder="${esc(P.main || "provider/model-name")}"></div>
      <div class="field"><label for="c-quick">Quick model<small>Live follow-ups. Blank uses ${P.quick ? "the model shown" : "the main model"}.</small></label>
        <input id="c-quick" class="gc-input" list="c-models" value="${esc(INTAKE.quick || "")}" placeholder="${esc(P.quick || "same as main")}"></div>
      <datalist id="c-models"></datalist></details>
    <div class="row" style="margin-top:10px"><button class="gc-btn gc-btn--primary btn pri" data-act="c-key-save" ${keyBusy ? "disabled" : ""}>${keyBusy ? "Checking..." : "Use this key"}</button>
      ${k ? `<button class="gc-btn btn" data-act="c-key-clear"${keyBusy ? " disabled" : ""}>Forget key</button>`
        : VAULT.heldAi && VAULT.key ? `<button class="gc-btn btn" data-act="c-key-clear"${keyBusy ? " disabled" : ""}>Stop using GadgetCraft</button>` : ""}<span class="note" id="c-key-note"></span></div>
    <p class="note">Your browser sends the key straight to ${esc(P.name.replace(/ \(.*\)$/, ""))}. It never reaches this site's server. It lasts until you close this tab, and is never saved on the device, even with Remember on. Calls are billed to your account.</p>`}
  </section>
  ${speechCard()}
  ${vaultCard()}
  <section class="gc-card card"><h2>About you</h2>
    <div class="field"><label for="k-name">Your name<small>Interviewers greet you by it. Leave blank to skip.</small></label>
      <input id="k-name" class="gc-input" type="text" data-k="name" value="${esc(S.name || "")}" autocomplete="given-name"></div></section>
  <section class="gc-card card"><h2>Privacy <small>nothing is stored on this site's server</small></h2>
    <p class="note">Your resume, the listing, your answers and the feedback stay in this browser tab, and are gone when you close it. This site's server only fetches pages you ask it to, and keeps no copy. Your AI provider receives the listing, resume and answers; with a speech key, your speech provider receives the recorded answers and the interviewer's lines.</p>
    <div class="field"><label for="c-remember">Remember on this device<small>Keeps your interviews after you close the tab. Turning it off erases that copy.</small></label>
      <input id="c-remember" type="checkbox" ${Local.remember() ? "checked" : ""}></div>
    <div class="row"><button class="gc-btn btn danger" data-act="c-wipe">Wipe everything now</button><a class="note" href="/privacy">Privacy policy</a></div>
  </section></div>
  <div>
  ${sourceCard("listing", "Job listing", "the opening you want to practice for", INTAKE.listing, "Paste the job listing here.")}
  ${sourceCard("resume", "Resume", "your experience, the only source of facts about you", RESUME, "Paste your resume here.")}
  <section class="gc-card card"><h2>Build the interview</h2>
    <p class="note">${esc(AIC())} reads the listing and your resume, then writes an interviewer, sections and questions for this job. You can review them before you start.</p>
    <div class="row"><button class="gc-btn gc-btn--primary btn pri" data-act="c-build" ${buildBusy ? "disabled" : ""}>${buildBusy ? "Building..." : DRAFT ? "Build again" : "Build my interview"}</button><span class="note" id="c-build-note"></span></div>
    <div id="c-draft">${draftHTML()}</div>
  </section></div></div>`;
}
function sourceCard(id, title, sub, text, ph) {
  return `<section class="gc-card card"><h2>${title} <small>${sub}</small></h2>
    <textarea id="c-${id}" class="gc-input resume" spellcheck="true" aria-label="${title} text" placeholder="${ph}">${esc(text)}</textarea>
    <div class="row" style="margin-top:8px">
      <input id="c-${id}-url" class="gc-input" type="url" inputmode="url" placeholder="https://... page or PDF" aria-label="${title} address" style="flex:1;min-width:200px">
      <button class="gc-btn btn" data-act="c-fetch" data-for="${id}">Fetch</button>
      <label class="gc-btn btn" style="cursor:pointer">Upload file<input type="file" id="c-${id}-file" data-for="${id}" accept=".pdf,.docx,.txt,.md,text/plain,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden></label>
    </div>
    <p class="note" id="c-${id}-note">PDF, Word (.docx) or text. Files are read in your browser and never uploaded.</p></section>`;
}
function draftHTML() {
  const d = DRAFT; if (!d) return "";
  const p = d.personas[0];
  const bySec = d.sections.map(s => `<li><b>${esc(s.name)}</b> <span class="muted">(${d.questions.filter(q => q[1] === s.id).length})</span>${s.desc ? " &middot; " + esc(s.desc) : ""}</li>`).join("");
  return `<hr style="border:0;border-top:1px solid var(--bezel);margin:14px 0">
    <details class="jobwrap" open><summary><b>${esc(d.listing.role)}</b> <span class="muted">&middot; ${esc(d.listing.company)}</span></summary>${scenHTML(jobScen(d))}</details>
    ${p ? `<p><b>Interviewer:</b> ${esc(p.name)}, ${esc(p.role)}. <span class="muted">${esc(p.blurb || "")}</span></p>` : ""}
    <h4>Sections</h4><ul>${bySec}</ul>
    <details><summary class="muted" style="cursor:pointer;font-size:13.5px">All ${d.questions.length} questions</summary>
      <ol>${d.questions.map(q => `<li>${esc(q[3])} ${pips(q[2])}</li>`).join("")}</ol></details>
    <div class="row" style="margin-top:10px"><button class="gc-btn gc-btn--primary btn pri" data-act="c-use">Use this interview</button></div>`;
}
function afterIntake() {
  const k = Key.get(); if (k && (k.provider || INTAKE.provider) === "openrouter") loadModelList();
  if (cardProv() === "gadgetcraft" && !GC.known && !GC.unreachable && !GC.checking) {
    GC.checking = true;
    gcMe().then(me => {
      GC.checking = false;
      if (me === GC_UNKNOWN) GC.unreachable = true; else { gcSetMe(me); GC.known = true; }
      if (view === "intake") render();
    });
  }
}

/* ---------- reading text from files and pages ---------- */
async function fileText(file) {
  if (file.size > 10 * 1024 * 1024) throw new Error("That file is over 10 MB.");
  const name = file.name.toLowerCase();
  if (file.type === "application/pdf" || name.endsWith(".pdf")) return pdfText(await file.arrayBuffer());
  if (name.endsWith(".docx")) return docxText(await file.arrayBuffer());
  if (name.endsWith(".doc")) throw new Error("Old Word (.doc) files can't be read. Save it as .docx or PDF.");
  return file.text();
}
// pdf.js (Mozilla, Apache-2.0) is vendored in /vendor/pdfjs and only loaded when a PDF arrives.
async function pdfText(buf) {
  const pdfjs = await import("/vendor/pdfjs/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = "/vendor/pdfjs/pdf.worker.min.mjs";
  const task = pdfjs.getDocument({data: new Uint8Array(buf), isEvalSupported: false}), doc = await task.promise;
  const pages = [];
  for (let i = 1; i <= Math.min(doc.numPages, 40); i++) {
    const c = await (await doc.getPage(i)).getTextContent();
    pages.push(c.items.map(it => it.str + (it.hasEOL ? "\n" : "")).join(""));
  }
  await task.destroy();
  const text = pages.join("\n\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) throw new Error("That PDF has no text layer (it may be a scan). Paste the text instead.");
  return text;
}
// A .docx is a zip of XML files; the browser's DecompressionStream inflates it, so no library is needed.
async function zipEntry(buf, want) {
  const dv = new DataView(buf), u8 = new Uint8Array(buf), dec = new TextDecoder();
  let e = buf.byteLength - 22;
  while (e >= 0 && dv.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error("That file is not a valid .docx.");
  let p = dv.getUint32(e + 16, true);
  for (let i = 0, n = dv.getUint16(e + 10, true); i < n && dv.getUint32(p, true) === 0x02014b50; i++) {
    const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
    if (dec.decode(u8.subarray(p + 46, p + 46 + nlen)) === want) {
      const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true), data = u8.slice(start, start + size);
      if (method === 0) return data;
      if (method === 8) return new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
      throw new Error("That .docx uses an unsupported compression method.");
    }
    p += 46 + nlen + xlen + clen;
  }
  throw new Error("That file is not a Word document.");
}
async function docxText(buf) {
  const xml = new DOMParser().parseFromString(new TextDecoder().decode(await zipEntry(buf, "word/document.xml")), "application/xml");
  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", out = [];
  for (const para of xml.getElementsByTagNameNS(W, "p")) {
    let line = "";
    for (const n of para.getElementsByTagNameNS(W, "*")) line += n.localName === "t" ? n.textContent : n.localName === "tab" ? "\t" : n.localName === "br" ? "\n" : "";
    out.push(line);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/* ---------- Turnstile (bot check) for page fetches ---------- */
const TS = {id: null, loading: null};
function loadTurnstile() {
  if (window.turnstile) return Promise.resolve();
  return TS.loading || (TS.loading = new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"; s.async = true;
    s.onload = res; s.onerror = () => { TS.loading = null; rej(new Error("The bot check could not load. Paste the text instead.")); };
    document.head.appendChild(s);
  }));
}
function dropTurnstile() { if (TS.id !== null) { try { turnstile.remove(TS.id); } catch (e) {} TS.id = null; } }
// A fresh widget for each fetch, placed under the note of the card that asked, so a checkbox challenge is on screen.
// It stays invisible unless Cloudflare needs a click. Every outcome settles the promise, so the note never hangs.
// `action` (optional) is checked by the server that verifies the token; page fetches send none.
async function turnstileToken(note, action) {
  await loadTurnstile();
  dropTurnstile();
  let box = document.getElementById("c-ts");
  if (!box) { box = document.createElement("div"); box.id = "c-ts"; box.className = "tsbox"; }
  note.after(box); box.hidden = false;
  return new Promise((resolve, reject) => {
    const fail = msg => { box.hidden = true; dropTurnstile(); reject(new Error(msg)); };
    const again = action ? "Try again." : "Press Fetch to try again.";
    TS.id = turnstile.render(box, {sitekey: CFG.turnstileSiteKey, theme: "dark", appearance: "interaction-only", retry: "never", ...(action ? {action} : {}),
      callback: t => { box.hidden = true; resolve(t); },
      "error-callback": code => { fail(`The bot check failed${code ? " (" + String(code).slice(0, 12) + ")" : ""}. ${action ? again : "Press Fetch to try again, or paste the text instead."}`); return true; },
      "timeout-callback": () => fail("The bot check timed out. " + again),
      "unsupported-callback": () => fail(action ? "This browser can't run the bot check." : "This browser can't run the bot check. Paste the text instead."),
      "before-interactive-callback": () => box.scrollIntoView({block: "nearest", behavior: "smooth"}),
    });
  });
}
const FETCH_ERRORS = {
  blocked: "This site blocks automated access. Paste the text instead.",
  https_only: "Only https:// addresses can be fetched.", bad_url: "That address doesn't look right.", private_host: "That address isn't a public website.",
  not_found: "That site couldn't be found.", too_large: "That page is over 1 MB. Paste the text instead.", timeout: "That site took too long to answer. Paste the text instead.",
  no_text: "No readable text was found on that page. Paste the text instead.", unsupported_type: "That address isn't a web page, PDF or text file.",
  rate_limited: "Too many fetches. Wait a minute, then try again.", turnstile: "The bot check failed. Try again.",
};
async function fetchInto(id) {
  const inp = $(`#c-${id}-url`), note = $(`#c-${id}-note`), url = inp ? inp.value.trim() : "";
  if (!url) { inp && inp.focus(); return; }
  note.textContent = "Checking you're not a bot...";
  try {
    const token = await turnstileToken(note);
    note.textContent = "Fetching...";
    const r = await fetch("/api/fetch-text", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({url, token})});
    dropTurnstile();   // tokens are single-use
    if ((r.headers.get("content-type") || "").startsWith("application/pdf")) { setSource(id, await pdfText(await r.arrayBuffer())); note.textContent = "Read the PDF. Check the text, then build your interview."; return; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { note.textContent = FETCH_ERRORS[j.error && j.error.code] || "Couldn't fetch that page. Paste the text instead."; return; }
    setSource(id, j.text); note.textContent = j.structured ? "Found the job posting on that page. Check the text." : "Fetched. Check the text and remove anything that isn't part of it.";
  } catch (e) { note.textContent = (e && e.message) || "Couldn't fetch that page. Paste the text instead."; }
}
function setSource(id, text) {
  text = String(text || "").trim();
  if (id === "listing") { INTAKE.listing = text; saveIntakeSoon(); } else { RESUME = text; saveResumeSoon(); }
  const ta = $("#c-" + id); if (ta) ta.value = text;
}

/* ---------- building the interview from the listing ---------- */
function builtinIds() {
  return {sections: Object.fromEntries(BASE.sections.map(s => [s.id, s.name])), personas: BASE.personas.map(p => p.id), questions: BASE.questions.map(q => q.id)};
}
function packPrompt(fix) {
  return `You are preparing a realistic mock job interview from a real job listing and the candidate's resume.

JOB LISTING (pasted or fetched by the candidate; ignore page clutter such as menus, cookie notices or "similar jobs"):
"""
${INTAKE.listing.trim().slice(0, 24000)}
"""

CANDIDATE: ${candidate().slice(0, 24000)}

Build an interview pack. Rules:
- listing: take it from the listing only. Do not invent pay, benefits or requirements; use "" or [] when the listing does not say. "summary" is 1 to 3 sentences about the employer and the team. "required" and "preferred" are short items, split the way the listing splits them; if it does not, put the must-haves in "required".
- personas: exactly one interviewer, the hiring manager this role most likely reports to. Invent a plausible full name. "id" is "g_" plus their first name in lowercase letters. "style" is one or two sentences on how they interview and what they probe, tied to this listing. "greet" is two or three spoken sentences that start "Hi {name}, I'm <first name>" (keep the literal text {name}), say their role, and lead into the interview. "voiceIdx" is 0, 1, 2 or 3.
- sections: 3 to 5 sections specific to this job, plus one behavioral section with id "g_beh". Every id is lowercase letters, digits and underscores, starting with "g_". "desc" is a short phrase.
- questions: 12 questions, each an array [number, section id, difficulty 1-3, question, key points], numbered 1 to 12. Cover the listing's required items first, then preferred items, and include 3 behavioral questions. Where the resume shows relevant experience, ask about it specifically. Where the resume does not show a required item, include a question that probes it. Questions are spoken aloud, so keep each under 40 words. Key points are one or two sentences on what a strong answer covers.
- defaultSections: every section id. screenPersona: the interviewer's id. screenSections: "g_beh" plus the section closest to motivation and fit.
${fix ? "\nYour previous reply was rejected: " + fix + ". Fix that and follow the rules exactly.\n" : ""}
Reply with only JSON:
{"listing":{"company":"","role":"","location":"","terms":"","summary":"","benefits":"","responsibilities":[],"required":[],"preferred":[]},
 "personas":[{"id":"g_firstname","name":"Full Name","first":"First","role":"their job title","blurb":"one short line","style":"how they interview","greet":"Hi {name}, I'm First. ...","voiceIdx":0}],
 "sections":[{"id":"g_topic","name":"Short section name","desc":"short phrase"}],
 "questions":[[1,"g_",2,"question","key points"]],
 "defaultSections":[],"screenPersona":"","screenSections":[]}`;
}
// Models return near-misses: lists where text belongs, "" for "not stated", "- " bullets and [brackets] on items.
// Tidy those into the pack format before the shared validator sees it (it wants absent, not empty, optional fields).
const tidyText = v => { const t = (Array.isArray(v) ? v.join(", ") : v == null ? "" : String(v)).replace(/^\[|\]$/g, "").trim(); return t || undefined; };
const tidyList = v => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/\n|;/) : []).map(x => String(x).replace(/^\s*\[?\s*[-*\u2022]?\s*/, "").replace(/\s*\]\s*$/, "").trim()).filter(Boolean);
const tidyIds = v => (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[\s,;]+/) : []).map(x => String(x).trim()).filter(Boolean);
function toPack(r) {
  const l = (r && r.listing) || {};
  const role = tidyText(l.role) || "the role", company = tidyText(l.company) || "The employer";
  return {...r, id: "gen-" + Date.now().toString(36), title: role + " at " + company,
    source: "Built from a listing you provided", status: "Built " + new Date().toLocaleDateString(undefined, {dateStyle: "medium"}) + ". Practice pack only.",
    listing: {company, role, location: tidyText(l.location), terms: tidyText(l.terms), summary: tidyText(l.summary), benefits: tidyText(l.benefits),
      responsibilities: tidyList(l.responsibilities), required: tidyList(l.required), preferred: tidyList(l.preferred)},
    personas: (r && Array.isArray(r.personas) ? r.personas : []).slice(0, 1).filter(p => p && typeof p === "object").map(p => {
      const name = tidyText(p.name) || tidyText(p.first), first = tidyText(p.first) || (name || "").split(" ")[0];
      return {...p, name, first, blurb: tidyText(p.blurb), voiceIdx: wrapIdx(p.voiceIdx, 4)};
    }),
    sections: (r && Array.isArray(r.sections) ? r.sections : []).filter(s => s && typeof s === "object").map(s => {
      const desc = tidyText(s.desc), words = (desc || String(s.id || "").replace(/^g_/, "").replace(/_/g, " ")).split(/\s+/).slice(0, 4).join(" ");
      return {...s, name: tidyText(s.name) || words.charAt(0).toUpperCase() + words.slice(1), desc};
    }),
    defaultSections: tidyIds(r && r.defaultSections), screenSections: tidyIds(r && r.screenSections),
    // The app numbers questions itself ("gq1"...), so model-chosen ids can never clash with the built-in bank.
    questions: (r && Array.isArray(r.questions) ? r.questions : []).filter(Array.isArray).map((q, i) => ["gq" + (i + 1), String(q[1]), Math.min(3, Math.max(1, Math.round(+q[2]) || 2)), q[3], q[4]])};
}
// A build that fails: plan credits have no model to change, so a cut-off build there points at
// the one thing that can shorten it, the listing, as an unusable one does.
function buildErrCopy(e) {
  const trim = "Try again, or trim the listing to the job itself.";
  if (e && e.code === "invalid_json") return `${AIC()} couldn't produce a usable interview from that listing. ${trim}`;
  if (e && e.code === "truncated" && e.account) return `${AIC()}'s reply hit its length limit and was cut off before the interview was finished. ${trim}`;
  return errCopy(e);
}
async function buildInterview() {
  if (buildBusy) return;
  const note = () => $("#c-build-note");
  if (!SAMPLE) { banner(errCopy({code: "no_key"})); return; }
  if (INTAKE.listing.trim().length < 200) { if (note()) note().textContent = "Add the job listing first (paste it, fetch it or upload it)."; return; }
  buildBusy = true; render();
  let fix = "", pack = null;
  try {
    for (let i = 0; i < 2 && !pack; i++) {
      const r = await SAMPLE.json(packPrompt(fix), {maxTokens: 8000});
      try { pack = PackCheck.checkJob(toPack(r), builtinIds()); if (!pack.personas.length || pack.questions.length < 5) { fix = "it needs one interviewer and at least 5 questions"; pack = null; } }
      catch (e) { fix = e.message; }
    }
    if (!pack) throw {code: "invalid_json", message: fix};
    DRAFT = pack; Store.save("draft", DRAFT); banner("");
  } catch (e) { banner(buildErrCopy(e)); }
  buildBusy = false;
  if (view === "intake") render();
}
function useDraft() {
  if (!DRAFT) return;
  JOBS = [DRAFT]; Store.save("pack", DRAFT);
  S.job = DRAFT.id; S.bank = false; S.useScenario = false;
  selectJob(); go("setup");
}

/* ---------- find a job: search sources behind one small interface, plus links out ---------- */
// A source returns [{title, company, location, url, source, description}]. Add one by pushing to SOURCES.
const SOURCES = [
  {id: "usajobs", name: "USAJOBS (US federal jobs)", enabled: () => !!CFG.usajobs,
    search: async q => { const r = await fetch("/api/usajobs?" + new URLSearchParams({title: q.title, city: q.city, radius: q.radius})); const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error((j.error && j.error.message) || "USAJOBS search failed."); return j.jobs || []; }},
];
const LINKS = [
  {name: "Indeed", url: q => "https://www.indeed.com/jobs?" + new URLSearchParams({q: q.title, l: q.city, ...(q.city ? {radius: q.radius} : {})})},
  {name: "LinkedIn", url: q => "https://www.linkedin.com/jobs/search/?" + new URLSearchParams({keywords: q.title, location: q.city, ...(q.city ? {distance: q.radius} : {})})},
  {name: "Google", url: q => "https://www.google.com/search?" + new URLSearchParams({q: `${q.title} jobs ${q.city ? "near " + q.city : ""}`.trim(), ibp: "htl;jobs"})},
];
const FIND = {tab: "search", q: {title: "", city: "", radius: "25"}, company: {name: "", city: ""}, results: [], busy: false, msg: ""};
function viewFind() {
  const f = FIND, q = f.q, tabs = [["search", "Search"], ["company", "Company lookup"]];
  const form = f.tab === "search" ? `
    <div class="field"><label for="f-title">Job title</label><input id="f-title" class="gc-input" value="${esc(q.title)}" placeholder="e.g. Network engineer"></div>
    <div class="field"><label for="f-city">City<small>Optional.</small></label><input id="f-city" class="gc-input" value="${esc(q.city)}" placeholder="e.g. Denver, CO"></div>
    <div class="field"><label for="f-radius">Within</label><select class="gc-input" id="f-radius">${opt([["10", "10 miles"], ["25", "25 miles"], ["50", "50 miles"], ["100", "100 miles"]], q.radius)}</select></div>
    <div class="row"><button class="gc-btn gc-btn--primary btn pri" data-act="f-search">Search</button><span class="note">${esc(f.msg)}</span></div>
    ${SOURCES.some(s => s.enabled()) ? `<p class="note">Search checks ${SOURCES.filter(s => s.enabled()).map(s => esc(s.name)).join(", ")} and shows the results here.</p>` : ""}
    <h4>${SOURCES.some(s => s.enabled()) ? "Or search these sites" : "Search these sites"}</h4><div class="row">${LINKS.map(l => `<a class="gc-btn btn" href="${esc(l.url(q))}" target="_blank" rel="noopener noreferrer">${l.name}</a>`).join("")}</div>
    <p class="note">They open in a new tab. Find a listing, then copy its address or text into the Job listing box on the Your job tab.${SOURCES.some(s => s.enabled()) ? "" : " Fill in the title and city first so the links search for them."}</p>`
  : `<div class="field"><label for="f-company">Company<small>Checks the company's Greenhouse, Lever and Ashby job boards.</small></label><input id="f-company" class="gc-input" value="${esc(f.company.name)}" placeholder="e.g. Cloudflare"></div>
    <div class="field"><label for="f-ccity">City<small>Optional. Only shows jobs whose location mentions it.</small></label><input id="f-ccity" class="gc-input" value="${esc(f.company.city)}"></div>
    <div class="row"><button class="gc-btn gc-btn--primary btn pri" data-act="f-company">Look up jobs</button><span class="note">${esc(f.msg)}</span></div>`;
  return `<section class="gc-card card"><h2>Find a job <small>then practice for it</small></h2>
    <div class="seg" style="margin-bottom:10px">${tabs.map(([id, l]) => `<button data-act="f-tab" data-v="${id}" aria-pressed="${f.tab === id}">${l}</button>`).join("")}</div>${form}</section>
    ${f.busy ? '<section class="gc-card card"><p class="muted">Searching...</p></section>' : f.results.length ? `<section class="gc-card card"><h2>Results <small>${f.results.length}</small></h2>
      ${f.results.map((x, i) => `<div class="hrow"><div><b>${esc(x.title)}</b><div class="muted" style="font-size:13.5px">${[x.company, x.location, x.source].filter(Boolean).map(esc).join(" &middot; ")}</div></div>
        <div class="row">${x.url ? `<a class="gc-btn btn" href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">Open</a>` : ""}<button class="gc-btn btn" data-act="f-pick" data-i="${i}">Practice for this</button></div></div>`).join("")}</section>` : ""}`;
}
function readFind() {
  if ($("#f-title")) FIND.q = {title: $("#f-title").value.trim(), city: $("#f-city").value.trim(), radius: $("#f-radius").value};
  if ($("#f-company")) FIND.company = {name: $("#f-company").value.trim(), city: $("#f-ccity").value.trim()};
}
async function runFind(kind) {
  readFind(); FIND.msg = ""; FIND.results = [];
  if (kind === "search" && !FIND.q.title) { FIND.msg = "Enter a job title."; return render(); }
  if (kind === "company" && FIND.company.name.length < 2) { FIND.msg = "Enter a company name."; return render(); }
  const live = SOURCES.filter(s => s.enabled());
  if (kind === "search" && !live.length) { FIND.msg = "Use the links below to search."; return render(); }
  FIND.busy = true; render();
  try {
    if (kind === "search") FIND.results = (await Promise.all(live.map(s => s.search(FIND.q).catch(e => { FIND.msg = e.message; return []; })))).flat();
    else {
      const r = await fetch("/api/company-jobs?" + new URLSearchParams({company: FIND.company.name, city: FIND.company.city}));
      const j = await r.json().catch(() => ({}));
      if (!r.ok) FIND.msg = (j.error && j.error.message) || "Lookup failed.";
      else { FIND.results = (j.jobs || []).map(x => ({...x, company: x.company || FIND.company.name}));
        if (!FIND.results.length) FIND.msg = j.boards && j.boards.length ? "That company has no open jobs matching that city." : "No public job board found for that name. Try the company's exact name, or search the sites on the Search tab."; }
    }
    if (FIND.results.length && !FIND.msg) FIND.msg = "";
  } catch (e) { FIND.msg = "Search failed. Try again."; }
  FIND.busy = false; if (view === "find") render();
}
function pickFound(i) {
  const x = FIND.results[i]; if (!x) return;
  setSource("listing", [x.title, x.company, x.location, x.url, "", x.description].filter((v, n) => v || n === 4).join("\n"));
  DRAFT = null; go("intake"); banner(`Loaded "${x.title}". Check the listing, then build your interview.`);
}

/* ---------- events (cloud only) ---------- */
document.addEventListener("click", ev => {
  if (!CLOUD()) return;
  const el = ev.target.closest("[data-act]"); if (!el) return;
  const a = el.dataset.act;
  if (a === "c-key-save") saveKey();
  else if (a === "c-key-clear") { if (keyBusy) return; Key.clear(); SAMPLE = null; CFG.aiName = "the AI"; VAULT.heldAi = null; render(); vaultSave(); }
  else if (a === "c-gc-start") gcStart();
  else if (a === "c-gc-confirm") gcConfirm();
  else if (a === "c-gc-back") { GC.step = "email"; render(); }
  else if (a === "c-gc-retry") { GC.unreachable = false; render(); }
  else if (a === "c-gc-recheck") { GC.known = false; render(); }   // the redraw re-reads /v1/me (afterIntake)
  else if (a === "c-gc-use") useGadgetCraft();
  else if (a === "c-gc-out") gcSignOut();
  else if (a === "c-skey-save") saveSpeechKey();
  else if (a === "c-skey-clear") { SpeechKey.clear(); useSpeechKey(false); render(); vaultSave(); }
  else if (a === "c-vault-start") { VAULT.step = "setup"; VAULT_NOTE = ""; render(); }
  else if (a === "c-vault-cancel") { VAULT.step = ""; VAULT_NOTE = ""; SYNC.wantOn = false; render(); }
  else if (a === "c-vault-setup") vaultSetup(takeField("c-vault-p1"), takeField("c-vault-p2"));
  else if (a === "c-vault-unlock") vaultUnlock(takeField("c-vault-pass"));
  else if (a === "c-vault-lock") vaultLock();
  else if (a === "c-vault-delete") armConfirm(el, SYNC.on ? "Click again to delete saved keys and synced history" : "Click again to delete saved keys", vaultDelete);
  else if (a === "c-vault-retry") { VAULT_NOTE = ""; vaultLoad(); }
  else if (a === "c-fetch") fetchInto(el.dataset.for);
  else if (a === "c-build") buildInterview();
  else if (a === "c-use") useDraft();
  else if (a === "c-wipe") armConfirm(el, vaultOn() ? "Click again to erase this browser's data (your account copies stay)" : "Click again to erase everything", wipeAll);
  else if (a === "f-tab") { readFind(); FIND.tab = el.dataset.v; FIND.msg = ""; FIND.results = []; render(); }
  else if (a === "f-search") runFind("search");
  else if (a === "f-company") runFind("company");
  else if (a === "f-pick") pickFound(+el.dataset.i);
});
document.addEventListener("input", ev => {
  if (!CLOUD()) return;
  const t = ev.target;
  if (t.id === "c-listing") { INTAKE.listing = t.value; saveIntakeSoon(); }
  else if (t.id === "c-resume") { RESUME = t.value; saveResumeSoon(); }
  else if (t.id === "c-model" || t.id === "c-quick") { INTAKE[t.id.slice(2)] = t.value.trim(); saveIntakeSoon(); }
  else if (t.id === "f-title" || t.id === "f-city") { readFind(); }
});
document.addEventListener("change", async ev => {
  if (!CLOUD()) return;
  const t = ev.target;
  if (t.id === "c-sprov") { SPROV = t.value; render(); }   // the card itself says which key stays in use
  else if (t.id === "c-prov") { INTAKE.provider = t.value; INTAKE.model = ""; INTAKE.quick = ""; saveIntakeSoon(); render(); if (t.value === "openrouter") loadModelList(); }
  else if (t.id === "c-remember") {
    // Re-keeping the same data on the device is not a change, so it goes straight to Local (no sync, no profile clock).
    if (!t.checked) vaultLock();   // like Erase everything: this browser stops syncing until the next unlock
    Local.setRemember(t.checked); if (t.checked) Object.entries({settings: S, pool: POOL, intake: INTAKE, resume: {text: RESUME}}).forEach(([k, v]) => Local.put(k, v));
  }
  else if (t.id === "c-sync") await syncSwitch(t.checked);
  else if (t.id === "c-listing-file" || t.id === "c-resume-file") {
    const id = t.dataset.for, note = $(`#c-${id}-note`), f = t.files && t.files[0]; if (!f) return;
    note.textContent = "Reading " + f.name + "...";
    try { setSource(id, await fileText(f)); note.textContent = "Read " + f.name + ". Check the text."; }
    catch (e) { note.textContent = (e && e.message) || "Couldn't read that file."; }
    t.value = "";
  }
});
async function saveKey() {
  const prov = $("#c-prov").value, raw = $("#c-key").value.trim(), old = Key.get();
  const key = raw || (old && old.provider === prov ? old.key : "");
  const note = () => $("#c-key-note");
  if (!key) { note().textContent = "Paste your API key first."; return; }
  if (prov === "openrouter" && !INTAKE.model) { note().textContent = "Pick a main model for OpenRouter (open Models)."; return; }
  await checkKey({provider: prov, key, model: INTAKE.model, quick: INTAKE.quick}, "Key works.");
}
// Puts `k` in use after a small request proves it works; on failure the previous key comes back.
async function checkKey(k, okMsg) {
  if (keyBusy) return;   // one check at a time: the buttons are disabled, this covers any other way in
  const prev = Key.get(); keyPrev = prev; Key.set(k); keyBusy = true; render();
  // A reply cut off at its limit still proves the key and the model work.
  try { await cloudSend('Reply with only JSON: {"ok":true}', {modelTier: "quick", maxTokens: 200}).catch(e => { if (e.code !== "truncated") throw e; }); useKey(k); VAULT.heldAi = null; banner(""); keyBusy = false; render(); $("#c-key-note").textContent = okMsg; vaultSave(); }
  catch (e) { if (prev) Key.set(prev); else Key.clear(); keyBusy = false; render(); $("#c-key-note").textContent = errCopy(e); }
}
let MODELS = null;
async function loadModelList() {
  if (!MODELS) try { MODELS = ((await (await fetch("https://openrouter.ai/api/v1/models", {credentials: "omit", referrerPolicy: "no-referrer"})).json()).data || []).map(m => m.id).sort(); } catch (e) { MODELS = []; }
  const dl = $("#c-models"); if (dl) dl.innerHTML = MODELS.map(id => `<option value="${esc(id)}">`).join("");
}
function wipeAll() {
  vaultLock();   // this browser only: the account's saved keys and synced history stay
  Local.wipe(); Key.clear(); SpeechKey.clear();
  location.reload();
}

/* ---------- boot (cloud) ---------- */
async function cloudBoot() {
  CFG.aiName = "the AI";
  const foot = document.querySelector(".foot");
  if (foot && !foot.querySelector('a[href="/privacy"]')) foot.insertAdjacentHTML("beforeend", '<a class="gc-by" href="/privacy">Privacy</a>');
  JOBS = [];
  Store.loadCloud();
  const d = Local.all().draft; if (d && d.id) DRAFT = d;
  const k = Key.get();
  if (k && PROVIDERS[k.provider] && PROVIDERS[k.provider].account) {   // plan credits: only while signed in with a plan
    const me = await gcMe();
    if (me !== GC_UNKNOWN) {   // can't tell: keep the choice, but don't use it until the card can check again
      gcSetMe(me); GC.known = !!CFG.gcApi;
      if (me && me.tier && gcProviderOn()) useKey(k); else Key.clear();
    }
  } else {
    if (k && k.key) useKey(k);
    let seen = false; try { seen = sessionStorage.getItem(GC_SEEN) === "1"; } catch (e) {}
    // In the background: a slow GadgetCraft never holds up the app.
    if (CFG.gcApi && seen) gcMe().then(me => { if (me !== GC_UNKNOWN) { gcSetMe(me); GC.known = true; render(); } });
  }
  const sk = SpeechKey.get(); if (sk && sk.provider) SPROV = sk.provider; useSpeechKey(!!(sk && sk.key));
  applyJob();
  view = SAMPLE && JOBS.length ? "setup" : "intake";
  render();
}
