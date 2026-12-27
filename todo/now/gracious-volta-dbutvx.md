# Adding an expense no longer crashes the tab in Samsung Internet

Branch: `claude/gracious-volta-dbutvx`

#652. The form asked `SpeechRecognition.available()` as it opened, and a
Chromium build without the speech service kills the page for asking. The
question now goes only to Chrome. `e2e-entry-drawer-specs.md` met the same kill
in the test browser and left this open.

Not tried on a Samsung phone: reproduced in Playwright's headless shell, which
has the same hole.
