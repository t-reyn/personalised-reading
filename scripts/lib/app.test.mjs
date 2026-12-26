// Boots the real app.js against a stubbed browser and a fake GitHub, to check that reading progress
// survives sync. Times are fixed far in the past/future so nothing here depends on today's date.
import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";

const SRC = readFileSync(new URL("../../app.js", import.meta.url), "utf8");
const enc = (o) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64");
const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); };

function element() {
  const el = {
    style: { setProperty() {} }, dataset: {}, classList: { toggle() {}, add() {}, remove() {} },
    hidden: true, innerHTML: "", textContent: "", value: "",
    addEventListener() {}, setAttribute() {}, appendChild() {}, focus() {},
    querySelector: () => null, querySelectorAll: () => [],
  };
  return el;
}

// `remote` is the state repo: file → object. Returns what the app saved locally and what it pushed.
// `slow` holds back every GitHub read until land() is called. The page stubs know just enough to be tapped.
async function bootApp({ articles = [], local = {}, remote = {}, hang = false, slow = false }) {
  let land; const landed = slow ? new Promise((r) => { land = r; }) : null;
  const store = new Map([["pr:gh-token", "test-token"], ...Object.entries(local).map(([k, v]) => [k, JSON.stringify(v)])]);
  const els = {}, timers = [], puts = [];
  const button = (dataset) => {
    const b = { ...element(), dataset, on: [], addEventListener: (type, f) => { if (type === "click") b.on.push(f); }, closest: () => element() };
    b.click = async () => { b.on.forEach((f) => f({ target: { closest: () => null }, stopPropagation() {} })); await settle(); };
    return b;
  };
  const list = (els["#list"] = element()), reader = (els["#reader"] = element()), taps = {};
  const all = (el, prefix) => (sel) => {
    const attr = { ".star": "star", ".card": "id", ".fbb": "fbid" }[sel];
    if (!attr) return [];
    return [...el.innerHTML.matchAll(new RegExp(`${attr === "fbid" ? 'data-fb="(\\w+)" ' : "()"}data-${attr}="([\\w-]+)"`, "g"))]
      .map(([, fb, id]) => (taps[`${prefix}${sel} ${id}${fb ? " " + fb : ""}`] = button({ [attr]: id, fb })));
  };
  list.querySelectorAll = all(list, "");
  reader.querySelectorAll = all(reader, "reader ");
  reader.querySelector = (sel) => (reader.innerHTML.includes(sel.slice(1, -1)) ? (taps[`reader ${sel.slice(11, -2)}`] = button({})) : null);
  const document = {
    documentElement: element(), body: element(), visibilityState: "visible",
    querySelector: (s) => (s.startsWith(".overlay") ? null : (els[s] ||= element())),
    querySelectorAll: () => [], getElementById: (id) => (els["#" + id] ||= element()),
    createElement: element, addEventListener() {},
  };
  const reply = (status, body) => ({ ok: status < 300, status, headers: { get: () => null, has: () => false }, json: async () => body });
  const fetch = async (url, opts = {}) => {
    if (!url.startsWith("https://api.github.com/")) {
      if (url.endsWith("data/manifest.json")) return reply(200, { articles });
      return reply(404, {});
    }
    if (hang) return new Promise(() => {});
    if (landed && opts.method !== "PUT") await landed;
    const file = /data\/([\w-]+\.json)/.exec(url)[1];
    if (opts.method === "PUT") {
      const text = Buffer.from(JSON.parse(opts.body).content, "base64").toString();
      puts.push({ file, data: JSON.parse(text) });
      remote[file] = JSON.parse(text);
      return reply(200, { content: { sha: "new" } });
    }
    if (!(file in remote)) return reply(404, {});
    return reply(200, { sha: "sha", size: 1, content: enc(remote[file]) });
  };
  const window = { PR_CONFIG: { interests: [], repo: { owner: "o", name: "state" } }, addEventListener() {}, navigator: {}, scrollTo() {} };
  vm.runInNewContext(SRC, {
    window, document, fetch, navigator: { userAgent: "" }, history: { replaceState() {} },
    localStorage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
    location: { hash: "", search: "", pathname: "/" }, matchMedia: () => ({ matches: false }),
    setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout: (n) => { if (timers[n - 1]) timers[n - 1].f = null; },
    URL, URLSearchParams, TextEncoder, TextDecoder, btoa, atob, console,
  });
  await settle();
  const fire = async (ms) => { for (const t of timers.splice(0)) if (t.ms === ms) t.f?.(); else timers.push(t); await settle(); };
  return { saved: (k) => JSON.parse(store.get(k) || "null"), puts, fire, els, taps, land: async () => { land(); await settle(); } };
}

