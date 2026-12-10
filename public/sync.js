// Synced history (cloud build, GadgetCraft accounts): pure logic.
// Each item (every saved interview, plus one "profile" with settings, question
// pool, resume and job) is encrypted with the saved-keys vault's key, with the
// item id as AAD, so GadgetCraft can't read it or swap one item for another.
// No DOM and no app state; cloud.js does the requests and the wiring.

const SYNC_PROFILE_DOCS = ["settings", "pool", "resume", "scenario", "intake", "pack"];   // a save of any of these changes the profile
const SYNC_PROFILE_PARTS = ["settings", "pool", "resume", "job"];

const syncIdOk = id => id === "profile" || (typeof id === "string" && BACKUP_ID.test(id));
const syncSeal = (key, id, obj) => vaultSeal(key, obj, id);
const syncOpen = (key, id, blob) => vaultOpen(key, blob, id);

// base64 SHA-256 of the vault salt's bytes; GadgetCraft refuses writes whose tag isn't the current vault's.
async function syncTag(saltB64) {
  return b64(new Uint8Array(await crypto.subtle.digest("SHA-256", unb64(saltB64))));
}

// The profile item from collectBackupState()'s shape. Settings keep only known fields, so a key never leaves.
function buildProfile(state, savedAt, defaults) {
  const st = {...state};
  if (defaults && isObj(st.settings)) st.settings = Object.fromEntries(Object.entries(st.settings).filter(([k]) => k in defaults || k === "bank"));
  return {v: 1, saved_at: savedAt, ...buildBackup(st, SYNC_PROFILE_PARTS, "cloud").parts};
}

// Local docs to write for a downloaded profile, checked the way an imported backup file is.
function profileSaves(profile, opts) {
  const parts = {};
  for (const p of SYNC_PROFILE_PARTS) if (profile && profile[p] !== undefined) parts[p] = profile[p];
  return planImport([], {parts}, SYNC_PROFILE_PARTS, "cloud", opts).saves;
}

// What an unlock with sync on does. Deleted-id records come first; interviews follow the import rule
// (new ids added, more feedback wins); the profile is latest-save-wins, except that a browser that
// has never synced takes the account's. Items that couldn't be decrypted are left alone on both sides.
function planSyncMerge({local, items, bad, gone, profile, profileTs, seen}) {
  const goneBy = new Map((gone || []).map(g => [g.id, g.reason]));
  const badSet = new Set(bad || []);
  const localById = new Map((local || []).map(x => [x.id, x]));
  const drops = (local || []).filter(x => goneBy.get(x.id) === "deleted").map(x => x.id);
  const kept = (local || []).filter(x => !goneBy.has(x.id) || goneBy.get(x.id) === "trimmed");
  const serverItems = (items || []).filter(x => !goneBy.has(x.id));
  const {saves, summary} = planImport(kept, {parts: {interviews: serverItems.map(x => x.obj)}}, ["interviews"], "cloud");
  const onServer = new Map(serverItems.map(x => [x.id, x.obj]));
  const uploads = [];
  for (const [id, se] of localById) {
    if (goneBy.has(id) || badSet.has(id)) continue;
    const theirs = onServer.get(id);
    if (!theirs || feedbackScore(se) > feedbackScore(theirs)) uploads.push(id);
  }
  const ts = Number(profileTs) || 0, theirsAt = profile ? Number(profile.saved_at) || 0 : 0;
  const takeProfile = !!profile && (!seen || theirsAt > ts);
  const uploadProfile = !takeProfile && (!profile || ts > theirsAt);
  uploads.sort((a, b) => (Number(localById.get(a).ts) || 0) - (Number(localById.get(b).ts) || 0));   // oldest first, so trimming removes the oldest
  return {drops, saves, uploads, takeProfile, uploadProfile,
    summary: {added: summary.added, replacedCopies: summary.replacedCopies, removed: drops.length, bad: badSet.size + summary.skippedBad}};
}

// The pending list: one entry per id, the latest operation wins.
function pendingAdd(list, op, id) {
  return (list || []).filter(e => e.id !== id).concat({op, id});
}
