// Backup file: build, check and plan an import (public/backup.js, pure functions).
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";

function load() {
  const ctx = { JSON, Object, Array, Number, String, Math, Date, console };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL("../public/backup.js", import.meta.url), "utf8") +
    "\n;globalThis.__t = {buildBackup, checkBackup, planImport, feedbackScore, backupFileName, importSummaryText, BACKUP_MAX, BACKUP_PARTS};", ctx);
  return ctx.__t;
}
const B = load();
// vm objects come from another realm; round-trip through JSON before deepStrictEqual.
const plain = v => JSON.parse(JSON.stringify(v));

const sess = (id, fbCount = 0, summary = null) => ({ id, ts: 1700000000000 + id.length, personaName: "Dana",
  groups: Array.from({ length: 3 }, (_, i) => ({ q: "q" + i, ex: [{ q: "q" + i, a: "a" }], fb: i < fbCount ? { score: 4 } : null })), summary });
const state = () => ({
  interviews: [sess("s_a", 1), sess("s_bb", 0)],
  settings: { name: "Pat", perQ: 120 },
  pool: { excluded: [], starred: ["x"], custom: [] },
  resume: { text: "Ten years of routing." },
  job: { scenario: { company: "Acme" }, intake: { url: "" }, pack: { id: "p1" } }
});
const NOT_BACKUP = /isn't an Interview Rack backup/;

test("round trip", () => {
  const st = state();
  const r = B.checkBackup(JSON.stringify(B.buildBackup(st, B.BACKUP_PARTS, "cloud")));
  assert.equal(r.ok, true);
  const plan = B.planImport([], r.file, B.BACKUP_PARTS, "cloud", { checkPack: v => v });
  const ids = plan.saves.map(s => s[0]);
  assert.deepStrictEqual(plain(ids).sort(), ["intake", "pack", "pool", "resume", "s_a", "s_bb", "scenario", "settings"]);
  assert.equal(plan.summary.added, st.interviews.length);
});

test("only chosen parts", () => {
  const f = B.buildBackup(state(), ["interviews"], "cloud");
  assert.deepStrictEqual(plain(Object.keys(f.parts)), ["interviews"]);
  assert.equal(f.app, "interview-rack");
  assert.equal(f.version, 1);
  assert.equal(f.build, "cloud");
});

test("keys never exported", () => {
  const st = state();
  st.key = "test-not-a-key"; st.sttkey = { key: "test-not-a-key" };
  const f = B.buildBackup(st, B.BACKUP_PARTS, "cloud");
  assert.ok(!JSON.stringify(f).includes("test-not-a-key"));
});

test("empty history exports", () => {
  const f = B.buildBackup({ interviews: [], settings: {} }, B.BACKUP_PARTS, "self");
  assert.deepStrictEqual(plain(f.parts.interviews), []);
});

test("merge keeps richer copy", () => {
  const file = id => ({ app: "interview-rack", version: 1, parts: { interviews: [id] } });
  let p = B.planImport([sess("s_a", 0)], file(sess("s_a", 2)), ["interviews"], "cloud");
  assert.equal(p.saves.length, 1); assert.equal(p.summary.replacedCopies, 1);
  p = B.planImport([sess("s_a", 2)], file(sess("s_a", 0)), ["interviews"], "cloud");
  assert.equal(p.saves.length, 0); assert.equal(p.summary.kept, 1);
  p = B.planImport([sess("s_a", 1)], file(sess("s_a", 1)), ["interviews"], "cloud");
  assert.equal(p.saves.length, 0); assert.equal(p.summary.kept, 1);
  p = B.planImport([sess("s_a", 1)], file(sess("s_a", 1, { headline: "good", strengths: [], focus: [] })), ["interviews"], "cloud");
  assert.equal(p.summary.replacedCopies, 1, "a summary counts as feedback");
});

test("same file twice", () => {
  const f = B.buildBackup(state(), B.BACKUP_PARTS, "cloud");
  const p = B.planImport(f.parts.interviews, f, B.BACKUP_PARTS, "cloud");
  assert.equal(p.summary.added, 0);
  assert.equal(p.summary.kept, f.parts.interviews.length);
  assert.ok(!p.saves.some(s => s[0].startsWith("s_")));
});

