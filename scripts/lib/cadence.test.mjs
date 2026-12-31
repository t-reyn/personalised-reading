// Unit tests for the publishing cadence gate. Zero-dep: run with `node --test`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { cadenceDecision, minGapDays } from "./cadence.mjs";

const on = (...dates) => dates.map((created_at) => ({ created_at }));
const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

test("skips for six days after an issue and writes on the seventh", () => {
  for (let n = 0; n < 7; n++) {
    assert.equal(cadenceDecision(on("2026-12-28"), { gap: 7, today: addDays("2026-12-28", n) }).skip, true, `day ${n}`);
  }
  assert.equal(cadenceDecision(on("2026-12-28"), { gap: 7, today: "2027-01-04" }).skip, false);
});

test("a daily check publishes exactly one issue a week", () => {
  const issues = on("2026-08-09");
  const written = [];
  for (let n = 0; n < 28; n++) {
    const today = addDays("2027-01-02", n);
    if (!cadenceDecision(issues, { gap: 7, today }).skip) {
      issues.push({ created_at: today });
      written.push(today);
    }
  }
  assert.deepEqual(written, ["2027-01-02", "2027-01-09", "2027-01-16", "2027-01-23"]);
});

test("a failed run is retried the next day, not a week later", () => {
  assert.equal(cadenceDecision(on("2027-01-02"), { gap: 7, today: "2027-01-10" }).skip, false);
});

test("the newest issue decides, whatever the manifest order", () => {
  assert.equal(cadenceDecision(on("2026-08-01", "2027-01-02", "2026-09-01"), { gap: 7, today: "2027-01-05" }).skip, true);
});

test("issues dated after today are ignored", () => {
  assert.equal(cadenceDecision(on("2026-12-01", "2027-06-01"), { gap: 7, today: "2027-01-05" }).skip, false);
});

test("a site with no issues can publish", () => {
  assert.equal(cadenceDecision([], { gap: 7, today: "2027-01-02" }).skip, false);
  assert.equal(cadenceDecision(undefined, { gap: 7, today: "2027-01-02" }).skip, false);
});

test("a missing or invalid gap falls back to weekly", () => {
  for (const bad of [undefined, null, 0, -1, 1.5, "7"]) assert.equal(minGapDays({ publish: { minGapDays: bad } }), 7);
  assert.equal(minGapDays({}), 7);
  assert.equal(minGapDays({ publish: { minGapDays: 3 } }), 3);
});
