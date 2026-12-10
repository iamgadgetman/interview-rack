// Cloud build: synced history engine (public/cloud.js + public/sync.js). Encrypted uploads, merge on unlock, pending retries.
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";
import { createHash } from "node:crypto";

function memStore() {
  const m = new Map();
  return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() };
}
const tagOf = salt => createHash("sha256").update(Buffer.from(salt, "base64")).digest("base64");

// A stand-in for GadgetCraft's /v1/me, /v1/vault and /v1/history, following their documented responses.
function fakeApi({ syncOn = true } = {}) {
  const api = { who: "A", vaults: {}, sync: { A: syncOn }, items: {}, gone: {}, seen: [], down: false, fail: 0, trimNext: [] };
  const res = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
  const items = w => (api.items[w] ||= new Map()), gone = w => (api.gone[w] ||= new Map());
  api.fetch = async (url, init = {}) => {
    if (api.down) throw new TypeError("network down");
    const u = new URL(url), method = init.method || "GET", body = init.body ? JSON.parse(init.body) : null;
    api.seen.push({ path: u.pathname, method, body, who: api.who, init });
    if (u.pathname === "/v1/me") return api.who ? res(200, { email: api.who + "@example.com", tier: null, features: { vault: true, history_sync: true }, history: { sync_on: !!api.sync[api.who], used: 0, limit: 2097152 } }) : res(401, { error: "signed_out" });
    if (!api.who) return res(401, { error: "signed_out" });
    const w = api.who, row = api.vaults[w];
    if (u.pathname === "/v1/vault") {
      if (method === "GET") return row ? res(200, { ...row }) : res(404, { error: "no_vault" });
      if (method === "DELETE") { delete api.vaults[w]; api.sync[w] = false; items(w).clear(); gone(w).clear(); return res(200, { status: "deleted" }); }
      if (body.version === 1 ? row : (!row || body.version !== row.version + 1 || body.salt !== row.salt)) return res(409, { error: "version_conflict", version: row ? row.version : 0 });
      api.vaults[w] = { blob: body.blob, salt: body.salt, kdf: body.kdf, version: body.version, updated_at: "t" + body.version };
      return res(200, { version: body.version, updated_at: "t" + body.version });
    }
    if (!u.pathname.startsWith("/v1/history")) return res(404, {});
    if (api.fail > 0) { api.fail--; return res(503, { error: "unavailable" }); }
    if (u.pathname === "/v1/history") return res(200, { items: [...items(w)].map(([id, x]) => ({ id, ...x })), gone: [...gone(w)].map(([id, reason]) => ({ id, reason, at: "t" })), used: 0, limit: 2097152, sync_on: !!api.sync[w] });
    if (u.pathname === "/v1/history/sync") {
      if (body.on) { if (!row) return res(409, { error: "no_vault" }); api.sync[w] = true; } else { api.sync[w] = false; items(w).clear(); gone(w).clear(); }
      return res(200, { sync_on: body.on });
    }
    const id = decodeURIComponent(u.pathname.slice("/v1/history/".length));
    if (!api.sync[w]) return res(409, { error: "sync_off" });
    if (method === "DELETE") { items(w).delete(id); gone(w).set(id, "deleted"); return res(200, { status: "deleted" }); }
    if (!row || tagOf(row.salt) !== body.vault_tag) return res(409, { error: "vault_changed" });
    if (gone(w).has(id)) return res(410, { error: "gone", reason: gone(w).get(id) });
    if (body.blob.length > 524288) return res(413, { error: "too_large" });
    items(w).set(id, { blob: body.blob, size: body.blob.length, updated_at: "now" });
    const trimmed = api.trimNext.splice(0);
    for (const t of trimmed) { items(w).delete(t); gone(w).set(t, "trimmed"); }
    return res(200, { updated_at: "now", used: 0, limit: 2097152, trimmed });
  };
  api.hist = (filter = () => true) => api.seen.filter(s => s.path.startsWith("/v1/history") && filter(s));
  api.puts = () => api.hist(s => s.method === "PUT" && s.path !== "/v1/history/sync");
  return api;
}

