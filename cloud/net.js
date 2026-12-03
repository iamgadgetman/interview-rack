// Fetching pages a visitor names, without letting them reach anything that isn't a public website (SSRF).
// Rules: https only, port 443 only, no credentials in the URL, no private/loopback/link-local/reserved
// addresses (as literals or via DNS), re-checked on every redirect, 1 MB cap, one deadline for the whole chain.

export class FetchError extends Error { constructor(code, message) { super(message || code); this.code = code; } }

const V4_BLOCKS = [ // [network, prefix length]
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];
const v4num = ip => ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);
export function isIPv4(s) { return /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(s) && s.split(".").every(o => +o <= 255); }
function v4Public(ip) {
  const n = v4num(ip);
  return !V4_BLOCKS.some(([net, len]) => { const size = 2 ** (32 - len); return n >= v4num(net) && n < v4num(net) + size; });
}

// Expand an IPv6 address (no brackets) to 8 numbers, or null if it isn't one.
function v6parts(s) {
  s = s.toLowerCase().split("%")[0];
  if (!/^[0-9a-f:.]+$/.test(s) || !s.includes(":")) return null;
  let tail = [];
  // A trailing dotted IPv4 part ("::ffff:1.2.3.4", "64:ff9b::1.2.3.4", "::1.2.3.4") becomes two 16-bit groups.
  const m = s.match(/^(.*):(\d+\.\d+\.\d+\.\d+)$/);
  if (m) {
    if (!isIPv4(m[2])) return null;
    const n = v4num(m[2]); tail = [Math.floor(n / 65536), n % 65536];
    s = m[1].endsWith(":") ? m[1] + ":" : m[1];   // "::1.2.3.4" splits as ":" + v4, so restore the "::"
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = h => h ? h.split(":").map(x => (/^[0-9a-f]{1,4}$/.test(x) ? parseInt(x, 16) : NaN)) : [];
  const a = parse(halves[0]), b = halves.length === 2 ? parse(halves[1]) : [];
  const fill = 8 - tail.length - a.length - b.length;
  if (halves.length === 1 ? fill !== 0 : fill < 0) return null;
  const out = [...a, ...Array(halves.length === 2 ? fill : 0).fill(0), ...b, ...tail];
  return out.length === 8 && out.every(x => Number.isInteger(x) && x >= 0 && x <= 0xffff) ? out : null;
}
export function isIPv6(s) { return !!v6parts(s); }
const embeddedV4 = (p, i) => [p[i] >> 8, p[i] & 255, p[i + 1] >> 8, p[i + 1] & 255].join(".");

export function isPublicIp(ip) {
  ip = String(ip).replace(/^\[|\]$/g, "");
  if (isIPv4(ip)) return v4Public(ip);
  const p = v6parts(ip); if (!p) return false;
  if (p.every(x => x === 0)) return false;                                        // ::
  if (p.slice(0, 7).every(x => x === 0) && p[7] === 1) return false;              // ::1
  if (p.slice(0, 5).every(x => x === 0) && p[5] === 0xffff) return v4Public(embeddedV4(p, 6));   // ::ffff:a.b.c.d
  if (p.slice(0, 6).every(x => x === 0)) return v4Public(embeddedV4(p, 6));      // ::a.b.c.d (deprecated)
  if (p[0] === 0x64 && p[1] === 0xff9b) return v4Public(embeddedV4(p, 6));       // 64:ff9b::/96 NAT64
  if (p[0] === 0x2002) return v4Public(embeddedV4(p, 1));                        // 6to4
  if ((p[0] & 0xfe00) === 0xfc00) return false;                                   // fc00::/7 unique local
  if ((p[0] & 0xffc0) === 0xfe80) return false;                                   // fe80::/10 link local
  if ((p[0] & 0xffc0) === 0xfec0) return false;                                   // fec0::/10 site local
  if ((p[0] & 0xff00) === 0xff00) return false;                                   // multicast
  if (p[0] === 0x2001 && p[1] === 0x0db8) return false;                          // documentation
  if (p[0] === 0x0100 && p[1] === 0 && p[2] === 0 && p[3] === 0) return false;   // discard
  if (p[0] === 0x2001 && p[1] < 0x200) return false;                             // 2001::/23 IETF special use (Teredo, ORCHID...)
  return true;
}

const LOCAL_NAMES = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|private|home\.arpa|in-addr\.arpa|ip6\.arpa|test|example|invalid|onion)$/;

