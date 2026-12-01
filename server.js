"use strict";
// Interview Rack server. No npm dependencies; needs Node 18+.
const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const env = process.env;
const PORT = +env.PORT || 8080;
const DATA = env.DATA_DIR || "/data";
const STORE_DIR = path.join(DATA, "store");
const PUBLIC = path.join(__dirname, "public");

// AI provider. "anthropic" talks to the Messages API; "openai" talks to any OpenAI-compatible
// /chat/completions endpoint (Ollama, LM Studio, vLLM, llama.cpp, OpenRouter, Groq, OpenAI...).
// The older ANTHROPIC_* / CLAUDE_* variables still work.
const PROVIDER = (env.LLM_PROVIDER || (env.ANTHROPIC_API_KEY || !env.LLM_BASE_URL ? "anthropic" : "openai")).toLowerCase();
if (!["anthropic", "openai"].includes(PROVIDER)) { console.error(`LLM_PROVIDER must be "anthropic" or "openai", not "${PROVIDER}"`); process.exit(1); }
const IS_ANTHROPIC = PROVIDER === "anthropic";
const API_KEY = env.LLM_API_KEY || (IS_ANTHROPIC ? env.ANTHROPIC_API_KEY : "") || "";
const BASE = (env.LLM_BASE_URL || (IS_ANTHROPIC ? env.ANTHROPIC_BASE_URL || "https://api.anthropic.com" : "https://api.openai.com/v1")).replace(/\/$/, "");
const MODEL = env.LLM_MODEL || (IS_ANTHROPIC ? env.CLAUDE_MODEL || "claude-sonnet-5-5" : "");
const MODEL_QUICK = env.LLM_MODEL_QUICK || (IS_ANTHROPIC ? env.CLAUDE_MODEL_QUICK || "claude-haiku-5-5" : "") || MODEL;
const MAX_TOKENS = +env.LLM_MAX_TOKENS || 2500;
const AI_NAME = env.AI_NAME || (IS_ANTHROPIC ? "Claude" : "the AI");
// Anthropic needs a key. OpenAI-compatible servers often don't (a local Ollama), but they need a model name.
const AI_READY = IS_ANTHROPIC ? !!API_KEY : !!MODEL;
const AI_MISSING = IS_ANTHROPIC ? "No API key is set. Set LLM_API_KEY (or ANTHROPIC_API_KEY)." : "No model is set. Set LLM_MODEL.";

const STT_URL = env.STT_URL || "";                       // OpenAI-compatible /v1/audio/transcriptions
const STT_MODEL = env.STT_MODEL || "whisper-1";
const STT_KEY = env.STT_API_KEY || "";
const TTS_URL = env.TTS_URL || "";                       // OpenAI-compatible /v1/audio/speech
const TTS_MODEL = env.TTS_MODEL || "tts-1";
const TTS_KEY = env.TTS_API_KEY || "";
const TTS_VOICES = (env.TTS_VOICES || "alloy,onyx,nova,echo").split(",").map(s => s.trim()).filter(Boolean);
const STT_HINT = env.STT_PROMPT || "Network engineering interview. Terms: BGP, iBGP, eBGP, OSPF, IS-IS, VXLAN, EVPN, vPC, Nexus, NX-OS, Junos, Juniper, SRX, MX, QFX, Palo Alto, Checkpoint, FRR, OPNsense, MPLS, QoS, STP, RADIUS, 802.1X, Mist, WLC, Proxmox, Kubernetes, Ansible, Prometheus, Grafana, SolarWinds.";

const AUTH_USER = env.AUTH_USER || "";
const AUTH_PASS = env.AUTH_PASS || "";
// Optional source allowlist, e.g. the reverse proxy's IP when SSO in front of it replaces basic auth.
const ALLOW_FROM = (env.ALLOW_FROM || "").split(",").map(s => s.trim()).filter(Boolean);

// Optional: push session scores to an external goals tracker (POST {GOALS_URL}/api/interviews/sessions,
// authenticated with a Cloudflare Access service token).
const GOALS_URL = (env.GOALS_URL || "").replace(/\/$/, "");
const GOALS_ID = env.GOALS_CLIENT_ID || "";
const GOALS_SECRET = env.GOALS_CLIENT_SECRET || "";

fs.mkdirSync(STORE_DIR, { recursive: true });

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json", ".webmanifest": "application/manifest+json" };

