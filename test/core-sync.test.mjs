// core.js's cloud-build Store tells the sync engine about saves and deletes (and the self-hosted build is untouched).
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";

const src = f => fs.readFileSync(new URL("../public/" + f, import.meta.url), "utf8");
function load({ cloud = true, putOk = true, withSync = true } = {}) {
  const calls = [];
  const ctx = { console, JSON, Object, Array, Math, Date, String, Number, Promise, setTimeout, clearTimeout, calls,
    window: {}, document: {}, navigator: {}, localStorage: { getItem: () => null, setItem() {} }, fetch: async () => ({ ok: true }),
    Local: { raw: id => (id === "same" ? JSON.stringify({ a: 1 }) : null), put: (id) => { calls.push("put:" + id); return putOk; }, drop: (id) => calls.push("drop:" + id) } };
  if (withSync) Object.assign(ctx, { syncOnSave: (id, changed) => calls.push("syncSave:" + id + ":" + changed), syncOnDel: id => calls.push("syncDel:" + id) });
  vm.createContext(ctx);
  vm.runInContext(src("data.js") + "\n" + src("core.js") + `\n;CFG.mode = ${cloud ? '"cloud"' : '"self"'}; globalThis.__s = Store;`, ctx);
  return ctx;
}

test("cloud Store.save tells sync after a kept save, and Store.del after a delete", async () => {
  const c = load();
  assert.equal(await c.__s.save("s_1", { id: "s_1" }), true);
  await c.__s.del("s_1");
  assert.deepEqual(c.calls, ["put:s_1", "syncSave:s_1:true", "drop:s_1", "syncDel:s_1"]);
});

test("a save the browser couldn't keep is not synced", async () => {
  const c = load({ putOk: false });
  assert.equal(await c.__s.save("s_1", { id: "s_1" }), false);
  assert.deepEqual(c.calls, ["put:s_1"]);
});

test("without sync.js loaded, the cloud Store still works", async () => {
  const c = load({ withSync: false });
  assert.equal(await c.__s.save("s_1", { id: "s_1" }), true);
  await c.__s.del("s_1");
  assert.deepEqual(c.calls, ["put:s_1", "drop:s_1"]);
});

test("review I2: Store.save tells sync whether the stored copy changed", async () => {
  const c = load();
  await c.__s.save("same", { a: 1 });
  await c.__s.save("same", { a: 2 });
  assert.deepEqual(c.calls, ["put:same", "syncSave:same:false", "put:same", "syncSave:same:true"]);
});
