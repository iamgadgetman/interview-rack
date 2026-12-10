// Saved keys (cloud build, GadgetCraft accounts): passphrase crypto.
// PBKDF2-SHA256 turns the passphrase into a non-extractable AES-GCM key that
// lives only in this tab. GadgetCraft stores the sealed blob and the salt and
// can't read either. Pure WebCrypto, no DOM; cloud.js does the rest.

const VAULT_KDF = "pbkdf2-sha256:600000";
const VAULT_ROUNDS = 600000;
const VAULT_AAD = "irack-vault-v1";
const VAULT_MIN_PASS = 10;

function b64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

function unb64(s) {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function vaultSalt() {
  return crypto.getRandomValues(new Uint8Array(16));
}

async function vaultDerive(pass, salt) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pass), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: VAULT_ROUNDS },
    base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

// base64 of iv(12) || ciphertext. A fresh IV every time.
async function vaultSeal(key, obj, aad = VAULT_AAD) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(aad) },
    key, new TextEncoder().encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv); out.set(ct, 12);
  return b64(out);
}

// Any failure (wrong passphrase, wrong AAD, damaged blob) reads as a wrong passphrase.
async function vaultOpen(key, blob, aad = VAULT_AAD) {
  try {
    const bytes = unb64(blob);
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: new TextEncoder().encode(aad) },
      key, bytes.slice(12));
    return JSON.parse(new TextDecoder().decode(pt));
  } catch {
    throw { code: "bad_passphrase" };
  }
}

function vaultPassCheck(p1, p2) {
  if (String(p1 || "").length < VAULT_MIN_PASS) return "Use at least 10 characters.";
  if (p1 !== p2) return "The two passphrases don't match.";
  return "";
}
