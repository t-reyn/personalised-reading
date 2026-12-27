// Runs the real ingest scripts end to end in a throwaway folder, against a local feed server.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { hash } from "../ingest.mjs";

const SCRIPTS = fileURLToPath(new URL("..", import.meta.url));
const server = createServer((req, res) => {
  if (req.url === "/down") { res.writeHead(404).end(); return; } // 404 is not retried, so the test stays fast
  res.end(`<rss><channel><item><title>Old post</title><link>https://x.test/old</link><guid>old</guid></item></channel></rss>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
after(() => server.close());
const FEED = `http://127.0.0.1:${server.address().port}`;
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();

async function run(script, files) {
  const dir = mkdtempSync(join(tmpdir(), "cortex-ingest-"));
  mkdirSync(join(dir, "data"));
  cpSync(SCRIPTS, join(dir, "scripts"), { recursive: true });
  const base = { "config.json": { interests: [{ id: "x" }] }, "sources.json": { x: [`${FEED}/feed`] }, "manifest.json": { articles: [] },
    "pool.json": { version: 1, items: [] }, "seen.json": { version: 1, seen: [{ k: hash("old"), t: daysAgo(1) }] } };
  for (const [f, v] of Object.entries({ ...base, ...files })) writeFileSync(join(dir, "data", f), typeof v === "string" ? v : JSON.stringify(v));
  const { code, out } = await new Promise((r) => execFile(process.execPath, [join(dir, "scripts", script)], (e, stdout, stderr) => r({ code: e ? e.code : 0, out: stdout + stderr })));
  const text = (f) => readFileSync(join(dir, "data", f), "utf8");
  return { code, out, text, json: (f) => JSON.parse(text(f)) };
}

test("a damaged feed-health.json or manifest.json is warned about and does not stop the ingest", async () => {
  const r = await run("ingest.mjs", { "feed-health.json": '{"feeds": {', "manifest.json": "{ half" });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /WARNING: .*feed-health\.json/);
  assert.match(r.out, /WARNING: .*manifest\.json/);
  assert.equal(r.json("feed-health.json").feeds[`${FEED}/feed`].consecutive_failures, 0);
  assert.ok(r.json("pool-digest.json"));
});

test("a damaged pool.json or seen.json still stops the ingest and is left as it was", async () => {
  for (const f of ["pool.json", "seen.json"]) {
    const r = await run("ingest.mjs", { [f]: "{ half" });
    assert.equal(r.code, 1);
    assert.equal(r.text(f), "{ half");
  }
});

test("dedup keys past their window survive a run in which a feed failed, but not for ever", async () => {
  const seen = { version: 1, seen: [{ k: "maybe-served-by-the-failed-feed", t: daysAgo(190) }, { k: "long-gone", t: daysAgo(300) }] };
  const keys = async (feed) => (await run("ingest.mjs", { "sources.json": { x: [`${FEED}/${feed}`] }, "seen.json": seen })).json("seen.json").seen.map((e) => e.k);
  assert.deepEqual(await keys("down"), ["maybe-served-by-the-failed-feed"]);
  assert.deepEqual(await keys("feed"), [hash("old")]);
});

test("the local ingest saves refreshed dedup keys even when its feeds have nothing new", async () => {
  const at = async (t) => (await run("ingest-local.mjs", { "sources-local.json": { x: [`${FEED}/feed`] }, "seen.json": { version: 1, seen: [{ k: hash("old"), t }] } })).json("seen.json").seen[0].t;
  assert.ok(Date.parse(await at(daysAgo(170))) > Date.now() - 86400000);
  const recent = daysAgo(3);
  assert.equal(await at(recent), recent, "nothing due: nothing written");
});
