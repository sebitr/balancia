# Add a QR image and a short note to a way of being paid back

See: `docs/settling-up.md`

The second half of #593, for accounts and guests alike.

- Not the receipts table: a receipt belongs to a group and anybody in the group
  can download it. This needs the debt checked on every read.
- A save replaces the whole list, and the iOS app sends only `method` and
  `detail`. The server has to keep the image and note of a row it was not told
  about.
- WeChat Pay and Alipay require text today, so an image alone is refused.
- Draw the image only where there is no generated code for the debt.
