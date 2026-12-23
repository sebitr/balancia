# A new backup key is never refused by chance, and CI is green on main again

Branch: `fix/ci-flakes-and-dependency-fallout`

`release.yml` publishes nothing when CI fails, and v3.1.0 failed on the first of
these, so it has no image and no installer: one recovery key in 32,768 was taken
for a hardware token's and refused. The rest were a test that compared a UTC day
with the group's own, a test that looked for focus before the effect that moves
it, and two leftovers of #588 (the Norwegian example number, one line's class
order).
