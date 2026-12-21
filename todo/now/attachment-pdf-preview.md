# Look at a PDF receipt in the app instead of downloading it

Branch: `feat/attachment-pdf-preview`

Follow-up to the image viewer (#580, issue 577). A PDF attachment opens in the
same viewer, drawn a page at a time by pdf.js, with the same zoom and pan.
Page Up and Page Down turn the page; ← and → still move between attachments.
Drawn client-side rather than in an `<iframe>`, because the attachment route's
`attachment` disposition and sandbox CSP refuse one and are meant to. No new
dependency and no change to the route.
