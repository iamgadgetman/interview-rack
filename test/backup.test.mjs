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
  groups: Array.from({ length: 3 }, (_, i) => ({ q: "q" + i, fb: i < fbCount ? { score: 4 } : null })), summary });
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
  const plan = B.planImport([], r.file, B.BACKUP_PARTS, "cloud");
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
  p = B.planImport([sess("s_a", 1)], file(sess("s_a", 1, "good")), ["interviews"], "cloud");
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
  p = B.planImport([], f, ["job"], "cloud");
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