function loadUI(api, { session } = {}) {
  const els = {}, el = id => (els[id] ||= { id, value: "", checked: false, textContent: "", hidden: false, dataset: {}, after() {}, scrollIntoView() {} });
  const listeners = {}, winListeners = {};
  const ctx = { listeners, winListeners, CLOUD: () => true, sessionStorage: session || memStore(), localStorage: memStore(), CFG: { gcApi: "https://api.example" }, JOBS: [], STT_SEND: null, TTS_FETCH: null,
    sttServer: async () => "server", ttsServer: async () => "server", updateMic() {}, renderControls() {}, banners: [], banner(m) { ctx.banners.push(m); },
    document: { addEventListener: (type, fn) => (listeners[type] ||= []).push(fn), querySelector: () => null, getElementById: () => null, createElement: () => el("x"), head: { appendChild() {} } },
    window: { addEventListener: (type, fn) => (winListeners[type] ||= []).push(fn) }, $: s => el(s.replace(/^#/, "")),
    esc: s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    opt: (vals, cur) => vals.map(([v, l]) => `<option value="${v}"${String(v) === String(cur) ? " selected" : ""}>${l}</option>`).join(""),
    errCopy: e => "copy:" + (e && e.code), AIC: () => "Claude", S: {}, POOL: {}, RESUME: "", location: { reload() {} }, SAMPLE: null, view: "", Store: {},
    DEFAULTS: { persona: "marcus", count: 10, name: "" }, PackCheck: { checkJob: v => v }, builtinIds: () => ({}),
    armConfirm: (_el, label, fn) => { ctx.lastConfirm = label; return fn(); }, applyJob() {}, render() {}, makeSample: send => ({ send }), fetch: api.fetch,
    setTimeout: (...a) => setTimeout(...a), clearTimeout: (...a) => clearTimeout(...a),
    crypto: globalThis.crypto, TextEncoder, TextDecoder, Uint8Array, btoa, atob, FormData, Blob, JSON, String, Object, Array, Number, Math, Map, Set, Date, Promise, console };
  vm.createContext(ctx);
  for (const f of ["backup.js", "vault.js", "sync.js", "cloud.js"]) vm.runInContext(fs.readFileSync(new URL("../public/" + f, import.meta.url), "utf8"), ctx);
  // core.js's cloud-build Store and main.js's collectBackupState, as the page has them (core.js's hooks are tested in core-sync.test.mjs).
  vm.runInContext(`var HIST = [];
    Store.save = (id, obj) => { const changed = Local.raw(id) !== JSON.stringify(obj); const ok = Local.put(id, obj); if (ok) syncOnSave(id, changed); return Promise.resolve(ok); };
    Store.del = async id => { Local.drop(id); syncOnDel(id); };
    Store.loadCloud = () => { HIST = Object.entries(Local.all()).filter(([k]) => k.startsWith("s_")).map(([, v]) => v); };
    function collectBackupState() { const d = Local.all(); return {interviews: HIST, settings: d.settings || {}, pool: d.pool, resume: d.resume, job: d.intake ? {intake: d.intake} : {}}; }
    globalThis.__t = {Key, GC, VAULT, SYNC, Local, Store, vaultLoad, vaultSetup, vaultUnlock, vaultLock, vaultDerive, vaultSeal, vaultSalt, b64,
      syncActive, syncMerge, syncFlush, syncOnSave, syncOnDel, syncSeal, syncOpen, SYNC_COPY, gcSetMe, syncConfirm, viewIntake, vaultDelete,
      work: () => SYNC.work, hist: () => HIST, vaultNote: () => VAULT_NOTE};`, ctx);
  ctx.el = el;
  return ctx;
}
const plain = v => JSON.parse(JSON.stringify(v));
const PASS = "correct horse 1";
const se = (id, fb = 0, ts = 1) => ({ id, ts, groups: Array.from({ length: Math.max(fb, 1) }, (_, i) => ({ q: "q" + i, ex: [{ q: "q", a: "my answer " + id }], ...(i < fb ? { fb: { score: 3 } } : {}) })) });

async function signIn(c) {
  c.__t.GC.me = null;
  c.__t.gcSetMe(await (await c.fetch("https://api.example/v1/me")).json());
  await c.__t.vaultLoad();
}
// Stores `who`'s vault as another device would, and returns the derived key.
async function serverVault(c, api, who = "A", pass = PASS) {
  const salt = c.__t.vaultSalt(), key = await c.__t.vaultDerive(pass, salt);
  api.vaults[who] = { blob: await c.__t.vaultSeal(key, { v: 1, ai: null, speech: null }), salt: c.__t.b64(salt), kdf: "pbkdf2-sha256:600000", version: 1, updated_at: "t" };
  return key;
}
async function serverItem(c, api, key, id, obj, who = "A") {
  const blob = await c.__t.syncSeal(key, id, obj);
  (api.items[who] ||= new Map()).set(id, { blob, size: blob.length, updated_at: "t" });
}
// Signs in and unlocks with sync on; waits for the merge and flush.
async function ready(c, api) {
  await signIn(c);
  assert.equal(await c.__t.vaultUnlock(PASS), true);
  await c.__t.work();
}
const docs = c => c.__t.Local.all();
const pendingIn = c => (JSON.parse(c.sessionStorage.getItem("irack:sync:pending") || "{}").list || []);

test("nothing new is sent while sync is off or the vault is locked", async () => {
  const api = fakeApi({ syncOn: false }), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await signIn(c);
  await t.vaultUnlock(PASS);
  await t.Store.save("s_a", se("s_a"));
  await t.Store.save("settings", { persona: "ava" });
  await t.syncFlush();
  assert.equal(api.hist().length, 0);
  assert.equal(t.syncActive(), false);
  // signed out entirely: no requests at all
  const api2 = fakeApi(), c2 = loadUI(api2);
  await c2.__t.Store.save("s_a", se("s_a"));
  assert.equal(api2.seen.length, 0);
});

test("unlock with sync on downloads, merges, and uploads what the server lacks", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  const key = await serverVault(c, api);
  await serverItem(c, api, key, "s_srv", se("s_srv", 1));
  t.Local.put("s_mine", se("s_mine"));
  await ready(c, api);
  assert.ok(docs(c).s_srv, "downloaded");
  assert.deepEqual(t.hist().map(x => x.id).sort(), ["s_mine", "s_srv"]);
  assert.ok(api.items.A.has("s_mine"), "uploaded");
  assert.deepEqual(plain(await t.syncOpen(key, "s_mine", api.items.A.get("s_mine").blob)), se("s_mine"));
  assert.ok(api.items.A.has("profile"), "a browser with a profile and none on the server uploads it");
  assert.deepEqual(pendingIn(c), []);
  assert.match(c.banners.at(-1), /^Synced with your account\./);
});

test("a remote deleted record removes the local copy; trimmed keeps it and it is never uploaded", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  api.gone.A = new Map([["s_del", "deleted"], ["s_trim", "trimmed"]]);
  t.Local.put("s_del", se("s_del")); t.Local.put("s_trim", se("s_trim"));
  await ready(c, api);
  assert.equal(docs(c).s_del, undefined);
  assert.ok(docs(c).s_trim);
  assert.equal(api.puts().filter(p => /s_(del|trim)/.test(p.path)).length, 0);
  assert.ok(c.banners.at(-1).includes("Removed 1 interview deleted on another device."));
  // a later save of the trimmed interview stays local too
  await t.Store.save("s_trim", se("s_trim", 2));
  await t.syncFlush();
  assert.equal(api.puts().filter(p => p.path.endsWith("s_trim")).length, 0);
});

