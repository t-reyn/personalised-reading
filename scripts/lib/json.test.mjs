import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readJson, writeJson } from "./json.mjs";

const dir = await mkdtemp(join(tmpdir(), "cortex-json-"));

test("a missing file gives the fallback; a damaged one throws instead of reading as empty", async () => {
  assert.deepEqual(await readJson(join(dir, "none.json"), { seen: [] }), { seen: [] });
  await writeFile(join(dir, "half.json"), '{"seen": [{"k": "a"');
  await assert.rejects(readJson(join(dir, "half.json"), { seen: [] }), /half\.json is not valid JSON/);
});

test("writeJson replaces the file and leaves nothing beside it", async () => {
  await writeJson(join(dir, "a.json"), { a: 1 });
  await writeJson(join(dir, "a.json"), { a: 2 });
  assert.equal(await readFile(join(dir, "a.json"), "utf8"), '{\n  "a": 2\n}\n');
  assert.deepEqual((await readdir(dir)).filter((f) => f.endsWith(".tmp")), []);
});
