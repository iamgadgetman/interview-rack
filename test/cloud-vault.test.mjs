// Cloud build: Saved keys, the AI and speech keys encrypted in the browser and kept in the GadgetCraft account.
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";

function memStore() {
  const m = new Map();
  return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k), clear: () => m.clear() };
}

// A stand-in for GadgetCraft's /v1/me and /v1/vault, following its documented responses.
// `api.who` is the account the cookie belongs to (null = signed out).
function fakeApi() {
  const api = { who: "A", vaults: {}, seen: [], down: false };
  const res = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
  api.fetch = async (url, init = {}) => {
    if (api.down) throw new TypeError("network down");
    const u = new URL(url), method = init.method || "GET", body = init.body ? JSON.parse(init.body) : null;
    api.seen.push({ path: u.pathname, method, body, who: api.who, init });
    if (u.pathname === "/v1/auth/logout") { api.who = null; return res(200, { status: "signed_out" }); }
    if (u.pathname === "/v1/me") return api.who ? res(200, { email: api.who + "@example.com", tier: null, features: { vault: true } }) : res(401, { error: "signed_out" });
    if (u.pathname !== "/v1/vault") return res(404, {});
    if (!api.who) return res(401, { error: "signed_out" });
    const row = api.vaults[api.who];
    if (method === "GET") return row ? res(200, { ...row }) : res(404, { error: "no_vault" });
    if (method === "DELETE") { delete api.vaults[api.who]; return res(200, { status: "deleted" }); }
    const conflict = () => res(409, { error: "version_conflict", version: row ? row.version : 0, updated_at: row ? row.updated_at : null });
    if (body.version === 1 ? row : (!row || body.version !== row.version + 1 || body.salt !== row.salt)) return conflict();
    const updated_at = new Date(Date.now() + body.version).toISOString();
    api.vaults[api.who] = { blob: body.blob, salt: body.salt, kdf: body.kdf, version: body.version, updated_at };
    return res(200, { version: body.version, updated_at });
  };
  api.puts = (who) => api.seen.filter(s => s.method === "PUT" && s.path === "/v1/vault" && (!who || s.who === who));
  return api;
}

function loadUI(api, cfg = { gcApi: "https://api.example" }) {
  const els = {}, el = id => (els[id] ||= { id, value: "", checked: false, textContent: "", hidden: false, dataset: {}, after() {}, scrollIntoView() {} });
  const listeners = {};
  const ctx = { listeners, CLOUD: () => true, sessionStorage: memStore(), localStorage: memStore(), CFG: { ...cfg }, JOBS: [], STT_SEND: null, TTS_FETCH: null,
    sttServer: async () => "server", ttsServer: async () => "server", updateMic() {}, renderControls() {}, banner() {},
    document: { addEventListener: (type, fn) => (listeners[type] ||= []).push(fn), querySelector: () => null, getElementById: () => null, createElement: () => el("x"), head: { appendChild() {} } },
    window: {}, $: s => el(s.replace(/^#/, "")),
    esc: s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])),
    opt: (vals, cur) => vals.map(([v, l]) => `<option value="${v}"${String(v) === String(cur) ? " selected" : ""}>${l}</option>`).join(""),
    errCopy: e => "copy:" + (e && e.code), AIC: () => "Claude", S: {}, RESUME: "", SAMPLE: null, view: "", Store: { loadCloud() {}, save() {} },
    Local: { remember: () => false, all: () => ({}) }, armConfirm: (_el, _label, fn) => fn(),
    applyJob() {}, render() {}, makeSample: send => ({ send }), fetch: api.fetch,
    crypto: globalThis.crypto, TextEncoder, TextDecoder, Uint8Array, btoa, atob, FormData, Blob, JSON, String, Object, Promise, console };
  vm.createContext(ctx);
  for (const f of ["vault.js", "cloud.js"]) vm.runInContext(fs.readFileSync(new URL("../public/" + f, import.meta.url), "utf8"), ctx);
  vm.runInContext(";globalThis.__t = {Key, SpeechKey, GC, VAULT, INTAKE, viewIntake, cloudBoot, gcSignOut, gcConfirm, checkKey, saveSpeechKey," +
    " vaultLoad, vaultSetup, vaultUnlock, vaultSave, vaultLock, vaultDelete, vaultForget, vaultDerive, vaultSeal, vaultSalt, b64, vaultNote: () => VAULT_NOTE, vaultNoteShown};", ctx);
  ctx.el = el; ctx.__api = api.fetch;
  return ctx;
}
const plain = v => JSON.parse(JSON.stringify(v));
const view = t => t.viewIntake().replace(/&#39;/g, "'");
const PASS = "correct horse 1";
const AI = { provider: "anthropic", key: "test-not-a-key" };
const WRONG = "That passphrase doesn't open your saved keys.";
const CONFLICT = "Your saved keys were changed on another device, so this tab now uses those.";
const UNREACHABLE = "Couldn't reach GadgetCraft. The keys in this tab still work.";

// Signs the tab in as api.who the way a fresh tab would: /v1/me, then the vault check.
async function signIn(c) {
  c.__t.GC.me = null;
  vm.runInContext("gcSetMe", c)(await (await c.fetch("https://api.example/v1/me")).json());
  await c.__t.vaultLoad();
}
// Seals `obj` the way another device would, and stores it as `who`'s vault.
async function serverVault(c, api, who, obj, pass = PASS, version = 1) {
  const salt = c.__t.vaultSalt(), key = await c.__t.vaultDerive(pass, salt);
  api.vaults[who] = { blob: await c.__t.vaultSeal(key, obj), salt: c.__t.b64(salt), kdf: "pbkdf2-sha256:600000", version, updated_at: "2026-12-09T00:00:00.000Z" };
  return key;
}
// Runs the page's own click handler for a data-act button.
const click = (c, act) => { const btn = c.el("btn-" + act); btn.dataset.act = act; for (const fn of c.listeners.click) fn({ target: { closest: () => btn } }); };

test("no card unless signed in with features.vault", () => {
  const c = loadUI(fakeApi()), t = c.__t;
  assert.ok(!t.viewIntake().includes("Saved keys"));
  t.GC.me = { email: "a@example.com", features: {} };
  assert.ok(!t.viewIntake().includes("Saved keys"));
  t.GC.me = { email: "a@example.com", features: { vault: true } };
  const h = view(t);
  assert.ok(h.includes("<h2>Saved keys</h2>"));
  assert.ok(h.includes("Save your AI and speech keys to your GadgetCraft account, locked with a passphrase only you know. GadgetCraft can't read them. If you forget the passphrase they can't be recovered: delete them and paste your keys again."));
  assert.ok(h.includes(">Save my keys to my account<"));
  assert.ok(h.indexOf("Speech key") < h.indexOf("Saved keys") && h.indexOf("Saved keys") < h.indexOf("About you"));
  const off = loadUI(fakeApi(), {});
  off.__t.GC.me = { email: "a@example.com", features: { vault: true } };
  assert.ok(!off.__t.viewIntake().includes("Saved keys"), "not without the GadgetCraft API");
});

test("setup encrypts the tab's keys and sends only ciphertext", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  assert.equal(t.VAULT.state, "none");
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  const puts = api.puts();
  assert.equal(puts.length, 1);
  const b = puts[0].body;
  assert.deepEqual(Object.keys(b).sort(), ["blob", "kdf", "salt", "version"]);
  assert.equal(b.version, 1); assert.equal(b.kdf, "pbkdf2-sha256:600000");
  assert.equal(Buffer.from(b.salt, "base64").length, 16);
  assert.equal(puts[0].init.credentials, "include"); assert.equal(puts[0].init.referrerPolicy, "no-referrer");
  const sent = JSON.stringify(b);
  assert.ok(!sent.includes("test-not-a-key") && !sent.includes("correct horse"));
  assert.equal(t.VAULT.state, "open");
  assert.ok(t.viewIntake().includes("Your keys are saved to your account. Changes to your keys are saved there too."));
  assert.match(t.viewIntake(), />Lock<\/button>/); assert.match(t.viewIntake(), />Delete saved keys<\/button>/);
});

