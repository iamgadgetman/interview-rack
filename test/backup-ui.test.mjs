// Backup card glue: escaping of imported values that reach markup, and the import refresh (final-review fixes).
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";

const src = f => fs.readFileSync(new URL("../public/" + f, import.meta.url), "utf8");
const base = () => ({ console, JSON, Object, Array, Math, Date, String, Number, Promise, setTimeout, clearTimeout,
  esc: s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])) });

test("leds() never emits markup from its argument", () => {
  const ctx = base(); vm.createContext(ctx);
  vm.runInContext(src("ui.js") + "\n;globalThis.__u = {leds};", ctx);
  const out = ctx.__u.leds('"><img src=x onerror=1>');
  assert.ok(!out.includes("<img"), out);
  assert.match(ctx.__u.leds(4), /class="leds s4" title="4 of 5"/);
});

test("import refresh reloads the store and re-applies the job before rendering", async () => {
  const calls = [];
  const ctx = { ...base(), document: { addEventListener() {} }, window: { addEventListener() {} }, TTS: { load() {} },
    fetch: () => Promise.reject(new Error("offline")), CLOUD: () => true, Local: { remember: () => true }, cloudBoot: async () => {}, CFG: {}, HIST: [],
    DEFAULTS: { name: "" }, PackCheck: { checkJob: v => v }, builtinIds: () => ({}),
    Store: { save: async id => calls.push("save:" + id), loadAll: async () => calls.push("loadAll") },
    applyJob: () => calls.push("applyJob"), render: () => calls.push("render"), banner: m => calls.push("banner"),
    planImport: (h, f, c, b, opts) => { calls.push("opts:" + Object.keys(opts).sort().join(",")); return { saves: [["settings", {}]], summary: {} }; },
    importSummaryText: () => "ok", document_: null };
  ctx.document.querySelectorAll = () => [];
  vm.createContext(ctx);
  vm.runInContext("let BK_PENDING = null;\n" + src("main.js") + "\n;globalThis.__m = {bkApply, setPending: v => { BK_PENDING = v; }};", ctx);
  ctx.__m.setPending({ parts: {} });
  await ctx.__m.bkApply({ disabled: false });
  assert.deepStrictEqual(calls.slice(calls.indexOf("opts:checkPack,defaults")), ["opts:checkPack,defaults", "save:settings", "loadAll", "applyJob", "render", "banner"]);
});

// Deferred minors from the step 3 review: M-1 save failures, M-3 huge files, M-4 tab-only warning, M-7 keys.
function memStore(failSet = false) {
  const m = new Map();
  return { get length() { return m.size; }, key: i => [...m.keys()][i] ?? null, getItem: k => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { if (failSet) throw new Error("QuotaExceededError"); m.set(k, String(v)); }, removeItem: k => m.delete(k) };
}
function cardCtx({ cloud = true, remember = false, pending = null } = {}) {
  const ctx = { ...base(), CLOUD: () => cloud, Local: { remember: () => remember }, HIST: [] };
  vm.createContext(ctx);
  vm.runInContext(src("backup.js") + "\n" + src("ui.js") + "\n;globalThis.__c = {backupCard, setPending: v => { BK_PENDING = v; }};", ctx);
  if (pending) ctx.__c.setPending(pending);
  return ctx.__c;
}
const pendingFile = n => ({ app: "interview-rack", version: 1, exported: "2026-12-08T00:00:00.000Z", build: "cloud",
  parts: { interviews: Array.from({ length: n }, (_, i) => ({ id: "s_" + i, ts: 1700000000000 + i, groups: [] })) } });

test("M-3: the import preview copes with a file of 300,000 interviews", () => {
  const c = cardCtx({ pending: pendingFile(300000) });
  const html = c.backupCard();
  assert.match(html, /300000 in the file/);
});

test("M-4: the import preview warns when Remember on this device is off", () => {
  assert.match(cardCtx({ pending: pendingFile(1) }).backupCard(), /lasts only until you close this tab/);
  assert.doesNotMatch(cardCtx({ remember: true, pending: pendingFile(1) }).backupCard(), /until you close this tab/);
  assert.doesNotMatch(cardCtx({ cloud: false, pending: pendingFile(1) }).backupCard(), /until you close this tab/);
});

