#!/usr/bin/env node
// Make sure today's drafts will pass `generate-index.mjs --strict`, which fails the WHOLE issue on one
// warning. Uses the same scan as the build, so the two cannot disagree about what is publishable.
//   node scripts/quarantine.mjs 2026-08-11 [more dates]
// A leaked HTML entity in the title or summary is repaired; any other defect deletes the draft.
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { META_RE, scanArticles } from "./lib/articles.mjs";

const ROOT = process.env.CORTEX_ROOT || fileURLToPath(new URL("..", import.meta.url));
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", minus: "−", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”" };
const unescape = (s) => String(s)
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&([a-zA-Z]+);/g, (m, name) => ENTITIES[name] ?? m);

async function repairMeta(file) {
  const html = await readFile(file, "utf8");
  const [block, json] = META_RE.exec(html);
  const meta = JSON.parse(json);
  meta.title = unescape(meta.title);
  meta.summary = unescape(meta.summary);
  // \u003c so a "<" in the text can never close the script tag.
  const fixed = block.replace(json, () => "\n" + JSON.stringify(meta, null, 2).replace(/</g, "\\u003c") + "\n");
  await writeFile(file, html.replace(block, () => fixed));
}

for (const date of new Set(process.argv.slice(2))) {
  const dir = join(ROOT, "articles", date);
  for (const { path, warnings } of await scanArticles(dir, ROOT)) {
    if (warnings.length && warnings.every((w) => w.startsWith("raw HTML entity"))) {
      console.log(`repairing ${path}: ${warnings.join("; ")}`);
      await repairMeta(join(ROOT, path));
    }
  }
  for (const { path, warnings } of await scanArticles(dir, ROOT)) {
    if (!warnings.length) continue;
    console.log(`quarantining unpublishable draft ${path}: ${warnings.join("; ")}`);
    await rm(join(ROOT, path));
  }
}