test("setup rejects short or mismatched passphrases without a request", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  const before = api.seen.length;
  await t.vaultSetup("short", "short");
  assert.equal(t.vaultNote(), "Use at least 10 characters.");
  await t.vaultSetup("abcdefghij", "abcdefghik");
  assert.equal(t.vaultNote(), "The two passphrases don't match.");
  assert.equal(api.seen.length, before);
  assert.equal(t.VAULT.state, "none");
});

test("unlock on a fresh tab restores both keys", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  const ai = { provider: "openrouter", key: "k1", model: "m" }, speech = { provider: "groq", key: "k2" };
  await serverVault(c, api, "A", { v: 1, ai, speech });
  await signIn(c);
  assert.equal(t.VAULT.state, "locked");
  const h = t.viewIntake();
  assert.ok(h.includes("Unlock saved keys")); assert.match(h, />Unlock<\/button>/);
  assert.match(h, /type="password" autocomplete="current-password"/);
  assert.equal(await t.vaultUnlock(PASS), true);
  assert.deepEqual(plain(t.Key.get()), ai);
  assert.deepEqual(plain(t.SpeechKey.get()), speech);
  assert.equal(t.VAULT.state, "open");
  assert.ok(c.SAMPLE, "the AI key is in use"); assert.equal(c.CFG.stt, true, "the speech key is in use");
  assert.equal(api.puts().length, 0, "unlocking sends nothing");
});

test("a wrong passphrase, three times, leaves the vault locked and the tab's keys untouched", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api, "A", { v: 1, ai: { provider: "openrouter", key: "k1", model: "m" }, speech: null });
  await signIn(c);
  t.Key.set(AI);
  for (const p of ["correct horse 2", "", "x".repeat(40)]) {
    assert.equal(await t.vaultUnlock(p), false);
    assert.equal(t.vaultNote(), WRONG);
    assert.ok(view(t).includes(WRONG));
    assert.equal(t.VAULT.state, "locked"); assert.equal(t.VAULT.key, null);
    assert.deepEqual(plain(t.Key.get()), AI);
  }
  assert.equal(await t.vaultUnlock(PASS), true);
});

test("changing a key while open re-saves with version+1", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  // saving a checked key (checkKey's success path) re-saves
  vm.runInContext("cloudSend = async () => '{\"ok\":true}'", c);
  await t.checkKey({ provider: "anthropic", key: "test-not-a-key-2" }, "Key works.");
  await settle(t);
  // Use this speech key (after its free check) re-saves
  c.el("c-sprov").value = "groq"; c.el("c-skey").value = "test-not-a-key-3";
  vm.runInContext("fetch = async () => ({ ok: true, status: 200, json: async () => ({}) })", c);
  await t.saveSpeechKey();
  vm.runInContext("fetch = globalThis.__api", c);
  await settle(t);
  // Forget key re-saves
  click(c, "c-key-clear");
  await settle(t);
  const versions = api.puts().map(p => p.body.version);
  assert.deepEqual(versions, [1, 2, 3, 4]);
  const key = t.VAULT.key, row = api.vaults.A;
  const opened = await vm.runInContext("vaultOpen", c)(key, row.blob);
  assert.equal(plain(opened).ai, null);
  assert.deepEqual(plain(opened).speech, { provider: "groq", key: "test-not-a-key-3" });
  // Forget speech key re-saves too
  click(c, "c-skey-clear");
  await settle(t);
  assert.equal(api.puts().at(-1).body.version, 5);
});

test("a 409 adopts the other device's keys and never overwrites", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  // another device, same passphrase and salt, saves version 2 with other keys
  const other = { v: 1, ai: { provider: "openrouter", key: "other", model: "m" }, speech: null };
  api.vaults.A = { ...api.vaults.A, blob: await t.vaultSeal(t.VAULT.key, other), version: 2 };
  const theirs = api.vaults.A.blob;
  t.Key.set({ provider: "anthropic", key: "mine" });
  await t.vaultSave();
  assert.deepEqual(plain(t.Key.get()), other.ai);
  assert.equal(t.vaultNote(), CONFLICT);
  assert.equal(api.vaults.A.blob, theirs, "the server copy is the other device's");
  assert.equal(api.vaults.A.version, 2);
  assert.equal(t.VAULT.state, "open");
  // a new passphrase on the other device (new salt): this tab locks and keeps its keys
  await serverVault(c, api, "A", { v: 1, ai: null, speech: null }, "another pass 9", 3);
  await t.vaultSave();
  assert.equal(t.VAULT.state, "locked"); assert.equal(t.VAULT.key, null);
  assert.deepEqual(plain(t.Key.get()), other.ai);
  assert.equal(api.vaults.A.version, 3);
});

test("sign out forgets the vault, so a new account never receives old keys", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  await t.gcSignOut();
  assert.equal(t.VAULT.key, null); assert.notEqual(t.VAULT.state, "open");
  assert.ok(!t.viewIntake().includes("Saved keys"));
  api.who = "B";
  await signIn(c);
  assert.equal(t.VAULT.state, "none");
  click(c, "c-key-clear");
  await settle(t);
  await t.vaultSave();
  assert.equal(api.puts("B").length, 0);
  assert.equal(api.vaults.B, undefined);
});