// Checks a URL's shape and literal host. DNS is checked separately (assertPublicHost).
export function parseTarget(raw) {
  let u;
  try { u = new URL(String(raw || "").trim()); } catch (e) { throw new FetchError("bad_url"); }
  if (u.protocol !== "https:") throw new FetchError("https_only");
  if (u.username || u.password) throw new FetchError("bad_url", "credentials in URL");
  if (u.port && u.port !== "443") throw new FetchError("private_host", "non-standard port");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) throw new FetchError("bad_url");
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIPv4(bare) || isIPv6(bare)) { if (!isPublicIp(bare)) throw new FetchError("private_host"); }
  else if (!host.includes(".") || LOCAL_NAMES.test(host) || /^[0-9.]+$/.test(host)) throw new FetchError("private_host");
  u.hash = "";
  return u;
}

// Resolves with DNS-over-HTTPS and refuses names that point at non-public addresses.
export async function dohResolve(host, fetchFn = fetch) {
  const out = [];
  for (const type of ["A", "AAAA"]) {
    const r = await fetchFn(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, { headers: { accept: "application/dns-json" } });
    if (!r.ok) continue;
    const j = await r.json().catch(() => ({}));
    for (const a of j.Answer || []) if (a.type === 1 || a.type === 28) out.push(String(a.data));
  }
  return out;
}
export async function assertPublicHost(host, resolve) {
  const bare = host.replace(/^\[|\]$/g, "");
  if (isIPv4(bare) || isIPv6(bare)) { if (!isPublicIp(bare)) throw new FetchError("private_host"); return; }
  const ips = await resolve(host);
  if (!ips.length) throw new FetchError("not_found");
  if (ips.some(ip => !isPublicIp(ip))) throw new FetchError("private_host");
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const BLOCKED = new Set([401, 403, 407, 429, 451, 999]);
const LOGIN_WALL = /\/(login|log-in|signin|sign-in|authwall|checkpoint|uas\/login|account\/login|sso)\b/i;

// Follows up to 5 redirects by hand, checking each hop. Returns {url, status, type, bytes}.
export async function fetchPublic(raw, { resolve, fetchFn = fetch, maxBytes = 1 << 20, timeoutMs = 10000, userAgent } = {}) {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    let url = parseTarget(raw);
    for (let hop = 0; ; hop++) {
      if (hop > 5) throw new FetchError("too_many_redirects");
      await assertPublicHost(url.hostname, resolve);
      let r;
      try {
        r = await fetchFn(url.href, { redirect: "manual", signal: ctl.signal, headers: {
          "user-agent": userAgent || "Mozilla/5.0 (compatible; InterviewRackFetcher/1.0; +https://github.com/iamgadgetman/interview-rack)",
          accept: "text/html,application/xhtml+xml,application/pdf,text/plain;q=0.9,*/*;q=0.5", "accept-language": "en" } });
      } catch (e) { throw new FetchError(ctl.signal.aborted ? "timeout" : "upstream_error"); }
      if (REDIRECTS.has(r.status)) {
        const loc = r.headers.get("location"); if (!loc) throw new FetchError("upstream_error");
        url = parseTarget(new URL(loc, url).href);
        if (LOGIN_WALL.test(url.pathname)) throw new FetchError("blocked");
        continue;
      }
      if (BLOCKED.has(r.status)) throw new FetchError("blocked");
      if (!r.ok) throw new FetchError("upstream_status", "HTTP " + r.status);
      if (LOGIN_WALL.test(url.pathname)) throw new FetchError("blocked");
      const len = +r.headers.get("content-length");
      if (len > maxBytes) throw new FetchError("too_large");
      const bytes = await readCapped(r, maxBytes, ctl);
      return { url: url.href, status: r.status, type: (r.headers.get("content-type") || "").toLowerCase(), bytes };
    }
  } finally { clearTimeout(timer); }
}
async function readCapped(r, max, ctl) {
  if (!r.body) return new Uint8Array(0);
  const reader = r.body.getReader(), chunks = []; let n = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > max) { try { await reader.cancel(); } catch (e) {} throw new FetchError("too_large"); }
      chunks.push(value);
    }
  } catch (e) { if (e instanceof FetchError) throw e; throw new FetchError(ctl.signal.aborted ? "timeout" : "upstream_error"); }
  const out = new Uint8Array(n); let o = 0; for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
