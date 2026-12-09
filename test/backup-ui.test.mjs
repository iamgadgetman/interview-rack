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
    fetch: () => Promise.reject(new Error("offline")), CLOUD: () => true, cloudBoot: async () => {}, CFG: {}, HIST: [],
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