test("profile: a never-synced browser takes the server profile; afterwards latest save wins both ways", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  const key = await serverVault(c, api);
  await serverItem(c, api, key, "profile", { v: 1, saved_at: 100, settings: { persona: "ava" }, resume: { text: "server resume" } });
  t.Local.put("settings", { persona: "zed" }); t.Local.put("profile_ts", 999);
  await ready(c, api);
  assert.equal(docs(c).settings.persona, "ava");
  assert.equal(docs(c).resume.text, "server resume");
  assert.equal(docs(c).profile_ts, 100);
  assert.equal(docs(c).sync_seen, "A@example.com");
  assert.ok(c.banners.at(-1).includes("This browser took the settings, question pool, resume and job from your account."));
  // newer on the server: taken
  await serverItem(c, api, key, "profile", { v: 1, saved_at: 200, settings: { persona: "bo" } });
  t.vaultLock(); await t.vaultUnlock(PASS); await t.work();
  assert.equal(docs(c).settings.persona, "bo");
  // newer here: uploaded
  t.Local.put("settings", { persona: "cy" }); t.Local.put("profile_ts", 300);
  await serverItem(c, api, key, "profile", { v: 1, saved_at: 250, settings: { persona: "old" } });
  t.vaultLock(); await t.vaultUnlock(PASS); await t.work();
  const up = plain(await t.syncOpen(key, "profile", api.items.A.get("profile").blob));
  assert.equal(up.saved_at, 300); assert.equal(up.settings.persona, "cy");
});

