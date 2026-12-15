/* ---------- events ---------- */
function armConfirm(btn, label, fn) {
  if (btn.dataset.armed) { clearTimeout(btn._confirmTimer); delete btn.dataset.armed; return fn(); }
  const old = btn.textContent; btn.dataset.armed = "1"; btn.textContent = label;
  btn._confirmTimer = setTimeout(() => { delete btn.dataset.armed; btn.textContent = old; }, 3500);
}
/* ---------- backup file (History tab): pure logic in backup.js ---------- */
function collectBackupState() {
  const job = {};
  if (SCEN) job.scenario = SCEN;
  if (CLOUD()) { if (INTAKE) job.intake = INTAKE; if (JOBS[0] && JOBS[0].id) job.pack = JOBS[0]; }
  else if (INSPO.length) job.inspiration = {jobs: INSPO};
  const settings = Object.fromEntries(Object.entries(S).filter(([k]) => k in DEFAULTS || k === "bank"));   // known settings only, so a stray key field never leaves
  return {interviews: HIST, settings, pool: POOL, resume: {text: RESUME}, job};
}
const bkBuild = () => CLOUD() ? "cloud" : "self";
const bkTicked = attr => [...document.querySelectorAll(`[data-${attr}]`)].filter(x => x.checked).map(x => x.dataset[attr]);
function bkExport() {
  const parts = bkTicked("bkout"); if (!parts.length) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(buildBackup(collectBackupState(), parts, bkBuild()), null, 1)], {type: "application/json"}));
  const a = document.createElement("a"); a.href = url; a.download = backupFileName(); document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function bkRead(file) {
  if (!file) return;
  if (file.size > BACKUP_MAX) return banner("This file is too big (over 5 MB).");
  let text; try { text = await file.text(); } catch (e) { return banner("This browser could not read that file."); }
  const r = checkBackup(text); if (!r.ok) return banner(r.error);
  BK_PENDING = r.file; banner(""); render();
}
async function bkApply(btn) {
  const f = BK_PENDING; if (!f) return;
  btn.disabled = true;
  const {saves, summary} = planImport(HIST, f, bkTicked("bkin"), bkBuild(), {defaults: DEFAULTS, checkPack: v => PackCheck.checkJob(v, builtinIds())});
  let failed = 0; for (const [id, obj] of saves) if (await Store.save(id, obj) === false) failed++;
  BK_PENDING = null;
  await Store.loadAll(); applyJob(); render();   // applyJob as at boot, so an imported pack or job takes effect now
  const note = failed ? ` But ${failed} of ${saves.length} items could not be saved` + (CLOUD() ? ": this browser's storage may be full." : " to the server; a copy was kept in this browser.") : "";
  banner(importSummaryText(summary) + note + (CLOUD() && !Local.remember() ? " Remember on this device is off, so it lasts only until you close this tab." : ""));
}
async function endRun() {
  if (!run) return;
  const myRun = run, secs = Math.round(run.qsecs);
  run.busy = true; run.clock = false; TTS.cancel();
  await MIC.stop();
  if (run !== myRun) return;
  const e = curE(), ta = $("#ans"); if (ta && ta.value.trim()) { e.a = ta.value.trim(); e.secs = secs; }
  finishRun();
}
document.addEventListener("click", ev => {
  const el = ev.target.closest("[data-act]"); if (!el) return;
  const a = el.dataset.act, id = el.dataset.id;
  switch (a) {
    case "nav": if (view === "review" && fbBusy && fbAbort) fbAbort.abort(); go(el.dataset.v); break;
    case "persona": S.persona = id; saveSettingsSoon(); render(); break;
    case "hear": { const p = PERSONAS.find(x => x.id === S.persona); TTS.speak(greetText(p), null, p); break; }
    case "sec": S.sections = S.sections.includes(id) ? S.sections.filter(x => x !== id) : S.sections.concat(id); saveSettingsSoon(); render(); break;
    case "secs-all": S.sections = SECTIONS.map(s => s.id); saveSettingsSoon(); render(); break;
    case "secs-none": S.sections = []; saveSettingsSoon(); render(); break;
    case "secs-weak": S.sections = weakSections(); saveSettingsSoon(); render(); break;
    case "order": S.order = el.dataset.v; saveSettingsSoon(); render(); break;
    case "start": Store.save("settings", S); banner(""); startRun(); break;
    case "pause": pauseRun(); break;
    case "resume": resumeRun(); break;
    case "replay": TTS.speak(curE().q, () => { if (run && !run.paused && !run.clockStarted) startClock(); }); break;
    case "peek": { const g = curG(); g.peeked = true; $("#peek").innerHTML = `<div class="peek"><b>A strong answer covers:</b> ${esc(g.k || "No notes for this question.")}</div>`; break; }
    case "mic": if (MIC.on) MIC.stop(); else { if (MIC.state === "blocked" || MIC.state === "network" || MIC.state === "insecure") MIC.state = "idle"; MIC.start(); } break;
    case "submit": submit(); break;
    case "mic-retry": MIC.retry(); break;
    case "skip": skip(); break;
    case "end": armConfirm(el, "Click again to end", endRun); break;
    case "pool-inc": POOL.excluded = el.checked ? POOL.excluded.filter(x => x !== id) : POOL.excluded.concat(id); savePool(); break;
    case "pool-star": POOL.starred = POOL.starred.includes(id) ? POOL.starred.filter(x => x !== id) : POOL.starred.concat(id); el.classList.toggle("on"); savePool(); break;
    case "pool-del": armConfirm(el, "Click again to remove", () => { POOL.custom = POOL.custom.filter(q => q.id !== id); savePool(); $("#plist").innerHTML = poolList($("#pq").value); }); break;
    case "add-custom": {
      const q = $("#add-q").value.trim(); if (!q) { $("#add-q").focus(); break; }
      POOL.custom.push({id: "c_" + Date.now().toString(36), s: $("#add-s").value, d: 2, q, k: $("#add-k").value.trim(), custom: true});
      savePool(); $("#add-q").value = ""; $("#add-k").value = ""; $("#plist").innerHTML = poolList($("#pq").value); break;
    }
    case "gen-more": genMore(id); break;
    case "scen-new": newScenario(); break;
    case "screen-preset": screenPreset(); break;
    case "resume-save": saveResume(); break;
    case "hist-open": rv = HIST.find(h => h.id === id); if (rv) { view = "review"; render(); } break;
    case "hist-del": armConfirm(el, typeof syncConfirm === "function" ? syncConfirm("Click again to delete", "Click again to delete from every device synced to your account") : "Click again to delete", async () => { await Store.del(id); HIST = HIST.filter(h => h.id !== id); render(); }); break;
    case "bk-export": bkExport(); break;
    case "bk-import": { const fi = $("#bk-file"); if (fi) { fi.value = ""; fi.click(); } break; }
    case "bk-apply": bkApply(el); break;
    case "bk-cancel": BK_PENDING = null; render(); break;
    case "bk-delall": armConfirm(el, typeof syncConfirm === "function" ? syncConfirm("Click again to delete all interviews", "Click again to delete all interviews from every device synced to your account") : "Click again to delete all interviews", async () => { for (const se of HIST) await Store.del(se.id); HIST = []; render(); }); break;
    case "run-fb": runFeedback(rv); break;
    case "stop-fb": if (fbAbort) fbAbort.abort(); break;
    case "retry-fb": { const i = +el.dataset.i; if (!SAMPLE) break; rv.groups[i].fb = null; fbAbort = new AbortController(); fbBusy = true; $("#fbctl").innerHTML = fbControls(rv);
      fbOne(rv, i).then(() => makeSummaryAfter(rv)).catch(() => {}).finally(() => { fbBusy = false; fbAbort = null; Store.save(rv.id, cleanSess(rv)); refreshReviewTop(rv); }); break; }
  }
});
async function makeSummaryAfter(se) { se.summary = null; await makeSummary(se); }
document.addEventListener("input", ev => {
  const t = ev.target;
  if (t.dataset && t.dataset.k) applySetting(t);
  else if (t.id === "pq") $("#plist").innerHTML = poolList(t.value);
  else if (t.id === "ans" && MIC.on) { MIC.base = t.value; MIC.fin = ""; }
});
document.addEventListener("change", ev => { const t = ev.target; if (t.dataset && t.dataset.k) applySetting(t);
  if (t.id === "bk-file") bkRead(t.files && t.files[0]);
  if (t.dataset && t.dataset.bkout !== undefined) { const b = $("#bk-export"); if (b) b.disabled = !bkTicked("bkout").length; } });
