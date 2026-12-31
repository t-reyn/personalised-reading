#!/usr/bin/env node
// Is an issue due today? Deterministic + zero tokens; generate.yml runs this before spending a Claude run.
//
//   node scripts/cadence.mjs            # human-readable, always exit 0
//   node scripts/cadence.mjs --github   # also append cadence_skip= to $GITHUB_OUTPUT
//
// The gap is config.json -> publish.minGapDays.
import { readFile, appendFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cadenceDecision, minGapDays } from "./lib/cadence.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Both files are committed here, so a read failure is a real fault: let it stop the run. Guessing
// "write" would publish every day, at ~6M tokens a time.
const readJson = async (p) => JSON.parse(await readFile(join(ROOT, p), "utf8"));
const config = await readJson("data/config.json");
const manifest = await readJson("data/manifest.json");

const today = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Australia/Sydney",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());

const decision = cadenceDecision(manifest.articles, { gap: minGapDays(config), today });
console.log(`${decision.skip ? "SKIP" : "WRITE"}: ${decision.reason}`);

if (process.argv.includes("--github") && process.env.GITHUB_OUTPUT) {
  await appendFile(process.env.GITHUB_OUTPUT, `cadence_skip=${decision.skip}\n`);
}
