# Screens on a desktop stop recomputing every group's balance many times over

Merged: 2026-12-27 in #647

The sidebar read every payer and share ever recorded, on every screen, and each
group link in view prefetched a page that did it again: some 750,000 rows for
one visit to Home, now about 1,250. PostgreSQL adds the entries up, a group is
prefetched on hover where there is one, a rate provider that hangs is waited
for once a minute rather than on every screen, and the monospace font is no
longer preloaded where nothing is drawn in it.
