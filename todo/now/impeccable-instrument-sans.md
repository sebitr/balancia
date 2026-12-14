# Tell the design hook that Instrument Sans is Balancia's typeface, in the repository

Branch: `chore/impeccable-instrument-sans`

The impeccable design hook flags Instrument Sans as an overused font in `src/app/mcp/apps/theme.ts`. It is the product's own face (`design-system/src/pages/foundations/typography.html`, `kit.css`), and the exception was recorded in `.impeccable/config.json`, but only in one checkout, untracked. Every worktree started without it, so the finding came back on each agent branch. Committed beside `.impeccable/design.json`, it travels with every checkout.
