/* ---------- pool helpers ---------- */
const allQ = () => BUILTIN.concat(POOL.custom);
function available() {
  return allQ().filter(q => S.sections.includes(q.s) && !POOL.excluded.includes(q.id) && (!S.diff || q.d === +S.diff));
}
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function buildQueue() {
  let a = available();
  const order = SECTIONS.map(s => s.id);
  a = S.order === "random" ? shuffle(a) : a.slice().sort((x, y) => order.indexOf(x.s) - order.indexOf(y.s));
  if (S.starredFirst) a = a.filter(q => POOL.starred.includes(q.id)).concat(a.filter(q => !POOL.starred.includes(q.id)));
  return a.slice(0, Math.max(1, +S.count));
}
const pips = d => `<span class="pips" title="${["", "Easy", "Medium", "Hard"][d]}">${[1, 2, 3].map(i => `<i class="${i <= d ? "on" : ""}"></i>`).join("")}</span>`;
const leds = v => { const n = Math.max(0, Math.min(5, Math.round(+v) || 0));   // a number 0-5, whatever a saved or imported score holds
  return `<span class="leds s${n}" title="${n} of 5">${[1, 2, 3, 4, 5].map(i => `<i class="${i <= n ? "on" : ""}"></i>`).join("")}</span>`; };

/* ---------- nav + dispatcher ---------- */
function renderNav() {
  const n = $("#nav");
  if (view === "run" || view === "review") { n.hidden = true; return; }
  n.hidden = false;
  const tabs = CLOUD() ? [["intake", "Your job"], ["find", "Find a job"], ["setup", "Interview"], ["pool", "Question pool"], ["hist", "History"]]
    : [["setup", "Interview"], ["pool", "Question pool"], ["resume", "Resume"], ["hist", "History"]];
  n.innerHTML = tabs
    .map(([v, l]) => `<button class="gc-btn gc-btn--ghost" data-act="nav" data-v="${v}" aria-current="${view === v}">${l}</button>`).join("");
}
function render() {
  renderNav();
  const m = $("#main");
  if (view === "setup") { m.innerHTML = viewSetup(); renderControls(); refreshSetupSummary(); }
  else if (view === "pool") { m.innerHTML = viewPool(); }
  else if (view === "hist") { m.innerHTML = viewHist(); }
  else if (view === "resume") { m.innerHTML = viewResume(); }
  else if (view === "run") { m.innerHTML = viewRun(); renderControls(); updateMic(); paintTimers(); }
  else if (view === "review") { m.innerHTML = viewReview(); }
  else if (view === "intake") { m.innerHTML = viewIntake(); afterIntake(); }
  else if (view === "find") { m.innerHTML = viewFind(); }
  window.scrollTo(0, 0);
}
function go(v) { view = v; render(); }