test("another tab switching accounts makes this tab forget the vault", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  api.who = "B";   // the shared cookie now belongs to B
  vm.runInContext("gcSetMe", c)({ email: "B@example.com", features: { vault: true } });
  assert.equal(t.VAULT.key, null);
  await settle(t);
  await t.vaultSave();
  assert.equal(api.puts("B").length, 0);
});

test("lock keeps the tab's keys but stops re-saving", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  t.vaultLock();
  assert.equal(t.VAULT.state, "locked"); assert.equal(t.VAULT.key, null);
  assert.deepEqual(plain(t.Key.get()), AI);
  await t.vaultSave();
  assert.equal(api.puts().length, 1);
  assert.equal(await t.vaultUnlock(PASS), true);
});

test("delete removes the server vault and returns to the setup state", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  await t.vaultDelete();
  assert.equal(api.vaults.A, undefined);
  assert.equal(t.VAULT.state, "none"); assert.equal(t.VAULT.key, null);
  assert.deepEqual(plain(t.Key.get()), AI, "the tab's keys stay");
  assert.ok(t.viewIntake().includes(">Save my keys to my account<"));
  // a locked vault (forgotten passphrase) can be deleted too
  await serverVault(c, api, "A", { v: 1, ai: null, speech: null });
  await t.vaultLoad();
  assert.match(t.viewIntake(), /data-act="c-vault-delete"/);
  await t.vaultDelete();
  assert.equal(api.vaults.A, undefined);
});

test("an unreachable server leaves the tab working and says so", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  t.Key.set(AI);
  api.down = true;
  vm.runInContext("gcSetMe", c)({ email: "A@example.com", features: { vault: true } });
  await t.vaultLoad();
  assert.equal(t.VAULT.state, "unknown");
  assert.ok(view(t).includes(UNREACHABLE));
  assert.deepEqual(plain(t.Key.get()), AI);
  api.down = false;
  await t.vaultLoad();
  assert.equal(t.VAULT.state, "none");
});

test("boot checks the sign-in again only in a tab that was signed in", async () => {
  const api = fakeApi();
  const fresh = loadUI(api);
  fresh.__t.Key.set(AI);
  await fresh.__t.cloudBoot();
  assert.equal(api.seen.length, 0, "a tab that never signed in asks GadgetCraft nothing");
  const c = loadUI(api), t = c.__t;
  await signIn(c);
  await serverVault(c, api, "A", { v: 1, ai: AI, speech: null });
  t.Key.set(AI);
  t.GC.me = null; t.vaultForget();
  api.seen.length = 0;
  await t.cloudBoot();
  await waitFor(() => t.VAULT.state === "locked");
  assert.deepEqual(api.seen.map(s => s.path), ["/v1/me", "/v1/vault"]);
  assert.equal(t.VAULT.state, "locked");
});

// Waits for background vault work (a save or load started without await).
async function settle(t) { for (let i = 0; i < 200 && t.VAULT.busy; i++) await new Promise(r => setTimeout(r, 5)); }

test("a plan check that re-reads the same account keeps the vault open", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  t.GC.me = null; t.GC.known = false;   // what a needs_plan reply from GadgetCraft credits does
  vm.runInContext("gcSetMe", c)({ email: "A@example.com", features: { vault: true } });
  assert.equal(t.VAULT.state, "open"); assert.ok(t.VAULT.key);
});

// ---------- final review fixes ----------
async function waitFor(fn) { for (let i = 0; i < 400 && !fn(); i++) await new Promise(r => setTimeout(r, 5)); return fn(); }

test("another tab switching accounts is noticed on a 409, and nothing is saved to the new account", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  await serverVault(c, api, "B", { v: 1, ai: null, speech: null }, "b's own pass 1");
  const bBlob = api.vaults.B.blob;
  api.who = "B";   // only the shared cookie changes; this tab hasn't re-read /v1/me
  t.Key.set({ provider: "anthropic", key: "changed" });
  await t.vaultSave();
  await settle(t);
  assert.equal(t.GC.me.email, "B@example.com", "the tab now knows who is signed in");
  assert.equal(t.VAULT.key, null); assert.notEqual(t.VAULT.state, "open");
  assert.equal(api.vaults.B.blob, bBlob);
});

test("setup re-checks who is signed in, so keys never go to an account the tab doesn't show", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  t.Key.set(AI);
  api.who = "B";
  await t.vaultSetup(PASS, PASS);
  await settle(t);
  assert.equal(api.puts("B").length, 0);
  assert.equal(t.GC.me.email, "B@example.com");
  assert.equal(t.VAULT.state, "none");
});

test("boot doesn't wait for GadgetCraft in an own-key tab", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  let release;
  const slow = api.fetch;
  vm.runInContext("fetch = globalThis.__slow", Object.assign(c, { __slow: (u, i) => new URL(u).pathname === "/v1/me" ? new Promise(r => { release = () => r(slow(u, i)); }) : slow(u, i) }));
  t.Key.set(AI); t.GC.me = null; t.vaultForget();
  const done = await Promise.race([t.cloudBoot().then(() => "booted"), new Promise(r => setTimeout(() => r("waited"), 300))]);
  assert.equal(done, "booted");
  assert.ok(c.SAMPLE, "the tab's own key is in use");
  release();
  assert.ok(await waitFor(() => t.GC.me && t.VAULT.state === "none"));
});

// ---------- deferred minors from the 4a final review ----------
const REPLACED = "Your saved keys were replaced on another device. Unlock them with that device's passphrase. The keys in this tab still work.";
const DELETED = "Your saved keys were deleted on another device. The keys in this tab still work.";
const NO_PLAN = "Your saved keys use GadgetCraft credits, but this account has no plan. Pick another provider under Your AI.";

test("M-1: a sign-in refresh during unlock doesn't make a correct unlock fail", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api, "A", { v: 1, ai: AI, speech: null });
  await signIn(c);
  assert.equal(t.VAULT.state, "locked");
  const unlocking = t.vaultUnlock(PASS);
  await t.vaultLoad();   // e.g. gcSetMe after a plan re-check, while the passphrase is still being worked on
  assert.equal(await unlocking, true);
  assert.equal(t.VAULT.state, "open");
  assert.deepEqual(plain(t.Key.get()), AI);
});

