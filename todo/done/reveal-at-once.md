# The app shows its balances when it has them, not 0.3 s later

Merged: 2026-12-27 in #679

React held what replaces a skeleton back until 0.3 s after its last paint. On a
slow phone a group opened with its content at 0.66 s and now does at 0.38.

It is the first load of a page only. Moving between screens has the same wait,
inside the browser's React, and nothing short of patching that takes it away.
