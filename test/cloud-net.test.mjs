// URL validation for the cloud build's page fetcher (cloud/net.js), including SSRF cases.
import test from "node:test";
import assert from "node:assert";
import { parseTarget, isPublicIp, assertPublicHost, fetchPublic, FetchError } from "../cloud/net.js";

const code = async (fn, want) => {
  try { await fn(); assert.fail("expected " + want); } catch (e) { assert.ok(e instanceof FetchError, String(e)); assert.equal(e.code, want); }
};
const publicDns = async () => ["93.184.215.14"];

test("only plain https URLs on port 443 are accepted", async () => {
  assert.equal(parseTarget(" https://jobs.example.org/a?b=1#frag ").href, "https://jobs.example.org/a?b=1");
  assert.equal(parseTarget("https://jobs.example.org:443/").href, "https://jobs.example.org/");
  for (const [u, c] of [["http://jobs.example.org/", "https_only"], ["ftp://x.org/", "https_only"], ["file:///etc/passwd", "https_only"],
    ["javascript:alert(1)", "https_only"], ["not a url", "bad_url"], ["https://user:pw@jobs.example.org/", "bad_url"],
    ["https://jobs.example.org:8443/", "private_host"]]) await code(() => parseTarget(u), c);
});

test("private, loopback, link-local and reserved IPv4 literals are refused", async () => {
  for (const u of ["https://127.0.0.1/", "https://10.1.2.3/", "https://172.16.0.1/", "https://172.31.255.255/", "https://192.168.1.1/",
    "https://169.254.169.254/latest/meta-data/", "https://100.64.0.1/", "https://0.0.0.0/", "https://198.18.0.1/", "https://224.0.0.1/",
    "https://255.255.255.255/", "https://192.0.2.10/",
    // Alternate spellings the URL parser normalises to 127.0.0.1
    "https://2130706433/", "https://0x7f000001/", "https://017700000001/", "https://127.1/"]) await code(() => parseTarget(u), "private_host");
  assert.ok(parseTarget("https://93.184.215.14/"));
  assert.ok(parseTarget("https://172.32.0.1/"));   // just outside 172.16.0.0/12
});

test("private and special IPv6 literals are refused, including IPv4-mapped forms", async () => {
  for (const u of ["https://[::1]/", "https://[::]/", "https://[fc00::1]/", "https://[fd12:3456::1]/", "https://[fe80::1]/", "https://[ff02::1]/",
    "https://[::ffff:127.0.0.1]/", "https://[::ffff:7f00:1]/", "https://[::ffff:10.0.0.1]/", "https://[64:ff9b::10.0.0.1]/",
    "https://[2002:c0a8:0101::1]/", "https://[2001:db8::1]/", "https://[::127.0.0.1]/"]) await code(() => parseTarget(u), "private_host");
  assert.ok(parseTarget("https://[2606:4700:4700::1111]/"));
  assert.ok(isPublicIp("::ffff:8.8.8.8"));
});

test("local-only host names are refused", async () => {
  for (const u of ["https://localhost/", "https://app.localhost/", "https://printer.local/", "https://intranet/", "https://db.internal/",
    "https://router.home.arpa/", "https://site.test/", "https://x.onion/"]) await code(() => parseTarget(u), "private_host");
});

test("names that resolve to private addresses are refused (DNS rebinding)", async () => {
  await code(() => assertPublicHost("evil.example.org", async () => ["93.184.215.14", "10.0.0.5"]), "private_host");
  await code(() => assertPublicHost("evil.example.org", async () => ["::1"]), "private_host");
  await code(() => assertPublicHost("gone.example.org", async () => []), "not_found");
  await assertPublicHost("jobs.example.org", publicDns);
});

// A fake upstream: route table of url -> {status, headers, body}.
function fakeFetch(routes, seen = []) {
  return async (url, opts) => {
    seen.push(url);
    assert.equal(opts.redirect, "manual");
    const r = routes[url]; if (!r) throw new TypeError("no route " + url);
    if (r.hang) return new Promise((_, rej) => opts.signal.addEventListener("abort", () => rej(new Error("aborted"))));
    const status = r.status || 200, headers = r.headers || { "content-type": "text/html" };
    // Response() only accepts 200-599; LinkedIn's 999 needs a plain stand-in.
    if (status > 599) return { status, ok: false, headers: new Headers(headers), body: null };
    return new Response(r.body ?? "", { status, headers });
  };
}

