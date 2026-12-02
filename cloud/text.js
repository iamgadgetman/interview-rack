// HTML to plain text, and schema.org JobPosting extraction. No dependencies; used by the Worker and the tests.

const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", rsquo: "’", lsquo: "‘",
  rdquo: "”", ldquo: "“", bull: "•", middot: "·", copy: "©", reg: "®", trade: "™", eacute: "é", egrave: "è", agrave: "à", ccedil: "ç", uuml: "ü", ouml: "ö", auml: "ä" };

export function decodeEntities(s) {
  return String(s || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") { const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(n); } catch (x) { return m; } }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html, max = 60000) {
  let s = String(html || "");
  s = s.replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|head|nav|footer|form|button|select)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/?(p|div|section|article|header|h[1-6]|ul|ol|table|tr|blockquote|pre|main|aside|dl|dt|dd)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]>/gi, "\t")
    .replace(/<[^>]+>/g, "");
  s = decodeEntities(s).replace(/ /g, " ").replace(/[ \t\f\v]+/g, " ").replace(/ *\n */g, "\n").replace(/\n- *\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return s.length > max ? s.slice(0, max) : s;
}

export function pageTitle(html) {
  const m = String(html || "").match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return m ? decodeEntities(m[1]).replace(/\s+/g, " ").trim() : "";
}

// Most job pages (Greenhouse, Lever, Ashby, Workday, many career sites) embed a JobPosting in JSON-LD.
export function findJobPosting(html) {
  const re = /<script[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  for (let m; (m = re.exec(String(html || ""))); ) {
    let data; try { data = JSON.parse(m[1].trim()); } catch (e) { continue; }
    const stack = [data];
    while (stack.length) {
      const o = stack.pop();
      if (!o || typeof o !== "object") continue;
      if (Array.isArray(o)) { stack.push(...o); continue; }
      const t = o["@type"];
      if (t === "JobPosting" || (Array.isArray(t) && t.includes("JobPosting"))) return o;
      if (o["@graph"]) stack.push(o["@graph"]);
    }
  }
  return null;
}

const str = v => (v == null ? "" : typeof v === "object" ? (v.name || "") : String(v)).trim();
function place(jp) {
  if (/TELECOMMUTE/i.test(str(jp.jobLocationType))) return "Remote";
  const locs = [].concat(jp.jobLocation || []);
  return locs.map(l => { const a = (l && l.address) || {}; return typeof a === "string" ? a : [a.addressLocality, a.addressRegion, a.addressCountry && str(a.addressCountry)].filter(Boolean).join(", "); }).filter(Boolean).join("; ");
}
function pay(jp) {
  const b = jp.baseSalary; if (!b || typeof b !== "object") return "";
  const v = b.value || {}, cur = b.currency || v.currency || "";
  const amt = typeof v === "object" ? (v.minValue && v.maxValue ? `${v.minValue}-${v.maxValue}` : v.value || v.minValue || "") : v;
  return amt ? `${cur} ${amt}${v.unitText ? " per " + String(v.unitText).toLowerCase() : ""}`.trim() : "";
}
export function jobPostingText(jp) {
  // Descriptions are HTML, sometimes entity-escaped HTML.
  const d = String(jp.description || "");
  const desc = htmlToText(/&lt;/i.test(d) ? decodeEntities(d) : d);
  const head = [str(jp.title), str(jp.hiringOrganization),
    place(jp) ? "Location: " + place(jp) : "",
    jp.employmentType ? "Employment type: " + [].concat(jp.employmentType).join(", ") : "",
    pay(jp) ? "Pay: " + pay(jp) : ""].filter(Boolean);
  return (head.join("\n") + "\n\n" + desc).replace(/\n{3,}/g, "\n\n").trim();
}