test("M-2: a vault replaced or deleted on another device says so", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  await serverVault(c, api, "A", { v: 1, ai: null, speech: null }, "another pass 9", 2);
  t.Key.set({ provider: "anthropic", key: "mine" });
  await t.vaultSave();
  assert.equal(t.VAULT.state, "locked");
  assert.equal(t.vaultNote(), REPLACED);
  assert.ok(view(t).includes(REPLACED.replace(/'/g, "'")));
  assert.deepEqual(plain(t.Key.get()), { provider: "anthropic", key: "mine" });

  const api2 = fakeApi(), c2 = loadUI(api2), t2 = c2.__t;
  await signIn(c2);
  t2.Key.set(AI);
  await t2.vaultSetup(PASS, PASS);
  delete api2.vaults.A;
  t2.Key.set({ provider: "anthropic", key: "mine" });
  await t2.vaultSave();
  assert.equal(t2.VAULT.state, "none");
  assert.equal(t2.vaultNote(), DELETED);
  assert.deepEqual(plain(t2.Key.get()), { provider: "anthropic", key: "mine" });
  assert.equal(api2.vaults.A, undefined, "nothing re-created");
});

test("M-3: a network blip during the 409 re-read keeps the vault unlocked", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await signIn(c);
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  const key = t.VAULT.key;
  const other = { v: 1, ai: { provider: "openrouter", key: "other", model: "m" }, speech: null };
  api.vaults.A = { ...api.vaults.A, blob: await t.vaultSeal(key, other), version: 2 };
  const real = c.fetch;
  c.fetch = async (url, init = {}) => {
    const r = await real(url, init);
    if (r.status === 409) api.down = true;   // the network drops right after the conflict
    return r;
  };
  t.Key.set({ provider: "anthropic", key: "mine" });
  await t.vaultSave();
  assert.equal(t.VAULT.state, "open");
  assert.equal(t.VAULT.key, key);
  assert.equal(t.vaultNote(), UNREACHABLE);
  api.down = false; c.fetch = real;
  t.Key.set({ provider: "anthropic", key: "mine2" });
  await t.vaultSave();
  assert.deepEqual(plain(t.Key.get()), other.ai);
  assert.equal(t.vaultNote(), CONFLICT);
});

test("M-4: late vault work redraws only the Your job tab", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  let renders = 0;
  c.render = () => { renders++; };
  c.view = "run";
  await signIn(c);
  t.Key.set(AI);
  await t.vaultSetup(PASS, PASS);
  t.vaultLock();
  await t.vaultDelete();
  assert.equal(renders, 0, "no redraw in the middle of an interview");
  c.view = "intake";
  await t.vaultLoad();
  assert.ok(renders > 0);
});

test("M-6: unlocking a vault that holds the GadgetCraft provider needs a plan", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  const speech = { provider: "groq", key: "k2" };
  await serverVault(c, api, "A", { v: 1, ai: { provider: "gadgetcraft" }, speech });
  await signIn(c);
  assert.equal(await t.vaultUnlock(PASS), true);
  assert.notEqual(t.Key.get() && t.Key.get().provider, "gadgetcraft");
  assert.deepEqual(plain(t.SpeechKey.get()), speech, "the speech key still applies");
  assert.equal(t.vaultNoteShown(), NO_PLAN);

  const api2 = fakeApi(), c2 = loadUI(api2), t2 = c2.__t;
  await serverVault(c2, api2, "A", { v: 1, ai: { provider: "gadgetcraft" }, speech: null });
  await signIn(c2);
  t2.GC.me.tier = "lite"; t2.GC.me.features.gadgetcraft_provider = true;
  assert.equal(await t2.vaultUnlock(PASS), true);
  assert.equal(t2.Key.get().provider, "gadgetcraft");
  assert.equal(t2.vaultNote(), "");
});

test("review: a needs_plan reply during a vault read doesn't leave the card stuck busy", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api, "A", { v: 1, ai: AI, speech: null });
  const me = { email: "A@example.com", tier: null, features: { vault: true } };
  vm.runInContext("gcSetMe", c)(me);   // starts a vault read
  const reading = t.vaultLoad();
  t.GC.me = null;                      // an AI call answered needs_plan meanwhile (cloud.js clears GC.me only)
  await reading;
  vm.runInContext("gcSetMe", c)(me);   // the card re-checks: same account
  await t.vaultLoad();
  assert.equal(t.VAULT.busy, false);
  assert.equal(t.VAULT.state, "locked");
});

test("review: a held-back GadgetCraft provider stays in the vault when another key is saved", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api, "A", { v: 1, ai: { provider: "gadgetcraft" }, speech: null });
  await signIn(c);
  assert.equal(await t.vaultUnlock(PASS), true);
  t.SpeechKey.set({ provider: "groq", key: "k2" });
  await t.vaultSave();
  const opened = await vm.runInContext("vaultOpen", c)(t.VAULT.key, api.vaults.A.blob);
  assert.deepEqual(plain(opened.ai), { provider: "gadgetcraft" });
  assert.deepEqual(plain(opened.speech), { provider: "groq", key: "k2" });
});

test("unlocking a vault that holds the GadgetCraft provider while the account's provider switch is off keeps it unused", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api, "A", { v: 1, ai: { provider: "gadgetcraft" }, speech: null });
  await signIn(c);
  t.GC.me.tier = "lite";   // a plan, but features.gadgetcraft_provider is not true
  assert.equal(await t.vaultUnlock(PASS), true);
  assert.notEqual(t.Key.get() && t.Key.get().provider, "gadgetcraft");
  assert.equal(t.vaultNoteShown(), "GadgetCraft credits aren't available right now.");
});

// ---- saved keys follow the GadgetCraft switch both ways ----
const SWITCH_OFF = "GadgetCraft credits aren't available right now.";
const GC_ON = { email: "A@example.com", tier: "lite", features: { vault: true, gadgetcraft_provider: true } };
// Unlocks a vault holding GadgetCraft while the tab already uses GadgetCraft; `me` changes what /v1/me said first.
async function unlockHeld(me = {}, view = "intake") {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api, "A", { v: 1, ai: { provider: "gadgetcraft" }, speech: null });
  await signIn(c);
  Object.assign(t.GC.me, me);
  t.Key.set({ provider: "gadgetcraft" }); c.SAMPLE = { send() {} }; c.CFG.aiName = "Claude"; c.view = view;
  assert.equal(await t.vaultUnlock(PASS), true);
  return { c, t };
}

test("unlocking with the switch off clears GadgetCraft already in use in this tab", async () => {
  const { c, t } = await unlockHeld({ tier: "lite" });   // a plan, but gadgetcraft_provider is not true
  assert.equal(t.Key.get(), null); assert.equal(c.SAMPLE, null); assert.equal(c.CFG.aiName, "the AI");
  assert.equal(t.vaultNoteShown(), SWITCH_OFF);
  assert.deepEqual(plain(t.VAULT.heldAi), { provider: "gadgetcraft" });
});

