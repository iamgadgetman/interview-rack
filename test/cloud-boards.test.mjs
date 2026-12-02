// Job-board normalisers (cloud/boards.js) and HTML/JSON-LD text extraction (cloud/text.js).
// Fixtures follow the field names in each provider's public documentation (checked 2026-12-01).
import test from "node:test";
import assert from "node:assert";
import { BOARDS, normalizeUsajobs, slugs, filterCity } from "../cloud/boards.js";
import { htmlToText, decodeEntities, findJobPosting, jobPostingText, pageTitle } from "../cloud/text.js";

test("Greenhouse: entity-escaped HTML content is decoded to text", () => {
  const out = BOARDS.greenhouse.normalize({ jobs: [{ id: 1, title: "Network Engineer", updated_at: "2026-11-01",
    location: { name: "Denver, CO" }, absolute_url: "https://boards.greenhouse.io/acme/jobs/1",
    content: "&lt;p&gt;Run the &lt;strong&gt;campus&lt;/strong&gt; network.&lt;/p&gt;&lt;ul&gt;&lt;li&gt;BGP&lt;/li&gt;&lt;li&gt;OSPF &amp;amp; IS-IS&lt;/li&gt;&lt;/ul&gt;" }], meta: { total: 1 } });
  assert.deepEqual(out, [{ title: "Network Engineer", location: "Denver, CO", url: "https://boards.greenhouse.io/acme/jobs/1", source: "Greenhouse",
    description: "Run the campus network.\n\n- BGP\n- OSPF & IS-IS" }]);
  // Work mode in location.name, cities in offices[].
  assert.equal(BOARDS.greenhouse.normalize({ jobs: [{ title: "T", location: { name: "Hybrid" }, offices: [{ name: "Austin", location: "Austin, TX, United States" }, { name: "Remote" }] }] })[0].location,
    "Hybrid · Austin, TX, United States · Remote");
  assert.deepEqual(BOARDS.greenhouse.normalize({}), []);
  assert.deepEqual(BOARDS.greenhouse.normalize(null), []);
});

test("Lever: plain description, lists and additional text are combined", () => {
  const out = BOARDS.lever.normalize([{ id: "abc", text: "Senior Network Engineer", hostedUrl: "https://jobs.lever.co/acme/abc", applyUrl: "https://jobs.lever.co/acme/abc/apply",
    categories: { location: "Remote, US", commitment: "Full-time", team: "Infra" },
    description: "<p>ignored when plain exists</p>", descriptionPlain: "We run 40 sites.",
    lists: [{ text: "Requirements", content: "<li>5 years</li><li>Juniper</li>" }], additional: "<p>Benefits apply.</p>", additionalPlain: "" }]);
  assert.equal(out.length, 1);
  assert.equal(out[0].title, "Senior Network Engineer");
  assert.equal(out[0].location, "Remote, US");
  assert.equal(out[0].url, "https://jobs.lever.co/acme/abc");
  assert.equal(out[0].description, "We run 40 sites.\n\nRequirements\n- 5 years\n- Juniper\n\nBenefits apply.");
  // allLocations is used when location is missing; a non-array response is empty.
  assert.equal(BOARDS.lever.normalize([{ text: "X", categories: { allLocations: ["Austin", "Remote"] } }])[0].location, "Austin; Remote");
  assert.deepEqual(BOARDS.lever.normalize({ ok: false }), []);
  assert.deepEqual(BOARDS.lever.urls("acme"), ["https://api.lever.co/v0/postings/acme?mode=json", "https://api.eu.lever.co/v0/postings/acme?mode=json"]);
});

test("Ashby: locations, remote flag and description", () => {
  const out = BOARDS.ashby.normalize({ apiVersion: "1", jobs: [{ title: "Network Reliability Engineer", location: "New York",
    secondaryLocations: [{ location: "Chicago" }], isRemote: true, jobUrl: "https://jobs.ashbyhq.com/acme/1",
    descriptionHtml: "<h2>About</h2><p>Hello</p>", descriptionPlain: "" }] });
  assert.deepEqual(out, [{ title: "Network Reliability Engineer", location: "New York; Chicago (remote)", url: "https://jobs.ashbyhq.com/acme/1", source: "Ashby", description: "About\n\nHello" }]);
  assert.equal(BOARDS.ashby.normalize({ jobs: [{ title: "A", location: "Remote", isRemote: true, descriptionPlain: "x" }] })[0].location, "Remote");
});

