/* ---------- interview run ---------- */
const persona = () => PERSONAS.find(p => p.id === (run ? run.pid : S.persona)) || PERSONAS[1] || PERSONAS[0];
// What the interview is for, in prompts. The Docker build is about network engineering; the cloud build is about the visitor's job.
const roleOf = sc => CLOUD() && sc && sc.title ? "the " + sc.title + " role" : "a network engineering role";
const errCopy = e => {
  const c = e && e.code;
  return c === "rate_limited" ? `${AIC()} is rate limited right now. Wait a minute, then retry.`
    : c === "bad_key" ? "Your AI key was rejected. Check it on the Your job tab and enter it again."
    : c === "cors_blocked" ? "Your Anthropic organization does not allow calls from a browser (zero-retention and customer-key organizations block them). Use a key from another organization, or OpenRouter."
    : c === "signed_out" ? "You're signed out of GadgetCraft. Sign in again on the Your job tab."
    : c === "provider_off" ? "GadgetCraft credits aren't available right now. Use your own AI key on the Your job tab."
    : c === "needs_plan" ? "GadgetCraft credits need a plan. Upgrade at gadgetcraft.cloud/account, or use your own AI key."
    : c === "no_credits" && e.account ? "This month's GadgetCraft credits are used up. Upgrade at gadgetcraft.cloud/account, or use your own AI key until they reset."
    : c === "no_credits" ? "Your AI account is out of credit or hit its spend limit. Add credit with your provider, then retry."
    : c === "no_key" ? "Add your AI key on the Your job tab first."
    : c === "sampling_disabled" ? "The server's AI provider is not set up or rejected the key. Check the LLM_ settings."
    : c === "invalid_json" ? `${AIC()}'s reply could not be read. Retry.`
    : c === "truncated" ? `${AIC()}'s reply hit its length limit and was cut off. Retry` + (e.account ? "." : CLOUD() ? "; if it keeps happening, choose a different model on the Your job tab." : ", or raise LLM_MAX_TOKENS on the server.")
    : `Couldn't reach ${AI()}. Retry in a moment.`;
};

function startRun() {
  const queue = buildQueue();
  if (!queue.length) return;
  TTS.cancel(); MIC.stop();
  run = {id: "s_" + Date.now().toString(36), ts: Date.now(), pid: S.persona, queue, qi: -1, groups: [], gi: -1,
    qsecs: 0, tsecs: 0, clock: false, clockStarted: false, paused: false, busy: false, ending: false, last: Date.now(), first: true, ctlOpen: false, thinking: false,
    scen: activeJob() ? jobScen(activeJob()) : S.useScenario && SCEN ? SCEN : null,
    job: activeJob() ? {id: activeJob().id, title: activeJob().title} : null, open: {}};
  nextMain();
}
function nextMain() {
  run.qi++;
  if (run.qi >= run.queue.length) return finishRun();
  const q = run.queue[run.qi];
  run.groups.push({qid: q.id, s: q.s, d: q.d, q: q.q, k: q.k || "", peeked: false, skipped: false, ex: [{q: q.q, a: "", secs: 0, fu: false}], fb: null});
  run.gi = run.groups.length - 1;
  showCurrent();
}
const curG = () => run.groups[run.gi];
const curE = () => { const g = curG(); return g.ex[g.ex.length - 1]; };