test("saving an interview uploads it encrypted; the body has only blob and vault_tag, never a key or passphrase", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  t.Key.set({ provider: "anthropic", key: "test-not-a-key" });
  const before = api.puts().length;
  await t.Store.save("s_new", se("s_new"));
  await t.syncFlush();
  const p = api.puts().slice(before);
  assert.equal(p.length, 1);
  assert.equal(p[0].path, "/v1/history/s_new");
  assert.deepEqual(Object.keys(p[0].body).sort(), ["blob", "vault_tag"]);
  assert.equal(p[0].body.vault_tag, tagOf(api.vaults.A.salt));
  assert.equal(p[0].init.credentials, "include"); assert.equal(p[0].init.referrerPolicy, "no-referrer");
  const sent = JSON.stringify(api.hist().map(s => s.body));
  assert.ok(!sent.includes("test-not-a-key") && !sent.includes("correct horse") && !sent.includes("my answer"));
});

test("profile uploads wait 5 seconds after the last change", async (tt) => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  tt.mock.timers.enable({ apis: ["setTimeout"] });
  const before = api.puts().length;
  await t.Store.save("settings", { persona: "ava" });
  tt.mock.timers.tick(3000);
  await t.Store.save("pool", { starred: ["q1"] });
  tt.mock.timers.tick(4999);
  await t.syncFlush();
  assert.equal(api.puts().length, before, "not yet");
  assert.ok(docs(c).profile_ts > 0);
  tt.mock.timers.tick(1);
  tt.mock.timers.reset();
  await t.syncFlush();
  const ups = api.puts().slice(before);
  assert.deepEqual(ups.map(p => p.path), ["/v1/history/profile"]);
});

test("failed uploads stay pending and retry on the next save, on unlock and on online; the card counts them", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  api.down = true;
  await t.Store.save("s_1", se("s_1"));
  await t.syncFlush();
  assert.deepEqual(pendingIn(c), [{ op: "put", id: "s_1" }]);
  assert.equal(t.SYNC.pending.length, 1);
  api.down = false; api.fail = 1;
  await t.Store.save("s_2", se("s_2"));   // next save: 503 on the first try, both stay
  await t.syncFlush();
  assert.equal(pendingIn(c).length, 2);
  for (const fn of c.winListeners.online) fn();   // back online
  await t.syncFlush();
  assert.deepEqual(pendingIn(c), []);
  assert.ok(api.items.A.has("s_1") && api.items.A.has("s_2"));
  // and on unlock
  api.down = true; await t.Store.save("s_3", se("s_3")); await t.syncFlush();
  api.down = false; t.vaultLock(); await t.vaultUnlock(PASS); await t.work();
  assert.ok(api.items.A.has("s_3")); assert.deepEqual(pendingIn(c), []);
});

test("another device switching sync off stops uploads and empties pending, whether learned from a 409, the unlock GET, or /v1/me", async () => {
  // 409 sync_off on an upload
  let api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  api.down = true; await t.Store.save("s_1", se("s_1")); await t.syncFlush(); api.down = false;
  api.sync.A = false;
  await t.Store.save("s_2", se("s_2")); await t.syncFlush();
  assert.equal(t.SYNC.on, false); assert.deepEqual(pendingIn(c), []);
  assert.equal(t.SYNC.note, t.SYNC_COPY.remoteOff);
  const n = api.hist().length;
  await t.Store.save("s_3", se("s_3")); await t.syncFlush();
  assert.equal(api.hist().length, n, "nothing more is sent");
  // the unlock GET says sync is off
  api = fakeApi(); c = loadUI(api); t = c.__t;
  await serverVault(c, api);
  await signIn(c);
  api.sync.A = false;
  await t.vaultUnlock(PASS); await t.work();
  assert.equal(t.SYNC.on, false); assert.equal(t.SYNC.note, t.SYNC_COPY.remoteOff);
  // /v1/me says so
  api = fakeApi(); c = loadUI(api); t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  api.down = true; await t.Store.save("s_1", se("s_1")); await t.syncFlush(); api.down = false;
  api.sync.A = false;
  t.gcSetMe(await (await c.fetch("https://api.example/v1/me")).json());
  assert.equal(t.SYNC.on, false); assert.deepEqual(pendingIn(c), []);
});