const article = (id, extra = {}) => ({ id, slug: id, interest: "x", title: id, summary: "", created_at: "2020-01-01", path: `articles/${id}.html`, ...extra });
const read = (t) => ({ status: "read", read_at: t, t });

test("a read that never reached GitHub is pushed on the next open", async () => {
  const mine = { version: 1, articles: { a: read("2020-01-02T00:00:00.000Z") }, quizzes: {} };
  const app = await bootApp({ articles: [article("a")], local: { "pr:reading-state": mine }, remote: { "reading-state.json": { articles: {}, quizzes: {} } } });
  await app.fire(8000); // the debounced background sync
  assert.equal(app.puts.find((p) => p.file === "reading-state.json")?.data.articles.a.status, "read");
});

test("opening the app with nothing new to say writes nothing", async () => {
  const same = { version: 1, articles: { a: read("2020-01-02T00:00:00.000Z") }, quizzes: { a: { score: 1, passed: true, taken_at: "2020-01-02T00:00:00.000Z" } } };
  const app = await bootApp({ articles: [article("a")], local: { "pr:reading-state": same }, remote: { "reading-state.json": structuredClone(same) } });
  await app.fire(8000);
  assert.deepEqual(app.puts, []);
});

test("auto-archiving an expired article never overwrites a read made on another device", async () => {
  const arts = [article("a", { expire_at: "2020-02-01" })];
  // Device B opens offline-ish (its first pull fails), sweeps the expired article…
  const b = await bootApp({ articles: arts, local: { "pr:reading-state": { version: 1, articles: {}, quizzes: {} } }, remote: { "reading-state.json": "not json" } });
  const swept = b.saved("pr:reading-state");
  assert.equal(swept.articles.a.status, "archived");
  // …then syncs with a repo where the phone had already marked it read.
  const later = await bootApp({ articles: arts, local: { "pr:reading-state": swept }, remote: { "reading-state.json": { articles: { a: read("2020-01-15T00:00:00.000Z") }, quizzes: {} } } });
  assert.equal(later.saved("pr:reading-state").articles.a.status, "read");
});

test("a failed quiz on one device is not undone by another device's older copy", async () => {
  const fresh = { label: "C", is_learnt: false, review_level: 0, next_review_at: null };
  const failed = { ...fresh, review_level: 1, next_review_at: "2020-01-05T00:00:00.000Z", difficulty: "hard" };
  const app = await bootApp({ local: { "pr:knowledge": { concepts: { c: fresh } } }, remote: { "knowledge.json": { concepts: { c: failed } } } });
  assert.deepEqual({ ...app.saved("pr:knowledge").concepts.c }, failed);
});

test("an unreadable state file on GitHub is never replaced with this device's copy", async () => {
  const mine = { version: 1, articles: { a: read("2020-01-02T00:00:00.000Z") }, quizzes: {} };
  // The expired article makes this device sweep at boot, so it does have a change waiting to push.
  const app = await bootApp({ articles: [article("b", { expire_at: "2020-02-01" })], local: { "pr:reading-state": mine }, remote: { "reading-state.json": "{ truncated" } });
  await app.fire(8000);
  assert.deepEqual(app.puts, []);
});

test("a hung GitHub does not keep the page blank", async () => {
  const app = await bootApp({ articles: [article("a")], hang: true });
  await app.fire(2500);
  assert.match(app.els["#list"].innerHTML, /articles|card/);
});

/* Acting on the page while the first pull is still in flight. */
const T1 = "2020-01-02T00:00:00.000Z", T2 = "2020-01-03T00:00:00.000Z";
const stateOf = (articles) => ({ version: 1, articles, quizzes: {} });
async function slowOpen(remoteEntry, localEntry, extra = {}) {
  const app = await bootApp({ slow: true, articles: [article("a", extra)], remote: { "reading-state.json": stateOf({ a: remoteEntry }) },
    local: localEntry ? { "pr:reading-state": stateOf({ a: localEntry }) } : {} });
  await app.fire(2500); // the capped wait runs out, so the page shows
  return { ...app, entry: async () => { await app.land(); await app.fire(8000); return app.puts.findLast((p) => p.file === "reading-state.json")?.data.articles.a; } };
}

