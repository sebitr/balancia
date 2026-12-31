# Guests who get stuck, wrong entries from recurring expenses and imports, and lost edits

Branch: `claude/sleepy-lamport-eu3l2e`

- A group started without an account had nobody who could add people to it or
  see its link again.
- A returning guest was sent to sign in, for an account they never made.
- When the server was slow, a saved copy of a page looked like the current one.
- Changing an entry's type overwrote an edit somebody else had just made, and
  left its receipts and comments out of reach. It can be changed back now.
- An entry replaced by a change of type could be restored beside its
  replacement, counting the money twice.
- When no answer came back to an edit, a repayment or a recurring expense, the
  form said nothing.
- The amount field cut long amounts short and misread pasted ones.
- Undoing the deletion of a recurring expense, or saving one twice, added
  entries that should not exist. One that stopped because somebody left the
  group said so nowhere.
- Importing one file twice at once added everybody twice. The import screen was
  in English in every language, did not say which columns were missing, and
  added the reader as somebody new.
- A Splitwise backup of several groups was imported as one.
- A release was announced before its installer was attached.

Left for later: importing several Splitwise groups at once, and files from
Spliit or a plain spreadsheet.
