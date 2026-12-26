# Signing out with no connection, and pasted text with a NUL character

Branch: `claude/loving-clarke-3fdh44`

A sign-out that never reached the server deleted the unsent expenses and left
the person signed in. A NUL character in any text field was answered as a
server fault.