function showCurrent() {
  run.qsecs = 0; run.clock = false; run.clockStarted = false; run.busy = false; run.thinking = false; run.flagged = false; run.hold = false;
  view = "run"; render();
  const e = curE(), p = persona();
  let say = e.q;
  if (run.first) {
    let g = greetText(p);
    if (run.scen) { const i = g.indexOf(". ") + 1; g = g.slice(0, i) + ` This is for the ${run.scen.title} role${run.scen.job ? "" : " at " + run.scen.company}.` + g.slice(i); }
    say = g + " " + e.q; run.first = false;
  }
  else if (!e.fu) say = "Next question. " + e.q;
  TTS.speak(say, () => { if (!run || run.paused) return; startClock(); }, p);   // startClock() starts the mic
}
function startClock() {
  if (!run) return;
  run.clock = true; run.clockStarted = true; run.last = Date.now();
  if (S.autoListen && !run.paused && !MIC.on && $("#ans")) MIC.start();
}
function paintTimers() {
  if (!run) return;
  const tq = $("#tq"); if (!tq) return;
  tq.textContent = S.perQ > 0 ? fmt(S.perQ - run.qsecs) + " left" : fmt(run.qsecs);
  const pct = S.perQ > 0 ? Math.min(100, run.qsecs / S.perQ * 100) : 0;
  const b = $("#qbar"); b.firstElementChild.style.width = pct + "%";
  b.className = "bar" + (pct > 90 ? " bad" : pct > 75 ? " warn" : "");
  $("#ts").textContent = fmt(run.tsecs) + (S.total > 0 ? " / " + S.total + ":00" : "");
}
setInterval(() => {
  if (!run) return;
  const now = Date.now(), dt = (now - run.last) / 1000; run.last = now;
  if (run.paused || !run.clock || view !== "run") return;
  run.qsecs += dt; run.tsecs += dt; paintTimers();
  if (run.busy || run.hold) return;   // hold: a failed transcription is waiting for Retry or typing; only Submit moves on
  if (S.total > 0 && run.tsecs >= S.total * 60) { run.ending = true; submit(); return; }
  if (S.perQ > 0 && run.qsecs >= S.perQ && S.autoSubmit) submit();
}, 250);

function viewRun() {
  const g = curG(), e = curE(), p = persona(), fu = e.fu;
  return `<div class="runbar"><div class="who"><div id="avatar" class="avatar">${esc(p.first[0])}</div>
      <div><b>${esc(p.name)}</b><div class="muted" style="font-size:13px">${esc(p.role)}</div></div></div>
    <div class="row"><span class="clock" id="ts">0:00</span>
      <button class="gc-btn btn" data-act="pause">Pause</button><button class="gc-btn btn danger" data-act="end" id="endbtn">End session</button></div></div>
  <section class="gc-card card qcard"><div class="row"><span class="tag">${esc(secName(g.s))}</span>${pips(g.d)}
      <span class="muted mono" style="font-size:12.5px">${fu ? "follow-up" : "question " + (run.qi + 1) + " of " + run.queue.length}</span></div>
    <div class="qtext ${fu ? "fu" : ""}" id="qtext">${esc(e.q)}</div>
    <div class="row"><button class="gc-btn btn" data-act="replay">Replay</button><span class="clock" id="tq" style="margin-left:auto">0:00</span></div>
    <div class="bar" id="qbar"><i></i></div>
    <div id="peek"></div></section>
  <section class="gc-card card"><div class="mic"><button id="micbtn" class="micbtn" data-act="mic" aria-label="Toggle dictation" aria-pressed="false">
      <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7"/></svg></button>
      <div id="mictext" class="muted" style="flex:1;min-width:200px"></div>
      <button class="gc-btn btn" id="micretry" data-act="mic-retry" hidden>Retry transcription</button></div>
    <textarea class="gc-input" id="ans" placeholder="Your answer appears here as you speak. You can fix transcription errors before you submit." aria-label="Answer transcript"></textarea>
    <div class="row" style="margin-top:10px"><button class="gc-btn gc-btn--primary btn pri big" data-act="submit">Submit answer</button>
      <button class="gc-btn btn" data-act="skip">Skip</button>${fu ? "" : '<button class="gc-btn btn" data-act="peek">Peek at key points</button>'}</div>
    <div id="think" class="note" aria-live="polite"></div></section>
  ${run.scen ? `<details class="ctl gc-card card" data-keep="job" ${run.open.job ? "open" : ""}><summary>Job listing &middot; ${esc(run.scen.title)} at ${esc(run.scen.company)}</summary>${scenHTML(run.scen)}</details>` : ""}
  ${RESUME.trim() ? `<details class="ctl gc-card card" data-keep="resume" ${run.open.resume ? "open" : ""}><summary>Your resume</summary><pre class="resume">${esc(RESUME)}</pre></details>` : ""}
  <details class="ctl gc-card card" id="ctl" ${run.ctlOpen ? "open" : ""}><summary>Session controls</summary><div class="ctlhost"></div></details>
  <div class="overlay" id="pauseov" hidden><div><h2>Paused</h2><p class="muted">The timer is stopped.</p><button class="gc-btn gc-btn--primary btn pri big" data-act="resume">Resume</button></div></div>`;
}

