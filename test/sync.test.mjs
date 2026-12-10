// Synced history: pure logic (public/sync.js): item crypto, merge plan, profile, pending list.
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";
import { createHash } from "node:crypto";

function load() {
  const ctx = { crypto: globalThis.crypto, TextEncoder, TextDecoder, Uint8Array, JSON, String, Object, Array, Number, Math, Map, Set, btoa, atob };
  vm.createContext(ctx);
  for (const f of ["vault.js", "backup.js", "sync.js"]) vm.runInContext(fs.readFileSync(new URL("../public/" + f, import.meta.url), "utf8"), ctx);
  vm.runInContext(";globalThis.__t = {SYNC_PROFILE_DOCS, syncIdOk, syncSeal, syncOpen, syncTag, buildProfile, profileSaves, planSyncMerge, pendingAdd, vaultDerive, vaultSalt, b64};", ctx);
  return ctx.__t;
}
const S = load();
const plain = v => JSON.parse(JSON.stringify(v));
const se = (id, fb = 0, ts = 1) => ({ id, ts, groups: Array.from({ length: Math.max(fb, 1) }, (_, i) => ({ q: "q" + i, ex: [], ...(i < fb ? { fb: { score: 3 } } : {}) })) });
const key = async () => S.vaultDerive("correct horse 1", S.vaultSalt());
const merge = (o) => plain(S.planSyncMerge({ local: [], items: [], bad: [], gone: [], profile: null, profileTs: 0, seen: true, ...o }));
const DEFAULTS = { persona: "marcus", count: 10, name: "" };

test("profile docs are the ones step 3's backup carries", () => {
  assert.deepStrictEqual(plain(S.SYNC_PROFILE_DOCS), ["settings", "pool", "resume", "scenario", "intake", "pack"]);
});

test("syncSeal/syncOpen: round trip; another id's AAD fails; a fresh IV each time", async () => {
  const k = await key(), obj = se("s_a", 1);
  const blob = await S.syncSeal(k, "s_a", obj);
  assert.deepStrictEqual(plain(await S.syncOpen(k, "s_a", blob)), obj);
  await assert.rejects(() => S.syncOpen(k, "s_b", blob));
  await assert.rejects(() => S.syncOpen(k, "profile", blob));
  assert.notStrictEqual(await S.syncSeal(k, "s_a", obj), blob);
  assert.ok(!Buffer.from(blob, "base64").toString("latin1").includes("s_a"));
});

test("syncTag matches base64 SHA-256 of the salt bytes", async () => {
  const salt = S.b64(S.vaultSalt());
  assert.strictEqual(await S.syncTag(salt), createHash("sha256").update(Buffer.from(salt, "base64")).digest("base64"));
});

test("syncIdOk: profile and s_ ids only", () => {
  for (const ok of ["profile", "s_a", "s_" + "a".repeat(62), "s_A-b_9"]) assert.ok(S.syncIdOk(ok), ok);
  for (const bad of ["", "settings", "draft", "s_", "s_" + "a".repeat(63), "s_a b", "../s_a", "PROFILE"]) assert.ok(!S.syncIdOk(bad), bad);
});

test("buildProfile carries saved_at and never a key field", () => {
  const state = { interviews: [se("s_a")], settings: { persona: "ava", key: "test-not-a-key", apiKey: "x" }, pool: { excluded: [], starred: ["q1"], custom: [] },
    resume: { text: "My resume" }, job: { scenario: { company: "Acme" }, intake: { title: "Neteng" } } };
  const p = plain(S.buildProfile(state, 1234, DEFAULTS));
  assert.deepStrictEqual(Object.keys(p).sort(), ["job", "pool", "resume", "saved_at", "settings", "v"]);
  assert.strictEqual(p.v, 1); assert.strictEqual(p.saved_at, 1234);
  assert.deepStrictEqual(p.settings, { persona: "ava" });
  assert.deepStrictEqual(p.resume, { text: "My resume" });
  assert.deepStrictEqual(p.job, { scenario: { company: "Acme" }, intake: { title: "Neteng" } });
  assert.ok(!JSON.stringify(p).includes("test-not-a-key"));
  assert.ok(!("interviews" in p));
});