test("lock, then unlock: pending changes wait and then flush", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  t.vaultLock();
  const n = api.hist().length;
  await t.Store.save("s_9", se("s_9"));
  await t.syncFlush();
  assert.equal(api.hist().length, n, "no request while locked");
  assert.deepEqual(pendingIn(c), [{ op: "put", id: "s_9" }]);
  await t.vaultUnlock(PASS); await t.work();
  assert.ok(api.items.A.has("s_9")); assert.deepEqual(pendingIn(c), []);
});

test("deleting an interview while its upload is pending sends a delete, not the upload", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  api.down = true;
  await t.Store.save("s_x", se("s_x")); await t.syncFlush();
  await t.Store.del("s_x"); await t.syncFlush();
  assert.deepEqual(pendingIn(c), [{ op: "del", id: "s_x" }]);
  api.down = false;
  const n = api.hist().length;
  await t.syncFlush();
  assert.deepEqual(api.hist().slice(n).map(s => s.method + " " + s.path), ["DELETE /v1/history/s_x"]);
  assert.equal(api.gone.A.get("s_x"), "deleted");
  // a put whose local doc is gone is dropped, never sent empty
  t.SYNC.pending = [{ op: "put", id: "s_none" }];
  const m = api.hist().length;
  await t.syncFlush();
  assert.equal(api.hist().length, m); assert.deepEqual(t.SYNC.pending, []);
});

test("409 vault_changed locks and keeps pending; 410 drops the entry; 413 drops it with the too-big note", async () => {
  let api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  await serverVault(c, api, "A", "another pass 9");   // replaced on another device: new salt
  await t.Store.save("s_1", se("s_1")); await t.syncFlush();
  assert.equal(t.VAULT.key, null); assert.equal(t.VAULT.state, "locked");
  assert.equal(t.vaultNote(), t.SYNC_COPY.vaultChanged);
  assert.deepEqual(pendingIn(c), [{ op: "put", id: "s_1" }]);

  api = fakeApi(); c = loadUI(api); t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  api.gone.A = new Map([["s_g", "trimmed"]]);
  await t.Store.save("s_g", se("s_g")); await t.syncFlush();
  assert.deepEqual(pendingIn(c), []);
  assert.ok(docs(c).sync_trimmed.ids.includes("s_g"));
  const big = se("s_big"); big.groups[0].ex[0].a = "x".repeat(600000);
  await t.Store.save("s_big", big); await t.syncFlush();
  assert.deepEqual(pendingIn(c), []);
  assert.equal(t.SYNC.note, t.SYNC_COPY.tooBig);
});

test("a PUT that reports trimmed ids records them and shows the trimmed banner", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  api.trimNext = ["s_old1", "s_old2"];
  await t.Store.save("s_new", se("s_new")); await t.syncFlush();
  assert.deepEqual(plain(docs(c).sync_trimmed.ids).sort(), ["s_old1", "s_old2"]);
  assert.equal(c.banners.at(-1), "Your oldest 2 interviews were removed from your account to stay under 2 MB. They're still in this browser.");
});