test("redirects are followed by hand and each hop is checked", async () => {
  const seen = [];
  const got = await fetchPublic("https://a.example.org/job", { resolve: publicDns, fetchFn: fakeFetch({
    "https://a.example.org/job": { status: 301, headers: { location: "https://b.example.org/job2" } },
    "https://b.example.org/job2": { status: 302, headers: { location: "/final" } },
    "https://b.example.org/final": { body: "<p>hello</p>" } }, seen) });
  assert.equal(got.url, "https://b.example.org/final");
  assert.deepEqual(seen, ["https://a.example.org/job", "https://b.example.org/job2", "https://b.example.org/final"]);
  // A redirect to a private address is refused before it is requested.
  const seen2 = [];
  await code(() => fetchPublic("https://a.example.org/x", { resolve: publicDns, fetchFn: fakeFetch({
    "https://a.example.org/x": { status: 302, headers: { location: "https://169.254.169.254/latest/meta-data/" } } }, seen2) }), "private_host");
  assert.deepEqual(seen2, ["https://a.example.org/x"]);
  // ...and so is a redirect to http, or to a name that resolves privately.
  await code(() => fetchPublic("https://a.example.org/x", { resolve: publicDns, fetchFn: fakeFetch({
    "https://a.example.org/x": { status: 302, headers: { location: "http://a.example.org/y" } } }) }), "https_only");
  await code(() => fetchPublic("https://a.example.org/x", { resolve: async h => (h === "inside.example.org" ? ["192.168.0.10"] : ["93.184.215.14"]), fetchFn: fakeFetch({
    "https://a.example.org/x": { status: 302, headers: { location: "https://inside.example.org/" } } }) }), "private_host");
});

test("redirect loops stop after 5 hops", async () => {
  await code(() => fetchPublic("https://a.example.org/1", { resolve: publicDns, fetchFn: async (u) => new Response("", { status: 302, headers: { location: u.endsWith("1") ? "/2" : "/1" } }) }), "too_many_redirects");
});

test("sites that refuse or show a login wall report 'blocked'", async () => {
  for (const status of [401, 403, 429, 999]) await code(() => fetchPublic("https://a.example.org/j", { resolve: publicDns, fetchFn: fakeFetch({ "https://a.example.org/j": { status } }) }), "blocked");
  await code(() => fetchPublic("https://www.linkedin.example.org/jobs/view/1", { resolve: publicDns, fetchFn: fakeFetch({
    "https://www.linkedin.example.org/jobs/view/1": { status: 302, headers: { location: "/authwall?trk=x" } } }) }), "blocked");
  await code(() => fetchPublic("https://a.example.org/j", { resolve: publicDns, fetchFn: fakeFetch({ "https://a.example.org/j": { status: 500 } }) }), "upstream_status");
});

test("bodies over the cap and slow sites are cut off", async () => {
  await code(() => fetchPublic("https://a.example.org/big", { resolve: publicDns, maxBytes: 1000, fetchFn: fakeFetch({ "https://a.example.org/big": { body: "x".repeat(5000) } }) }), "too_large");
  await code(() => fetchPublic("https://a.example.org/big", { resolve: publicDns, maxBytes: 1000, fetchFn: fakeFetch({ "https://a.example.org/big": { body: "x", headers: { "content-length": "999999" } } }) }), "too_large");
  await code(() => fetchPublic("https://a.example.org/slow", { resolve: publicDns, timeoutMs: 50, fetchFn: fakeFetch({ "https://a.example.org/slow": { hang: true } }) }), "timeout");
  const ok = await fetchPublic("https://a.example.org/ok", { resolve: publicDns, maxBytes: 1000, fetchFn: fakeFetch({ "https://a.example.org/ok": { body: "x".repeat(1000) } }) });
  assert.equal(ok.bytes.length, 1000);
});