async function submit() {
  if (!run || run.busy) return;
  run.busy = true; run.clock = false; TTS.cancel();
  const myRun = run, secs = Math.round(run.qsecs);
  const think = $("#think"); if (think && MIC.on && MIC.server) think.textContent = "Transcribing your answer...";
  await MIC.stop();
  if (run !== myRun) return;
  const g = curG(), e = curE();
  e.a = ($("#ans") ? $("#ans").value : "").trim(); e.secs = secs;
  // The recording didn't transcribe and nothing was typed: stay on this question rather than skip it.
  if (!e.a && MIC.keeps()) {
    run.busy = false; run.hold = true; if (run.clockStarted && !run.paused) run.clock = true;
    if (think) think.textContent = "";
    return;
  }
  if (!e.a) { if (g.ex.length === 1) g.skipped = true; return run.ending ? finishRun() : nextMain(); }
  if (run.ending) return finishRun();
  if (S.followups > 0 && g.ex.length - 1 < S.followups && SAMPLE) {
    run.thinking = true; const t = $("#think"); if (t) t.textContent = persona().first + " is thinking of a follow-up...";
    try {
      const r = await SAMPLE.json(followPrompt(g), {modelTier: "quick", cache: false});
      if (run !== myRun) return;
      const f = r && typeof r.followup === "string" ? r.followup.trim() : "";
      if (f) { g.ex.push({q: f, a: "", secs: 0, fu: true}); return showCurrent(); }
    } catch (err) { if (run !== myRun) return; banner(errCopy(err) + " Continuing without a follow-up."); }
  }
  nextMain();
}
function followPrompt(g) {
  const p = persona();
  const ex = g.ex.map(x => "Interviewer: " + x.q + "\nCandidate: " + (x.a || "(no answer)")).join("\n\n");
  const job = !run.scen ? "" : run.scen.job
    ? `\nThis interview is for a real opening the candidate is preparing for. Tie follow-ups to it where it fits, and when an answer falls short of a stated requirement, probe that gap directly:\n${scenText(run.scen)}\n`
    : `\nYou work at ${run.scen.company}, and this interview is for this opening (fictional, but treat it as real). Tie follow-ups to this environment where it fits:\n${scenText(run.scen)}\n`;
  return `You are ${p.name}, ${p.role}, in a live mock interview for ${roleOf(run.scen)}. Your style: ${p.style}.${job}
Candidate background (use it to make follow-ups specific, never to invent facts): ${candidate()}
Section: ${secName(g.s)}. What a strong answer to the original question covers (private, never reveal it): ${g.k}

Conversation so far:
${ex}

Decide whether one follow-up is worthwhile. A good follow-up probes a vague claim, asks for a number, command, trade-off or failure mode, or tests depth on something the candidate just said. Speak naturally in one or two sentences, 35 words at most, in your own voice. If the last answer was thorough and complete, or empty, return null.
Reply with only JSON: {"followup": "text"} or {"followup": null}`;
}
function skip() {
  if (!run || run.busy) return;
  run.busy = true; run.clock = false; MIC.cancel(); TTS.cancel();
  const g = curG(), e = curE(); e.secs = Math.round(run.qsecs);
  if (g.ex.length === 1) g.skipped = true;
  nextMain();
}
function pauseRun() {
  if (!run || run.paused) return;
  run.paused = true; TTS.cancel(); MIC.stop(); const o = $("#pauseov"); if (o) o.hidden = false;
}
function resumeRun() {
  if (!run || !run.paused) return;
  run.paused = false; run.last = Date.now(); const o = $("#pauseov"); if (o) o.hidden = true;
  if (run.clockStarted) { run.clock = true; if (S.autoListen) MIC.start(); }
  else TTS.speak(curE().q, () => { if (run && !run.paused) startClock(); });
}
function finishRun() {
  TTS.cancel(); MIC.cancel();
  const groups = run.groups.filter(g => g.ex.some(x => x.a) || g.skipped);
  const p = persona();
  const sess = {id: run.id, ts: run.ts, pid: p.id, personaName: p.name, role: p.role, secs: Math.round(run.tsecs),
    limits: {perQ: S.perQ, total: S.total}, groups, summary: null, scenario: run.scen || null, job: run.job};
  run = null; rv = sess; view = "review";
  if (!groups.length) { banner("No questions were answered, so there is nothing to review."); return go("setup"); }
  Store.save(sess.id, sess); HIST = [sess].concat(HIST.filter(h => h.id !== sess.id));
  render(); runFeedback(sess);
}

