#!/usr/bin/env bash
# Balancia — may this CI run skip the slow jobs?
#
# Half the pull requests here change nothing but Markdown, most of them moving
# one file from todo/now/ to todo/done/, and each used to build the app twice
# and the image once to say so. ci.yml runs this first in the integration,
# build, Playwright and Docker jobs, and every later step in them stands aside
# when it writes `text_only=true`.
#
# The answer is yes only for a pull request in which every changed file is
# Markdown under docs/, under todo/ or at the root. Nothing those jobs do
# depends on what such a file says. No integration or browser test opens one;
# `next build` copies some of them into its output, where nothing reads them;
# and globals.css tells Tailwind not to look for class names in Markdown, which
# it otherwise does. Markdown anywhere else is not covered: public/ is served,
# and a README among the fixtures sits beside files a test reads. Formatting and
# the unit tests do check Markdown, so their jobs never ask, and nor does the
# audit.
#
# Everything uncertain is a no, so the failure is a slow run and not a green
# check on something nobody tested. That holds outside this file too: a step
# asks whether the answer is not `true`, so no answer at all runs it, and if
# this script fails, its job fails.
#
# A release is never skipped. release.yml calls ci.yml, and a called workflow
# sees its caller's event: a push, or a run started by hand.
set -euo pipefail

answer() {
  echo "text_only=$1" >>"${GITHUB_OUTPUT:-/dev/stdout}"
  echo "$2"
  exit 0
}

[ "${GITHUB_EVENT_NAME:-}" = pull_request ] ||
  answer false "Running everything: this is not a pull request."

# On a pull request, actions/checkout leaves HEAD at GitHub's merge of the
# branch into main, whose first parent is main. The difference between the two
# is exactly what merging would change, however far main has moved on, and it
# needs two commits of history and no name from the event. On a shallower
# checkout the parents are missing.
if ! git rev-parse --quiet --verify 'HEAD^2^{commit}' >/dev/null 2>&1; then
  answer false "Running everything: HEAD is not a merge whose parents are here."
fi

# NUL-separated, because a file name may hold a line break, and without rename
# detection, which would list code moved into docs/ under its new name alone.
changed=$(mktemp)
trap 'rm -f "$changed"' EXIT
if ! git diff --name-only --no-renames -z 'HEAD^1' HEAD >"$changed"; then
  answer false "Running everything: git could not compare HEAD with main."
fi

count=0
while IFS= read -r -d '' file; do
  count=$((count + 1))
  prose=yes
  # In a `case` pattern, `*` crosses slashes: docs/*.md is any depth, and the
  # root has to be told apart by ruling out every other directory first.
  case "$file" in
    docs/*.md | todo/*.md) ;;
    */*) prose=no ;;
    *.md) ;;
    *) prose=no ;;
  esac
  # %q, so that a name with a line break in it cannot start a line of its own
  # and be read by the runner as a `::command::`.
  [ "$prose" = yes ] ||
    answer false "Running everything: $(printf '%q' "$file") changed."
done <"$changed"

[ "$count" -gt 0 ] ||
  answer false "Running everything: no changed file was found."

answer true "Only Markdown changed ($count files), so this job has nothing to check."
