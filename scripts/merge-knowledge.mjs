#!/usr/bin/env node
// Add what today's run registered to the state repo's CURRENT knowledge.json.
//   node scripts/merge-knowledge.mjs <this run's file> <state repo's file, updated in place>
// The run works on a copy taken ~20 minutes earlier. Writing that copy back whole would undo a quiz
// passed on the phone in the meantime.
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readJson, writeJson } from "./lib/json.mjs";

// The writer only adds concepts; learnt state and review dates belong to the reader's devices. So a
// concept the repo already has keeps every value it has, and only gains fields it lacks.
export function mergeAuthored(remote, authored) {
  const concepts = { ...(remote.concepts || {}) };
  for (const [id, c] of Object.entries(authored.concepts || {})) concepts[id] = { ...c, ...concepts[id] };
  return { ...remote, concepts };
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const [authoredPath, remotePath] = process.argv.slice(2);
  const remote = await readJson(remotePath);
  const merged = mergeAuthored(remote, await readJson(authoredPath));
  if (JSON.stringify(merged) === JSON.stringify(remote)) console.log("knowledge unchanged");
  else {
    await writeJson(remotePath, { ...merged, updatedAt: new Date().toISOString() });
    console.log(`knowledge: ${Object.keys(merged.concepts).length - Object.keys(remote.concepts || {}).length} concept(s) added`);
  }
}