/* ---------- review ---------- */
let fbAbort = null, fbBusy = false;
function viewReview() {
  const se = rv, gs = se.groups;
  const scored = gs.filter(g => g.fb), a = avg(scored.map(g => g.fb.score));
  const m = secStats([se]);
  return `<div class="runbar"><div><h2 style="font-size:1.5rem">Review</h2><div class="muted" style="font-size:13.5px">${new Date(se.ts).toLocaleString(undefined, {dateStyle: "medium", timeStyle: "short"})} &middot; ${esc(se.personaName)}${sessJob(se) ? " &middot; " + esc(sessJob(se)) : ""}</div></div>
    <div class="row"><button class="gc-btn btn" data-act="nav" data-v="hist">History</button><button class="${se.groups.some(g => !g.fb && !g.skipped) ? "gc-btn btn" : "gc-btn gc-btn--primary btn pri"}" data-act="nav" data-v="setup">New interview</button></div></div>
  <section class="gc-card card"><div class="sumgrid">
      <div class="stat"><b>${scored.length ? a.toFixed(1) : "-"}</b><span>average score of 5</span></div>
      <div class="stat"><b>${gs.filter(g => !g.skipped).length}/${gs.length}</b><span>answered</span></div>
      <div class="stat"><b>${fmt(se.secs)}</b><span>total time</span></div></div>
    <div id="sumbox">${summaryHTML(se)}</div>
    ${Object.keys(m).length ? `<h3 style="font-size:1rem;margin:14px 0 4px">By section</h3>${Object.entries(m).map(([k, v]) => `<div class="secrow"><span>${esc(secName(k))}</span>${leds(Math.round(avg(v)))}<span class="mono">${avg(v).toFixed(1)}</span></div>`).join("")}` : ""}
    <div class="row" style="margin-top:12px" id="fbctl">${fbControls(se)}</div></section>
  ${se.scenario ? `<details class="ctl gc-card card"><summary>Job listing &middot; ${esc(se.scenario.title)} at ${esc(se.scenario.company)}</summary>${scenHTML(se.scenario)}</details>` : ""}
  ${gs.map((g, i) => reviewCard(g, i)).join("")}`;
}
function fbControls(se) {
  const missing = se.groups.some(g => !g.fb && !g.skipped);
  if (fbBusy) return `<button class="gc-btn btn" data-act="stop-fb">Stop</button><span class="note">${esc(AIC())} is reviewing your answers...</span>`;
  return missing ? `<button class="gc-btn gc-btn--primary btn pri" data-act="run-fb">Generate missing feedback</button>` : "";
}
function summaryHTML(se) {
  const s = se.summary; if (!s) return "";
  const li = a => (a || []).map(x => `<li>${esc(x)}</li>`).join("");
  return `<p class="verdict" style="font-weight:600;margin:0 0 6px">${esc(s.headline)}</p>
    <div class="two"><div class="fb"><h4>Keep doing</h4><ul>${li(s.strengths)}</ul></div><div class="fb"><h4>Work on next</h4><ul>${li(s.focus)}</ul></div></div>`;
}
function reviewCard(g, i) {
  return `<article class="gc-card card rv" id="rv-${i}"><header><span class="tag">${esc(secName(g.s))}</span>${pips(g.d)}${g.peeked ? '<span class="tag">peeked</span>' : ""}<h3>${esc(g.q)}</h3></header>
    ${g.ex.map((x, j) => `<div class="qa"><div class="l">${j ? "Follow-up" : "Interviewer"}</div><p>${esc(x.q)}</p>
      <div class="l">You${x.secs ? " &middot; " + fmt(x.secs) : ""}</div><p>${x.a ? esc(x.a) : '<span class="muted">No answer</span>'}</p></div>`).join("")}
    <div id="fb-${i}">${fbHTML(g, i)}</div>
    <details><summary class="muted" style="cursor:pointer;font-size:13.5px">What a strong answer covers</summary><p class="note">${esc(g.k || "No notes for this question.")}</p></details></article>`;
}
function fbHTML(g, i) {
  if (g.skipped) return '<div class="fb muted">Skipped. No feedback.</div>';
  if (g.fbErr) return `<div class="fb">${esc(g.fbErr)} <button class="gc-btn btn" data-act="retry-fb" data-i="${i}">Retry</button></div>`;
  if (g.fbWait) return '<div class="fb muted">Reviewing this answer...</div>';
  const f = g.fb; if (!f) return '<div class="fb muted">Feedback not generated yet.</div>';
  const li = a => (a || []).map(x => `<li>${esc(x)}</li>`).join("");
  return `<div class="fb"><div class="row">${leds(f.score)}<span class="verdict">${esc(f.verdict)}</span></div>
    <div class="two"><div><h4>Strengths</h4><ul>${li(f.strengths) || "<li class='muted'>None noted</li>"}</ul></div><div><h4>Gaps</h4><ul>${li(f.gaps) || "<li class='muted'>None noted</li>"}</ul></div></div>
    ${f.better ? `<div class="better"><h4>Tighter version</h4><p style="margin:2px 0">${esc(f.better)}</p></div>` : ""}
    <div class="row" style="margin-top:8px"><button class="gc-btn btn" data-act="retry-fb" data-i="${i}">Re-run feedback</button></div></div>`;
}
function paintCard(i) { const el = $("#fb-" + i); if (el && rv) el.innerHTML = fbHTML(rv.groups[i], i); }