// ---------- Task 7: the switch, confirms, wipes ----------
const click = (c, act) => { const btn = c.el("btn-" + act); btn.dataset.act = act; for (const fn of c.listeners.click) fn({ target: { closest: () => btn } }); };
const change = async (c, id, checked) => { for (const fn of c.listeners.change) await fn({ target: { id, checked } }); };
const SWITCH_SMALL = "Your interviews, settings, question pool, resume and job, encrypted with your passphrase. Up to 2 MB. Deleted after 90 days without signing in.";
const view = t => t.viewIntake().replace(/&#39;/g, "'");

test("switch: hidden without features.history_sync; disabled while locked; on runs setup first when there is no vault", async () => {
  const api = fakeApi({ syncOn: false }), c = loadUI(api), t = c.__t;
  t.GC.me = { email: "A@example.com", features: { vault: true } };
  assert.ok(!t.viewIntake().includes("Sync to my account"));
  await signIn(c);   // features.history_sync true, no vault
  let h = view(t);
  assert.ok(h.includes("Sync to my account")); assert.ok(h.includes(SWITCH_SMALL));
  assert.match(h, /<input id="c-sync" type="checkbox"(?! checked)/);
  await change(c, "c-sync", true);
  assert.equal(t.VAULT.step, "setup");
  assert.equal(t.vaultNote(), "Set a passphrase first. It locks your saved keys and your synced history.");
  assert.equal(api.hist().length, 0);
  t.Local.put("s_here", se("s_here"));
  await t.vaultSetup(PASS, PASS);
  await t.work();
  assert.equal(api.sync.A, true);
  assert.equal(t.SYNC.on, true);
  assert.ok(api.items.A.has("s_here"), "the merge ran and uploaded");
  assert.match(view(t), /<input id="c-sync" type="checkbox" checked/);
  // locked: disabled with a note
  t.vaultLock();
  h = view(t);
  assert.match(h, /<input id="c-sync" type="checkbox" checked disabled/);
  assert.ok(h.includes("Unlock your saved keys to change this."));
});

test("switch off deletes server copies and keeps local data; the note says so", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  t.Local.put("s_1", se("s_1"));
  await ready(c, api);
  assert.ok(api.items.A.size > 0);
  api.down = true; await t.Store.save("s_2", se("s_2")); await t.syncFlush(); api.down = false;
  assert.ok(view(t).includes("1 change not synced yet."));
  await change(c, "c-sync", false);
  assert.equal(api.sync.A, false); assert.equal(api.items.A.size, 0);
  assert.equal(t.SYNC.on, false); assert.deepEqual(pendingIn(c), []);
  assert.ok(docs(c).s_1 && docs(c).s_2, "local data stays");
  assert.ok(view(t).includes("Sync is off. The copies on your account were deleted. This browser keeps its data."));
  // a failed switch leaves it as it was
  await change(c, "c-sync", true);
  api.down = true;
  await change(c, "c-sync", false);
  assert.equal(t.SYNC.on, true);
  assert.ok(view(t).includes("Couldn't reach GadgetCraft. The keys in this tab still work."));
});

test("confirm labels mention every synced device only while sync is on", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  assert.equal(t.syncConfirm("Click again to delete", "Click again to delete from every device synced to your account"), "Click again to delete");
  click(c, "c-wipe");
  assert.equal(c.lastConfirm, "Click again to erase everything");
  await serverVault(c, api);
  await ready(c, api);
  assert.equal(t.syncConfirm("a", "b"), "b");
  t.vaultLock();
  assert.equal(t.syncConfirm("a", "b"), "b", "a delete made while locked still reaches every device");
  t.vaultDelete = null;
  const main = fs.readFileSync(new URL("../public/main.js", import.meta.url), "utf8");
  assert.ok(main.includes('"Click again to delete from every device synced to your account"'));
  assert.ok(main.includes('"Click again to delete all interviews from every device synced to your account"'));
  assert.equal((main.match(/syncConfirm\(/g) || []).length, 2);
  c.wipeAll = () => {};
  vm.runInContext("wipeAll = () => {}", c);
  click(c, "c-wipe");
  assert.equal(c.lastConfirm, "Click again to erase this browser's data (your account copies stay)");
  vm.runInContext("vaultDelete = async () => {}", c);
  click(c, "c-vault-delete");
  assert.equal(c.lastConfirm, "Click again to delete saved keys and synced history");
});

test("deleting saved keys turns sync off here too", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  api.down = true; await t.Store.save("s_2", se("s_2")); await t.syncFlush(); api.down = false;
  await t.vaultDelete();
  assert.equal(t.SYNC.on, false); assert.deepEqual(pendingIn(c), []);
});

test("erase everything and Remember off drop the derived key, leave server data, and stop uploads", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  t.Local.put("s_1", se("s_1"));
  await ready(c, api);
  const before = api.items.A.size;
  c.location = { reload() {} };
  vm.runInContext("wipeAll()", c);
  assert.equal(t.VAULT.key, null);
  assert.equal(api.items.A.size, before);
  // Remember off
  const api2 = fakeApi(), c2 = loadUI(api2), t2 = c2.__t;
  await serverVault(c2, api2);
  await ready(c2, api2);
  const n = api2.hist().length, ts = docs(c2).profile_ts;
  await change(c2, "c-remember", true);
  assert.equal(docs(c2).profile_ts, ts, "re-saving for Remember is not a profile change");
  await change(c2, "c-remember", false);
  assert.equal(t2.VAULT.key, null);
  await t2.Store.save("s_9", se("s_9")); await t2.syncFlush();
  assert.equal(api2.hist().length, n, "no uploads after the key is dropped");
});