test("marking an article read before the first pull lands keeps its star and vote", async () => {
  for (const local of [null, { status: "backlog", t: T1 }]) {
    const app = await slowOpen({ status: "backlog", starred: true, feedback: "up", t: T2 }, local);
    await app.taps[".card a"].click();
    await app.taps["reader read"].click();
    const e = await app.entry();
    assert.deepEqual([e.status, e.starred, e.feedback], ["read", true, "up"]);
    assert.ok(e.read_at);
  }
});

test("starring or voting before the first pull lands keeps a read made elsewhere", async () => {
  const app = await slowOpen(read(T1), null);
  await app.taps[".star a"].click();
  await app.taps[".fbb a down"].click();
  const e = await app.entry();
  assert.deepEqual([e.status, e.read_at, e.starred, e.feedback], ["read", T1, true, "down"]);
});

test("a deliberate un-star or cleared vote before the first pull lands still wins", async () => {
  const mine = { status: "backlog", starred: true, feedback: "up", t: T1 };
  const app = await slowOpen({ ...mine }, mine);
  await app.taps[".star a"].click();
  await app.taps[".fbb a up"].click();
  const e = await app.entry();
  assert.deepEqual([e.status, e.starred, e.feedback], ["backlog", false, undefined]);
});

test("the freshness sweep before the first pull lands does not archive an article starred elsewhere", async () => {
  const app = await slowOpen({ status: "backlog", starred: true, t: T1, ft: { starred: T1 } }, { status: "backlog", feedback: "up", t: "2020-01-01T12:00:00.000Z" }, { expire_at: "2020-02-01" });
  const e = await app.entry();
  assert.deepEqual([e.status, e.starred, e.feedback], ["backlog", true, "up"]);
});

test("entries saved by the old app still merge whole, newest first, in either direction", async () => {
  const older = { status: "backlog", starred: true, t: T1 }, newer = { status: "read", read_at: T2, t: T2 };
  for (const [remote, local] of [[older, newer], [newer, older]]) {
    const app = await bootApp({ articles: [article("a")], local: { "pr:reading-state": stateOf({ a: local }) }, remote: { "reading-state.json": stateOf({ a: remote }) } });
    assert.deepEqual(JSON.parse(JSON.stringify(app.saved("pr:reading-state").articles.a)), newer);
  }
  // Split by the new app, then changed by a device still on the old one: `t` is ahead of every part stamp.
  const split = { status: "backlog", starred: true, t: T1, ft: { starred: T1 } }, oldApp = { ...split, starred: false, t: T2 };
  const app = await bootApp({ articles: [article("a")], local: { "pr:reading-state": stateOf({ a: oldApp }) }, remote: { "reading-state.json": stateOf({ a: split }) } });
  assert.equal(app.saved("pr:reading-state").articles.a.starred, false);
});

test("a quiz passed before the concept was pulled keeps the concept's own label and prerequisites", async () => {
  const blank = { label: "c", interest: "x", prerequisite_ids: [], is_learnt: true, learnt_at: T2, review_level: 1, next_review_at: T2, difficulty: "medium" };
  const real = { label: "Real name", interest: "y", prerequisite_ids: ["b"], is_learnt: false, review_level: 0, next_review_at: null, difficulty: "hard" };
  const merged = async (remote) => (await bootApp({ local: { "pr:knowledge": { concepts: { c: blank } } }, remote: { "knowledge.json": { concepts: { c: remote } } } })).saved("pr:knowledge").concepts.c;
  assert.deepEqual(await merged(real), { ...real, is_learnt: true, learnt_at: T2, review_level: 1, next_review_at: T2 });
  const further = { ...real, is_learnt: true, learnt_at: T1, review_level: 3 };
  assert.deepEqual(await merged(further), further);
});

test("saving a corpus item again before the first pull keeps its note", async () => {
  const it = { id: "i", url: "https://x.test/a", title: "A", interest: null, note: "why I kept it", added_at: T1, t: T1, deleted: false };
  const app = await bootApp({ local: { "pr:corpus": { items: [{ ...it, note: "", t: T2 }] } }, remote: { "corpus.json": { items: [it] } } });
  assert.equal(app.saved("pr:corpus").items[0].note, it.note);
});