function applyCtx({ cloud = true, remember = false, saveResult = () => true } = {}) {
  const msgs = [];
  const ctx = { ...base(), document: { addEventListener() {}, querySelectorAll: () => [] }, window: { addEventListener() {} }, TTS: { load() {} },
    fetch: () => Promise.reject(new Error("offline")), CLOUD: () => cloud, Local: { remember: () => remember }, cloudBoot: async () => {}, CFG: {}, HIST: [],
    DEFAULTS: { name: "" }, PackCheck: { checkJob: v => v }, builtinIds: () => ({}),
    Store: { save: async id => saveResult(id), loadAll: async () => {} }, applyJob() {}, render() {}, banner: m => msgs.push(m),
    planImport: () => ({ saves: [["settings", {}], ["s_1", {}], ["s_2", {}]], summary: {} }), importSummaryText: () => "Added 2 interviews." };
  vm.createContext(ctx);
  vm.runInContext("let BK_PENDING = null;\n" + src("main.js") + "\n;globalThis.__m = {bkApply, setPending: v => { BK_PENDING = v; }};", ctx);
  ctx.__m.setPending({ parts: {} });
  return { run: () => ctx.__m.bkApply({ disabled: false }), msgs };
}

test("M-4: the import summary warns when Remember on this device is off", async () => {
  const a = applyCtx(); await a.run();
  assert.match(a.msgs.at(-1), /^Added 2 interviews\. .*until you close this tab/);
  const b = applyCtx({ remember: true }); await b.run();
  assert.strictEqual(b.msgs.at(-1), "Added 2 interviews.");
});

test("M-1: a failed save during import is reported, not replaced by the success summary", async () => {
  const a = applyCtx({ remember: true, saveResult: id => id !== "s_2" }); await a.run();
  assert.match(a.msgs.at(-1), /1 of 3 items could not be saved/);
  const b = applyCtx({ remember: true }); await b.run();
  assert.doesNotMatch(b.msgs.at(-1), /could not be saved/);
});

test("M-1: Local.put reports a storage failure", () => {
  const load = (ss, ls, remember) => {
    const ctx = { sessionStorage: ss, localStorage: ls, CFG: {}, JOBS: [], banner() {}, document: { addEventListener() {} }, fetch, FormData, Blob, JSON, String, Object, console };
    vm.createContext(ctx);
    vm.runInContext(src("cloud.js") + "\n;globalThis.__l = Local;", ctx);
    if (remember) ctx.localStorage.setItem("irack:remember", "1");
    return ctx.__l;
  };
  assert.strictEqual(load(memStore(), memStore(), false).put("settings", {}), true);
  assert.strictEqual(load(memStore(true), memStore(), false).put("settings", {}), false);
  const ls = memStore(); const l = load(memStore(), ls, true); ls.setItem = () => { throw new Error("full"); };
  assert.strictEqual(l.put("settings", {}), false);
});

test("M-7: an export never carries a key, even if one ended up in the settings", () => {
  const ctx = { ...base(), document: { addEventListener() {} }, window: { addEventListener() {} }, TTS: { load() {} },
    fetch: () => Promise.reject(new Error("offline")), cloudBoot: async () => {}, CFG: {}, CLOUD: () => true,
    HIST: [{ id: "s_1", ts: 1, groups: [] }], POOL: { excluded: [], starred: [], custom: [] }, RESUME: "resume text",
    SCEN: { company: "Acme" }, INTAKE: { listing: "job" }, JOBS: [{ id: "custom-1", title: "Pack" }], INSPO: [],
    DEFAULTS: { name: "", rate: 1 }, S: { name: "Dana", rate: 1, bank: true, key: "sk-SENTINEL-1", sttkey: "SENTINEL-2", apiKey: "SENTINEL-3" } };
  vm.createContext(ctx);
  vm.runInContext(src("backup.js") + "\n" + src("main.js") + "\n;globalThis.__k = JSON.stringify(buildBackup(collectBackupState(), BACKUP_PARTS, 'cloud'));", ctx);
  assert.doesNotMatch(ctx.__k, /SENTINEL/);
  assert.match(ctx.__k, /"name":"Dana"/);
  assert.match(ctx.__k, /"bank":true/);
});

test("M-1: Store.save resolves false when the self-hosted server refuses, true when it saves", async () => {
  const load = ok => {
    const ctx = { ...base(), localStorage: memStore(), CLOUD: () => false, banner() {}, navigator: {}, speechSynthesis: { getVoices: () => [], addEventListener() {} }, document: { addEventListener() {}, querySelector: () => null },
      window: { addEventListener() {} }, fetch: async () => ({ ok, status: ok ? 200 : 500 }) };
    vm.createContext(ctx);
    vm.runInContext(src("data.js") + "\n" + src("core.js") + "\n;globalThis.__s = Store;", ctx);
    return ctx.__s;
  };
  assert.strictEqual(await load(true).save("settings", {}), true);
  assert.strictEqual(await load(false).save("settings", {}), false);
});