document.addEventListener("keydown", ev => {
  if (ev.key === "Enter" && (ev.ctrlKey || ev.metaKey) && ev.target.id === "ans") { ev.preventDefault(); submit(); }
});
document.addEventListener("toggle", ev => {
  if (!run) return;
  if (ev.target.id === "ctl") run.ctlOpen = ev.target.open;
  else if (ev.target.dataset && ev.target.dataset.keep) run.open[ev.target.dataset.keep] = ev.target.open;
}, true);
window.addEventListener("beforeunload", () => { try { speechSynthesis.cancel(); } catch (e) {} });

/* ---------- boot ---------- */
(async function boot() {
  TTS.load();
  const jobs = fetch("/api/jobs").then(r => r.ok ? r.json() : {}).then(j => Array.isArray(j.jobs) ? j.jobs : []).catch(() => []);
  try { const r = await fetch("/api/config"); if (r.ok) CFG = {...CFG, ...(await r.json())}; } catch (e) {}
  if (CLOUD()) { await cloudBoot(); return; }
  render();
  if (CFG.ai || CFG.claude) SAMPLE = makeSample();
  JOBS = await jobs;
  await Store.loadAll();
  applyJob();   // before any render, so a saved pack persona or section exists
  if (view === "setup" && $("#scenbox")) $("#scenbox").innerHTML = scenBox();
  if (!SAMPLE) banner("No AI provider is configured on the server, so follow-ups and feedback are off. See LLM_PROVIDER in the README.");
  renderControls();
  if (view === "setup" || view === "hist" || view === "pool") render();
})();