/* ---------- live controls (timers, follow-ups, audio) ---------- */
function opt(vals, cur) { return vals.map(([v, l]) => `<option value="${v}"${String(v) === String(cur) ? " selected" : ""}>${esc(l)}</option>`).join(""); }
function ctlLiveHTML() {
  const voices = [["auto", "Auto (per interviewer)"]].concat(TTS.voices.map(v => [v.voiceURI, v.name + " (" + v.lang + ")"]));
  return `
  <div class="field"><label for="k-perQ">Time per question<small>Countdown starts after the question is read.</small></label>
    <select class="gc-input" id="k-perQ" data-k="perQ" data-t="num">${opt([[0, "No limit"], [60, "1 min"], [90, "1.5 min"], [120, "2 min"], [180, "3 min"], [300, "5 min"]], S.perQ)}</select></div>
  <div class="field"><label for="k-auto">Submit when time is up</label><input id="k-auto" type="checkbox" data-k="autoSubmit" ${S.autoSubmit ? "checked" : ""}></div>
  <div class="field"><label for="k-total">Session limit<small>Ends the interview and goes to review.</small></label>
    <select class="gc-input" id="k-total" data-k="total" data-t="num">${opt([[0, "No limit"], [10, "10 min"], [15, "15 min"], [20, "20 min"], [30, "30 min"], [45, "45 min"], [60, "60 min"]], S.total)}</select></div>
  <div class="field"><label for="k-fu">Live follow-up questions<small>Per question, written by ${esc(AI())} as the interviewer.</small></label>
    <select class="gc-input" id="k-fu" data-k="followups" data-t="num">${opt([[0, "Off"], [1, "Up to 1"], [2, "Up to 2"]], S.followups)}</select></div>
  <div class="field"><label for="k-speak">Interviewer speaks aloud</label><input id="k-speak" type="checkbox" data-k="speak" ${S.speak ? "checked" : ""}></div>
  ${voiceFields(voices)}
  <div class="field"><label for="k-rate">Speaking speed</label><span class="row"><input id="k-rate" type="range" min="0.7" max="1.4" step="0.05" value="${esc(S.rate)}" data-k="rate" data-t="num"><span class="out" data-out="rate">${fmtOut("rate", S.rate)}</span></span></div>
  <div class="field"><label for="k-vol">Volume</label><span class="row"><input id="k-vol" type="range" min="0" max="1" step="0.05" value="${esc(S.volume)}" data-k="volume" data-t="num"><span class="out" data-out="volume">${fmtOut("volume", S.volume)}</span></span></div>
  <div class="field"><label for="k-al">Start the mic after each question</label><input id="k-al" type="checkbox" data-k="autoListen" ${S.autoListen ? "checked" : ""}></div>
  ${STT_ON() ? (CLOUD() && typeof gcSTTOn === "function" && gcSTTOn()
    ? `<div class="field"><label for="k-stt">Speech recognition<small>GadgetCraft transcribes your recorded answer on your plan's credits and works in any browser. Browser is free but less accurate.</small></label>
    <select class="gc-input" id="k-stt" data-k="sttEngine">${opt([["auto", "Auto (GadgetCraft)"], ["server", "GadgetCraft (plan credits)"], ["browser", "Browser (free)"]], S.sttEngine)}</select></div>`
    : CLOUD()
    ? `<div class="field"><label for="k-stt">Speech recognition<small>Speech key sends your recorded answer to your speech provider and works in any browser. Billed to your account.</small></label>
    <select class="gc-input" id="k-stt" data-k="sttEngine">${opt([["auto", "Auto (speech key)"], ["server", "Speech key"], ["browser", "Browser"]], S.sttEngine)}</select></div>`
    : `<div class="field"><label for="k-stt">Speech recognition<small>Server uses your Whisper endpoint and works in any browser.</small></label>
    <select class="gc-input" id="k-stt" data-k="sttEngine">${opt([["auto", "Auto (server)"], ["server", "Server (Whisper)"], ["browser", "Browser"]], S.sttEngine)}</select></div>`) : ""}`;
}
function voiceFields(voices) {
  const engine = !CFG.tts ? "" : CLOUD()
    ? `<div class="field"><label for="k-tts">Voice engine<small>Speech key voices the interviewer through your speech provider. Billed to your account.</small></label>
    <select class="gc-input" id="k-tts" data-k="ttsEngine">${opt([["auto", "Auto (speech key)"], ["server", "Speech key"], ["browser", "Browser"]], S.ttsEngine)}</select></div>`
    : `<div class="field"><label for="k-tts">Voice engine<small>Server uses your TTS endpoint.</small></label>
    <select class="gc-input" id="k-tts" data-k="ttsEngine">${opt([["auto", "Auto (server)"], ["server", "Server (TTS)"], ["browser", "Browser"]], S.ttsEngine)}</select></div>`;
  if (useServerTTS()) {
    const names = CFG.ttsVoiceNames || {}, sv = [["auto", "Auto (per interviewer)"]].concat(CFG.ttsVoices.map(v => [v, names[v] || v]));
    return engine + `<div class="field"><label for="k-voice">Voice</label><select class="gc-input" id="k-voice" data-k="ttsVoice">${opt(sv, S.ttsVoice)}</select></div>`;
  }
  return engine + `<div class="field"><label for="k-voice">Voice</label><select class="gc-input" id="k-voice" data-k="voiceURI">${opt(voices, S.voiceURI)}</select></div>`;
}
function renderControls() { $$(".ctlhost").forEach(h => { if (!h.contains(document.activeElement)) h.innerHTML = ctlLiveHTML(); }); }
function fmtOut(k, v) { return k === "rate" ? (+v).toFixed(2) + "x" : k === "volume" ? Math.round(v * 100) + "%" : String(v); }
function applySetting(el) {
  const k = el.dataset.k;
  const v = el.type === "checkbox" ? el.checked : el.dataset.t === "num" ? +el.value : el.value;
  if (S[k] === v) return;
  S[k] = v; saveSettingsSoon();
  const o = $(`[data-out="${k}"]`); if (o) o.textContent = fmtOut(k, v);
  if (k === "speak" && !v) { TTS.cancel(); if (run && !run.clockStarted && !run.paused) startClock(); }
  if (k === "count" || k === "diff" || k === "order") refreshSetupSummary();
  if (k === "ttsEngine" || k === "sttEngine") { $$(".ctlhost").forEach(h => { h.innerHTML = ctlLiveHTML(); }); updateMic(); }
  if (k === "job" || k === "bank") selectJob();
}

