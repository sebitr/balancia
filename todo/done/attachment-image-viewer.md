# View a receipt photo in the app instead of downloading it

Branch: `feat/attachment-image-viewer`

Issue 577. A full-screen viewer for image attachments: pinch/wheel zoom, pan,
double-tap, swipe between receipts, swipe down or Esc to close, download and
open-original, the expense beside it from `lg` up. PDFs and other files keep
downloading. Hand-rolled pointer-event zoom on Radix Dialog rather than a
lightbox library: the design system, the type scale and the i18n catalogue all
stay in charge, and no dependency is added.
