# Checks quick enough to wait for before merging

Merged: 2026-12-27 in #683

Pull requests were merging before their checks had finished, because the
slowest took over nine minutes. The integration tests now run in two halves on
two runners, and the first full run took 6 min 40 s.

A pull request that changes only Markdown in `docs/`, in `todo/` or at the root
skips the slow work and still reports every check. Playwright is now the
slowest, and could be split the same way.