test("bad entries counted", () => {
  const f = { app: "interview-rack", version: 1, parts: { interviews: [{ id: "x1", ts: 1 }, { id: "s_ok", ts: "1" }, { id: "s_" + "a".repeat(63), ts: 1 }, null, sess("s_good")] } };
  const p = B.planImport([], f, ["interviews"], "cloud");
  assert.equal(p.summary.skippedBad, 4);
  assert.equal(p.summary.added, 1);
});

test("newer version refused", () => {
  const r = B.checkBackup(JSON.stringify({ app: "interview-rack", version: 2, parts: {} }));
  assert.equal(r.ok, false);
  assert.match(r.error, /newer version/);
});

test("not a backup", () => {
  for (const t of ["nope", "[]", "null", JSON.stringify({ app: "other", version: 1, parts: {} }),
    JSON.stringify({ app: "interview-rack", version: 1 }), JSON.stringify({ app: "interview-rack", version: 0, parts: {} }),
    JSON.stringify({ app: "interview-rack", version: 1, parts: [] })]) {
    const r = B.checkBackup(t);
    assert.equal(r.ok, false, t);
    assert.match(r.error, NOT_BACKUP, t);
  }
});

test("oversize refused", () => {
  const r = B.checkBackup("x".repeat(B.BACKUP_MAX + 1));
  assert.equal(r.ok, false);
  assert.match(r.error, /too big/);
});

test("wrong-shaped parts skipped", () => {
  const f = { app: "interview-rack", version: 1, parts: { settings: [], resume: { text: 5 }, pool: "x", interviews: "nope" } };
  const p = B.planImport([], f, B.BACKUP_PARTS, "cloud");
  assert.equal(p.saves.length, 0);
  for (const k of ["settings", "resume", "pool", "interviews"]) assert.ok(p.summary.skipped.includes(k), k);
});

test("build-specific job keys", () => {
  const f = { app: "interview-rack", version: 1, parts: { job: { scenario: { company: "A" }, pack: { id: "p" }, inspiration: { jobs: [] } } } };
  let p = B.planImport([], f, ["job"], "self");
  assert.deepStrictEqual(plain(p.saves.map(s => s[0])).sort(), ["inspiration", "scenario"]);
  assert.ok(p.summary.skipped.includes("job.pack"));
  p = B.planImport([], f, ["job"], "cloud", { checkPack: v => v });
  assert.deepStrictEqual(plain(p.saves.map(s => s[0])).sort(), ["pack", "scenario"]);
  assert.ok(p.summary.skipped.includes("job.inspiration"));
});

test("unchosen parts are not imported", () => {
  const f = B.buildBackup(state(), B.BACKUP_PARTS, "cloud");
  const p = B.planImport([], f, ["resume"], "cloud");
  assert.deepStrictEqual(plain(p.saves), [["resume", { text: "Ten years of routing." }]]);
});

test("unknown parts ignored", () => {
  const f = { app: "interview-rack", version: 1, parts: { extra: {} } };
  const p = B.planImport([], f, B.BACKUP_PARTS, "cloud");
  assert.deepStrictEqual(plain(p.summary.ignored), ["extra"]);
});

test("file name", () => {
  assert.equal(B.backupFileName(new Date(2026, 11, 8)), "interview-rack-2026-12-08.json");
});

test("summary text", () => {
  const t = B.importSummaryText({ added: 4, kept: 2, replacedCopies: 0, skippedBad: 0, replaced: ["resume", "settings"], skipped: [], ignored: [] });
  assert.match(t, /Added 4 interviews/);
  assert.match(t, /kept 2/);
  assert.match(t, /resume and settings/);
  assert.match(B.importSummaryText({ added: 0, kept: 0, replacedCopies: 0, skippedBad: 1, replaced: [], skipped: ["pool"], ignored: ["extra"] }), /pool/);
});

test("empty job is left out", () => {
  const f = B.buildBackup({ interviews: [], job: {} }, B.BACKUP_PARTS, "self");
  assert.ok(!("job" in f.parts));
});

/* ---------- final-review fixes: imported parts are normalized, not just shape-checked ---------- */
const DEF = { persona: "marcus", sections: ["a", "b"], count: 10, order: "random", speak: true, rate: 1, job: "", name: "" };
const fileOf = parts => ({ app: "interview-rack", version: 1, parts });
const saved = (p, id) => { const s = p.saves.find(x => x[0] === id); return s ? plain(s[1]) : undefined; };

