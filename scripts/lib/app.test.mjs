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
async function bootApp({ articles = [], local = {}, remote = {}, hang = false }) {
  const store = new Map([["pr:gh-token", "test-token"], ...Object.entries(local).map(([k, v]) => [k, JSON.stringify(v)])]);
  const els = {}, timers = [], puts = [];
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
  return { saved: (k) => JSON.parse(store.get(k) || "null"), puts, fire, els };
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
