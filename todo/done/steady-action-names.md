# A new release has a phone fetch only what changed

Merged: 2026-12-27 in #681

Next salted the name of every server action with a new random key on each fresh
build, which renamed every script that mentions one. With one key, a release of
two small pull requests is 8 files and 59 kB to fetch instead of 59 and 606 kB.

The first release to carry it is still a full download. The saving starts with
the one after.