test("profileSaves normalizes like an import", () => {
  const saves = plain(S.profileSaves({ v: 1, saved_at: 1, settings: { persona: "ava", bogus: 1 }, pool: { starred: ["q1"] }, resume: { text: "R" }, job: { intake: { title: "T" }, nope: {} } },
    { defaults: DEFAULTS }));
  const ids = saves.map(s => s[0]);
  assert.deepStrictEqual(ids.sort(), ["intake", "pool", "resume", "settings"]);
  assert.deepStrictEqual(saves.find(s => s[0] === "settings")[1].persona, "ava");
  assert.ok(!("bogus" in saves.find(s => s[0] === "settings")[1]));
});

test("planSyncMerge: new server interviews are added; more feedback wins both ways", () => {
  const m = merge({ local: [se("s_mine", 2), se("s_both", 1), se("s_local")], items: [{ id: "s_new", obj: se("s_new") }, { id: "s_both", obj: se("s_both", 3) }, { id: "s_mine", obj: se("s_mine", 0) }] });
  assert.deepStrictEqual(m.saves.map(s => s[0]).sort(), ["s_both", "s_new"]);
  assert.deepStrictEqual(m.uploads.sort(), ["s_local", "s_mine"]);
  assert.strictEqual(m.summary.added, 1); assert.strictEqual(m.summary.replacedCopies, 1);
  assert.deepStrictEqual(m.drops, []);
});

test("planSyncMerge: deleted records drop local copies and are never uploaded; trimmed ones stay local and are never uploaded", () => {
  const m = merge({ local: [se("s_del"), se("s_trim"), se("s_keep")], gone: [{ id: "s_del", reason: "deleted" }, { id: "s_trim", reason: "trimmed" }, { id: "s_other", reason: "deleted" }] });
  assert.deepStrictEqual(m.drops, ["s_del"]);
  assert.deepStrictEqual(m.uploads, ["s_keep"]);
  assert.strictEqual(m.summary.removed, 1);
});

test("planSyncMerge: a never-synced browser takes the server profile even when its own is newer", () => {
  const m = merge({ profile: { v: 1, saved_at: 100 }, profileTs: 999, seen: false });
  assert.strictEqual(m.takeProfile, true); assert.strictEqual(m.uploadProfile, false);
  const none = merge({ profile: null, profileTs: 5, seen: false });
  assert.strictEqual(none.takeProfile, false); assert.strictEqual(none.uploadProfile, true);
});

test("planSyncMerge: profile latest save wins both ways", () => {
  let m = merge({ profile: { v: 1, saved_at: 200 }, profileTs: 100 });
  assert.strictEqual(m.takeProfile, true); assert.strictEqual(m.uploadProfile, false);
  m = merge({ profile: { v: 1, saved_at: 100 }, profileTs: 200 });
  assert.strictEqual(m.takeProfile, false); assert.strictEqual(m.uploadProfile, true);
});

test("planSyncMerge: equal profile times do nothing", () => {
  const m = merge({ profile: { v: 1, saved_at: 100 }, profileTs: 100 });
  assert.strictEqual(m.takeProfile, false); assert.strictEqual(m.uploadProfile, false);
});

test("planSyncMerge: an unreadable server item keeps the local copy and is not uploaded over", () => {
  const m = merge({ local: [se("s_x", 3)], bad: ["s_x", "s_y"] });
  assert.deepStrictEqual(m.uploads, []);
  assert.deepStrictEqual(m.drops, []);
  assert.deepStrictEqual(m.saves, []);
  assert.strictEqual(m.summary.bad, 2);
});

test("pendingAdd: last op per id wins", () => {
  let l = S.pendingAdd([], "put", "s_a");
  l = S.pendingAdd(l, "put", "profile");
  const before = l;
  l = S.pendingAdd(l, "del", "s_a");
  assert.deepStrictEqual(plain(l), [{ op: "put", id: "profile" }, { op: "del", id: "s_a" }]);
  assert.strictEqual(before.length, 2, "returns a new array");
  assert.deepStrictEqual(plain(S.pendingAdd(l, "put", "profile")), [{ op: "del", id: "s_a" }, { op: "put", id: "profile" }]);
});

test("review I1: planSyncMerge uploads oldest interview first", () => {
  const m = merge({ local: [se("s_c", 0, 30), se("s_a", 0, 10), se("s_b", 0, 20)] });
  assert.deepStrictEqual(m.uploads, ["s_a", "s_b", "s_c"]);
});
