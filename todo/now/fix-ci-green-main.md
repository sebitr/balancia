# CI is green on main again, so a release can publish an image

Branch: `claude/exciting-jang-1a9ef2`

`release.yml` runs `ci.yml` first and skips the image build when it fails, so
nothing reached Docker Hub while main was red. Two causes: three files from the
homepage assistant (#531) were not Prettier-formatted, and a group made with
several people at once listed them in a random order (the avatar stack on Home),
because everyone was stamped with the same `created_at` and the tie fell to the
random participant id.
