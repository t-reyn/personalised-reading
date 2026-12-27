#!/usr/bin/env bash
# Push HEAD, the one commit this run made, to main even when main moved during the run.
#   scripts/push-main.sh <remote-url>
# Not a rebase: the local ingest rewrites pool.json and seen.json whole, so replaying this commit over
# one of its pushes conflicts, and a stopped rebase makes every retry fail too. Instead take the new tip
# and lay this run's files over it. Items the other push added are simply ingested again next time.
set -uo pipefail
{ # one block, so bash has read it all before the reset below can replace this very file
remote=$1
mine=$(git rev-parse HEAD)
base=$(git rev-parse HEAD~1)
for attempt in 1 2 3 4; do
  if git push "$remote" HEAD:main; then exit 0; fi
  [ "$attempt" = 4 ] && break
  sleep "${PUSH_RETRY_SECONDS:-10}"
  git fetch --quiet "$remote" main || continue
  git reset --quiet --hard FETCH_HEAD
  git diff --name-only -z --diff-filter=d "$base" "$mine" | xargs -0 -r git checkout "$mine" --
  git diff --name-only -z --diff-filter=D "$base" "$mine" | xargs -0 -r git rm --quiet --ignore-unmatch --
  if git diff --cached --quiet; then echo "main already has this run's files"; exit 0; fi
  git commit --quiet -C "$mine"
done
echo "push failed after retries"
exit 1
}