/* ---------- job packs ---------- */
function selectJob() {
  applyJob();
  const j = activeJob(), ids = SECTIONS.map(s => s.id);
  if (j) {
    if (j.personas.length) S.persona = j.personas[0].id;
    S.sections = j.defaultSections.filter(id => ids.includes(id));
  } else S.sections = S.sections.filter(id => ids.includes(id));
  if (!S.sections.length) S.sections = ids;
  saveSettingsSoon(); render();
}
// Recruiter-screen preset for the pack: its screen persona on fit and behavioral questions, short, one follow-up.
const SCREEN = {sections: ["heb", "beh"], count: 7, followups: 1};
// A pack can name its own screen sections; otherwise the higher-ed default applies.
const screenSecs = j => (j && j.screenSections && j.screenSections.length) ? j.screenSections : SCREEN.sections;
function screenPreset() {
  const j = activeJob(); if (!j || !j.screenPersona) return;
  const ids = SECTIONS.map(s => s.id);
  S.persona = j.screenPersona; S.sections = screenSecs(j).filter(id => ids.includes(id));
  S.count = SCREEN.count; S.followups = SCREEN.followups;
  Store.save("settings", S); render();
}
function jobCard() {
  if (!JOBS.length) return CLOUD() ? `<section class="gc-card card"><h2>Job <small>a real opening to practice for</small></h2>
    <p class="note">Paste a job listing on the Your job tab and the interview is built around it. Until then you get general network engineering questions.</p>
    <div class="row"><button class="gc-btn btn" data-act="nav" data-v="intake">Add a job listing</button></div></section>` : "";
  const j = activeJob(), sp = j && j.screenPersona && PERSONAS.find(p => p.id === j.screenPersona);
  return `<section class="gc-card card"><h2>Job <small>a real opening to practice for</small></h2>
    <div class="field"><label for="k-job">Practice for<small>Pins the real listing and adds its interviewers and questions.</small></label>
      <select class="gc-input" id="k-job" data-k="job">${opt([["", CLOUD() ? "None (general network engineering)" : "None (generated scenario)"]].concat(JOBS.map(x => [x.id, x.title])), S.job)}</select></div>
    ${CLOUD() && j ? `<div class="field"><label for="k-bank">Add the Network engineering questions<small>The built-in bank of networking questions and its four interviewers.</small></label><input id="k-bank" type="checkbox" data-k="bank" ${S.bank !== false ? "checked" : ""}></div>` : ""}
    ${j && j.status ? `<p class="note">${esc(j.status)}</p>` : ""}
    ${sp ? `<div class="row" style="margin-top:8px"><button class="gc-btn btn" data-act="screen-preset">Recruiter screen</button>
      <span class="note">${esc(sp.first)}, ${screenSecs(j).map(secName).map(esc).join(" + ")}, ${SCREEN.count} questions, ${SCREEN.followups} follow-up</span></div>` : ""}
  </section>`;
}
const sessJob = se => se.job ? se.job.title : se.scenario ? se.scenario.title + " at " + se.scenario.company : "";

