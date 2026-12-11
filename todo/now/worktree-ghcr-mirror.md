# Publish the image to the GitHub Container Registry too, and document installing without the script

Branch: `worktree-ghcr-mirror`

From #536, where a reader asked for a plain Compose install, automated version
tags and a GHCR image. The first two already existed (`compose.yaml` +
`compose.image.yaml`, and `v*.*.*` tags publishing `:X.Y.Z` and `:latest`); what
was missing was the mirror and a written-down route that does not run
`bootstrap.sh`.

The `mirror` job in `release.yml` has only been parsed, never run: its first
run is the next push to main. The package it creates is private until an owner
sets it public under Packages on the repository page.
