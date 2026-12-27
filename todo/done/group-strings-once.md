# Every group's strings are downloaded once, not once per group

Merged: 2026-12-27 in #668

They were mounted in the layout under `[groupId]`, which the router fetches
again for each group, and were most of what preloading one cost. They now sit in
a layout above it, so the first group costs 41 kB and each one after it 7 kB.

That undid the compromise in #662: Home on a phone preloads every group in view
again, and all of them open as fast as the two most recent did.