test("USAJOBS: descriptor fields become one listing", () => {
  const out = normalizeUsajobs({ SearchResult: { SearchResultCount: 1, SearchResultItems: [{ MatchedObjectDescriptor: {
    PositionTitle: "IT Specialist (NETWORK)", OrganizationName: "Department of Examples", PositionURI: "https://www.usajobs.gov/job/123",
    PositionLocationDisplay: "Denver, Colorado", QualificationSummary: "One year of specialized experience.",
    UserArea: { Details: { JobSummary: "Supports the WAN.", MajorDuties: ["Configure routers", "Monitor links"] } } } }] } });
  assert.deepEqual(out, [{ title: "IT Specialist (NETWORK)", company: "Department of Examples", source: "USAJOBS", location: "Denver, Colorado",
    url: "https://www.usajobs.gov/job/123", description: "Supports the WAN.\n\nDuties:\n- Configure routers\n- Monitor links\n\nQualifications:\nOne year of specialized experience." }]);
  assert.deepEqual(normalizeUsajobs({}), []);
});

test("company names become board slugs", () => {
  assert.deepEqual(slugs("Riverbend Health"), ["riverbendhealth", "riverbend-health"]);
  assert.deepEqual(slugs("Acme, Inc."), ["acme"]);
  assert.deepEqual(slugs("Ben & Jerry's"), ["benandjerrys", "ben-and-jerry-s"]);
  assert.deepEqual(slugs("Café Société LLC"), ["cafesociete", "cafe-societe"]);
  assert.deepEqual(slugs("../../etc"), ["etc"]);
  assert.deepEqual(slugs("!"), []);
  for (const x of slugs("Ben & Jerry's")) assert.match(x, /^[a-z0-9][a-z0-9-]+$/);
});

test("city filter matches on the city part only", () => {
  const jobs = [{ location: "Denver, CO" }, { location: "Remote" }, { location: "Boulder or Denver" }];
  assert.equal(filterCity(jobs, "Denver, Colorado").length, 2);
  assert.equal(filterCity(jobs, "").length, 3);
});

test("HTML to text drops scripts, navigation and markup", () => {
  const html = `<html><head><title>Job | Acme</title><style>p{}</style></head><body><nav>Home Jobs</nav>
    <h1>Network Engineer</h1><p>Hands-on&nbsp;role &mdash; 3 sites.</p><script>track()</script><ul><li>BGP</li><li>Wi-Fi</li></ul>
    <footer>© Acme</footer></body></html>`;
  assert.equal(htmlToText(html), "Network Engineer\n\nHands-on role — 3 sites.\n\n- BGP\n- Wi-Fi");
  assert.equal(pageTitle(html), "Job | Acme");
  assert.equal(decodeEntities("&#x27;a&#39; &amp; &unknown;"), "'a' & &unknown;");
  assert.equal(htmlToText("x".repeat(100), 10).length, 10);
});

test("a JobPosting in JSON-LD is found, even inside @graph, and turned into text", () => {
  const html = `<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Organization","name":"Acme"},
    {"@type":"JobPosting","title":"Network Engineer","hiringOrganization":{"@type":"Organization","name":"Acme"},
     "jobLocation":{"@type":"Place","address":{"addressLocality":"Denver","addressRegion":"CO","addressCountry":"US"}},
     "employmentType":"FULL_TIME","baseSalary":{"currency":"USD","value":{"minValue":120000,"maxValue":150000,"unitText":"YEAR"}},
     "description":"&lt;p&gt;Run the network.&lt;/p&gt;"}]}</script><script type="application/ld+json">not json</script>`;
  const jp = findJobPosting(html);
  assert.equal(jp.title, "Network Engineer");
  assert.equal(jobPostingText(jp), "Network Engineer\nAcme\nLocation: Denver, CO, US\nEmployment type: FULL_TIME\nPay: USD 120000-150000 per year\n\nRun the network.");
  assert.equal(jobPostingText({ title: "T", jobLocationType: "TELECOMMUTE", description: "<p>d</p>" }), "T\nLocation: Remote\n\nd");
  assert.equal(findJobPosting("<p>no data</p>"), null);
});
