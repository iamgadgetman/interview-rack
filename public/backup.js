/* ---------- backup file: export everything you set up (never keys), check a file, plan an import ----------
   Pure functions, no DOM and no app globals; the History tab's Backup card (ui.js, main.js) calls them. */
const BACKUP_MAX = 5 * 1024 * 1024;
const BACKUP_PARTS = ["interviews", "settings", "pool", "resume", "job"];
const BACKUP_JOB_KEYS = {cloud: ["scenario", "intake", "pack"], self: ["scenario", "inspiration"]};
const BACKUP_ID = /^s_[A-Za-z0-9_-]{1,62}$/;   // the server's store id rule, with the session prefix
const BACKUP_NOT = "This isn't an Interview Rack backup file.";
const isObj = v => v !== null && typeof v === "object" && !Array.isArray(v);

// Feedback a saved interview carries: one per reviewed answer, plus one for the summary.
function feedbackScore(se) {
  return ((se && Array.isArray(se.groups)) ? se.groups.filter(g => g && g.fb).length : 0) + (se && se.summary ? 1 : 0);
}

function buildBackup(state, chosen, build, now = new Date()) {
  const parts = {};
  for (const p of BACKUP_PARTS) {
    if (!chosen.includes(p) || state[p] === undefined || state[p] === null) continue;
    if (p === "job") {
      const job = {};
      for (const k of ["scenario", "intake", "pack", "inspiration"]) if (isObj(state.job[k])) job[k] = state.job[k];
      if (Object.keys(job).length) parts.job = job;
    } else if (p === "resume") { if (isObj(state.resume) && typeof state.resume.text === "string" && state.resume.text.trim()) parts.resume = {text: state.resume.text}; }
    else parts[p] = state[p];
  }
  return {app: "interview-rack", version: 1, exported: now.toISOString(), build, parts};
}

function backupFileName(now = new Date()) {
  const z = n => String(n).padStart(2, "0");
  return `interview-rack-${now.getFullYear()}-${z(now.getMonth() + 1)}-${z(now.getDate())}.json`;
}

function checkBackup(text) {
  if (typeof text !== "string" || text.length > BACKUP_MAX) return {ok: false, error: "This file is too big (over 5 MB)."};
  let f;
  try { f = JSON.parse(text); } catch (e) { return {ok: false, error: BACKUP_NOT}; }
  if (!isObj(f) || f.app !== "interview-rack") return {ok: false, error: BACKUP_NOT};
  if (Number.isInteger(f.version) && f.version > 1) return {ok: false, error: "This file was made by a newer version of Interview Rack."};
  if (f.version !== 1 || !isObj(f.parts)) return {ok: false, error: BACKUP_NOT};
  return {ok: true, file: f};
}

/* ---------- normalizers: an imported part is rebuilt from fields of the right type, so a bad file can't break the app ---------- */
const isStr = v => typeof v === "string";
const strList = v => Array.isArray(v) && v.every(isStr);
const isNum = v => typeof v === "number" && Number.isFinite(v);
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const optStr = v => v === undefined || v === null || isStr(v);
const optStrList = v => v === undefined || v === null || strList(v);
const BK_QID = /^[A-Za-z0-9_-]{1,64}$/;
// A saved interview: everything the History and Review tabs read must have its expected type, or the interview is damaged.
function interviewOk(se) {
  if (!isObj(se) || !isStr(se.id) || !BACKUP_ID.test(se.id) || !isNum(se.ts) || !Array.isArray(se.groups)) return false;
  if (!optStr(se.personaName) || !optStr(se.pid) || !optStr(se.role) || !(se.secs === undefined || isNum(se.secs))) return false;
  if (!(se.job === undefined || se.job === null || isObj(se.job)) || !(se.scenario === undefined || se.scenario === null || isObj(se.scenario))) return false;
  if (!(se.summary === undefined || se.summary === null || (isObj(se.summary) && optStr(se.summary.headline) && optStrList(se.summary.strengths) && optStrList(se.summary.focus)))) return false;
  return se.groups.every(g => isObj(g) && optStr(g.q) && optStr(g.s) && optStr(g.k) && (g.d === undefined || intIn(g.d, 1, 3))
    && Array.isArray(g.ex) && g.ex.every(x => isObj(x) && optStr(x.q) && optStr(x.a) && (x.secs === undefined || isNum(x.secs)))
    && (g.fb === undefined || g.fb === null || (isObj(g.fb) && intIn(g.fb.score, 1, 5) && optStr(g.fb.verdict) && optStr(g.fb.better) && optStrList(g.fb.strengths) && optStrList(g.fb.gaps))));
}
// Settings: only fields the app knows (DEFAULTS, plus the cloud build's "bank"), each with the default's type.
function normSettings(v, defaults, dropped) {
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    const d = k === "bank" ? false : defaults ? defaults[k] : x;
    const ok = defaults && !(k in defaults) && k !== "bank" ? false
      : Array.isArray(d) ? strList(x) : (d !== null && typeof d === typeof x && (typeof x !== "number" || isNum(x)) && typeof x !== "object");
    if (ok) out[k] = x; else dropped.push("settings." + k);
  }
  return out;
}
function normPool(v) {
  const ids = a => Array.isArray(a) ? a.filter(x => isStr(x) && BK_QID.test(x)) : [];
  const custom = Array.isArray(v.custom) ? v.custom.filter(c => isObj(c) && isStr(c.id) && BK_QID.test(c.id) && isStr(c.s) && isStr(c.q) && c.q.trim() && intIn(c.d, 1, 3) && optStr(c.k))
    .map(c => ({id: c.id, s: c.s, d: c.d, q: c.q, k: c.k || "", custom: true})) : [];
  return {excluded: ids(v.excluded), starred: ids(v.starred), custom};
}
// Flat text records (scenario, intake, inspiration entries): keep strings, finite numbers, booleans and lists of strings.
function normFlat(v, stringsOnly) {
  const out = {};
  for (const [k, x] of Object.entries(v)) if (isStr(x) || (!stringsOnly && (isNum(x) || typeof x === "boolean" || strList(x)))) out[k] = x;
  return out;
}
function normJobKey(k, v, opts) {
  if (!isObj(v)) return null;
  if (k === "pack") { if (!opts.checkPack) return null; try { return opts.checkPack(v); } catch (e) { return null; } }
  if (k === "intake") return normFlat(v, true);
  if (k === "scenario") { const o = normFlat(v); return isStr(o.company) && o.company.trim() ? o : null; }
  if (k === "inspiration") return Array.isArray(v.jobs) ? {jobs: v.jobs.filter(isObj).map(x => normFlat(x))} : null;
  return null;
}

