// Saved keys: passphrase crypto (public/vault.js, WebCrypto only, no DOM).
import test from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";

function load() {
  const ctx = { crypto: globalThis.crypto, TextEncoder, TextDecoder, Uint8Array, JSON, String, btoa, atob };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL("../public/vault.js", import.meta.url), "utf8") +
    "\n;globalThis.__t = {VAULT_KDF, VAULT_ROUNDS, VAULT_AAD, VAULT_MIN_PASS, b64, unb64, vaultSalt, vaultDerive, vaultSeal, vaultOpen, vaultPassCheck};", ctx);
  return ctx.__t;
}
const V = load();
const plain = v => JSON.parse(JSON.stringify(v));
const VAULT = { v: 1, ai: { provider: "anthropic", key: "test-not-a-key" }, speech: null };

test("constants match the design", () => {
  assert.strictEqual(V.VAULT_KDF, "pbkdf2-sha256:600000");
  assert.strictEqual(V.VAULT_ROUNDS, 600000);
  assert.strictEqual(V.VAULT_AAD, "irack-vault-v1");
  assert.strictEqual(V.VAULT_MIN_PASS, 10);
});

test("seal then open round-trips the vault object", async () => {
  const salt = V.vaultSalt();
  const key = await V.vaultDerive("correct horse 1", salt);
  const blob = await V.vaultSeal(key, VAULT);
  assert.strictEqual(typeof blob, "string");
  const again = await V.vaultDerive("correct horse 1", V.unb64(V.b64(salt)));
  assert.deepStrictEqual(plain(await V.vaultOpen(again, blob)), VAULT);
});

test("a wrong passphrase throws bad_passphrase", async () => {
  const salt = V.vaultSalt();
  const blob = await V.vaultSeal(await V.vaultDerive("correct horse 1", salt), VAULT);
  const wrong = await V.vaultDerive("correct horse 2", salt);
  await assert.rejects(() => V.vaultOpen(wrong, blob), e => e.code === "bad_passphrase");
  const right = await V.vaultDerive("correct horse 1", salt);
  await assert.rejects(() => V.vaultOpen(right, "!!!not base64"), e => e.code === "bad_passphrase");
  await assert.rejects(() => V.vaultOpen(right, "QUJD"), e => e.code === "bad_passphrase");
});

test("a different AAD fails to open", async () => {
  const key = await V.vaultDerive("correct horse 1", V.vaultSalt());
  const blob = await V.vaultSeal(key, VAULT, "s_a");
  assert.deepStrictEqual(plain(await V.vaultOpen(key, blob, "s_a")), VAULT);
  await assert.rejects(() => V.vaultOpen(key, blob, "s_b"), e => e.code === "bad_passphrase");
  await assert.rejects(() => V.vaultOpen(key, blob), e => e.code === "bad_passphrase");
});

test("each seal uses a fresh IV", async () => {
  const key = await V.vaultDerive("correct horse 1", V.vaultSalt());
  const a = await V.vaultSeal(key, VAULT), b = await V.vaultSeal(key, VAULT);
  assert.notStrictEqual(a.slice(0, 16), b.slice(0, 16));
  assert.strictEqual(V.unb64(a).length, 12 + JSON.stringify(VAULT).length + 16);
});

test("the derived key is non-extractable AES-GCM", async () => {
  const key = await V.vaultDerive("correct horse 1", V.vaultSalt());
  assert.strictEqual(key.extractable, false);
  assert.strictEqual(key.algorithm.name, "AES-GCM");
  assert.strictEqual(key.algorithm.length, 256);
  assert.deepStrictEqual([...key.usages].sort(), ["decrypt", "encrypt"]);
});

test("vaultSalt is 16 bytes and b64/unb64 round-trip", () => {
  const s = V.vaultSalt();
  assert.strictEqual(s.length, 16);
  assert.notStrictEqual(V.b64(s), V.b64(V.vaultSalt()));
  const bytes = new Uint8Array([0, 1, 2, 250, 255, 128]);
  assert.deepStrictEqual([...V.unb64(V.b64(bytes))], [...bytes]);
  assert.strictEqual(V.b64(new Uint8Array(16).fill(7)), "BwcHBwcHBwcHBwcHBwcHBw==");
});

test("passphrase rules", () => {
  assert.strictEqual(V.vaultPassCheck("short", "short"), "Use at least 10 characters.");
  assert.strictEqual(V.vaultPassCheck("abcdefghij", "abcdefghik"), "The two passphrases don't match.");
  assert.strictEqual(V.vaultPassCheck("abcdefghij", "abcdefghij"), "");
});

test("the blob never contains the plaintext key", async () => {
  const key = await V.vaultDerive("correct horse 1", V.vaultSalt());
  const blob = await V.vaultSeal(key, VAULT);
  assert.ok(!blob.includes("test-not-a-key"));
  assert.ok(!blob.includes(btoa("test-not-a-key").slice(0, 12)));
  assert.ok(!atob(blob).includes("test-not-a-key"));
});
