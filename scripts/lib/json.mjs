// Read and write the JSON files under data/ without ever losing one to a bad read or a crash.
import { readFile, rename, writeFile } from "node:fs/promises";

// The fallback is for a file that does not exist yet. One that exists but does not parse is damage, and
// "damaged" must not read as "empty": the caller would write the empty version back over it.
export async function readJson(path, fallback) {
  let text;
  try { text = await readFile(path, "utf8"); }
  catch (e) { if (e.code === "ENOENT" && fallback !== undefined) return fallback; throw e; }
  try { return JSON.parse(text); }
  catch (e) { throw new Error(`${path} is not valid JSON, refusing to continue: ${e.message}`); }
}

// For files a later step rebuilds anyway (feed health, manifest): warn and carry on without the old copy.
export async function readReplaceableJson(path, fallback) {
  try { return await readJson(path, fallback); }
  catch (e) { console.warn(`WARNING: ${e.message.replace("refusing to continue", "continuing without it")}`); return fallback; }
}

// Write beside the target, then rename over it, so a crash leaves the old file rather than half a new one.
export async function writeJson(path, value) {
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2) + "\n");
  await rename(tmp, path);
}