test("privacy page mentions synced history", () => {
  const html = fs.readFileSync(new URL("../public/privacy.html", import.meta.url), "utf8").replace(/\s+/g, " ");
  assert.ok(html.includes("<strong>Synced history</strong> (optional): if you turn on sync, your interviews, settings, question pool, resume and job are stored on your GadgetCraft account, encrypted with your saved-keys passphrase so GadgetCraft can't read them. Up to 2 MB; the oldest interviews are removed first. It's deleted after 90 days without signing in, and you can delete it any time by turning sync off, deleting your saved keys, or on your GadgetCraft account page."));
  assert.ok(html.includes("Last updated 2026-12-10"));
  assert.ok(html.includes("(for credits, saved keys or synced history)"));
});

// ---------- final review fixes ----------
test("review C1: a pending delete survives a reload and sticks", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  const key = await serverVault(c, api);
  await serverItem(c, api, key, "s_x", se("s_x"));
  await ready(c, api);
  assert.ok(docs(c).s_x);
  api.down = true;
  await t.Store.del("s_x"); await t.syncFlush();
  assert.deepEqual(pendingIn(c), [{ op: "del", id: "s_x" }]);
  api.down = false;
  // reload: same tab storage, a fresh page
  const c2 = loadUI(api, { session: c.sessionStorage }), t2 = c2.__t;
  await signIn(c2);
  assert.deepEqual(pendingIn(c2), [{ op: "del", id: "s_x" }], "a page load keeps this account's pending list");
  assert.equal(await t2.vaultUnlock(PASS), true); await t2.work();
  assert.equal(docs(c2).s_x, undefined, "the deleted interview does not come back");
  assert.equal(api.items.A.has("s_x"), false);
  assert.equal(api.gone.A.get("s_x"), "deleted");
});

test("review C1: a page load for another account drops the pending list", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  api.down = true; await t.Store.del("s_x"); await t.syncFlush(); api.down = false;
  api.who = "B"; api.sync.B = true;
  const c2 = loadUI(api, { session: c.sessionStorage });
  await signIn(c2);
  assert.deepEqual(pendingIn(c2), []);
});

test("review C1: delete while locked, then unlock: the interview stays deleted", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  const key = await serverVault(c, api);
  await serverItem(c, api, key, "s_x", se("s_x"));
  await serverItem(c, api, key, "s_y", se("s_y"));
  await ready(c, api);
  t.vaultLock();
  await t.Store.del("s_x"); await t.Store.del("s_y");
  assert.equal(await t.vaultUnlock(PASS), true); await t.work();
  assert.equal(docs(c).s_x, undefined); assert.equal(docs(c).s_y, undefined);
  assert.ok(!t.hist().some(x => x.id === "s_x" || x.id === "s_y"));
  assert.equal(api.gone.A.get("s_x"), "deleted"); assert.equal(api.gone.A.get("s_y"), "deleted");
});

test("review C1: Erase everything keeps pending deletes, so they still reach the account", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  api.down = true; await t.Store.del("s_x"); await t.syncFlush(); api.down = false;
  vm.runInContext("wipeAll()", c);
  assert.deepEqual(pendingIn(c), [{ op: "del", id: "s_x" }]);
});

test("review I1: the first uploads go oldest interview first", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  t.Local.put("s_new", se("s_new", 0, 300)); t.Local.put("s_old", se("s_old", 0, 100)); t.Local.put("s_mid", se("s_mid", 0, 200));
  await ready(c, api);
  assert.deepEqual(api.puts().map(p => p.path).filter(p => p.includes("/s_")), ["/v1/history/s_old", "/v1/history/s_mid", "/v1/history/s_new"]);
});

