"use strict";
// Pack validation (public/pack.js), shared by the server and packs generated in the browser.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { checkJob } = require("../public/pack.js");

const BUILTINS = { sections: { beh: "Behavioral", bgp: "BGP" }, personas: ["dana", "marcus"], questions: ["b1", "b2"] };
const example = () => JSON.parse(fs.readFileSync(path.join(__dirname, "..", "jobs", "example-campus-network-engineer.json"), "utf8"));
const rejects = (mutate, pattern) => { const j = example(); mutate(j); assert.throws(() => checkJob(j, BUILTINS), pattern); };

test("the example pack is valid and normalised", () => {
  const j = checkJob(example(), BUILTINS);
  assert.equal(j.id, "example-campus-ne");
  assert.equal(j.personas[0].voiceIdx, 1);
  assert.equal(j.questions.length, 5);
  assert.deepEqual(j.screenSections, ["ex_fit", "beh"]);
});

test("unknown default and screen sections are dropped, not fatal", () => {
  const j = example(); j.defaultSections = ["ex_wifi", "nope"]; j.screenSections = ["nope"];
  const out = checkJob(j, BUILTINS);
  assert.deepEqual(out.defaultSections, ["ex_wifi"]);
  assert.deepEqual(out.screenSections, []);
});

test("optional persona voice settings get defaults", () => {
  const j = example(); delete j.personas[0].voiceIdx; delete j.personas[0].pitch;
  const p = checkJob(j, BUILTINS).personas[0];
  assert.equal(p.voiceIdx, 0); assert.equal(p.pitch, 1);
});

test("structural errors are rejected with a useful message", () => {
  assert.throws(() => checkJob(null, BUILTINS), /not a JSON object/);
  rejects(j => { j.id = "has spaces"; }, /id must match/);
  rejects(j => { delete j.listing; }, /listing missing/);
  rejects(j => { j.listing.company = " "; }, /listing.company/);
  rejects(j => { j.listing.required = "one string"; }, /listing.required must be a list/);
  rejects(j => { delete j.title; }, /title must be/);
});

test("ids may not clash with built-ins or each other", () => {
  rejects(j => { j.personas[0].id = "dana"; }, /clashes with built-in persona/);
  rejects(j => { j.sections[0].id = "bgp"; }, /clashes with built-in section/);
  rejects(j => { j.questions[0][0] = "b1"; }, /invalid or duplicated/);
  rejects(j => { j.questions[1][0] = j.questions[0][0]; }, /invalid or duplicated/);
  rejects(j => { j.sections[0].id = "Upper"; }, /sections\[0\].id/);
});

test("questions must use known sections and difficulty 1-3", () => {
  rejects(j => { j.questions[0][1] = "nowhere"; }, /unknown section nowhere/);
  rejects(j => { j.questions[0][2] = 4; }, /difficulty must be 1, 2 or 3/);
  rejects(j => { j.questions[0] = ["x1", "ex_wifi", 2, "q"]; }, /must be \[id, section/);
  // A built-in section is a valid target for a pack question.
  const j = example(); j.questions[0][1] = "bgp"; assert.equal(checkJob(j, BUILTINS).questions[0][1], "bgp");
});

test("screenPersona must name a pack or built-in persona", () => {
  rejects(j => { j.screenPersona = "ghost"; }, /screenPersona ghost/);
  const j = example(); j.screenPersona = "marcus"; assert.equal(checkJob(j, BUILTINS).screenPersona, "marcus");
});