function send(res, code, body, headers = {}) {
  const isObj = body && typeof body === "object" && !Buffer.isBuffer(body);
  res.writeHead(code, { "Cache-Control": "no-store", ...(isObj ? { "Content-Type": "application/json" } : {}), ...headers });
  res.end(isObj ? JSON.stringify(body) : body);
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    req.on("data", c => { n += c.length; if (n > limit) { reject(Object.assign(new Error("too large"), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
const readJSON = async (req, limit = 1 << 20) => { const b = await readBody(req, limit); try { return JSON.parse(b.toString() || "{}"); } catch (e) { throw Object.assign(new Error("bad json"), { status: 400 }); } };
const safeEq = (a, b) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && crypto.timingSafeEqual(x, y); };

const clientIP = req => String(req.socket.remoteAddress || "").replace(/^::ffff:/, "");
function allowedSource(req) { return !ALLOW_FROM.length || ALLOW_FROM.includes(clientIP(req)); }
function authorized(req) {
  if (!AUTH_USER && !AUTH_PASS) return true;
  const h = req.headers.authorization || "";
  if (!h.startsWith("Basic ")) return false;
  const [u, ...p] = Buffer.from(h.slice(6), "base64").toString().split(":");
  return safeEq(u, AUTH_USER) && safeEq(p.join(":"), AUTH_PASS);
}

/* ---------- AI proxy: the browser sends {prompt, tier}; the server picks the provider and model ---------- */
function aiRequest(prompt, model) {
  if (IS_ANTHROPIC) return {
    url: BASE + "/v1/messages",
    headers: { "content-type": "application/json", "x-api-key": API_KEY, "anthropic-version": "2023-06-01" },
    body: { model, max_tokens: MAX_TOKENS, messages: [{ role: "user", content: prompt }] },
  };
  return {
    url: BASE + "/chat/completions",
    headers: { "content-type": "application/json", ...(API_KEY ? { Authorization: "Bearer " + API_KEY } : {}) },
    body: { model, max_tokens: MAX_TOKENS, messages: [{ role: "user", content: prompt }] },
  };
}
function aiText(j) {
  if (IS_ANTHROPIC) return (j.content || []).filter(b => b.type === "text").map(b => b.text).join("");
  const m = (j.choices && j.choices[0] && j.choices[0].message) || {};
  // Reasoning models served locally (qwen3, deepseek-r1) can put their thinking inline; keep only the answer.
  return String(m.content || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
}
async function ai(req, res) {
  if (!AI_READY) return send(res, 503, { error: { code: "sampling_disabled", message: AI_MISSING } });
  const { prompt, tier } = await readJSON(req, 400 * 1024);
  if (typeof prompt !== "string" || !prompt.trim()) return send(res, 400, { error: { code: "invalid_request", message: "prompt required" } });
  const ctl = new AbortController();
  res.on("close", () => { if (!res.writableEnded) ctl.abort(); });
  const q = aiRequest(prompt, tier === "quick" ? MODEL_QUICK : MODEL);
  let r;
  try {
    r = await fetch(q.url, { method: "POST", signal: ctl.signal, headers: q.headers, body: JSON.stringify(q.body) });
  } catch (e) { if (ctl.signal.aborted) return; return send(res, 502, { error: { code: "upstream_error", message: String(e.message || e) } }); }
  const text = await r.text();
  if (!r.ok) {
    const code = r.status === 429 ? "rate_limited" : (r.status === 401 || r.status === 403) ? "sampling_disabled" : "upstream_error";
    return send(res, r.status === 429 ? 429 : 502, { error: { code, message: text.slice(0, 300) } });
  }
  let out = ""; try { out = aiText(JSON.parse(text)); } catch (e) {}
  if (!out.trim()) return send(res, 502, { error: { code: "empty_completion", message: "empty reply" } });
  send(res, 200, { text: out });
}

/* ---------- speech proxies ---------- */
async function stt(req, res) {
  if (!STT_URL) return send(res, 503, { error: { message: "STT_URL not configured" } });
  const buf = await readBody(req, 25 * 1024 * 1024);
  const type = (req.headers["content-type"] || "audio/webm").split(";")[0];
  const ext = type.includes("ogg") ? "ogg" : type.includes("mp4") ? "m4a" : type.includes("wav") ? "wav" : "webm";
  const fd = new FormData();
  fd.append("file", new Blob([buf], { type }), "answer." + ext);
  fd.append("model", STT_MODEL); fd.append("language", "en"); fd.append("prompt", STT_HINT); fd.append("response_format", "json");
  const r = await fetch(STT_URL, { method: "POST", headers: STT_KEY ? { Authorization: "Bearer " + STT_KEY } : {}, body: fd });
  if (!r.ok) return send(res, 502, { error: { message: (await r.text()).slice(0, 300) } });
  const j = await r.json().catch(() => ({}));
  send(res, 200, { text: String(j.text || "").trim() });
}
async function tts(req, res) {
  if (!TTS_URL) return send(res, 503, { error: { message: "TTS_URL not configured" } });
  const { text, voice, speed } = await readJSON(req, 20 * 1024);
  if (typeof text !== "string" || !text.trim() || text.length > 1500) return send(res, 400, { error: { message: "bad text" } });
  const v = TTS_VOICES.includes(voice) ? voice : TTS_VOICES[0];
  const r = await fetch(TTS_URL, { method: "POST", headers: { "content-type": "application/json", ...(TTS_KEY ? { Authorization: "Bearer " + TTS_KEY } : {}) },
    body: JSON.stringify({ model: TTS_MODEL, input: text, voice: v, speed: Math.min(2, Math.max(0.5, +speed || 1)), response_format: "mp3" }) });
  if (!r.ok) return send(res, 502, { error: { message: (await r.text()).slice(0, 300) } });
  send(res, 200, Buffer.from(await r.arrayBuffer()), { "Content-Type": "audio/mpeg" });
}

/* ---------- JSON file store (settings, pool, sessions) ---------- */
const ID = /^[A-Za-z0-9_-]{1,64}$/;
async function store(req, res, parts) {
  if (req.method === "GET" && parts.length === 0) {
    const docs = {};
    for (const f of fs.readdirSync(STORE_DIR)) {
      if (!f.endsWith(".json")) continue;
      try { docs[f.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(STORE_DIR, f), "utf8")); } catch (e) {}
    }
    return send(res, 200, { docs });
  }
  const id = parts[0];
  if (!id || !ID.test(id)) return send(res, 400, { error: { message: "bad id" } });
  const file = path.join(STORE_DIR, id + ".json");
  if (req.method === "PUT") {
    const body = await readJSON(req, 2 * 1024 * 1024);
    const tmp = file + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(body)); fs.renameSync(tmp, file);
    if (id.startsWith("s_")) schedulePush(id);
    return send(res, 200, { ok: true });
  }
  if (req.method === "DELETE") { try { fs.unlinkSync(file); } catch (e) {} return send(res, 200, { ok: true }); }
  send(res, 405, { error: { message: "method not allowed" } });
}

/* ---------- built-in ids, read from the browser's data.js so the two can't drift ---------- */
const SECTION_NAMES = {}, PERSONA_IDS = new Set(), QUESTION_IDS = new Set();
try {
  const src = fs.readFileSync(path.join(PUBLIC, "data.js"), "utf8");
  for (const m of src.matchAll(/\{id:"([a-z0-9_]+)", name:"([^"]+)"/g)) SECTION_NAMES[m[1]] = m[2];
  for (const m of src.matchAll(/\{id:"([a-z0-9_]+)",name:"/g)) PERSONA_IDS.add(m[1]);
  for (const m of src.matchAll(/^\["([A-Za-z0-9_-]+)","/gm)) QUESTION_IDS.add(m[1]);
} catch (e) {}

/* ---------- job packs: real openings with a pinned listing, extra personas and questions ---------- */
// Packs ship in the image (jobs/) and can be dropped into the data volume (store/jobs/); the data dir wins on id clash.
const JOB_DIRS = [path.join(__dirname, "jobs"), path.join(STORE_DIR, "jobs")];
const SEC_ID = /^[a-z0-9_]{1,32}$/;
function checkJob(j) {
  const bad = m => { throw new Error(m); };
  const str = (v, what, optional) => (v === undefined && optional) ? "" : (typeof v === "string" && v.trim()) ? v : bad(what + " must be a non-empty string");
  const strs = (v, what) => Array.isArray(v) && v.every(x => typeof x === "string") ? v : bad(what + " must be a list of strings");
  if (!j || typeof j !== "object") bad("not a JSON object");
  if (typeof j.id !== "string" || !ID.test(j.id)) bad("id must match " + ID);
  const l = j.listing || bad("listing missing");
  const listing = {company: str(l.company, "listing.company"), role: str(l.role, "listing.role"), location: str(l.location, "listing.location", true),
    terms: str(l.terms, "listing.terms", true), summary: str(l.summary, "listing.summary", true), benefits: str(l.benefits, "listing.benefits", true),
    responsibilities: strs(l.responsibilities || [], "listing.responsibilities"), required: strs(l.required || [], "listing.required"), preferred: strs(l.preferred || [], "listing.preferred")};
  const personas = (j.personas || []).map((p, i) => {
    const w = `personas[${i}]`;
    if (!p || typeof p.id !== "string" || !SEC_ID.test(p.id)) bad(w + ".id is missing or invalid");
    if (PERSONA_IDS.has(p.id)) bad(w + ".id clashes with built-in persona " + p.id);
    const num = (v, d) => v === undefined ? d : Number.isFinite(v) ? v : bad(w + " has a non-numeric voice setting");
    return {id: p.id, name: str(p.name, w + ".name"), first: str(p.first, w + ".first"), role: str(p.role, w + ".role"), blurb: str(p.blurb, w + ".blurb", true),
      style: str(p.style, w + ".style"), greet: str(p.greet, w + ".greet"), voiceIdx: num(p.voiceIdx, 0), pitch: num(p.pitch, 1), rate: num(p.rate, 1)};
  });
  const sections = (j.sections || []).map((s, i) => {
    if (!s || typeof s.id !== "string" || !SEC_ID.test(s.id)) bad(`sections[${i}].id is missing or invalid`);
    if (SECTION_NAMES[s.id]) bad(`sections[${i}].id clashes with built-in section ${s.id}`);
    return {id: s.id, name: str(s.name, `sections[${i}].name`), desc: str(s.desc, `sections[${i}].desc`, true)};
  });
  const secIds = new Set(sections.map(s => s.id).concat(Object.keys(SECTION_NAMES)));
  const qids = new Set();
  const questions = (j.questions || []).map((q, i) => {
    const w = `questions[${i}]`;
    if (!Array.isArray(q) || q.length !== 5) bad(w + " must be [id, section, difficulty, question, key points]");
    const [id, s, d, text, k] = q;
    if (typeof id !== "string" || !ID.test(id) || QUESTION_IDS.has(id) || qids.has(id)) bad(w + " id is invalid or duplicated");
    if (!secIds.has(s)) bad(w + " uses unknown section " + s);
    if (![1, 2, 3].includes(d)) bad(w + " difficulty must be 1, 2 or 3");
    qids.add(id);
    return [id, s, d, str(text, w + " question"), typeof k === "string" ? k : ""];
  });
  const defaultSections = strs(j.defaultSections || [], "defaultSections").filter(s => secIds.has(s));
  const screenSections = strs(j.screenSections || [], "screenSections").filter(s => secIds.has(s));
  const screenPersona = str(j.screenPersona, "screenPersona", true);
  if (screenPersona && !PERSONA_IDS.has(screenPersona) && !personas.some(p => p.id === screenPersona)) bad("screenPersona " + screenPersona + " is not a known persona");
  return {id: j.id, title: str(j.title, "title"), source: str(j.source, "source", true), status: str(j.status, "status", true),
    listing, personas, sections, questions, defaultSections, screenPersona, screenSections};
}
// Re-read only when a pack file is added, removed or changed, so bad files are logged once rather than on every request.
let jobCache = {sig: null, jobs: []};
function loadJobs() {
  const files = [];
  for (const dir of JOB_DIRS) {
    let names = []; try { names = fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort(); } catch (e) {}
    for (const f of names) { const p = path.join(dir, f); try { files.push([p, fs.statSync(p).mtimeMs]); } catch (e) {} }
  }
  const sig = JSON.stringify(files);
  if (sig === jobCache.sig) return jobCache.jobs;
  const byId = new Map();
  for (const [p] of files) {
    try { const j = checkJob(JSON.parse(fs.readFileSync(p, "utf8"))); byId.set(j.id, j); }
    catch (e) { console.log(`job pack ${p} skipped: ${e.message}`); }
  }
  jobCache = {sig, jobs: [...byId.values()]};
  console.log(`job packs: ${jobCache.jobs.map(j => j.id).join(", ") || "none"}`);
  return jobCache.jobs;
}
const sectionName = id => SECTION_NAMES[id] || (loadJobs().flatMap(j => j.sections).find(s => s.id === id) || {}).name || id;

/* ---------- optional push to a goals tracker ---------- */

function sessionPayload(s) {
  const sc = s.scenario;
  return {
    id: s.id, ts: s.ts, persona: s.personaName, role: s.role,
    scenario_title: sc && sc.title ? (sc.company ? `${sc.title} at ${sc.company}` : sc.title) : undefined,
    summary: s.summary || null,
    answers: (s.groups || []).map(g => ({
      qid: g.qid, section: g.s, section_name: sectionName(g.s), difficulty: g.d,
      score: g.fb && Number.isInteger(g.fb.score) ? g.fb.score : null, skipped: !!g.skipped,
      verdict: g.fb ? g.fb.verdict : undefined,
    })),
  };
}

async function pushSession(id) {
  let s;
  try { s = JSON.parse(fs.readFileSync(path.join(STORE_DIR, id + ".json"), "utf8")); } catch (e) { return; }
  if (!s || !s.id || !Array.isArray(s.groups)) return;
  try {
    const r = await fetch(GOALS_URL + "/api/interviews/sessions", {
      method: "POST",
      headers: { "content-type": "application/json", "CF-Access-Client-Id": GOALS_ID, "CF-Access-Client-Secret": GOALS_SECRET },
      body: JSON.stringify(sessionPayload(s)), redirect: "manual",
    });
    if (!r.ok) console.log(`goals push ${id}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  } catch (e) { console.log(`goals push ${id}: ${e.message}`); }
}

// Sessions are saved many times while in progress; push once things settle.
const pending = new Map();
function schedulePush(id) {
  if (!GOALS_URL || !GOALS_ID) return;
  clearTimeout(pending.get(id));
  pending.set(id, setTimeout(() => { pending.delete(id); pushSession(id); }, 5000));
}

// On start, re-push every saved session (idempotent), so anything missed while goals was down catches up.
async function pushAll() {
  if (!GOALS_URL || !GOALS_ID) return;
  const ids = fs.readdirSync(STORE_DIR).filter(f => /^s_[A-Za-z0-9_-]+\.json$/.test(f)).map(f => f.slice(0, -5));
  for (const id of ids) await pushSession(id);
  console.log(`goals push: synced ${ids.length} sessions to ${GOALS_URL}`);
}

/* ---------- static ---------- */
function serveStatic(req, res, pathname) {
  let p = pathname === "/" ? "/index.html" : pathname;
  const file = path.normalize(path.join(PUBLIC, decodeURIComponent(p)));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, "forbidden");
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, "not found");
    send(res, 200, buf, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
  });
}

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "microphone=(self), camera=()");
  const url = new URL(req.url, "http://x");
  if (url.pathname === "/healthz") return send(res, 200, "ok");
  if (!allowedSource(req)) return send(res, 403, "forbidden");
  if (!authorized(req)) return send(res, 401, "Authentication required", { "WWW-Authenticate": 'Basic realm="Interview Rack"' });
  try {
    if (url.pathname === "/api/config") return send(res, 200, { ai: AI_READY, aiName: AI_NAME, provider: PROVIDER, model: MODEL, stt: !!STT_URL, tts: !!TTS_URL, ttsVoices: TTS_VOICES });
    if (url.pathname === "/api/jobs" && req.method === "GET") return send(res, 200, { jobs: loadJobs() });
    if ((url.pathname === "/api/ai" || url.pathname === "/api/claude") && req.method === "POST") return await ai(req, res);
    if (url.pathname === "/api/stt" && req.method === "POST") return await stt(req, res);
    if (url.pathname === "/api/tts" && req.method === "POST") return await tts(req, res);
    if (url.pathname === "/api/store" || url.pathname.startsWith("/api/store/")) return await store(req, res, url.pathname.split("/").slice(3).filter(Boolean));
    if (req.method === "GET" || req.method === "HEAD") return serveStatic(req, res, url.pathname);
    send(res, 405, "method not allowed");
  } catch (e) {
    if (!res.headersSent) send(res, e.status || 500, { error: { message: e.message || "server error" } });
  }
});
server.listen(PORT, () => {
  console.log(`Interview Rack listening on :${PORT} | ai=${AI_READY ? PROVIDER + ":" + MODEL : "off"} stt=${!!STT_URL} tts=${!!TTS_URL} auth=${!!(AUTH_USER || AUTH_PASS)} allow=${ALLOW_FROM.join(",") || "any"} data=${DATA}`);
  if (!AUTH_USER && !AUTH_PASS && !ALLOW_FROM.length) console.log("WARNING: no AUTH_USER/AUTH_PASS set. Anyone who can reach this port can use your AI provider.");
  loadJobs();
  pushAll();
});