test("unlocking without a plan also clears GadgetCraft already in use", async () => {
  const { c, t } = await unlockHeld();
  assert.equal(t.Key.get(), null); assert.equal(c.SAMPLE, null);
  assert.equal(t.vaultNoteShown(), NO_PLAN);
});

test("an unlock outside the Your job tab leaves the running interview's key alone", async () => {
  const { c, t } = await unlockHeld({ tier: "lite" }, "interview");
  assert.equal(t.Key.get().provider, "gadgetcraft"); assert.ok(c.SAMPLE);
});

test("the held GadgetCraft choice is applied when the switch comes back on", async () => {
  const { c, t } = await unlockHeld({ tier: "lite" });
  vm.runInContext("gcSetMe", c)({ ...GC_ON });
  assert.equal(t.Key.get().provider, "gadgetcraft"); assert.ok(c.SAMPLE);
  assert.equal(t.VAULT.heldAi, null); assert.equal(t.vaultNote(), "");
});

test("the held choice is not applied over another key, while locked, mid-interview, or without a plan", async () => {
  let { c, t } = await unlockHeld({ tier: "lite" });
  t.Key.set(AI);
  vm.runInContext("gcSetMe", c)({ ...GC_ON });
  assert.deepEqual(plain(t.Key.get()), AI, "another key in use wins");

  ({ c, t } = await unlockHeld({ tier: "lite" }));
  t.vaultLock();
  vm.runInContext("gcSetMe", c)({ ...GC_ON });
  assert.equal(t.Key.get(), null, "locked");

  ({ c, t } = await unlockHeld({ tier: "lite" }));
  c.view = "interview";
  vm.runInContext("gcSetMe", c)({ ...GC_ON });
  assert.equal(t.Key.get(), null, "mid-interview");
  assert.deepEqual(plain(t.VAULT.heldAi), { provider: "gadgetcraft" });

  ({ c, t } = await unlockHeld({ tier: "lite" }));
  vm.runInContext("gcSetMe", c)({ ...GC_ON, tier: null });
  assert.equal(t.Key.get(), null, "no plan");
});

// ---- final review fixes ----
// A tab whose saved keys hold GadgetCraft back (switch off); /v1/me answers `me()` from now on.
async function heldTab(me) {
  const { c, t } = await unlockHeld({ tier: "lite" });
  const api = c.fetch;
  c.fetch = async (url, init) => new URL(url).pathname === "/v1/me"
    ? { status: 200, ok: true, json: async () => me() } : api(url, init);
  t.INTAKE.provider = "gadgetcraft";
  return { c, t };
}
const tick = () => new Promise(r => setTimeout(r, 20));

test("review I1: Check again on the off card re-reads /v1/me and applies the held choice once credits are back", async () => {
  let on = false;
  const { c, t } = await heldTab(() => on ? { ...GC_ON } : { ...GC_ON, features: { vault: true, gadgetcraft_provider: false } });
  t.GC.known = true;
  assert.match(view(t), /data-act="c-gc-recheck"[^>]*>Check again</);
  on = true;
  click(c, "c-gc-recheck");
  vm.runInContext("afterIntake", c)();   // what the redraw runs
  await tick();
  assert.equal(t.Key.get().provider, "gadgetcraft");
  assert.equal(t.VAULT.heldAi, null);
});

test("review I1: the no-plan card also offers Check again", () => {
  const { t } = { t: loadUI(fakeApi()).__t };
  t.INTAKE.provider = "gadgetcraft";
  t.GC.me = { email: "a@example.com", tier: null, features: { vault: true, gadgetcraft_provider: true } };
  assert.match(view(t), /data-act="c-gc-recheck"[^>]*>Check again</);
});

test("review I2: the held choice is not applied while the saved keys are locked but still held", async () => {
  const { c, t } = await unlockHeld({ tier: "lite" });
  t.VAULT.key = null;   // e.g. replaced on another device: the key goes, heldAi stays
  assert.ok(t.VAULT.heldAi);
  vm.runInContext("gcSetMe", c)({ ...GC_ON });
  assert.equal(t.Key.get(), null);
});

test("review M3: with credits off, a signed-in account with no plan sees not available, not Upgrade", () => {
  const t = loadUI(fakeApi()).__t;
  t.INTAKE.provider = "gadgetcraft";
  t.GC.me = { email: "a@example.com", tier: null, features: { vault: true, gadgetcraft_provider: false } };
  const h = view(t);
  assert.ok(h.includes(SWITCH_OFF));
  assert.ok(!/>Upgrade</.test(h));
});

test("review M1: choosing another key or Forget key drops the held GadgetCraft choice", async () => {
  let { c, t } = await unlockHeld({ tier: "lite" });
  click(c, "c-key-clear");
  assert.equal(t.VAULT.heldAi, null, "Forget key");
  vm.runInContext("gcSetMe", c)({ ...GC_ON });
  assert.equal(t.Key.get(), null);

  ({ c, t } = await unlockHeld({ tier: "lite" }));
  c.fetch = async (url, init) => new URL(url).hostname === "api.anthropic.com"
    ? { status: 200, ok: true, json: async () => ({ content: [{ type: "text", text: "{\"ok\":true}" }] }) } : c.__api(url, init);
  await t.checkKey(AI, "ok");
  assert.deepEqual(plain(t.Key.get()), AI);
  assert.equal(t.VAULT.heldAi, null, "a checked key replaces the held choice");
});

// ---- deferred minors from the switch review ----
const setNote = (c, s) => vm.runInContext("VAULT_NOTE = " + JSON.stringify(s), c);
const GC_OFF_ME = { ...GC_ON, features: { vault: true, gadgetcraft_provider: false } };

test("minor: Forget key clears the not-available and no-plan notes", async () => {
  let { c, t } = await unlockHeld({ tier: "lite" });
  assert.equal(t.vaultNoteShown(), SWITCH_OFF);
  click(c, "c-key-clear");
  assert.equal(t.vaultNoteShown(), "", "not available");

  ({ c, t } = await unlockHeld());
  assert.equal(t.vaultNoteShown(), NO_PLAN);
  click(c, "c-key-clear");
  assert.equal(t.vaultNoteShown(), "", "no plan");
});

test("minor: a key that passes its check clears the not-available note", async () => {
  const { c, t } = await unlockHeld({ tier: "lite" });
  c.fetch = async (url, init) => new URL(url).hostname === "api.anthropic.com"
    ? { status: 200, ok: true, json: async () => ({ content: [{ type: "text", text: "{\"ok\":true}" }] }) } : c.__api(url, init);
  await t.checkKey(AI, "ok");
  assert.equal(t.vaultNoteShown(), "");
});

