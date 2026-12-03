// Public job-board APIs, normalised to one shape: {title, company, location, url, source, description}.
// Field names checked against each provider's documentation on 2026-12-01.
import { htmlToText, decodeEntities } from "./text.js";

const s = v => (v == null ? "" : String(v)).trim();
const MAX_DESC = 20000;
const cap = t => (t.length > MAX_DESC ? t.slice(0, MAX_DESC) : t);

export const BOARDS = {
  // GET boards-api.greenhouse.io/v1/boards/{token}/jobs?content=true. `content` is entity-escaped HTML.
  // Some boards put the work mode ("Hybrid") in location.name and the cities in offices[], so use both.
  greenhouse: {
    name: "Greenhouse",
    urls: slug => [`https://boards-api.greenhouse.io/v1/boards/${slug}/jobs?content=true`],
    normalize: j => (j && Array.isArray(j.jobs) ? j.jobs : []).map(x => {
      const where = [s(x.location && x.location.name), ...(x.offices || []).map(o => s(o && (o.location || o.name)))].filter(Boolean);
      return { title: s(x.title), location: [...new Set(where)].join(" · "), url: s(x.absolute_url), source: "Greenhouse",
        description: cap(htmlToText(decodeEntities(x.content || ""))) };
    }),
  },
  // GET api.lever.co/v0/postings/{site}?mode=json (EU accounts: api.eu.lever.co). Returns an array.
  lever: {
    name: "Lever",
    urls: slug => [`https://api.lever.co/v0/postings/${slug}?mode=json`, `https://api.eu.lever.co/v0/postings/${slug}?mode=json`],
    normalize: arr => (Array.isArray(arr) ? arr : []).map(x => {
      const c = x.categories || {};
      const lists = (x.lists || []).map(l => s(l.text) + "\n" + htmlToText(l.content || ""));
      return {
        title: s(x.text), location: s(c.location) || (c.allLocations || []).join("; "), url: s(x.hostedUrl), source: "Lever",
        description: cap([s(x.descriptionPlain) || htmlToText(x.description || ""), ...lists, s(x.additionalPlain) || htmlToText(x.additional || "")].filter(Boolean).join("\n\n")),
      };
    }),
  },
  // GET api.ashbyhq.com/posting-api/job-board/{name}?includeCompensation=true
  ashby: {
    name: "Ashby",
    urls: slug => [`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`],
    normalize: j => (j && Array.isArray(j.jobs) ? j.jobs : []).map(x => {
      const locs = [s(x.location), ...(x.secondaryLocations || []).map(l => s(l && l.location))].filter(Boolean);
      const remote = x.isRemote && !locs.some(l => /remote/i.test(l)) ? " (remote)" : "";
      return { title: s(x.title), location: locs.join("; ") + remote, url: s(x.jobUrl), source: "Ashby",
        description: cap(s(x.descriptionPlain) || htmlToText(x.descriptionHtml || "")) };
    }),
  },
};

// USAJOBS Search API: items at SearchResult.SearchResultItems[].MatchedObjectDescriptor.
export function normalizeUsajobs(j) {
  const items = (j && j.SearchResult && j.SearchResult.SearchResultItems) || [];
  return items.map(it => {
    const d = it.MatchedObjectDescriptor || {}, det = (d.UserArea && d.UserArea.Details) || {};
    const duties = [].concat(det.MajorDuties || []).map(s).filter(Boolean);
    return {
      title: s(d.PositionTitle), company: s(d.OrganizationName), source: "USAJOBS",
      location: s(d.PositionLocationDisplay) || (d.PositionLocation || []).map(l => s(l.LocationName)).filter(Boolean).join("; "),
      url: s(d.PositionURI),
      description: cap([s(det.JobSummary), duties.length ? "Duties:\n" + duties.map(x => "- " + x).join("\n") : "", s(d.QualificationSummary) ? "Qualifications:\n" + s(d.QualificationSummary) : ""].filter(Boolean).join("\n\n")),
    };
  });
}

// Board names are usually the company name squashed ("Riverbend Health" -> riverbendhealth) or hyphenated.
export function slugs(company) {
  const words = s(company).toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/&/g, " and ")
    .replace(/[^a-z0-9\s-]/g, " ").split(/[\s-]+/).filter(Boolean);
  while (words.length > 1 && /^(inc|llc|ltd|corp|corporation|co|company|plc|gmbh|group)$/.test(words[words.length - 1])) words.pop();
  return [...new Set([words.join(""), words.join("-")])].filter(x => /^[a-z0-9][a-z0-9-]{1,62}$/.test(x));
}

export function filterCity(jobs, city) {
  const c = s(city).toLowerCase().split(",")[0].trim();
  return c ? jobs.filter(x => x.location.toLowerCase().includes(c)) : jobs;
}
