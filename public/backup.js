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
    } else parts[p] = state[p];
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

function planImport(current, file, chosen, build) {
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
        if (!isObj(se) || typeof se.id !== "string" || !BACKUP_ID.test(se.id) || typeof se.ts !== "number" || !Number.isFinite(se.ts)) { summary.skippedBad++; continue; }
        const old = have.get(se.id);
        if (!old) { saves.push([se.id, se]); have.set(se.id, se); summary.added++; }
        else if (feedbackScore(se) > feedbackScore(old)) { saves.push([se.id, se]); have.set(se.id, se); summary.replacedCopies++; }
        else summary.kept++;
      }
    }
  }
  for (const p of ["settings", "pool"]) {
    if (!want(p)) continue;
    if (isObj(parts[p])) { saves.push([p, parts[p]]); summary.replaced.push(p); } else summary.skipped.push(p);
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
        if (allowed.includes(k) && isObj(v)) { saves.push([k, v]); any = true; } else summary.skipped.push("job." + k);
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
