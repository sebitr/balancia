# The image builds with a release's number in it

Merged: 2026-12-23 in #599

Writing the number into `package.json` made pnpm take the installed modules
for stale, and the image build of v3.1.1 stopped there. CI built its image
without a number, so nothing had tried it before the tag.
