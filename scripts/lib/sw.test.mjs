// Runs the generated service worker against in-memory caches.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { buildServiceWorker } from "./render.mjs";

const ORIGIN = "https://site.test";
const abs = (r) => new URL(typeof r === "string" ? r : r.url, ORIGIN + "/").href;
const req = (path, extra = {}) => ({ url: ORIGIN + path, method: "GET", mode: "cors", destination: "", ...extra });

function makeCaches() {
  const stores = new Map();
  const wrap = (m) => ({
    put: async (r, res) => { m.delete(abs(r)); m.set(abs(r), res); },
    keys: async () => [...m.keys()].map((url) => ({ url })),
    delete: async (r) => m.delete(abs(r)),
    m,
  });
  return {
    stores,
    open: async (n) => { if (!stores.has(n)) stores.set(n, new Map()); return wrap(stores.get(n)); },
    keys: async () => [...stores.keys()],
    delete: async (n) => stores.delete(n),
    match: async (r) => { for (const m of stores.values()) if (m.has(abs(r))) return m.get(abs(r)); },
  };
}

// One release of the worker. `net` maps path → body; anything else rejects, like being offline.
function release(stamp, caches, net) {
  const on = {};
  const waits = [];
  const fetchStub = async (r) => {
    const { pathname } = new URL(abs(r));
    if (!(pathname in net)) throw new TypeError("offline");
    const res = { ok: true, body: net[pathname], clone: () => ({ ok: true, body: net[pathname] }) };
    return res;
  };
  const wrapped = { ...caches, open: async (n) => ({ ...(await caches.open(n)), addAll: async (rs) => { for (const r of rs) await (await caches.open(n)).put(r, await fetchStub(r)); } }) };
  const self = { addEventListener: (t, f) => (on[t] = f), skipWaiting() {}, clients: { claim: async () => {} }, location: { origin: ORIGIN } };
  class Request { constructor(u, o) { Object.assign(this, req("/" + u.replace(/^\.?\//, "")), o); } }
  vm.runInNewContext(buildServiceWorker(stamp), { self, caches: wrapped, fetch: fetchStub, URL, Request, Response: { error: () => "ERROR" } });
  const life = async (type) => { const w = []; on[type]({ waitUntil: (p) => w.push(p) }); await Promise.all(w); };
  return {
    install: () => life("install"),
    activate: () => life("activate"),
    async get(r) { let out; on.fetch({ request: r, respondWith: (p) => (out = p), waitUntil: (p) => waits.push(p) }); const res = await out; await Promise.all(waits); return res?.body ?? res; },
  };
}

const SHELL = { "/": "hub", "/index.html": "hub", "/app.js": "js", "/styles.css": "css", "/favicon.svg": "svg", "/manifest.webmanifest": "{}", "/data/manifest.json": "{}" };
const V1 = "2026-08-10T00:00:00.000Z", V2 = "2026-08-11T00:00:00.000Z";

test("an article read online is still readable offline after the next release", async () => {
  const caches = makeCaches();
  const one = release(V1, caches, { ...SHELL, "/articles/a.html": "A" });
  await one.install(); await one.activate();
  assert.equal(await one.get(req("/articles/a.html")), "A");
  const two = release(V2, caches, SHELL);
  await two.install(); await two.activate();
  assert.equal(await two.get(req("/articles/a.html")), "A");
  assert.deepEqual([...caches.stores.keys()].filter((k) => /^pr-\d/.test(k)), ["pr-20260811000000"], "old shells are still dropped");
});

test("offline, an unvisited article fails instead of showing the hub inside the reader", async () => {
  const caches = makeCaches();
  await release(V1, caches, SHELL).install();
  const offline = release(V1, caches, {});
  assert.equal(await offline.get(req("/articles/b.html", { mode: "navigate", destination: "iframe" })), "ERROR");
  assert.equal(await offline.get(req("/articles/b.html")), "ERROR", "the quiz loader must not parse the hub either");
  assert.equal(await offline.get(req("/?article=b", { mode: "navigate", destination: "document" })), "hub");
});

test("a release that cannot precache its shell fails to install, keeping the old one", async () => {
  const { "/styles.css": _dropped, ...partial } = SHELL;
  await assert.rejects(release(V2, makeCaches(), partial).install());
});

test("the article cache is bounded, oldest out first", async () => {
  const caches = makeCaches();
  const net = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`/articles/${i}.html`, `n${i}`]));
  const sw = release(V1, caches, net);
  for (let i = 0; i < 70; i++) await sw.get(req(`/articles/${i}.html`));
  const kept = [...caches.stores.get("pr-articles").values()].map((r) => r.body);
  assert.equal(kept.length, 60);
  assert.equal(kept[0], "n10");
});
