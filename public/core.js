const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmt = s => { s = Math.max(0, Math.round(s)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
// Pack sections are only in SECTIONS while their pack is active; history can still name them.
const secName = id => (SECTIONS.find(s => s.id === id) || JOBS.flatMap(j => j.sections).find(s => s.id === id) || {name: id}).name;
const wrapIdx = (i, n) => ((Math.trunc(+i) || 0) % n + n) % n;

let S = {...DEFAULTS};
let POOL = {excluded: [], starred: [], custom: []};
let HIST = [];
let RESUME = "";        // full resume text, edited on the Resume tab
let SCEN = null;        // current made-up job listing
let view = "setup";
let run = null;
let rv = null;          // session shown in review
let SAMPLE = null;      // set when an AI provider is reachable (the server's, or the visitor's own key in the cloud build)
let CFG = {ai: false, aiName: "the AI", stt: false, tts: false, ttsVoices: []};
// The cloud build (Cloudflare Worker) answers /api/config with mode "cloud": no server storage, the visitor's own AI key.
const CLOUD = () => CFG.mode === "cloud";
// The AI's name in UI copy ("Claude", or "the AI" for other providers); AIC() starts a sentence with it.
const AI = () => CFG.aiName || "the AI";
const AIC = () => AI().charAt(0).toUpperCase() + AI().slice(1);
let saveTimer = null;

function banner(msg) { const b = $("#banner"); if (b) b.textContent = msg || ""; }

/* ---------- job packs: a real opening with a pinned listing, extra interviewers and questions ---------- */
let JOBS = [];
const BASE = {sections: SECTIONS.slice(), personas: PERSONAS.slice(), questions: BUILTIN.slice()};
const activeJob = () => JOBS.find(j => j.id === S.job) || null;
// Swap the active pack into the shared lists in place, so every view and the question queue see it.
function applyJob() {
  const j = activeJob();
  // In the cloud build the built-in bank is an optional "Network engineering" pack; with no job it is always on.
  const bank = !CLOUD() || !j || S.bank !== false;
  SECTIONS.splice(0, SECTIONS.length, ...(j ? j.sections : []), ...(bank ? BASE.sections : []));
  PERSONAS.splice(0, PERSONAS.length, ...(bank ? BASE.personas : []), ...(j ? j.personas : []));
  BUILTIN.splice(0, BUILTIN.length, ...(bank ? BASE.questions : []), ...(j ? j.questions.map(([id, s, d, q, k]) => ({id, s, d, q, k})) : []));
  if (!PERSONAS.some(p => p.id === S.persona)) S.persona = (PERSONAS.find(p => p.id === DEFAULTS.persona) || PERSONAS[0]).id;
}
// The pack's listing in the same shape as a generated scenario; `job` marks it as a real opening.
function jobScen(j) {
  const l = j.listing;
  return {id: "job_" + j.id, job: j.id, company: l.company, industry: "", title: l.role, location: l.location, pay: "", terms: l.terms, benefits: l.benefits,
    about: l.summary, team: "", duties: l.responsibilities, stack: [], reqs: l.required, nice: l.preferred};
}

/* ---------- AI via the server ---------- */
function parseLoose(text) {
  const t = String(text).trim();
  const tries = [t, (t.match(/```(?:json)?\s*([\s\S]*?)```/) || [])[1]];
  const a = t.search(/[\[{]/), b = Math.max(t.lastIndexOf("}"), t.lastIndexOf("]"));
  if (a >= 0 && b > a) tries.push(t.slice(a, b + 1));
  for (const x of tries) { if (!x) continue; try { return JSON.parse(x); } catch (e) {} }
  throw {code: "invalid_json", message: "The AI's reply was not valid JSON.", text: t};
}
// send(prompt, opts) returns the reply text. The default goes through this server; the cloud build passes its own.
function makeSample(send = serverSend) {
  // Smaller models sometimes return malformed JSON; one fresh try usually fixes it.
  return {json: async (p, o = {}) => {
    try { return parseLoose(await send(p, o)); }
    catch (e) {
      // Cut off at its limit: use it if a whole JSON answer came before the cut (local models can pad
      // a finished answer up to the limit); otherwise say it was cut off. A retry would be cut off too.
      if (e.code === "truncated") { try { return parseLoose(e.text || ""); } catch (x) { throw e; } }
      if (e.code !== "invalid_json") throw e;
      return parseLoose(await send(p, o));
    }
  }};
}
async function serverSend(prompt, opts = {}) {
    let r;
    try {
      r = await fetch("/api/ai", {method: "POST", headers: {"content-type": "application/json"},
        body: JSON.stringify({prompt, tier: opts.modelTier}), signal: opts.signal});
    } catch (e) { throw {code: opts.signal && opts.signal.aborted ? "cancelled" : "upstream_error", message: String(e)}; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw {code: (j.error && j.error.code) || "upstream_error", message: (j.error && j.error.message) || "", ...(j.error && typeof j.error.text === "string" ? {text: j.error.text} : {})};
    return j.text;
}

/* ---------- storage: JSON files on the server, localStorage as a backup ---------- */
const Store = {
  chain: {}, ok: true,
  lsGet(k) { try { return JSON.parse(localStorage.getItem("irack:" + k)); } catch (e) { return null; } },
  lsSet(k, v) { try { localStorage.setItem("irack:" + k, JSON.stringify(v)); } catch (e) {} },
  save(id, obj) {
    if (CLOUD()) {   // resolves true when kept, false when not; a kept save is also synced when sync is on (cloud.js)
      const changed = typeof Local.raw === "function" ? Local.raw(id) !== JSON.stringify(obj) : true;
      const ok = Local.put(id, obj);
      if (ok && typeof syncOnSave === "function") syncOnSave(id, changed);
      return Promise.resolve(ok);
    }
    if (id.startsWith("s_")) { const a = (this.lsGet("sessions") || []).filter(x => x.id !== id); a.push(obj); this.lsSet("sessions", a); }
    else this.lsSet(id, obj);
    const prev = this.chain[id] || Promise.resolve();
    const p = prev.then(async () => {
      const r = await fetch("/api/store/" + id, {method: "PUT", headers: {"content-type": "application/json"}, body: JSON.stringify(obj)});
      if (!r.ok) throw new Error(r.status);
      return true;
    }).catch(() => { this.ok = false; banner("Could not save to the server. A copy was kept in this browser."); return false; });
    this.chain[id] = p; return p;
  },
  async del(id) {
    if (CLOUD()) { Local.drop(id); if (typeof syncOnDel === "function") syncOnDel(id); return; }
    if (id.startsWith("s_")) this.lsSet("sessions", (this.lsGet("sessions") || []).filter(x => x.id !== id));
    try { await fetch("/api/store/" + id, {method: "DELETE"}); } catch (e) {}
  },
  async loadAll() {
    if (CLOUD()) return this.loadCloud();
    let settings = this.lsGet("settings"), pool = this.lsGet("pool"), resume = this.lsGet("resume"), scen = this.lsGet("scenario");
    const sess = new Map((this.lsGet("sessions") || []).map(x => [x.id, x]));
    try {
      const r = await fetch("/api/store"); if (!r.ok) throw new Error(r.status);
      const {docs} = await r.json();
      for (const [id, v] of Object.entries(docs)) {
        if (id === "settings") settings = v; else if (id === "pool") pool = v; else if (id === "resume") resume = v; else if (id === "scenario") scen = v; else if (id === "inspiration") INSPO = Array.isArray(v.jobs) ? v.jobs : [];
        else if (id.startsWith("s_")) sess.set(id, v);
      }
    } catch (e) { this.ok = false; banner("Could not reach saved history on the server. Showing this browser's copy."); }
    if (settings) S = {...DEFAULTS, ...settings};
    if (pool) POOL = {excluded: [], starred: [], custom: [], ...pool};
    if (resume && typeof resume.text === "string") RESUME = resume.text;
    if (scen && scen.company) SCEN = scen;
    HIST = [...sess.values()].sort((a, b) => b.ts - a.ts);
  },
  // Cloud build: everything lives in this tab (sessionStorage), or on this device too if the visitor opted in.
  loadCloud() {
    const docs = Local.all(), sess = [];
    for (const [id, v] of Object.entries(docs)) {
      if (id === "settings") S = {...DEFAULTS, ...v}; else if (id === "pool") POOL = {excluded: [], starred: [], custom: [], ...v};
      else if (id === "resume" && v && typeof v.text === "string") RESUME = v.text; else if (id === "scenario" && v && v.company) SCEN = v;
      else if (id === "intake") INTAKE = {...INTAKE, ...v}; else if (id === "pack" && v && v.id) JOBS = [v];
      else if (id.startsWith("s_")) sess.push(v);
    }
    HIST = sess.sort((a, b) => b.ts - a.ts);
  }
};
/* ---------- candidate and scenario context for prompts ---------- */
// Packs with an interviewer of their own may have dropped the built-in ones (cloud build), so fall back to whoever exists.
const anyPersona = () => PERSONAS.find(x => x.id === S.persona) || PERSONAS[1] || PERSONAS[0];
const candidate = () => RESUME.trim() ? "Full resume (the only source of facts about the candidate):\n" + RESUME.trim()
  : PROFILE.trim() ? PROFILE.trim()
  : "No resume was provided. Treat the candidate as an experienced network engineer, and do not invent employers, projects or numbers for them.";
// Interviewer greetings say "{name}"; with no name set, drop it cleanly ("Hi {name}, I'm Dana" -> "Hi, I'm Dana").
const greetText = p => { const n = String(S.name || "").trim(), g = p.greet || "";
  return n ? g.replace(/\{name\}/g, n) : g.replace(/^\{name\},\s*/, "").replace(/\s*\{name\}/g, ""); };
function scenText(sc) {
  if (!sc) return "";
  const l = a => (a || []).map(x => "- " + x).join("\n");
  return [`${sc.title} at ${sc.company}${sc.industry ? " (" + sc.industry + ")" : ""}${sc.location ? ", " + sc.location : ""}${sc.pay ? ", " + sc.pay : ""}`,
    sc.terms && "Terms: " + sc.terms,
    sc.about && "About: " + sc.about,
    sc.team && "Team: " + sc.team,
    "Responsibilities:\n" + l(sc.duties),
    sc.stack && sc.stack.length && "Tech stack: " + sc.stack.join(", "),
    "Requirements:\n" + l(sc.reqs),
    "Nice to have:\n" + l(sc.nice)].filter(Boolean).join("\n");
}
function scenHTML(sc) {
  if (!sc) return "";
  const li = a => (a || []).map(x => `<li>${esc(x)}</li>`).join("");
  return `<div class="job"><h3>${esc(sc.title)}</h3>
    <div class="jobmeta">${[sc.company, sc.industry, sc.location, sc.pay, sc.terms].filter(Boolean).map(esc).join(" &middot; ")}</div>
    ${sc.about ? `<p>${esc(sc.about)}</p>` : ""}${sc.team ? `<p><b>The team:</b> ${esc(sc.team)}</p>` : ""}
    <h4>What you'll do</h4><ul>${li(sc.duties)}</ul>
    ${sc.stack && sc.stack.length ? `<h4>Stack</h4><div class="stack">${sc.stack.map(x => `<span class="tag">${esc(x)}</span>`).join("")}</div>` : ""}
    <h4>Requirements</h4><ul>${li(sc.reqs)}</ul>
    ${sc.nice && sc.nice.length ? `<h4>Nice to have</h4><ul>${li(sc.nice)}</ul>` : ""}
    ${sc.benefits ? `<h4>Benefits</h4><p>${esc(sc.benefits)}</p>` : ""}</div>`;
}
// INSPO: anonymized summaries of real postings the candidate applied to (store doc "inspiration").
// Each made-up listing riffs on one of them so scenarios stay close to the jobs actually being pursued.
let INSPO = [];
function pickInspo() {
  if (!INSPO.length) return null;
  const pool = INSPO.flatMap(x => x.weight > 1 ? [x, x] : [x]);
  return pool[Math.floor(Math.random() * pool.length)];
}
async function genScenario() {
  const seed = pickInspo();
  const lst = a => (a || []).join("; ");
  const inspo = seed ? `Base it on this real posting the candidate applied to. Keep its kind of role, seniority, scale and the shape of its stack and requirements, but invent a different company and change the specifics (numbers, current project, team details) so it is clearly a new listing. Do not copy sentences and do not name the original employer.
Title: ${seed.title}. Industry: ${seed.industry}. Scale: ${seed.org_scale || "not stated"}. Location: ${seed.location || "remote"}. Pay: ${seed.pay || "not stated"}.
Environment: ${seed.environment}
Team: ${seed.team || "not stated"}
Responsibilities: ${lst(seed.responsibilities)}
Stack: ${lst(seed.stack)}
Requirements: ${lst(seed.requirements)}
Nice to have: ${lst(seed.nice_to_have)}` : `Make it a hands-on network engineering role (senior individual contributor, not a manager) at a mid-to-large enterprise.`;
  const r = await SAMPLE.json(`Invent a short, realistic job listing for a mock interview. The company is fictional: make up a believable name that is not a real company.
${inspo}

The candidate it is for: ${candidate()}

Fit rules: this should be a job the candidate would realistically apply to and be competitive for. At least three quarters of the stack and requirements must be things the resume clearly shows. Include at most two stretch items they have little or no experience with, and only ones that fit the role. ${String(S.prefs || "").trim() ? "The candidate's job preferences (location, pay, work style), which the listing must meet: " + S.prefs.trim() : "Location and pay are realistic for the role."}
Make the environment concrete: site counts, users, uptime or compliance pressures, and a project the team is in the middle of.
Reply with only JSON:
{"company":"name","industry":"short phrase","title":"job title","location":"text","pay":"range",
 "about":"2-3 sentences about the company and its network",
 "team":"1-2 sentences on the team, who it reports to and the current big project",
 "duties":["4-6 short items"],"stack":["7-10 specific products and protocols"],
 "reqs":["4-6 short items"],"nice":["2-3 short items"]}`, {cache: false});
  const arr = (a, n) => Array.isArray(a) ? a.map(String).slice(0, n) : [];
  if (!r || !r.company || !r.title) throw {code: "invalid_json", message: "incomplete listing"};
  return {id: "j_" + Date.now().toString(36), ts: Date.now(), company: String(r.company), industry: String(r.industry || ""), title: String(r.title),
    location: String(r.location || "Remote"), pay: String(r.pay || ""), about: String(r.about || ""), team: String(r.team || ""),
    duties: arr(r.duties, 6), stack: arr(r.stack, 10), reqs: arr(r.reqs, 6), nice: arr(r.nice, 3), basedOn: seed ? seed.title : ""};
}

function saveSettingsSoon() { clearTimeout(saveTimer); saveTimer = setTimeout(() => Store.save("settings", S), 600); }
function savePool() { return Store.save("pool", POOL); }

/* ---------- speech output: browser voices or an OpenAI-compatible TTS server ---------- */
const useServerTTS = () => CFG.tts && (S.ttsEngine === "server" || (S.ttsEngine === "auto" && CFG.tts));
// Turns one sentence into an audio Blob. The Docker build asks its own /api/tts; the cloud build swaps in a call
// straight to the visitor's voice provider (cloud.js).
const ttsServer = (text, voice, speed) => fetch("/api/tts", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text, voice, speed})})
  .then(r => { if (!r.ok) throw new Error(r.status); return r.blob(); });
let TTS_FETCH = ttsServer;
const TTS = {
  ok: "speechSynthesis" in window, voices: [], gen: 0, audio: null,
  load() {
    if (!this.ok) return;
    const f = () => { this.voices = speechSynthesis.getVoices().filter(v => /^en/i.test(v.lang)); renderControls(); };
    f(); try { speechSynthesis.onvoiceschanged = f; } catch (e) {}
  },
  pick(p) {
    if (S.voiceURI && S.voiceURI !== "auto") { const v = this.voices.find(v => v.voiceURI === S.voiceURI); if (v) return v; }
    return this.voices.length ? this.voices[wrapIdx(p.voiceIdx, this.voices.length)] : null;
  },
  cancel() {
    this.gen++;
    if (this.audio) { try { this.audio.pause(); } catch (e) {} this.audio = null; }
    if (this.ok) try { speechSynthesis.cancel(); } catch (e) {}
    setTalking(false);
  },
  speak(text, done, persona) {
    const p = persona || anyPersona();
    if (!S.speak) { done && done(); return; }
    this.cancel();
    const g = this.gen;
    const parts = (text.match(/[^.!?]+[.!?]*\s*/g) || [text]).map(s => s.trim()).filter(Boolean);
    setTalking(true);
    if (useServerTTS()) this.speakServer(parts, g, done, p);
    else if (this.ok) this.speakBrowser(parts, g, done, p);
    else { setTalking(false); done && done(); }
  },
  speakBrowser(parts, g, done, p) {
    let i = 0;
    const next = () => {
      if (g !== this.gen) return;
      if (i >= parts.length) { setTalking(false); done && done(); return; }
      const u = new SpeechSynthesisUtterance(parts[i++]);
      const v = this.pick(p); if (v) u.voice = v;
      u.pitch = p.pitch; u.rate = Math.min(2, Math.max(0.5, p.rate * S.rate)); u.volume = S.volume;
      u.onend = next; u.onerror = next;
      try { speechSynthesis.speak(u); } catch (e) { next(); }
    };
    next();
  },
  speakServer(parts, g, done, p) {
    const voices = CFG.ttsVoices.length ? CFG.ttsVoices : ["alloy"];
    const voice = S.ttsVoice && S.ttsVoice !== "auto" && voices.includes(S.ttsVoice) ? S.ttsVoice : voices[wrapIdx(p.voiceIdx, voices.length)];
    const speed = Math.min(2, Math.max(0.5, p.rate * S.rate));
    let why = "";   // cloud build: what the visitor's voice provider said went wrong
    const fetchPart = i => TTS_FETCH(parts[i], voice, speed).then(b => URL.createObjectURL(b)).catch(e => { why = (e && e.message) || ""; return null; });
    let i = 0, pending = fetchPart(0);
    const step = async () => {
      if (g !== this.gen) return;
      if (i >= parts.length) { setTalking(false); done && done(); return; }
      const url = await pending; if (g !== this.gen) return;
      if (!url) { banner(CLOUD() ? (why || "Your voice provider did not answer.") + " Using the browser's voice instead." : "The speech server did not answer. Falling back to browser voices."); this.speakBrowser(parts.slice(i), g, done, p); return; }
      const cur = i++; if (i < parts.length) pending = fetchPart(i);
      const a = new Audio(url); a.volume = S.volume; this.audio = a;
      const after = () => { URL.revokeObjectURL(url); step(); };
      a.onended = after; a.onerror = after; a.play().catch(after);
    };
    step();
  }
};
function setTalking(on) { const a = $("#avatar"); if (a) a.classList.toggle("talk", on); }

/* ---------- speech input: browser recognition or recording sent to an STT server ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const canRecord = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && window.MediaRecorder);
// STT_ON: whether recordings are transcribed (the cloud build adds GadgetCraft's own dictation to CFG.stt);
// STT_PICK: which transcriber a recording goes to. cloud.js replaces both.
let STT_ON = () => CFG.stt;
const useServerSTT = () => STT_ON() && canRecord && (S.sttEngine === "server" || S.sttEngine === "auto");
// Turns a recording into text. The Docker build posts it to its own /api/stt; the cloud build swaps in a call
// straight to the visitor's speech provider (cloud.js). Throws {message} with words fit for the banner.
async function sttServer(blob) {
  let r, j;
  try { r = await fetch("/api/stt", {method: "POST", headers: {"content-type": blob.type}, body: blob}); j = await r.json(); }
  catch (e) { throw {message: "Transcription failed. Check the speech server."}; }
  if (!r.ok) throw {message: "Transcription failed. Check the speech server."};
  return String(j.text || "");
}
let STT_SEND = sttServer;
let STT_PICK = () => STT_SEND;
// Optional: given the mic stream, starts capturing its raw audio beside the recorder. Returns {stop() -> {samples, rate} | null}, or null.
let PCM_TAP = () => null;
const MIC = {
  rec: null, on: false, state: "idle", base: "", fin: "", fails: 0, t0: 0, server: false, busy: false, mr: null, stream: null, chunks: [], ta: null, tap: null, starting: false,
  held: null,   // {blob, ta}: a recording whose transcription failed, kept so Retry can send it again
  async start() {
    if (this.on || this.busy || this.starting) return;   // starting: the mic is still opening for a recording
    if (!window.isSecureContext) { this.state = "insecure"; updateMic(); return; }
    if (useServerSTT()) return this.startRec();
    if (!SR) { this.state = "unsupported"; updateMic(); return; }
    if (this.state === "blocked") { updateMic(); return; }
    const ta = $("#ans"); if (!ta) return;
    this.server = false; this.base = ta.value; this.fin = "";
    const r = new SR(); r.continuous = true; r.interimResults = true; r.lang = "en-US";
    r.onresult = e => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) this.fin += t.trim() + " "; else interim += t;
      }
      this.paint(interim);
    };
    r.onerror = e => { if (e.error === "not-allowed" || e.error === "service-not-allowed") { this.state = "blocked"; this.on = false; } else if (e.error === "network") { this.state = "network"; this.on = false; } };
    r.onend = () => {
      if (this.on && !this.server) {
        if (Date.now() - this.t0 < 1500) this.fails++; else this.fails = 0;
        if (this.fails > 4) { this.on = false; this.state = "idle"; }
        else { this.t0 = Date.now(); try { r.start(); } catch (e) { this.on = false; } }
      }
      updateMic();
    };
    this.rec = r; this.on = true; this.t0 = Date.now();
    try { r.start(); } catch (e) { this.on = false; this.state = "blocked"; }
    updateMic();
  },
  async startRec() {
    this.ta = $("#ans"); if (!this.ta) return;
    this.starting = true;
    try { this.stream = await navigator.mediaDevices.getUserMedia({audio: true}); }
    catch (e) { this.state = "blocked"; updateMic(); return; }
    finally { this.starting = false; }
    const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"].find(m => MediaRecorder.isTypeSupported(m));
    this.mr = new MediaRecorder(this.stream, mime ? {mimeType: mime} : undefined);
    const chunks = this.chunks = [];   // this recorder's own: a late chunk can't land in the next recording
    this.mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    this.mr.start(1000); this.on = true; this.server = true;
    this.tap = null; try { this.tap = PCM_TAP(this.stream); } catch (e) {}   // a tap that fails never stops the recording
    updateMic();
  },
  // Stops listening. In server mode this resolves after the recording has been transcribed into the answer box.
  stop() {
    if (this.server) return this.stopRec(true);
    this.on = false; try { this.rec && this.rec.stop(); } catch (e) {} this.rec = null; updateMic();
    return Promise.resolve();
  },
  cancel() {   // stop and throw the audio away
    if (this.server) return this.stopRec(false);
    return this.stop();
  },
  stopRec(transcribe) {
    const mr = this.mr, ta = this.ta, tap = this.tap, stream = this.stream, chunks = this.chunks; this.mr = null; this.tap = null; this.on = false; this.server = false; updateMic();
    if (!mr) return Promise.resolve();
    return new Promise(resolve => {
      mr.onstop = async () => {
        let pcm = null; try { pcm = tap && tap.stop(); } catch (e) {}
        try { stream.getTracks().forEach(t => t.stop()); } catch (e) {}   // this recording's mic, not a newer one's
        const blob = new Blob(chunks, {type: mr.mimeType || "audio/webm"});
        if (pcm) blob.pcm = pcm;   // the same answer as raw audio, so it can be sent without decoding the recording
        if (transcribe && blob.size > 2000) {
          this.held = null;   // a new recording replaces one kept from before
          await this.send(blob, ta);
        }
        resolve();
      };
      try { mr.stop(); } catch (e) { try { tap && tap.stop(); } catch (_) {} resolve(); }
    });
  },
  // Transcribes one recording into its answer box. On failure the recording is kept for retry().
  async send(blob, ta) {
    this.busy = true; updateMic();
    try {
      const text = (await STT_PICK()(blob)).trim();
      if (text && ta && document.contains(ta)) ta.value = (ta.value.trim() ? ta.value.trimEnd() + " " : "") + text;
      this.held = null;
    } catch (e) {
      this.held = {blob, ta};
      banner(((e && e.message) || "Transcription failed.") + " Your recording is kept: press Retry transcription, or type your answer.");
    }
    this.busy = false; updateMic();
  },
  // A kept recording still belongs to the question on screen (its answer box is still there).
  keeps() { return !!(this.held && this.held.ta && document.contains(this.held.ta)); },
  async retry() {
    if (this.busy || this.on) return;
    if (!this.keeps()) { this.held = null; updateMic(); return; }
    const {blob, ta} = this.held;
    await this.send(blob, ta);
  },
  paint(interim) {
    const ta = $("#ans"); if (!ta) return;
    const sep = this.base && !/\s$/.test(this.base) ? " " : "";
    ta.value = this.base + sep + this.fin + interim; ta.scrollTop = ta.scrollHeight;
  }
};
function updateMic() {
  const b = $("#micbtn"), t = $("#mictext"); if (!b || !t) return;
  b.classList.toggle("on", MIC.on);
  b.setAttribute("aria-pressed", MIC.on ? "true" : "false");
  const srv = useServerSTT();
  const r = $("#micretry"); if (r) r.hidden = !MIC.keeps() || MIC.busy || MIC.on;
  t.textContent = MIC.busy ? "Transcribing..." :
    MIC.keeps() && !MIC.on ? "Transcription failed. Your recording is kept: press Retry transcription, or type your answer." :
    MIC.on ? (srv ? "Recording. Press the button or submit to transcribe." : "Listening. Speak your answer.") :
    MIC.state === "insecure" ? "The microphone needs HTTPS or localhost. Serve this app over HTTPS (see the README)." :
    MIC.state === "blocked" ? "Microphone access was denied. Allow it in the browser's site settings." :
    MIC.state === "network" ? (CLOUD() ? "Browser speech recognition lost its connection. Try again, add a speech key on the Your job tab, or type your answer below." : "Browser speech recognition lost its connection. Try again, or configure STT_URL for a local Whisper server.") :
    (!srv && !SR) ? (CLOUD() ? "This browser has no built-in speech recognition. To dictate, add a speech key (Groq, OpenAI or ElevenLabs) on the Your job tab, or use Chrome or Edge. You can also type your answer below." : "This browser has no built-in speech recognition (Firefox). Configure STT_URL (see the README) or use Chrome or Edge.") :
    "Mic is off. Press the button to dictate.";
}
