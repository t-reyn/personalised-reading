// Decide whether an issue is due. One rule: at least `minGapDays` between issues, whether or not the
// reader has read the earlier ones.
//
// This replaced the backlog guard (2026-08-09 to 2027-01-01), which paused publishing while 3 of the
// last 5 issues were unread and resumed only once they were read. They never were, so it held the site
// at zero issues for almost five months. A gate here must always reopen by itself, with time.

export const DEFAULT_MIN_GAP_DAYS = 7;

/** config.json -> publish.minGapDays, or the default when it is missing or not a whole number >= 1. */
export function minGapDays(config) {
  const n = config?.publish?.minGapDays;
  return Number.isInteger(n) && n >= 1 ? n : DEFAULT_MIN_GAP_DAYS;
}

const dayNumber = (d) => Date.parse(`${d}T00:00:00Z`) / 86400000;

/**
 * @param articles  manifest article records ({ created_at: "YYYY-MM-DD" })
 * @param gap       minimum whole days between issues
 * @param today     YYYY-MM-DD (AEST); issues dated later are ignored
 * @returns { skip, newest, daysSince, reason }
 */
export function cadenceDecision(articles = [], { gap = DEFAULT_MIN_GAP_DAYS, today }) {
  const newest =
    articles
      .map((a) => a?.created_at)
      .filter((d) => d && d <= today)
      .sort()
      .pop() ?? null;
  if (!newest) return { skip: false, newest: null, daysSince: null, reason: "no issue published yet" };

  const daysSince = dayNumber(today) - dayNumber(newest);
  const skip = daysSince < gap;
  return {
    skip,
    newest,
    daysSince,
    reason: `last issue ${newest}, ${daysSince} day(s) ago; one issue every ${gap} days${skip ? `, next in ${gap - daysSince}` : ""}`,
  };
}