test("interviews with broken groups are skipped as damaged", () => {
  const bad = [{ id: "s_a", ts: 1, groups: {} }, { id: "s_b", ts: 2, groups: [null] }, { id: "s_c", ts: 3, groups: [{ q: "x", ex: "nope" }] },
    { id: "s_d", ts: 4, groups: [{ q: "x", ex: [], fb: { score: "<img>" } }] }, { id: "s_e", ts: 5, groups: [{ q: "x", ex: [], fb: { score: 9 } }] },
    { id: "s_f", ts: 6, groups: [], summary: "text" }, { id: "s_g", ts: 7, groups: [{ q: 5, ex: [] }] }];
  const p = B.planImport([], fileOf({ interviews: [...bad, sess("s_ok", 2, { headline: "h", strengths: [], focus: [] })] }), ["interviews"], "cloud");
  assert.equal(p.summary.skippedBad, bad.length);
  assert.equal(p.summary.added, 1);
});

test("settings keep only known fields of the right type", () => {
  const p = B.planImport([], fileOf({ settings: { sections: "x", count: "<img src=x onerror=1>", rate: 1.2, name: "Pat", bank: false, evil: 1, persona: 3 } }), ["settings"], "cloud", { defaults: DEF });
  assert.deepStrictEqual(saved(p, "settings"), { rate: 1.2, name: "Pat", bank: false });
  for (const k of ["settings.sections", "settings.count", "settings.evil", "settings.persona"]) assert.ok(p.summary.ignored.includes(k), k);
  const q = B.planImport([], fileOf({ settings: { sections: ["a", 3] } }), ["settings"], "cloud", { defaults: DEF });
  assert.ok(!("sections" in saved(q, "settings")), "a sections list with a non-string is dropped");
});

test("pool is rebuilt from valid entries only", () => {
  const p = B.planImport([], fileOf({ pool: { excluded: {}, starred: ["q1", 5, 'x" onclick="1'], custom: [
    { id: "c_1", s: "rt", d: 2, q: "Explain OSPF", k: "areas", custom: true }, { id: 'c"><img>', s: "rt", d: 2, q: "bad id" }, { id: "c_2", s: "rt", d: 7, q: "bad d" }, null, { id: "c_3", s: "rt", d: 1, q: "" }] } }), ["pool"], "cloud");
  assert.deepStrictEqual(saved(p, "pool"), { excluded: [], starred: ["q1"], custom: [{ id: "c_1", s: "rt", d: 2, q: "Explain OSPF", k: "areas", custom: true }] });
});

test("pack goes through the pack checker; scenario needs a company; intake keeps strings", () => {
  const checkPack = v => { if (!v.title) throw new Error("title must be a non-empty string"); return { id: v.id, title: v.title, sections: [], personas: [], questions: [] }; };
  let p = B.planImport([], fileOf({ job: { pack: { id: "p1" }, scenario: { title: "NE" }, intake: { listing: null, provider: "anthropic" } } }), ["job"], "cloud", { checkPack });
  assert.equal(saved(p, "pack"), undefined);
  assert.equal(saved(p, "scenario"), undefined);
  assert.ok(p.summary.skipped.includes("job.pack") && p.summary.skipped.includes("job.scenario"));
  assert.deepStrictEqual(saved(p, "intake"), { provider: "anthropic" });
  p = B.planImport([], fileOf({ job: { pack: { id: "p1", title: "T", extra: 1 }, scenario: { company: "Acme", required: ["x", 2], title: "NE", n: {} } } }), ["job"], "cloud", { checkPack });
  assert.deepStrictEqual(saved(p, "pack"), { id: "p1", title: "T", sections: [], personas: [], questions: [] });
  assert.deepStrictEqual(saved(p, "scenario"), { company: "Acme", title: "NE" });
  p = B.planImport([], fileOf({ job: { pack: { id: "p1", title: "T" } } }), ["job"], "cloud");
  assert.ok(p.summary.skipped.includes("job.pack"), "no checker → pack is not trusted");
});

test("an empty resume is left out of the file", () => {
  const f = B.buildBackup({ interviews: [], resume: { text: "  \n" } }, B.BACKUP_PARTS, "cloud");
  assert.ok(!("resume" in f.parts));
});