function fbJob(sc) {
  if (!sc) return "";
  if (!sc.job) return `\nThe interview is for this opening (fictional, treat it as real). Judge fit for this role too: where an answer could connect to the listing's environment, stack or current project, say so in the gaps and use it in the model answer.\n${scenText(sc)}`;
  return `\nThe interview is for this real opening, which the candidate is preparing for:\n${scenText(sc)}
Compare the answer with the listing's requirements and nice-to-haves that the question touches. In the gaps, name each relevant required item that the answer leaves unsupported or that the candidate background above does not show, plainly and without softening. Credit only experience stated in the answer or in that background; never assume the candidate has a listed skill. Where it fits, use the listing in the model answer.`;
}
function fbPrompt(se, g) {
  const ex = g.ex.map(x => "Interviewer: " + x.q + "\nCandidate" + (x.secs ? " (" + x.secs + "s)" : "") + ": " + (x.a || "(no answer)")).join("\n\n");
  return `You are ${se.personaName}, ${se.role}. The mock interview is paused and you are coaching the candidate with quick, direct feedback.
Candidate: ${candidate()}${fbJob(se.scenario)}
The answers are speech-to-text transcripts. Ignore filler words, grammar and transcription errors (for example "I BGP" for iBGP); judge content, structure, specificity, technical correctness and answer length. For behavioral questions judge STAR structure and whether the result has numbers.
Section: ${secName(g.s)}. Difficulty: ${["", "easy", "medium", "hard"][g.d]}.${g.peeked ? " The candidate peeked at the key points before answering." : ""}${se.limits && se.limits.perQ ? " Time limit per answer: " + se.limits.perQ + "s." : ""}
What a strong answer covers: ${g.k}

${ex}

Reply with only JSON:
{"score": integer 1-5 (1 = off-base or no real answer, 3 = acceptable but vague, 5 = interview-ready),
 "verdict": "one sentence, 22 words at most",
 "strengths": ["up to 2 short items"],
 "gaps": ["up to 3 short items; correct any technical errors plainly"],
 "better": "a tighter 2-4 sentence model answer in first person. Use the candidate's real background only where it is stated above and do not invent experience."}`;
}
async function fbOne(se, i) {
  const g = se.groups[i]; g.fbWait = true; g.fbErr = null; paintCard(i);
  try {
    const r = await SAMPLE.json(fbPrompt(se, g), {signal: fbAbort ? fbAbort.signal : undefined, cache: false});
    const num = Math.round(Number(r && r.score)) || 1;
    const arr = (a, n) => Array.isArray(a) ? a.map(String).slice(0, n) : [];
    g.fb = {score: Math.min(5, Math.max(1, num)), verdict: String(r.verdict || ""), strengths: arr(r.strengths, 2), gaps: arr(r.gaps, 3), better: String(r.better || "")};
  } catch (e) { g.fbErr = e && e.code === "cancelled" ? "Stopped." : errCopy(e); g.fb = null; if (e && e.code === "cancelled") throw e; }
  finally { g.fbWait = false; paintCard(i); }
}
async function runFeedback(se) {
  if (!SAMPLE) { banner(`${AIC()} isn't reachable, so feedback can't be generated.`); return; }
  if (fbBusy) return;
  fbBusy = true; fbAbort = new AbortController(); const ctl = $("#fbctl"); if (ctl) ctl.innerHTML = fbControls(se);
  try {
    for (let i = 0; i < se.groups.length; i++) {
      const g = se.groups[i]; if (g.fb || g.skipped) continue;
      await fbOne(se, i);
      if (g.fbErr) break;
      Store.save(se.id, cleanSess(se));
    }
    if (!se.summary && se.groups.some(g => g.fb)) await makeSummary(se);
  } catch (e) {}
  fbBusy = false; fbAbort = null;
  Store.save(se.id, cleanSess(se));
  if (view === "review" && rv === se) { const ctl2 = $("#fbctl"); if (ctl2) ctl2.innerHTML = fbControls(se); const hb = $("#sumbox"); if (hb) hb.innerHTML = summaryHTML(se); refreshReviewTop(se); }
}
function refreshReviewTop(se) { if (view === "review" && rv === se && !fbBusy) { const y = window.scrollY; render(); window.scrollTo(0, y); } }
function cleanSess(se) { return {...se, groups: se.groups.map(g => { const c = {...g}; delete c.fbWait; delete c.fbErr; return c; })}; }
async function makeSummary(se) {
  const real = se.scenario && se.scenario.job;
  const lines = se.groups.filter(g => g.fb).map(g => `- [${secName(g.s)}] "${g.q}" score ${g.fb.score}: ${g.fb.verdict}${real && (g.fb.gaps || []).length ? " Gaps: " + g.fb.gaps.join("; ") : ""}`).join("\n");
  try {
    const r = await SAMPLE.json(`You are ${se.personaName} summarizing a mock ${CLOUD() ? "" : "network engineering "}interview for the candidate${se.scenario ? ", for the " + se.scenario.title + " role at " + se.scenario.company + (se.scenario.industry ? " (" + se.scenario.industry + ")" : "") : ""}. Per-question results:\n${lines}\n\nReply with only JSON: {"headline":"one or two sentence overall read, direct and specific","strengths":["up to 3 short items"],"focus":["up to 3 short, concrete things to practice next, naming sections or topics${se.scenario && se.scenario.job ? ", and the listing requirements the answers left least supported" : ""}"]}`,
      {modelTier: "quick", cache: false, signal: fbAbort ? fbAbort.signal : undefined});
    const arr = (a, n) => Array.isArray(a) ? a.map(String).slice(0, n) : [];
    se.summary = {headline: String(r.headline || ""), strengths: arr(r.strengths, 3), focus: arr(r.focus, 3)};
  } catch (e) {}
}