test("minor: putting the held choice back into use keeps an unrelated note", async () => {
  const { c, t } = await unlockHeld({ tier: "lite" });
  setNote(c, UNREACHABLE);
  vm.runInContext("gcSetMe", c)({ ...GC_ON });
  assert.equal(t.Key.get().provider, "gadgetcraft");
  assert.equal(t.vaultNoteShown(), UNREACHABLE);
});

// Saved keys holding GadgetCraft, unlocked while credits are on, so GadgetCraft is in use.
async function unlockedOn() {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api, "A", { v: 1, ai: { provider: "gadgetcraft" }, speech: null });
  await signIn(c);
  Object.assign(t.GC.me, GC_ON);
  c.view = "intake";
  assert.equal(await t.vaultUnlock(PASS), true);
  assert.equal(t.Key.get().provider, "gadgetcraft");
  return { api, c, t };
}

test("minor: credits turning off while saved keys are unlocked hold the GadgetCraft choice, and a save keeps it", async () => {
  const { api, c, t } = await unlockedOn();
  vm.runInContext("gcSetMe", c)({ ...GC_OFF_ME });
  assert.equal(t.Key.get(), null);
  assert.deepEqual(plain(t.VAULT.heldAi), { provider: "gadgetcraft" });
  assert.equal(t.vaultNoteShown(), SWITCH_OFF);
  t.SpeechKey.set({ provider: "groq", key: "k2" });
  await t.vaultSave();
  const opened = await vm.runInContext("vaultOpen", c)(t.VAULT.key, api.vaults.A.blob);
  assert.deepEqual(plain(opened.ai), { provider: "gadgetcraft" });
  vm.runInContext("gcSetMe", c)({ ...GC_ON });
  assert.equal(t.Key.get().provider, "gadgetcraft", "back in use when credits return");
  assert.equal(t.VAULT.heldAi, null);
  assert.equal(t.vaultNoteShown(), "");
});

test("minor: credits turning off while saved keys are locked hold nothing", async () => {
  const { c, t } = await unlockedOn();
  t.vaultLock();
  vm.runInContext("gcSetMe", c)({ ...GC_OFF_ME });
  assert.equal(t.Key.get(), null);
  assert.equal(t.VAULT.heldAi, null);
  assert.equal(t.vaultNoteShown(), "");
});

test("review: a held choice's note follows the real reason (no plan beats a stale not-available)", async () => {
  let { c, t } = await unlockedOn();
  vm.runInContext("gcSetMe", c)({ ...GC_OFF_ME });
  assert.equal(t.vaultNoteShown(), SWITCH_OFF);
  vm.runInContext("gcSetMe", c)({ ...GC_ON, tier: null });   // credits back, plan gone
  assert.deepEqual(plain(t.VAULT.heldAi), { provider: "gadgetcraft" });
  assert.equal(t.vaultNoteShown(), NO_PLAN, "credits on, no plan");

  ({ c, t } = await unlockedOn());
  vm.runInContext("gcSetMe", c)({ ...GC_OFF_ME, tier: null });   // off and no plan: same wording as an unlock
  assert.equal(t.vaultNoteShown(), NO_PLAN, "off and no plan");

  ({ c, t } = await unlockedOn());
  vm.runInContext("gcSetMe", c)({ ...GC_OFF_ME });
  setNote(c, UNREACHABLE);
  vm.runInContext("gcSetMe", c)({ ...GC_ON, tier: null });
  assert.equal(t.vaultNoteShown(), UNREACHABLE, "an unrelated note stays");
});

// ---- polish: the last deferred minors ----
const STOP_BTN = /data-act="c-key-clear">Stop using GadgetCraft</;
const PLAN_ON = { tier: null, features: { vault: true, gadgetcraft_provider: true } };
const okFetch = c => { c.fetch = async (url, init) => new URL(url).hostname === "api.anthropic.com"
  ? { status: 200, ok: true, json: async () => ({ content: [{ type: "text", text: "{\"ok\":true}" }] }) } : c.__api(url, init); };

test("polish: credits turning off keep an unrelated Saved keys note", async () => {
  const { c, t } = await unlockedOn();
  setNote(c, UNREACHABLE);
  vm.runInContext("gcSetMe", c)({ ...GC_OFF_ME });
  assert.deepEqual(plain(t.VAULT.heldAi), { provider: "gadgetcraft" });
  assert.equal(t.vaultNote(), UNREACHABLE);
});

test("polish: a held GadgetCraft choice can be dropped with Stop using GadgetCraft", async () => {
  const { api, c, t } = await unlockedOn();
  vm.runInContext("gcSetMe", c)({ ...GC_OFF_ME });
  t.INTAKE.provider = "gadgetcraft";
  assert.equal(t.Key.get(), null);
  assert.match(view(t), STOP_BTN, "not available card");
  const before = api.puts().length;
  click(c, "c-key-clear");
  assert.equal(t.VAULT.heldAi, null);
  assert.equal(t.vaultNote(), "");
  assert.ok(await waitFor(() => api.puts().length > before && !t.VAULT.busy), "saved");
  const opened = await vm.runInContext("vaultOpen", c)(t.VAULT.key, api.vaults.A.blob);
  assert.equal(opened.ai, null);
});

test("polish: the no-plan card offers Stop using GadgetCraft only while a choice is held", async () => {
  const { t } = await unlockHeld(PLAN_ON);
  t.INTAKE.provider = "gadgetcraft";
  assert.equal(t.vaultNoteShown(), NO_PLAN);
  assert.match(view(t), STOP_BTN);
  t.VAULT.heldAi = null;
  assert.doesNotMatch(view(t), STOP_BTN);
});

test("polish: a key that passes its check clears the no-plan note", async () => {
  const { c, t } = await unlockHeld(PLAN_ON);
  assert.equal(t.vaultNoteShown(), NO_PLAN);
  okFetch(c);
  await t.checkKey(AI, "ok");
  assert.equal(t.vaultNoteShown(), "");
});

test("polish: credits turning off mid-interview keep the key and hold nothing", async () => {
  const { c, t } = await unlockedOn();
  c.view = "interview";
  vm.runInContext("gcSetMe", c)({ ...GC_OFF_ME });
  assert.equal(t.Key.get().provider, "gadgetcraft");
  assert.equal(t.VAULT.heldAi, null);
  assert.equal(t.vaultNote(), "");
});

