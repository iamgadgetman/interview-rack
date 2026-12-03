/* Job pack validation, shared by the Node server, the browser (packs generated from a listing) and the tests.
   Plain script in the browser (sets window.PackCheck); CommonJS module in Node. */
(function (root) {
  "use strict";
  const ID = /^[A-Za-z0-9_-]{1,64}$/;
  const SEC_ID = /^[a-z0-9_]{1,32}$/;

  // builtins: {sections: {id: name}, personas: [id], questions: [id]}. Pack ids may not reuse them.
  function checkJob(j, builtins) {
    const b = builtins || {};
    const SECTION_NAMES = b.sections || {}, PERSONA_IDS = new Set(b.personas || []), QUESTION_IDS = new Set(b.questions || []);
    const bad = m => { throw new Error(m); };
    const str = (v, what, optional) => (v === undefined && optional) ? "" : (typeof v === "string" && v.trim()) ? v : bad(what + " must be a non-empty string");
    const strs = (v, what) => Array.isArray(v) && v.every(x => typeof x === "string") ? v : bad(what + " must be a list of strings");
    if (!j || typeof j !== "object") bad("not a JSON object");
    if (typeof j.id !== "string" || !ID.test(j.id)) bad("id must match " + ID);
    const l = j.listing || bad("listing missing");
    const listing = {company: str(l.company, "listing.company"), role: str(l.role, "listing.role"), location: str(l.location, "listing.location", true),
      terms: str(l.terms, "listing.terms", true), summary: str(l.summary, "listing.summary", true), benefits: str(l.benefits, "listing.benefits", true),
      responsibilities: strs(l.responsibilities || [], "listing.responsibilities"), required: strs(l.required || [], "listing.required"), preferred: strs(l.preferred || [], "listing.preferred")};
    const personas = (j.personas || []).map((p, i) => {
      const w = `personas[${i}]`;
      if (!p || typeof p.id !== "string" || !SEC_ID.test(p.id)) bad(w + ".id is missing or invalid");
      if (PERSONA_IDS.has(p.id)) bad(w + ".id clashes with built-in persona " + p.id);
      const num = (v, d) => v === undefined ? d : Number.isFinite(v) ? v : bad(w + " has a non-numeric voice setting");
      return {id: p.id, name: str(p.name, w + ".name"), first: str(p.first, w + ".first"), role: str(p.role, w + ".role"), blurb: str(p.blurb, w + ".blurb", true),
        style: str(p.style, w + ".style"), greet: str(p.greet, w + ".greet"), voiceIdx: num(p.voiceIdx, 0), pitch: num(p.pitch, 1), rate: num(p.rate, 1)};
    });
    const sections = (j.sections || []).map((s, i) => {
      if (!s || typeof s.id !== "string" || !SEC_ID.test(s.id)) bad(`sections[${i}].id is missing or invalid`);
      if (SECTION_NAMES[s.id]) bad(`sections[${i}].id clashes with built-in section ${s.id}`);
      return {id: s.id, name: str(s.name, `sections[${i}].name`), desc: str(s.desc, `sections[${i}].desc`, true)};
    });
    const secIds = new Set(sections.map(s => s.id).concat(Object.keys(SECTION_NAMES)));
    const qids = new Set();
    const questions = (j.questions || []).map((q, i) => {
      const w = `questions[${i}]`;
      if (!Array.isArray(q) || q.length !== 5) bad(w + " must be [id, section, difficulty, question, key points]");
      const [id, s, d, text, k] = q;
      if (typeof id !== "string" || !ID.test(id) || QUESTION_IDS.has(id) || qids.has(id)) bad(w + " id is invalid or duplicated");
      if (!secIds.has(s)) bad(w + " uses unknown section " + s);
      if (![1, 2, 3].includes(d)) bad(w + " difficulty must be 1, 2 or 3");
      qids.add(id);
      return [id, s, d, str(text, w + " question"), typeof k === "string" ? k : ""];
    });
    const defaultSections = strs(j.defaultSections || [], "defaultSections").filter(s => secIds.has(s));
    const screenSections = strs(j.screenSections || [], "screenSections").filter(s => secIds.has(s));
    const screenPersona = str(j.screenPersona, "screenPersona", true);
    if (screenPersona && !PERSONA_IDS.has(screenPersona) && !personas.some(p => p.id === screenPersona)) bad("screenPersona " + screenPersona + " is not a known persona");
    return {id: j.id, title: str(j.title, "title"), source: str(j.source, "source", true), status: str(j.status, "status", true),
      listing, personas, sections, questions, defaultSections, screenPersona, screenSections};
  }

  const api = {checkJob, ID, SEC_ID};
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PackCheck = api;
})(typeof self !== "undefined" ? self : this);
