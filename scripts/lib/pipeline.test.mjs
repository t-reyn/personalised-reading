// The daily run's deterministic tail: what happens to a finished (paid-for) issue when something moves
// underneath it. The git tests use throwaway local repos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { mergeAuthored } from "../merge-knowledge.mjs";
import { previousClose } from "../fetch-live.mjs";
import { scanArticles } from "./articles.mjs";

const SCRIPTS = fileURLToPath(new URL("..", import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), "cortex-"));

test("a push that loses the race to the local ingest still ships the issue", () => {
  const dir = tmp();
  const env = { ...process.env, PUSH_RETRY_SECONDS: "0", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
  const run = (cwd, cmd, ...args) => execFileSync(cmd, args, { cwd, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const commit = (cwd, files) => {
    for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(cwd, f)), { recursive: true }); writeFileSync(join(cwd, f), text); }
    run(cwd, "git", "add", "-A"); run(cwd, "git", "commit", "-qm", "c");
  };
  run(dir, "git", "init", "-q", "--bare", "-b", "main", "origin.git");
  const origin = join(dir, "origin.git");
  const clone = (name) => { run(dir, "git", "clone", "-q", origin, name); return join(dir, name); };
  const seed = clone("seed");
  run(seed, "git", "checkout", "-qB", "main");
  commit(seed, { "data/pool.json": '{\n  "updatedAt": "1"\n}\n', "notes.md": "old\n" });
  run(seed, "git", "push", "-q", "origin", "main");

  const cloud = clone("cloud"), local = clone("local");
  commit(cloud, { "data/pool.json": '{\n  "updatedAt": "cloud"\n}\n', "articles/x.html": "issue\n" });
  commit(local, { "data/pool.json": '{\n  "updatedAt": "local"\n}\n', "notes.md": "new\n" });
  run(local, "git", "push", "-q", "origin", "main");

  run(cloud, "bash", join(SCRIPTS, "push-main.sh"), origin);
  const after = clone("after");
  assert.equal(readFileSync(join(after, "articles/x.html"), "utf8"), "issue\n");
  assert.match(readFileSync(join(after, "data/pool.json"), "utf8"), /cloud/);
  assert.equal(readFileSync(join(after, "notes.md"), "utf8"), "new\n", "the other push's own files survive");
});

test("mergeAuthored keeps a quiz passed while the run was in progress", () => {
  const remote = { version: 1, concepts: { a: { is_learnt: true, review_level: 1 } } };
  const authored = { version: 1, concepts: { a: { is_learnt: false, review_level: 0, difficulty: "hard" }, b: { is_learnt: false } } };
  assert.deepEqual(mergeAuthored(remote, authored).concepts, { a: { is_learnt: true, review_level: 1, difficulty: "hard" }, b: { is_learnt: false } });
});

test("quarantine repairs an entity in the title and deletes what the strict build would reject", async () => {
  const root = tmp(), day = "2020-01-01";
  mkdirSync(join(root, "articles", day), { recursive: true });
  const write = (slug, meta) => writeFileSync(join(root, "articles", day, `${slug}.html`),
    `<script type="application/json" id="meta">${JSON.stringify({ id: slug, slug, interest: "x", title: "T", summary: "S", created_at: day, ...meta })}</script>`);
  write("good", {});
  write("entity", { title: "Risk &amp; return: &lt;b&gt; &minus;5" });
  write("nosummary", { summary: "" }); // passes an id/title/interest check, fails the build
  execFileSync("node", [join(SCRIPTS, "quarantine.mjs"), day], { env: { ...process.env, CORTEX_ROOT: root }, stdio: "pipe" });
  const left = await scanArticles(join(root, "articles"), root);
  assert.deepEqual(left.map((r) => r.meta.slug).sort(), ["entity", "good"]);
  assert.deepEqual(left.flatMap((r) => r.warnings), []);
  assert.equal(left.find((r) => r.meta.slug === "entity").meta.title, "Risk & return: <b> −5");
  assert.equal(existsSync(join(root, "articles", day, "nosummary.html")), false);
});

test("previousClose is the session before the last, not the one before the chart starts", () => {
  const result = { meta: { chartPreviousClose: 90 }, indicators: { quote: [{ close: [100, 101] }] } };
  assert.equal(previousClose(result), 100);
  assert.equal(previousClose({ meta: { chartPreviousClose: 90 }, indicators: { quote: [{ close: [null, 101] }] } }), 90);
});