/* ---------- AI-generated extra questions ---------- */
async function genMore(sid) {
  const note = $("#gen-" + sid); if (!SAMPLE) { if (note) note.textContent = `${AIC()} isn't reachable.`; return; }
  if (note) note.textContent = `Asking ${AI()}...`;
  const have = allQ().filter(q => q.s === sid).map(q => q.q).join("\n");
  try {
    const r = await SAMPLE.json(`Write 5 new mock interview questions for the section "${secName(sid)}" (${SECTIONS.find(s => s.id === sid).desc}) for this candidate: ${candidate()}\nExisting questions, do not repeat or paraphrase them:\n${have}\n\nReply with only a JSON array of objects: {"q":"question text","d":1-3 difficulty,"k":"one or two sentences on what a strong answer covers"}`, {cache: false});
    const items = (Array.isArray(r) ? r : []).filter(x => x && x.q).slice(0, 5);
    items.forEach(x => POOL.custom.push({id: "c_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), s: sid, d: Math.min(3, Math.max(1, +x.d || 2)), q: String(x.q), k: String(x.k || ""), custom: true}));
    await savePool(); if (view === "pool") { $("#plist").innerHTML = poolList($("#pq") ? $("#pq").value : ""); }
    const n2 = $("#gen-" + sid); if (n2) n2.textContent = "Added " + items.length + ".";
  } catch (e) { if (note) note.textContent = errCopy(e); }
}