test("review: no Stop button for a held choice once the saved keys are locked, replaced or deleted", async () => {
  const { c, t } = await unlockedOn();
  vm.runInContext("gcSetMe", c)({ ...GC_OFF_ME });
  t.INTAKE.provider = "gadgetcraft";
  assert.match(view(t), STOP_BTN, "unlocked: offered");
  Object.assign(t.VAULT, { key: null, state: "locked" });   // replaced on another device: the key goes, heldAi stays
  assert.ok(t.VAULT.heldAi);
  assert.doesNotMatch(view(t), STOP_BTN, "locked");
  Object.assign(t.VAULT, { row: null, state: "none" });      // deleted on another device
  assert.doesNotMatch(view(t), STOP_BTN, "deleted");
  vm.runInContext("gcSetMe", c)({ ...GC_ON, tier: null });   // the no-plan card too
  assert.doesNotMatch(view(t), STOP_BTN, "no-plan card");
});

// ---- minors2: the deferred minors from the polish review ----
test("minors2: Stop clicked while a delete of the saved keys fails is still saved", async () => {
  const { api, c, t } = await unlockedOn();
  vm.runInContext("gcSetMe", c)({ ...GC_OFF_ME });
  let release; const gate = new Promise(r => { release = r; });
  c.fetch = async (url, init = {}) => init.method === "DELETE" ? (await gate, { status: 500, ok: false, json: async () => ({}) }) : c.__api(url, init);
  const del = t.vaultDelete();
  assert.equal(t.VAULT.busy, true);
  const before = api.puts().length;
  click(c, "c-key-clear");
  assert.equal(t.VAULT.heldAi, null);
  release(); await del;
  assert.equal(t.VAULT.state, "open", "the failed delete leaves the saved keys unlocked");
  assert.ok(await waitFor(() => api.puts().length > before && !t.VAULT.busy), "the click's save ran after the delete");
  const opened = await vm.runInContext("vaultOpen", c)(t.VAULT.key, api.vaults.A.blob);
  assert.equal(opened.ai, null);
  assert.equal(t.vaultNote(), UNREACHABLE, "the failed delete still says so after the save");
});

const VAULT_NOTE_HTML = s => `id="c-vault-note">${s}<`;
test("minors2: a held choice keeps its reason after an unrelated note clears", async () => {
  let { c, t } = await unlockedOn();
  vm.runInContext("gcSetMe", c)({ ...GC_OFF_ME });
  setNote(c, UNREACHABLE);
  await t.vaultSave();   // a save that works clears "Couldn't reach GadgetCraft"
  assert.equal(t.vaultNote(), "");
  assert.ok(view(t).includes(VAULT_NOTE_HTML(SWITCH_OFF)), "not available");

  ({ c, t } = await unlockHeld(PLAN_ON));
  setNote(c, "");
  assert.ok(view(t).includes(VAULT_NOTE_HTML(NO_PLAN)), "no plan");
  t.VAULT.heldAi = null;
  assert.ok(view(t).includes(VAULT_NOTE_HTML("")), "nothing held, no note");
});

test("review: no held reason while another key is in use (a save writes that key over the held choice)", async () => {
  const { c, t } = await unlockHeld(PLAN_ON);
  t.Key.set(AI);
  setNote(c, "");
  assert.ok(t.VAULT.heldAi);
  assert.ok(view(t).includes(VAULT_NOTE_HTML("")));
});

test("minors2: a held choice can be dropped while the provider dropdown is not on GadgetCraft", async () => {
  const { c, t } = await unlockHeld(PLAN_ON);
  t.INTAKE.provider = "anthropic";
  assert.equal(t.Key.get(), null);
  assert.match(view(t), STOP_BTN, "offered on the Anthropic card");
  click(c, "c-key-clear");
  assert.equal(t.VAULT.heldAi, null);
  assert.ok(await waitFor(() => !t.VAULT.busy));
  t.VAULT.heldAi = { provider: "gadgetcraft" };
  t.Key.set(AI);
  assert.doesNotMatch(view(t), STOP_BTN, "another key in use: Forget key covers it");
  assert.match(view(t), />Forget key</);
});

// ---- minors3: the held reason is worked out when the card is drawn, never stored ----
// The saved keys hold GadgetCraft while this tab already uses an Anthropic key; `me` changes what /v1/me said first.
async function unlockHeldBesideKey(me = {}) {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  await serverVault(c, api, "A", { v: 1, ai: { provider: "gadgetcraft" }, speech: null });
  await signIn(c);
  Object.assign(t.GC.me, me);
  t.Key.set(AI); c.view = "intake";
  assert.equal(await t.vaultUnlock(PASS), true);
  return { c, t };
}

test("minors3: no stale held reason when the unlock finds another key already in use", async () => {
  let { t } = await unlockHeldBesideKey();   // no plan
  assert.equal(t.Key.get().provider, "anthropic", "the key in use stays");
  assert.ok(t.VAULT.heldAi);
  assert.ok(view(t).includes(VAULT_NOTE_HTML("")), "no plan: nothing to say, the Anthropic key is in use");

  ({ t } = await unlockHeldBesideKey({ tier: "lite" }));   // a plan, credits off
  assert.ok(t.VAULT.heldAi);
  assert.ok(view(t).includes(VAULT_NOTE_HTML("")), "credits off: nothing to say either");
});

test("minors3: the held reason drops once another key goes into use, and returns when it is cleared", async () => {
  const { c, t } = await unlockHeld();   // no plan, GadgetCraft dropped
  assert.ok(view(t).includes(VAULT_NOTE_HTML(NO_PLAN)));
  t.Key.set(AI);   // in use without the check (as an import or another tab would)
  assert.ok(view(t).includes(VAULT_NOTE_HTML("")), "another key in use");
  t.Key.clear();
  assert.ok(view(t).includes(VAULT_NOTE_HTML(NO_PLAN)), "back when nothing else is in use");
  setNote(c, UNREACHABLE);
  assert.ok(view(t).includes(VAULT_NOTE_HTML(UNREACHABLE)), "a one-off note still comes first");
});

test("minors3: an unlock that holds GadgetCraft replaces an earlier one-off note with the reason", async () => {
  const { c, t } = await unlockHeld();
  setNote(c, CONFLICT);
  vm.runInContext("vaultApply", c)({ v: 1, ai: { provider: "gadgetcraft" }, speech: null });   // as a conflict reload does
  assert.ok(view(t).includes(VAULT_NOTE_HTML(NO_PLAN)));
});

test("minors3: no plan beats credits off, on unlock and on the card", async () => {
  const { t } = await unlockHeld({ tier: null, features: { vault: true, gadgetcraft_provider: false } });
  assert.ok(view(t).includes(VAULT_NOTE_HTML(NO_PLAN)));
});