function planImport(current, file, chosen, build, opts = {}) {
  const saves = [];
  const summary = {added: 0, kept: 0, replacedCopies: 0, skippedBad: 0, replaced: [], skipped: [], ignored: []};
  const parts = file.parts;
  for (const name of Object.keys(parts)) if (!BACKUP_PARTS.includes(name)) summary.ignored.push(name);
  const want = p => chosen.includes(p) && parts[p] !== undefined;

  if (want("interviews")) {
    if (!Array.isArray(parts.interviews)) summary.skipped.push("interviews");
    else {
      const have = new Map((current || []).map(se => [se.id, se]));
      for (const se of parts.interviews) {
        if (!interviewOk(se)) { summary.skippedBad++; continue; }
        const old = have.get(se.id);
        if (!old) { saves.push([se.id, se]); have.set(se.id, se); summary.added++; }
        else if (feedbackScore(se) > feedbackScore(old)) { saves.push([se.id, se]); have.set(se.id, se); summary.replacedCopies++; }
        else summary.kept++;
      }
    }
  }
  if (want("settings")) {
    if (isObj(parts.settings)) { saves.push(["settings", normSettings(parts.settings, opts.defaults, summary.ignored)]); summary.replaced.push("settings"); }
    else summary.skipped.push("settings");
  }
  if (want("pool")) {
    if (isObj(parts.pool)) { saves.push(["pool", normPool(parts.pool)]); summary.replaced.push("pool"); } else summary.skipped.push("pool");
  }
  if (want("resume")) {
    if (isObj(parts.resume) && typeof parts.resume.text === "string") { saves.push(["resume", {text: parts.resume.text}]); summary.replaced.push("resume"); }
    else summary.skipped.push("resume");
  }
  if (want("job")) {
    if (!isObj(parts.job)) summary.skipped.push("job");
    else {
      const allowed = BACKUP_JOB_KEYS[build] || BACKUP_JOB_KEYS.cloud;
      let any = false;
      for (const [k, v] of Object.entries(parts.job)) {
        const n = allowed.includes(k) ? normJobKey(k, v, opts) : null;
        if (n) { saves.push([k, n]); any = true; } else summary.skipped.push("job." + k);
      }
      if (any) summary.replaced.push("job");
    }
  }
  return {saves, summary};
}

const PART_LABEL = {interviews: "interviews", settings: "settings", pool: "question pool", resume: "resume", job: "job"};
function listText(a) { const w = a.map(x => PART_LABEL[x] || x); return w.length < 2 ? w.join("") : w.slice(0, -1).join(", ") + " and " + w[w.length - 1]; }
function importSummaryText(s) {
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const bits = [];
  if (s.added) bits.push("added " + n(s.added, "interview", "interviews"));
  if (s.kept) bits.push(`kept ${s.kept} you already had`);
  if (s.replacedCopies) bits.push(`updated ${n(s.replacedCopies, "interview", "interviews")} with more feedback`);
  if (s.replaced.length) bits.push("replaced " + listText(s.replaced));
  if (!bits.length) bits.push("nothing was imported");
  let t = bits.join(", ");
  t = t[0].toUpperCase() + t.slice(1) + ".";
  if (s.skippedBad) t += ` Skipped ${n(s.skippedBad, "damaged interview", "damaged interviews")}.`;
  if (s.skipped.length) t += ` Skipped ${s.skipped.join(", ")} (not usable here).`;
  if (s.ignored.length) t += ` Ignored unknown parts: ${s.ignored.join(", ")}.`;
  return t;
}