test("review I2: a save that changes nothing doesn't move the profile clock or upload", async (tt) => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  t.Local.put("settings", { persona: "ava" });
  await ready(c, api);
  const ts = docs(c).profile_ts, n = api.puts().length;
  tt.mock.timers.enable({ apis: ["setTimeout"] });
  await t.Store.save("settings", { persona: "ava" });
  await t.Store.save("s_same", se("s_same"));   // new: uploads
  tt.mock.timers.tick(6000); tt.mock.timers.reset();
  await t.syncFlush();
  const before = api.puts().length;
  await t.Store.save("s_same", se("s_same"));   // unchanged: no upload
  await t.syncFlush();
  assert.equal(docs(c).profile_ts, ts);
  assert.deepEqual(api.puts().slice(n).map(p => p.path), ["/v1/history/s_same"]);
  assert.equal(api.puts().length, before);
});

// ---------- deferred minors M3, M4, M5 ----------
test("M3: a profile save just before sync goes off doesn't queue an upload later", async (tt) => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  tt.mock.timers.enable({ apis: ["setTimeout"] });
  await t.Store.save("settings", { persona: "changed" });
  await change(c, "c-sync", false);
  tt.mock.timers.tick(6000); tt.mock.timers.reset();
  assert.deepEqual(pendingIn(c), []);
  assert.ok(!view(t).includes("not synced yet"));
  // remote switch-off learned from /v1/me
  const api2 = fakeApi(), c2 = loadUI(api2), t2 = c2.__t;
  await serverVault(c2, api2);
  await ready(c2, api2);
  tt.mock.timers.enable({ apis: ["setTimeout"] });
  await t2.Store.save("settings", { persona: "changed" });
  api2.sync.A = false;
  t2.gcSetMe(await (await c2.fetch("https://api.example/v1/me")).json());
  tt.mock.timers.tick(6000); tt.mock.timers.reset();
  assert.deepEqual(pendingIn(c2), []);
});

test("M3: switching sync off here never says it was switched off on another device", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  api.down = true; await t.Store.save("s_1", se("s_1")); await t.syncFlush(); api.down = false;
  // a flush is in flight when this browser's own switch-off lands first on the server
  const real = c.fetch;
  c.fetch = async (url, init = {}) => {
    if (String(url).endsWith("/v1/history/s_1")) { api.sync.A = false; }
    return real(url, init);
  };
  const flushing = t.syncFlush();
  await change(c, "c-sync", false);
  await flushing;
  assert.equal(t.SYNC.note, "Sync is off. The copies on your account were deleted. This browser keeps its data.");
});

test("M4: a change queued while locked is not sent over a server copy this browser can't read", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  await ready(c, api);
  t.vaultLock();
  await t.Store.save("s_x", se("s_x", 2));
  assert.deepEqual(pendingIn(c), [{ op: "put", id: "s_x" }]);
  const other = await t.vaultDerive("not the same pass", t.vaultSalt());
  await serverItem(c, api, other, "s_x", se("s_x"));   // unreadable with this vault's key
  const theirs = api.items.A.get("s_x").blob;
  await t.vaultUnlock(PASS); await t.work();
  assert.equal(api.items.A.get("s_x").blob, theirs, "the server copy is untouched");
  assert.deepEqual(pendingIn(c), []);
  assert.ok(docs(c).s_x, "the local copy stays");
  assert.ok(c.banners.at(-1).includes("1 synced item couldn't be read and was skipped."));
});

test("M5: the trimmed list belongs to the account and is cleared when sync goes off", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  t.Local.put("s_t", se("s_t", 0, 5));
  await ready(c, api);
  assert.equal(docs(c).sync_trimmed, undefined, "nothing written when nothing was trimmed");
  api.trimNext = ["s_t"];
  await t.Store.save("s_new", se("s_new")); await t.syncFlush();
  assert.deepEqual(plain(docs(c).sync_trimmed), { who: "A@example.com", ids: ["s_t"] });
  // off, then on again: the account forgot, so s_t uploads again
  await change(c, "c-sync", false);
  assert.equal(docs(c).sync_trimmed, undefined);
  await change(c, "c-sync", true);
  assert.ok(api.items.A.has("s_t"));
});

test("M5: another account's trimmed list is ignored", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api);
  t.Local.put("s_t", se("s_t"));
  t.Local.put("sync_trimmed", { who: "B@example.com", ids: ["s_t"] });
  await ready(c, api);
  assert.ok(api.items.A.has("s_t"));
});