test("minors3: with the saved keys locked, no held reason and no Stop button on any card", async () => {
  const { c, t } = await unlockHeld(PLAN_ON);
  setNote(c, "");
  Object.assign(t.VAULT, { key: null, state: "locked" });   // heldAi stays, as after a replace on another device
  assert.ok(t.VAULT.heldAi);
  assert.ok(view(t).includes(VAULT_NOTE_HTML("")), "no held reason");
  t.INTAKE.provider = "anthropic";
  assert.doesNotMatch(view(t), STOP_BTN, "Anthropic card");
  t.INTAKE.provider = "gadgetcraft";
  assert.doesNotMatch(view(t), STOP_BTN, "GadgetCraft card");
});

test("review: a conflict reload that holds GadgetCraft beside a key in use keeps the conflict note", async () => {
  const { c, t } = await unlockHeldBesideKey();   // no plan, Anthropic in use
  setNote(c, CONFLICT);
  vm.runInContext("vaultApply", c)({ v: 1, ai: { provider: "gadgetcraft" }, speech: null });   // as vaultAdopt does after a 409
  assert.equal(t.Key.get().provider, "anthropic");
  assert.equal(t.vaultNoteShown(), CONFLICT, "nothing replaces it, so it stays");
});

test("review: a GadgetCraft key still in use after a mid-interview unlock keeps its held reason", async () => {
  const { c, t } = await unlockHeld({}, "interview");   // no plan; the running interview keeps the key
  assert.equal(t.Key.get().provider, "gadgetcraft");
  c.view = "intake";
  assert.equal(t.vaultNoteShown(), NO_PLAN);
  assert.ok(view(t).includes(VAULT_NOTE_HTML(NO_PLAN)));
});

// ---- keycheck: the held reason holds still while another key is checked ----
// Holds the Anthropic check open until release(ok) answers it: ok = the key works, else the check fails.
const gatedFetch = c => {
  let release;
  c.fetch = (url, init) => new URL(url).hostname !== "api.anthropic.com" ? c.__api(url, init)
    : new Promise(r => { release = ok => r(ok ? { status: 200, ok: true, json: async () => ({ content: [{ type: "text", text: "{\"ok\":true}" }] }) }
      : { status: 401, ok: false, json: async () => ({ error: { type: "authentication_error", message: "bad key" } }) }); });
  return ok => release(ok);
};

test("keycheck: the held reason stays while another key is checked, and after the check fails", async () => {
  const { c, t } = await unlockHeld();   // no plan: GadgetCraft held, nothing in use
  assert.ok(view(t).includes(VAULT_NOTE_HTML(NO_PLAN)));
  const release = gatedFetch(c);
  const p = t.checkKey(AI, "ok");
  assert.ok(view(t).includes(VAULT_NOTE_HTML(NO_PLAN)), "while the check runs");
  release(false); await p;
  assert.equal(t.Key.get(), null, "the failed key is not kept");
  assert.ok(view(t).includes(VAULT_NOTE_HTML(NO_PLAN)), "after it fails");
});

test("keycheck: a check that passes clears the held reason", async () => {
  const { c, t } = await unlockHeld();
  const release = gatedFetch(c);
  const p = t.checkKey(AI, "ok");
  release(true); await p;
  assert.equal(t.Key.get().provider, "anthropic");
  assert.equal(t.VAULT.heldAi, null);
  assert.equal(t.vaultNoteShown(), "");
});

test("keycheck: checking a key beside another key in use still shows no held reason", async () => {
  const { c, t } = await unlockHeldBesideKey();   // Anthropic already in use: nothing to say
  const release = gatedFetch(c);
  const p = t.checkKey({ provider: "anthropic", key: "test-not-a-key-2" }, "ok");
  assert.ok(view(t).includes(VAULT_NOTE_HTML("")), "while the check runs");
  release(false); await p;
  assert.ok(view(t).includes(VAULT_NOTE_HTML("")), "after it fails");
});

test("review: during a check the key card still shows the key in use before it, and Stop can't wipe the held choice", async () => {
  const { c, t } = await unlockHeld();   // no plan: GadgetCraft held, nothing in use
  const release = gatedFetch(c);
  t.INTAKE.provider = "anthropic";
  const p = t.checkKey(AI, "ok");
  const v = view(t);
  assert.match(v, /needed for the interview/, "the candidate isn't in use yet");
  assert.doesNotMatch(v, />Forget key</);
  assert.match(v, /data-act="c-key-clear" disabled>Stop using GadgetCraft</, "shown, but not while checking");
  click(c, "c-key-clear");
  assert.ok(t.VAULT.heldAi, "a click mid-check holds nothing back");
  release(false); await p;
  assert.ok(t.VAULT.heldAi);
  assert.ok(view(t).includes(VAULT_NOTE_HTML(NO_PLAN)));
});

test("review: a conflict reload during a check keeps its note", async () => {
  const { c, t } = await unlockHeld();
  const release = gatedFetch(c);
  const p = t.checkKey(AI, "ok");
  setNote(c, CONFLICT);
  vm.runInContext("vaultApply", c)({ v: 1, ai: { provider: "gadgetcraft" }, speech: null });
  release(true); await p;
  assert.equal(t.vaultNoteShown(), CONFLICT);
});

test("keycheck: a second check while one is running is ignored", async () => {
  const { c, t } = await unlockHeld();
  const release = gatedFetch(c);
  const first = t.checkKey(AI, "ok");
  await t.checkKey({ provider: "anthropic", key: "test-not-a-key-2" }, "ok");   // returns at once
  assert.ok(view(t).includes(VAULT_NOTE_HTML(NO_PLAN)), "the reason still judges by the key before the first check");
  release(true); await first;
  assert.equal(t.Key.get().key, AI.key, "the first check's key is the one kept");
});

test("the key check leaves room for a model that thinks first", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  vm.runInContext("cloudSend = async (p, o) => { globalThis.__probe = o; return '{\"ok\":true}'; }", c);
  await t.checkKey({ provider: "anthropic", key: "test-not-a-key" }, "ok");
  assert.ok(c.__probe.maxTokens >= 200, `maxTokens ${c.__probe.maxTokens}`);
});

test("a key whose check reply is cut off still works: it is saved", async () => {
  const api = fakeApi(), c = loadUI(api), t = c.__t;
  vm.runInContext("cloudSend = async () => { throw {code: 'truncated', text: ''}; }", c);
  await t.checkKey({ provider: "anthropic", key: "test-not-a-key" }, "Key works.");
  assert.equal(t.Key.get().key, "test-not-a-key");
  assert.equal(c.el("c-key-note").textContent, "Key works.");
});