/* ---------- setup ---------- */
function refreshSetupSummary() {
  const el = $("#sumline"); if (!el) return;
  const n = available().length, c = Math.min(+S.count, n);
  const per = S.perQ > 0 ? S.perQ / 60 * 0.8 : 2.5;
  const mins = Math.round(c * (per + S.followups * per * 0.6));
  el.innerHTML = `<b>${c}</b> of ${n} available questions, about ${mins} min`;
  const r = $("#k-count"); if (r) { r.max = Math.max(1, Math.min(30, n)); }
  const st = $("#startbtn"); if (st) st.disabled = n === 0;
}
function viewSetup() {
  const weak = weakSections();
  const n = available().length;
  return `<div class="cols"><div>
    <section class="gc-card card"><h2>Interviewer <small>who asks, how hard they push</small></h2>
      <div class="persons">${PERSONAS.map(p => `<button class="person" data-act="persona" data-id="${p.id}" aria-pressed="${S.persona === p.id}"><b>${esc(p.name)}</b><span>${esc(p.role)}</span><span>${esc(p.blurb)}</span></button>`).join("")}</div>
      <div class="row" style="margin-top:10px"><button class="gc-btn btn" data-act="hear">Hear ${esc(anyPersona().first)}</button></div>
    </section>
    <section class="gc-card card"><h2>Sections <small>${SECTIONS.filter(s => S.sections.includes(s.id)).length} of ${SECTIONS.length} on</small></h2>
      <div class="chips">${SECTIONS.map(s => `<button class="chip" data-act="sec" data-id="${s.id}" aria-pressed="${S.sections.includes(s.id)}" title="${esc(s.desc)}">${esc(s.name)} <em>${allQ().filter(q => q.s === s.id && !POOL.excluded.includes(q.id)).length}</em></button>`).join("")}</div>
      <div class="row" style="margin-top:10px"><button class="gc-btn btn" data-act="secs-all">All</button><button class="gc-btn btn" data-act="secs-none">None</button>
        <button class="gc-btn btn" data-act="secs-weak" ${weak.length ? "" : "disabled"} title="Your two lowest-scoring sections from past sessions">Weakest two</button></div>
      <p class="note">To drill one subject, turn the others off.</p>
    </section></div>
  <div>
    ${jobCard()}
    ${activeJob() ? `<section class="gc-card card"><h2>Scenario <small>pinned from the job</small></h2><div id="scenbox">${scenBox()}</div></section>`
    : `<section class="gc-card card"><h2>Scenario <small>a made-up job to interview for</small></h2>
      <div class="field"><label for="k-scen">Interview for this listing<small>Interviewers frame follow-ups and feedback around it.</small></label><input id="k-scen" type="checkbox" data-k="useScenario" ${S.useScenario ? "checked" : ""}></div>
      <div id="scenbox">${scenBox()}</div>
    </section>`}
    <section class="gc-card card"><h2>Session</h2>
      <div class="field"><label for="k-count">Questions</label><span class="row"><input id="k-count" type="range" min="1" max="${Math.max(1, Math.min(30, n))}" step="1" value="${esc(S.count)}" data-k="count" data-t="num"><span class="out" data-out="count">${esc(S.count)}</span></span></div>
      <div class="field"><label>Order</label><span class="seg"><button data-act="order" data-v="random" aria-pressed="${S.order === "random"}">Shuffle</button><button data-act="order" data-v="seq" aria-pressed="${S.order === "seq"}">By section</button></span></div>
      <div class="field"><label for="k-diff">Difficulty</label><select class="gc-input" id="k-diff" data-k="diff" data-t="num">${opt([[0, "All levels"], [1, "Easy"], [2, "Medium"], [3, "Hard"]], S.diff)}</select></div>
      <div class="field"><label for="k-star">Starred questions first</label><input id="k-star" type="checkbox" data-k="starredFirst" ${S.starredFirst ? "checked" : ""}></div>
    </section>
    <section class="gc-card card"><h2>Timer, follow-ups and audio <small>also available during the session</small></h2><div class="ctlhost"></div></section>
    <section class="gc-card card startbar"><div id="sumline"></div><button id="startbtn" class="gc-btn gc-btn--primary btn pri big" data-act="start">Start interview</button></section>
    <p class="note">${SAMPLE ? "" : `${esc(AIC())} isn't reachable yet. Follow-ups and feedback need it.`}</p>
  </div></div>`;
}
let scenBusy = false;
function scenBox() {
  const j = activeJob();
  if (j) { const sc = jobScen(j); return `<details class="jobwrap"><summary><b>${esc(sc.title)}</b> <span class="muted">&middot; ${esc(sc.company)}</span></summary>${scenHTML(sc)}</details>
    <p class="note">Interviewers frame follow-ups and feedback around this listing. Pick "None" above to go back to generated scenarios.</p>`; }
  const btn = `<div class="row" style="margin-top:8px"><button class="gc-btn btn" data-act="scen-new" ${scenBusy || !SAMPLE ? "disabled" : ""}>${SCEN ? "New scenario" : "Make up a job listing"}</button>
    <span class="note">${scenBusy ? `${esc(AIC())} is writing a listing...` : SAMPLE ? "" : `Needs ${esc(AI())}.`}</span></div>`;
  if (!SCEN) return `<p class="muted">No listing yet.</p>` + btn;
  return `<details class="jobwrap"><summary><b>${esc(SCEN.title)}</b> at ${esc(SCEN.company)} <span class="muted">&middot; ${esc(SCEN.industry)}</span></summary>${scenHTML(SCEN)}</details>` + btn;
}
async function newScenario() {
  if (scenBusy || !SAMPLE) return;
  scenBusy = true; const b = $("#scenbox"); if (b) b.innerHTML = scenBox();
  try { SCEN = await genScenario(); Store.save("scenario", SCEN); banner(""); }
  catch (e) { banner(errCopy(e)); }
  scenBusy = false; const b2 = $("#scenbox"); if (b2) { b2.innerHTML = scenBox(); const d = b2.querySelector("details"); if (d) d.open = true; }
}

/* ---------- resume ---------- */
function viewResume() {
  return `<section class="gc-card card"><h2>About you <small>used in greetings and when making up job listings</small></h2>
    <div class="field"><label for="k-name">Your name<small>Interviewers greet you by it. Leave blank to skip.</small></label>
      <input id="k-name" class="gc-input" type="text" data-k="name" value="${esc(S.name || "")}" autocomplete="given-name"></div>
    <div class="field"><label for="k-prefs">Job preferences<small>Location, pay floor, remote or on-site. Made-up listings will meet these.</small></label>
      <input id="k-prefs" class="gc-input" type="text" data-k="prefs" value="${esc(S.prefs || "")}" placeholder="e.g. Remote or Denver area, at or above $120K"></div></section>
  <section class="gc-card card"><h2>Resume <small>reference during interviews, and ${esc(AI())}'s source of facts about you</small></h2>
    <textarea id="resume-ta" class="gc-input resume" spellcheck="true" aria-label="Resume text" placeholder="Paste your resume here as plain text.">${esc(RESUME)}</textarea>
    <div class="row" style="margin-top:10px"><button class="gc-btn gc-btn--primary btn pri" data-act="resume-save">Save</button><span class="note" id="resume-note">${RESUME.trim() ? "" : `Without a resume, ${esc(AI())} knows nothing specific about you, so feedback stays generic.`}</span></div></section>`;
}
async function saveResume() {
  const ta = $("#resume-ta"); if (!ta) return;
  RESUME = ta.value; await Store.save("resume", {text: RESUME, ts: Date.now()});
  const n = $("#resume-note"); if (n) n.textContent = Store.ok ? "Saved." : "Saved in this browser only.";
}

function weakSections() {
  const m = secStats(HIST);
  return Object.entries(m).filter(([k]) => SECTIONS.some(s => s.id === k)).map(([k, v]) => [k, avg(v)]).sort((a, b) => a[1] - b[1]).slice(0, 2).map(x => x[0]);
}
function secStats(sessions) {
  const m = {};
  sessions.forEach(se => (se.groups || []).forEach(g => { if (g.fb) (m[g.s] = m[g.s] || []).push(g.fb.score); }));
  return m;
}

/* ---------- pool ---------- */
function viewPool() {
  return `<section class="gc-card card"><h2>Question pool <small>${allQ().length} questions, ${POOL.excluded.length} turned off</small></h2>
    <div class="row"><input id="pq" class="gc-input search" type="search" placeholder="Search questions" aria-label="Search questions"></div></section>
    <section class="gc-card card"><h2>Add your own</h2><div class="addbox">
      <select class="gc-input" id="add-s" aria-label="Section">${SECTIONS.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select>
      <textarea class="gc-input" id="add-q" rows="2" placeholder="Question text" aria-label="Question text"></textarea>
      <textarea class="gc-input" id="add-k" rows="2" placeholder="What a strong answer covers (optional, used for feedback)" aria-label="Key points"></textarea>
      <div><button class="gc-btn btn" data-act="add-custom">Add question</button></div></div></section>
    <div id="plist">${poolList("")}</div>`;
}
function poolList(term) {
  const t = term.trim().toLowerCase();
  return SECTIONS.map(s => {
    const qs = allQ().filter(q => q.s === s.id && (!t || (q.q + " " + q.k).toLowerCase().includes(t)));
    if (!qs.length && t) return "";
    return `<section class="gc-card card"><h2>${esc(s.name)} <small>${qs.length} shown</small></h2>
      ${qs.map(q => `<div class="prow"><input type="checkbox" data-act="pool-inc" data-id="${esc(q.id)}" aria-label="Include in interviews" ${POOL.excluded.includes(q.id) ? "" : "checked"}>
        <button class="star ${POOL.starred.includes(q.id) ? "on" : ""}" data-act="pool-star" data-id="${esc(q.id)}" aria-label="Star question">&#9733;</button>
        <div><div>${esc(q.q)} ${pips(q.d)} ${q.custom ? '<span class="tag">custom</span>' : ""}</div>
          <details><summary class="muted" style="font-size:13px;cursor:pointer">What a strong answer covers</summary><div class="k">${esc(q.k || "No notes yet.")}</div></details></div>
        ${q.custom ? `<button class="gc-btn gc-btn--ghost btn danger" data-act="pool-del" data-id="${esc(q.id)}">Remove</button>` : "<span></span>"}</div>`).join("")}
      <div class="row" style="margin-top:8px"><button class="gc-btn btn" data-act="gen-more" data-id="${s.id}">Ask ${esc(AI())} for 5 more</button><span class="note" id="gen-${s.id}"></span></div></section>`;
  }).join("");
}

/* ---------- history ---------- */
function sessAvg(se) { const a = (se.groups || []).filter(g => g.fb).map(g => g.fb.score); return a.length ? avg(a) : null; }
function trendSVG() {
  const pts = HIST.slice().reverse().map(se => ({v: sessAvg(se), ts: se.ts})).filter(p => p.v !== null);
  if (pts.length < 2) return "";
  const W = 600, H = 150, L = 26, R = 10, T = 10, B = 22;
  const x = i => L + (W - L - R) * (i / (pts.length - 1));
  const y = v => T + (H - T - B) * (1 - (v - 1) / 4);
  const d = pts.map((p, i) => (i ? "L" : "M") + x(i).toFixed(1) + " " + y(p.v).toFixed(1)).join(" ");
  const grid = [1, 2, 3, 4, 5].map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" stroke="var(--bezel)" stroke-width="1"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`).join("");
  const dots = pts.map((p, i) => `<circle cx="${x(i)}" cy="${y(p.v)}" r="${i === pts.length - 1 ? 5 : 3}" fill="var(--accent)"/>`).join("");
  const dl = ts => new Date(ts).toLocaleDateString(undefined, {month: "short", day: "numeric"});
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Average score per session over time">${grid}
    <path d="${d}" fill="none" stroke="var(--accent)" stroke-width="2"/>${dots}
    <text x="${L}" y="${H - 6}">${dl(pts[0].ts)}</text><text x="${W - R}" y="${H - 6}" text-anchor="end">${dl(pts[pts.length - 1].ts)}</text></svg>`;
}
/* Backup card: export, import (with a preview first) and delete all history. Logic in backup.js, wiring in main.js. */
let BK_PENDING = null;   // a checked backup file waiting for the visitor to confirm the import
const BK_LABEL = {interviews: "Interviews", settings: "Settings", pool: "Question pool", resume: "Resume", job: "Job"};
function backupCard() {
  const day = ts => new Date(ts).toLocaleDateString(undefined, {dateStyle: "medium"});
  const tabOnly = CLOUD() && !Local.remember();
  if (BK_PENDING) {
    const f = BK_PENDING, parts = BACKUP_PARTS.filter(p => f.parts[p] !== undefined);
    const iv = Array.isArray(f.parts.interviews) ? f.parts.interviews.filter(x => x && typeof x.ts === "number") : [];
    let lo = Infinity, hi = -Infinity; for (const x of iv) { if (x.ts < lo) lo = x.ts; if (x.ts > hi) hi = x.ts; }   // a loop, not a spread: a huge file would overflow the stack
    const range = iv.length ? ` (${day(lo)} to ${day(hi)})` : "";
    const when = Date.parse(f.exported);
    return `<section class="gc-card card"><h2>Import backup <small>${isNaN(when) ? "" : "exported " + esc(new Date(when).toLocaleString(undefined, {dateStyle: "medium", timeStyle: "short"}))}${f.build === "self" ? " from a self-hosted copy" : ""}</small></h2>
      ${parts.length ? parts.map(p => `<div class="field"><label for="bk-in-${p}">${BK_LABEL[p]}<small>${p === "interviews" ? `${iv.length} in the file${range}. Added to yours; nothing is deleted.` : "Replaces what you have now."}</small></label><input id="bk-in-${p}" type="checkbox" data-bkin="${p}" checked></div>`).join("")
        : '<p class="muted">This file has nothing this version can import.</p>'}
      <div class="row"><button class="gc-btn gc-btn--primary btn pri" data-act="bk-apply" ${parts.length ? "" : "disabled"}>Import</button><button class="gc-btn btn" data-act="bk-cancel">Cancel</button></div>${tabOnly ? `<p class="note">Remember on this device is off, so anything you import lasts only until you close this tab.</p>` : ""}</section>`;
  }
  return `<section class="gc-card card"><h2>Backup</h2>
    ${BACKUP_PARTS.map(p => `<div class="field"><label for="bk-out-${p}">${BK_LABEL[p]}</label><input id="bk-out-${p}" type="checkbox" data-bkout="${p}" checked></div>`).join("")}
    <div class="row"><button class="gc-btn btn" data-act="bk-export" id="bk-export">Export</button><button class="gc-btn btn" data-act="bk-import">Import</button>${HIST.length ? '<button class="gc-btn gc-btn--ghost btn danger" data-act="bk-delall">Delete all history</button>' : ""}
      <input type="file" id="bk-file" accept="application/json,.json" hidden></div>
    <p class="note">The file is plain text and includes your resume and answers. Keep it somewhere private. AI and speech keys are never included.${tabOnly ? " Remember on this device is off, so anything you import lasts only until you close this tab." : ""}</p></section>`;
}
function viewHist() {
  if (!HIST.length) return `<section class="gc-card card"><h2>History</h2><div class="empty">No sessions yet. Finish an interview and its review is saved here, so you can track your scores by section.</div></section>${backupCard()}`;
  const m = secStats(HIST);
  const rows = Object.entries(m).map(([k, v]) => [k, avg(v), v.length]).sort((a, b) => a[1] - b[1]);
  return `<section class="gc-card card"><h2>Progress <small>${HIST.length} sessions saved</small></h2>${trendSVG() || '<p class="muted">Complete two reviewed sessions to see a trend.</p>'}</section>
    <section class="gc-card card"><h2>Scores by section <small>all sessions, lowest first</small></h2>
      ${rows.length ? rows.map(([k, a, n]) => `<div class="secrow"><span>${esc(secName(k))}</span>${leds(Math.round(a))}<span class="mono">${a.toFixed(1)}</span></div>`).join("") : '<p class="muted">Scores appear once feedback has been generated.</p>'}</section>
    <section class="gc-card card"><h2>Sessions</h2>${HIST.map(se => {
      const a = sessAvg(se), ans = (se.groups || []).filter(g => !g.skipped).length;
      return `<div class="hrow"><div><b>${new Date(se.ts).toLocaleString(undefined, {dateStyle: "medium", timeStyle: "short"})}</b>
        <div class="muted" style="font-size:13.5px">${esc(se.personaName || "")}${sessJob(se) ? " &middot; " + esc(sessJob(se)) : ""} &middot; ${ans} answered of ${(se.groups || []).length} &middot; ${fmt(se.secs || 0)} ${a !== null ? "&middot; avg " + a.toFixed(1) + " of 5" : "&middot; no feedback yet"}</div></div>
        <div class="row"><button class="gc-btn btn" data-act="hist-open" data-id="${se.id}">Open review</button><button class="gc-btn gc-btn--ghost btn danger" data-act="hist-del" data-id="${se.id}">Delete</button></div></div>`;
    }).join("")}</section>${backupCard()}`;
}
