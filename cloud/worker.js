// Interview Rack cloud build: a Cloudflare Worker that serves public/ and a few helper endpoints.
// It holds no visitor data: AI calls go from the browser to the provider with the visitor's own key,
// sessions stay in the browser, and nothing here stores or logs request bodies.
import { fetchPublic, dohResolve, FetchError } from "./net.js";
import { htmlToText, pageTitle, findJobPosting, jobPostingText } from "./text.js";
import { BOARDS, normalizeUsajobs, slugs, filterCity } from "./boards.js";

const json = (body, status = 200, extra = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...extra } });
const fail = (status, code, message) => json({ error: { code, message: message || code } }, status);

function csp(env) {
  const ai = ["https://api.anthropic.com", "https://openrouter.ai", "https://api.groq.com", "https://api.openai.com", "https://api.elevenlabs.io"];   // AI and speech providers
  if (env.ANTHROPIC_BASE) ai.push(new URL(env.ANTHROPIC_BASE).origin);   // local testing against a stand-in API only
  if (env.GC_API) ai.push(new URL(env.GC_API).origin);   // GadgetCraft plan credits
  if (env.STT_BASE) ai.push(new URL(env.STT_BASE).origin);
  return [
    "default-src 'self'",
    "script-src 'self' https://challenges.cloudflare.com",
    "frame-src https://challenges.cloudflare.com",
    `connect-src 'self' ${ai.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",   // inline style attributes in the UI
    "font-src 'self'",
    "img-src 'self' data:",
    "worker-src 'self'",                                               // pdf.js worker
    "media-src 'self' blob:",
    "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
  ].join("; ");
}
function secure(res, env) {
  const r = new Response(res.body, res);
  r.headers.set("content-security-policy", csp(env));
  r.headers.set("x-content-type-options", "nosniff");
  r.headers.set("referrer-policy", "no-referrer");
  r.headers.set("permissions-policy", "microphone=(self), camera=(), geolocation=()");
  r.headers.set("cross-origin-opener-policy", "same-origin");
  return r;
}

const ip = req => req.headers.get("cf-connecting-ip") || "local";
async function limited(limiter, req) {
  if (!limiter) return false;
  try { const { success } = await limiter.limit({ key: ip(req) }); return !success; } catch (e) { return false; }
}

async function turnstileOk(env, token, req) {
  if (!env.TURNSTILE_SECRET_KEY || typeof token !== "string" || !token || token.length > 2048) return false;
  const r = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ secret: env.TURNSTILE_SECRET_KEY, response: token, remoteip: req.headers.get("cf-connecting-ip") || undefined }),
  }).catch(() => null);
  const j = r && r.ok ? await r.json().catch(() => ({})) : {};
  return j.success === true;
}

/* POST /api/fetch-text {url, token}: a public page as plain text, or a PDF's bytes for the browser to read. */
async function fetchText(req, env) {
  if (await limited(env.LIMIT_FETCH, req)) return fail(429, "rate_limited");
  let body; try { body = await req.json(); } catch (e) { return fail(400, "bad_request"); }
  if (!body || typeof body.url !== "string" || body.url.length > 2048) return fail(400, "bad_url");
  if (!(await turnstileOk(env, body.token, req))) return fail(403, "turnstile");
  let got;
  try { got = await fetchPublic(body.url, { resolve: h => dohResolve(h) }); }
  catch (e) {
    const code = e instanceof FetchError ? e.code : "upstream_error";
    return fail({ blocked: 422, too_large: 413, timeout: 504, private_host: 400, https_only: 400, bad_url: 400, not_found: 404 }[code] || 502, code);
  }
  if (got.type.includes("application/pdf") || (got.bytes[0] === 0x25 && got.bytes[1] === 0x50 && got.bytes[2] === 0x44 && got.bytes[3] === 0x46))
    return new Response(got.bytes, { headers: { "content-type": "application/pdf", "cache-control": "no-store" } });
  if (!/text\/html|application\/xhtml|text\/plain|^$/.test(got.type)) return fail(415, "unsupported_type");
  const raw = new TextDecoder().decode(got.bytes);
  if (got.type.includes("text/plain")) return textResult(raw, false);
  const jp = findJobPosting(raw);
  if (jp) { const t = jobPostingText(jp); if (t.length >= 200) return textResult(t, true); }
  const title = pageTitle(raw), text = htmlToText(raw);
  return textResult((title && !text.startsWith(title) ? title + "\n\n" : "") + text, false);
}
function textResult(text, structured) {
  text = String(text).trim();
  if (text.length < 200) return fail(422, "no_text");
  return json({ text: text.slice(0, 60000), structured });
}

/* GET /api/company-jobs?company=&city= : the company's Greenhouse, Lever and Ashby boards, if it has any. */
async function companyJobs(req, env, url) {
  if (await limited(env.LIMIT_SEARCH, req)) return fail(429, "rate_limited", "Too many searches. Wait a minute.");
  const company = (url.searchParams.get("company") || "").trim(), city = (url.searchParams.get("city") || "").trim();
  if (company.length < 2 || company.length > 80 || city.length > 80) return fail(400, "bad_request", "Enter a company name (2 to 80 characters).");
  const tries = [];
  for (const slug of slugs(company)) for (const [id, b] of Object.entries(BOARDS)) for (const u of b.urls(slug)) tries.push({ id, b, slug, u });
  const boards = [], jobs = [];
  await Promise.all(tries.map(async t => {
    try {
      const r = await fetch(t.u, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(8000), cf: { cacheTtl: 300, cacheEverything: true } });
      if (!r.ok) return;
      const list = t.b.normalize(await r.json());
      boards.push({ source: t.b.name, slug: t.slug, count: list.length });
      jobs.push(...list);
    } catch (e) {}
  }));
  const seen = new Set();
  const out = filterCity(jobs, city).filter(j => j.url && !seen.has(j.url) && seen.add(j.url)).slice(0, 100);
  return json({ jobs: out, boards });
}

/* GET /api/usajobs?title=&city=&radius= : USAJOBS search, only when the API key and email secrets are set. */
const usajobsOn = env => !!(env.USAJOBS_API_KEY && env.USAJOBS_EMAIL);
async function usajobs(req, env, url) {
  if (!usajobsOn(env)) return fail(404, "unavailable", "USAJOBS search is not enabled on this server.");
  if (await limited(env.LIMIT_SEARCH, req)) return fail(429, "rate_limited", "Too many searches. Wait a minute.");
  const title = (url.searchParams.get("title") || "").trim(), city = (url.searchParams.get("city") || "").trim();
  const radius = Math.min(200, Math.max(0, parseInt(url.searchParams.get("radius"), 10) || 0));
  if (!title || title.length > 100 || city.length > 80) return fail(400, "bad_request", "Enter a job title.");
  const q = new URLSearchParams({ Keyword: title, ResultsPerPage: "25" });
  if (city) { q.set("LocationName", city); if (radius) q.set("Radius", String(radius)); }
  const r = await fetch("https://data.usajobs.gov/api/search?" + q, {
    headers: { Host: "data.usajobs.gov", "User-Agent": env.USAJOBS_EMAIL, "Authorization-Key": env.USAJOBS_API_KEY },
    signal: AbortSignal.timeout(10000),
  }).catch(() => null);
  if (!r || !r.ok) return fail(502, "upstream_error", "USAJOBS did not answer. Try again.");
  return json({ jobs: normalizeUsajobs(await r.json().catch(() => ({}))) });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url), p = url.pathname;
    let res;
    try {
      if (p === "/api/config") res = json({ mode: "cloud", ai: false, aiName: "the AI", stt: false, tts: false, ttsVoices: [],
        turnstileSiteKey: env.TURNSTILE_SITE_KEY || "", usajobs: usajobsOn(env), gcApi: env.GC_API || "", anthropicBase: env.ANTHROPIC_BASE || undefined, sttBase: env.STT_BASE || undefined });
      else if (p === "/api/jobs") res = json({ jobs: [] });
      else if (p === "/api/fetch-text" && req.method === "POST") res = await fetchText(req, env);
      else if (p === "/api/company-jobs" && req.method === "GET") res = await companyJobs(req, env, url);
      else if (p === "/api/usajobs" && req.method === "GET") res = await usajobs(req, env, url);
      else if (p.startsWith("/api/")) res = fail(404, "not_found", "Not available in the cloud build.");
      else if (req.method !== "GET" && req.method !== "HEAD") res = new Response("method not allowed", { status: 405 });
      else res = await env.ASSETS.fetch(req);
    } catch (e) { res = fail(500, "server_error", "Something went wrong."); }
    return secure(res, env);
  },
};
